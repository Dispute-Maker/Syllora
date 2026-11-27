import multer, { MulterError } from 'multer';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { Types } from 'mongoose';
import { ApiError } from '../middleware/apiError';
import { createRequirePrimaryAdmin } from '../middleware/authentication';
import { validateRequest } from '../middleware/validateRequest';
import type { AdminResourceService } from '../services/adminResources';
import { MAX_PDF_SIZE_BYTES } from '../services/pdfValidation';
import { authService, type AuthService } from '../services/auth';
import { RESOURCE_PUBLICATION_STATUSES } from '../models/Resource';

const resourceSlug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(120);
const identifier = z.string().regex(/^(?:[a-fA-F0-9]{24}|[a-z0-9]+(?:-[a-z0-9]+)*)$/).max(120);
const pdfResourceType = z.enum(['notes', 'pyq', 'solution']);
const stringArray = (max: number, itemMax: number) =>
  z.array(z.string().trim().min(1).max(itemMax)).max(max);

const adminListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  publicationStatus: z.enum(RESOURCE_PUBLICATION_STATUSES).optional(),
  type: z.enum(['notes', 'pyq', 'solution', 'video']).optional(),
  courseId: identifier.optional(),
  subjectId: identifier.optional(),
  q: z.string().trim().max(200).optional(),
}).strict();

const multipartMetadataSchema = z.object({
  slug: resourceSlug,
  title: z.string().trim().min(1).max(300),
  type: pdfResourceType,
  description: z.string().trim().min(1).max(6000),
  courseId: identifier,
  subjectId: identifier,
  semesterId: z.coerce.number().int().min(1),
  unitId: z.coerce.number().int().min(1).optional(),
  examYear: z.string().regex(/^\d{4}$/).optional(),
  examSession: z.enum(['Nov-Dec', 'May-June']).optional(),
  relatedResourceIds: z.string().optional().transform(value =>
    value ? value.split(',').map(item => item.trim()).filter(Boolean) : undefined,
  ),
  keywords: z.string().optional().transform(value =>
    value ? value.split(',').map(item => item.trim()).filter(Boolean) : undefined,
  ),
  authorOrSource: z.string().trim().max(300).optional(),
}).strict();

const updateSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().trim().min(1).max(6000).optional(),
  courseId: identifier.optional(),
  subjectId: identifier.optional(),
  semesterId: z.number().int().min(1).optional(),
  unitId: z.number().int().min(1).nullable().optional(),
  examYear: z.string().regex(/^\d{4}$/).nullable().optional(),
  examSession: z.enum(['Nov-Dec', 'May-June']).nullable().optional(),
  relatedResourceIds: stringArray(50, 120).optional(),
  keywords: stringArray(50, 100).optional(),
  authorOrSource: z.string().trim().max(300).nullable().optional(),
  publicationStatus: z.enum(['draft', 'published', 'unpublished']).optional(),
}).strict().refine(value => Object.keys(value).length > 0, {
  message: 'At least one resource field must be provided.',
});

const deletionSchema = z.object({ confirmation: z.literal('DELETE') }).strict();
const slugParamsSchema = z.object({ resourceId: resourceSlug });

const multipartUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PDF_SIZE_BYTES,
    files: 1,
    fields: 13,
    parts: 14,
    fieldSize: 64 * 1024,
  },
}).single('file');

function asyncHandler(
  handler: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res).catch(next);
  };
}

const parseMultipartUpload: RequestHandler = (req, res, next) => {
  multipartUpload(req, res, error => {
    if (!error) {
      next();
      return;
    }
    if (error instanceof MulterError) {
      const isLarge = error.code === 'LIMIT_FILE_SIZE';
      next(new ApiError(
        isLarge ? 413 : 400,
        isLarge ? 'PAYLOAD_TOO_LARGE' : 'INVALID_MULTIPART_REQUEST',
        isLarge
          ? 'PDF files must not exceed 25 MB.'
          : 'The multipart upload request is invalid.',
      ));
      return;
    }
    next(error);
  });
};

function actorIdFromResponse(res: Response): string {
  const user = res.locals.authenticatedUser as { id?: string } | undefined;
  if (!user?.id || !Types.ObjectId.isValid(user.id)) {
    throw new ApiError(401, 'AUTHENTICATION_REQUIRED', 'The authenticated Admin identity is invalid.');
  }
  return user.id;
}

function validated<T>(res: Response, part: 'body' | 'params' | 'query'): T {
  const value = (res.locals.validatedRequest as Record<string, unknown> | undefined)?.[part];
  if (value === undefined) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Validated request data is unavailable.');
  }
  return value as T;
}

function uploadedFile(req: Request) {
  if (!req.file) {
    throw new ApiError(400, 'PDF_REQUIRED', 'A PDF file is required.');
  }
  return req.file;
}

export function createAdminResourcesRouter(
  service: AdminResourceService,
  authenticationService: AuthService = authService,
): Router {
  const router = Router();
  const requireAdmin = createRequirePrimaryAdmin(authenticationService);

  router.get(
    '/admin/resources',
    requireAdmin,
    validateRequest({ query: adminListQuery }),
    asyncHandler(async (_req, res) => {
      const query = validated<z.infer<typeof adminListQuery>>(res, 'query');
      res.json(await service.listResources(query));
    }),
  );

  router.post(
    '/admin/resources',
    requireAdmin,
    parseMultipartUpload,
    validateRequest({ body: multipartMetadataSchema }),
    asyncHandler(async (req, res) => {
      const metadata = validated<z.infer<typeof multipartMetadataSchema>>(res, 'body');
      const resource = await service.createResource(
        metadata,
        uploadedFile(req),
        actorIdFromResponse(res),
      );
      res.status(201).json({ data: resource });
    }),
  );

  router.put(
    '/admin/resources/:resourceId/file',
    requireAdmin,
    validateRequest({ params: slugParamsSchema }),
    parseMultipartUpload,
    asyncHandler(async (req, res) => {
      const params = validated<{ resourceId: string }>(res, 'params');
      const resource = await service.replaceFile(
        params.resourceId,
        uploadedFile(req),
        actorIdFromResponse(res),
      );
      res.json({ data: resource });
    }),
  );

  router.patch(
    '/admin/resources/:resourceId',
    requireAdmin,
    validateRequest({ params: slugParamsSchema, body: updateSchema }),
    asyncHandler(async (_req, res) => {
      const params = validated<{ resourceId: string }>(res, 'params');
      const input = validated<z.infer<typeof updateSchema>>(res, 'body');
      res.json({
        data: await service.updateResource(params.resourceId, input, actorIdFromResponse(res)),
      });
    }),
  );

  router.delete(
    '/admin/resources/:resourceId',
    requireAdmin,
    validateRequest({ params: slugParamsSchema, body: deletionSchema }),
    asyncHandler(async (_req, res) => {
      const params = validated<{ resourceId: string }>(res, 'params');
      const result = await service.deleteResource(
        params.resourceId,
        actorIdFromResponse(res),
      );
      res.status(result.cleanupPending ? 202 : 200).json({
        data: { status: result.cleanupPending ? 'cleanup_pending' : 'deleted' },
      });
    }),
  );

  return router;
}
