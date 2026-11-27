import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { ApiError } from '../middleware/apiError';
import { createRequireAuthenticatedUser, SESSION_COOKIE } from '../middleware/authentication';
import { validateRequest } from '../middleware/validateRequest';
import { authService, type AuthService } from '../services/auth';

const REMEMBERED_SESSION_MS = 7 * 24 * 60 * 60 * 1000;

const passwordSchema = z
  .string()
  .min(8)
  .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Password must be at most 72 bytes.');

const registrationSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
    studentId: z.string().trim().min(1).max(100).optional(),
    collegeName: z.string().trim().min(1).max(200).optional(),
    courseId: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100).optional(),
    semester: z.number().int().min(1).optional(),
    password: passwordSchema,
  })
  .strict()
  .refine(
    (value) => (value.studentId === undefined) === (value.collegeName === undefined),
    'Student ID and college must be provided together.',
  )
  .refine(
    (value) => value.semester === undefined || value.courseId !== undefined,
    'A course is required when providing a semester.',
  );

const loginSchema = z
  .object({
    email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
    password: passwordSchema,
    rememberMe: z.boolean().default(true),
  })
  .strict();

const profileUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    collegeName: z.string().trim().min(1).max(200).optional(),
    semester: z.number().int().min(1).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'At least one editable profile field is required.');

type RegistrationBody = z.infer<typeof registrationSchema>;
type LoginBody = z.infer<typeof loginSchema>;
type ProfileUpdateBody = z.infer<typeof profileUpdateSchema>;

function asyncHandler(
  handler: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res).catch(next);
  };
}

function useSecureCookie(req: Request): boolean {
  const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0].trim().toLowerCase();
  return process.env.NODE_ENV === 'production' || forwardedProto === 'https';
}

function setSessionCookie(
  req: Request,
  res: Response,
  token: string,
  rememberMe: boolean,
): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: useSecureCookie(req),
    sameSite: 'lax',
    path: '/api/v1',
    ...(rememberMe ? { maxAge: REMEMBERED_SESSION_MS } : {}),
  });
}

function clearSessionCookie(req: Request, res: Response): void {
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: useSecureCookie(req),
    sameSite: 'lax',
    path: '/api/v1',
  });
}

export function createAuthRouter(service: AuthService = authService): Router {
  const router = Router();
  const requireAuthenticatedUser = createRequireAuthenticatedUser(service);

  router.post(
    '/auth/register',
    validateRequest({ body: registrationSchema }),
    asyncHandler(async (req, res) => {
      const { body } = res.locals.validatedRequest as { body: RegistrationBody };
      const session = await service.register(body);
      setSessionCookie(req, res, session.token, session.rememberMe);
      res.status(201).json({ data: session.user });
    }),
  );

  router.post(
    '/auth/login',
    validateRequest({ body: loginSchema }),
    asyncHandler(async (req, res) => {
      const { body } = res.locals.validatedRequest as { body: LoginBody };
      const session = await service.login(body);
      setSessionCookie(req, res, session.token, session.rememberMe);
      res.json({ data: session.user });
    }),
  );

  router.post('/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.status(204).end();
  });

  router.get(
    '/users/me',
    requireAuthenticatedUser,
    asyncHandler(async (req, res) => {
      res.json({ data: res.locals.authenticatedUser });
    }),
  );

  router.patch(
    '/users/me',
    validateRequest({ body: profileUpdateSchema }),
    requireAuthenticatedUser,
    asyncHandler(async (req, res) => {
      const { body } = res.locals.validatedRequest as { body: ProfileUpdateBody };
      const user = res.locals.authenticatedUser as { id: string };
      const updatedProfile = await service.updateProfile(user.id, body);
      res.json({ data: updatedProfile });
    }),
  );

  return router;
}
