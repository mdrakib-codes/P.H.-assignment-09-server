import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { validateEnv } from '../src/validators/env.validator.js';
import { redactSecrets } from '../src/utils/redact.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const baseEnv = {
  NODE_ENV: 'development',
  PORT: '5000',
  CLIENT_ORIGIN: 'http://localhost:3000'
};
const validUri = 'mongodb+srv://user:pass@cluster0.example.net/fixmate?retryWrites=true';
const validAuthSecret = 'test_better_auth_secret_0123456789';
const noDotEnvPath = fileURLToPath(new URL('./dotenv-disabled', import.meta.url));

const readAllowedOrigins = (overrides = {}) => {
  const script =
    "import { env } from './src/config/env.js'; process.stdout.write(JSON.stringify(env.allowedOrigins));";
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    env: {
      ...process.env,
      DOTENV_CONFIG_PATH: noDotEnvPath,
      DOTENV_PATH: noDotEnvPath,
      DOTENV_QUIET: '1',
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/fixmate_test',
      ...overrides
    },
    encoding: 'utf8',
    timeout: 15000
  });

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return JSON.parse(result.stdout);
};

const readCorsDecision = (origin, overrides = {}) => {
  const script = `import { corsOptions } from './src/config/cors.js';
corsOptions.origin(${JSON.stringify(origin)}, (error, allowed) => {
  process.stdout.write(JSON.stringify({ allowed: !error && allowed === true }));
});`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    env: {
      ...process.env,
      DOTENV_CONFIG_PATH: noDotEnvPath,
      DOTENV_PATH: noDotEnvPath,
      DOTENV_QUIET: '1',
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/fixmate_test',
      CLIENT_ORIGIN: 'http://localhost:3000',
      ...overrides
    },
    encoding: 'utf8',
    timeout: 15000
  });

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return JSON.parse(result.stdout);
};

const readBetterAuthConfig = (overrides = {}) => {
  const script =
    "import { env } from './src/config/env.js'; process.stdout.write(JSON.stringify({ url: env.betterAuthUrl, origins: env.betterAuthTrustedOrigins }));";
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    env: {
      ...process.env,
      DOTENV_CONFIG_PATH: noDotEnvPath,
      DOTENV_PATH: noDotEnvPath,
      DOTENV_QUIET: '1',
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/fixmate_test',
      ...overrides
    },
    encoding: 'utf8',
    timeout: 15000
  });

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return JSON.parse(result.stdout);
};

test('requires MONGODB_URI', () => {
  assert.throws(
    () => validateEnv({ ...baseEnv, MONGODB_URI: '' }),
    /MONGODB_URI is required/
  );
});

test('rejects a non-MongoDB URI', () => {
  assert.throws(
    () => validateEnv({ ...baseEnv, MONGODB_URI: 'https://example.com/fixmate' }),
    /valid mongodb/
  );
});

test('rejects placeholder Atlas credentials', () => {
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: 'mongodb+srv://<username>:<password>@cluster.example.com/fixmate'
      }),
    /placeholder/
  );
});

test('accepts a valid MongoDB URI and trims whitespace', () => {
  const parsed = validateEnv({ ...baseEnv, MONGODB_URI: `  ${validUri}  ` });
  assert.equal(parsed.MONGODB_URI, validUri);
  assert.equal(parsed.PORT, 5000);
});

test('rejects comma-separated values in CLIENT_ORIGIN', () => {
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: validUri,
        CLIENT_ORIGIN: 'https://a.example.com,https://b.example.com'
      }),
    /CLIENT_ORIGIN must contain exactly one origin/
  );
});

test('accepts case-insensitive and trailing-slash origins during validation', () => {
  const parsed = validateEnv({
    ...baseEnv,
    MONGODB_URI: validUri,
    CLIENT_ORIGIN: '  HTTPS://APP.EXAMPLE.COM/  ',
    CLIENT_ORIGINS: ' HTTPS://B.EXAMPLE.COM/, https://app.example.com '
  });

  assert.equal(parsed.CLIENT_ORIGIN, 'HTTPS://APP.EXAMPLE.COM/');
  assert.equal(parsed.CLIENT_ORIGINS, 'HTTPS://B.EXAMPLE.COM/, https://app.example.com');
});

test('runtime normalizes and deduplicates configured origins', () => {
  const origins = readAllowedOrigins({
    CLIENT_ORIGIN: 'HTTPS://APP.EXAMPLE.COM/',
    CLIENT_ORIGINS: 'https://b.example.com/, HTTPS://APP.EXAMPLE.COM, https://b.example.com'
  });

  assert.deepEqual(origins, ['https://app.example.com', 'https://b.example.com']);
});

test('production accepts the exact frontend origin in CLIENT_ORIGIN', () => {
  const parsed = validateEnv({
    ...baseEnv,
    NODE_ENV: 'production',
    CLIENT_ORIGIN: 'https://p-h-assignment-09-client.vercel.app',
    MONGODB_URI: validUri,
    BETTER_AUTH_SECRET: validAuthSecret,
    BETTER_AUTH_URL: 'https://fixmate-server-eta.vercel.app',
    JWT_SECRET: 'test_jwt_secret_012345678901234567890123',
    STRIPE_SECRET_KEY: 'sk_test_123',
    STRIPE_WEBHOOK_SECRET: 'whsec_123'
  });

  assert.equal(parsed.CLIENT_ORIGIN, 'https://p-h-assignment-09-client.vercel.app');
});

test('CORS allows the exact production frontend origin from CLIENT_ORIGINS', () => {
  const result = readCorsDecision('https://p-h-assignment-09-client.vercel.app', {
    CLIENT_ORIGIN: 'https://admin.example.com',
    CLIENT_ORIGINS: 'https://p-h-assignment-09-client.vercel.app'
  });

  assert.deepEqual(result, { allowed: true });
});

test('CORS rejects a different origin and keeps localhost development defaults', () => {
  const rejected = readCorsDecision('https://p-h-assignment-09-client.vercel.app.evil.test');
  const defaults = readAllowedOrigins({ CLIENT_ORIGIN: '', CLIENT_ORIGINS: '' });

  assert.deepEqual(rejected, { allowed: false });
  assert.deepEqual(defaults, ['http://localhost:3000', 'http://127.0.0.1:3000']);
});

test('CORS rejects wildcard origins', () => {
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: validUri,
        CLIENT_ORIGINS: 'https://*.vercel.app'
      }),
    /Invalid CORS origin/
  );
});

test('runtime exposes a normalized primary origin for payment redirects', () => {
  const origins = readAllowedOrigins({ CLIENT_ORIGIN: 'HTTPS://FIXMATE.EXAMPLE.COM/' });

  assert.deepEqual(origins, ['https://fixmate.example.com']);
});

test('production requires JWT secret', () => {
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        NODE_ENV: 'production',
        MONGODB_URI: validUri,
        BETTER_AUTH_SECRET: validAuthSecret,
        BETTER_AUTH_URL: 'http://localhost:5000',
        STRIPE_SECRET_KEY: 'sk_test_123',
        STRIPE_WEBHOOK_SECRET: 'whsec_123'
      }),
    /JWT_SECRET is required/
  );
});

test('rejects short or placeholder JWT secrets without echoing them', () => {
  const shortSecret = 'short_jwt_secret';
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: validUri,
        JWT_SECRET: shortSecret
      }),
    (error) =>
      /JWT_SECRET must be at least 32 characters/.test(error.message) &&
      !error.message.includes(shortSecret)
  );

  const placeholderSecret = 'replace_me_with_a_real_secret';
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: validUri,
        JWT_SECRET: placeholderSecret
      }),
    (error) =>
      /Replace the JWT_SECRET placeholder/.test(error.message) &&
      !error.message.includes(placeholderSecret)
  );
});

test('accepts a validated JWT token lifetime', () => {
  const parsed = validateEnv({
    ...baseEnv,
    MONGODB_URI: validUri,
    JWT_SECRET: validAuthSecret,
    JWT_TTL_SECONDS: '120'
  });

  assert.equal(parsed.JWT_TTL_SECONDS, 120);
});

test('production requires Better Auth secret and base URL', () => {
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        NODE_ENV: 'production',
        MONGODB_URI: validUri,
        STRIPE_SECRET_KEY: 'sk_test_123',
        STRIPE_WEBHOOK_SECRET: 'whsec_123'
      }),
    /BETTER_AUTH_SECRET is required/
  );

  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        NODE_ENV: 'production',
        MONGODB_URI: validUri,
        BETTER_AUTH_SECRET: validAuthSecret,
        STRIPE_SECRET_KEY: 'sk_test_123',
        STRIPE_WEBHOOK_SECRET: 'whsec_123'
      }),
    /BETTER_AUTH_URL is required/
  );
});

test('rejects short or placeholder Better Auth secrets without echoing them', () => {
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: validUri,
        BETTER_AUTH_SECRET: 'short'
      }),
    /BETTER_AUTH_SECRET must be at least 32 characters/
  );

  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: validUri,
        BETTER_AUTH_SECRET: 'replace_me_with_a_real_secret'
      }),
    /Replace the BETTER_AUTH_SECRET placeholder/
  );
});

test('accepts a valid initialization ping timeout', () => {
  const parsed = validateEnv({
    ...baseEnv,
    MONGODB_URI: validUri,
    INITIALIZATION_PING_TIMEOUT_MS: '250'
  });

  assert.equal(parsed.INITIALIZATION_PING_TIMEOUT_MS, 250);
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: validUri,
        INITIALIZATION_PING_TIMEOUT_MS: '0'
      }),
    /INITIALIZATION_PING_TIMEOUT_MS/
  );
});

test('rejects invalid Better Auth origins', () => {
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: validUri,
        BETTER_AUTH_URL: 'https://api.example.com/auth'
      }),
    /BETTER_AUTH_URL must be an exact/
  );

  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: validUri,
        BETTER_AUTH_TRUSTED_ORIGINS: 'https://*.example.com'
      }),
    /BETTER_AUTH_TRUSTED_ORIGINS must contain exact/
  );
});

test('runtime normalizes Better Auth base URL and trusted origins', () => {
  const config = readBetterAuthConfig({
    CLIENT_ORIGIN: 'http://localhost:3000',
    BETTER_AUTH_URL: 'HTTPS://API.EXAMPLE.COM/',
    BETTER_AUTH_TRUSTED_ORIGINS: ' HTTPS://APP.EXAMPLE.COM/, http://localhost:3000'
  });

  assert.equal(config.url, 'https://api.example.com');
  assert.deepEqual(config.origins, [
    'https://api.example.com',
    'http://localhost:3000',
    'https://app.example.com'
  ]);
});

test('accepts a validated MongoDB DNS server list', () => {
  const parsed = validateEnv({
    ...baseEnv,
    MONGODB_URI: validUri,
    MONGODB_DNS_SERVERS: '8.8.8.8, 8.8.4.4'
  });

  assert.equal(parsed.MONGODB_DNS_SERVERS, '8.8.8.8, 8.8.4.4');
});

test('rejects invalid MongoDB DNS server values without echoing them', () => {
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: validUri,
        MONGODB_DNS_SERVERS: 'dns.example.com'
      }),
    /MONGODB_DNS_SERVERS must contain only comma-separated IP addresses/
  );
});

test('redacts connection strings and embedded credentials', () => {
  const redacted = redactSecrets(
    `failed to connect: mongodb+srv://admin:secret@cluster0.example.net/fixmate`
  );
  assert.doesNotMatch(redacted, /admin|secret|mongodb\+srv:\/\//);
  assert.match(redacted, /REDACTED/);
});

test('server exits non-zero when MONGODB_URI is missing', () => {
  const result = spawnSync(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, MONGODB_URI: '', NODE_ENV: 'test' },
    encoding: 'utf8',
    timeout: 15000
  });

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /MONGODB_URI/);
});

test('server exits non-zero when MONGODB_URI is invalid', () => {
  const result = spawnSync(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, MONGODB_URI: 'not-a-mongodb-uri', NODE_ENV: 'test' },
    encoding: 'utf8',
    timeout: 15000
  });

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /valid mongodb/i);
});

test('unreachable database prevents startup without exposing credentials', () => {
  const result = spawnSync(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      MONGODB_URI: 'mongodb://admin:secret@127.0.0.1:27018/fixmate',
      NODE_ENV: 'test'
    },
    encoding: 'utf8',
    timeout: 15000
  });

  const output = `${result.stdout}${result.stderr}`;
  assert.notEqual(result.status, 0);
  assert.match(output, /MongoDB connection failed/);
  assert.doesNotMatch(output, /admin:secret/);
});

test('production requires Stripe environment variables', () => {
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        NODE_ENV: 'production',
        MONGODB_URI: validUri,
        BETTER_AUTH_SECRET: validAuthSecret,
        BETTER_AUTH_URL: 'https://api.example.com',
        JWT_SECRET: validAuthSecret,
        STRIPE_SECRET_KEY: 'sk_test_123',
        STRIPE_WEBHOOK_SECRET: ''
      }),
    /STRIPE_WEBHOOK_SECRET is required in production/
  );
});

test('accepts and trims Stripe environment variables', () => {
  const parsed = validateEnv({
    ...baseEnv,
    NODE_ENV: 'production',
    MONGODB_URI: validUri,
    BETTER_AUTH_SECRET: validAuthSecret,
    BETTER_AUTH_URL: 'https://api.example.com',
    JWT_SECRET: validAuthSecret,
    STRIPE_SECRET_KEY: '  sk_test_123  ',
    STRIPE_WEBHOOK_SECRET: '  whsec_123  '
  });

  assert.equal(parsed.STRIPE_SECRET_KEY, 'sk_test_123');
  assert.equal(parsed.STRIPE_WEBHOOK_SECRET, 'whsec_123');
});

test('accepts and trims IMGBB_API_KEY', () => {
  const parsed = validateEnv({
    ...baseEnv,
    MONGODB_URI: validUri,
    IMGBB_API_KEY: '  imgbb_server_key_123  '
  });

  assert.equal(parsed.IMGBB_API_KEY, 'imgbb_server_key_123');
});

test('rejects placeholder IMGBB_API_KEY values without echoing them', () => {
  assert.throws(
    () =>
      validateEnv({
        ...baseEnv,
        MONGODB_URI: validUri,
        IMGBB_API_KEY: 'imgbb_REPLACE_ME'
      }),
    /Replace the IMGBB_API_KEY placeholder/
  );
});

test('redacts ImgBB API keys in log-like text', () => {
  const redacted = redactSecrets('IMG BB failed: IMGBB_API_KEY=imgbb_secret_123');
  assert.doesNotMatch(redacted, /imgbb_secret_123/);
  assert.match(redacted, /REDACTED/);
});

test('example environment file documents every supported setting', async () => {
  const example = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
  const documentedKeys = [
    'NODE_ENV',
    'PORT',
    'CLIENT_ORIGIN',
    'CLIENT_ORIGINS',
    'MONGODB_URI',
    'MONGODB_DNS_SERVERS',
    'INITIALIZATION_PING_TIMEOUT_MS',
    'BETTER_AUTH_SECRET',
    'BETTER_AUTH_URL',
    'BETTER_AUTH_TRUSTED_ORIGINS',
    'JWT_SECRET',
    'JWT_TTL_SECONDS',
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
    'IMGBB_API_KEY',
    'TRUST_PROXY',
    'RATE_LIMIT_ENABLED',
    'RATE_LIMIT_WINDOW_MS',
    'RATE_LIMIT_MAX',
    'HEALTH_RATE_LIMIT_MAX',
    'SERVICE_RATE_LIMIT_MAX',
    'WEBHOOK_RATE_LIMIT_MAX',
    'RATE_LIMIT_MAX_ENTRIES'
  ];

  for (const key of documentedKeys) {
    assert.match(example, new RegExp(`^#?\\s*${key}=`, 'm'), `${key} is undocumented`);
  }
});
