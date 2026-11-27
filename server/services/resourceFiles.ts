import { ApiError } from '../middleware/apiError';
import ResourceModel from '../models/Resource';
import { sanitizeOriginalFilename } from './pdfValidation';
import { B2ObjectNotFoundError, B2StorageError, type B2Storage } from './b2Storage';

export class RangeNotSatisfiableError extends ApiError {
  constructor(readonly contentRange: string) {
    super(416, 'RANGE_NOT_SATISFIABLE', 'The requested byte range is invalid.');
    this.name = 'RangeNotSatisfiableError';
  }
}

export interface PrivatePdfResponse {
  body: NodeJS.ReadableStream;
  statusCode: 200 | 206;
  contentLength: number;
  contentRange?: string;
  filename: string;
}

interface ByteRange {
  header: string;
  contentRange: string;
  length: number;
}

function parseRange(header: string | undefined, size: number): ByteRange | undefined {
  if (header === undefined) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || size < 1) {
    throw new RangeNotSatisfiableError(`bytes */${size}`);
  }

  const requestedStart = match[1] === '' ? undefined : Number(match[1]);
  const requestedEnd = match[2] === '' ? undefined : Number(match[2]);
  let start: number;
  let end: number;

  if (requestedStart === undefined) {
    const suffixLength = requestedEnd;
    if (!suffixLength || !Number.isSafeInteger(suffixLength)) {
      throw new RangeNotSatisfiableError(`bytes */${size}`);
    }
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = requestedStart;
    end = requestedEnd ?? size - 1;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start >= size ||
      end < start
    ) {
      throw new RangeNotSatisfiableError(`bytes */${size}`);
    }
    end = Math.min(end, size - 1);
  }

  return {
    header: `bytes=${start}-${end}`,
    contentRange: `bytes ${start}-${end}/${size}`,
    length: end - start + 1,
  };
}

export function createResourceFileService(storage: B2Storage) {
  return {
    async getPdf(slug: string, rangeHeader?: string): Promise<PrivatePdfResponse> {
      const resource = await ResourceModel.findOne({
        slug,
        publicationStatus: 'published',
        type: { $ne: 'video' },
        deletionState: { $ne: 'pending_cleanup' },
      })
        .select('+storageKey originalFilename fileSize contentType')
        .lean()
        .exec();

      if (
        !resource ||
        !resource.storageKey ||
        resource.contentType !== 'application/pdf' ||
        typeof resource.fileSize !== 'number'
      ) {
        throw new ApiError(404, 'RESOURCE_FILE_NOT_FOUND', 'The requested PDF is unavailable.');
      }

      const range = parseRange(rangeHeader, resource.fileSize);
      let stored;
      try {
        stored = await storage.getObject(resource.storageKey, range?.header);
      } catch (error) {
        if (error instanceof B2ObjectNotFoundError) {
          throw new ApiError(404, 'RESOURCE_FILE_NOT_FOUND', 'The requested PDF is unavailable.');
        }
        if (error instanceof B2StorageError) {
          throw new ApiError(
            503,
            'STORAGE_UNAVAILABLE',
            'The private PDF is temporarily unavailable.',
          );
        }
        throw error;
      }

      return {
        body: stored.body,
        statusCode: range ? 206 : 200,
        contentLength: stored.contentLength ?? range?.length ?? resource.fileSize,
        contentRange: stored.contentRange ?? range?.contentRange,
        filename: sanitizeOriginalFilename(resource.originalFilename ?? `${resource.slug}.pdf`),
      };
    },
  };
}

export type ResourceFileService = ReturnType<typeof createResourceFileService>;
