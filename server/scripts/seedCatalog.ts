import 'dotenv/config';
import { COURSES, SUBJECTS } from '../../src/data/mockData';
import CourseModel from '../models/Course';
import SubjectModel from '../models/Subject';
import { connectToDatabase, disconnectFromDatabase } from '../database';

function assertMatch(label: string, actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Existing ${label} differs from the approved frontend catalogue; it was not changed.`,
    );
  }
}

function courseCatalogueFields(course: {
  code: string;
  name: string;
  duration: string;
  status: string;
  description: string;
  semesters: Array<{
    number: number;
    title: string;
    description: string;
    totalCredits: number;
    syllabusPdfUrl?: string;
  }>;
}) {
  return {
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

function subjectCatalogueFields(subject: {
  code: string;
  name: string;
  semester: number;
  isElective: boolean;
  isProvisional?: boolean;
  units: Array<{ unitNumber: number; title: string; topics: string[] }>;
  description: string;
  books?: string[];
  referenceBooks?: string[];
  practicals?: string[];
  syllabusPdfUrl?: string;
}) {
  return {
    code: subject.code,
    name: subject.name,
    semester: subject.semester,
    isElective: subject.isElective,
    isProvisional: subject.isProvisional ?? false,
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

async function seedCatalog(): Promise<void> {
  await connectToDatabase();

  try {
    const courseIds = new Map<string, string>();
    let insertedCourses = 0;
    let insertedSubjects = 0;

    for (const source of COURSES) {
      const expected = {
        slug: source.id,
        ...courseCatalogueFields(source),
      };
      let existing = await CourseModel.findOne({ slug: source.id }).lean().exec();
      if (!existing) {
        await CourseModel.create(expected);
        insertedCourses += 1;
        existing = await CourseModel.findOne({ slug: source.id }).lean().exec();
      }
      if (!existing) {
        throw new Error(`Unable to verify imported course ${source.id}.`);
      }
      assertMatch(`course ${source.id}`, courseCatalogueFields(existing), courseCatalogueFields(source));
      courseIds.set(source.id, String(existing._id));
    }

    const mcaCourseId = courseIds.get('mca');
    if (!mcaCourseId) {
      throw new Error('The approved MCA course is missing from the frontend catalogue.');
    }

    for (const source of SUBJECTS) {
      if (source.isElective) continue;

      const expected = {
        slug: source.id,
        courseId: mcaCourseId,
        ...subjectCatalogueFields(source),
      };
      let existing = await SubjectModel.findOne({ slug: source.id }).lean().exec();
      if (!existing) {
        await SubjectModel.create(expected);
        insertedSubjects += 1;
        existing = await SubjectModel.findOne({ slug: source.id }).lean().exec();
      }
      if (!existing) {
        throw new Error(`Unable to verify imported subject ${source.id}.`);
      }

      assertMatch(
        `subject ${source.id}`,
        subjectCatalogueFields(existing),
        subjectCatalogueFields(source),
      );
      if (String(existing.courseId) !== mcaCourseId) {
        throw new Error(
          `Existing subject ${source.id} belongs to a different course; it was not changed.`,
        );
      }
    }

    console.log(
      `Catalogue verified. Added ${insertedCourses} courses and ${insertedSubjects} core subjects; existing records were not overwritten.`,
    );
  } finally {
    await disconnectFromDatabase();
  }
}

void seedCatalog().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Catalogue import failed.');
  process.exitCode = 1;
});
