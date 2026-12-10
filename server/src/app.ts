import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import fs from 'node:fs';
import path from 'node:path';
import { requireAuth, requirePermission } from './auth.js';
import { pool } from './db.js';
import { errorHandler } from './errors.js';
import { activitiesRouter } from './routes/activities.js';
import { authRouter } from './routes/auth.js';
import { clearancesRouter } from './routes/clearances.js';
import { dashboardRouter } from './routes/dashboard.js';
import { overviewRouter } from './routes/overview.js';
import { filesRouter } from './routes/files.js';
import { followupRouter } from './routes/followup.js';
import { notificationsRouter } from './routes/notifications.js';
import { outboundRouter } from './routes/outbound.js';
import { rfqRouter } from './routes/rfq.js';
import { posRouter } from './routes/pos.js';
import { reportsRouter } from './routes/reports.js';
import { settingsRouter } from './routes/settings.js';
import { sosRouter } from './routes/sos.js';
import { supplierRouter } from './routes/supplier.js';
import { customerRouter } from './routes/customer.js';
import { exportFollowupRouter } from './routes/exportFollowup.js';
import { freeIssuesRouter } from './routes/freeIssues.js';
import { uploadsRouter } from './routes/uploads.js';

export function createApp({ logRequests = true, webDir }: { logRequests?: boolean; webDir?: string } = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false }));
  if (logRequests) app.use(morgan('tiny'));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/api/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/supplier', supplierRouter); // public: supplier shipment notification links
  app.use('/api/customer', customerRouter); // public: customer booking / collection links (export)
  app.use('/api', requireAuth);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/overview', overviewRouter);
  app.use('/api/uploads', uploadsRouter);
  app.use('/api/pos', posRouter);
  app.use('/api/pos', followupRouter);
  app.use('/api/pos', outboundRouter);
  app.use('/api/pos', rfqRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/clearances', clearancesRouter);
  app.use('/api/free-issues', freeIssuesRouter);
  app.use('/api/sos', sosRouter);
  app.use('/api/sos', exportFollowupRouter);
  app.use('/api/activities', activitiesRouter);
  app.use('/api/reports', requirePermission('reports:view'), reportsRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/files', filesRouter);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // In the single-container setup the API also serves the built web app.
  if (webDir && fs.existsSync(path.join(webDir, 'index.html'))) {
    app.use(express.static(webDir, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(webDir, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}
