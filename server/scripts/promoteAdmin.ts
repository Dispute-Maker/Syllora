import 'dotenv/config';
import { z } from 'zod';
import { config } from '../config/env';
import { connectToDatabase, disconnectFromDatabase } from '../database';
import UserModel from '../models/User';
import {
  formatProvisioningDatabaseFailure,
  type ProvisioningStage,
} from '../utils/provisioningDiagnostics';
import { promotePrimaryAdminTarget, ProvisioningError } from './primaryAdminGuard';

function parseArguments(args: string[]): string {
  if (
    args.length !== 3 ||
    args[0] !== '--email' ||
    args[2] !== '--confirm'
  ) {
    throw new ProvisioningError(
      'Usage: npx tsx server/scripts/promoteAdmin.ts --email <existing-account-email> --confirm',
    );
  }

  const email = z.string().trim().email().safeParse(args[1]);
  if (!email.success) {
    throw new ProvisioningError('A valid existing account email is required.');
  }
  return email.data.toLowerCase();
}

async function promoteAdmin(
  email: string,
  setStage: (stage: ProvisioningStage) => void,
): Promise<void> {
  setStage('Existing Admin lookup');
  const existingAdmin = await UserModel.exists({ role: 'admin' }).exec();
  if (existingAdmin) {
    throw new ProvisioningError(
      'An Admin account already exists. One-time provisioning was not performed.',
    );
  }

  setStage('Target student account lookup');
  const account = await UserModel.findOne({
    email,
    role: 'student',
    status: 'active',
  })
    .select({ _id: 1 })
    .exec();
  if (!account) {
    throw new ProvisioningError('No active student account matches the supplied email.');
  }
  await promotePrimaryAdminTarget(
    account._id.toString(),
    config.primaryAdminUserId,
    async () => {
      setStage('Admin role update');
      const result = await UserModel.updateOne(
        { _id: account._id, role: 'student', status: 'active' },
        { $set: { role: 'admin' } },
        { runValidators: true },
      ).exec();
      if (result.modifiedCount !== 1) {
        throw new ProvisioningError(
          'The account changed during provisioning. No Admin role was assigned.',
        );
      }
    },
  );

  console.log('The existing account was promoted to Admin.');
}

async function main(): Promise<void> {
  let connected = false;
  let stage: ProvisioningStage = 'MongoDB connection';

  try {
    const email = parseArguments(process.argv.slice(2));
    await connectToDatabase();
    connected = true;
    await promoteAdmin(email, nextStage => {
      stage = nextStage;
    });
  } catch (error: unknown) {
    if (error instanceof ProvisioningError) {
      console.error(error.message);
    } else {
      console.error(formatProvisioningDatabaseFailure(stage, error));
    }
    process.exitCode = 1;
  }

  if (connected) {
    try {
      await disconnectFromDatabase();
    } catch (error: unknown) {
      console.error(formatProvisioningDatabaseFailure('MongoDB disconnection', error));
      process.exitCode = 1;
    }
  }
}

void main();
