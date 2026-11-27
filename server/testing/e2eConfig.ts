export const E2E_DATABASE_PREFIX = 'syllora_phase3d_e2e_';
export const E2E_REPLICA_SET = 'syllora-phase3d-e2e-rs';
export const E2E_MONGO_PORT = 27018;

const databaseNamePattern = /^syllora_phase3d_e2e_[a-f0-9]{8}$/;
const b2EnvironmentVariableNames = [
  'B2_KEY_ID',
  'B2_APPLICATION_KEY',
  'B2_BUCKET_NAME',
  'B2_ENDPOINT',
] as const;

export function validateE2EMongoUri(value: string): string {
  let uri: URL;
  try {
    uri = new URL(value);
  } catch {
    throw new Error('SYLLORA_E2E_MONGODB_URI must be a valid MongoDB URI.');
  }

  const databaseName = uri.pathname.slice(1);
  const queryEntries = [...uri.searchParams.entries()];
  if (
    uri.protocol !== 'mongodb:' ||
    uri.hostname !== '127.0.0.1' ||
    uri.port !== String(E2E_MONGO_PORT) ||
    uri.username !== '' ||
    uri.password !== '' ||
    uri.hash !== '' ||
    !databaseNamePattern.test(databaseName) ||
    queryEntries.length !== 1 ||
    queryEntries[0][0] !== 'replicaSet' ||
    queryEntries[0][1] !== E2E_REPLICA_SET
  ) {
    throw new Error(
      'SYLLORA_E2E_MONGODB_URI must target the dedicated loopback E2E database and replica set.',
    );
  }

  return databaseName;
}

export function assertNoB2Configuration(
  environment: Record<string, string | undefined>,
): void {
  if (b2EnvironmentVariableNames.some(name => environment[name] !== undefined)) {
    throw new Error('B2 configuration must not be present in the E2E server environment.');
  }
}
