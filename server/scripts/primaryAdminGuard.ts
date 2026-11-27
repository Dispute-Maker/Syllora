export class ProvisioningError extends Error {}

export async function promotePrimaryAdminTarget(
  targetUserId: string,
  primaryAdminUserId: string,
  promote: () => Promise<void>,
): Promise<void> {
  if (targetUserId.toLowerCase() !== primaryAdminUserId.toLowerCase()) {
    throw new ProvisioningError(
      'The target account does not match PRIMARY_ADMIN_USER_ID. No Admin role was assigned.',
    );
  }

  await promote();
}
