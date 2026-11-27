import { Router } from 'express';
import { createAuthRouter } from './auth';
import { createAdminRouter } from './admin';
import { createCatalogRouter } from './catalog';
import { createResourceRouter } from './resources';
import type { CatalogService } from '../services/catalog';
import type { AuthService } from '../services/auth';
import type { ResourceService } from '../services/resources';
import type { AdminDashboardService } from '../services/adminDashboard';
import type { AdminResourceService } from '../services/adminResources';
import type { ResourceFileService } from '../services/resourceFiles';
import { createAdminResourcesRouter } from './adminResources';
import { createResourceFileRouter } from './resourceFiles';
import { authService as defaultAuthService } from '../services/auth';

export function createApiRouter(
  catalogService?: CatalogService,
  authService?: AuthService,
  resourceService?: ResourceService,
  adminDashboardService?: AdminDashboardService,
  adminResourceService?: AdminResourceService,
  resourceFileService?: ResourceFileService,
): Router {
  const router = Router();

  router.use(createCatalogRouter(catalogService));
  router.use(createResourceRouter(resourceService));
  router.use(createAuthRouter(authService));
  router.use(createAdminRouter(adminDashboardService, authService));
  if (adminResourceService) {
    router.use(createAdminResourcesRouter(adminResourceService, authService ?? defaultAuthService));
  }
  if (resourceFileService) {
    router.use(createResourceFileRouter(resourceFileService, authService ?? defaultAuthService));
  }

  return router;
}
