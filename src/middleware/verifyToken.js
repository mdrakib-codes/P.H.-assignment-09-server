import { AppError } from '../utils/AppError.js';
import { tokenService } from '../services/token.service.js';
import { verifiedActorSchema } from '../validators/index.js';

const unauthorized = () => new AppError(401, 'UNAUTHORIZED', 'Authentication required.');

const readBearerToken = (headers = {}) => {
  const authorization = headers.authorization ?? headers.Authorization;

  if (typeof authorization !== 'string') {
    return null;
  }

  const match = /^Bearer\s+([^\s]+)$/i.exec(authorization.trim());
  return match ? match[1] : null;
};

export const createVerifyToken = ({ tokens = tokenService } = {}) =>
  async (req, res, next) => {
    try {
      const token = readBearerToken(req?.headers);

      if (!token) {
        throw unauthorized();
      }

      const payload = await tokens.verify(token);
      const actor = verifiedActorSchema.safeParse(payload);

      if (!actor.success) {
        throw unauthorized();
      }

      req.actor = {
        id: String(actor.data.id),
        email: actor.data.email,
        role: actor.data.role,
        name: actor.data.name
      };

      next();
    } catch (error) {
      next(error instanceof AppError ? error : unauthorized());
    }
  };

export const verifyToken = createVerifyToken();
