import { Router, type Request, type RequestHandler, type Response } from 'express';
import { createRequirePrimaryAdmin } from '../middleware/authentication';
import { adminDashboardService, type AdminDashboardService } from '../services/adminDashboard';
import { authService, type AuthService } from '../services/auth';

function asyncHandler(
  handler: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res).catch(next);
  };
}

export function createAdminRouter(
  dashboardService: AdminDashboardService = adminDashboardService,
  authenticationService: AuthService = authService,
): Router {
  const router = Router();

  router.get(
    '/admin/dashboard',
    createRequirePrimaryAdmin(authenticationService),
    asyncHandler(async (_req, res) => {
      res.json({ data: await dashboardService.getDashboard() });
    }),
  );

  return router;
}
