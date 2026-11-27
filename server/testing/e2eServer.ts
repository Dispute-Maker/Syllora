import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import bcrypt from 'bcrypt';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import mongoose, { Types } from 'mongoose';
import { COURSES, SUBJECTS } from '../../src/data/mockData';
import { createApp } from '../app';
import AdminActivityModel from '../models/AdminActivity';
import CourseModel from '../models/Course';
import ResourceCleanupTaskModel from '../models/ResourceCleanupTask';
import ResourceModel from '../models/Resource';
import SubjectModel from '../models/Subject';
import UserModel from '../models/User';
import { createRequirePrimaryAdmin } from '../middleware/authentication';
import { createApiRouter } from '../routes';
import { createAdminResourceService } from '../services/adminResources';
import { createAuthService } from '../services/auth';
import { createResourceFileService } from '../services/resourceFiles';
import {
  assertNoB2Configuration,
  E2E_REPLICA_SET,
  validateE2EMongoUri,
} from './e2eConfig';
import { FakeB2Storage } from './fakeB2Storage';

const API_HOST = '127.0.0.1';
const API_PORT = 3001;
const SEEDED_RESOURCE_COUNT = 23;
const DEFAULT_ADMIN_EMAIL = 'admin@syllora.test';

function createValidPdf(): Buffer {
  const body = '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n';
  const xrefOffset = Buffer.byteLength(body);
  return Buffer.from(
    `${body}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 1 >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
}

function createResourceFixture(
  storage: FakeB2Storage,
  pdf: Buffer,
  fixture: {
    slug: string;
    title: string;
    type: 'notes' | 'pyq' | 'solution';
    publicationStatus: 'published' | 'draft' | 'unpublished' | 'deleted';
    courseId: Types.ObjectId;
    subjectId: Types.ObjectId;
    semesterId: number;
    unitId: number;
    sequence: number;
    deletionState?: 'active' | 'pending_cleanup';
  },
) {
  const storageKey = `resources/${randomBytes(32).toString('hex')}.pdf`;
  storage.seedObject(storageKey, pdf);
  const { sequence, deletionState, ...resource } = fixture;
  return {
    ...resource,
    description: 'Disposable resource fixture for local student catalogue verification.',
    dateAdded: new Date(Date.now() - sequence * 60_000),
    keywords: ['e2e', fixture.slug],
    fileSize: pdf.length,
    originalFilename: `${fixture.slug}.pdf`,
    contentType: 'application/pdf' as const,
    storageKey,
    deletionState: deletionState ?? 'active',
  };
}

async function seedTestData(storage: FakeB2Storage, adminId: Types.ObjectId, password: string) {
  const email = (process.env.SYLLORA_E2E_ADMIN_EMAIL ?? DEFAULT_ADMIN_EMAIL).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('SYLLORA_E2E_ADMIN_EMAIL must be a valid test email address.');
  }
  if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
    throw new Error('SYLLORA_E2E_ADMIN_PASSWORD must be between 12 and 72 bytes.');
  }

  await UserModel.create({
    _id: adminId,
    name: 'Syllora E2E Admin',
    email,
    passwordHash: await bcrypt.hash(password, 10),
    role: 'student',
    status: 'active',
  });
  const promotion = await UserModel.updateOne(
    { _id: adminId, role: 'student', status: 'active' },
    { $set: { role: 'admin' } },
    { runValidators: true },
  ).exec();
  if (promotion.modifiedCount !== 1) {
    throw new Error('The isolated E2E Admin fixture could not be prepared.');
  }

  await CourseModel.create(COURSES.map(course => ({
    slug: course.id,
    code: course.code,
    name: course.name,
    duration: course.duration,
    status: course.status,
    description: course.description,
    semesters: course.semesters.map(semester => ({ ...semester })),
  })));
  const mcaCourse = await CourseModel.findOne({ slug: 'mca' }).exec();
  if (!mcaCourse) {
    throw new Error('The approved MCA course is missing from the frontend catalogue.');
  }
  await SubjectModel.create(
    SUBJECTS.filter(subject => !subject.isElective).map(subject => ({
      slug: subject.id,
      courseId: mcaCourse._id,
      code: subject.code,
      name: subject.name,
      semester: subject.semester,
      isElective: subject.isElective,
      isProvisional: subject.isProvisional,
      units: subject.units.map(unit => ({ ...unit })),
      description: subject.description,
      books: subject.books,
      referenceBooks: subject.referenceBooks,
      practicals: subject.practicals,
      syllabusPdfUrl: subject.syllabusPdfUrl,
    })),
  );

  const [course, secondCourse] = await CourseModel.create([
    {
      slug: 'e2e-course',
      code: 'E2E',
      name: 'E2E Test Course',
      duration: 'One year',
      status: 'active',
      description: 'Disposable course data for local student catalogue verification.',
      semesters: [
        {
          number: 1,
          title: 'Semester 1',
          description: 'Disposable E2E semester one.',
          totalCredits: 20,
        },
        {
          number: 2,
          title: 'Semester 2',
          description: 'Disposable E2E semester two.',
          totalCredits: 20,
        },
      ],
    },
    {
      slug: 'e2e-course-two',
      code: 'E2E2',
      name: 'E2E Second Course',
      duration: 'One year',
      status: 'active',
      description: 'A second disposable course for catalogue filtering.',
      semesters: [{
        number: 1,
        title: 'Semester 1',
        description: 'Disposable second-course semester.',
        totalCredits: 18,
      }],
    },
  ]);
  const [subject, semesterTwoSubject, secondCourseSubject] = await SubjectModel.create([
    {
      slug: 'e2e-subject',
      courseId: course._id,
      code: 'E2E-101',
      name: 'E2E Test Subject',
      semester: 1,
      isElective: false,
      units: [
        { unitNumber: 1, title: 'Test Unit One', topics: ['Disposable topic one'] },
        { unitNumber: 2, title: 'Test Unit Two', topics: ['Disposable topic two'] },
        { unitNumber: 3, title: 'Empty Test Unit', topics: ['No published fixtures'] },
      ],
      description: 'Disposable subject data for local catalogue verification.',
    },
    {
      slug: 'e2e-subject-semester-two',
      courseId: course._id,
      code: 'E2E-201',
      name: 'E2E Semester Two Subject',
      semester: 2,
      isElective: false,
      units: [{ unitNumber: 1, title: 'Second Semester Unit', topics: ['Semester two topic'] }],
      description: 'A second-semester disposable subject.',
    },
    {
      slug: 'e2e-subject-course-two',
      courseId: secondCourse._id,
      code: 'E2E2-101',
      name: 'E2E Second Course Subject',
      semester: 1,
      isElective: false,
      units: [{ unitNumber: 1, title: 'Second Course Unit', topics: ['Second course topic'] }],
      description: 'A second-course disposable subject.',
    },
  ]);

  const pdf = createValidPdf();
  const resources = Array.from({ length: 105 }, (_, index) => {
    const sequence = index + 1;
    const slug = `e2e-pagination-${String(sequence).padStart(3, '0')}`;
    return createResourceFixture(storage, pdf, {
      slug,
      title: `E2E Pagination Notes ${String(sequence).padStart(3, '0')}`,
      type: 'notes',
      publicationStatus: 'published',
      courseId: course._id,
      subjectId: subject._id,
      semesterId: 1,
      unitId: 1,
      sequence,
    });
  });
  resources.push(
    createResourceFixture(storage, pdf, {
      slug: 'e2e-pyq-one',
      title: 'E2E Test Question Paper',
      type: 'pyq',
      publicationStatus: 'published',
      courseId: course._id,
      subjectId: subject._id,
      semesterId: 1,
      unitId: 1,
      sequence: 106,
    }),
    createResourceFixture(storage, pdf, {
      slug: 'e2e-solution-one',
      title: 'E2E Test Solution',
      type: 'solution',
      publicationStatus: 'published',
      courseId: course._id,
      subjectId: subject._id,
      semesterId: 1,
      unitId: 1,
      sequence: 107,
    }),
    createResourceFixture(storage, pdf, {
      slug: 'e2e-unit-two-note',
      title: 'E2E Unit Two Notes',
      type: 'notes',
      publicationStatus: 'published',
      courseId: course._id,
      subjectId: subject._id,
      semesterId: 1,
      unitId: 2,
      sequence: 108,
    }),
    createResourceFixture(storage, pdf, {
      slug: 'e2e-semester-two-note',
      title: 'E2E Semester Two Notes',
      type: 'notes',
      publicationStatus: 'published',
      courseId: course._id,
      subjectId: semesterTwoSubject._id,
      semesterId: 2,
      unitId: 1,
      sequence: 109,
    }),
    createResourceFixture(storage, pdf, {
      slug: 'e2e-second-course-note',
      title: 'E2E Second Course Notes',
      type: 'notes',
      publicationStatus: 'published',
      courseId: secondCourse._id,
      subjectId: secondCourseSubject._id,
      semesterId: 1,
      unitId: 1,
      sequence: 110,
    }),
    createResourceFixture(storage, pdf, {
      slug: 'e2e-draft-hidden',
      title: 'E2E Draft Must Stay Hidden',
      type: 'notes',
      publicationStatus: 'draft',
      courseId: course._id,
      subjectId: subject._id,
      semesterId: 1,
      unitId: 1,
      sequence: 111,
    }),
    createResourceFixture(storage, pdf, {
      slug: 'e2e-unpublished-hidden',
      title: 'E2E Unpublished Must Stay Hidden',
      type: 'pyq',
      publicationStatus: 'unpublished',
      courseId: course._id,
      subjectId: subject._id,
      semesterId: 1,
      unitId: 1,
      sequence: 112,
    }),
    createResourceFixture(storage, pdf, {
      slug: 'e2e-deleted-hidden',
      title: 'E2E Deleted Must Stay Hidden',
      type: 'notes',
      publicationStatus: 'deleted',
      deletionState: 'pending_cleanup',
      courseId: course._id,
      subjectId: subject._id,
      semesterId: 1,
      unitId: 1,
      sequence: 113,
    }),
  );
  await ResourceModel.create(resources);
  await AdminActivityModel.create({
    actorId: adminId,
    action: 'resource_created',
    resourceSlug: 'e2e-pagination-001',
    resourceTitle: 'E2E Pagination Notes 001',
  });

  return { email, pdf };
}

function asyncHandler(
  handler: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res).catch(next);
  };
}

function createE2EControlRouter(
  service: ReturnType<typeof createAdminResourceService>,
  storage: FakeB2Storage,
  adminId: string,
) {
  const router = Router();
  const requireAdmin = createRequirePrimaryAdmin(
    createAuthService(undefined, process.env.SYLLORA_E2E_JWT_SECRET),
    adminId,
  );

  router.post('/storage/fail-next-delete', requireAdmin, (_req, res) => {
    storage.failNextDeletions();
    res.json({ data: { armed: true } });
  });

  router.post(
    '/cleanup/run',
    requireAdmin,
    asyncHandler(async (_req, res) => {
      await ResourceCleanupTaskModel.updateMany(
        { reason: 'deletion', status: 'pending' },
        { $set: { nextAttemptAt: new Date() } },
      ).exec();
      await service.processCleanupBatch();
      const [pendingResources, pendingTasks] = await Promise.all([
        ResourceModel.countDocuments({ deletionState: 'pending_cleanup' }).exec(),
        ResourceCleanupTaskModel.countDocuments({ reason: 'deletion', status: 'pending' }).exec(),
      ]);
      res.json({
        data: {
          pendingResources,
          pendingTasks,
          simulatedDeleteFailures: storage.simulatedDeleteFailures,
        },
      });
    }),
  );

  return router;
}

async function main(): Promise<void> {
  const mongoUri = process.env.SYLLORA_E2E_MONGODB_URI;
  if (!mongoUri) {
    throw new Error('Set SYLLORA_E2E_MONGODB_URI explicitly before starting the E2E API.');
  }
  const databaseName = validateE2EMongoUri(mongoUri);
  assertNoB2Configuration(process.env);

  const password = process.env.SYLLORA_E2E_ADMIN_PASSWORD;
  if (!password) {
    throw new Error('Set SYLLORA_E2E_ADMIN_PASSWORD to a disposable local test password.');
  }

  if (mongoose.connection.readyState !== 0) {
    throw new Error('The E2E API requires a fresh, disconnected Mongoose instance.');
  }

  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = mongoUri;
  process.env.SYLLORA_E2E_JWT_SECRET = randomBytes(32).toString('hex');
  const adminId = new Types.ObjectId();
  process.env.PRIMARY_ADMIN_USER_ID = adminId.toString();

  let connected = false;
  let storage: FakeB2Storage | undefined;
  let fixturePath: string | undefined;
  let httpServer: ReturnType<ReturnType<typeof createApp>['listen']> | undefined;

  try {
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
    connected = true;

    const database = mongoose.connection.db;
    if (
      !database ||
      mongoose.connection.host !== '127.0.0.1' ||
      mongoose.connection.port !== 27018 ||
      mongoose.connection.name !== databaseName
    ) {
      throw new Error('The E2E MongoDB connection did not match the validated target.');
    }
    const hello = await database.admin().command({ hello: 1 });
    if (hello.setName !== E2E_REPLICA_SET || hello.isWritablePrimary !== true) {
      throw new Error('The E2E MongoDB target is not the expected writable replica-set primary.');
    }
    const expectedCollections = new Set([
      UserModel.collection.name,
      CourseModel.collection.name,
      SubjectModel.collection.name,
      ResourceModel.collection.name,
      ResourceCleanupTaskModel.collection.name,
      AdminActivityModel.collection.name,
    ]);
    const existingCollections = await database.listCollections({}, { nameOnly: true }).toArray();
    for (const collection of existingCollections) {
      if (
        !expectedCollections.has(collection.name) ||
        (await database.collection(collection.name).countDocuments({ })) > 0
      ) {
        throw new Error('The dedicated E2E database is not empty; refusing to seed it.');
      }
    }

    storage = new FakeB2Storage();
    const { email, pdf } = await seedTestData(storage, adminId, password);
    fixturePath = path.join(tmpdir(), `syllora-phase3d-e2e-${randomUUID()}.pdf`);
    await writeFile(fixturePath, pdf, { flag: 'wx' });

    const authService = createAuthService(undefined, process.env.SYLLORA_E2E_JWT_SECRET);
    const adminResourceService = createAdminResourceService(storage);
    const apiRouter = createApiRouter(
      undefined,
      authService,
      undefined,
      undefined,
      adminResourceService,
      createResourceFileService(storage),
    );
    apiRouter.use(
      '/__e2e',
      createE2EControlRouter(adminResourceService, storage, adminId.toString()),
    );

    const app = createApp({ apiRouter });
    httpServer = app.listen(API_PORT, API_HOST);
    await once(httpServer, 'listening');

    console.log(`Isolated Syllora E2E API listening at http://${API_HOST}:${API_PORT}.`);
    console.log(`Disposable database: ${databaseName}`);
    console.log(`Disposable Admin email: ${email}`);
    console.log(`Disposable PDF fixture: ${fixturePath}`);
    console.log('Backblaze configuration is not loaded; all storage is in-memory.');

    await new Promise<void>(resolve => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  } finally {
    if (httpServer?.listening) {
      await new Promise<void>((resolve, reject) => {
        httpServer!.close(error => (error ? reject(error) : resolve()));
      });
    }
    storage?.close();
    if (fixturePath) await rm(fixturePath, { force: true });
    if (connected) await mongoose.disconnect();
  }
}

void main().catch(error => {
  console.error(
    'Isolated Syllora E2E API stopped:',
    error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error.',
  );
  process.exitCode = 1;
});
