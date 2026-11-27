import { createHash, randomBytes } from 'node:crypto';
import mongoose, { Types, type ClientSession } from 'mongoose';
import { ApiError } from '../middleware/apiError';
import AdminActivityModel, { type AdminActivityAction } from '../models/AdminActivity';
import CourseModel from '../models/Course';
import ResourceCleanupTaskModel, {
  type ResourceCleanupReason,
} from '../models/ResourceCleanupTask';
import ResourceModel, {
  type Resource,
  type ResourcePublicationStatus,
  type ResourceType,
} from '../models/Resource';
import SubjectModel from '../models/Subject';
import type { B2Storage } from './b2Storage';
import { validatePdfUpload, type UploadedPdf } from './pdfValidation';

const STAGING_GRACE_MS = 60 * 60 * 1000;
const CLEANUP_LEASE_MS = 15 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 30 * 1000;
const CLEANUP_BATCH_SIZE = 20;

interface AdminResourceQuery {
  publicationStatus?: ResourcePublicationStatus;
  type?: ResourceType;
  courseId?: Types.ObjectId | { $in: Types.ObjectId[] };
  subjectId?: Types.ObjectId | { $in: Types.ObjectId[] };
  $text?: { $search: string };
}

export type AdminPdfResourceType = Exclude<ResourceType, 'video'>;

export interface NewAdminResource {
  slug: string;
  title: string;
  type: AdminPdfResourceType;
  description: string;
  courseId: string;
  subjectId: string;
  semesterId: number;
  unitId?: number;
  examYear?: string;
  examSession?: 'Nov-Dec' | 'May-June';
  relatedResourceIds?: string[];
  keywords?: string[];
  authorOrSource?: string;
}

export interface AdminResourceUpdate {
  title?: string;
  description?: string;
  courseId?: string;
  subjectId?: string;
  semesterId?: number;
  unitId?: number | null;
  examYear?: string | null;
  examSession?: 'Nov-Dec' | 'May-June' | null;
  relatedResourceIds?: string[];
  keywords?: string[];
  authorOrSource?: string | null;
  publicationStatus?: Exclude<ResourcePublicationStatus, 'deleted'>;
}

export interface AdminResourceSummary {
  id: string;
  slug: string;
  title: string;
  type: ResourceType;
  description: string;
  courseId: string;
  courseSlug?: string;
  courseName?: string;
  courseCode?: string;
  subjectId: string;
  subjectSlug?: string;
  subjectName?: string;
  subjectCode?: string;
  semesterId: number;
  unitId?: number;
  examYear?: string;
  examSession?: string;
  relatedResourceIds: string[];
  keywords: string[];
  fileSize?: number;
  originalFilename?: string;
  contentType?: string;
  authorOrSource?: string;
  publicationStatus: ResourcePublicationStatus;
  deletionState: 'active' | 'pending_cleanup';
  dateAdded: string;
  updatedAt: string;
}

export interface AdminResourcePage {
  data: AdminResourceSummary[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface AdminResourceService {
  listResources(options: {
    page: number;
    limit: number;
    publicationStatus?: ResourcePublicationStatus;
    type?: ResourceType;
    courseId?: string;
    subjectId?: string;
    q?: string;
  }): Promise<AdminResourcePage>;
  createResource(
    input: NewAdminResource,
    file: UploadedPdf,
    actorId: string,
  ): Promise<AdminResourceSummary>;
  replaceFile(slug: string, file: UploadedPdf, actorId: string): Promise<AdminResourceSummary>;
  updateResource(
    slug: string,
    input: AdminResourceUpdate,
    actorId: string,
  ): Promise<AdminResourceSummary>;
  deleteResource(slug: string, actorId: string): Promise<{ cleanupPending: boolean }>;
  processCleanupBatch(): Promise<void>;
  startCleanupWorker(): () => Promise<void>;
}

function objectIdOrSlug(identifier: string) {
  return Types.ObjectId.isValid(identifier)
    ? { $or: [{ _id: identifier }, { slug: identifier }] }
    : { slug: identifier };
}

function requireObjectId(value: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(value)) {
    throw new ApiError(401, 'AUTHENTICATION_REQUIRED', 'The authenticated Admin identity is invalid.');
  }
  return new Types.ObjectId(value);
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 11000
  );
}

function toSummary(resource: Resource & {
  _id: Types.ObjectId;
  updatedAt: Date;
}, related?: {
  course?: { slug: string; name: string; code: string };
  subject?: { slug: string; name: string; code: string };
}): AdminResourceSummary {
  return {
    id: resource._id.toString(),
    slug: resource.slug,
    title: resource.title,
    type: resource.type,
    description: resource.description,
    courseId: resource.courseId.toString(),
    courseSlug: related?.course?.slug,
    courseName: related?.course?.name,
    courseCode: related?.course?.code,
    subjectId: resource.subjectId.toString(),
    subjectSlug: related?.subject?.slug,
    subjectName: related?.subject?.name,
    subjectCode: related?.subject?.code,
    semesterId: resource.semesterId,
    unitId: resource.unitId,
    examYear: resource.examYear,
    examSession: resource.examSession,
    relatedResourceIds: (resource.relatedResourceIds ?? []).map(id => id.toString()),
    keywords: resource.keywords,
    fileSize: resource.fileSize,
    originalFilename: resource.originalFilename,
    contentType: resource.contentType,
    authorOrSource: resource.authorOrSource,
    publicationStatus: resource.publicationStatus,
    deletionState: resource.deletionState ?? 'active',
    dateAdded: resource.dateAdded.toISOString(),
    updatedAt: resource.updatedAt.toISOString(),
  };
}

async function withTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result: T | undefined;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    if (result === undefined) {
      throw new Error('MongoDB transaction completed without a result.');
    }
    return result;
  } finally {
    await session.endSession();
  }
}

async function resolveCourseAndSubject(courseIdentifier: string, subjectIdentifier: string) {
  const [course, subject] = await Promise.all([
    CourseModel.findOne(objectIdOrSlug(courseIdentifier))
      .select({ _id: 1, semesters: 1 })
      .lean<{ _id: Types.ObjectId; semesters: Array<{ number: number }> }>()
      .exec(),
    SubjectModel.findOne(objectIdOrSlug(subjectIdentifier))
      .select({ _id: 1, courseId: 1, semester: 1 })
      .lean<{ _id: Types.ObjectId; courseId: Types.ObjectId; semester: number }>()
      .exec(),
  ]);
  if (!course || !subject) {
    throw new ApiError(400, 'INVALID_RESOURCE_RELATIONSHIP', 'The selected course or subject does not exist.');
  }

  return { course, subject };
}

async function resolveRelatedResources(identifiers: string[] | undefined): Promise<Types.ObjectId[]> {
  if (!identifiers?.length) return [];
  const resources = await Promise.all(
    identifiers.map(identifier =>
      ResourceModel.findOne(objectIdOrSlug(identifier)).select({ _id: 1 }).lean().exec(),
    ),
  );
  if (resources.some(resource => !resource)) {
    throw new ApiError(400, 'INVALID_RELATED_RESOURCE', 'A related resource does not exist.');
  }
  return resources.map(resource => resource!._id);
}

function createObjectKey(): string {
  return `resources/${randomBytes(32).toString('hex')}.pdf`;
}

function getErrorCode(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : error instanceof Error
        ? error.name
        : 'StorageError';
  return typeof code === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(code)
    ? code
    : 'StorageError';
}

export function createAdminResourceService(storage: B2Storage): AdminResourceService {
  async function createCleanupTask(
    objectKey: string,
    actorId: Types.ObjectId,
    reason: ResourceCleanupReason,
    resourceId?: Types.ObjectId,
    staging = false,
    session?: ClientSession,
  ) {
    const now = new Date();
    const dedupeKey = createHash('sha256').update(`${reason}:${objectKey}`).digest('hex');
    const values = {
      dedupeKey,
      objectKey,
      actorId,
      reason,
      status: staging ? ('staging' as const) : ('pending' as const),
      attempts: 0,
      nextAttemptAt: now,
      leaseUntil: staging ? new Date(now.getTime() + STAGING_GRACE_MS) : undefined,
      ...(resourceId ? { resourceId } : {}),
    };

    try {
      const task = await ResourceCleanupTaskModel.findOneAndUpdate(
        { dedupeKey },
        { $setOnInsert: values },
        {
          upsert: true,
          new: true,
          setDefaultsOnInsert: true,
          ...(session ? { session } : {}),
        },
      )
        .select('+dedupeKey +objectKey')
        .exec();
      if (!task) throw new Error('Cleanup task could not be created.');
      return task;
    } catch (error) {
      if (session) throw error;
      if (!isDuplicateKeyError(error)) throw error;
      const existingQuery = ResourceCleanupTaskModel.findOne({ dedupeKey });
      if (session) existingQuery.session(session);
      const existing = await existingQuery
        .select('+dedupeKey +objectKey')
        .exec();
      if (!existing) throw error;
      return existing;
    }
  }

  async function completeCleanupTask(taskId: Types.ObjectId, session?: ClientSession) {
    const result = await ResourceCleanupTaskModel.updateOne(
      { _id: taskId },
      { $set: { status: 'completed' }, $unset: { leaseUntil: 1, lastErrorCode: 1 } },
      session ? { session } : undefined,
    ).exec();
    if (result.matchedCount !== 1) {
      throw new Error('Cleanup task disappeared before completion.');
    }
  }

  async function scheduleStagingCleanup(taskId: Types.ObjectId) {
    await ResourceCleanupTaskModel.updateOne(
      { _id: taskId, status: 'staging' },
      {
        $set: { status: 'pending', nextAttemptAt: new Date() },
        $unset: { leaseUntil: 1 },
      },
    ).exec();
  }

  async function writeActivity(
    session: ClientSession,
    actorId: Types.ObjectId,
    action: AdminActivityAction,
    resource: Pick<Resource, 'slug' | 'title'>,
  ) {
    await AdminActivityModel.create(
      [{ actorId, action, resourceSlug: resource.slug, resourceTitle: resource.title }],
      { session },
    );
  }

  async function createResource(
    input: NewAdminResource,
    file: UploadedPdf,
    actorIdValue: string,
  ): Promise<AdminResourceSummary> {
    const originalFilename = validatePdfUpload(file);
    const actorId = requireObjectId(actorIdValue);
    const [{ course, subject }, relatedResourceIds] = await Promise.all([
      resolveCourseAndSubject(input.courseId, input.subjectId),
      resolveRelatedResources(input.relatedResourceIds),
    ]);
    if (
      subject.courseId.toString() !== course._id.toString() ||
      subject.semester !== input.semesterId ||
      !course.semesters.some((semester: { number: number }) => semester.number === input.semesterId)
    ) {
      throw new ApiError(
        400,
        'INVALID_RESOURCE_RELATIONSHIP',
        'The subject and semester must belong to the selected course.',
      );
    }

    const objectKey = createObjectKey();
    const stagingTask = await createCleanupTask(
      objectKey,
      actorId,
      'staged_upload',
      undefined,
      true,
    );

    try {
      await storage.uploadPdf(objectKey, file.buffer);
      return await withTransaction(async session => {
        const [resource] = await ResourceModel.create(
          [{
            slug: input.slug,
            title: input.title,
            type: input.type,
            publicationStatus: 'draft',
            deletionState: 'active',
            description: input.description,
            courseId: course._id,
            subjectId: subject._id,
            semesterId: input.semesterId,
            unitId: input.unitId,
            examYear: input.examYear,
            examSession: input.examSession,
            relatedResourceIds,
            dateAdded: new Date(),
            keywords: input.keywords ?? [],
            fileSize: file.buffer.length,
            originalFilename,
            contentType: 'application/pdf',
            storageKey: objectKey,
            authorOrSource: input.authorOrSource,
          }],
          { session },
        );
        await writeActivity(session, actorId, 'resource_created', resource);
        await completeCleanupTask(stagingTask._id, session);
        return toSummary(resource as Resource & { _id: Types.ObjectId; updatedAt: Date });
      });
    } catch (error) {
      try {
        await scheduleStagingCleanup(stagingTask._id);
      } catch (cleanupError) {
        console.error(
          'Failed to expedite staged PDF cleanup:',
          cleanupError instanceof Error ? cleanupError.name : 'UnknownError',
        );
      }
      if (isDuplicateKeyError(error)) {
        throw new ApiError(409, 'RESOURCE_SLUG_EXISTS', 'A resource with that slug already exists.');
      }
      throw error;
    }
  }

  async function replaceFile(
    slug: string,
    file: UploadedPdf,
    actorIdValue: string,
  ): Promise<AdminResourceSummary> {
    const originalFilename = validatePdfUpload(file);
    const actorId = requireObjectId(actorIdValue);
    const resource = await ResourceModel.findOne({ slug }).select('+storageKey').exec();
    if (!resource || resource.publicationStatus === 'deleted' || resource.type === 'video') {
      throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Resource not found.');
    }

    const objectKey = createObjectKey();
    const stagingTask = await createCleanupTask(
      objectKey,
      actorId,
      'staged_upload',
      resource._id,
      true,
    );

    try {
      await storage.uploadPdf(objectKey, file.buffer);
      return await withTransaction(async session => {
        const current = await ResourceModel.findOne({
          slug,
          publicationStatus: { $ne: 'deleted' },
        })
          .select('+storageKey')
          .session(session)
          .exec();
        if (
          !current ||
          current.type === 'video' ||
          (current.storageKey ?? '') !== (resource.storageKey ?? '')
        ) {
          throw new ApiError(
            409,
            'RESOURCE_CHANGED',
            'The resource changed during PDF replacement. Retry the operation.',
          );
        }

        const oldCleanupTask = current.storageKey
          ? await createCleanupTask(
              current.storageKey,
              actorId,
              'replacement',
              current._id,
              false,
              session,
            )
          : undefined;

        current.storageKey = objectKey;
        current.originalFilename = originalFilename;
        current.contentType = 'application/pdf';
        current.fileSize = file.buffer.length;
        current.deletionState = 'active';
        current.deletedAt = undefined;
        await current.save({ session });
        await writeActivity(session, actorId, 'file_replaced', current);
        await completeCleanupTask(stagingTask._id, session);
        if (oldCleanupTask) {
          await ResourceCleanupTaskModel.updateOne(
            { _id: oldCleanupTask._id },
            { $set: { status: 'pending', nextAttemptAt: new Date() } },
            { session },
          ).exec();
        }
        return toSummary(current as Resource & { _id: Types.ObjectId; updatedAt: Date });
      });
    } catch (error) {
      try {
        await scheduleStagingCleanup(stagingTask._id);
      } catch (cleanupError) {
        console.error(
          'Failed to expedite staged replacement cleanup:',
          cleanupError instanceof Error ? cleanupError.name : 'UnknownError',
        );
      }
      throw error;
    }
  }

  async function updateResource(
    slug: string,
    input: AdminResourceUpdate,
    actorIdValue: string,
  ): Promise<AdminResourceSummary> {
    const actorId = requireObjectId(actorIdValue);
    const relationshipChanged =
      input.courseId !== undefined ||
      input.subjectId !== undefined ||
      input.semesterId !== undefined;
    let courseId: Types.ObjectId | undefined;
    let subjectId: Types.ObjectId | undefined;
    if (relationshipChanged) {
      if (
        input.courseId === undefined ||
        input.subjectId === undefined ||
        input.semesterId === undefined
      ) {
        throw new ApiError(
          400,
          'INVALID_RESOURCE_RELATIONSHIP',
          'Course, subject, and semester must be updated together.',
        );
      }
      const { course, subject } = await resolveCourseAndSubject(input.courseId, input.subjectId);
      if (
        subject.courseId.toString() !== course._id.toString() ||
        subject.semester !== input.semesterId ||
        !course.semesters.some((semester: { number: number }) => semester.number === input.semesterId)
      ) {
        throw new ApiError(
          400,
          'INVALID_RESOURCE_RELATIONSHIP',
          'The subject and semester must belong to the selected course.',
        );
      }
      courseId = course._id;
      subjectId = subject._id;
    }

    const nextRelatedIds =
      input.relatedResourceIds === undefined
        ? undefined
        : await resolveRelatedResources(input.relatedResourceIds);
    return withTransaction(async session => {
      const resource = await ResourceModel.findOne({
        slug,
        publicationStatus: { $ne: 'deleted' },
      })
        .select('+storageKey')
        .session(session)
        .exec();
      if (!resource) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Resource not found.');
      }
      if (
        input.publicationStatus === 'published' &&
        resource.type !== 'video' &&
        (!resource.storageKey || resource.contentType !== 'application/pdf')
      ) {
        throw new ApiError(
          409,
          'PDF_REQUIRED_FOR_PUBLICATION',
          'A verified private PDF must be attached before publishing this resource.',
        );
      }

      if (input.title !== undefined) resource.title = input.title;
      if (input.description !== undefined) resource.description = input.description;
      if (courseId) resource.courseId = courseId;
      if (subjectId) resource.subjectId = subjectId;
      if (input.semesterId !== undefined) resource.semesterId = input.semesterId;
      if ('unitId' in input) resource.unitId = input.unitId ?? undefined;
      if ('examYear' in input) resource.examYear = input.examYear ?? undefined;
      if ('examSession' in input) resource.examSession = input.examSession ?? undefined;
      if (nextRelatedIds !== undefined) resource.relatedResourceIds = nextRelatedIds;
      if (input.keywords !== undefined) resource.keywords = input.keywords;
      if ('authorOrSource' in input) resource.authorOrSource = input.authorOrSource ?? undefined;
      if (input.publicationStatus !== undefined) {
        resource.publicationStatus = input.publicationStatus;
      }
      await resource.save({ session });

      const action: AdminActivityAction =
        input.publicationStatus === 'published'
          ? 'resource_published'
          : input.publicationStatus === 'unpublished'
            ? 'resource_unpublished'
            : 'resource_updated';
      await writeActivity(session, actorId, action, resource);
      return toSummary(resource as Resource & { _id: Types.ObjectId; updatedAt: Date });
    });
  }

  async function deleteResource(
    slug: string,
    actorIdValue: string,
  ): Promise<{ cleanupPending: boolean }> {
    const actorId = requireObjectId(actorIdValue);
    return withTransaction(async session => {
      const resource = await ResourceModel.findOne({
        slug,
        publicationStatus: { $ne: 'deleted' },
      })
        .select('+storageKey')
        .session(session)
        .exec();
      if (!resource) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Resource not found.');
      }

      const cleanupTask = resource.storageKey
        ? await createCleanupTask(
            resource.storageKey,
            actorId,
            'deletion',
            resource._id,
            false,
            session,
          )
        : undefined;
      resource.publicationStatus = 'deleted';
      resource.deletionState = 'pending_cleanup';
      resource.deletedAt = new Date();
      await resource.save({ session });
      await writeActivity(session, actorId, 'resource_marked_deleted', resource);
      if (!cleanupTask) {
        const result = await ResourceModel.deleteOne(
          { _id: resource._id, publicationStatus: 'deleted' },
          { session },
        ).exec();
        if (result.deletedCount === 1) {
          await writeActivity(session, actorId, 'resource_permanently_deleted', resource);
        }
      }
      return { cleanupPending: Boolean(cleanupTask) };
    });
  }

  async function claimCleanupTask() {
    const now = new Date();
    return ResourceCleanupTaskModel.findOneAndUpdate(
      {
        $or: [
          { status: 'pending', nextAttemptAt: { $lte: now } },
          { status: 'staging', leaseUntil: { $lte: now } },
          { status: 'processing', leaseUntil: { $lte: now } },
        ],
      },
      {
        $set: {
          status: 'processing',
          leaseUntil: new Date(now.getTime() + CLEANUP_LEASE_MS),
        },
      },
      { new: true, sort: { nextAttemptAt: 1 } },
    )
      .select('+dedupeKey +objectKey')
      .exec();
  }

  async function scheduleRetry(task: {
    _id: Types.ObjectId;
    attempts: number;
  }, error?: unknown) {
    const attempts = task.attempts + 1;
    const delay = Math.min(60_000 * 2 ** Math.min(attempts, 10), 24 * 60 * 60 * 1000);
    const set: Record<string, unknown> = {
      status: 'pending',
      attempts,
      nextAttemptAt: new Date(Date.now() + delay),
    };
    const unset: Record<string, 1> = { leaseUntil: 1 };
    if (error === undefined) {
      unset.lastErrorCode = 1;
    } else {
      set.lastErrorCode = getErrorCode(error);
    }
    await ResourceCleanupTaskModel.updateOne(
      { _id: task._id, status: 'processing' },
      { $set: set, $unset: unset },
    ).exec();
  }

  async function processTask(task: {
    _id: Types.ObjectId;
    actorId: Types.ObjectId;
    objectKey: string;
    reason: ResourceCleanupReason;
    resourceId?: Types.ObjectId;
    attempts: number;
  }) {
    try {
      const referenced = await ResourceModel.exists({ storageKey: task.objectKey }).exec();
      if (task.reason === 'staged_upload' && referenced) {
        await completeCleanupTask(task._id);
        return;
      }
      if (task.reason === 'replacement' && referenced) {
        await scheduleRetry(task);
        return;
      }

      let resource:
        | (Pick<Resource, 'slug' | 'title' | 'publicationStatus'> & { _id: Types.ObjectId })
        | null = null;
      if (task.reason === 'deletion' && task.resourceId) {
        resource = await ResourceModel.findById(task.resourceId)
          .select({ slug: 1, title: 1, publicationStatus: 1 })
          .lean()
          .exec();
        if (resource && resource.publicationStatus !== 'deleted') {
          await scheduleRetry(task);
          return;
        }
      }

      await storage.deleteAllVersions(task.objectKey);
      if (task.reason === 'deletion' && task.resourceId && resource) {
        await withTransaction(async session => {
          const result = await ResourceModel.deleteOne(
            { _id: task.resourceId, publicationStatus: 'deleted' },
            { session },
          ).exec();
          if (result.deletedCount === 1) {
            await writeActivity(
              session,
              task.actorId,
              'resource_permanently_deleted',
              resource!,
            );
          }
          await completeCleanupTask(task._id, session);
        });
        return;
      }
      await completeCleanupTask(task._id);
    } catch (error) {
      await scheduleRetry(task, error);
      throw error;
    }
  }

  async function processCleanupBatch() {
    for (let processed = 0; processed < CLEANUP_BATCH_SIZE; processed += 1) {
      const task = await claimCleanupTask();
      if (!task) return;
      try {
        await processTask(task);
      } catch (error) {
        console.error(
          'Resource file cleanup will be retried:',
          error instanceof Error ? error.name : 'UnknownError',
        );
      }
    }
  }

  function startCleanupWorker(): () => Promise<void> {
    let currentRun: Promise<void> | undefined;
    const run = () => {
      if (!currentRun) {
        currentRun = processCleanupBatch()
          .catch(error => {
            console.error(
              'Resource cleanup worker failed:',
              error instanceof Error ? error.name : 'UnknownError',
            );
          })
          .finally(() => {
            currentRun = undefined;
          });
      }
      return currentRun;
    };

    const timer = setInterval(() => void run(), CLEANUP_INTERVAL_MS);
    timer.unref();
    void run();

    return async () => {
      clearInterval(timer);
      await currentRun;
    };
  }

  return {
    async listResources({ page, limit, publicationStatus, type, courseId, subjectId, q }) {
      const filter: AdminResourceQuery = {};
      if (publicationStatus) filter.publicationStatus = publicationStatus;
      if (type) filter.type = type;
      if (q) filter.$text = { $search: q };

      const [course, subject] = await Promise.all([
        courseId
          ? CourseModel.findOne(objectIdOrSlug(courseId)).select({ _id: 1 }).lean().exec()
          : null,
        subjectId
          ? SubjectModel.findOne(objectIdOrSlug(subjectId)).select({ _id: 1 }).lean().exec()
          : null,
      ]);
      if (courseId) filter.courseId = course?._id ?? { $in: [] };
      if (subjectId) filter.subjectId = subject?._id ?? { $in: [] };

      const [resources, total] = await Promise.all([
        ResourceModel.find(filter)
          .sort({ updatedAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .exec(),
        ResourceModel.countDocuments(filter).exec(),
      ]);
      const courseIds = [...new Map(
        resources.map(resource => [resource.courseId.toString(), resource.courseId]),
      ).values()];
      const subjectIds = [...new Map(
        resources.map(resource => [resource.subjectId.toString(), resource.subjectId]),
      ).values()];
      const [courses, subjects] = await Promise.all([
        CourseModel.find({ _id: { $in: courseIds } })
          .select({ _id: 1, slug: 1, name: 1, code: 1 })
          .lean<Array<{ _id: Types.ObjectId; slug: string; name: string; code: string }>>()
          .exec(),
        SubjectModel.find({ _id: { $in: subjectIds } })
          .select({ _id: 1, slug: 1, name: 1, code: 1 })
          .lean<Array<{ _id: Types.ObjectId; slug: string; name: string; code: string }>>()
          .exec(),
      ]);
      const coursesById = new Map(courses.map(item => [item._id.toString(), item]));
      const subjectsById = new Map(subjects.map(item => [item._id.toString(), item]));

      return {
        data: resources.map(resource => {
          const record = resource as Resource & { _id: Types.ObjectId; updatedAt: Date };
          return toSummary(record, {
            course: coursesById.get(record.courseId.toString()),
            subject: subjectsById.get(record.subjectId.toString()),
          });
        }),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      };
    },
    createResource,
    replaceFile,
    updateResource,
    deleteResource,
    processCleanupBatch,
    startCleanupWorker,
  };
}
