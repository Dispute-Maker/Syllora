import { Readable } from 'node:stream';
import type {
  B2Storage,
  RetrievedObject,
  StoredObjectMetadata,
} from '../services/b2Storage';

const storageKeyPattern = /^resources\/[a-f0-9]{64}\.pdf$/;

export class FakeB2Storage implements B2Storage {
  private readonly objects = new Map<string, Buffer>();
  private pendingDeleteFailures = 0;
  private closed = false;
  private readonly recordedOperations: string[] = [];

  get operations(): readonly string[] {
    return this.recordedOperations;
  }

  get simulatedDeleteFailures(): number {
    return this.recordedOperations.filter(operation => operation === 'delete_failed').length;
  }

  failNextDeletions(count = 1): void {
    if (!Number.isInteger(count) || count < 1 || count > 100) {
      throw new Error('The simulated deletion failure count must be between 1 and 100.');
    }
    this.pendingDeleteFailures += count;
  }

  seedObject(key: string, buffer: Buffer): void {
    this.assertOpen();
    this.assertKey(key);
    this.objects.set(key, Buffer.from(buffer));
  }

  hasObject(key: string): boolean {
    return this.objects.has(key);
  }

  async uploadPdf(key: string, buffer: Buffer): Promise<StoredObjectMetadata> {
    this.assertOpen();
    this.assertKey(key);
    this.objects.set(key, Buffer.from(buffer));
    this.recordedOperations.push('upload');
    return this.metadata(buffer);
  }

  async headObject(key: string): Promise<StoredObjectMetadata> {
    this.assertOpen();
    this.assertKey(key);
    const object = this.objects.get(key);
    if (!object) throw new Error('The requested E2E fixture is missing from fake storage.');
    this.recordedOperations.push('head');
    return this.metadata(object);
  }

  async getObject(key: string, range?: string): Promise<RetrievedObject> {
    this.assertOpen();
    this.assertKey(key);
    const object = this.objects.get(key);
    if (!object) throw new Error('The requested E2E fixture is missing from fake storage.');

    const match = range ? /^bytes=(\d+)-(\d+)$/.exec(range) : undefined;
    if (range && !match) {
      throw new Error('The fake storage received an invalid byte range.');
    }

    const start = match ? Number(match[1]) : 0;
    const requestedEnd = match ? Number(match[2]) : object.length - 1;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(requestedEnd) ||
      start < 0 ||
      start >= object.length ||
      requestedEnd < start
    ) {
      throw new Error('The fake storage received an unsatisfiable byte range.');
    }

    const end = Math.min(requestedEnd, object.length - 1);
    const body = object.subarray(start, end + 1);
    this.recordedOperations.push('get');
    return {
      body: Readable.from([body]),
      contentLength: body.length,
      contentRange: match ? `bytes ${start}-${end}/${object.length}` : undefined,
    };
  }

  async deleteAllVersions(key: string): Promise<void> {
    this.assertOpen();
    this.assertKey(key);
    this.recordedOperations.push('delete');
    if (this.pendingDeleteFailures > 0) {
      this.pendingDeleteFailures -= 1;
      this.recordedOperations.push('delete_failed');
      const error = new Error('Simulated E2E storage deletion failure.');
      Object.assign(error, { code: 'E2E_FAKE_DELETE_FAILURE' });
      throw error;
    }
    this.objects.delete(key);
  }

  close(): void {
    this.closed = true;
    this.objects.clear();
  }

  private metadata(buffer: Buffer): StoredObjectMetadata {
    return {
      contentLength: buffer.length,
      contentType: 'application/pdf',
      serverSideEncryption: 'AES256',
    };
  }

  private assertKey(key: string): void {
    if (!storageKeyPattern.test(key)) {
      throw new Error('The fake storage received an invalid object key.');
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('The E2E fake storage has been closed.');
    }
  }
}
