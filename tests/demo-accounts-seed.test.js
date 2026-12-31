import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkDemoAccountProvisioningGuards,
  createDemoAccountDefinitions,
  DEMO_ACCOUNT_CONFIRMATION_TOKEN,
  generateDemoPassword,
  inspectDemoAccounts,
  parseDemoAccountProvisioningArgs,
  provisionDemoAccounts
} from '../src/seeds/demo-accounts.seed.js';

const definitions = createDemoAccountDefinitions({
  customerEmail: 'customer@example.test',
  adminEmail: 'admin@example.test'
});
const testPassword = 'aA'.repeat(32);
const testSignupResult = (id) => ({ response: { user: { id } }, status: 200 });

const makeCollections = ({ users = [], accounts = [] } = {}) => {
  const userDocuments = users.map((user) => ({ ...user }));
  const accountDocuments = accounts.map((account) => ({ ...account }));
  const userUpdates = [];

  return {
    userDocuments,
    accountDocuments,
    userUpdates,
    users: {
      async findOne(filter) {
        if (filter._id !== undefined) {
          return userDocuments.find((user) => String(user._id) === String(filter._id)) ?? null;
        }
        return (
          userDocuments.find(
            (user) => user.email.toLowerCase() === filter.email.toLowerCase()
          ) ?? null
        );
      },
      async updateOne(filter, update) {
        userUpdates.push({ filter, update });
        const user = userDocuments.find(
          (candidate) =>
            String(candidate._id) === String(filter._id) &&
            candidate.role === filter.role
        );
        if (!user) return { matchedCount: 0 };
        Object.assign(user, update.$set);
        return { matchedCount: 1 };
      }
    },
    accounts: {
      async findOne(filter) {
        const userIds = filter.userId.$in.map(String);
        return (
          accountDocuments.find(
            (account) =>
              userIds.includes(String(account.userId)) &&
              account.providerId === filter.providerId
          ) ?? null
        );
      }
    }
  };
};

test('remote account writes require an explicit apply, confirmation, and remote acknowledgement', () => {
  const base = {
    apply: true,
    confirmation: DEMO_ACCOUNT_CONFIRMATION_TOKEN,
    nodeEnv: 'development',
    mongodbUri: 'mongodb+srv://user:password@example.mongodb.net/fixmate'
  };

  assert.deepEqual(checkDemoAccountProvisioningGuards(base), {
    ok: false,
    reason: 'ATLAS_CONFIRMATION_REQUIRED'
  });
  assert.deepEqual(checkDemoAccountProvisioningGuards({ ...base, allowRemote: true }), {
    ok: true
  });
  assert.deepEqual(
    checkDemoAccountProvisioningGuards({ ...base, allowRemote: true, nodeEnv: 'production' }),
    { ok: false, reason: 'PRODUCTION_BLOCKED' }
  );
  assert.deepEqual(
    checkDemoAccountProvisioningGuards({
      ...base,
      allowRemote: true,
      confirmation: ''
    }),
    { ok: false, reason: 'PROVISIONING_NOT_CONFIRMED' }
  );
});

test('demo account definitions normalize distinct valid emails', () => {
  const normalized = createDemoAccountDefinitions({
    customerEmail: ' Customer@Example.Test ',
    adminEmail: ' Admin@Example.Test '
  });

  assert.deepEqual(
    normalized.map(({ email, role }) => ({ email, role })),
    [
      { email: 'customer@example.test', role: 'customer' },
      { email: 'admin@example.test', role: 'admin' }
    ]
  );
  assert.throws(
    () =>
      createDemoAccountDefinitions({
        customerEmail: 'same@example.test',
        adminEmail: 'SAME@example.test'
      }),
    /distinct valid/
  );
});

test('generated passwords meet Better Auth complexity and have high entropy length', () => {
  const password = generateDemoPassword();

  assert.ok(password.length >= 32);
  assert.match(password, /[a-z]/);
  assert.match(password, /[A-Z]/);
});

test('provisioning creates Better Auth credentials and grants admin only after signup', async () => {
  const stores = makeCollections();
  const signupCalls = [];
  const results = await provisionDemoAccounts({
    ...stores,
    definitions,
    generatePassword: () => testPassword,
    signUpEmail: async ({ body }) => {
      signupCalls.push(body);
      const user = {
        _id: `user-${signupCalls.length}`,
        email: body.email,
        role: body.signupRole,
        name: body.name
      };
      stores.userDocuments.push(user);
      stores.accountDocuments.push({
        userId: user._id,
        providerId: 'credential'
      });
      return testSignupResult(user._id);
    },
    now: () => new Date('2026-12-31T00:00:00.000Z')
  });

  assert.deepEqual(
    signupCalls.map(({ email, signupRole }) => ({ email, signupRole })),
    definitions.map(({ email }) => ({ email, signupRole: 'customer' }))
  );
  assert.deepEqual(
    stores.userDocuments.map(({ email, role }) => ({ email, role })),
    [
      { email: definitions[0].email, role: 'customer' },
      { email: definitions[1].email, role: 'admin' }
    ]
  );
  assert.equal(stores.userUpdates.length, 1);
  assert.equal(stores.userUpdates[0].filter.role, 'customer');
  assert.deepEqual(
    results.map(({ email, role, status, password }) => ({
      email,
      role,
      status,
      password
    })),
    definitions.map(({ email, role }) => ({
      email,
      role,
      status: 'created',
      password: testPassword
    }))
  );
});

test('existing credential accounts are left unchanged and never have passwords reset', async () => {
  const existingUsers = definitions.map((account, index) => ({
    _id: `existing-${index}`,
    email: account.email,
    role: account.role
  }));
  const stores = makeCollections({
    users: existingUsers,
    accounts: existingUsers.map((user) => ({
      userId: user._id,
      providerId: 'credential',
      password: 'unchanged-hash'
    }))
  });
  let signUpCalls = 0;
  const results = await provisionDemoAccounts({
    ...stores,
    definitions,
    signUpEmail: async () => {
      signUpCalls += 1;
    },
    generatePassword: () => {
      throw new Error('Existing users must not receive generated passwords.');
    }
  });

  assert.equal(signUpCalls, 0);
  assert.equal(stores.userUpdates.length, 0);
  assert.ok(stores.accountDocuments.every((account) => account.password === 'unchanged-hash'));
  assert.ok(results.every((account) => account.status === 'already-present'));
  assert.ok(results.every((account) => !('password' in account)));
});

test('a conflicting existing account aborts before creating or changing either account', async () => {
  const stores = makeCollections({
    users: [{ _id: 'existing-customer', email: definitions[0].email, role: 'admin' }],
    accounts: [{ userId: 'existing-customer', providerId: 'credential' }]
  });
  let signUpCalls = 0;

  await assert.rejects(
    () =>
      provisionDemoAccounts({
        ...stores,
        definitions,
        signUpEmail: async () => {
          signUpCalls += 1;
        },
        generatePassword: () => testPassword
      }),
    /conflicting role or missing credential/
  );
  assert.equal(signUpCalls, 0);
  assert.equal(stores.userUpdates.length, 0);
  assert.deepEqual(
    await inspectDemoAccounts({ ...stores, definitions }).then((result) =>
      result.map((account) => account.status)
    ),
    ['conflict', 'available']
  );
});

test('provisioning CLI flags require explicit confirmation for writes', () => {
  assert.deepEqual(
    parseDemoAccountProvisioningArgs([
      '--apply',
      '--confirm',
      DEMO_ACCOUNT_CONFIRMATION_TOKEN,
      '--allow-remote'
    ]),
    {
      apply: true,
      confirmation: DEMO_ACCOUNT_CONFIRMATION_TOKEN,
      allowRemote: true
    }
  );
  assert.throws(() => parseDemoAccountProvisioningArgs(['--force']), /Unknown/);
});
