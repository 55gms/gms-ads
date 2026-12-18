import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { advertiserAuthRouter } from './auth/advertiserRoutes.js';
import { authRouter } from './auth/routes.js';
import { config, rootDir } from './config.js';
import { query } from './db/pool.js';
import { requirePortal } from './middleware/advertiser.js';
import { cookies } from './middleware/auth.js';
import { errorHandler, notFound } from './middleware/errors.js';
import { authLimiter } from './middleware/rateLimit.js';
import { advertiserPublicRouter, advertiserRouter } from './routes/advertiser/index.js';
import { adminRouter } from './routes/admin/index.js';
import { mediaRouter } from './routes/media.js';
import { stripeRouter } from './routes/stripe.js';
import { v1Router } from './routes/v1.js';
import { videoRouter } from './routes/video.js';

const spaDir = path.join(rootDir, 'web/dist');

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.set('etag', false);

  // Strict CSP for the admin SPA. Images may come from https hosts because
  // external creatives and avatars live elsewhere. No CORS headers anywhere.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          styleSrcAttr: ["'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          // Video previews come from the Bunny CDN or an allowlisted host.
          mediaSrc: ["'self'", 'blob:', 'https:'],
          fontSrc: ["'self'"],
          // Video uploads go from the browser straight to Bunny over TUS.
          connectSrc: ["'self'", 'https://video.bunnycdn.com', ...(config.bunny.cdnHost ? [new URL('https://' + config.bunny.cdnHost).origin] : [])],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-origin' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts: config.isProd,
    })
  );

  app.get('/healthz', async (_req, res) => {
    try {
      await query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  // Stripe signs the raw body: mounted before cookies and any JSON parser.
  app.use('/stripe', requirePortal, stripeRouter);
  app.use('/media', mediaRouter);
  app.use('/api/v1', v1Router);
  app.use('/api/v1', videoRouter);

  app.use(cookies);
  app.use('/auth', authRouter);
  app.use('/advertise/auth', authLimiter, requirePortal, advertiserAuthRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/advertiser/public', advertiserPublicRouter);
  app.use('/api/advertiser', advertiserRouter);
  app.use(['/api', '/auth', '/media', '/advertise/auth', '/stripe'], notFound);

  // Built SPA: hashed assets are immutable, index.html is always revalidated.
  if (fs.existsSync(spaDir)) {
    app.use(
      express.static(spaDir, {
        index: false,
        setHeaders: (res, file) => {
          const immutable = file.includes(`${path.sep}assets${path.sep}`) || file.includes(`${path.sep}fonts${path.sep}`);
          res.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
        },
      })
    );
    app.get('*', (req, res, next) => {
      if (req.method !== 'GET' || !req.accepts('html')) return next();
      res.set('Cache-Control', 'no-cache');
      res.sendFile(path.join(spaDir, 'index.html'));
    });
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
