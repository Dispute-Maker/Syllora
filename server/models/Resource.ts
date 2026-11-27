import mongoose, { Schema, Types } from 'mongoose';
import CourseModel from './Course';
import SubjectModel from './Subject';

export const RESOURCE_TYPES = ['notes', 'pyq', 'solution', 'video'] as const;
export const RESOURCE_PUBLICATION_STATUSES = [
  'draft',
  'published',
  'unpublished',
  'deleted',
] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];
export type ResourcePublicationStatus = (typeof RESOURCE_PUBLICATION_STATUSES)[number];
export type ResourceDeletionState = 'active' | 'pending_cleanup';
export type ExamSession = 'Nov-Dec' | 'May-June';
export type VideoType = 'primary' | 'alternative';
export type TopicStatus = 'available' | 'coming_soon';
export type VideoLanguage = 'Hindi' | 'English';

const allowedVideoHosts = new Set([
  'youtube.com',
  'www.youtube.com',
  'youtu.be',
  'www.youtube-nocookie.com',
]);

export function isAllowedExternalVideoUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      (url.port === '' || url.port === '443') &&
      url.username === '' &&
      url.password === '' &&
      allowedVideoHosts.has(url.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

export interface Resource {
  slug: string;
  title: string;
  type: ResourceType;
  publicationStatus: ResourcePublicationStatus;
  deletionState?: ResourceDeletionState;
  deletedAt?: Date;
  description: string;
  courseId: Types.ObjectId;
  subjectId: Types.ObjectId;
  semesterId: number;
  unitId?: number;
  fileUrl?: string;
  storageKey?: string;
  originalFilename?: string;
  contentType?: 'application/pdf';
  videoUrl?: string;
  examYear?: string;
  examSession?: ExamSession;
  relatedResourceIds?: Types.ObjectId[];
  dateAdded: Date;
  keywords: string[];
  fileSize?: number;
  pages?: number;
  authorOrSource?: string;
  topicId?: string;
  topicNumber?: number;
  topicTitle?: string;
  topicDescription?: string;
  topicStatus?: TopicStatus;
  youtubeVideoId?: string;
  youtubeUrl?: string;
  channelName?: string;
  language?: VideoLanguage;
  thumbnail?: string;
  duration?: string;
  videoType?: VideoType;
  displayOrder?: number;
}

const resourceSchema = new Schema<Resource>(
  {
    slug: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      maxlength: 120
    },
    title: { type: String, required: true, trim: true, maxlength: 300 },
    type: { type: String, enum: RESOURCE_TYPES, required: true },
    publicationStatus: {
      type: String,
      enum: RESOURCE_PUBLICATION_STATUSES,
      default: 'draft',
      required: true,
    },
    deletionState: {
      type: String,
      enum: ['active', 'pending_cleanup'],
      default: 'active',
      required: true,
    },
    deletedAt: { type: Date },
    description: { type: String, required: true, trim: true, maxlength: 6000 },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    subjectId: { type: Schema.Types.ObjectId, ref: 'Subject', required: true },
    semesterId: { type: Number, required: true, min: 1, validate: Number.isInteger },
    unitId: { type: Number, min: 1, validate: Number.isInteger },
    fileUrl: { type: String, trim: true, maxlength: 2048 },
    storageKey: {
      type: String,
      trim: true,
      maxlength: 512,
      select: false,
      validate: {
        validator: (value?: string) => !value || !/^https?:\/\//i.test(value),
        message: 'Storage keys must not be URLs.',
      },
    },
    originalFilename: { type: String, trim: true, maxlength: 255 },
    contentType: { type: String, enum: ['application/pdf'] },
    videoUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
      required: function () {
        return this.type === 'video' && !this.topicId;
      },
      validate: {
        validator: (value?: string) => !value || isAllowedExternalVideoUrl(value),
        message: 'Video URLs must use HTTPS and an approved video host.',
      },
    },
    examYear: { type: String, trim: true, match: /^\d{4}$/, maxlength: 4 },
    examSession: { type: String, enum: ['Nov-Dec', 'May-June'] },
    relatedResourceIds: {
      type: [{ type: Schema.Types.ObjectId, ref: 'Resource' }],
      default: undefined
    },
    dateAdded: { type: Date, required: true, default: Date.now },
    keywords: { type: [{ type: String, trim: true, maxlength: 100 }], default: [] },
    fileSize: { type: Number, min: 0 },
    pages: { type: Number, min: 1, validate: Number.isInteger },
    authorOrSource: { type: String, trim: true, maxlength: 300 },
    topicId: { type: String, trim: true, maxlength: 160 },
    topicNumber: { type: Number, min: 1, validate: Number.isInteger },
    topicTitle: { type: String, trim: true, maxlength: 300 },
    topicDescription: { type: String, trim: true, maxlength: 2000 },
    topicStatus: { type: String, enum: ['available', 'coming_soon'] },
    youtubeVideoId: { type: String, trim: true, maxlength: 32 },
    youtubeUrl: { type: String, trim: true, maxlength: 2048 },
    channelName: { type: String, trim: true, maxlength: 200 },
    language: { type: String, enum: ['Hindi', 'English'] },
    thumbnail: { type: String, trim: true, maxlength: 2048 },
    duration: { type: String, trim: true, match: /^\d{1,3}:\d{2}(:\d{2})?$/, maxlength: 9 },
    videoType: { type: String, enum: ['primary', 'alternative'] },
    displayOrder: { type: Number, min: 1, validate: Number.isInteger }
  },
  { timestamps: true }
);

// Query-style updates bypass this document hook and must validate the same relationships.
resourceSchema.pre('validate', async function () {
  if (this.courseId && this.subjectId && this.semesterId) {
    const [course, subject] = await Promise.all([
      CourseModel.findById(this.courseId).select({ 'semesters.number': 1 }).lean(),
      SubjectModel.findById(this.subjectId).select({ courseId: 1, semester: 1 }).lean()
    ]);

    if (!course) {
      this.invalidate('courseId', 'The referenced course does not exist.');
    } else if (
      !course.semesters.some((semester: { number: number }) => semester.number === this.semesterId)
    ) {
      this.invalidate('semesterId', 'The semester does not exist in the referenced course.');
    }

    if (!subject) {
      this.invalidate('subjectId', 'The referenced subject does not exist.');
    } else if (
      subject.courseId.toString() !== this.courseId.toString() ||
      subject.semester !== this.semesterId
    ) {
      this.invalidate('subjectId', 'The subject must belong to the selected course and semester.');
    }
  }

  if (this.topicId) {
    if (this.type !== 'video') {
      this.invalidate('type', 'Curated topic resources must have type "video".');
    }

    const requiredVideoFields: Array<keyof Resource> = [
      'topicNumber',
      'topicTitle',
      'displayOrder',
      'youtubeVideoId',
      'youtubeUrl',
      'channelName',
      'language',
      'videoType'
    ];

    for (const field of requiredVideoFields) {
      if (this[field] === undefined || this[field] === null || this[field] === '') {
        this.invalidate(field, `Curated videos require ${field}.`);
      }
    }
  }
});

resourceSchema.index({ slug: 1 }, { unique: true, name: 'resource_slug_unique' });
resourceSchema.index(
  { storageKey: 1 },
  {
    unique: true,
    name: 'resource_storage_key_unique',
    partialFilterExpression: { storageKey: { $type: 'string' } },
  },
);
resourceSchema.index(
  { courseId: 1, semesterId: 1, subjectId: 1, type: 1, dateAdded: -1 },
  { name: 'resource_academic_listing' }
);
resourceSchema.index(
  { publicationStatus: 1, courseId: 1, semesterId: 1, subjectId: 1, type: 1, dateAdded: -1 },
  { name: 'resource_public_listing' }
);
resourceSchema.index({ relatedResourceIds: 1 }, { name: 'resource_related' });
resourceSchema.index(
  { publicationStatus: 1, updatedAt: -1 },
  { name: 'resource_admin_listing' },
);
resourceSchema.index(
  { subjectId: 1, topicId: 1, displayOrder: 1 },
  {
    unique: true,
    name: 'resource_curated_video_order_unique',
    partialFilterExpression: { topicId: { $type: 'string' } }
  }
);
resourceSchema.index(
  { subjectId: 1, topicId: 1, youtubeVideoId: 1 },
  {
    unique: true,
    name: 'resource_curated_video_unique',
    partialFilterExpression: { youtubeVideoId: { $type: 'string' } }
  }
);
resourceSchema.index(
  { title: 'text', description: 'text', keywords: 'text' },
  { name: 'resource_text_search' }
);

const ResourceModel = mongoose.models.Resource || mongoose.model<Resource>('Resource', resourceSchema);

export default ResourceModel;
