export type ProvisioningStage =
  | 'MongoDB connection'
  | 'Existing Admin lookup'
  | 'Target student account lookup'
  | 'Admin role update'
  | 'MongoDB disconnection';

export interface SafeErrorDetails {
  name: string;
  code?: string | number;
}

function safeErrorName(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value)
    ? value
    : 'UnknownError';
}

function safeErrorCode(value: unknown): string | number | undefined {
  if (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= -2147483648 &&
    value <= 2147483647
  ) {
    return value;
  }
  if (typeof value === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(value)) {
    return value;
  }
  return undefined;
}

export function getSafeErrorDetails(error: unknown): SafeErrorDetails {
  if (typeof error !== 'object' || error === null) {
    return { name: 'UnknownError' };
  }

  try {
    const details: SafeErrorDetails = {
      name: safeErrorName('name' in error ? error.name : undefined),
    };
    const code = safeErrorCode('code' in error ? error.code : undefined);
    if (code !== undefined) {
      details.code = code;
    }
    return details;
  } catch {
    return { name: 'UnknownError' };
  }
}

export class DatabaseConnectionError extends Error {
  readonly databaseErrorName: string;
  readonly databaseErrorCode?: string | number;

  constructor(error: unknown) {
    const details = getSafeErrorDetails(error);
    super(`MongoDB connection failed (${details.name}). Check Atlas network access.`);
    this.name = 'DatabaseConnectionError';
    this.databaseErrorName = details.name;
    this.databaseErrorCode = details.code;
  }
}

export function formatProvisioningDatabaseFailure(
  stage: ProvisioningStage,
  error: unknown,
): string {
  const details =
    error instanceof DatabaseConnectionError
      ? {
          name: error.databaseErrorName,
          code: error.databaseErrorCode,
        }
      : getSafeErrorDetails(error);
  const code = safeErrorCode(details.code);

  return `Admin provisioning failed during ${stage} (${safeErrorName(details.name)}${
    code === undefined ? '' : `, code ${code}`
  }).`;
}
