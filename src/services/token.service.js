import { SignJWT, jwtVerify } from 'jose';
import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';
import { verifiedActorSchema } from '../validators/index.js';

const TOKEN_TYPE = 'access';
const TOKEN_ISSUER = 'fixmate-api';
const TOKEN_AUDIENCE = 'fixmate-private-api';

const resolveKey = (secret) => {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new AppError(500, 'INTERNAL_SERVER_ERROR', 'JWT signing is not configured.');
  }

  return new TextEncoder().encode(secret);
};

export const createTokenService = ({
  secret = env.jwtSecret,
  ttlSeconds = env.jwtTtlSeconds,
  issuer = TOKEN_ISSUER,
  audience = TOKEN_AUDIENCE
} = {}) => {
  const key = () => resolveKey(secret);

  return {
    issuer,
    audience,
    ttlSeconds,

    async sign(actor) {
      const parsed = verifiedActorSchema.safeParse(actor);

      if (!parsed.success) {
        throw new AppError(500, 'INTERNAL_SERVER_ERROR', 'Cannot sign invalid actor data.');
      }

      const id = String(parsed.data.id);
      const issuedAt = Math.floor(Date.now() / 1000);

      return new SignJWT({
        id,
        email: parsed.data.email,
        role: parsed.data.role,
        name: parsed.data.name,
        type: TOKEN_TYPE
      })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setIssuer(issuer)
        .setAudience(audience)
        .setSubject(id)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + Number(ttlSeconds))
        .sign(key());
    },

    async verify(token) {
      if (typeof token !== 'string' || !token) {
        throw new Error('Invalid token.');
      }

      const { payload } = await jwtVerify(token, key(), {
        algorithms: ['HS256'],
        issuer,
        audience
      });

      if (payload.type !== TOKEN_TYPE || payload.sub !== payload.id) {
        throw new Error('Invalid token claims.');
      }

      return {
        id: payload.id,
        email: payload.email,
        role: payload.role,
        name: payload.name
      };
    }
  };
};

export const tokenService = createTokenService();
