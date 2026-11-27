import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import test, { mock } from 'node:test';
import {
  DeleteObjectsCommand,
  GetBucketAclCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { Express } from 'express';
import { createApp } from '../app';
import {
  B2StorageError,
  createB2S3Client,
  createB2S3ClientOptions,
  createB2Storage,
} from '../services/b2Storage';
import { MAX_PDF_SIZE_BYTES, sanitizeOriginalFilename, validatePdfUpload } from '../services/pdfValidation';
import { createResourceFileRouter } from '../routes/resourceFiles';
import { createAdminResourcesRouter } from '../routes/adminResources';
import type { AuthService } from '../services/auth';
import type { AdminResourceService } from '../services/adminResources';
import { serializeResource, type PopulatedResource } from '../serializers/resource';

const storageConfiguration = {
  keyId: 'test-key-id',
  applicationKey: 'test-application-key',
  bucketName: 'private-test-bucket',
  endpoint: 'https://s3.eu-central-003.backblazeb2.com',
  region: 'eu-central-003',
} as const;
const objectKey = `resources/${'a'.repeat(64)}.pdf`;
const primaryAdminId = '507f1f77bcf86cd799439011';
process.env.PRIMARY_ADMIN_USER_ID = primaryAdminId;
type S3Command = Parameters<S3Client['send']>[0];

function createValidPdf(): Buffer {
  const body = '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n';
  const xrefOffset = Buffer.byteLength(body);
  return Buffer.from(
    `${body}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 1 >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
}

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
        server.close(error => (error ? reject(error) : resolve()));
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

function createAuthService(
  role: 'student' | 'admin' | null,
  userId = primaryAdminId,
): AuthService {
  return {
    register: async () => { throw new Error('Not used in this test.'); },
    login: async () => { throw new Error('Not used in this test.'); },
    authenticate: async () => null,
    authenticatePrincipal: async token =>
      token && role
        ? {
            user: {
              id: userId,
              name: 'Test User',
              email: 'test@example.test',
              role,
            },
            role,
          }
        : null,
    updateProfile: async () => {
      throw new Error('Not used in this test.');
    },
  };
}

function createAdminResourceServiceStub(
  overrides: Partial<AdminResourceService> = {},
): AdminResourceService {
  return {
    listResources: async ({ page, limit }) => ({
      data: [],
      pagination: { page, limit, total: 0, totalPages: 0 },
    }),
    createResource: async () => { throw new Error('Not used in this test.'); },
    replaceFile: async () => { throw new Error('Not used in this test.'); },
    updateResource: async () => { throw new Error('Not used in this test.'); },
    deleteResource: async () => ({ cleanupPending: true }),
    processCleanupBatch: async () => {},
    startCleanupWorker: () => async () => {},
    ...overrides,
  };
}

test('B2 client is pinned to the approved HTTPS endpoint and region', async () => {
  const client = createB2S3Client(storageConfiguration);
  try {
    assert.equal(await client.config.region(), 'eu-central-003');
    assert.equal(client.config.forcePathStyle, true);
  } finally {
    client.destroy();
  }
  const options = createB2S3ClientOptions(storageConfiguration);
  assert.equal(options.endpoint, 'https://s3.eu-central-003.backblazeb2.com');
  assert.equal(options.region, 'eu-central-003');
  assert.equal(options.forcePathStyle, true);

  assert.throws(
    () => createB2S3Client({ ...storageConfiguration, endpoint: 'https://example.test' }),
    /approved endpoint/,
  );
});

test('PDF validation accepts a structurally signed PDF and normalizes its filename', () => {
  const buffer = createValidPdf();
  const filename = validatePdfUpload({
    buffer,
    mimetype: 'application/pdf',
    originalname: '..\\..\\notes.pdf',
    size: buffer.length,
  });
  assert.equal(filename, 'notes.pdf');
  assert.equal(sanitizeOriginalFilename('folder/unsafe:name.pdf'), 'unsafe_name.pdf');
});

test('PDF validation rejects oversized files, MIME spoofing, and invalid signatures', () => {
  const validPdf = createValidPdf();
  assert.throws(
    () => validatePdfUpload({
      buffer: Buffer.alloc(MAX_PDF_SIZE_BYTES + 1),
      mimetype: 'application/pdf',
      originalname: 'large.pdf',
      size: MAX_PDF_SIZE_BYTES + 1,
    }),
    error => error instanceof Error && error.name === 'ApiError',
  );
  assert.throws(
    () => validatePdfUpload({
      buffer: validPdf,
      mimetype: 'text/plain',
      originalname: 'notes.pdf',
      size: validPdf.length,
    }),
    /Only PDF files/,
  );
  assert.throws(
    () => validatePdfUpload({
      buffer: Buffer.from('%PDF-1.7\nnot a complete file\n%%EOF'),
      mimetype: 'application/pdf',
      originalname: 'fake.pdf',
      size: Buffer.byteLength('%PDF-1.7\nnot a complete file\n%%EOF'),
    }),
    /valid PDF/,
  );
});

test('B2 upload sends SSE-B2 and verifies object metadata before reporting success', async () => {
  const client = createB2S3Client(storageConfiguration);
  let putInput: PutObjectCommand['input'] | undefined;
  const sendMock = mock.method(client, 'send', async (command: S3Command) => {
    if (command instanceof GetBucketAclCommand) {
      return { Grants: [{ Grantee: { Type: 'CanonicalUser' } }] } as never;
    }
    if (command instanceof PutObjectCommand) {
      putInput = command.input;
      return {} as never;
    }
    if (command instanceof HeadObjectCommand) {
      return {
        ContentLength: createValidPdf().length,
        ContentType: 'application/pdf',
        ServerSideEncryption: 'AES256',
      } as never;
    }
    throw new Error('Unexpected mocked S3 command.');
  });
  const storage = createB2Storage(storageConfiguration, client);
  try {
    const pdf = createValidPdf();
    const result = await storage.uploadPdf(objectKey, pdf);
    assert.equal(putInput?.ServerSideEncryption, 'AES256');
    assert.equal(putInput?.ACL, undefined);
    assert.equal(result.contentLength, pdf.length);
    assert.equal(result.serverSideEncryption, 'AES256');
  } finally {
    sendMock.mock.restore();
    storage.close();
  }
});

test('B2 refuses group-readable buckets and surfaces upload failures', async () => {
  const client = createB2S3Client(storageConfiguration);
  const sendMock = mock.method(client, 'send', async (command: S3Command) => {
    if (command instanceof GetBucketAclCommand) {
      return { Grants: [{ Grantee: { Type: 'Group' } }] } as never;
    }
    throw new Error('Upload should not run for a non-private bucket.');
  });
  const storage = createB2Storage(storageConfiguration, client);
  try {
    await assert.rejects(
      storage.uploadPdf(objectKey, createValidPdf()),
      error => error instanceof B2StorageError && error.code === 'STORAGE_VERIFICATION_FAILED',
    );
  } finally {
    sendMock.mock.restore();
    storage.close();
  }

  const failingClient = createB2S3Client(storageConfiguration);
  const failureMock = mock.method(failingClient, 'send', async (command: S3Command) => {
    if (command instanceof GetBucketAclCommand) {
      return { Grants: [{ Grantee: { Type: 'CanonicalUser' } }] } as never;
    }
    if (command instanceof PutObjectCommand) throw new Error('credential details must not escape');
    throw new Error('Unexpected mocked S3 command.');
  });
  const failingStorage = createB2Storage(storageConfiguration, failingClient);
  try {
    await assert.rejects(
      failingStorage.uploadPdf(objectKey, createValidPdf()),
      error => error instanceof B2StorageError && error.code === 'STORAGE_OPERATION_FAILED',
    );
  } finally {
    failureMock.mock.restore();
    failingStorage.close();
  }
});

test('B2 cleanup deletes every exact-key version and is safe to repeat', async () => {
  const client: S3Client = createB2S3Client(storageConfiguration);
  let listCalls = 0;
  let deletedObjects: Array<{ Key?: string; VersionId?: string }> = [];
  const sendMock = mock.method(client, 'send', async (command: S3Command) => {
    if (command instanceof GetBucketAclCommand) {
      return { Grants: [{ Grantee: { Type: 'CanonicalUser' } }] } as never;
    }
    if (command instanceof ListObjectVersionsCommand) {
      listCalls += 1;
      return {
        IsTruncated: false,
        Versions: listCalls === 1
          ? [
              { Key: objectKey, VersionId: 'version-a' },
              { Key: `${objectKey}.other`, VersionId: 'unrelated' },
            ]
          : [],
        DeleteMarkers: listCalls === 1
          ? [{ Key: objectKey, VersionId: 'delete-marker' }]
          : [],
      } as never;
    }
    if (command instanceof DeleteObjectsCommand) {
      deletedObjects = command.input.Delete?.Objects ?? [];
      return { Deleted: deletedObjects } as never;
    }
    throw new Error('Unexpected mocked S3 command.');
  });
  const storage = createB2Storage(storageConfiguration, client);
  try {
    await storage.deleteAllVersions(objectKey);
    await storage.deleteAllVersions(objectKey);
    assert.equal(deletedObjects.length, 2);
    assert.deepEqual(
      deletedObjects.map(item => item.VersionId).sort(),
      ['delete-marker', 'version-a'],
    );
    assert.ok(deletedObjects.every(item => item.Key === objectKey));
  } finally {
    sendMock.mock.restore();
    storage.close();
  }
});

test('authenticated PDF endpoint streams ranges and denies public visitors', async () => {
  let receivedRange: string | undefined;
  const service = {
    getPdf: async (_slug: string, range?: string) => {
      receivedRange = range;
      return {
        body: Readable.from(['pdf-bytes']),
        statusCode: range ? 206 as const : 200 as const,
        contentLength: 9,
        contentRange: range ? 'bytes 0-8/9' : undefined,
        filename: 'notes.pdf',
      };
    },
  };
  const app = createApp({
    apiRouter: createResourceFileRouter(service, createAuthService('student')),
  });
  await withTestServer(app, async url => {
    const denied = await fetch(`${url}/api/v1/resources/notes/file`);
    assert.equal(denied.status, 401);

    const allowed = await fetch(`${url}/api/v1/resources/notes/file`, {
      headers: { cookie: 'syllora_session=valid', range: 'bytes=0-8' },
    });
    assert.equal(allowed.status, 206);
    assert.equal(receivedRange, 'bytes=0-8');
    assert.equal(allowed.headers.get('content-range'), 'bytes 0-8/9');
    assert.equal(allowed.headers.get('content-disposition')?.startsWith('inline;'), true);
    assert.equal(await allowed.text(), 'pdf-bytes');
  });
});

test('Admin resource routes reject students before invoking storage operations', async () => {
  let invoked = false;
  const service = createAdminResourceServiceStub({
    deleteResource: async () => {
      invoked = true;
      return { cleanupPending: true };
    },
  });
  const app = createApp({
    apiRouter: createAdminResourcesRouter(service, createAuthService('student')),
  });
  await withTestServer(app, async url => {
    const response = await fetch(`${url}/api/v1/admin/resources/notes`, {
      method: 'DELETE',
      headers: {
        cookie: 'syllora_session=valid',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ confirmation: 'DELETE' }),
    });
    assert.equal(response.status, 403);
    assert.equal(invoked, false);
  });
});

test('Admin resource listing passes supported search and filters to the service', async () => {
  let receivedFilters: Parameters<AdminResourceService['listResources']>[0] | undefined;
  const service = createAdminResourceServiceStub({
    listResources: async filters => {
      receivedFilters = filters;
      return {
        data: [],
        pagination: { page: filters.page, limit: filters.limit, total: 0, totalPages: 0 },
      };
    },
  });
  const app = createApp({
    apiRouter: createAdminResourcesRouter(service, createAuthService('admin', primaryAdminId)),
  });

  await withTestServer(app, async url => {
    const response = await fetch(
      `${url}/api/v1/admin/resources?page=2&limit=10&publicationStatus=published&type=solution&courseId=mca&subjectId=mca-101&q=database+systems`,
      { headers: { cookie: 'syllora_session=valid' } },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(receivedFilters, {
      page: 2,
      limit: 10,
      publicationStatus: 'published',
      type: 'solution',
      courseId: 'mca',
      subjectId: 'mca-101',
      q: 'database systems',
    });
  });
});

test('public resource serialization exposes only a file-availability flag', () => {
  const serialized = serializeResource({
    slug: 'private-notes',
    title: 'Private Notes',
    type: 'notes',
    publicationStatus: 'published',
    description: 'Resource description',
    courseId: { slug: 'mca' },
    subjectId: { slug: 'mca-101' },
    semesterId: 1,
    storageKey: objectKey,
    contentType: 'application/pdf',
    fileUrl: 'https://private.example.test/file.pdf',
    dateAdded: new Date('2025-01-01T00:00:00.000Z'),
    keywords: [],
  } satisfies PopulatedResource);

  assert.equal(serialized?.hasPdfFile, true);
  assert.equal('storageKey' in (serialized ?? {}), false);
  assert.equal('fileUrl' in (serialized ?? {}), false);
});
