import { mongodbAdapter } from '@better-auth/mongo-adapter';
import { APIError, betterAuth } from 'better-auth';
import { hashPassword as hashBetterAuthPassword } from 'better-auth/crypto';
import { z } from 'zod';
import { connectDatabase, getDb, getMongoClient } from './database.js';
import { env } from './env.js';
import { PUBLIC_ROLES } from '../validators/user.validator.js';

export const SIGNUP_ROLE_FIELD = 'signupRole';

export const signupRoleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.enum(PUBLIC_ROLES).catch('customer'));

export const passwordComplexitySchema = z
  .string()
  .min(6, 'Password must be at least 6 characters.')
  .max(128, 'Password must be at most 128 characters.')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter.')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter.');

export const hashPasswordWithAssignmentRules = async (password) => {
  const hash = await hashBetterAuthPassword(password);
  const parsed = passwordComplexitySchema.safeParse(password);

  if (!parsed.success) {
    throw APIError.fromStatus(400, {
      code: 'PASSWORD_COMPLEXITY_REQUIRED',
      message: parsed.error.issues[0]?.message || 'Password does not meet complexity requirements.'
    });
  }

  return hash;
};

export const supportsMongoTransactions = ({ setName, msg } = {}) =>
  Boolean(setName || msg === 'isdbgrid');

export const preventRoleChangesThroughAuth = async (user) => {
  if (SIGNUP_ROLE_FIELD in user) {
    throw APIError.fromStatus(400, {
      code: 'PROTECTED_ROLE_FIELD',
      message: 'Role cannot be changed through Better Auth user updates.'
    });
  }
};

const adapterMethodNames = [
  'create',
  'findOne',
  'findMany',
  'count',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'consumeOne',
  'incrementOne'
];

export const createDeferredMongoAdapter = () => {
  let adapterPromise;

  const resolveAdapter = async (options) => {
    if (!adapterPromise) {
      adapterPromise = (async () => {
        await connectDatabase();
        const client = getMongoClient();
        let transactionSupported = false;

        try {
          const topology = await client.db('admin').command({ hello: 1 });
          transactionSupported = supportsMongoTransactions(topology);
        } catch {}

        return mongodbAdapter(getDb(), {
          client: transactionSupported ? client : undefined,
          transaction: transactionSupported
        })(options);
      })().catch((error) => {
        adapterPromise = undefined;
        throw error;
      });
    }

    return adapterPromise;
  };

  return (options) => {
    const methods = Object.fromEntries(
      adapterMethodNames.map((name) => [
        name,
        async (...args) => (await resolveAdapter(options))[name](...args)
      ])
    );

    return {
      id: 'mongodb-adapter',
      ...methods,
      transaction: async (callback) =>
        (await resolveAdapter(options)).transaction(callback)
    };
  };
};

export const createBetterAuthOptions = ({ database }) => ({
  baseURL: env.betterAuthUrl,
  secret: env.betterAuthSecret,
  trustedOrigins: env.betterAuthTrustedOrigins,
  database,
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 6,
    maxPasswordLength: 128,
    password: { hash: hashPasswordWithAssignmentRules },
    autoSignIn: true
  },
  user: {
    modelName: 'users',
    additionalFields: {
      [SIGNUP_ROLE_FIELD]: {
        type: 'string',
        fieldName: 'role',
        required: false,
        input: true,
        returned: false,
        defaultValue: 'customer',
        validator: { input: signupRoleSchema }
      },
      phone: {
        type: 'string',
        required: false,
        input: false,
        returned: true,
        defaultValue: ''
      },
      area: {
        type: 'string',
        required: false,
        input: false,
        returned: true,
        defaultValue: ''
      },
      bio: {
        type: 'string',
        required: false,
        input: false,
        returned: true,
        defaultValue: ''
      }
    }
  },
  account: { modelName: 'accounts' },
  session: { modelName: 'sessions' },
  verification: { modelName: 'verifications' },
  databaseHooks: {
    user: {
      update: {
        before: preventRoleChangesThroughAuth
      }
    }
  },
  advanced: {
    useSecureCookies: env.isProduction
  }
});

export const auth = betterAuth(
  createBetterAuthOptions({ database: createDeferredMongoAdapter() })
);
