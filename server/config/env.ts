import 'dotenv/config';
import { z } from 'zod';

const environmentSchema = z.object({
  MONGODB_URI: z.string().refine((value) => value.trim().length > 0),
  JWT_SECRET: z.string().min(32),
  PRIMARY_ADMIN_USER_ID: z
    .string()
    .regex(/^[a-fA-F0-9]{24}$/)
    .transform((value) => value.toLowerCase()),
  B2_KEY_ID: z.string().trim().min(1),
  B2_APPLICATION_KEY: z.string().trim().min(1),
  B2_BUCKET_NAME: z.string().trim().min(1),
  B2_ENDPOINT: z
    .string()
    .trim()
    .transform((value) =>
      /^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^https?:/i.test(value)
        ? value
        : `https://${value}`,
    )
    .pipe(z.string().url())
    .refine((value) => {
      try {
        const endpoint = new URL(value);
        return (
          endpoint.protocol === 'https:' &&
          endpoint.hostname === 's3.eu-central-003.backblazeb2.com' &&
          endpoint.port === '' &&
          endpoint.username === '' &&
          endpoint.password === '' &&
          endpoint.pathname === '/' &&
          endpoint.search === '' &&
          endpoint.hash === ''
        );
      } catch {
        return false;
      }
    }),
  NODE_ENV: z.string().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).optional(),
});

const parsedEnvironment = environmentSchema.safeParse(process.env);

if (!parsedEnvironment.success) {
  const invalidVariables = [
    ...new Set(
      parsedEnvironment.error.issues.map((issue) =>
        issue.path.length > 0 ? issue.path.join('.') : 'environment',
      ),
    ),
  ];
  throw new Error(`Invalid environment configuration: ${invalidVariables.join(', ')}.`);
}

const nodeEnv = parsedEnvironment.data.NODE_ENV ?? 'development';

export const config = Object.freeze({
  nodeEnv,
  port: parsedEnvironment.data.PORT ?? (nodeEnv === 'production' ? 3000 : 3001),
  isProduction: nodeEnv === 'production',
  primaryAdminUserId: parsedEnvironment.data.PRIMARY_ADMIN_USER_ID,
  b2: Object.freeze({
    keyId: parsedEnvironment.data.B2_KEY_ID,
    applicationKey: parsedEnvironment.data.B2_APPLICATION_KEY,
    bucketName: parsedEnvironment.data.B2_BUCKET_NAME,
    endpoint: parsedEnvironment.data.B2_ENDPOINT,
    region: 'eu-central-003' as const,
  }),
});
