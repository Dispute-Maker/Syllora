import {
  DeleteObjectsCommand,
  GetBucketAclCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
  type ObjectVersion,
  type DeleteMarkerEntry,
} from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';

export interface B2StorageConfiguration {
  keyId: string;
  applicationKey: string;
  bucketName: string;
  endpoint: string;
  region: string;
}

export class B2StorageError extends Error {
  constructor(
    readonly code: 'STORAGE_OPERATION_FAILED' | 'STORAGE_VERIFICATION_FAILED',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'B2StorageError';
  }
}

export class B2ObjectNotFoundError extends Error {
  constructor() {
    super('The requested stored file does not exist.');
    this.name = 'B2ObjectNotFoundError';
  }
}

export interface StoredObjectMetadata {
  contentLength: number;
  contentType: string;
  serverSideEncryption?: string;
}

export interface RetrievedObject {
  body: Readable;
  contentLength?: number;
  contentRange?: string;
}

export interface B2Storage {
  uploadPdf(key: string, buffer: Buffer): Promise<StoredObjectMetadata>;
  headObject(key: string): Promise<StoredObjectMetadata>;
  getObject(key: string, range?: string): Promise<RetrievedObject>;
  deleteAllVersions(key: string): Promise<void>;
  close(): void;
}

const storageKeyPattern = /^resources\/[a-f0-9]{64}\.pdf$/;

function assertStorageKey(key: string): void {
  if (!storageKeyPattern.test(key)) {
    throw new B2StorageError(
      'STORAGE_OPERATION_FAILED',
      'The stored resource key is invalid.',
    );
  }
}

function assertApprovedEndpoint(endpoint: string): void {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('B2 endpoint configuration is invalid.');
  }

  if (
    url.protocol !== 'https:' ||
    url.hostname !== 's3.eu-central-003.backblazeb2.com' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new Error('B2 endpoint does not match the approved endpoint.');
  }
}

export function createB2S3ClientOptions(configuration: B2StorageConfiguration) {
  assertApprovedEndpoint(configuration.endpoint);
  if (configuration.region !== 'eu-central-003') {
    throw new Error('B2 region does not match the approved region.');
  }

  return {
    endpoint: configuration.endpoint,
    region: configuration.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: configuration.keyId,
      secretAccessKey: configuration.applicationKey,
    },
  } as const;
}

export function createB2S3Client(configuration: B2StorageConfiguration): S3Client {
  return new S3Client(createB2S3ClientOptions(configuration));
}

function wrapStorageError(error: unknown): Error {
  if (error instanceof B2StorageError || error instanceof B2ObjectNotFoundError) {
    return error;
  }

  const name = error instanceof Error ? error.name : '';
  if (name === 'NoSuchKey' || name === 'NotFound' || name === 'NoSuchVersion') {
    return new B2ObjectNotFoundError();
  }

  return new B2StorageError(
    'STORAGE_OPERATION_FAILED',
    'The private file storage operation failed.',
    error instanceof Error ? { cause: error } : undefined,
  );
}

function isReadable(value: unknown): value is Readable {
  return value instanceof Readable;
}

function versionEntries(
  versions: ObjectVersion[] | undefined,
  deleteMarkers: DeleteMarkerEntry[] | undefined,
  key: string,
): Array<{ Key: string; VersionId: string }> {
  return [...(versions ?? []), ...(deleteMarkers ?? [])]
    .filter(
      (entry): entry is (ObjectVersion | DeleteMarkerEntry) & { VersionId: string } =>
        entry.Key === key && typeof entry.VersionId === 'string',
    )
    .map(entry => ({ Key: key, VersionId: entry.VersionId }));
}

export function createB2Storage(
  configuration: B2StorageConfiguration,
  client: S3Client = createB2S3Client(configuration),
): B2Storage {
  let privateBucketVerifiedAt = 0;
  let privateBucketVerification: Promise<void> | undefined;

  async function ensurePrivateBucket(): Promise<void> {
    if (Date.now() - privateBucketVerifiedAt < 60_000) return;
    if (!privateBucketVerification) {
      privateBucketVerification = (async () => {
        try {
          const response = await client.send(
            new GetBucketAclCommand({ Bucket: configuration.bucketName }),
          );
          const grants = response.Grants;
          if (!grants?.length || grants.some(grant => grant.Grantee?.Type === 'Group')) {
            throw new B2StorageError(
              'STORAGE_VERIFICATION_FAILED',
              'The configured B2 bucket ACL is not private.',
            );
          }
          privateBucketVerifiedAt = Date.now();
        } catch (error) {
          throw wrapStorageError(error);
        } finally {
          privateBucketVerification = undefined;
        }
      })();
    }
    await privateBucketVerification;
  }

  return {
    async uploadPdf(key, buffer) {
      assertStorageKey(key);
      try {
        await ensurePrivateBucket();
        await client.send(
          new PutObjectCommand({
            Bucket: configuration.bucketName,
            Key: key,
            Body: buffer,
            ContentLength: buffer.length,
            ContentType: 'application/pdf',
            ServerSideEncryption: 'AES256',
          }),
        );

        const metadata = await this.headObject(key);
        if (
          metadata.contentLength !== buffer.length ||
          metadata.contentType !== 'application/pdf' ||
          metadata.serverSideEncryption !== 'AES256'
        ) {
          throw new B2StorageError(
            'STORAGE_VERIFICATION_FAILED',
            'The stored PDF failed its size, content type, or encryption verification.',
          );
        }
        return metadata;
      } catch (error) {
        if (error instanceof B2ObjectNotFoundError) {
          throw new B2StorageError(
            'STORAGE_VERIFICATION_FAILED',
            'The uploaded PDF could not be verified in private storage.',
            { cause: error },
          );
        }
        throw wrapStorageError(error);
      }
    },

    async headObject(key) {
      assertStorageKey(key);
      try {
        await ensurePrivateBucket();
        const response = await client.send(
          new HeadObjectCommand({ Bucket: configuration.bucketName, Key: key }),
        );
        if (typeof response.ContentLength !== 'number' || !response.ContentType) {
          throw new B2StorageError(
            'STORAGE_VERIFICATION_FAILED',
            'Stored file metadata is incomplete.',
          );
        }

        return {
          contentLength: response.ContentLength,
          contentType: response.ContentType,
          serverSideEncryption: response.ServerSideEncryption,
        };
      } catch (error) {
        throw wrapStorageError(error);
      }
    },

    async getObject(key, range) {
      assertStorageKey(key);
      try {
        await ensurePrivateBucket();
        const response = await client.send(
          new GetObjectCommand({
            Bucket: configuration.bucketName,
            Key: key,
            Range: range,
          }),
        );
        if (!isReadable(response.Body)) {
          throw new B2StorageError(
            'STORAGE_OPERATION_FAILED',
            'The stored PDF response could not be streamed.',
          );
        }

        return {
          body: response.Body,
          contentLength: response.ContentLength,
          contentRange: response.ContentRange,
        };
      } catch (error) {
        throw wrapStorageError(error);
      }
    },

    async deleteAllVersions(key) {
      assertStorageKey(key);
      try {
        await ensurePrivateBucket();
        const objects: Array<{ Key: string; VersionId: string }> = [];
        let keyMarker: string | undefined;
        let versionIdMarker: string | undefined;
        let previousMarker = '';

        do {
          const response = await client.send(
            new ListObjectVersionsCommand({
              Bucket: configuration.bucketName,
              Prefix: key,
              KeyMarker: keyMarker,
              VersionIdMarker: versionIdMarker,
            }),
          );
          objects.push(...versionEntries(response.Versions, response.DeleteMarkers, key));
          if (!response.IsTruncated) break;

          const nextKeyMarker = response.NextKeyMarker;
          const nextVersionIdMarker = response.NextVersionIdMarker;
          const nextMarker = `${nextKeyMarker ?? ''}:${nextVersionIdMarker ?? ''}`;
          if (!nextKeyMarker || nextMarker === previousMarker) {
            throw new B2StorageError(
              'STORAGE_OPERATION_FAILED',
              'Storage version listing did not advance.',
            );
          }
          previousMarker = nextMarker;
          keyMarker = nextKeyMarker;
          versionIdMarker = nextVersionIdMarker;
        } while (true);

        for (let index = 0; index < objects.length; index += 1000) {
          const response = await client.send(
            new DeleteObjectsCommand({
              Bucket: configuration.bucketName,
              Delete: { Objects: objects.slice(index, index + 1000), Quiet: true },
            }),
          );
          if (response.Errors?.length) {
            throw new B2StorageError(
              'STORAGE_OPERATION_FAILED',
              'One or more stored PDF versions could not be deleted.',
            );
          }
        }
      } catch (error) {
        throw wrapStorageError(error);
      }
    },

    close() {
      client.destroy();
    },
  };
}
