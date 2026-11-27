import mongoose, { Schema, Types } from 'mongoose';

export const ADMIN_ACTIVITY_ACTIONS = [
  'resource_created',
  'resource_updated',
  'file_replaced',
  'resource_published',
  'resource_unpublished',
  'resource_marked_deleted',
  'resource_permanently_deleted',
] as const;

export type AdminActivityAction = (typeof ADMIN_ACTIVITY_ACTIONS)[number];

export interface AdminActivity {
  actorId: Types.ObjectId;
  action: AdminActivityAction;
  resourceSlug?: string;
  resourceTitle?: string;
}

const adminActivitySchema = new Schema<AdminActivity>(
  {
    actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    action: { type: String, enum: ADMIN_ACTIVITY_ACTIONS, required: true },
    resourceSlug: { type: String, trim: true, maxlength: 120 },
    resourceTitle: { type: String, trim: true, maxlength: 300 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

adminActivitySchema.index({ createdAt: -1 }, { name: 'admin_activity_recent' });
adminActivitySchema.index(
  { actorId: 1, createdAt: -1 },
  { name: 'admin_activity_by_actor' },
);

const AdminActivityModel =
  mongoose.models.AdminActivity ||
  mongoose.model<AdminActivity>('AdminActivity', adminActivitySchema);

export default AdminActivityModel;
