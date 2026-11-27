import { Router, type Request, type RequestHandler, type Response } from 'express';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { ApiError } from '../middleware/apiError';
import { createRequireAuthenticatedUser } from '../middleware/authentication';
import { validateRequest } from '../middleware/validateRequest';
import { authService, type AuthService } from '../services/auth';
import {
  RangeNotSatisfiableError,
  type ResourceFileService,
} from '../services/resourceFiles';

const resourceParamsSchema = z.object({
  resourceId: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(120),
});
const fileQuerySchema = z.object({ download: z.enum(['1']).optional() }).strict();

function asyncHandler(
  handler: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res).catch(next);
  };
}

function contentDisposition(filename: string, download: boolean): string {
  const fallback = filename.replace(/[^A-Za-z0-9._-]/g, '_') || 'document.pdf';
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${download ? 'attachment' : 'inline'}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function createResourceFileRouter(
  service: ResourceFileService,
  authenticationService: AuthService = authService,
): Router {
  const router = Router();

  router.get(
    '/resources/:resourceId/file',
    createRequireAuthenticatedUser(authenticationService),
    validateRequest({ params: resourceParamsSchema, query: fileQuerySchema }),
    asyncHandler(async (req, res) => {
      const validated = res.locals.validatedRequest as {
        params: { resourceId: string };
        query: { download?: '1' };
      };
      let file;
      try {
        file = await service.getPdf(validated.params.resourceId, req.headers.range);
      } catch (error) {
        if (error instanceof RangeNotSatisfiableError) {
          res.setHeader('Content-Range', error.contentRange);
        }
        throw error;
      }
      res.status(file.statusCode);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Length', file.contentLength);
      res.setHeader('Content-Disposition', contentDisposition(file.filename, validated.query.download === '1'));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (file.contentRange) res.setHeader('Content-Range', file.contentRange);

      try {
        await pipeline(file.body, res);
      } catch (error) {
        console.error(
          'Private PDF response stream failed:',
          error instanceof Error ? error.name : 'UnknownError',
        );
        if (!res.destroyed) res.destroy();
      }
    }),
  );

  return router;
}
