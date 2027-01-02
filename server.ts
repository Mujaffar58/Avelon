import express from 'express';
import fs from 'fs';
import path from 'path';
import {
  IS_PRODUCTION,
  PORT,
  ROOT_DIR,
  getAllowedOrigins,
  validateStartupEnvironment,
} from './server/config/env.js';
import { errorHandler } from './server/middleware/errorHandler.js';
import { initializeCataloguePersistence } from './server/repositories/catalogueRepo.js';
import { runPersistenceReadinessCheck } from './server/repositories/persistence.js';
import { initializePersistence } from './server/repositories/store.js';
import { apiRouter } from './server/routes/index.js';
import type { AuthedRequest } from './server/types/index.js';
import { assertVaultKeyReadyForProduction } from './server/utils/crypto.js';
import { logger } from './server/utils/logger.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security headers (preserve preview iframe compatibility while enforcing strict defaults)
const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://accounts.google.com https://apis.google.com https://checkout.razorpay.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https://lh3.googleusercontent.com https://firebasestorage.googleapis.com",
  "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://api.razorpay.com https://lumberjack.razorpay.com wss://*.firebaseio.com",
  "frame-src 'self' https://accounts.google.com https://*.firebaseapp.com https://api.razorpay.com https://checkout.razorpay.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(self "https://api.razorpay.com" "https://checkout.razorpay.com")');
  res.setHeader('Content-Security-Policy', CSP_HEADER);
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (IS_PRODUCTION && (req.secure || proto === 'https')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Restricted CORS for API routes (never wildcard on authenticated endpoints)
const allowedOrigins = new Set(getAllowedOrigins());
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    const host = (req.headers['x-forwarded-host'] || req.headers.host || '')
      .toString()
      .split(',')[0]
      .trim();
    let isSameHost = false;
    try {
      isSameHost = Boolean(host && new URL(origin).host === host);
    } catch {
      isSameHost = false;
    }
    if (isSameHost || allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Avelon-Scope, X-Avelon-Auth-Type, X-Avelon-Expected-User, X-Avelon-Expected-Role, X-Razorpay-Signature'
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') {
        return res.status(204).end();
      }
    }
  }
  return next();
});

// Capture raw body strictly for Razorpay webhook HMAC verification
app.use(
  express.json({
    limit: '8mb',
    verify: (req, _res, buf) => {
      const urlPath = String(req.url || '').split('?')[0];
      if (urlPath === '/api/payments/webhook') {
        (req as AuthedRequest).rawBody = Buffer.from(buf);
      }
    },
  })
);

// Mount modular API routes
app.use('/api', apiRouter);

// Centralized API error handler
app.use('/api', errorHandler);

async function startServer() {
  const startupCheck = validateStartupEnvironment();
  for (const warning of startupCheck.warnings) {
    logger.warn('startup_env_warning', { message: warning });
  }
  if (!startupCheck.ok) {
    throw new Error(`Startup aborted due to invalid configuration:\n- ${startupCheck.errors.join('\n- ')}`);
  }
  assertVaultKeyReadyForProduction();
  await initializePersistence();
  if (IS_PRODUCTION) {
    const readiness = await runPersistenceReadinessCheck({
      probeDatabase: startupCheck.mode === 'firestore',
      probeStorage: false,
    });
    if (!readiness.ready) {
      throw new Error(
        `Startup aborted: persistence backend "${startupCheck.mode}" failed readiness verification.`
      );
    }
  }
  await initializeCataloguePersistence();

  if (!IS_PRODUCTION) {
    process.env.DISABLE_HMR = 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });

    // Keep Vite 8 @vite/client exports intact while preventing failing WebSocket HMR retries
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) return next();
        const patched = result.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR WebSocket disabled in preview */'
          )
          .replace(
            'else throw new SendBeforeConnectError("send was called before connect");',
            'else return;'
          )
          .replace(
            'else throw new SendBeforeConnectError("invoke was called before connect");',
            'else return;'
          );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        return res.send(patched);
      } catch (err) {
        return next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    logger.info('avelon_server_started', { port: PORT, prod: IS_PRODUCTION });
  });
}

void startServer();
