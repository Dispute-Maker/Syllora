import 'dotenv/config';
import mongoose from 'mongoose';

const legacyIndexName = 'user_institution_student_id_unique';
const optionalStudentIdIndexName = 'user_institution_student_id_unique_when_present';
const studentIdIndexKeys = { collegeName: 1, studentId: 1 } as const;
const studentIdIndexFilter = {
  collegeName: { $type: 'string' },
  studentId: { $type: 'string' },
};
const studentIdIndexCollation = { locale: 'en', strength: 2 };

function isExpectedIndex(
  index: {
    key: Record<string, unknown>;
    unique?: boolean;
    partialFilterExpression?: unknown;
    collation?: { locale?: string; strength?: number };
  },
  partial: boolean,
): boolean {
  const filter = index.partialFilterExpression;
  const hasExpectedFilter =
    typeof filter === 'object' &&
    filter !== null &&
    'collegeName' in filter &&
    'studentId' in filter &&
    Object.keys(filter).length === 2 &&
    typeof filter.collegeName === 'object' &&
    filter.collegeName !== null &&
    '$type' in filter.collegeName &&
    filter.collegeName.$type === 'string' &&
    Object.keys(filter.collegeName).length === 1 &&
    typeof filter.studentId === 'object' &&
    filter.studentId !== null &&
    '$type' in filter.studentId &&
    filter.studentId.$type === 'string' &&
    Object.keys(filter.studentId).length === 1;

  return (
    index.key.collegeName === studentIdIndexKeys.collegeName &&
    index.key.studentId === studentIdIndexKeys.studentId &&
    Object.keys(index.key).length === 2 &&
    index.unique === true &&
    index.collation?.locale === studentIdIndexCollation.locale &&
    index.collation?.strength === studentIdIndexCollation.strength &&
    (partial
      ? hasExpectedFilter
      : filter === undefined)
  );
}

function safeErrorName(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    typeof error.name === 'string' &&
    /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(error.name)
  ) {
    return error.name;
  }
  return 'UnknownError';
}

async function main(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('Optional Student ID index migration failed: MongoDB configuration is unavailable.');
    process.exitCode = 1;
    return;
  }

  mongoose.set('autoIndex', false);
  let stage = 'MongoDB connection';
  let connected = false;
  try {
    await mongoose.connect(uri);
    connected = true;
    const collection = mongoose.connection.collection('users');

    stage = 'User index inspection';
    let indexes = await collection.indexes();
    const legacyIndex = indexes.find((index) => index.name === legacyIndexName);
    const optionalIndex = indexes.find((index) => index.name === optionalStudentIdIndexName);

    if (legacyIndex && !isExpectedIndex(legacyIndex, false)) {
      throw new Error('Legacy student ID index does not match the expected definition.');
    }
    if (optionalIndex && !isExpectedIndex(optionalIndex, true)) {
      throw new Error('Optional student ID index does not match the expected definition.');
    }

    if (!optionalIndex) {
      stage = 'Optional Student ID index creation';
      await collection.createIndex(studentIdIndexKeys, {
        unique: true,
        name: optionalStudentIdIndexName,
        collation: studentIdIndexCollation,
        partialFilterExpression: studentIdIndexFilter,
      });
    }

    if (legacyIndex) {
      stage = 'Legacy Student ID index removal';
      await collection.dropIndex(legacyIndexName);
    }

    stage = 'Final index verification';
    indexes = await collection.indexes();
    const verifiedOptionalIndex = indexes.find(
      (index) => index.name === optionalStudentIdIndexName,
    );
    if (
      !verifiedOptionalIndex ||
      !isExpectedIndex(verifiedOptionalIndex, true) ||
      indexes.some((index) => index.name === legacyIndexName)
    ) {
      throw new Error('The User collection index migration could not be verified.');
    }

    console.log('Optional Student ID uniqueness index is active.');
  } catch (error: unknown) {
    console.error(`Optional Student ID index migration failed during ${stage} (${safeErrorName(error)}).`);
    process.exitCode = 1;
  } finally {
    if (connected) {
      try {
        await mongoose.disconnect();
      } catch (error: unknown) {
        console.error(`Optional Student ID index migration disconnection failed (${safeErrorName(error)}).`);
        process.exitCode = 1;
      }
    }
  }
}

void main();
