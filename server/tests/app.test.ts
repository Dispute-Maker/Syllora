import assert from 'node:assert/strict';
import { once } from 'node:events';
import test, { mock } from 'node:test';
import express, { Router, type Express } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { createApp } from '../app';
import { ApiError } from '../middleware/apiError';
import { validateRequest } from '../middleware/validateRequest';
import AdminActivityModel from '../models/AdminActivity';
import CourseModel from '../models/Course';
import ResourceModel, { type Resource as StoredResource } from '../models/Resource';
import SubjectModel from '../models/Subject';
import { createApiRouter } from '../routes';
import { adminDashboardService } from '../services/adminDashboard';
import { catalogService, type CatalogService } from '../services/catalog';
import { resourceService } from '../services/resources';
import { getCourses } from '../../src/utils/catalogApi';
import type {
  Course,
  Resource,
  Subject,
} from '../../src/types';
import type {
  ExploreSearchFilters,
  ExploreSearchResult,
  ResourceListFilters,
  ResourceService,
} from '../services/resources';
import { serializeResource, type PopulatedResource } from '../serializers/resource';

async function startTestServer(app: Express) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();

  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Test server did not bind to a TCP port.');
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function withTestServer<T>(app: Express, run: (url: string) => Promise<T>): Promise<T> {
  const server = await startTestServer(app);
  try {
    return await run(server.url);
  } finally {
    await server.close();
  }
}

const courseFixture: Course = {
  id: 'mca',
  code: 'MCA',
  name: 'Master of Computer Applications',
  duration: '2 years',
  status: 'active',
  description: 'MCA course',
  semesters: [],
};

const subjectFixture: Subject = {
  id: 'mca-101',
  code: 'MCA-101',
  name: 'Database Management Systems',
  semester: 1,
  isElective: false,
  units: [{ unitNumber: 1, title: 'Database Concepts', topics: ['Data models'] }],
  description: 'Database subject',
};

function createTestCatalogService(overrides: Partial<CatalogService> = {}): CatalogService {
  return {
    listCourses: async (pagination) => ({
      data: [courseFixture],
      pagination: { ...pagination, total: 1, totalPages: 1 },
    }),
    getCourse: async (identifier) => (identifier === 'missing' ? null : courseFixture),
    listSubjects: async (courseIdentifier, pagination) =>
      courseIdentifier === 'missing'
        ? null
        : {
            data: [subjectFixture],
            pagination: { ...pagination, total: 1, totalPages: 1 },
          },
    getSubject: async (identifier) => (identifier === 'missing' ? null : subjectFixture),
    ...overrides,
  };
}

const resourceFixture: Resource = {
  id: 'res-101',
  title: 'Database Normalization Notes',
  type: 'notes',
  description: 'Notes for relational database normalization.',
  courseId: 'mca',
  semesterId: 2,
  subjectId: 'mca-201',
  dateAdded: '2025-02-04T00:00:00.000Z',
  keywords: ['normalization', 'database'],
};

const exploreFixture: ExploreSearchResult = {
  id: 'res-res-101',
  kind: 'notes',
  title: resourceFixture.title,
  description: resourceFixture.description,
  courseCode: 'MCA',
  courseId: 'mca',
  semester: 2,
  subjectName: 'Data Base Management System',
  subjectCode: 'MCA 201',
  subjectId: 'mca-201',
  unitNumber: 3,
  unitTitle: 'Unit 3: Relational Models',
  hasDownloadableFile: true,
};

function createTestResourceService(
  overrides: Partial<ResourceService> = {},
): ResourceService {
  return {
    listResources: async (filters) => ({
      data: [resourceFixture],
      pagination: {
        page: filters.page,
        limit: filters.limit,
        total: 1,
        totalPages: 1,
      },
    }),
    getResource: async (slug) => (slug === 'missing' ? null : resourceFixture),
    listRelatedResources: async (slug) => (slug === 'missing' ? null : []),
    searchExplore: async () => [exploreFixture],
    ...overrides,
  };
}

class MockQuery<T> {
  constructor(private readonly value: T) {}

  select(_projection?: unknown): this { return this; }
  sort(_sort?: unknown): this { return this; }
  skip(_skip?: number): this { return this; }
  limit(_limit?: number): this { return this; }
  populate(_path: unknown, _select?: unknown): this { return this; }
  lean(): this { return this; }
  exec(): Promise<T> { return Promise.resolve(this.value); }
}

test('Admin dashboard separates active statuses, cleanup-pending and historical deletions', async () => {
  const filters: Record<string, unknown>[] = [];
  const counts = [9, 4, 3, 1, 2];
  const countMock = mock.method(
    ResourceModel,
    'countDocuments',
    (filter: Record<string, unknown>) => {
      filters.push(filter);
      return new MockQuery(counts[filters.length - 1]) as unknown as ReturnType<typeof ResourceModel.countDocuments>;
    },
  );
  let deletionHistoryFilter: Record<string, unknown> | undefined;
  const deletionHistoryMock = mock.method(
    AdminActivityModel,
    'countDocuments',
    (filter: Record<string, unknown>) => {
      deletionHistoryFilter = filter;
      return new MockQuery(5) as unknown as ReturnType<typeof AdminActivityModel.countDocuments>;
    },
  );
  const activityMock = mock.method(
    AdminActivityModel,
    'find',
    () => new MockQuery([]) as unknown as ReturnType<typeof AdminActivityModel.find>,
  );

  try {
    const dashboard = await adminDashboardService.getDashboard();

    assert.deepEqual(dashboard.resourceCounts, {
      total: 9,
      published: 4,
      draft: 3,
      unpublished: 1,
      cleanupPending: 2,
      deletedAllTime: 5,
    });
    assert.deepEqual(filters, [
      {
        topicId: { $exists: false },
        publicationStatus: { $ne: 'deleted' },
        deletionState: { $ne: 'pending_cleanup' },
      },
      {
        topicId: { $exists: false },
        publicationStatus: 'published',
        deletionState: { $ne: 'pending_cleanup' },
      },
      {
        topicId: { $exists: false },
        publicationStatus: 'draft',
        deletionState: { $ne: 'pending_cleanup' },
      },
      {
        topicId: { $exists: false },
        publicationStatus: 'unpublished',
        deletionState: { $ne: 'pending_cleanup' },
      },
      {
        topicId: { $exists: false },
        deletionState: 'pending_cleanup',
      },
    ]);
    assert.deepEqual(deletionHistoryFilter, {
      action: 'resource_permanently_deleted',
    });
  } finally {
    countMock.mock.restore();
    deletionHistoryMock.mock.restore();
    activityMock.mock.restore();
  }
});

test('health endpoint returns the existing JSON health response', async () => {
  await withTestServer(createApp(), async (url) => {
    const response = await fetch(`${url}/healthz`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.status, 'ok');
    assert.equal(typeof body.timestamp, 'string');
  });
});

test('GET /courses returns a paginated frontend-compatible list', async () => {
  let receivedPagination: { page: number; limit: number } | undefined;
  const service = createTestCatalogService({
    listCourses: async (pagination) => {
      receivedPagination = pagination;
      return {
        data: [courseFixture],
        pagination: { ...pagination, total: 1, totalPages: 1 },
      };
    },
  });

  await withTestServer(createApp({ apiRouter: createApiRouter(service) }), async (url) => {
    const response = await fetch(`${url}/api/v1/courses?page=2&limit=5`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(receivedPagination?.page, 2);
    assert.equal(receivedPagination?.limit, 5);
    assert.equal(body.data[0].id, 'mca');
    assert.equal(body.pagination.total, 1);
  });
});

test('Courses API client follows top-level pagination over multiple pages', async () => {
  const allCourses = Array.from({ length: 101 }, (_, index) => ({
    ...courseFixture,
    id: `course-${index + 1}`,
  }));
  const requestedPages: number[] = [];
  const fetchMock = mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const requestUrl = new URL(String(input), 'http://localhost');
    const page = Number(requestUrl.searchParams.get('page'));
    requestedPages.push(page);
    const data = page === 1 ? allCourses.slice(0, 100) : allCourses.slice(100);

    return new Response(JSON.stringify({
      data,
      pagination: { page, limit: 100, total: allCourses.length, totalPages: 2 },
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  try {
    const courses = await getCourses();
    assert.equal(courses.length, 101);
    assert.deepEqual(requestedPages, [1, 2]);
  } finally {
    fetchMock.mock.restore();
  }
});

test('GET /courses/:courseId supports slug lookup and returns 404 for missing courses', async () => {
  await withTestServer(
    createApp({ apiRouter: createApiRouter(createTestCatalogService()) }),
    async (url) => {
      const found = await fetch(`${url}/api/v1/courses/mca`);
      const foundBody = await found.json();
      assert.equal(found.status, 200);
      assert.deepEqual(foundBody.data, courseFixture);

      const missing = await fetch(`${url}/api/v1/courses/missing`);
      const missingBody = await missing.json();
      assert.equal(missing.status, 404);
      assert.equal(missingBody.error.code, 'COURSE_NOT_FOUND');
    },
  );
});

test('course subjects and subject details include frontend unit/topic fields', async () => {
  await withTestServer(
    createApp({ apiRouter: createApiRouter(createTestCatalogService()) }),
    async (url) => {
      const subjects = await fetch(`${url}/api/v1/courses/mca/subjects`);
      const subjectsBody = await subjects.json();
      assert.equal(subjects.status, 200);
      assert.equal(subjectsBody.data[0].id, 'mca-101');
      assert.deepEqual(subjectsBody.data[0].units[0].topics, ['Data models']);

      const subject = await fetch(`${url}/api/v1/subjects/mca-101`);
      const subjectBody = await subject.json();
      assert.equal(subject.status, 200);
      assert.equal(subjectBody.data.name, 'Database Management Systems');
      assert.deepEqual(subjectBody.data.units[0].topics, ['Data models']);

      const missingSubject = await fetch(`${url}/api/v1/subjects/missing`);
      const missingSubjectBody = await missingSubject.json();
      assert.equal(missingSubject.status, 404);
      assert.equal(missingSubjectBody.error.code, 'SUBJECT_NOT_FOUND');

      const missingCourseSubjects = await fetch(`${url}/api/v1/courses/missing/subjects`);
      const missingCourseBody = await missingCourseSubjects.json();
      assert.equal(missingCourseSubjects.status, 404);
      assert.equal(missingCourseBody.error.code, 'COURSE_NOT_FOUND');
    },
  );
});

test('course-subject semester filters are validated and passed to the service', async () => {
  let receivedSemester: number | undefined;
  let receivedIncludeProvisional: boolean | undefined;
  const service = createTestCatalogService({
    listSubjects: async (_courseId, pagination, semester, includeProvisional) => {
      receivedSemester = semester;
      receivedIncludeProvisional = includeProvisional;
      return {
        data: [subjectFixture],
        pagination: { ...pagination, total: 1, totalPages: 1 },
      };
    },
  });

  await withTestServer(
    createApp({ apiRouter: createApiRouter(service) }),
    async (url) => {
      const response = await fetch(
        `${url}/api/v1/courses/mca/subjects?semester=1&includeProvisional=true`,
      );
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(receivedSemester, 1);
      assert.equal(receivedIncludeProvisional, true);
      assert.equal(body.data[0].id, 'mca-101');

      const invalid = await fetch(`${url}/api/v1/courses/mca/subjects?semester=0`);
      assert.equal(invalid.status, 400);
      const invalidProvisional = await fetch(
        `${url}/api/v1/courses/mca/subjects?includeProvisional=yes`,
      );
      assert.equal(invalidProvisional.status, 400);
    },
  );
});

test('catalog service filters to valid core subjects and rejects a missing Course semester', async () => {
  const courseId = new Types.ObjectId();
  const subjectId = new Types.ObjectId();
  let receivedSubjectFilter: unknown;
  const subjectRecord = {
    _id: subjectId,
    slug: 'mca-201',
    courseId,
    code: 'MCA 201',
    name: 'Data Base Management System',
    semester: 2,
    isElective: false,
    isProvisional: false,
    units: [],
    description: 'Database subject',
  };

  mock.method(
    CourseModel,
    'findOne',
    () =>
      new MockQuery({ _id: courseId, semesters: [{ number: 1 }, { number: 2 }] }) as unknown as ReturnType<
        typeof CourseModel.findOne
      >,
  );
  mock.method(
    SubjectModel,
    'find',
    (filter: unknown) => {
      receivedSubjectFilter = filter;
      return new MockQuery([subjectRecord]) as unknown as ReturnType<typeof SubjectModel.find>;
    },
  );
  mock.method(
    SubjectModel,
    'countDocuments',
    () => new MockQuery(1) as unknown as ReturnType<typeof SubjectModel.countDocuments>,
  );

  const result = await catalogService.listSubjects('mca', { page: 1, limit: 10 }, 2);
  assert.equal(result?.data[0].id, 'mca-201');
  assert.deepEqual(receivedSubjectFilter, {
    courseId,
    isElective: false,
    isProvisional: { $ne: true },
    semester: 2,
  });
  const withProvisional = await catalogService.listSubjects(
    'mca',
    { page: 1, limit: 10 },
    undefined,
    true,
  );
  assert.equal(withProvisional?.data[0].id, 'mca-201');
  assert.deepEqual(receivedSubjectFilter, {
    courseId,
    isElective: false,
  });
  await assert.rejects(
    catalogService.listSubjects('mca', { page: 1, limit: 10 }, 3),
    (error: unknown) => error instanceof ApiError && error.statusCode === 400,
  );
});

test('Resource list validates filters and preserves paginated response shape', async () => {
  let receivedFilters: ResourceListFilters | undefined;
  const resourceService = createTestResourceService({
    listResources: async (filters) => {
      receivedFilters = filters;
      return {
        data: [resourceFixture],
        pagination: { page: filters.page, limit: filters.limit, total: 1, totalPages: 1 },
      };
    },
  });

  await withTestServer(
    createApp({ apiRouter: createApiRouter(undefined, undefined, resourceService) }),
    async (url) => {
      const response = await fetch(
        `${url}/api/v1/resources?courseId=mca&semesterId=2&subjectId=mca-201&type=notes&q=database&page=2&limit=5`,
      );
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.deepEqual(receivedFilters, {
        courseId: 'mca',
        semesterId: 2,
        subjectId: 'mca-201',
        type: 'notes',
        q: 'database',
        page: 2,
        limit: 5,
      });
      assert.equal(body.data[0].id, 'res-101');
      assert.deepEqual(body.pagination, { page: 2, limit: 5, total: 1, totalPages: 1 });

      const invalidQuery = await fetch(`${url}/api/v1/resources?type=lab`);
      assert.equal(invalidQuery.status, 400);
      const invalidId = await fetch(`${url}/api/v1/resources?subjectId=bad_id`);
      assert.equal(invalidId.status, 400);
    },
  );
});

test('Resource service lists published core Resources only', async () => {
  const courseId = new Types.ObjectId();
  const subjectId = new Types.ObjectId();
  const publishedId = new Types.ObjectId();
  let receivedResourceFilter: unknown;
  let receivedCoreSubjectFilter: unknown;
  const subjectRecord = { _id: subjectId, courseId, semester: 1 };
  const course = {
    _id: courseId,
    slug: 'mca',
    code: 'MCA',
    name: 'Master of Computer Applications',
  };
  const subject = {
    _id: subjectId,
    slug: 'mca-101',
    courseId,
    code: 'MCA 101',
    name: 'Programming in C',
    semester: 1,
    isElective: false,
    isProvisional: false,
    description: 'Core subject',
    units: [],
  };
  const published = {
    _id: publishedId,
    slug: 'res-601',
    title: 'Published notes',
    type: 'notes',
    publicationStatus: 'published',
    description: 'Published resource',
    courseId: course,
    subjectId: subject,
    semesterId: 1,
    dateAdded: new Date('2025-01-01T00:00:00.000Z'),
    keywords: [],
    relatedResourceIds: [],
  };
  const draft = {
    ...published,
    _id: new Types.ObjectId(),
    slug: 'res-602',
    publicationStatus: 'draft',
  };

  mock.method(
    SubjectModel,
    'find',
    (filter: unknown) => {
      receivedCoreSubjectFilter = filter;
      return new MockQuery([subjectRecord]) as unknown as ReturnType<typeof SubjectModel.find>;
    },
  );
  mock.method(
    ResourceModel,
    'find',
    (filter: unknown) => {
      receivedResourceFilter = filter;
      return new MockQuery([published, draft]) as unknown as ReturnType<typeof ResourceModel.find>;
    },
  );
  mock.method(
    ResourceModel,
    'countDocuments',
    () => new MockQuery(1) as unknown as ReturnType<typeof ResourceModel.countDocuments>,
  );

  const result = await resourceService.listResources({ page: 1, limit: 10 });
  assert.deepEqual(result.data.map(resource => resource.id), ['res-601']);
  assert.equal(result.pagination.total, 1);
  assert.deepEqual(receivedCoreSubjectFilter, {
    isElective: false,
    isProvisional: { $ne: true },
  });
  assert.equal(
    (receivedResourceFilter as { publicationStatus: string }).publicationStatus,
    'published',
  );
  assert.deepEqual(
    (receivedResourceFilter as { topicId: unknown }).topicId,
    { $exists: false },
  );
});

test('related Resource service preserves relation order and excludes drafts/current Resource', async () => {
  const courseId = new Types.ObjectId();
  const subjectId = new Types.ObjectId();
  const parentId = new Types.ObjectId();
  const publishedId = new Types.ObjectId();
  const draftId = new Types.ObjectId();
  let relatedFilter: unknown;
  const course = {
    _id: courseId,
    slug: 'mca',
    code: 'MCA',
    name: 'Master of Computer Applications',
  };
  const subject = {
    _id: subjectId,
    slug: 'mca-101',
    courseId,
    code: 'MCA 101',
    name: 'Programming in C',
    semester: 1,
    isElective: false,
    isProvisional: false,
    description: 'Core subject',
    units: [],
  };
  const makeResource = (id: Types.ObjectId, slug: string, publicationStatus: string) => ({
    _id: id,
    slug,
    title: slug,
    type: 'notes',
    publicationStatus,
    description: 'Resource description',
    courseId: course,
    subjectId: subject,
    semesterId: 1,
    dateAdded: new Date('2025-01-01T00:00:00.000Z'),
    keywords: [],
    relatedResourceIds: [],
  });
  const parent = {
    ...makeResource(parentId, 'res-801', 'published'),
    relatedResourceIds: [publishedId, draftId],
  };
  const published = makeResource(publishedId, 'res-802', 'published');
  const draft = makeResource(draftId, 'res-803', 'draft');

  mock.method(
    ResourceModel,
    'find',
    (filter: unknown) => {
      if (typeof filter === 'object' && filter !== null && 'slug' in filter) {
        return new MockQuery([parent]) as unknown as ReturnType<typeof ResourceModel.find>;
      }
      relatedFilter = filter;
      return new MockQuery([draft, published]) as unknown as ReturnType<typeof ResourceModel.find>;
    },
  );

  const related = await resourceService.listRelatedResources('res-801');
  assert.deepEqual(related?.map(resource => resource.id), ['res-802']);
  const filter = relatedFilter as { publicationStatus: string; _id: { $ne: Types.ObjectId } };
  assert.equal(filter.publicationStatus, 'published');
  assert.equal(filter._id.$ne, parentId);
});

test('Resource service Explore search preserves result categories and excludes drafts', async () => {
  const courseId = new Types.ObjectId();
  const subjectId = new Types.ObjectId();
  const course = {
    _id: courseId,
    slug: 'mca',
    code: 'MCA',
    name: 'Master of Computer Applications',
    semesters: [{ number: 2 }],
  };
  const subject = {
    _id: subjectId,
    slug: 'mca-201',
    courseId,
    code: 'MCA 201',
    name: 'Database Normalization',
    semester: 2,
    isElective: false,
    isProvisional: false,
    description: 'Normalization concepts',
    units: [{ unitNumber: 3, title: 'Normalization', topics: ['Normal forms'] }],
  };
  const resourceRecord = {
    _id: new Types.ObjectId(),
    slug: 'res-701',
    title: 'Normalization notes',
    type: 'notes',
    publicationStatus: 'published',
    description: 'Database normalization',
    courseId: { ...course, semesters: undefined },
    subjectId: subject,
    semesterId: 2,
    unitId: 3,
    dateAdded: new Date('2025-01-01T00:00:00.000Z'),
    keywords: ['normalization'],
    relatedResourceIds: [],
    storageKey: `resources/${'a'.repeat(64)}.pdf`,
    contentType: 'application/pdf',
  };
  const draftRecord = {
    ...resourceRecord,
    _id: new Types.ObjectId(),
    slug: 'res-702',
    publicationStatus: 'draft',
  };
  const curatedRecord = {
    ...resourceRecord,
    _id: new Types.ObjectId(),
    slug: 'res-703',
    topicId: 'frontend-curated-topic',
  };
  const electiveSubject = {
    ...subject,
    _id: new Types.ObjectId(),
    slug: 'mca-elective',
    isElective: true,
  };
  const provisionalSubject = {
    ...subject,
    _id: new Types.ObjectId(),
    slug: 'mca-provisional',
    isProvisional: true,
  };
  const electiveResource = {
    ...resourceRecord,
    _id: new Types.ObjectId(),
    slug: 'res-704',
    subjectId: electiveSubject,
  };

  mock.method(
    CourseModel,
    'findOne',
    () => new MockQuery(course) as unknown as ReturnType<typeof CourseModel.findOne>,
  );
  mock.method(
    SubjectModel,
    'findOne',
    () => new MockQuery(subject) as unknown as ReturnType<typeof SubjectModel.findOne>,
  );
  mock.method(
    SubjectModel,
    'find',
    () =>
      new MockQuery([subject, electiveSubject, provisionalSubject]) as unknown as ReturnType<
        typeof SubjectModel.find
      >,
  );
  mock.method(
    ResourceModel,
    'find',
    () =>
      new MockQuery([resourceRecord, draftRecord, curatedRecord, electiveResource]) as unknown as ReturnType<
        typeof ResourceModel.find
      >,
  );

  const results = await resourceService.searchExplore({
    q: 'normalization',
    semester: 2,
    subjectId: 'mca-201',
    type: 'all',
  });
  assert.deepEqual(results.map(result => result.kind), ['notes', 'subject', 'topic']);
  assert.deepEqual(results.map(result => result.id), [
    'res-res-701',
    'sub-mca-201',
    'topic-mca-201-u3',
  ]);
  if (results[0]?.kind === 'notes') {
    assert.equal(results[0].hasDownloadableFile, true);
  } else {
    assert.fail('Expected a Resource search result before Subject and topic results.');
  }
});

test('Resource detail and related routes handle missing and empty results', async () => {
  await withTestServer(
    createApp({ apiRouter: createApiRouter(undefined, undefined, createTestResourceService()) }),
    async (url) => {
      const detail = await fetch(`${url}/api/v1/resources/res-101`);
      const detailBody = await detail.json();
      assert.equal(detail.status, 200);
      assert.deepEqual(detailBody.data, resourceFixture);

      const related = await fetch(`${url}/api/v1/resources/res-101/related`);
      const relatedBody = await related.json();
      assert.equal(related.status, 200);
      assert.deepEqual(relatedBody, { data: [] });

      const missing = await fetch(`${url}/api/v1/resources/missing`);
      const missingBody = await missing.json();
      assert.equal(missing.status, 404);
      assert.equal(missingBody.error.code, 'RESOURCE_NOT_FOUND');

      const invalid = await fetch(`${url}/api/v1/resources/not_a_slug`);
      assert.equal(invalid.status, 400);
    },
  );
});

test('Explore search validates filters and returns semantic result data', async () => {
  let receivedFilters: ExploreSearchFilters | undefined;
  const resourceService = createTestResourceService({
    searchExplore: async (filters) => {
      receivedFilters = filters;
      return [exploreFixture];
    },
  });

  await withTestServer(
    createApp({ apiRouter: createApiRouter(undefined, undefined, resourceService) }),
    async (url) => {
      const response = await fetch(
        `${url}/api/v1/explore/search?q=normalization&semester=2&subjectId=mca-201&type=notes`,
      );
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.deepEqual(receivedFilters, {
        q: 'normalization',
        semester: 2,
        subjectId: 'mca-201',
        type: 'notes',
      });
      assert.equal(body.data[0].kind, 'notes');
      assert.equal('actionUrl' in body.data[0], false);

      const invalid = await fetch(`${url}/api/v1/explore/search?q=test&type=curated`);
      assert.equal(invalid.status, 400);
    },
  );
});

test('Resource serialization hides drafts, private file references, and curated topic records', () => {
  const publishedResource: PopulatedResource = {
    slug: 'res-101',
    title: 'Private notes',
    type: 'notes',
    publicationStatus: 'published',
    description: 'Resource description',
    courseId: { slug: 'mca' },
    subjectId: { slug: 'mca-101' },
    semesterId: 1,
    fileUrl: 'https://private.example.test/object.pdf',
    storageKey: 'private/course/object.pdf',
    dateAdded: new Date('2025-01-15T00:00:00.000Z'),
    keywords: [],
  };

  const serialized = serializeResource(publishedResource);
  assert.ok(serialized);
  assert.equal('fileUrl' in serialized, false);
  assert.equal('storageKey' in serialized, false);

  assert.equal(
    serializeResource({ ...publishedResource, publicationStatus: 'draft' }),
    null,
  );
  assert.equal(
    serializeResource({ ...publishedResource, topicId: 'curated-topic' }),
    null,
  );

  const video = serializeResource({
    ...publishedResource,
    type: 'video',
    videoUrl: 'https://www.youtube.com/embed/vRwi_UcZGjU',
  });
  assert.equal(video?.videoUrl, 'https://www.youtube.com/embed/vRwi_UcZGjU');

  const unsafeVideo = serializeResource({
    ...publishedResource,
    type: 'video',
    videoUrl: 'https://attacker.example.test/embed/video',
  });
  assert.equal(unsafeVideo?.videoUrl, undefined);
});

test('Resource model defaults to draft and validates video URLs without Atlas access', async () => {
  const courseId = new Types.ObjectId();
  const subjectId = new Types.ObjectId();
  const fakeQuery = <T>(value: T) => ({
    select() {
      return this;
    },
    lean() {
      return Promise.resolve(value);
    },
  });
  mock.method(
    CourseModel,
    'findById',
    () =>
      fakeQuery({ semesters: [{ number: 1 }] }) as unknown as ReturnType<
        typeof CourseModel.findById
      >,
  );
  mock.method(
    SubjectModel,
    'findById',
    () =>
      fakeQuery({ courseId, semester: 1 }) as unknown as ReturnType<
        typeof SubjectModel.findById
      >,
  );

  const resourceData = {
    slug: 'res-501',
    title: 'Resource',
    type: 'notes' as const,
    description: 'Description',
    courseId,
    subjectId,
    semesterId: 1,
    keywords: [],
  };
  const draft = new ResourceModel(resourceData);
  assert.equal(draft.publicationStatus, 'draft');
  await assert.doesNotReject(draft.validate());
  assert.equal(ResourceModel.schema.path('storageKey')?.options.select, false);

  const missingVideoUrl = new ResourceModel({
    ...resourceData,
    slug: 'res-502',
    type: 'video',
  });
  await assert.rejects(missingVideoUrl.validate());

  const untrustedVideoUrl = new ResourceModel({
    ...resourceData,
    slug: 'res-503',
    type: 'video',
    videoUrl: 'https://attacker.example.test/video',
  });
  await assert.rejects(untrustedVideoUrl.validate());

  const validVideoUrl = new ResourceModel({
    ...resourceData,
    slug: 'res-506',
    type: 'video',
    videoUrl: 'https://www.youtube.com/embed/vRwi_UcZGjU',
  });
  await assert.doesNotReject(validVideoUrl.validate());

  const invalidType = new ResourceModel({ ...resourceData, slug: 'res-504' });
  invalidType.type = 'lab' as StoredResource['type'];
  await assert.rejects(invalidType.validate());
});

test('Resource relationship validation rejects mismatched course and subject records', async () => {
  const courseId = new Types.ObjectId();
  const subjectId = new Types.ObjectId();
  const otherCourseId = new Types.ObjectId();
  const fakeQuery = <T>(value: T) => ({
    select() {
      return this;
    },
    lean() {
      return Promise.resolve(value);
    },
  });

  mock.method(
    CourseModel,
    'findById',
    () =>
      fakeQuery({ semesters: [{ number: 1 }] }) as unknown as ReturnType<
        typeof CourseModel.findById
      >,
  );
  mock.method(
    SubjectModel,
    'findById',
    () =>
      fakeQuery({ courseId: otherCourseId, semester: 2 }) as unknown as ReturnType<
        typeof SubjectModel.findById
      >,
  );

  const resource = new ResourceModel({
    slug: 'res-505',
    title: 'Resource',
    type: 'notes',
    publicationStatus: 'draft',
    description: 'Description',
    courseId,
    subjectId,
    semesterId: 2,
    keywords: [],
  });
  const error = await resource.validate().then(
    () => null,
    (validationError: unknown) => validationError,
  );
  assert.ok(error);
  assert.match(error.errors.semesterId.message, /does not exist/);
  assert.match(error.errors.subjectId.message, /course and semester/);
});

test('catalog endpoints reject malformed identifiers and invalid pagination', async () => {
  await withTestServer(
    createApp({ apiRouter: createApiRouter(createTestCatalogService()) }),
    async (url) => {
      const invalidId = await fetch(`${url}/api/v1/subjects/not_a_valid_id`);
      const invalidIdBody = await invalidId.json();
      assert.equal(invalidId.status, 400);
      assert.equal(invalidIdBody.error.code, 'VALIDATION_ERROR');

      const invalidPagination = await fetch(`${url}/api/v1/courses?limit=101`);
      const invalidPaginationBody = await invalidPagination.json();
      assert.equal(invalidPagination.status, 400);
      assert.equal(invalidPaginationBody.error.code, 'VALIDATION_ERROR');
    },
  );
});

test('non-API routes continue to use the frontend SPA fallback', async () => {
  await withTestServer(createApp(), async (url) => {
    const response = await fetch(`${url}/existing-frontend-route`);

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
  });
});

test('unknown versioned API routes return JSON 404 responses', async () => {
  await withTestServer(createApp(), async (url) => {
    const response = await fetch(`${url}/api/v1/unknown`);
    const body = await response.json();

    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
    assert.deepEqual(body, {
      error: {
        code: 'NOT_FOUND',
        message: 'API route not found.',
      },
    });
  });
});

test('malformed JSON returns a structured JSON error', async () => {
  await withTestServer(createApp(), async (url) => {
    const response = await fetch(`${url}/api/v1/unknown`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"broken":',
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.deepEqual(body, {
      error: {
        code: 'INVALID_JSON',
        message: 'Request body contains malformed JSON.',
      },
    });
  });
});

test('request validation rejects invalid input with field details', async () => {
  const apiRouter = Router();
  apiRouter.post(
    '/validate',
    validateRequest({ body: z.object({ name: z.string().min(2) }) }),
    (_req, res) => res.json({ data: res.locals.validatedRequest }),
  );

  await withTestServer(createApp({ apiRouter }), async (url) => {
    const response = await fetch(`${url}/api/v1/validate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '' }),
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.equal(body.error.details[0].path[0], 'name');
  });
});

test('central error handler formats application errors consistently', async () => {
  const apiRouter = Router();
  apiRouter.get('/error', (_req, _res, next) => {
    next(new ApiError(422, 'TEST_ERROR', 'A controlled test error.'));
  });

  await withTestServer(createApp({ apiRouter }), async (url) => {
    const response = await fetch(`${url}/api/v1/error`);
    const body = await response.json();

    assert.equal(response.status, 422);
    assert.deepEqual(body, {
      error: {
        code: 'TEST_ERROR',
        message: 'A controlled test error.',
      },
    });
  });
});

test('unexpected errors return a safe generic response', async () => {
  const apiRouter = Router();
  apiRouter.get('/unexpected-error', (_req, _res, next) => {
    next(new Error('Sensitive internal diagnostic.'));
  });

  await withTestServer(createApp({ apiRouter }), async (url) => {
    const response = await fetch(`${url}/api/v1/unexpected-error`);
    const body = await response.json();

    assert.equal(response.status, 500);
    assert.deepEqual(body, {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred.',
      },
    });
    assert.equal(JSON.stringify(body).includes('Sensitive internal diagnostic.'), false);
  });
});
