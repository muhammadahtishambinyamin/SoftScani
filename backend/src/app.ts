import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { decryptPayloadMiddleware } from './middleware/decryptPayload.js';
import { errorHandler } from './middleware/errorHandler.js';
import { adminRouter } from './routes/admin.js';
import { agentRouter } from './routes/agent.js';
import { healthRouter } from './routes/health.js';
import { kioskRouter } from './routes/kiosk.js';
import { vendorRouter } from './routes/vendor.js';

export function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  const cleanOrigin = origin.replace(/\/$/, '');
  const configured = env.CORS_ORIGIN.split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);

  if (configured.includes('*') || configured.includes(cleanOrigin)) return true;

  // Support wildcard patterns in CORS_ORIGIN such as https://*.netlify.app
  for (const pattern of configured) {
    if (pattern.includes('*')) {
      const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '[a-z0-9-]+');
      if (new RegExp(`^${escaped}$`, 'i').test(cleanOrigin)) {
        return true;
      }
    }
  }

  if (env.NODE_ENV === 'development') {
    return (
      /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:\d+)?$/i.test(
        cleanOrigin
      ) || /^https:\/\/[a-z0-9-]+\.netlify\.app$/i.test(cleanOrigin)
    );
  }
  return false;
}

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' }
    })
  );
  app.use(
    cors({
      origin: (origin, callback) => {
        if (isAllowedCorsOrigin(origin)) {
          callback(null, true);
        } else {
          callback(new Error(`Origin ${origin} not allowed by CORS`));
        }
      },
      credentials: true
    })
  );
  app.use(express.json({ limit: '10mb' }));

  app.use('/api', healthRouter);
  app.use('/api', decryptPayloadMiddleware);
  app.use('/api/admin', adminRouter);
  app.use('/api/agent', agentRouter);
  app.use('/api/vendor', vendorRouter);
  app.use('/api/kiosk', kioskRouter);

  app.use(errorHandler);
  return app;
}
