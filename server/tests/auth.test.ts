import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import type { Express } from 'express';
import bcrypt from 'bcrypt';
import { createApp } from '../app';
import { createRequirePrimaryAdmin } from '../middleware/authentication';
import { createApiRouter } from '../routes';
import {
  DatabaseConnectionError,
  formatProvisioningDatabaseFailure,
} from '../utils/provisioningDiagnostics';
import { promotePrimaryAdminTarget } from '../scripts/primaryAdminGuard';
import type { AdminDashboardService } from '../services/adminDashboard';
import UserModel from '../models/User';
import {
  createAuthService,
  type AuthCourseRecord,
  type AuthRepository,
  type AuthUserRecord,
  type NewAuthUser,
} from '../services/auth';

const testSecret = 'test-secret-with-at-least-thirty-two-characters';
const primaryAdminUserId = '6afbe06c1f4d8fcdadfd3285';
const otherAdminUserId = '507f1f77bcf86cd799439012';
const studentUserId = '507f1f77bcf86cd799439013';
process.env.PRIMARY_ADMIN_USER_ID = primaryAdminUserId;

const course: AuthCourseRecord = {
  id: 'course-object-id',
  slug: 'mca',
  code: 'MCA',
  name: 'Master of Computer Applications',
  status: 'active',
  semesters: [1, 2, 3, 4],
};

function createMemoryRepository(
  userIdForSequence: (sequence: number) => string = (sequence) => `test-user-${sequence}`,
) {
  const users = new Map<string, AuthUserRecord>();
  let nextId = 1;

  const repository: AuthRepository = {
    findCourseBySlug: async (slug) => (slug === course.slug ? course : null),
    findCourseById: async (id) => (id === course.id ? course : null),
    findUserByEmail: async (email, includePasswordHash = false) => {
      const user = users.get(email);
      if (!user) {
        return null;
      }
      return includePasswordHash ? { ...user } : { ...user, passwordHash: undefined };
    },
    findUserById: async (id) => [...users.values()].find((user) => user.id === id) ?? null,
    createUser: async (input: NewAuthUser) => {
      if (users.has(input.email)) {
        throw Object.assign(new Error('duplicate key'), { code: 11000 });
      }
      const user: AuthUserRecord = {
        ...input,
        id: userIdForSequence(nextId++),
        role: 'student',
        status: 'active',
      };
      users.set(user.email, user);
      return { ...user };
    },
    updateUserById: async (id, update) => {
      const user = [...users.values()].find((candidate) => candidate.id === id);
      if (!user) {
        return null;
      }
      const updatedUser = { ...user, ...update };
      users.set(updatedUser.email, updatedUser);
      return { ...updatedUser };
    },
  };

  return { repository, users };
}

function runEnvironmentValidation(primaryAdminId?: string): ReturnType<typeof spawnSync> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MONGODB_URI: 'mongodb://127.0.0.1:27017/syllora-test',
    JWT_SECRET: testSecret,
    DOTENV_CONFIG_PATH: `${process.cwd()}/.env-do-not-load-for-primary-admin-test`,
    DOTENV_CONFIG_QUIET: 'true',
    B2_KEY_ID: 'test-key-id',
    B2_APPLICATION_KEY: 'test-application-key',
    B2_BUCKET_NAME: 'test-bucket',
    B2_ENDPOINT: 'https://s3.eu-central-003.backblazeb2.com',
  };
  if (primaryAdminId === undefined) {
    delete env.PRIMARY_ADMIN_USER_ID;
  } else {
    env.PRIMARY_ADMIN_USER_ID = primaryAdminId;
  }
  return spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      "await import('./server/config/env.ts')",
    ],
    { cwd: process.cwd(), env, encoding: 'utf8' },
  );
}

test('server configuration rejects a missing or invalid primary Admin ID at startup', () => {
  for (const invalidId of [undefined, '', 'not-an-object-id', '6afbe06c1f4d8fcdadfd328']) {
    const result = runEnvironmentValidation(invalidId);
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}${result.stderr}`, /PRIMARY_ADMIN_USER_ID/);
  }
});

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

function registrationBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Aman Sharma',
    email: 'Aman@example.edu',
    studentId: '0827CA231012',
    collegeName: 'SIT',
    courseId: 'mca',
    semester: 1,
    password: 'secure-password-2026',
    ...overrides,
  };
}

test('registration hashes passwords, returns a safe profile, and rejects duplicate email', async () => {
  const { repository, users } = createMemoryRepository();
  const service = createAuthService(repository, testSecret);
  const app = createApp({ apiRouter: createApiRouter(undefined, service) });

  await withTestServer(app, async (url) => {
    const response = await fetch(`${url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(registrationBody()),
    });
    const body = await response.json();
    const registeredUser = [...users.values()][0];

    assert.equal(response.status, 201);
    assert.equal(body.data.id, 'test-user-1');
    assert.equal(body.data.course, 'MCA (Master of Computer Applications)');
    assert.equal('password' in body.data, false);
    assert.equal('passwordHash' in body.data, false);
    assert.equal(body.data.role, 'student');
    assert.notEqual(registeredUser.passwordHash, 'secure-password-2026');
    assert.equal(await bcrypt.compare('secure-password-2026', registeredUser.passwordHash ?? ''), true);
    assert.match(response.headers.get('set-cookie') ?? '', /HttpOnly/i);

    const duplicateResponse = await fetch(`${url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(registrationBody()),
    });
    const duplicateBody = await duplicateResponse.json();
    assert.equal(duplicateResponse.status, 409);
    assert.equal(duplicateBody.error.code, 'EMAIL_ALREADY_REGISTERED');
  });
});

test('registration and login work without academic details', async () => {
  const { repository, users } = createMemoryRepository();
  const service = createAuthService(repository, testSecret);
  const app = createApp({ apiRouter: createApiRouter(undefined, service) });

  await withTestServer(app, async (url) => {
    const registration = await fetch(`${url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'New Student',
        email: 'new-student@example.edu',
        password: 'secure-password-2026',
      }),
    });
    const registeredBody = await registration.json();
    const storedUser = users.get('new-student@example.edu');

    assert.equal(registration.status, 201);
    assert.equal(registeredBody.data.name, 'New Student');
    assert.equal(registeredBody.data.role, 'student');
    assert.equal(registeredBody.data.studentId, undefined);
    assert.equal(registeredBody.data.course, undefined);
    assert.equal(registeredBody.data.semester, undefined);
    assert.equal(registeredBody.data.collegeName, undefined);
    assert.equal(storedUser?.role, 'student');
    assert.equal(storedUser?.studentId, undefined);
    assert.equal(storedUser?.courseId, undefined);
    assert.equal(storedUser?.semester, undefined);

    const login = await fetch(`${url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'new-student@example.edu',
        password: 'secure-password-2026',
      }),
    });
    assert.equal(login.status, 200);
    assert.equal((await login.json()).data.email, 'new-student@example.edu');
  });
});

test('student ID uniqueness applies only when institution and student ID are present', () => {
  const studentIdIndex = UserModel.schema
    .indexes()
    .find(([keys]) => 'studentId' in keys);

  assert.ok(studentIdIndex);
  assert.deepEqual(studentIdIndex[1].partialFilterExpression, {
    collegeName: { $type: 'string' },
    studentId: { $type: 'string' },
  });
  assert.equal(studentIdIndex[1].unique, true);
});

test('login rejects invalid credentials and supports authenticated session and logout', async () => {
  const { repository } = createMemoryRepository();
  const service = createAuthService(repository, testSecret);
  const app = createApp({ apiRouter: createApiRouter(undefined, service) });

  await withTestServer(app, async (url) => {
    await fetch(`${url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(registrationBody({ email: 'student@example.edu' })),
    });

    const invalidLogin = await fetch(`${url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'student@example.edu', password: 'wrong-password' }),
    });
    const invalidBody = await invalidLogin.json();
    assert.equal(invalidLogin.status, 401);
    assert.equal(invalidBody.error.code, 'INVALID_CREDENTIALS');

    const login = await fetch(`${url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'STUDENT@example.edu',
        password: 'secure-password-2026',
        rememberMe: false,
      }),
    });
    const loginBody = await login.json();
    const cookie = login.headers.get('set-cookie')?.split(';')[0];

    assert.equal(login.status, 200);
    assert.equal(loginBody.data.email, 'student@example.edu');
    assert.equal(loginBody.data.role, 'student');
    assert.equal('passwordHash' in loginBody.data, false);
    assert.ok(cookie?.startsWith('syllora_session='));

    const me = await fetch(`${url}/api/v1/users/me`, {
      headers: { cookie: cookie ?? '' },
    });
    const meBody = await me.json();
    assert.equal(me.status, 200);
    assert.equal(meBody.data.id, 'test-user-1');
    assert.equal('passwordHash' in meBody.data, false);

    const logout = await fetch(`${url}/api/v1/auth/logout`, { method: 'POST' });
    assert.equal(logout.status, 204);

    const unauthenticated = await fetch(`${url}/api/v1/users/me`);
    assert.equal(unauthenticated.status, 401);

    const invalidSession = await fetch(`${url}/api/v1/users/me`, {
      headers: { cookie: 'syllora_session=invalid-token' },
    });
    assert.equal(invalidSession.status, 401);
  });
});

test('registration validates input and does not allow assigning an admin role', async () => {
  const service = createAuthService(createMemoryRepository().repository, testSecret);
  const app = createApp({ apiRouter: createApiRouter(undefined, service) });

  await withTestServer(app, async (url) => {
    const response = await fetch(`${url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(registrationBody({ role: 'admin' })),
    });
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.error.code, 'VALIDATION_ERROR');
  });
});

test('only the active primary Admin is authorized by the current database principal', async () => {
  const { repository, users } = createMemoryRepository((sequence) => {
    if (sequence === 1) return primaryAdminUserId;
    if (sequence === 2) return otherAdminUserId;
    return studentUserId;
  });
  const service = createAuthService(repository, testSecret);
  const apiRouter = createApiRouter(undefined, service);
  apiRouter.get('/admin/probe', createRequirePrimaryAdmin(service, primaryAdminUserId), (_req, res) => {
    res.json({ data: 'admin access granted' });
  });
  const app = createApp({ apiRouter });

  await withTestServer(app, async (url) => {
    const unauthenticated = await fetch(`${url}/api/v1/admin/probe`);
    assert.equal(unauthenticated.status, 401);

    async function register(email: string) {
      const response = await fetch(`${url}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(registrationBody({ email })),
      });
      assert.equal(response.status, 201);
      return response.headers.get('set-cookie')?.split(';')[0] ?? '';
    }

    const primaryCookie = await register('primary-admin@example.edu');
    const otherAdminCookie = await register('other-admin@example.edu');
    const studentCookie = await register('student-user@example.edu');
    const primary = users.get('primary-admin@example.edu');
    const otherAdmin = users.get('other-admin@example.edu');
    assert.ok(primary);
    assert.ok(otherAdmin);
    users.set(primary.email, { ...primary, role: 'admin' });
    users.set(otherAdmin.email, { ...otherAdmin, role: 'admin' });

    const primaryAccess = await fetch(`${url}/api/v1/admin/probe`, {
      headers: { cookie: primaryCookie },
    });
    assert.equal(primaryAccess.status, 200);
    assert.equal((await primaryAccess.json()).data, 'admin access granted');

    const otherAdminAccess = await fetch(`${url}/api/v1/admin/probe`, {
      headers: { cookie: otherAdminCookie },
    });
    assert.equal(otherAdminAccess.status, 403);

    const studentAccess = await fetch(`${url}/api/v1/admin/probe`, {
      headers: { cookie: studentCookie },
    });
    assert.equal(studentAccess.status, 403);

    users.set(primary.email, { ...primary, role: 'admin', status: 'suspended' });
    const inactiveAccess = await fetch(`${url}/api/v1/admin/probe`, {
      headers: { cookie: primaryCookie },
    });
    assert.equal(inactiveAccess.status, 401);
  });
});

test('Admin dashboard API is available only to authenticated Admin users', async () => {
  const { repository, users } = createMemoryRepository(() => primaryAdminUserId);
  const service = createAuthService(repository, testSecret);
  const dashboardService: AdminDashboardService = {
    getDashboard: async () => ({
      resourceCounts: {
        total: 3,
        published: 2,
        draft: 1,
        unpublished: 0,
        cleanupPending: 0,
        deletedAllTime: 0,
      },
      recentActivity: [],
    }),
  };
  const app = createApp({
    apiRouter: createApiRouter(undefined, service, undefined, dashboardService),
  });

  await withTestServer(app, async (url) => {
    const visitorResponse = await fetch(`${url}/api/v1/admin/dashboard`);
    assert.equal(visitorResponse.status, 401);

    const registration = await fetch(`${url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(registrationBody({ email: 'dashboard-test@example.edu' })),
    });
    const cookie = registration.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie?.startsWith('syllora_session='));

    const studentResponse = await fetch(`${url}/api/v1/admin/dashboard`, {
      headers: { cookie: cookie ?? '' },
    });
    assert.equal(studentResponse.status, 403);

    const student = users.get('dashboard-test@example.edu');
    assert.ok(student);
    users.set(student.email, { ...student, role: 'admin' });

    const adminResponse = await fetch(`${url}/api/v1/admin/dashboard`, {
      headers: { cookie: cookie ?? '' },
    });
    const adminBody = await adminResponse.json();
    assert.equal(adminResponse.status, 200);
    assert.deepEqual(adminBody.data.resourceCounts, {
      total: 3,
      published: 2,
      draft: 1,
      unpublished: 0,
      cleanupPending: 0,
      deletedAllTime: 0,
    });
    assert.deepEqual(adminBody.data.recentActivity, []);
  });
});

test('provisioning diagnostics report stage and safe database error details only', () => {
  const connectionError = new DatabaseConnectionError(
    Object.assign(
      new Error('mongodb://user:password@cluster.example/database'),
      { name: 'MongoServerSelectionError', code: 'ETIMEDOUT' },
    ),
  );
  const connectionDiagnostic = formatProvisioningDatabaseFailure(
    'MongoDB connection',
    connectionError,
  );

  assert.equal(
    connectionDiagnostic,
    'Admin provisioning failed during MongoDB connection (MongoServerSelectionError, code ETIMEDOUT).',
  );
  assert.doesNotMatch(connectionDiagnostic, /password|cluster\.example|mongodb:\/\//i);

  const lookupDiagnostic = formatProvisioningDatabaseFailure(
    'Target student account lookup',
    Object.assign(new Error('private database details'), { code: 11000 }),
  );
  assert.equal(
    lookupDiagnostic,
    'Admin provisioning failed during Target student account lookup (Error, code 11000).',
  );
  assert.doesNotMatch(lookupDiagnostic, /private database details/i);

  const untrustedCodeDiagnostic = formatProvisioningDatabaseFailure(
    'Admin role update',
    Object.assign(new Error('failure'), { code: 'mongodb://hidden-secret' }),
  );
  assert.equal(
    untrustedCodeDiagnostic,
    'Admin provisioning failed during Admin role update (Error).',
  );

  for (const stage of [
    'Existing Admin lookup',
    'MongoDB disconnection',
  ] as const) {
    assert.ok(
      formatProvisioningDatabaseFailure(stage, new Error('redacted')).includes(
        `during ${stage} (Error).`,
      ),
    );
  }
});

test('provisioning refuses to promote a target that is not the primary Admin', async () => {
  let promotionAttempted = false;

  await assert.rejects(
    promotePrimaryAdminTarget(otherAdminUserId, primaryAdminUserId, async () => {
      promotionAttempted = true;
    }),
    /does not match PRIMARY_ADMIN_USER_ID/,
  );

  assert.equal(promotionAttempted, false);
});

test('profile updates persist editable fields and reject unauthenticated or protected updates', async () => {
  const { repository, users } = createMemoryRepository();
  const service = createAuthService(repository, testSecret);
  const app = createApp({ apiRouter: createApiRouter(undefined, service) });

  await withTestServer(app, async (url) => {
    const unauthenticatedUpdate = await fetch(`${url}/api/v1/users/me`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Updated Student' }),
    });
    assert.equal(unauthenticatedUpdate.status, 401);

    const registration = await fetch(`${url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(registrationBody({ email: 'profile@example.edu' })),
    });
    const cookie = registration.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie?.startsWith('syllora_session='));

    const updated = await fetch(`${url}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: cookie ?? '',
      },
      body: JSON.stringify({
        name: 'Updated Student',
        collegeName: 'Updated Institute',
        semester: 2,
      }),
    });
    const updatedBody = await updated.json();
    assert.equal(updated.status, 200);
    assert.equal(updatedBody.data.name, 'Updated Student');
    assert.equal(updatedBody.data.collegeName, 'Updated Institute');
    assert.equal(updatedBody.data.semester, 2);
    assert.equal('passwordHash' in updatedBody.data, false);

    const storedUser = users.get('profile@example.edu');
    assert.equal(storedUser?.name, 'Updated Student');
    assert.equal(storedUser?.collegeName, 'Updated Institute');
    assert.equal(storedUser?.semester, 2);

    const protectedUpdate = await fetch(`${url}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: cookie ?? '',
      },
      body: JSON.stringify({
        name: 'Should Not Persist',
        email: 'changed@example.edu',
        role: 'admin',
        status: 'suspended',
        password: 'new-password',
        passwordHash: 'not-a-real-hash',
        courseId: 'another-course',
        id: 'another-user',
      }),
    });
    assert.equal(protectedUpdate.status, 400);
    assert.equal(users.get('profile@example.edu')?.name, 'Updated Student');

    const invalidSemester = await fetch(`${url}/api/v1/users/me`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: cookie ?? '',
      },
      body: JSON.stringify({ semester: 5 }),
    });
    assert.equal(invalidSemester.status, 400);
    assert.equal(users.get('profile@example.edu')?.semester, 2);

    const refreshedProfile = await fetch(`${url}/api/v1/users/me`, {
      headers: { cookie: cookie ?? '' },
    });
    const refreshedBody = await refreshedProfile.json();
    assert.equal(refreshedProfile.status, 200);
    assert.equal(refreshedBody.data.name, 'Updated Student');
    assert.equal(refreshedBody.data.collegeName, 'Updated Institute');
    assert.equal(refreshedBody.data.semester, 2);
  });
});
