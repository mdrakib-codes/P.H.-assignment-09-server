import { pathToFileURL } from 'node:url';
import { auth } from '../src/config/auth.js';
import { closeDatabase, connectDatabase, getDb } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import { tokenService } from '../src/services/token.service.js';
import {
  checkDemoAccountProvisioningGuards,
  createDemoAccountDefinitions,
  inspectDemoAccounts,
  parseDemoAccountProvisioningArgs,
  provisionDemoAccounts
} from '../src/seeds/demo-accounts.seed.js';
import app from '../src/app.js';

const cookieHeaderFrom = (headers) => {
  const cookieLines =
    typeof headers?.getSetCookie === 'function'
      ? headers.getSetCookie()
      : [headers?.get?.('set-cookie')].filter(Boolean);
  const cookieHeader = cookieLines
    .map((line) => line.split(';', 1)[0])
    .filter(Boolean)
    .join('; ');

  if (!cookieHeader) {
    throw new Error('Better Auth sign-in did not issue a session cookie.');
  }

  return cookieHeader;
};

const verificationFailure = (code) =>
  Object.assign(new Error(code), { code });

const assertHttpStatus = (response, expectedStatus, description) => {
  if (response.status !== expectedStatus) {
    throw verificationFailure(
      `${description.replace(/[^a-z0-9]+/gi, '_').toUpperCase()}_HTTP_${response.status}`
    );
  }
};

const verifyCreatedAccount = async ({
  account,
  origin,
  baseUrl,
  authApi,
  tokens
}) => {
  const signIn = await authApi.signInEmail({
    body: {
      email: account.email,
      password: account.password,
      rememberMe: true
    },
    headers: new Headers({ origin }),
    returnHeaders: true
  });
  const signInResponse = signIn?.response;

  if (
    signInResponse?.redirect !== false ||
    signInResponse?.user?.email?.toLowerCase() !== account.email
  ) {
    throw verificationFailure('BETTER_AUTH_LOGIN_FAILED');
  }

  const cookie = cookieHeaderFrom(signIn.headers);
  const sessionHeaders = new Headers({ cookie });
  const session = await authApi.getSession({ headers: sessionHeaders });
  const persistedSession = await authApi.getSession({ headers: sessionHeaders });

  if (
    !session?.user?.id ||
    !session?.session?.id ||
    session.user.email?.toLowerCase() !== account.email ||
    persistedSession?.session?.id !== session.session.id
  ) {
    throw verificationFailure('SESSION_PERSISTENCE_FAILED');
  }

  const bridgeResponse = await fetch(`${baseUrl}/api/auth/express-token`, {
    method: 'POST',
    headers: { cookie, origin }
  });
  const bridgeBody = await bridgeResponse.json().catch(() => null);
  const token = bridgeBody?.data?.token;

  if (
    !bridgeResponse.ok ||
    bridgeBody?.success !== true ||
    typeof token !== 'string'
  ) {
    throw verificationFailure(`EXPRESS_JWT_BRIDGE_HTTP_${bridgeResponse.status}`);
  }

  const claims = await tokens.verify(token);

  if (
    claims.email?.toLowerCase() !== account.email ||
    claims.role !== account.role
  ) {
    throw verificationFailure('EXPRESS_JWT_CLAIMS_MISMATCH');
  }

  const protectedRouteResults = {};
  const protectedRoutes =
    account.role === 'customer'
      ? [
          { path: '/api/bookings/my', expectedStatus: 200 },
          { path: '/api/admin/users', expectedStatus: 403 }
        ]
      : [
          { path: '/api/admin/users', expectedStatus: 200 },
          { path: '/api/admin/services', expectedStatus: 200 },
          { path: '/api/admin/bookings', expectedStatus: 200 },
          { path: '/api/admin/payments', expectedStatus: 200 },
          { path: '/api/bookings/my', expectedStatus: 403 }
        ];

  for (const route of protectedRoutes) {
    const response = await fetch(`${baseUrl}${route.path}`, {
      headers: {
        authorization: `Bearer ${token}`,
        origin
      }
    });
    assertHttpStatus(response, route.expectedStatus, route.path);
    protectedRouteResults[route.path] = response.status;
  }

  return {
    login: true,
    session: true,
    sessionPersistence: true,
    expressJwt: true,
    role: claims.role,
    dashboardUrl:
      account.role === 'admin' ? '/dashboard/admin' : '/dashboard/customer',
    protectedRoutes: protectedRouteResults
  };
};

const withVerificationServer = async (callback) => {
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.once('error', reject);
  });

  try {
    return await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
};

export const runDemoAccountProvisioning = async (
  argv = process.argv.slice(2),
  options = {}
) => {
  const logger = options.logger ?? console;
  const setExitCode = options.setExitCode ?? ((code) => {
    process.exitCode = code;
  });

  let args;
  try {
    args = parseDemoAccountProvisioningArgs(argv);
  } catch {
    logger.error('Demo account provisioning arguments are invalid.');
    setExitCode(1);
    return { success: false, reason: 'INVALID_ARGUMENTS' };
  }

  const configuration = options.env ?? env;
  const source = options.emails ?? process.env;
  let definitions;

  try {
    definitions = createDemoAccountDefinitions({
      customerEmail: source.FIXMATE_DEMO_CUSTOMER_EMAIL,
      adminEmail: source.FIXMATE_DEMO_ADMIN_EMAIL
    });
  } catch {
    logger.error(
      'Set FIXMATE_DEMO_CUSTOMER_EMAIL and FIXMATE_DEMO_ADMIN_EMAIL to two distinct valid email addresses.'
    );
    setExitCode(1);
    return { success: false, reason: 'INVALID_DEMO_EMAILS' };
  }

  const guard = checkDemoAccountProvisioningGuards({
    ...args,
    nodeEnv: configuration.nodeEnv,
    mongodbUri: configuration.mongodbUri
  });

  if (!guard.ok) {
    logger.error(`Demo account provisioning aborted: ${guard.reason}.`);
    setExitCode(1);
    return { success: false, reason: guard.reason };
  }

  const database = options.database ?? {
    connectDatabase,
    getDb,
    closeDatabase
  };

  try {
    await database.connectDatabase();
    const db = database.getDb();
    const users = db.collection('users');
    const accounts = db.collection('accounts');

    if (!args.apply) {
      const inspection = await inspectDemoAccounts({ users, accounts, definitions });
      const result = {
        success: inspection.every((account) => account.status !== 'conflict'),
        mode: 'dry-run',
        accounts: inspection.map(({ email, role, status }) => ({ email, role, status }))
      };
      logger.info(JSON.stringify(result));
      if (!result.success) setExitCode(1);
      return result;
    }

    const results = await provisionDemoAccounts({
      users,
      accounts,
      definitions,
      headers: new Headers({ origin: configuration.allowedOrigins[0] }),
      signUpEmail: (input) => auth.api.signUpEmail(input)
    });
    const verificationByEmail = new Map();
    const verificationAccounts = results
      .map((account) => ({
        ...account,
        verificationPassword:
          account.password ??
          source[
            account.role === 'admin'
              ? 'FIXMATE_DEMO_ADMIN_PASSWORD'
              : 'FIXMATE_DEMO_CUSTOMER_PASSWORD'
          ]
      }))
      .filter((account) => typeof account.verificationPassword === 'string');

    if (verificationAccounts.length > 0) {
      await withVerificationServer(async (baseUrl) => {
        for (const account of verificationAccounts) {
          try {
            const verification = await verifyCreatedAccount({
              account: { ...account, password: account.verificationPassword },
              origin: configuration.allowedOrigins[0],
              baseUrl,
              authApi: auth.api,
              tokens: tokenService
            });
            verificationByEmail.set(account.email, verification);
          } catch (error) {
            verificationByEmail.set(account.email, {
              login: false,
              error: error?.body?.code ?? error?.code ?? error?.name ?? 'VerificationFailed'
            });
          }
        }
      });
    }

    const report = {
      success:
        results.length === definitions.length &&
        results.every((account) => verificationByEmail.get(account.email)?.login === true),
      accounts: results.map(({ email, role, status, password }) => ({
        email,
        role,
        status,
        ...(password ? { password } : {}),
        verification: verificationByEmail.get(email) ??
          (status === 'already-present'
            ? { login: 'not-tested-existing-credentials-unchanged' }
            : undefined)
      }))
    };
    logger.info(JSON.stringify(report));
    if (!report.success) setExitCode(1);
    return report;
  } catch (error) {
    const errorCode = error?.body?.code ?? error?.code ?? error?.name ?? 'UNKNOWN';
    logger.error(`Demo account provisioning failed (${errorCode}). Existing passwords were not changed.`);
    setExitCode(1);
    return { success: false, reason: 'PROVISIONING_FAILED' };
  } finally {
    await database.closeDatabase();
  }
};

const isDirectRun = () =>
  Boolean(process.argv[1]) &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectRun()) {
  runDemoAccountProvisioning().catch(() => {
    console.error('Demo account provisioning failed. Existing passwords were not changed.');
    process.exitCode = 1;
  });
}
