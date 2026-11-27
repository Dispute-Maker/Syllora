import type { ErrorRequestHandler } from 'express';
import { ApiError } from './apiError';
import { B2StorageError } from '../services/b2Storage';

function getBodyParserErrorType(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('type' in error)) {
    return undefined;
  }

  return typeof error.type === 'string' ? error.type : undefined;
}

export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  let apiError: ApiError;
  const bodyParserErrorType = getBodyParserErrorType(error);

  if (error instanceof ApiError) {
    apiError = error;
  } else if (error instanceof B2StorageError) {
    apiError = new ApiError(
      503,
      'STORAGE_UNAVAILABLE',
      'Private file storage is temporarily unavailable.',
    );
  } else if (bodyParserErrorType === 'entity.parse.failed') {
    apiError = new ApiError(400, 'INVALID_JSON', 'Request body contains malformed JSON.');
  } else if (bodyParserErrorType === 'entity.too.large') {
    apiError = new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds the allowed size.');
  } else {
    console.error('Unhandled API error:', error instanceof Error ? error.name : 'UnknownError');
    apiError = new ApiError(500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
  }

  res.status(apiError.statusCode).json({
    error: {
      code: apiError.code,
      message: apiError.message,
      ...(apiError.details === undefined ? {} : { details: apiError.details }),
    },
  });
};
