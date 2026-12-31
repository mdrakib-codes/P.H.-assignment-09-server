import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/fixmate_test';
process.env.CLIENT_ORIGIN ||= 'http://localhost:3000';
process.env.BETTER_AUTH_URL ||= 'http://localhost:5000';
process.env.BETTER_AUTH_SECRET ||= 'test_better_auth_secret_0123456789';
process.env.JWT_SECRET ||= 'test_jwt_secret_0123456789_abcdefgh';
process.env.JWT_TTL_SECONDS = '900';

const express = (await import('express')).default;
const { tokenService, createTokenService } = await import('../src/services/token.service.js');
const { verifyToken } = await import('../src/middleware/verifyToken.js');
const { verifyCustomer } = await import('../src/middleware/verifyCustomer.js');
const { verifyTechnician } = await import('../src/middleware/verifyTechnician.js');
const { verifyAdmin } = await import('../src/middleware/verifyAdmin.js');
const { createAuthTokenRoutes } = await import('../src/routes/auth-token.routes.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { notFound } = await import('../src/middleware/notFound.js');
const { USER_ROLES } = await import('../src/validators/index.js');

const tokens = createTokenService({
  secret: process.env.JWT_SECRET,
  ttlSeconds: 900
});
const expiredTokens = createTokenService({
  secret: process.env.JWT_SECRET,
  ttlSeconds: -10
});
const wrongSecretTokens = createTokenService({
  secret: 'another_jwt_secret_0123456789_abcdefgh',
  ttlSeconds: 900
});

const actors = Object.freeze({
  customer: {
    id: '507f1f77bcf86cd799439011',
    email: 'customer@example.com',
    role: 'customer',
    name: 'Customer User'
  },
  technician: {
    id: '507f1f77bcf86cd799439012',
    email: 'technician@example.com',
    role: 'technician',
    name: 'Technician User'
  },
  admin: {
    id: '507f1f77bcf86cd799439013',
    email: 'admin@example.com',
    role: 'admin',
    name: 'Admin User'
  }
});

const roleMiddlewares = Object.freeze({
  customer: verifyCustomer,
  technician: verifyTechnician,
  admin: verifyAdmin
});

let sessionResult = null;
let sessionHeaders = null;
const canonicalUsers = new Map(
  Object.values(actors).map((actor) => [
    actor.email,
    { _id: actor.id, email: actor.email, role: actor.role, name: actor.name }
  ])
);

const respondActor = (req, res) => res.status(200).json({ success: true, data: { actor: req.actor } });
const bearer = (token) => ({ authorization: `Bearer ${token}` });
const readBody = async (response) => ({
  status: response.status,
  body: await response.json()
});
const assertUnauthorized = (result) => {
  assert.equal(result.status, 401);
  assert.equal(result.body.success, false);
  assert.equal(result.body.error.code, 'UNAUTHORIZED');
  assert.equal(result.body.message, 'Authentication required.');
};

const app = express();
app.use(express.json());
app.use(
  '/api/auth',
  createAuthTokenRoutes({
    getSession: async ({ headers }) => {
      sessionHeaders = headers;
      return sessionResult;
    },
    users: {
      findCanonicalActorByEmail: async (email) => canonicalUsers.get(email)
    },
    tokens
  })
);
app.get('/protected', verifyToken, respondActor);
app.post('/protected', verifyToken, respondActor);
for (const role of USER_ROLES) {
  app.get(`/${role}`, verifyToken, roleMiddlewares[role], respondActor);
  app.post(`/${role}`, verifyToken, roleMiddlewares[role], respondActor);
}
app.use(notFound);
app.use(errorHandler);

const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
});

test('missing authentication token returns a consistent 401', async () => {
  assertUnauthorized(await readBody(await fetch(`${baseUrl}/protected`)));
  assertUnauthorized(await readBody(await fetch(`${baseUrl}/customer`)));
});

test('invalid, wrong-secret and expired tokens return a consistent 401', async () => {
  const invalid = await readBody(
    await fetch(`${baseUrl}/protected`, { headers: bearer('not-a-jwt') })
  );
  const wrongSecret = await readBody(
    await fetch(`${baseUrl}/protected`, {
      headers: bearer(await wrongSecretTokens.sign(actors.customer))
    })
  );
  const expired = await readBody(
    await fetch(`${baseUrl}/protected`, {
      headers: bearer(await expiredTokens.sign(actors.customer))
    })
  );

  assertUnauthorized(invalid);
  assertUnauthorized(wrongSecret);
  assertUnauthorized(expired);
});

test('valid token sets req.actor only from verified authentication data', async () => {
  const token = await tokens.sign(actors.customer);
  const result = await readBody(
    await fetch(`${baseUrl}/protected`, {
      method: 'POST',
      headers: {
        ...bearer(token),
        'content-type': 'application/json',
        'x-user-id': actors.admin.id,
        'x-user-role': 'admin'
      },
      body: JSON.stringify({
        id: actors.admin.id,
        email: actors.admin.email,
        role: 'admin'
      })
    })
  );

  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data.actor, actors.customer);
});

test('each role middleware accepts only its canonical role', async () => {
  for (const role of USER_ROLES) {
    const result = await readBody(
      await fetch(`${baseUrl}/${role}`, {
        headers: bearer(await tokens.sign(actors[role]))
      })
    );

    assert.equal(result.status, 200, role);
    assert.equal(result.body.data.actor.role, role);
  }
});

test('wrong-role access returns 403', async () => {
  const result = await readBody(
    await fetch(`${baseUrl}/admin`, {
      method: 'POST',
      headers: {
        ...bearer(await tokens.sign(actors.customer)),
        'content-type': 'application/json',
        'x-user-role': 'admin'
      },
      body: JSON.stringify({ role: 'admin' })
    })
  );

  assert.equal(result.status, 403);
  assert.equal(result.body.success, false);
  assert.equal(result.body.error.code, 'FORBIDDEN');
  assert.match(result.body.message, /Admin access/);
});

test('JWT bridge signs canonical session user data and ignores client identity fields', async () => {
  sessionResult = {
    user: { id: actors.customer.id, email: actors.customer.email },
    session: { id: 'session-customer' }
  };
  sessionHeaders = null;

  const result = await readBody(
    await fetch(`${baseUrl}/api/auth/express-token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: 'better-auth.session_token=session-customer',
        'x-user-role': 'admin'
      },
      body: JSON.stringify({
        id: actors.admin.id,
        email: actors.admin.email,
        role: 'admin'
      })
    })
  );

  assert.equal(result.status, 200);
  assert.equal(result.body.data.tokenType, 'Bearer');
  assert.equal(result.body.data.expiresIn, 900);
  assert.equal(sessionHeaders?.get('cookie'), 'better-auth.session_token=session-customer');

  const payload = await tokens.verify(result.body.data.token);
  assert.deepEqual(payload, actors.customer);
});

test('JWT bridge rejects requests without a verified Better Auth session', async () => {
  sessionResult = null;

  assertUnauthorized(
    await readBody(
      await fetch(`${baseUrl}/api/auth/express-token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'admin' })
      })
    )
  );
});

test('tokenService signs and verifies actor claims with the configured secret', async () => {
  assert.equal(tokenService.issuer, 'fixmate-api');
  assert.equal(tokenService.audience, 'fixmate-private-api');
  assert.equal(tokenService.ttlSeconds, 900);
  assert.deepEqual(await tokens.verify(await tokens.sign(actors.technician)), actors.technician);
});
