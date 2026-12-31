process.env.NODE_ENV ||= 'test';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/fixmate_test';
process.env.CLIENT_ORIGIN ||= 'http://localhost:3000';
process.env.BETTER_AUTH_URL ||= 'http://localhost:5000';
process.env.BETTER_AUTH_SECRET ||= 'test_better_auth_secret_0123456789';
process.env.JWT_SECRET ||= 'test_jwt_secret_0123456789_abcdefgh';
process.env.JWT_TTL_SECONDS = '900';
process.env.STRIPE_SECRET_KEY ||= 'sk_test_private_routes';
process.env.STRIPE_WEBHOOK_SECRET ||= 'whsec_private_routes';

import assert from 'node:assert/strict';
import { after, test } from 'node:test';

const { createTokenService } = await import('../src/services/token.service.js');
const { bookingRepository, serviceRepository, userRepository } = await import(
  '../src/repositories/index.js'
);
const { default: app } = await import('../src/app.js');

const tokens = createTokenService({
  secret: process.env.JWT_SECRET,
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
const canonicalUsers = new Map(
  Object.values(actors).map((actor) => [
    actor.email,
    { _id: actor.id, email: actor.email, role: actor.role, name: actor.name }
  ])
);
const originals = Object.freeze({
  findCanonicalActorByEmail: userRepository.findCanonicalActorByEmail,
  findAllUsers: userRepository.findAll,
  findPublicTechnicianByEmail: userRepository.findPublicTechnicianByEmail,
  updateById: userRepository.updateById,
  findByCustomerEmail: bookingRepository.findByCustomerEmail,
  findByTechnicianEmail: serviceRepository.findByTechnicianEmail,
  findPublicById: serviceRepository.findPublicById
});
const calls = {
  bookingCustomerEmail: null,
  technicianServiceEmail: null,
  adminUsersListed: false,
  profileUserId: null,
  profileUpdate: null
};
const emptyPage = () => ({
  items: [],
  total: 0,
  page: 1,
  limit: 20,
  totalPages: 0
});

userRepository.findCanonicalActorByEmail = async (email) => canonicalUsers.get(email);

const readBody = async (response) => ({
  status: response.status,
  body: await response.json()
});
const bearer = (token) => ({ authorization: `Bearer ${token}` });
const sign = (role) => tokens.sign(actors[role]);
const request = async (method, path, { token, body, headers = {} } = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? bearer(token) : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });

  return readBody(response);
};
const assertUnauthorized = (result, message) => {
  assert.equal(result.status, 401, `${message}: ${JSON.stringify(result.body)}`);
  assert.equal(result.body.success, false, message);
  assert.equal(result.body.error.code, 'UNAUTHORIZED', message);
};
const assertForbidden = (result, message) => {
  assert.equal(result.status, 403, `${message}: ${JSON.stringify(result.body)}`);
  assert.equal(result.body.success, false, message);
  assert.equal(result.body.error.code, 'FORBIDDEN', message);
};

const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

after(async () => {
  userRepository.findCanonicalActorByEmail = originals.findCanonicalActorByEmail;
  userRepository.findAll = originals.findAllUsers;
  userRepository.findPublicTechnicianByEmail = originals.findPublicTechnicianByEmail;
  userRepository.updateById = originals.updateById;
  bookingRepository.findByCustomerEmail = originals.findByCustomerEmail;
  serviceRepository.findByTechnicianEmail = originals.findByTechnicianEmail;
  serviceRepository.findPublicById = originals.findPublicById;
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
});

test('every mounted private route requires bearer authentication', async () => {
  const privateRoutes = [
    ['POST', '/api/services'],
    ['GET', '/api/services/technician'],
    ['PATCH', '/api/services/64b7f1c2a3d4e5f60718293a/availability'],
    ['PATCH', '/api/services/64b7f1c2a3d4e5f60718293a'],
    ['DELETE', '/api/services/64b7f1c2a3d4e5f60718293a'],
    ['POST', '/api/bookings'],
    ['GET', '/api/bookings/my'],
    ['PATCH', '/api/bookings/64b7f1c2a3d4e5f60718293a/cancel'],
    ['GET', '/api/bookings/technician'],
    ['PATCH', '/api/bookings/64b7f1c2a3d4e5f60718293a/status'],
    ['GET', '/api/admin/users'],
    ['PATCH', '/api/admin/users/64b7f1c2a3d4e5f60718293a/role'],
    ['GET', '/api/admin/services'],
    ['PATCH', '/api/admin/services/64b7f1c2a3d4e5f60718293a/approval'],
    ['GET', '/api/admin/bookings'],
    ['GET', '/api/admin/payments'],
    ['PATCH', '/api/users/profile'],
    ['POST', '/api/uploads/imgbb'],
    ['POST', '/api/payments/create-checkout-session'],
    ['GET', '/api/payments/verify?session_id=cs_test_private_routes']
  ];

  for (const [method, path] of privateRoutes) {
    assertUnauthorized(await request(method, path), `${method} ${path}`);
  }
});

test('wrong-role access to mounted private routes returns 403', async () => {
  const forbiddenRequests = [
    ['GET', '/api/services/technician', 'customer'],
    ['POST', '/api/bookings', 'technician'],
    ['GET', '/api/bookings/my', 'admin'],
    ['GET', '/api/admin/users', 'customer'],
    ['POST', '/api/payments/create-checkout-session', 'technician']
  ];

  for (const [method, path, role] of forbiddenRequests) {
    const result = await request(method, path, {
      token: await sign(role),
      headers: { 'x-user-role': 'admin' }
    });
    assertForbidden(result, `${role} ${method} ${path}`);
  }
});

test('customer token reaches the mounted customer booking route', async () => {
  bookingRepository.findByCustomerEmail = async (email) => {
    calls.bookingCustomerEmail = email;
    return emptyPage();
  };

  const result = await request('GET', '/api/bookings/my', {
    token: await sign('customer')
  });

  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.success, true);
  assert.equal(calls.bookingCustomerEmail, actors.customer.email);
});

test('technician services route is mounted before the public service id route', async () => {
  serviceRepository.findByTechnicianEmail = async (email) => {
    calls.technicianServiceEmail = email;
    return emptyPage();
  };

  const result = await request('GET', '/api/services/technician', {
    token: await sign('technician')
  });

  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.success, true);
  assert.equal(calls.technicianServiceEmail, actors.technician.email);
});

test('public service detail remains available with the private services router mounted first', async () => {
  serviceRepository.findPublicById = async (id) => ({
    _id: id,
    title: 'Public Service',
    technicianEmail: actors.technician.email
  });
  userRepository.findPublicTechnicianByEmail = async () => ({
    name: 'Public Technician',
    image: '',
    area: 'Remote',
    bio: ''
  });

  const result = await request(
    'GET',
    '/api/services/64b7f1c2a3d4e5f60718293a'
  );

  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.success, true);
  assert.equal(result.body.service.title, 'Public Service');
  assert.equal(result.body.service.technician.name, 'Public Technician');
});

test('admin token reaches the mounted admin user list route', async () => {
  userRepository.findAll = async () => {
    calls.adminUsersListed = true;
    return emptyPage();
  };

  const result = await request('GET', '/api/admin/users', {
    token: await sign('admin')
  });

  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.success, true);
  assert.equal(calls.adminUsersListed, true);
});

test('profile route accepts any verified canonical role without client identity fields', async () => {
  userRepository.updateById = async (id, update) => {
    calls.profileUserId = id;
    calls.profileUpdate = update;
    return { ...actors.customer, ...update };
  };

  const result = await request('PATCH', '/api/users/profile', {
    token: await sign('customer'),
    body: { name: 'Updated Customer' },
    headers: { 'x-user-id': actors.admin.id }
  });

  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.success, true);
  assert.equal(calls.profileUserId, actors.customer.id);
  assert.deepEqual(calls.profileUpdate, { name: 'Updated Customer' });
});
