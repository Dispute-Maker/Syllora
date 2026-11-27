import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { ApiError } from '../middleware/apiError';
import { validateRequest } from '../middleware/validateRequest';
import { RESOURCE_TYPES } from '../models/Resource';
import { resourceService, type ExploreSearchFilters, type ResourceListFilters, type ResourceService } from '../services/resources';

const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(120);
const identifierSchema = z
  .string()
  .regex(/^(?:[a-fA-F0-9]{24}|[a-z0-9]+(?:-[a-z0-9]+)*)$/)
  .max(120);
const searchTypes = ['all', 'subject', 'topic', ...RESOURCE_TYPES] as const;

const resourceListQuerySchema = z.object({
  courseId: identifierSchema.optional(),
  semesterId: z.coerce.number().int().min(1).optional(),
  subjectId: identifierSchema.optional(),
  unitId: z.coerce.number().int().min(1).optional(),
  type: z.enum(RESOURCE_TYPES).optional(),
  examYear: z.string().regex(/^\d{4}$/).optional(),
  examSession: z.enum(['Nov-Dec', 'May-June']).optional(),
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();

const exploreQuerySchema = z.object({
  q: z.string().trim().max(200).default(''),
  semester: z.coerce.number().int().min(1).optional(),
  subjectId: identifierSchema.optional(),
  type: z.enum(searchTypes).default('all'),
}).strict();

const resourceParamsSchema = z.object({ resourceId: slugSchema });

function asyncHandler(
  handler: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res).catch(next);
  };
}

function validatedQuery<T>(res: Response): T {
  const validatedRequest = res.locals.validatedRequest as { query: T } | undefined;
  if (!validatedRequest) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'Validated request data is unavailable.');
  }
  return validatedRequest.query;
}

export function createResourceRouter(service: ResourceService = resourceService): Router {
  const router = Router();

  router.get(
    '/resources',
    validateRequest({ query: resourceListQuerySchema }),
    asyncHandler(async (_req, res) => {
      const filters = validatedQuery<ResourceListFilters>(res);
      const result = await service.listResources(filters);
      res.json({ data: result.data, pagination: result.pagination });
    }),
  );

  router.get(
    '/resources/:resourceId/related',
    validateRequest({ params: resourceParamsSchema }),
    asyncHandler(async (req, res) => {
      const resources = await service.listRelatedResources(req.params.resourceId);
      if (!resources) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Resource not found.');
      }
      res.json({ data: resources });
    }),
  );

  router.get(
    '/resources/:resourceId',
    validateRequest({ params: resourceParamsSchema }),
    asyncHandler(async (req, res) => {
      const resource = await service.getResource(req.params.resourceId);
      if (!resource) {
        throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Resource not found.');
      }
      res.json({ data: resource });
    }),
  );

  router.get(
    '/explore/search',
    validateRequest({ query: exploreQuerySchema }),
    asyncHandler(async (_req, res) => {
      const filters = validatedQuery<ExploreSearchFilters>(res);
      const results = await service.searchExplore(filters);
      res.json({ data: results });
    }),
  );

  return router;
}
