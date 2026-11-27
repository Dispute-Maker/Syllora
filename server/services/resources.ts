import { Types, type QueryFilter } from 'mongoose';
import type { Resource as ResourceDto, ResourceType } from '../../src/types';
import { ApiError } from '../middleware/apiError';
import CourseModel from '../models/Course';
import ResourceModel, {
  RESOURCE_TYPES,
  type Resource as StoredResource,
} from '../models/Resource';
import SubjectModel, { type Subject as StoredSubject, type Unit } from '../models/Subject';
import {
  serializeResource,
  type PopulatedResource,
} from '../serializers/resource';
import type { PaginatedResult, Pagination } from './catalog';

export interface ResourceListFilters extends Pagination {
  courseId?: string;
  semesterId?: number;
  subjectId?: string;
  unitId?: number;
  type?: ResourceType;
  examYear?: string;
  examSession?: 'Nov-Dec' | 'May-June';
  q?: string;
}

export type ExploreResultKind = ResourceType | 'subject' | 'topic';

export interface ExploreSearchFilters {
  q: string;
  semester?: number;
  subjectId?: string;
  type: ExploreResultKind | 'all';
}

interface SearchResultBase {
  id: string;
  kind: ExploreResultKind;
  title: string;
  description: string;
  courseCode: string;
  courseId: string;
  semester: number;
  subjectName: string;
  subjectCode: string;
  subjectId: string;
  unitNumber?: number;
  unitTitle?: string;
}

export type ExploreSearchResult =
  | (SearchResultBase & { kind: ResourceType; hasDownloadableFile: boolean })
  | (SearchResultBase & { kind: 'subject' | 'topic' });

export interface ResourceService {
  listResources(filters: ResourceListFilters): Promise<PaginatedResult<ResourceDto>>;
  getResource(slug: string): Promise<ResourceDto | null>;
  listRelatedResources(slug: string): Promise<ResourceDto[] | null>;
  searchExplore(filters: ExploreSearchFilters): Promise<ExploreSearchResult[]>;
}

interface CourseLookup {
  _id: Types.ObjectId;
  slug: string;
  code: string;
  name: string;
  semesters: Array<{ number: number }>;
}

interface SubjectLookup {
  _id: Types.ObjectId;
  slug: string;
  courseId: Types.ObjectId;
  code: string;
  name: string;
  semester: number;
  isElective: boolean;
  isProvisional?: boolean;
  description: string;
  units: Unit[];
}

interface PopulatedCourse {
  _id: Types.ObjectId;
  slug: string;
  code: string;
  name: string;
}

type PopulatedSubject = SubjectLookup;

type PopulatedResourceRecord = Omit<StoredResource, 'courseId' | 'subjectId'> & {
  _id: Types.ObjectId;
  courseId: PopulatedCourse | null;
  subjectId: PopulatedSubject | null;
  relatedResourceIds?: Types.ObjectId[];
};

interface RelatedResourceRecord {
  _id: Types.ObjectId;
  slug: string;
  publicationStatus: 'draft' | 'published';
  courseId: Types.ObjectId;
  subjectId: Pick<SubjectLookup, 'courseId' | 'semester' | 'isElective' | 'isProvisional'> | null;
  semesterId: number;
}

const resourceTypes = new Set<string>(RESOURCE_TYPES);
const isResourceType = (value: string): value is ResourceType =>
  resourceTypes.has(value);

function isObjectId(value: string): boolean {
  return /^[a-fA-F0-9]{24}$/.test(value);
}

function identifierFilter(identifier: string) {
  return isObjectId(identifier)
    ? { $or: [{ slug: identifier }, { _id: identifier }] }
    : { slug: identifier };
}

function invalidFilter(message: string): ApiError {
  return new ApiError(400, 'VALIDATION_ERROR', message);
}

function hasCoreRelationship(
  resource: PopulatedResourceRecord,
): resource is PopulatedResourceRecord & {
  courseId: PopulatedCourse;
  subjectId: PopulatedSubject;
} {
  return Boolean(
    resource.courseId &&
      resource.subjectId &&
      !resource.subjectId.isElective &&
      resource.subjectId.isProvisional !== true &&
      resource.subjectId.courseId.toString() === resource.courseId._id.toString() &&
      resource.subjectId.semester === resource.semesterId,
  );
}

function isSafeRelatedResource(resource: RelatedResourceRecord): boolean {
  return (
    resource.publicationStatus === 'published' &&
    resource.subjectId !== null &&
    !resource.subjectId.isElective &&
    resource.subjectId.isProvisional !== true &&
    resource.courseId.toString() === resource.subjectId.courseId.toString() &&
    resource.semesterId === resource.subjectId.semester
  );
}

function matchesText(text: string | undefined, query: string): boolean {
  if (!text) {
    return false;
  }
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase().trim();
  const terms = lowerQuery.split(/\s+/).filter(Boolean);
  return lowerText.includes(lowerQuery) || terms.every(term => lowerText.includes(term));
}

function getUnitTitle(subject: SubjectLookup, unitId?: number): string | undefined {
  if (unitId === undefined) {
    return undefined;
  }
  const unit = subject.units.find(item => item.unitNumber === unitId);
  return unit ? `Unit ${unitId}: ${unit.title}` : `Unit ${unitId}`;
}

function createPage<T>(
  data: T[],
  total: number,
  pagination: Pagination,
): PaginatedResult<T> {
  return {
    data,
    pagination: {
      ...pagination,
      total,
      totalPages: Math.ceil(total / pagination.limit),
    },
  };
}

async function findCourse(identifier: string): Promise<CourseLookup | null> {
  return CourseModel.findOne(identifierFilter(identifier))
    .select({ slug: 1, code: 1, name: 1, semesters: 1 })
    .lean<CourseLookup>()
    .exec();
}

async function findCoreSubject(identifier: string): Promise<SubjectLookup | null> {
  const subject = await SubjectModel.findOne(identifierFilter(identifier))
    .select({
      slug: 1,
      courseId: 1,
      code: 1,
      name: 1,
      semester: 1,
      isElective: 1,
      isProvisional: 1,
      description: 1,
      units: 1,
    })
    .lean<SubjectLookup>()
    .exec();
  if (!subject || subject.isElective || subject.isProvisional === true) {
    return null;
  }
  return subject;
}

async function populateResources(query: ReturnType<typeof ResourceModel.find>) {
  return query
    .select('+storageKey')
    .populate('courseId', 'slug code name')
    .populate(
      'subjectId',
      'slug courseId code name semester isElective isProvisional description units',
    )
    .lean<PopulatedResourceRecord[]>()
    .exec();
}

async function serializeResources(
  resources: PopulatedResourceRecord[],
): Promise<ResourceDto[]> {
  const validResources = resources.filter(hasCoreRelationship);
  const relatedIds = validResources.flatMap(resource => resource.relatedResourceIds ?? []);
  const relatedSlugs = new Map<string, string>();

  if (relatedIds.length > 0) {
    const relatedResources = await ResourceModel.find({
      _id: { $in: relatedIds },
      publicationStatus: 'published',
      topicId: { $exists: false },
    })
      .select({ slug: 1, publicationStatus: 1, courseId: 1, subjectId: 1, semesterId: 1 })
      .populate({
        path: 'subjectId',
        select: 'courseId semester isElective isProvisional',
        match: { isElective: false, isProvisional: { $ne: true } },
      })
      .lean<RelatedResourceRecord[]>()
      .exec();

    for (const relatedResource of relatedResources) {
      if (isSafeRelatedResource(relatedResource)) {
        relatedSlugs.set(relatedResource._id.toString(), relatedResource.slug);
      }
    }
  }

  return validResources.flatMap(resource => {
    const relatedResourceIds = resource.relatedResourceIds
      ?.map(id => relatedSlugs.get(id.toString()))
      .filter((slug): slug is string => slug !== undefined)
      .map(slug => ({ slug, publicationStatus: 'published' as const }));
    const populatedResource: PopulatedResource = {
      ...resource,
      relatedResourceIds,
    };
    const serialized = serializeResource(populatedResource);
    return serialized ? [serialized] : [];
  });
}

async function getCoreSubjects(
  courseId: Types.ObjectId,
  filters: { semester?: number; subjectId?: Types.ObjectId } = {},
): Promise<SubjectLookup[]> {
  const subjectFilter: QueryFilter<StoredSubject> = {
    courseId,
    isElective: false,
    isProvisional: { $ne: true },
    ...(filters.semester === undefined ? {} : { semester: filters.semester }),
    ...(filters.subjectId === undefined ? {} : { _id: filters.subjectId }),
  };
  return SubjectModel.find(subjectFilter)
    .select({
      slug: 1,
      courseId: 1,
      code: 1,
      name: 1,
      semester: 1,
      isElective: 1,
      isProvisional: 1,
      description: 1,
      units: 1,
    })
    .sort({ semester: 1, code: 1 })
    .lean<SubjectLookup[]>()
    .exec();
}

function resourceMatchesQuery(resource: PopulatedResourceRecord, query: string): boolean {
  if (
    resource.publicationStatus !== 'published' ||
    resource.topicId ||
    !hasCoreRelationship(resource)
  ) {
    return false;
  }

  const unitTitle = getUnitTitle(resource.subjectId, resource.unitId);
  return (
    matchesText(resource.title, query) ||
    matchesText(resource.description, query) ||
    matchesText(resource.subjectId.name, query) ||
    matchesText(resource.subjectId.code, query) ||
    matchesText(unitTitle, query) ||
    resource.keywords.some(keyword => matchesText(keyword, query))
  );
}

export const resourceService: ResourceService = {
  async listResources(filters) {
    const course = filters.courseId ? await findCourse(filters.courseId) : null;
    if (filters.courseId && !course) {
      throw invalidFilter('The course filter is not a valid course.');
    }

    const subject = filters.subjectId ? await findCoreSubject(filters.subjectId) : null;
    if (filters.subjectId && !subject) {
      throw invalidFilter('The subject filter is not a core subject.');
    }
    if (course && subject && !subject.courseId.equals(course._id)) {
      throw invalidFilter('The subject does not belong to the selected course.');
    }

    if (filters.semesterId !== undefined) {
      if (course && !course.semesters.some(item => item.number === filters.semesterId)) {
        throw invalidFilter('The semester does not exist in the selected course.');
      }
      if (subject && subject.semester !== filters.semesterId) {
        throw invalidFilter('The semester does not match the selected subject.');
      }
      if (!course && !subject) {
        const semesterExists = await CourseModel.exists({
          'semesters.number': filters.semesterId,
        });
        if (!semesterExists) {
          throw invalidFilter('The semester is not present in the course catalogue.');
        }
      }
    }

    if (filters.unitId !== undefined) {
      const hasUnit = subject
        ? subject.units.some(unit => unit.unitNumber === filters.unitId)
        : await SubjectModel.exists({
            isElective: false,
            isProvisional: { $ne: true },
            'units.unitNumber': filters.unitId,
            ...(course ? { courseId: course._id } : {}),
            ...(filters.semesterId === undefined ? {} : { semester: filters.semesterId }),
          });
      if (!hasUnit) {
        throw invalidFilter('The unit does not exist for the selected catalogue filters.');
      }
    }

    const subjectFilter: QueryFilter<StoredSubject> = {
      isElective: false,
      isProvisional: { $ne: true },
      ...(course ? { courseId: course._id } : {}),
      ...(subject ? { _id: subject._id } : {}),
      ...(filters.semesterId === undefined ? {} : { semester: filters.semesterId }),
    };
    const coreSubjects = await SubjectModel.find(subjectFilter)
      .select({ _id: 1, courseId: 1, semester: 1 })
      .lean<Array<{ _id: Types.ObjectId; courseId: Types.ObjectId; semester: number }>>()
      .exec();
    const relationshipFilter = coreSubjects.length > 0
      ? {
          $or: coreSubjects.map(coreSubject => ({
            subjectId: coreSubject._id,
            courseId: coreSubject.courseId,
            semesterId: coreSubject.semester,
          })),
        }
      : { subjectId: { $in: [] } };

    const resourceFilter: QueryFilter<StoredResource> = {
      publicationStatus: 'published',
      topicId: { $exists: false },
      ...relationshipFilter,
      ...(filters.unitId === undefined ? {} : { unitId: filters.unitId }),
      ...(filters.type === undefined ? {} : { type: filters.type }),
      ...(filters.examYear === undefined ? {} : { examYear: filters.examYear }),
      ...(filters.examSession === undefined ? {} : { examSession: filters.examSession }),
    };
    const sort = { dateAdded: -1 as const, slug: 1 as const };
    const skip = (filters.page - 1) * filters.limit;

    if (filters.q) {
      const query = filters.q;
      const candidates = await populateResources(
        ResourceModel.find(resourceFilter).sort(sort),
      );
      const matching = candidates.filter(resource => resourceMatchesQuery(resource, query));
      const page = matching.slice(skip, skip + filters.limit);
      const data = await serializeResources(page);
      return createPage(data, matching.length, filters);
    }

    const [resources, total] = await Promise.all([
      populateResources(ResourceModel.find(resourceFilter).sort(sort).skip(skip).limit(filters.limit)),
      ResourceModel.countDocuments(resourceFilter).exec(),
    ]);
    return createPage(await serializeResources(resources), total, filters);
  },

  async getResource(slug) {
    const resources = await populateResources(
      ResourceModel.find({
        slug,
        publicationStatus: 'published',
        topicId: { $exists: false },
      }),
    );
    if (resources.length === 0 || !hasCoreRelationship(resources[0])) {
      return null;
    }
    return (await serializeResources(resources))[0] ?? null;
  },

  async listRelatedResources(slug) {
    const parents = await populateResources(
      ResourceModel.find({
        slug,
        publicationStatus: 'published',
        topicId: { $exists: false },
      }),
    );
    const parent = parents.find(hasCoreRelationship);
    if (!parent) {
      return null;
    }

    const relatedIds = parent.relatedResourceIds ?? [];
    if (relatedIds.length === 0) {
      return [];
    }

    const relatedResources = await populateResources(
      ResourceModel.find({
        _id: { $in: relatedIds, $ne: parent._id },
        publicationStatus: 'published',
        topicId: { $exists: false },
      }),
    );
    const relatedById = new Map<string, PopulatedResourceRecord>();
    for (const resource of relatedResources) {
      if (hasCoreRelationship(resource)) {
        relatedById.set(resource._id.toString(), resource);
      }
    }
    const ordered: PopulatedResourceRecord[] = [];
    for (const id of relatedIds) {
      const relatedResource = relatedById.get(id.toString());
      if (relatedResource) {
        ordered.push(relatedResource);
      }
    }
    return serializeResources(ordered);
  },

  async searchExplore(filters) {
    const course = await CourseModel.findOne({ slug: 'mca' })
      .select({ _id: 1, slug: 1, code: 1, name: 1, semesters: 1 })
      .lean<CourseLookup>()
      .exec();
    if (!course) {
      throw new ApiError(404, 'COURSE_NOT_FOUND', 'Course not found.');
    }

    if (
      filters.semester !== undefined &&
      !course.semesters.some(item => item.number === filters.semester)
    ) {
      throw invalidFilter('The semester does not exist in the MCA course.');
    }

    let selectedSubject: SubjectLookup | null = null;
    if (filters.subjectId) {
      selectedSubject = await findCoreSubject(filters.subjectId);
      if (
        !selectedSubject ||
        !selectedSubject.courseId.equals(course._id) ||
        (filters.semester !== undefined && selectedSubject.semester !== filters.semester)
      ) {
        throw invalidFilter('The subject filter is not valid for the selected course and semester.');
      }
    }

    if (!filters.q.trim()) {
      return [];
    }

    const subjects = await getCoreSubjects(course._id, {
      ...(filters.semester === undefined ? {} : { semester: filters.semester }),
      ...(selectedSubject ? { subjectId: selectedSubject._id } : {}),
    });
    const subjectById = new Map(subjects.map(subject => [subject._id.toString(), subject]));
    const results: ExploreSearchResult[] = [];
    const includeResources = filters.type === 'all' || isResourceType(filters.type);
    const includeSubjects = filters.type === 'all' || filters.type === 'subject';
    const includeTopics = filters.type === 'all' || filters.type === 'topic';

    if (includeResources) {
      const resourceFilter: QueryFilter<StoredResource> = {
        courseId: course._id,
        publicationStatus: 'published',
        topicId: { $exists: false },
        subjectId: { $in: subjects.map(subject => subject._id) },
        ...(filters.semester === undefined ? {} : { semesterId: filters.semester }),
        ...(selectedSubject ? { subjectId: selectedSubject._id } : {}),
        ...(isResourceType(filters.type)
          ? { type: filters.type }
          : {}),
      };
      const resources = await populateResources(
        ResourceModel.find(resourceFilter).sort({ slug: 1 }),
      );

      for (const resource of resources) {
        if (
          resource.publicationStatus !== 'published' ||
          resource.topicId ||
          !hasCoreRelationship(resource) ||
          !resourceMatchesQuery(resource, filters.q)
        ) {
          continue;
        }
        const subject = subjectById.get(resource.subjectId._id.toString());
        if (!subject) {
          continue;
        }
        const unitTitle = getUnitTitle(subject, resource.unitId);
        results.push({
          id: `res-${resource.slug}`,
          kind: resource.type,
          title: resource.title,
          description: resource.description,
          courseCode: course.code,
          courseId: course.slug,
          semester: resource.semesterId,
          subjectName: subject.name,
          subjectCode: subject.code,
          subjectId: subject.slug,
          ...(resource.unitId === undefined ? {} : { unitNumber: resource.unitId }),
          ...(unitTitle === undefined ? {} : { unitTitle }),
          hasDownloadableFile:
            resource.type !== 'video' &&
            Boolean(resource.storageKey && resource.contentType === 'application/pdf'),
        });
      }
    }

    if (includeSubjects) {
      for (const subject of subjects) {
        if (subject.isElective || subject.isProvisional === true) {
          continue;
        }
        if (
          matchesText(subject.name, filters.q) ||
          matchesText(subject.code, filters.q) ||
          matchesText(subject.description, filters.q)
        ) {
          results.push({
            id: `sub-${subject.slug}`,
            kind: 'subject',
            title: `${subject.code}: ${subject.name}`,
            description: subject.description,
            courseCode: course.code,
            courseId: course.slug,
            semester: subject.semester,
            subjectName: subject.name,
            subjectCode: subject.code,
            subjectId: subject.slug,
          });
        }
      }
    }

    if (includeTopics) {
      for (const subject of subjects) {
        if (subject.isElective || subject.isProvisional === true) {
          continue;
        }
        for (const unit of subject.units) {
          const matchingTopics = unit.topics.filter(topic => matchesText(topic, filters.q));
          if (!matchesText(unit.title, filters.q) && matchingTopics.length === 0) {
            continue;
          }
          const title = matchingTopics[0] ?? unit.title;
          const extraTopics = matchingTopics.length > 1
            ? ` (+${matchingTopics.length - 1} related topics)`
            : '';
          results.push({
            id: `topic-${subject.slug}-u${unit.unitNumber}`,
            kind: 'topic',
            title: `${title}${extraTopics}`,
            description: `Prescribed syllabus topic under Unit ${unit.unitNumber} (${unit.title}) for ${subject.name}.`,
            courseCode: course.code,
            courseId: course.slug,
            semester: subject.semester,
            subjectName: subject.name,
            subjectCode: subject.code,
            subjectId: subject.slug,
            unitNumber: unit.unitNumber,
            unitTitle: `Unit ${unit.unitNumber}: ${unit.title}`,
          });
        }
      }
    }

    return results;
  },
};
