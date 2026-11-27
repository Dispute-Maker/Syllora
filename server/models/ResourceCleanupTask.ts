import mongoose, { Schema, Types } from 'mongoose';

export const RESOURCE_CLEANUP_REASONS = [
  'staged_upload',
  'replacement',
  'deletion',
] as const;
export type ResourceCleanupReason = (typeof RESOURCE_CLEANUP_REASONS)[number];
export type ResourceCleanupStatus =
  | 'staging'
  | 'pending'
  | 'processing'
  | 'completed';

export interface ResourceCleanupTask {
  dedupeKey: string;
  resourceId?: Types.ObjectId;
  actorId: Types.ObjectId;
  objectKey: string;
  reason: ResourceCleanupReason;
  status: ResourceCleanupStatus;
  attempts: number;
  nextAttemptAt: Date;
  leaseUntil?: Date;
  lastErrorCode?: string;
}

const resourceCleanupTaskSchema = new Schema<ResourceCleanupTask>(
  {
    dedupeKey: {
      type: String,
      required: true,
      match: /^[a-f0-9]{64}$/,
      select: false,
    },
    resourceId: { type: Schema.Types.ObjectId, ref: 'Resource' },
    actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    objectKey: {
      type: String,
      required: true,
      select: false,
      match: /^resources\/[a-f0-9]{64}\.pdf$/,
    },
    reason: { type: String, enum: RESOURCE_CLEANUP_REASONS, required: true },
    status: {
      type: String,
      enum: ['staging', 'pending', 'processing', 'completed'],
      required: true,
    },
    attempts: { type: Number, min: 0, default: 0, required: true },
    nextAttemptAt: { type: Date, required: true },
    leaseUntil: { type: Date },
    lastErrorCode: { type: String, maxlength: 80 },
  },
  { timestamps: true },
);

resourceCleanupTaskSchema.index(
  { dedupeKey: 1 },
  { unique: true, name: 'resource_cleanup_dedupe_unique' },
);
resourceCleanupTaskSchema.index(
  { status: 1, nextAttemptAt: 1, leaseUntil: 1 },
  { name: 'resource_cleanup_due' },
);

const ResourceCleanupTaskModel =
  mongoose.models.ResourceCleanupTask ||
  mongoose.model<ResourceCleanupTask>(
    'ResourceCleanupTask',
    resourceCleanupTaskSchema,
  );

export default ResourceCleanupTaskModel;
