import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';
import { ApiError } from './apiError';

type RequestPart = 'body' | 'params' | 'query';
type RequestSchemas = Partial<Record<RequestPart, ZodType>>;

export function validateRequest(schemas: RequestSchemas): RequestHandler {
  return (req, res, next) => {
    const validatedRequest: Partial<Record<RequestPart, unknown>> = {};

    for (const part of ['body', 'params', 'query'] as const) {
      const schema = schemas[part];
      if (!schema) {
        continue;
      }

      const result = schema.safeParse(req[part]);
      if (!result.success) {
        next(
          new ApiError(
            400,
            'VALIDATION_ERROR',
            'Request validation failed.',
            result.error.issues.map((issue) => ({
              path: issue.path.map(String),
              code: issue.code,
              message: issue.message,
            })),
          ),
        );
        return;
      }

      validatedRequest[part] = result.data;
    }

    res.locals.validatedRequest = validatedRequest;
    next();
  };
}
