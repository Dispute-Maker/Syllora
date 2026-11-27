import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { ApiError } from '../middleware/apiError';
import { validateRequest } from '../middleware/validateRequest';
import { catalogService, type CatalogService } from '../services/catalog';

const identifierSchema = z
  .string()
  .regex(/^(?:[a-fA-F0-9]{24}|[a-z0-9]+(?:-[a-z0-9]+)*)$/);

const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();
const subjectListQuerySchema = paginationSchema.extend({
  semester: z.coerce.number().int().min(1).optional(),
  includeProvisional: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
}).strict();

const courseParamsSchema = z.object({ courseId: identifierSchema });
const subjectParamsSchema = z.object({ subjectId: identifierSchema });

type Pagination = z.infer<typeof paginationSchema>;

function parseQuery<T extends z.ZodType>(schema: T, query: Request['query']): z.infer<T> {
  const result = schema.safeParse(query);
  if (!result.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Request validation failed.',
      result.error.issues.map((issue) => ({
        path: issue.path.map(String),
        code: issue.code,
        message: issue.message,
      })),
    );
  }
  return result.data;
}

function parsePagination(query: Request['query']): Pagination {
  return parseQuery(paginationSchema, query);
}

function asyncHandler(
  handler: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res).catch(next);
  };
}

export function createCatalogRouter(service: CatalogService = catalogService): Router {
  const router = Router();

  router.get(
    '/courses',
    asyncHandler(async (req, res) => {
      const result = await service.listCourses(parsePagination(req.query));
      res.json({ data: result.data, pagination: result.pagination });
    }),
  );

  router.get(
    '/courses/:courseId/subjects',
    validateRequest({ params: courseParamsSchema }),
    asyncHandler(async (req, res) => {
      const { semester, includeProvisional, ...pagination } = parseQuery(
        subjectListQuerySchema,
        req.query,
      );
      const result = await service.listSubjects(
        req.params.courseId,
        pagination,
        semester,
        includeProvisional,
      );
      if (!result) {
        throw new ApiError(404, 'COURSE_NOT_FOUND', 'Course not found.');
      }
      res.json({ data: result.data, pagination: result.pagination });
    }),
  );

  router.get(
    '/courses/:courseId',
    validateRequest({ params: courseParamsSchema }),
    asyncHandler(async (req, res) => {
      const course = await service.getCourse(req.params.courseId);
      if (!course) {
        throw new ApiError(404, 'COURSE_NOT_FOUND', 'Course not found.');
      }
      res.json({ data: course });
    }),
  );

  router.get(
    '/subjects/:subjectId',
    validateRequest({ params: subjectParamsSchema }),
    asyncHandler(async (req, res) => {
      const subject = await service.getSubject(req.params.subjectId);
      if (!subject) {
        throw new ApiError(404, 'SUBJECT_NOT_FOUND', 'Subject not found.');
      }
      res.json({ data: subject });
    }),
  );

  return router;
}
