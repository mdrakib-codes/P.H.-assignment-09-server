process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/fixmate_test';
process.env.CLIENT_ORIGIN ||= 'http://localhost:3000';
process.env.BETTER_AUTH_URL ||= 'http://localhost:5000';
process.env.BETTER_AUTH_SECRET ||= 'test_better_auth_secret_0123456789';
process.env.BETTER_AUTH_TRUSTED_ORIGINS = '';

import assert from 'node:assert/strict';
import { after, test } from 'node:test';

const { env } = await import('../src/config/env.js');
const {
  SIGNUP_ROLE_FIELD,
  auth,
  createBetterAuthOptions,
  createDeferredMongoAdapter,
  hashPasswordWithAssignmentRules,
  passwordComplexitySchema,
  preventRoleChangesThroughAuth,
  signupRoleSchema,
  supportsMongoTransactions
} = await import('../src/config/auth.js');
const { default: app } = await import('../src/app.js');

const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
});

test('Better Auth config uses the shared environment and model mapping', () => {
  const database = { id: 'test-adapter' };
  const options = createBetterAuthOptions({ database });

  assert.equal(options.database, database);
  assert.equal(options.baseURL, env.betterAuthUrl);
  assert.deepEqual(options.trustedOrigins, env.betterAuthTrustedOrigins);
  assert.equal(options.emailAndPassword.enabled, true);
  assert.equal(options.emailAndPassword.minPasswordLength, 6);
  assert.equal(options.emailAndPassword.maxPasswordLength, 128);
  assert.equal(options.emailAndPassword.password.hash, hashPasswordWithAssignmentRules);
  assert.equal(options.user.modelName, 'users');
  assert.equal(options.account.modelName, 'accounts');
  assert.equal(options.session.modelName, 'sessions');
  assert.equal(options.verification.modelName, 'verifications');
  assert.equal(options.advanced.useSecureCookies, false);
});

test('public signup role is validated independently from the canonical role field', () => {
  const options = createBetterAuthOptions({ database: { id: 'test-adapter' } });
  const field = options.user.additionalFields[SIGNUP_ROLE_FIELD];

  assert.equal(field.fieldName, 'role');
  assert.equal(field.defaultValue, 'customer');
  assert.equal(field.returned, false);
  assert.equal(field.input, true);
  assert.equal(field.validator.input, signupRoleSchema);
  assert.equal(options.user.additionalFields.role, undefined);
});

test('signup role normalization allows only customer and technician', () => {
  assert.equal(signupRoleSchema.parse('customer'), 'customer');
  assert.equal(signupRoleSchema.parse(' TECHNICIAN '), 'technician');
  assert.equal(signupRoleSchema.parse('admin'), 'customer');
  assert.equal(signupRoleSchema.parse('unknown'), 'customer');
});

test('Better Auth maps profile fields as read-only additional user fields', () => {
  const options = createBetterAuthOptions({ database: { id: 'test-adapter' } });

  for (const fieldName of ['phone', 'area', 'bio']) {
    const field = options.user.additionalFields[fieldName];

    assert.equal(field.type, 'string');
    assert.equal(field.required, false);
    assert.equal(field.input, false);
    assert.equal(field.returned, true);
    assert.equal(field.defaultValue, '');
  }
});

test('password complexity requires six characters with upper and lower case letters', () => {
  assert.equal(passwordComplexitySchema.safeParse('Abcdef').success, true);
  assert.equal(passwordComplexitySchema.safeParse('Abcde').success, false);
  assert.equal(passwordComplexitySchema.safeParse('abcdef').success, false);
  assert.equal(passwordComplexitySchema.safeParse('ABCDEF').success, false);
});

test('Better Auth password hashing enforces assignment complexity', async () => {
  const hash = await hashPasswordWithAssignmentRules('Abcdef');

  assert.notEqual(hash, 'Abcdef');
  assert.ok(hash.length > 0);

  await assert.rejects(
    () => hashPasswordWithAssignmentRules('abcdef'),
    (error) =>
      error.statusCode === 400 &&
      error.body?.code === 'PASSWORD_COMPLEXITY_REQUIRED' &&
      /uppercase/.test(error.body?.message)
  );
});

test('Better Auth user updates cannot change role', async () => {
  assert.equal(await preventRoleChangesThroughAuth({ name: 'Test User' }), undefined);
  await assert.rejects(
    () => preventRoleChangesThroughAuth({ [SIGNUP_ROLE_FIELD]: 'admin' }),
    (error) =>
      error.statusCode === 400 &&
      error.body?.code === 'PROTECTED_ROLE_FIELD' &&
      /Role cannot be changed/.test(error.body?.message)
  );
});

test('MongoDB transaction support follows replica set and sharded topologies', () => {
  assert.equal(supportsMongoTransactions({ setName: 'fixmate-rs' }), true);
  assert.equal(supportsMongoTransactions({ msg: 'isdbgrid' }), true);
  assert.equal(supportsMongoTransactions({ ok: 1 }), false);
  assert.equal(supportsMongoTransactions(), false);
});

test('deferred Mongo adapter exposes the adapter surface without requiring a live connection', () => {
  const adapter = createDeferredMongoAdapter()({});
  const methods = [
    'create',
    'findOne',
    'findMany',
    'count',
    'update',
    'updateMany',
    'delete',
    'deleteMany',
    'consumeOne',
    'incrementOne',
    'transaction'
  ];

  assert.equal(adapter.id, 'mongodb-adapter');

  for (const method of methods) {
    assert.equal(typeof adapter[method], 'function', method);
  }
});

test('Better Auth health endpoint is mounted through the Node handler', async () => {
  const response = await fetch(`${baseUrl}/api/auth/ok`);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.ok(auth.handler);
});

test('auth routes use exact-origin CORS with credentials', async () => {
  const allowed = await fetch(`${baseUrl}/api/auth/ok`, {
    headers: { origin: 'http://localhost:3000/' }
  });

  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:3000/');
  assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');

  const rejected = await fetch(`${baseUrl}/api/auth/ok`, {
    headers: { origin: 'https://evil.example.com' }
  });
  const rejectedBody = await rejected.json();

  assert.equal(rejected.status, 403);
  assert.equal(rejectedBody.error.code, 'ORIGIN_NOT_ALLOWED');
});

test('auth CORS preflight advertises credentialed write methods', async () => {
  const response = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: 'OPTIONS',
    headers: {
      origin: 'http://localhost:3000',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type'
    }
  });

  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
  assert.match(response.headers.get('access-control-allow-methods') || '', /POST/);
});
