import { AppError } from '../utils/AppError.js';
import { ROLE_MESSAGES } from '../utils/actorIdentity.js';
import { USER_ROLES, verifiedActorSchema } from '../validators/index.js';

const unauthorized = () => new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
const forbidden = (role) => new AppError(403, 'FORBIDDEN', ROLE_MESSAGES[role]);

export const createVerifyRole = (role) => {
  if (!USER_ROLES.includes(role)) {
    throw new TypeError(`Unsupported role: ${role}`);
  }

  return (req, res, next) => {
    const actor = verifiedActorSchema.safeParse(req?.actor);

    if (!actor.success) {
      next(unauthorized());
      return;
    }

    if (actor.data.role !== role) {
      next(forbidden(role));
      return;
    }

    req.actor = {
      id: String(actor.data.id),
      email: actor.data.email,
      role: actor.data.role,
      name: actor.data.name
    };

    next();
  };
};
