# Authentication Status

## R1.1 Backend Foundation

This backend now mounts the official Better Auth request handler for email/password authentication:

- package: `better-auth@1.7.27`
- MongoDB adapter: `@better-auth/mongo-adapter@1.7.27`
- mount: `app.all('/api/auth/*splat', toNodeHandler(auth))`
- health check: `GET /api/auth/ok`

The handler is mounted before `express.json()` and `express.urlencoded()` so Better Auth can parse its own request bodies. The Stripe webhook keeps its raw-body route and is unchanged.

R1.2 adds a Better Auth session-to-JWT bridge and the named Express auth middleware. R1.3 mounts the private route factories. The Next.js client integration is in `../fixmate-client`.

## R1.2 JWT Bridge And Middleware

- `POST /api/auth/express-token` validates the Better Auth session cookie with `auth.api.getSession()`, reloads the canonical `users` record, and returns a short-lived HS256 JWT.
- JWT claims are limited to canonical `id`, `email`, `role`, and `name`; client-supplied identity fields are ignored.
- Private APIs should use `Authorization: Bearer <token>`; no client-trusted identity headers are accepted.
- `verifyToken` sets `req.actor` only after signature, issuer, audience, token type, subject, and expiration checks.
- `verifyCustomer`, `verifyTechnician`, and `verifyAdmin` reuse canonical role definitions and return 403 for wrong roles.
- Private route factories were unmounted in R1.2 and are mounted in R1.3.

## R1.3 Private API Route Mounting

- The default app mounts customer booking, technician service, technician booking, admin, profile, upload and customer payment factories behind the named auth middleware.
- `verifyToken` always runs before role middleware; wrong roles return `403` before controller logic.
- Public health/service routes, the BetterAuth handler and the Stripe webhook keep their existing access rules.
- The technician services router is mounted before public service detail so `GET /api/services/technician` is resolved as a private route.
- Controllers continue to re-verify the actor against the canonical `users` collection and ignore client identity headers.

## Architecture

- `src/config/auth.js` creates the Better Auth instance and its MongoDB adapter.
- `src/config/database.js` remains the owner of the shared `MongoClient` lifecycle.
- `src/config/env.js` validates and normalizes auth environment settings.
- `src/app.js` mounts the token bridge and the Better Auth Express handler at `/api/auth/*`.
- `src/routes/auth-token.routes.js` and `src/services/token.service.js` implement session-to-JWT issuance and verification.
- `src/middleware/verifyToken.js`, `verifyCustomer.js`, `verifyTechnician.js`, and `verifyAdmin.js` provide the named auth middleware.
- `src/config/cors.js` applies exact-origin CORS with credentials to the auth handler.

The Mongo adapter reuses the existing application connection through `connectDatabase()`, `getDb()` and `getMongoClient()`. It is deferred until the first database operation so importing the app does not require a live MongoDB connection. MongoDB transactions are enabled only when the connected topology reports a replica set or sharded cluster; standalone MongoDB runs without multi-document rollback.

The Vercel entrypoint opens the shared connection for requests but does not run collection/index DDL. Collection and index initialization remain in the local server startup lifecycle.

Better Auth model mapping:

- `user` to the existing `users` collection;
- `account` to `accounts`;
- `session` to `sessions`;
- `verification` to `verifications`.

The existing canonical `users.role` field is preserved. Better Auth exposes a safe `signupRole` input that maps to the physical `role` field. `phone`, `area` and `bio` are registered as optional additional user fields; they are not accepted during public signup and remain managed through the canonical profile API.

Email/password registration requires a password of 6 to 128 characters with at least one uppercase and one lowercase letter. Better Auth enforces the length, while `hashPasswordWithAssignmentRules` enforces complexity through the Better Auth password hash hook before a credential record is linked. Default Better Auth password verification remains unchanged.

## Environment Variables

Add these names to the server environment:

- `BETTER_AUTH_SECRET`: server-side signing/encryption secret. Required in production, minimum 32 characters.
- `BETTER_AUTH_URL`: API base URL, not the Next.js origin. Required in production.
- `BETTER_AUTH_TRUSTED_ORIGINS`: optional comma-separated exact origins in addition to `CLIENT_ORIGIN`/`CLIENT_ORIGINS`.
- `JWT_SECRET`: server-side HS256 signing secret. Required in production, minimum 32 characters.
- `JWT_TTL_SECONDS`: access token lifetime in seconds, default `900`.

Existing names still apply:

- `CLIENT_ORIGIN`
- `CLIENT_ORIGINS`
- `MONGODB_URI`
- `MONGODB_DNS_SERVERS`
- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`
- `IMGBB_API_KEY`
- `TRUST_PROXY`
- `RATE_LIMIT_ENABLED`
- rate-limit settings

Never commit real secret values. Set production values in the runtime environment or Vercel project settings.

## Trusted Origins and CORS

- CORS allows only exact origins from `CLIENT_ORIGIN`/`CLIENT_ORIGINS`; wildcard origins are rejected.
- `credentials: true` is enabled for cookie-based Better Auth sessions.
- Better Auth receives the exact CORS origins plus `BETTER_AUTH_URL` and `BETTER_AUTH_TRUSTED_ORIGINS` as trusted origins.
- Keep `BETTER_AUTH_TRUSTED_ORIGINS` empty unless an origin is intentionally trusted by both layers.
- Allowed methods include `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS` and `HEAD`.
- Local development defaults are `http://localhost:3000` and `http://127.0.0.1:3000`.

## Cookie Behavior

- Cookie issuance is managed by Better Auth.
- Secure cookies are explicitly enabled in production and disabled for local/test use.
- Browser clients must send requests with `credentials: 'include'`.
- Cross-origin cookie behavior depends on actual domains, proxy headers, HTTPS and hosting configuration. Production cross-origin cookie behavior has not been verified in this repository.

## Signup Role Rules

Public signup supports only `customer` and `technician`.

- Omitted `signupRole` becomes `customer`.
- `customer` and `technician` are accepted after case/whitespace normalization.
- `admin`, unknown values and malformed role values become `customer`.
- A client-submitted direct `role` field is ignored.
- Changing `signupRole` through Better Auth user updates is rejected by a database hook.

Admin accounts remain server-provisioned only through a trusted server-side operation against the canonical `users` collection. No public admin signup, fake admin credential or admin provisioning endpoint exists.

## Local Setup

1. Copy `.env.example` to `.env`.
2. Set `MONGODB_URI` and a generated `BETTER_AUTH_SECRET` of at least 32 characters.
3. Keep `BETTER_AUTH_URL=http://localhost:5000` for the default local server.
4. Set `CLIENT_ORIGIN=http://localhost:3000`.
5. Start the API and call `GET http://localhost:5000/api/auth/ok`.

Seed users are canonical profile records only. They do not contain passwords, account records or sessions, so no seeded demo credential should be claimed. Login-ready accounts must be provisioned through BetterAuth or the public sign-up flow.

## Vercel

Set these project settings without printing values:

- `BETTER_AUTH_SECRET`
- `BETTER_AUTH_URL`
- `BETTER_AUTH_TRUSTED_ORIGINS`
- `JWT_SECRET`
- `CLIENT_ORIGIN`/`CLIENT_ORIGINS`
- `MONGODB_URI`
- existing Stripe and ImgBB settings

The host must forward `/api/auth/*` to the Express API. No deployment was performed as part of this stage.

## Remaining Limitations

- Live Better Auth session-to-JWT flow requires manual verification with a real database and browser cookies.
- Google sign-in is exposed by the frontend, but the server does not configure a Google social provider; it remains optional and is not ready to use.
- No public or server-side admin provisioning endpoint exists.
- Production cross-origin cookies and Vercel behavior require manual verification.

## Test Evidence

- `tests/env.validator.test.js`: auth env validation and documented variable names.
- `tests/auth-foundation.test.js`: Better Auth config, role restrictions, trusted origins, handler mount and CORS behavior.
- `tests/auth-middleware.test.js`: token issuance, signature/expiration failures, canonical actor checks and role authorization.
- `tests/private-routes.test.js`: mounted private routes, unauthenticated and wrong-role rejection, route ordering and public-route preservation.
- `tests/route-boundary.test.js`: public-route boundary after private mounting, webhook behavior and route-factory guards.
- Existing controller/repository tests continue to verify canonical identity checks for the mounted private factories.
