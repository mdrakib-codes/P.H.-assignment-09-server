import { randomBytes } from 'node:crypto';
import { CASE_INSENSITIVE_EMAIL_COLLATION } from '../db/collations.js';
import { isAtlasUri } from './demo.seed.js';

export const DEMO_ACCOUNT_CONFIRMATION_TOKEN = 'PROVISION_FIXMATE_DEMO_ACCOUNTS';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOCAL_MONGO_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

const isLocalMongoUri = (uri) => {
  try {
    return LOCAL_MONGO_HOSTS.has(new URL(uri).hostname);
  } catch {
    return false;
  }
};

export const checkDemoAccountProvisioningGuards = ({
  apply = false,
  confirmation = '',
  allowRemote = false,
  nodeEnv = 'development',
  mongodbUri = ''
} = {}) => {
  if (nodeEnv === 'production') {
    return { ok: false, reason: 'PRODUCTION_BLOCKED' };
  }
  if (apply && confirmation !== DEMO_ACCOUNT_CONFIRMATION_TOKEN) {
    return { ok: false, reason: 'PROVISIONING_NOT_CONFIRMED' };
  }
  if (apply && !isLocalMongoUri(mongodbUri) && !allowRemote) {
    return {
      ok: false,
      reason: isAtlasUri(mongodbUri) ? 'ATLAS_CONFIRMATION_REQUIRED' : 'REMOTE_CONFIRMATION_REQUIRED'
    };
  }

  return { ok: true };
};

export const parseDemoAccountProvisioningArgs = (argv = []) => {
  const result = { apply: false, confirmation: '', allowRemote: false };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === '--apply') {
      result.apply = true;
      continue;
    }
    if (argument === '--allow-remote') {
      result.allowRemote = true;
      continue;
    }
    if (argument === '--confirm') {
      result.confirmation = argv[index + 1] ?? '';
      index += 1;
      continue;
    }
    if (argument.startsWith('--confirm=')) {
      result.confirmation = argument.slice('--confirm='.length);
      continue;
    }

    throw new Error('Unknown demo-account provisioning argument.');
  }

  return result;
};

export const createDemoAccountDefinitions = ({
  customerEmail,
  adminEmail
} = {}) => {
  const normalizedCustomerEmail = String(customerEmail ?? '').trim().toLowerCase();
  const normalizedAdminEmail = String(adminEmail ?? '').trim().toLowerCase();

  if (
    !EMAIL_PATTERN.test(normalizedCustomerEmail) ||
    !EMAIL_PATTERN.test(normalizedAdminEmail) ||
    normalizedCustomerEmail === normalizedAdminEmail
  ) {
    throw new Error('Two distinct valid demo-account email addresses are required.');
  }

  return [
    {
      email: normalizedCustomerEmail,
      name: 'FixMate Demo Customer',
      role: 'customer'
    },
    {
      email: normalizedAdminEmail,
      name: 'FixMate Demo Admin',
      role: 'admin'
    }
  ];
};

export const generateDemoPassword = () => {
  let password;

  do {
    password = randomBytes(48).toString('base64url');
  } while (!/[a-z]/.test(password) || !/[A-Z]/.test(password));

  return password;
};

const hasCredentialAccount = async (accounts, user) =>
  Boolean(
    await accounts.findOne(
      {
        userId: { $in: [user._id, String(user._id)] },
        providerId: 'credential'
      },
      { projection: { _id: 1 } }
    )
  );

export const inspectDemoAccounts = async ({
  users,
  accounts,
  definitions
} = {}) => {
  if (typeof users?.findOne !== 'function' || typeof accounts?.findOne !== 'function') {
    throw new TypeError('Demo account inspection requires user and account collections.');
  }

  const results = [];

  for (const definition of definitions) {
    const user = await users.findOne(
      { email: definition.email },
      {
        collation: CASE_INSENSITIVE_EMAIL_COLLATION,
        projection: { _id: 1, role: 1 }
      }
    );

    if (!user) {
      results.push({ ...definition, status: 'available' });
      continue;
    }

    const credentialExists = await hasCredentialAccount(accounts, user);
    const matchesExpectedRole = user.role === definition.role;

    results.push({
      ...definition,
      status:
        credentialExists && matchesExpectedRole
          ? 'already-present'
          : 'conflict'
    });
  }

  return results;
};

export const provisionDemoAccounts = async ({
  users,
  accounts,
  signUpEmail,
  headers,
  definitions,
  generatePassword = generateDemoPassword,
  now = () => new Date()
} = {}) => {
  if (
    typeof users?.findOne !== 'function' ||
    typeof users?.updateOne !== 'function' ||
    typeof accounts?.findOne !== 'function' ||
    typeof signUpEmail !== 'function' ||
    !Array.isArray(definitions)
  ) {
    throw new TypeError('Demo account provisioning dependencies are incomplete.');
  }

  const inspected = await inspectDemoAccounts({ users, accounts, definitions });

  if (inspected.some((account) => account.status === 'conflict')) {
    throw new Error('An existing demo email has a conflicting role or missing credential account.');
  }

  const results = [];

  for (const account of inspected) {
    if (account.status === 'already-present') {
      results.push({ ...account });
      continue;
    }

    const password = generatePassword();

    if (
      typeof password !== 'string' ||
      password.length < 32 ||
      !/[a-z]/.test(password) ||
      !/[A-Z]/.test(password)
    ) {
      throw new Error('The generated demo password did not meet security requirements.');
    }

    const signUpResult = await signUpEmail({
      body: {
        name: account.name,
        email: account.email,
        password,
        signupRole: 'customer'
      },
      headers,
      returnHeaders: true
    });
    const createdUser = signUpResult?.response?.user ?? signUpResult?.user;

    if (!createdUser?.id) {
      throw new Error('Better Auth did not return the newly created user.');
    }

    const storedUser = await users.findOne(
      { email: account.email },
      {
        collation: CASE_INSENSITIVE_EMAIL_COLLATION,
        projection: { _id: 1, role: 1 }
      }
    );

    if (!storedUser || String(storedUser._id) !== String(createdUser.id)) {
      throw new Error('The Better Auth user could not be safely matched to its database record.');
    }

    if (account.role === 'admin') {
      const update = await users.updateOne(
        { _id: storedUser._id, role: 'customer' },
        { $set: { role: 'admin', updatedAt: now() } }
      );

      if (update.matchedCount !== 1) {
        throw new Error('The new admin role could not be safely assigned.');
      }
    } else if (storedUser.role !== 'customer') {
      throw new Error('Better Auth did not create the customer with the expected default role.');
    }

    const verifiedUser = await users.findOne(
      { _id: storedUser._id },
      { projection: { _id: 1, email: 1, role: 1 } }
    );

    if (verifiedUser?.role !== account.role) {
      throw new Error('The provisioned demo account role did not verify.');
    }

    results.push({
      email: account.email,
      role: account.role,
      status: 'created',
      password
    });
  }

  return results;
};
