import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertNoB2Configuration,
  E2E_REPLICA_SET,
  validateE2EMongoUri,
} from '../testing/e2eConfig';
import { FakeB2Storage } from '../testing/fakeB2Storage';

const validDatabaseName = 'syllora_phase3d_e2e_a1b2c3d4';
const validMongoUri =
  `mongodb://127.0.0.1:27018/${validDatabaseName}?replicaSet=${E2E_REPLICA_SET}`;
const objectKey = `resources/${'a'.repeat(64)}.pdf`;

test('E2E Mongo URI accepts only the dedicated local database and replica set', () => {
  assert.equal(validateE2EMongoUri(validMongoUri), validDatabaseName);

  for (const uri of [
    'mongodb://example.test:27018/syllora_phase3d_e2e_a1b2c3d4?replicaSet=syllora-phase3d-e2e-rs',
    'mongodb://127.0.0.1:27017/syllora_phase3d_e2e_a1b2c3d4?replicaSet=syllora-phase3d-e2e-rs',
    'mongodb://127.0.0.1:27018/production?replicaSet=syllora-phase3d-e2e-rs',
    'mongodb://user:password@127.0.0.1:27018/syllora_phase3d_e2e_a1b2c3d4?replicaSet=syllora-phase3d-e2e-rs',
    'mongodb://127.0.0.1:27018/syllora_phase3d_e2e_a1b2c3d4',
    'mongodb://127.0.0.1:27018/syllora_phase3d_e2e_a1b2c3d4?replicaSet=other',
  ]) {
    assert.throws(() => validateE2EMongoUri(uri));
  }
});

test('E2E bootstrap rejects inherited B2 configuration without exposing values', () => {
  assert.doesNotThrow(() => assertNoB2Configuration({ NODE_ENV: 'test' }));
  assert.throws(
    () => assertNoB2Configuration({ B2_APPLICATION_KEY: 'never print this value' }),
    /B2 configuration must not be present/,
  );
});

test('fake B2 supports upload, retrieval, deletion failure and retry without network access', async () => {
  const storage = new FakeB2Storage();
  const pdf = Buffer.from('%PDF-1.7 test fixture');

  try {
    const uploaded = await storage.uploadPdf(objectKey, pdf);
    assert.equal(uploaded.contentLength, pdf.length);
    assert.equal(uploaded.contentType, 'application/pdf');
    assert.equal((await storage.headObject(objectKey)).serverSideEncryption, 'AES256');

    const retrieved = await storage.getObject(objectKey, 'bytes=1-4');
    const chunks: Buffer[] = [];
    for await (const chunk of retrieved.body) {
      chunks.push(Buffer.from(chunk));
    }
    assert.deepEqual(Buffer.concat(chunks), pdf.subarray(1, 5));
    assert.equal(retrieved.contentRange, `bytes 1-4/${pdf.length}`);

    storage.failNextDeletions();
    await assert.rejects(storage.deleteAllVersions(objectKey), /Simulated E2E storage deletion failure/);
    assert.equal(storage.hasObject(objectKey), true);

    await storage.deleteAllVersions(objectKey);
    assert.equal(storage.hasObject(objectKey), false);
    assert.equal(storage.simulatedDeleteFailures, 1);
    assert.deepEqual(storage.operations, ['upload', 'head', 'get', 'delete', 'delete_failed', 'delete']);
  } finally {
    storage.close();
  }
});
