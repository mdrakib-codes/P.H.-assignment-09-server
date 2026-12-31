import express from 'express';
import cors from 'cors';
import Stripe from 'stripe';
import { toNodeHandler } from 'better-auth/node';
import { auth } from './config/auth.js';
import { env } from './config/env.js';
import { tokenService } from './services/token.service.js';
import { corsOptions } from './config/cors.js';
import { adminController } from './controllers/admin.controller.js';
import { bookingController } from './controllers/booking.controller.js';
import { createPaymentController } from './controllers/payment.controller.js';
import { technicianController } from './controllers/technician.controller.js';
import { uploadController } from './controllers/upload.controller.js';
import { userController } from './controllers/user.controller.js';
import {
  bookingRepository,
  paymentRepository,
  userRepository
} from './repositories/index.js';
import { createAdminRoutes } from './routes/admin.routes.js';
import { createAuthTokenRoutes } from './routes/auth-token.routes.js';
import { createBookingRoutes } from './routes/booking.routes.js';
import { createPaymentRoutes } from './routes/payment.routes.js';
import { createPaymentWebhookRoutes } from './routes/payment-webhook.routes.js';
import {
  createTechnicianBookingRoutes,
  createTechnicianServiceRoutes
} from './routes/technician.routes.js';
import { createUploadRoutes } from './routes/upload.routes.js';
import { createUserRoutes } from './routes/user.routes.js';
import routes from './routes/index.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFound } from './middleware/notFound.js';
import { verifyAdmin } from './middleware/verifyAdmin.js';
import { verifyCustomer } from './middleware/verifyCustomer.js';
import { verifyTechnician } from './middleware/verifyTechnician.js';
import { verifyToken } from './middleware/verifyToken.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import { createSecurityHeaders } from './middleware/securityHeaders.js';

const app = express();
const stripeClient = env.stripeSecretKey ? new Stripe(env.stripeSecretKey) : null;
const paymentController = createPaymentController({
  stripeClient,
  payments: paymentRepository,
  bookings: bookingRepository,
  users: userRepository,
  clientOrigin: env.allowedOrigins[0]
});
const sharedRateLimitOptions = {
  windowMs: env.rateLimitWindowMs,
  maxEntries: env.rateLimitMaxEntries
};
const composeMiddleware = (...middlewares) => (req, res, next) => {
  let index = 0;

  const run = (error) => {
    if (error) {
      next(error);
      return;
    }

    const middleware = middlewares[index++];

    if (!middleware) {
      next();
      return;
    }

    try {
      const result = middleware(req, res, run);

      if (result && typeof result.catch === 'function') {
        result.catch(next);
      }
    } catch (error) {
      next(error);
    }
  };

  run();
};
const customerActor = composeMiddleware(verifyToken, verifyCustomer);
const technicianActor = composeMiddleware(verifyToken, verifyTechnician);
const adminActor = composeMiddleware(verifyToken, verifyAdmin);
const privateRoutes = {
  bookings: createBookingRoutes({
    controller: bookingController,
    requireActor: customerActor
  }),
  technicianServices: createTechnicianServiceRoutes({
    controller: technicianController,
    requireActor: technicianActor
  }),
  technicianBookings: createTechnicianBookingRoutes({
    controller: technicianController,
    requireActor: technicianActor
  }),
  admin: createAdminRoutes({
    controller: adminController,
    requireActor: adminActor
  }),
  users: createUserRoutes({
    controller: userController,
    requireActor: verifyToken
  }),
  uploads: createUploadRoutes({
    controller: uploadController,
    requireActor: verifyToken
  }),
  payments: createPaymentRoutes({
    controller: paymentController,
    requireActor: customerActor
  })
};

app.disable('x-powered-by');
app.set('trust proxy', env.trustProxy ? 1 : false);
app.use(
  createSecurityHeaders({
    isProduction: env.isProduction,
    trustProxy: env.trustProxy
  })
);

if (env.rateLimitEnabled) {
  app.use(
    '/api/payments/webhook',
    createRateLimiter({
      ...sharedRateLimitOptions,
      max: env.webhookRateLimitMax
    })
  );
}
app.use(
  '/api/payments/webhook',
  createPaymentWebhookRoutes({
    controller: paymentController,
    stripeClient,
    webhookSecret: env.stripeWebhookSecret
  })
);
app.use(cors(corsOptions));
app.use(
  '/api/auth',
  createAuthTokenRoutes({
    getSession: ({ headers }) => auth.api.getSession({ headers }),
    users: userRepository,
    tokens: tokenService
  })
);
app.all('/api/auth/*splat', toNodeHandler(auth));
if (env.rateLimitEnabled) {
  app.use(
    '/api/health',
    createRateLimiter({
      ...sharedRateLimitOptions,
      max: env.healthRateLimitMax
    })
  );
  app.use(
    '/api/services',
    createRateLimiter({
      ...sharedRateLimitOptions,
      max: env.serviceRateLimitMax
    })
  );
  app.use(
    '/api',
    createRateLimiter({
      ...sharedRateLimitOptions,
      max: env.rateLimitMax
    })
  );
}
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use('/api/services', privateRoutes.technicianServices);
app.use('/api/bookings', privateRoutes.bookings);
app.use('/api/bookings', privateRoutes.technicianBookings);
app.use('/api/admin', privateRoutes.admin);
app.use('/api/users', privateRoutes.users);
app.use('/api/uploads', privateRoutes.uploads);
app.use('/api/payments', privateRoutes.payments);
app.use('/api', routes);
app.use(notFound);
app.use(errorHandler);

export default app;
