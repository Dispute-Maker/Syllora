import path from 'node:path';
import { ApiError } from '../middleware/apiError';

export const MAX_PDF_SIZE_BYTES = 25 * 1024 * 1024;
const PDF_HEADER = Buffer.from('%PDF-');
const PDF_EOF = Buffer.from('%%EOF');
const PDF_SIGNATURE_SEARCH_BYTES = 1024;

export interface UploadedPdf {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

export function sanitizeOriginalFilename(filename: string): string {
  const basename = path.posix.basename(filename.replace(/\\/g, '/'));
  const sanitized = basename
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .trim()
    .slice(0, 255);

  return sanitized || 'document.pdf';
}

export function validatePdfUpload(file: UploadedPdf): string {
  if (file.size < 1 || file.size > MAX_PDF_SIZE_BYTES || file.buffer.length !== file.size) {
    throw new ApiError(413, 'PDF_SIZE_INVALID', 'PDF files must be between 1 byte and 25 MB.');
  }

  if (file.mimetype.toLowerCase() !== 'application/pdf') {
    throw new ApiError(400, 'INVALID_PDF', 'Only PDF files are accepted.');
  }

  const header = file.buffer.subarray(0, PDF_SIGNATURE_SEARCH_BYTES);
  const headerOffset = header.indexOf(PDF_HEADER);
  const eofOffset = file.buffer.lastIndexOf(PDF_EOF);
  if (
    headerOffset < 0 ||
    eofOffset < 0 ||
    eofOffset < Math.max(0, file.buffer.length - PDF_SIGNATURE_SEARCH_BYTES)
  ) {
    throw new ApiError(400, 'INVALID_PDF', 'The uploaded file is not a valid PDF document.');
  }

  const trailer = file.buffer.subarray(0, eofOffset).toString('latin1');
  const startXref = /startxref\s+(\d+)\s*$/.exec(trailer);
  if (!startXref) {
    throw new ApiError(400, 'INVALID_PDF', 'The uploaded file is not a valid PDF document.');
  }

  const xrefOffset = Number(startXref[1]);
  if (
    !Number.isSafeInteger(xrefOffset) ||
    xrefOffset < headerOffset ||
    xrefOffset >= eofOffset
  ) {
    throw new ApiError(400, 'INVALID_PDF', 'The uploaded file is not a valid PDF document.');
  }

  const xrefData = file.buffer.subarray(xrefOffset, xrefOffset + 32).toString('latin1');
  if (!/^xref\b|^\d+\s+\d+\s+obj\b/.test(xrefData)) {
    throw new ApiError(400, 'INVALID_PDF', 'The uploaded file is not a valid PDF document.');
  }

  return sanitizeOriginalFilename(file.originalname);
}
