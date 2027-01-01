import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { getEnvironmentStatus } from './server/db.ts';
import { runMigrations } from './server/migrateRunner.ts';
import authProxyRouter, { emailWebhookRouter } from './server/routes/authProxy.ts';
import companyRouter from './server/routes/company.ts';
import usersRouter from './server/routes/users.ts';
import legalAndAuditRouter from './server/routes/legalAndAudit.ts';
import hrRouter from './server/routes/hr.ts';
import contractsRouter from './server/routes/contracts.ts';
import payrollRouter from './server/routes/payroll.ts';
import commercialRouter from './server/routes/commercial.ts';
import posRouter from './server/routes/pos.ts';
import primaveraRouter from './server/routes/primavera.ts';
import financeRouter from './server/routes/finance.ts';
import taxAndReportsRouter from './server/routes/taxAndReports.ts';
import hrLifecycleRouter from './server/routes/hrLifecycle.ts';
import { zktecoAdminRouter, zktecoIclockRouter } from './server/routes/zkteco.ts';
import type { AuthenticatedRequest } from './server/auth.ts';

const PORT = Number(process.env.PORT ?? 3000);
const isProduction = process.env.NODE_ENV === 'production';

export async function createApp({ includeFrontend = true }: { includeFrontend?: boolean } = {}) {
  const app = express();
  app.set('trust proxy', 1);

  // Request ID para rastreabilidade de auditoria e erros
  app.use((req: AuthenticatedRequest, res, next) => {
    const id = crypto.randomUUID();
    req.requestId = id;
    res.setHeader('X-Request-Id', id);
    next();
  });

  // Helmet: HSTS, nosniff e CSP (em dev permite inline scripts do Vite/React)
  app.use(
    helmet({
      contentSecurityPolicy: isProduction
        ? {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'"],
              styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
              fontSrc: ["'self'", 'https://fonts.gstatic.com'],
              imgSrc: ["'self'", 'data:', 'blob:'],
              connectSrc: ["'self'"],
              frameAncestors: ["'self'", 'https://*.google.com', 'https://*.run.app'],
            },
          }
        : false,
      frameguard: false, // Permitir iframe de pre-visualizacao no AI Studio
      hsts: isProduction ? { maxAge: 31536000, includeSubDomains: true } : false,
    })
  );

  // CORS restrito: permite pedidos same-origin (matching X-Forwarded-Host/Host)
  // e origens explicitamente listadas em ALLOWED_ORIGINS / APP_URL (nunca wildcard).
  const allowlist = new Set(
    [
      ...(process.env.ALLOWED_ORIGINS ?? '').split(','),
      process.env.APP_URL ?? '',
    ]
      .map((o) => o.trim().replace(/\/+$/, '').toLowerCase())
      .filter(Boolean)
  );

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (!origin) return next();

    const normalizedOrigin = origin.replace(/\/+$/, '').toLowerCase();
    let isSameOrigin = false;
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const rawHostHeader = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      if (rawHostHeader && originHost === rawHostHeader) {
        isSameOrigin = true;
      }
    } catch {
      isSameOrigin = false;
    }

    if (isSameOrigin || allowlist.has(normalizedOrigin)) {
      return cors({
        origin,
        credentials: false, // Autenticacao via Authorization: Bearer em memoria
      })(req, res, next);
    }

    if (req.path.startsWith('/api')) {
      return res.status(403).json({ error: 'Origem não autorizada pela política CORS.' });
    }
    return next();
  });

  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buffer) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buffer;
      },
    })
  );

  // Limite de pedidos global e mais restrito em autenticacao
  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Demasiados pedidos. Aguarde alguns minutos e tente novamente.' },
  });

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Demasiadas tentativas de autenticação. Tente novamente dentro de 15 minutos.' },
  });

  app.use('/api', apiLimiter);

  // Rotas de estado real do ambiente (sem nunca devolver segredos)
  app.get('/api/health', async (_req, res) => {
    const status = await getEnvironmentStatus();
    res.status(status.ready ? 200 : 200).json({
      ok: true,
      app: 'OST Business360',
      timezone: 'Africa/Maputo',
      timestamp: new Date().toISOString(),
      environmentReady: status.ready,
    });
  });

  app.get('/api/config/status', async (_req, res) => {
    const status = await getEnvironmentStatus();
    res.json(status);
  });

  app.use('/api/auth/email-webhook', emailWebhookRouter);
  app.use('/api/auth', authLimiter, authProxyRouter);
  app.use('/api', companyRouter);
  app.use('/api', usersRouter);
  app.use('/api', legalAndAuditRouter);
  app.use('/api', contractsRouter);
  app.use('/api', hrRouter);
  app.use('/api', payrollRouter);
  app.use('/api', commercialRouter);
  app.use('/api', posRouter);
  app.use('/api', primaveraRouter);
  app.use('/api', financeRouter);
  app.use('/iclock', zktecoIclockRouter);
  app.use('/api', taxAndReportsRouter);
  app.use('/api', hrLifecycleRouter);
  app.use('/api', zktecoAdminRouter);

  // Tratamento seguro de erros da API
  app.use('/api', (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err.message.includes('CORS')) {
      return res.status(403).json({ error: err.message });
    }
    console.error('Erro não tratado na API:', err.message);
    return res.status(500).json({ error: 'Não foi possível concluir a operação.' });
  });

  // Frontend Vite em dev ou build estatico em producao
  const distDir = path.resolve(process.cwd(), 'dist');
  if (includeFrontend && !isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (includeFrontend && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

if (!process.env.VERCEL) {
  createApp()
    .then((app) => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`OST Business360 server listening on http://localhost:${PORT}`);
        if (process.env.MIGRATION_DATABASE_URL?.trim()) {
          void runMigrations()
            .then((mig) => {
              if (mig.error) {
                console.error('[MIGRATE] Erro ao aplicar migrações no arranque:', mig.error);
              } else if (mig.applied.length > 0) {
                console.log(`[MIGRATE] ${mig.applied.length} migração(ões) aplicada(s) com sucesso.`);
              }
            })
            .catch((err) => {
              console.error(
                '[MIGRATE] Falha inesperada no arranque:',
                err instanceof Error ? err.message : err
              );
            });
        }
      });
    })
    .catch((err) => {
      console.error('Falha ao iniciar servidor:', err);
      process.exit(1);
    });
}
