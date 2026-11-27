import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { createHash } from 'node:crypto';
import mongoose, { Types, type ClientSession } from 'mongoose';
import { B2StorageError, type B2Storage } from '../services/b2Storage';
import { createAdminResourceService } from '../services/adminResources';
import AdminActivityModel from '../models/AdminActivity';
import CourseModel from '../models/Course';
import ResourceCleanupTaskModel from '../models/ResourceCleanupTask';
import ResourceModel, { type Resource } from '../models/Resource';
import SubjectModel from '../models/Subject';

const actorId = '507f1f77bcf86cd799439011';

class TestQuery<T> {
  constructor(private readonly value: T) {}

  select(_selection?: unknown): this { return this; }
  session(_session?: unknown): this { return this; }
  lean<TLean = T>(): TestQuery<TLean> { return this as unknown as TestQuery<TLean>; }
  sort(_sort?: unknown): this { return this; }
  skip(_skip?: number): this { return this; }
  limit(_limit?: number): this { return this; }
  exec(): Promise<T> { return Promise.resolve(this.value); }
}

function validPdf() {
  const body = '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n';
  const xrefOffset = Buffer.byteLength(body);
  const buffer = Buffer.from(
    `${body}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 1 >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
  return {
    buffer,
    mimetype: 'application/pdf',
    originalname: 'notes.pdf',
    size: buffer.length,
  };
}

function makeResource(
  updates: Partial<Resource> = {},
  events: string[] = [],
): Resource & { _id: Types.ObjectId; updatedAt: Date; save: () => Promise<void> } {
  const resource = {
    _id: new Types.ObjectId(),
    slug: 'mca-101-notes',
    title: 'MCA 101 Notes',
    type: 'notes',
    publicationStatus: 'published',
    deletionState: 'active',
    description: 'Existing PDF resource',
    courseId: new Types.ObjectId(),
    subjectId: new Types.ObjectId(),
    semesterId: 1,
    storageKey: `resources/${'b'.repeat(64)}.pdf`,
    originalFilename: 'old-notes.pdf',
    contentType: 'application/pdf',
    fileSize: 128,
    dateAdded: new Date('2025-01-01T00:00:00.000Z'),
    keywords: [],
    updatedAt: new Date('2025-01-02T00:00:00.000Z'),
    save: async () => { events.push('resource-save'); },
    ...updates,
  };
  return resource as Resource & {
    _id: Types.ObjectId;
    updatedAt: Date;
    save: () => Promise<void>;
  };
}

function createStorage(events: string[] = [], deleteObject?: () => Promise<void>): B2Storage {
  return {
    uploadPdf: async () => {
      events.push('upload');
      return {
        contentLength: validPdf().buffer.length,
        contentType: 'application/pdf',
        serverSideEncryption: 'AES256',
      };
    },
    headObject: async () => ({
      contentLength: 0,
      contentType: 'application/pdf',
      serverSideEncryption: 'AES256',
    }),
    getObject: async () => {
      throw new Error('Not used in this test.');
    },
    deleteAllVersions: async () => {
      events.push('delete-object');
      await deleteObject?.();
    },
    close: () => {},
  };
}

function mockTransaction(events: string[]) {
  const session = {
    withTransaction: async (work: () => Promise<unknown>) => {
      events.push('transaction');
      await work();
    },
    endSession: async () => {},
  };
  return mock.method(mongoose, 'startSession', async () =>
    session as unknown as ClientSession,
  );
}

test('resource upload persists metadata and activity only after verified storage succeeds', async () => {
  const events: string[] = [];
  const courseId = new Types.ObjectId();
  const subjectId = new Types.ObjectId();
  const resourceId = new Types.ObjectId();
  const createdDocument: Record<string, unknown> = {};
  const sessionMock = mockTransaction(events);
  const courseMock = mock.method(
    CourseModel,
    'findOne',
    () => new TestQuery({ _id: courseId, semesters: [{ number: 1 }] }) as unknown as ReturnType<typeof CourseModel.findOne>,
  );
  const subjectMock = mock.method(
    SubjectModel,
    'findOne',
    () => new TestQuery({ _id: subjectId, courseId, semester: 1 }) as unknown as ReturnType<typeof SubjectModel.findOne>,
  );
  const cleanupTaskId = new Types.ObjectId();
  const cleanupCreateMock = mock.method(
    ResourceCleanupTaskModel,
    'findOneAndUpdate',
    () => new TestQuery({ _id: cleanupTaskId }) as unknown as ReturnType<typeof ResourceCleanupTaskModel.findOneAndUpdate>,
  );
  const cleanupUpdateMock = mock.method(
    ResourceCleanupTaskModel,
    'updateOne',
    () => new TestQuery({ matchedCount: 1 }) as unknown as ReturnType<typeof ResourceCleanupTaskModel.updateOne>,
  );
  const createMock = mock.method(
    ResourceModel,
    'create',
    async (documents: unknown) => {
      events.push('resource-create');
      Object.assign(createdDocument, (documents as Array<Record<string, unknown>>)[0]);
      return [{
        ...createdDocument,
        _id: resourceId,
        dateAdded: new Date('2025-01-01T00:00:00.000Z'),
        updatedAt: new Date('2025-01-02T00:00:00.000Z'),
      }] as never;
    },
  );
  const activityMock = mock.method(AdminActivityModel, 'create', async () => {
    events.push('activity-create');
    return [] as never;
  });
  const storage = createStorage(events);

  try {
    const service = createAdminResourceService(storage);
    const created = await service.createResource({
      slug: 'mca-101-notes',
      title: 'MCA 101 Notes',
      type: 'notes',
      description: 'Introduction notes',
      courseId: 'mca',
      subjectId: 'mca-101',
      semesterId: 1,
      keywords: ['mca'],
    }, validPdf(), actorId);

    assert.ok(events.indexOf('upload') < events.indexOf('resource-create'));
    assert.ok(events.indexOf('resource-create') < events.indexOf('activity-create'));
    assert.match(String(createdDocument.storageKey), /^resources\/[a-f0-9]{64}\.pdf$/);
    assert.equal(createdDocument.contentType, 'application/pdf');
    assert.equal(createdDocument.publicationStatus, 'draft');
    assert.equal(created.originalFilename, 'notes.pdf');
    assert.equal('storageKey' in created, false);
  } finally {
    sessionMock.mock.restore();
    courseMock.mock.restore();
    subjectMock.mock.restore();
    cleanupCreateMock.mock.restore();
    cleanupUpdateMock.mock.restore();
    createMock.mock.restore();
    activityMock.mock.restore();
  }
});

test('replacement uploads a new key before switching metadata and queues the old key for cleanup', async () => {
  const events: string[] = [];
  const original = makeResource({}, events);
  const current = makeResource({ storageKey: original.storageKey }, events);
  current._id = original._id;
  let resourceLookups = 0;
  const findResourceMock = mock.method(
    ResourceModel,
    'findOne',
    () => new TestQuery(resourceLookups++ === 0 ? original : current) as unknown as ReturnType<typeof ResourceModel.findOne>,
  );
  const eventsForTasks: Array<Record<string, unknown>> = [];
  let taskNumber = 0;
  const taskCreateMock = mock.method(
    ResourceCleanupTaskModel,
    'findOneAndUpdate',
    (_filter: unknown, update: unknown) => {
      eventsForTasks.push((update as { $setOnInsert: Record<string, unknown> }).$setOnInsert);
      return new TestQuery({ _id: new Types.ObjectId(), attempts: 0, ...eventsForTasks.at(-1) }) as unknown as ReturnType<typeof ResourceCleanupTaskModel.findOneAndUpdate>;
    },
  );
  const taskUpdateMock = mock.method(ResourceCleanupTaskModel, 'updateOne', () => {
    taskNumber += 1;
    return new TestQuery({ matchedCount: 1 }) as unknown as ReturnType<typeof ResourceCleanupTaskModel.updateOne>;
  });
  const activityMock = mock.method(AdminActivityModel, 'create', async () => [] as never);
  const sessionMock = mockTransaction(events);
  const storage = createStorage(events);

  try {
    const service = createAdminResourceService(storage);
    const result = await service.replaceFile('mca-101-notes', validPdf(), actorId);
    assert.ok(events.indexOf('upload') < events.indexOf('resource-save'));
    assert.equal(eventsForTasks.length, 2);
    assert.equal(eventsForTasks[1].reason, 'replacement');
    assert.equal(eventsForTasks[1].objectKey, original.storageKey);
    assert.notEqual(current.storageKey, original.storageKey);
    assert.equal(result.contentType, 'application/pdf');
    assert.equal(taskNumber, 2);
    assert.equal(events.includes('delete-object'), false);
  } finally {
    findResourceMock.mock.restore();
    taskCreateMock.mock.restore();
    taskUpdateMock.mock.restore();
    activityMock.mock.restore();
    sessionMock.mock.restore();
  }
});

test('deletion revokes the resource first and removes it only after version cleanup', async () => {
  const events: string[] = [];
  const resource = makeResource({}, events);
  const taskId = new Types.ObjectId();
  let findOneAndUpdateCalls = 0;
  let deletionTaskValues: Record<string, unknown> | undefined;
  const taskMock = mock.method(
    ResourceCleanupTaskModel,
    'findOneAndUpdate',
    (_filter: unknown, update: unknown) => {
      findOneAndUpdateCalls += 1;
      if (findOneAndUpdateCalls === 1) {
        deletionTaskValues = (update as { $setOnInsert: Record<string, unknown> }).$setOnInsert;
        return new TestQuery({ _id: taskId }) as unknown as ReturnType<typeof ResourceCleanupTaskModel.findOneAndUpdate>;
      }
      if (findOneAndUpdateCalls === 2) {
        return new TestQuery({
          _id: taskId,
          actorId: new Types.ObjectId(actorId),
          objectKey: resource.storageKey,
          reason: 'deletion',
          resourceId: resource._id,
          attempts: 0,
        }) as unknown as ReturnType<typeof ResourceCleanupTaskModel.findOneAndUpdate>;
      }
      return new TestQuery(null) as unknown as ReturnType<typeof ResourceCleanupTaskModel.findOneAndUpdate>;
    },
  );
  const taskUpdateMock = mock.method(ResourceCleanupTaskModel, 'updateOne', () =>
    new TestQuery({ matchedCount: 1 }) as unknown as ReturnType<typeof ResourceCleanupTaskModel.updateOne>,
  );
  const findResourceMock = mock.method(
    ResourceModel,
    'findOne',
    () => new TestQuery(resource) as unknown as ReturnType<typeof ResourceModel.findOne>,
  );
  const findByIdMock = mock.method(
    ResourceModel,
    'findById',
    () => new TestQuery(resource) as unknown as ReturnType<typeof ResourceModel.findById>,
  );
  const existsMock = mock.method(
    ResourceModel,
    'exists',
    () => new TestQuery(null) as unknown as ReturnType<typeof ResourceModel.exists>,
  );
  const deleteMock = mock.method(ResourceModel, 'deleteOne', () => {
    events.push('resource-delete');
    return new TestQuery({ deletedCount: 1 }) as unknown as ReturnType<typeof ResourceModel.deleteOne>;
  });
  const activityMock = mock.method(AdminActivityModel, 'create', async (records: unknown) => {
    const record = (records as Array<{ action: string }>)[0];
    events.push(`activity:${record.action}`);
    return [] as never;
  });
  const sessionMock = mockTransaction(events);
  const storage = createStorage(events);

  try {
    const service = createAdminResourceService(storage);
    const result = await service.deleteResource(resource.slug, actorId);
    assert.equal(result.cleanupPending, true);
    assert.equal(
      deletionTaskValues?.dedupeKey,
      createHash('sha256').update(`deletion:${resource.storageKey}`).digest('hex'),
    );
    assert.equal(resource.publicationStatus, 'deleted');
    assert.equal(events.includes('delete-object'), false);
    assert.ok(events.includes('activity:resource_marked_deleted'));

    await service.processCleanupBatch();
    assert.ok(events.indexOf('delete-object') < events.indexOf('resource-delete'));
    assert.ok(events.includes('activity:resource_permanently_deleted'));
  } finally {
    taskMock.mock.restore();
    taskUpdateMock.mock.restore();
    findResourceMock.mock.restore();
    findByIdMock.mock.restore();
    existsMock.mock.restore();
    deleteMock.mock.restore();
    activityMock.mock.restore();
    sessionMock.mock.restore();
  }
});

test('failed cleanup is persisted for retry and a later attempt is idempotent', async () => {
  const taskId = new Types.ObjectId();
  const resourceKey = `resources/${'c'.repeat(64)}.pdf`;
  const task = {
    _id: taskId,
    actorId: new Types.ObjectId(actorId),
    objectKey: resourceKey,
    reason: 'replacement' as const,
    resourceId: new Types.ObjectId(),
    attempts: 0,
  };
  let claimCount = 0;
  let deletionAttempts = 0;
  const updates: Array<Record<string, unknown>> = [];
  const taskMock = mock.method(
    ResourceCleanupTaskModel,
    'findOneAndUpdate',
    () => (
      new TestQuery(
        claimCount++ % 2 === 0
          ? { ...task, attempts: claimCount > 2 ? 1 : 0 }
          : null,
      ) as unknown as ReturnType<typeof ResourceCleanupTaskModel.findOneAndUpdate>
    ),
  );
  const updateMock = mock.method(
    ResourceCleanupTaskModel,
    'updateOne',
    (_filter: unknown, update: unknown) => {
      updates.push((update as { $set: Record<string, unknown> }).$set);
      return new TestQuery({ matchedCount: 1 }) as unknown as ReturnType<typeof ResourceCleanupTaskModel.updateOne>;
    },
  );
  const existsMock = mock.method(
    ResourceModel,
    'exists',
    () => new TestQuery(null) as unknown as ReturnType<typeof ResourceModel.exists>,
  );
  const errorMock = mock.method(console, 'error', () => {});
  const storage = createStorage([], async () => {
    deletionAttempts += 1;
    if (deletionAttempts === 1) {
      throw new B2StorageError('STORAGE_OPERATION_FAILED', 'Storage failure.');
    }
  });

  try {
    const service = createAdminResourceService(storage);
    await service.processCleanupBatch();
    assert.equal(updates[0].status, 'pending');
    assert.equal(updates[0].attempts, 1);
    await service.processCleanupBatch();
    assert.equal(deletionAttempts, 2);
    assert.equal(updates.at(-1)?.status, 'completed');
  } finally {
    taskMock.mock.restore();
    updateMock.mock.restore();
    existsMock.mock.restore();
    errorMock.mock.restore();
  }
});

test('Admin resource listing applies search filters and includes course and subject labels', async () => {
  const courseId = new Types.ObjectId();
  const subjectId = new Types.ObjectId();
  const resource = makeResource({ courseId, subjectId });
  let resourceFilter: unknown;
  const resourceFindMock = mock.method(
    ResourceModel,
    'find',
    (filter: unknown) => {
      resourceFilter = filter;
      return new TestQuery([resource]) as unknown as ReturnType<typeof ResourceModel.find>;
    },
  );
  const countMock = mock.method(
    ResourceModel,
    'countDocuments',
    () => new TestQuery(1) as unknown as ReturnType<typeof ResourceModel.countDocuments>,
  );
  const courseLookupMock = mock.method(
    CourseModel,
    'findOne',
    () => new TestQuery({ _id: courseId }) as unknown as ReturnType<typeof CourseModel.findOne>,
  );
  const subjectLookupMock = mock.method(
    SubjectModel,
    'findOne',
    () => new TestQuery({ _id: subjectId }) as unknown as ReturnType<typeof SubjectModel.findOne>,
  );
  const courseFindMock = mock.method(
    CourseModel,
    'find',
    () => new TestQuery([{
      _id: courseId,
      slug: 'mca',
      code: 'MCA',
      name: 'Master of Computer Applications',
    }]) as unknown as ReturnType<typeof CourseModel.find>,
  );
  const subjectFindMock = mock.method(
    SubjectModel,
    'find',
    () => new TestQuery([{
      _id: subjectId,
      slug: 'mca-101',
      code: 'MCA-101',
      name: 'Programming Fundamentals',
    }]) as unknown as ReturnType<typeof SubjectModel.find>,
  );

  try {
    const service = createAdminResourceService(createStorage());
    const page = await service.listResources({
      page: 2,
      limit: 10,
      publicationStatus: 'published',
      type: 'notes',
      courseId: 'mca',
      subjectId: 'mca-101',
      q: 'data structures',
    });

    assert.deepEqual(resourceFilter, {
      publicationStatus: 'published',
      type: 'notes',
      $text: { $search: 'data structures' },
      courseId,
      subjectId,
    });
    assert.equal(page.data[0]?.courseSlug, 'mca');
    assert.equal(page.data[0]?.courseName, 'Master of Computer Applications');
    assert.equal(page.data[0]?.subjectSlug, 'mca-101');
    assert.equal(page.data[0]?.subjectName, 'Programming Fundamentals');
    assert.deepEqual(page.pagination, { page: 2, limit: 10, total: 1, totalPages: 1 });
  } finally {
    resourceFindMock.mock.restore();
    countMock.mock.restore();
    courseLookupMock.mock.restore();
    subjectLookupMock.mock.restore();
    courseFindMock.mock.restore();
    subjectFindMock.mock.restore();
  }
});
