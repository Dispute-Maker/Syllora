import express, { type Router } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ApiError } from './middleware/apiError';
import { errorHandler } from './middleware/errorHandler';
import { createApiRouter } from './routes';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));

export interface CreateAppOptions {
  apiRouter?: Router;
}

export function createApp({ apiRouter = createApiRouter() }: CreateAppOptions = {}) {
  const app = express();
  const distPath = path.join(currentDirectory, '..', 'dist');

  app.use(express.json({ limit: '1mb' }));

  app.all(['/healthz', '/api/health', '/_ah/health'], (_req, res) => {
    res.status(200).json({
      status: 'ok',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/v1', apiRouter);
  app.use('/api/v1', (_req, _res, next) => {
    next(new ApiError(404, 'NOT_FOUND', 'API route not found.'));
  });

  if (fs.existsSync(distPath)) {
    app.use('/Syllora', express.static(distPath));
    app.use(express.static(distPath));
  }

  const publicPath = path.join(currentDirectory, '..', 'public');
  if (fs.existsSync(publicPath)) {
    app.use('/Syllora', express.static(publicPath));
    app.use(express.static(publicPath));
  }

  app.get('*', (_req, res) => {
    const distIndex = path.join(distPath, 'index.html');
    if (fs.existsSync(distIndex)) {
      return res.sendFile(distIndex);
    }

    const rootIndex = path.join(currentDirectory, '..', 'index.html');
    if (fs.existsSync(rootIndex)) {
      return res.sendFile(rootIndex);
    }

    return res.status(200).send(`<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Syllora - Academic Resources</title>
  </head>
  <body>
    <div id="root">Syllora is loading...</div>
  </body>
</html>`);
  });

  app.use(errorHandler);

  return app;
}
