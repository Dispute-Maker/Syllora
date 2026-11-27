import { Types } from 'mongoose';
import type { Course as CourseDto, Subject as SubjectDto } from '../../src/types';
import { ApiError } from '../middleware/apiError';
import CourseModel, { type Course as StoredCourse } from '../models/Course';
import SubjectModel, { type Subject as StoredSubject } from '../models/Subject';

export interface Pagination {
  page: number;
  limit: number;
}

export interface PaginatedResult<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface CatalogService {
  listCourses(pagination: Pagination): Promise<PaginatedResult<CourseDto>>;
  getCourse(identifier: string): Promise<CourseDto | null>;
  listSubjects(
    courseIdentifier: string,
    pagination: Pagination,
    semester?: number,
    includeProvisional?: boolean,
  ): Promise<PaginatedResult<SubjectDto> | null>;
  getSubject(identifier: string): Promise<SubjectDto | null>;
}

type StoredCourseRecord = StoredCourse & { _id: Types.ObjectId };
type StoredSubjectRecord = StoredSubject & { _id: Types.ObjectId };

function isObjectId(value: string): boolean {
  return /^[a-fA-F0-9]{24}$/.test(value);
}

function identifierFilter(identifier: string) {
  return isObjectId(identifier)
    ? { $or: [{ slug: identifier }, { _id: identifier }] }
    : { slug: identifier };
}

export function serializeCourse(course: StoredCourseRecord): CourseDto {
  return {
    id: course.slug,
    code: course.code,
    name: course.name,
    duration: course.duration,
    status: course.status,
    description: course.description,
    semesters: course.semesters.map((semester) => ({
      number: semester.number,
      title: semester.title,
      description: semester.description,
      totalCredits: semester.totalCredits,
      syllabusPdfUrl: semester.syllabusPdfUrl,
    })),
  };
}

export function serializeSubject(subject: StoredSubjectRecord): SubjectDto {
  return {
    id: subject.slug,
    code: subject.code,
    name: subject.name,
    semester: subject.semester,
    isElective: subject.isElective,
    isProvisional: subject.isProvisional,
    electiveGroup: subject.electiveGroup,
    units: subject.units.map((unit) => ({
      unitNumber: unit.unitNumber,
      title: unit.title,
      topics: unit.topics,
    })),
    description: subject.description,
    books: subject.books,
    referenceBooks: subject.referenceBooks,
    practicals: subject.practicals,
    syllabusPdfUrl: subject.syllabusPdfUrl,
  };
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

export const catalogService: CatalogService = {
  async listCourses(pagination) {
    const skip = (pagination.page - 1) * pagination.limit;
    const [courses, total] = await Promise.all([
      CourseModel.find()
        .sort({ code: 1 })
        .skip(skip)
        .limit(pagination.limit)
        .lean<StoredCourseRecord[]>()
        .exec(),
      CourseModel.countDocuments(),
    ]);

    return createPage(courses.map(serializeCourse), total, pagination);
  },

  async getCourse(identifier) {
    const course = await CourseModel.findOne(identifierFilter(identifier))
      .lean<StoredCourseRecord>()
      .exec();
    return course ? serializeCourse(course) : null;
  },

  async listSubjects(courseIdentifier, pagination, semester, includeProvisional = false) {
    const course = await CourseModel.findOne(identifierFilter(courseIdentifier))
      .select({ _id: 1, 'semesters.number': 1 })
      .lean<{ _id: Types.ObjectId; semesters: Array<{ number: number }> }>()
      .exec();
    if (!course) {
      return null;
    }
    if (semester !== undefined && !course.semesters.some(item => item.number === semester)) {
      throw new ApiError(
        400,
        'INVALID_SEMESTER',
        'The semester does not exist in the requested course.',
      );
    }

    const skip = (pagination.page - 1) * pagination.limit;
    const subjectFilterByCourse = {
      courseId: course._id,
      isElective: false,
      ...(includeProvisional ? {} : { isProvisional: { $ne: true } }),
      ...(semester === undefined ? {} : { semester }),
    };
    const [subjects, total] = await Promise.all([
      SubjectModel.find(subjectFilterByCourse)
        .sort({ semester: 1, code: 1 })
        .skip(skip)
        .limit(pagination.limit)
        .lean<StoredSubjectRecord[]>()
        .exec(),
      SubjectModel.countDocuments(subjectFilterByCourse),
    ]);

    return createPage(subjects.map(serializeSubject), total, pagination);
  },

  async getSubject(identifier) {
    const subject = await SubjectModel.findOne(identifierFilter(identifier))
      .lean<StoredSubjectRecord>()
      .exec();
    return subject ? serializeSubject(subject) : null;
  },
};
