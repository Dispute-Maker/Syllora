import mongoose from 'mongoose';
import { DatabaseConnectionError } from './utils/provisioningDiagnostics';

export async function connectToDatabase(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not configured. Add it to the root .env file.');
  }

  try {
    await mongoose.connect(uri);
    console.log('MongoDB connection established.');
  } catch (error) {
    throw new DatabaseConnectionError(error);
  }
}

export async function disconnectFromDatabase(): Promise<void> {
  await mongoose.disconnect();
}
