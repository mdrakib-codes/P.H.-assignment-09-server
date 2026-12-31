import { Router } from 'express';
import { sendSuccess } from '../utils/apiResponse.js';
import { AppError } from '../utils/AppError.js';
import { verifiedActorSchema } from '../validators/index.js';

const unauthorized = () => new AppError(401, 'UNAUTHORIZED', 'Authentication required.');

const toHeaders = (source = {}) => {
  const headers = new Headers();

  for (const [name, value] of Object.entries(source)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(name, String(item));
      }
    } else if (value !== undefined && value !== null) {
      headers.set(name, String(value));
    }
  }

  return headers;
};

export const createAuthTokenRoutes = ({ getSession, users, tokens }) => {
  if (typeof getSession !== 'function') {
    throw new TypeError('createAuthTokenRoutes requires a getSession function.');
  }

  if (typeof users?.findCanonicalActorByEmail !== 'function') {
    throw new TypeError('createAuthTokenRoutes requires users.findCanonicalActorByEmail.');
  }

  if (typeof tokens?.sign !== 'function') {
    throw new TypeError('createAuthTokenRoutes requires tokens.sign.');
  }

  const router = Router();

  router.post('/express-token', async (req, res, next) => {
    try {
      const session = await getSession({ headers: toHeaders(req?.headers) });

      if (!session?.user?.id || !session?.user?.email || !session?.session?.id) {
        throw unauthorized();
      }

      const user = await users.findCanonicalActorByEmail(session.user.email);

      if (!user || String(user._id) !== String(session.user.id)) {
        throw unauthorized();
      }

      const actor = verifiedActorSchema.safeParse({
        id: user._id,
        email: user.email,
        role: user.role,
        name: user.name
      });

      if (!actor.success) {
        throw unauthorized();
      }

      const token = await tokens.sign(actor.data);

      sendSuccess(res, {
        data: {
          token,
          tokenType: 'Bearer',
          expiresIn: tokens.ttlSeconds
        }
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
};
