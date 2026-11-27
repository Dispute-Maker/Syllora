import type { Request, RequestHandler } from 'express';
import { ApiError } from './apiError';
import { authService, type AuthService } from '../services/auth';

export const SESSION_COOKIE = 'syllora_session';

type RequiredRole = 'admin';
const mongoObjectIdPattern = /^[a-fA-F0-9]{24}$/;

function readSessionToken(cookieHeader?: string): string | undefined {
  if (!cookieHeader) {
    return undefined;
  }

  for (const entry of cookieHeader.split(';')) {
    const separator = entry.indexOf('=');
    if (separator < 0 || entry.slice(0, separator).trim() !== SESSION_COOKIE) {
      continue;
    }
    return entry.slice(separator + 1).trim() || undefined;
  }
  return undefined;
}

function createAuthenticationMiddleware(
  service: AuthService = authService,
  requiredRole?: RequiredRole,
  requiredUserId?: string,
): RequestHandler {
  return (req: Request, res, next) => {
    const token = readSessionToken(req.headers.cookie);
    if (!token) {
      next(new ApiError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.'));
      return;
    }

    void service
      .authenticatePrincipal(token)
      .then(principal => {
        if (!principal) {
          next(new ApiError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.'));
          return;
        }
        if (requiredRole && principal.role !== requiredRole) {
          next(new ApiError(403, 'FORBIDDEN', 'Administrator access is required.'));
          return;
        }
        if (requiredUserId !== undefined) {
          if (!mongoObjectIdPattern.test(requiredUserId)) {
            next(
              new ApiError(
                500,
                'PRIMARY_ADMIN_NOT_CONFIGURED',
                'Primary Admin authorization is not configured.',
              ),
            );
            return;
          }
          if (principal.user.id.toLowerCase() !== requiredUserId.toLowerCase()) {
            next(new ApiError(403, 'FORBIDDEN', 'Primary Admin access is required.'));
            return;
          }
        }
        res.locals.authenticatedUser = principal.user;
        next();
      })
      .catch(next);
  };
}

export function createRequireAuthenticatedUser(
  service: AuthService = authService,
): RequestHandler {
  return createAuthenticationMiddleware(service);
}

export function createRequirePrimaryAdmin(
  service: AuthService = authService,
  primaryAdminUserId = process.env.PRIMARY_ADMIN_USER_ID ?? '',
): RequestHandler {
  return createAuthenticationMiddleware(service, 'admin', primaryAdminUserId);
}
