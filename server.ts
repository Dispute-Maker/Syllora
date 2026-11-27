import { createApp } from './server/app';
import { config } from './server/config/env';
import { connectToDatabase, disconnectFromDatabase } from './server/database';
import { createApiRouter } from './server/routes';
import { createAdminResourceService } from './server/services/adminResources';
import { createB2Storage } from './server/services/b2Storage';
import { createResourceFileService } from './server/services/resourceFiles';

const storage = createB2Storage(config.b2);
const adminResourceService = createAdminResourceService(storage);
const apiRouter = createApiRouter(
  undefined,
  undefined,
  undefined,
  undefined,
  adminResourceService,
  createResourceFileService(storage),
);
const app = createApp({ apiRouter });

const startServer = async () => {
  try {
    await connectToDatabase();
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'MongoDB connection failed for an unknown reason.');
    storage.close();
    process.exitCode = 1;
    return;
  }

  const stopCleanupWorker = adminResourceService.startCleanupWorker();
  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`Syllora server running on http://0.0.0.0:${config.port}`);
  });

  // Graceful shutdown for Render container instance updates
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}. Gracefully shutting down...`);
    void (async () => {
      await stopCleanupWorker();
      await new Promise<void>((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
      });
      console.log('HTTP server closed.');
      storage.close();
      await disconnectFromDatabase();
      process.exit(0);
    })().catch(error => {
      console.error(
        'Graceful shutdown failed:',
        error instanceof Error ? error.name : 'UnknownError',
      );
      process.exit(1);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

void startServer();

export default app;
