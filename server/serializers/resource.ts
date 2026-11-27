import type { Resource as FrontendResource } from '../../src/types';
import type { Resource as StoredResource } from '../models/Resource';
import { isAllowedExternalVideoUrl } from '../models/Resource';

interface SlugReference {
  slug: string;
}

interface PublishedSlugReference extends SlugReference {
  publicationStatus: 'published';
}

export type PopulatedResource = Omit<
  StoredResource,
  'courseId' | 'subjectId' | 'relatedResourceIds'
> & {
  courseId: SlugReference;
  subjectId: SlugReference;
  relatedResourceIds?: Array<PublishedSlugReference | null>;
};

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const serializeResource = (resource: PopulatedResource): FrontendResource | null => {
  if (resource.publicationStatus !== 'published' || resource.topicId) {
    return null;
  }

  return {
    id: resource.slug,
    title: resource.title,
    type: resource.type,
    description: resource.description,
    courseId: resource.courseId.slug,
    subjectId: resource.subjectId.slug,
    semesterId: resource.semesterId,
    unitId: resource.unitId,
    ...(resource.type === 'video' &&
    resource.videoUrl &&
    isAllowedExternalVideoUrl(resource.videoUrl)
      ? { videoUrl: resource.videoUrl }
      : {}),
    examYear: resource.examYear,
    examSession: resource.examSession,
    relatedResourceIds: resource.relatedResourceIds
      ?.filter((relatedResource): relatedResource is PublishedSlugReference =>
        Boolean(
          relatedResource &&
            relatedResource.publicationStatus === 'published' &&
            typeof relatedResource.slug === 'string',
        ),
      )
      .map(relatedResource => relatedResource.slug),
    dateAdded: resource.dateAdded.toISOString(),
    keywords: resource.keywords,
    fileSize: resource.fileSize === undefined ? undefined : formatFileSize(resource.fileSize),
    hasPdfFile: Boolean(
      resource.storageKey && resource.contentType === 'application/pdf',
    ),
    pages: resource.pages,
    authorOrSource: resource.authorOrSource,
  };
};
