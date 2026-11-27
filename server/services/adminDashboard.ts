import type { AdminActivityAction } from '../models/AdminActivity';
import AdminActivityModel from '../models/AdminActivity';
import ResourceModel from '../models/Resource';

export interface AdminActivityEntry {
  id: string;
  action: AdminActivityAction;
  actorName: string;
  resourceSlug?: string;
  resourceTitle?: string;
  createdAt: string;
}

export interface AdminDashboardData {
  resourceCounts: {
    total: number;
    published: number;
    draft: number;
    unpublished: number;
    cleanupPending: number;
    deletedAllTime: number;
  };
  recentActivity: AdminActivityEntry[];
}

export interface AdminDashboardService {
  getDashboard(): Promise<AdminDashboardData>;
}

interface ActivityRecord {
  _id: { toString(): string };
  action: AdminActivityAction;
  actorId: { name?: string } | null;
  resourceSlug?: string;
  resourceTitle?: string;
  createdAt: Date;
}

export const adminDashboardService: AdminDashboardService = {
  async getDashboard() {
    const activeResourceFilter = {
      topicId: { $exists: false },
      publicationStatus: { $ne: 'deleted' },
      deletionState: { $ne: 'pending_cleanup' },
    };
    const [
      total,
      published,
      draft,
      unpublished,
      cleanupPending,
      deletedAllTime,
      activityRecords,
    ] = await Promise.all([
      ResourceModel.countDocuments(activeResourceFilter).exec(),
      ResourceModel.countDocuments({
        ...activeResourceFilter,
        publicationStatus: 'published',
      }).exec(),
      ResourceModel.countDocuments({
        ...activeResourceFilter,
        publicationStatus: 'draft',
      }).exec(),
      ResourceModel.countDocuments({
        ...activeResourceFilter,
        publicationStatus: 'unpublished',
      }).exec(),
      ResourceModel.countDocuments({
        topicId: { $exists: false },
        deletionState: 'pending_cleanup',
      }).exec(),
      AdminActivityModel.countDocuments({
        action: 'resource_permanently_deleted',
      }).exec(),
      AdminActivityModel.find({})
        .sort({ createdAt: -1 })
        .limit(10)
        .select({ action: 1, actorId: 1, resourceSlug: 1, resourceTitle: 1, createdAt: 1 })
        .populate({ path: 'actorId', select: 'name' })
        .lean<ActivityRecord[]>()
        .exec(),
    ]);

    return {
      resourceCounts: {
        total,
        published,
        draft,
        unpublished,
        cleanupPending,
        deletedAllTime,
      },
      recentActivity: activityRecords.map((record) => ({
        id: record._id.toString(),
        action: record.action,
        actorName: record.actorId?.name ?? 'Administrator',
        resourceSlug: record.resourceSlug,
        resourceTitle: record.resourceTitle,
        createdAt: record.createdAt.toISOString(),
      })),
    };
  },
};
