import type { Course, Resource, ResourceType, Subject } from '../types';

interface ApiErrorBody {
  error?: {
    message?: string;
  };
}

interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

interface PaginatedData<T> {
  data: T[];
  pagination: Pagination;
}

export type AdminResourcePublicationStatus = 'draft' | 'published' | 'unpublished' | 'deleted';
export type AdminPdfResourceType = 'notes' | 'pyq' | 'solution';

export interface AdminResource {
  id: string;
  slug: string;
  title: string;
  type: ResourceType;
  description: string;
  courseId: string;
  courseSlug?: string;
  courseName?: string;
  courseCode?: string;
  subjectId: string;
  subjectSlug?: string;
  subjectName?: string;
  subjectCode?: string;
  semesterId: number;
  unitId?: number;
  examYear?: string;
  examSession?: string;
  relatedResourceIds: string[];
  keywords: string[];
  fileSize?: number;
  originalFilename?: string;
  contentType?: string;
  authorOrSource?: string;
  publicationStatus: AdminResourcePublicationStatus;
  deletionState: 'active' | 'pending_cleanup';
  dateAdded: string;
  updatedAt: string;
}

export interface AdminResourceFilters {
  page: number;
  limit: number;
  publicationStatus?: AdminResourcePublicationStatus;
  type?: ResourceType;
  courseId?: string;
  subjectId?: string;
  q?: string;
}

export interface AdminResourceUpdateInput {
  title?: string;
  description?: string;
  courseId?: string;
  subjectId?: string;
  semesterId?: number;
  unitId?: number | null;
  examYear?: string | null;
  examSession?: 'Nov-Dec' | 'May-June' | null;
  relatedResourceIds?: string[];
  keywords?: string[];
  authorOrSource?: string | null;
  publicationStatus?: Exclude<AdminResourcePublicationStatus, 'deleted'>;
}

export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export interface ResourceListFilters {
  courseId: string;
  semesterId?: number;
  subjectId?: string;
  unitId?: number;
  type?: ResourceType;
  q: string;
  page: number;
  limit: number;
}

export type ExploreSearchType = ResourceType | 'subject' | 'topic' | 'all';

export interface ExploreSearchResult {
  id: string;
  kind: ResourceType | 'subject' | 'topic';
  title: string;
  description: string;
  courseCode: string;
  courseId: string;
  semester: number;
  subjectName: string;
  subjectCode: string;
  subjectId: string;
  unitNumber?: number;
  unitTitle?: string;
  hasDownloadableFile?: boolean;
}

export interface AdminActivityEntry {
  id: string;
  action: string;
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

async function requestEnvelope<T>(
  path: string,
  signal?: AbortSignal,
  init?: RequestInit,
): Promise<{ data: T; pagination?: Pagination; status: number }> {
  const response = await fetch(path, { ...init, credentials: 'include', signal });
  if (!response.ok) {
    throw new ApiRequestError(response.status, await getErrorMessage(response));
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error('The catalogue server returned an invalid response.');
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    !('data' in body) ||
    body.data === undefined
  ) {
    throw new Error('The catalogue server returned an invalid response.');
  }
  return { ...(body as { data: T; pagination?: Pagination }), status: response.status };
}

async function getErrorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && 'error' in body) {
      const error = (body as ApiErrorBody).error;
      if (typeof error?.message === 'string') {
        return error.message;
      }
    }
  } catch {
    // Keep the HTTP status visible when the server does not return JSON.
  }
  return `The catalogue request failed (${response.status}).`;
}

async function requestData<T>(
  path: string,
  signal?: AbortSignal,
  init?: RequestInit,
): Promise<T> {
  const result = await requestEnvelope<T>(path, signal, init);
  return result.data;
}

async function requestAllPages<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  const results: T[] = [];
  let page = 1;
  let totalPages = 1;

  do {
    const separator = path.includes('?') ? '&' : '?';
    const result = await requestEnvelope<T[]>(
      `${path}${separator}page=${page}&limit=100`,
      signal,
    );
    const pagination = result.pagination;
    if (
      !Array.isArray(result.data) ||
      !pagination ||
      !Number.isInteger(pagination.page) ||
      pagination.page !== page ||
      !Number.isInteger(pagination.limit) ||
      pagination.limit !== 100 ||
      !Number.isInteger(pagination.total) ||
      pagination.total < 0 ||
      !Number.isInteger(pagination.totalPages) ||
      pagination.totalPages !== Math.ceil(pagination.total / pagination.limit)
    ) {
      throw new Error('The catalogue server returned invalid pagination data.');
    }

    results.push(...result.data);
    totalPages = pagination.totalPages;
    page += 1;
  } while (page <= totalPages);

  return results;
}

export function getCourses(signal?: AbortSignal): Promise<Course[]> {
  return requestAllPages<Course>('/api/v1/courses', signal);
}

export function getCourse(identifier: string, signal?: AbortSignal): Promise<Course> {
  return requestData<Course>(`/api/v1/courses/${encodeURIComponent(identifier)}`, signal);
}

export function getCourseSubjects(
  courseIdentifier: string,
  signal?: AbortSignal,
): Promise<Subject[]> {
  return requestAllPages<Subject>(
    `/api/v1/courses/${encodeURIComponent(courseIdentifier)}/subjects?includeProvisional=true`,
    signal,
  );
}

export function getSubject(identifier: string, signal?: AbortSignal): Promise<Subject> {
  return requestData<Subject>(`/api/v1/subjects/${encodeURIComponent(identifier)}`, signal);
}

export function getResource(identifier: string, signal?: AbortSignal): Promise<Resource> {
  return requestData<Resource>(
    `/api/v1/resources/${encodeURIComponent(identifier)}`,
    signal,
  );
}

export async function getRelatedResources(
  identifier: string,
  signal?: AbortSignal,
): Promise<Resource[]> {
  const resources = await requestData<unknown>(
    `/api/v1/resources/${encodeURIComponent(identifier)}/related`,
    signal,
  );
  if (!Array.isArray(resources)) {
    throw new Error('The Resource API returned invalid related-resource data.');
  }
  return resources as Resource[];
}

export async function searchExplore(
  filters: {
    q: string;
    semester?: number;
    subjectId?: string;
    type: ExploreSearchType;
  },
  signal?: AbortSignal,
): Promise<ExploreSearchResult[]> {
  const params = new URLSearchParams({ q: filters.q, type: filters.type });
  if (filters.semester !== undefined) params.set('semester', String(filters.semester));
  if (filters.subjectId) params.set('subjectId', filters.subjectId);

  const results = await requestData<unknown>(
    `/api/v1/explore/search?${params.toString()}`,
    signal,
  );
  if (!Array.isArray(results)) {
    throw new Error('The Explore API returned invalid search results.');
  }
  return results as ExploreSearchResult[];
}

export async function listResources(
  filters: ResourceListFilters,
  signal?: AbortSignal,
): Promise<PaginatedData<Resource>> {
  const params = new URLSearchParams({
    courseId: filters.courseId,
    q: filters.q,
    page: String(filters.page),
    limit: String(filters.limit),
  });
  if (filters.type) params.set('type', filters.type);
  if (filters.semesterId !== undefined) {
    params.set('semesterId', String(filters.semesterId));
  }
  if (filters.subjectId) params.set('subjectId', filters.subjectId);
  if (filters.unitId !== undefined) params.set('unitId', String(filters.unitId));

  const result = await requestEnvelope<Resource[]>(
    `/api/v1/resources?${params.toString()}`,
    signal,
  );
  const pagination = result.pagination;
  if (
    !Array.isArray(result.data) ||
    !pagination ||
    !Number.isInteger(pagination.page) ||
    pagination.page !== filters.page ||
    pagination.limit !== filters.limit ||
    !Number.isInteger(pagination.total) ||
    pagination.total < 0 ||
    !Number.isInteger(pagination.totalPages) ||
    pagination.totalPages !== Math.ceil(pagination.total / pagination.limit)
  ) {
    throw new Error('The Resource API returned invalid pagination data.');
  }
  return { data: result.data, pagination };
}

export async function listAllResources(
  filters: Omit<ResourceListFilters, 'page' | 'limit'>,
  signal?: AbortSignal,
): Promise<Resource[]> {
  const limit = 100;
  const resources: Resource[] = [];
  const resourceIds = new Set<string>();
  let page = 1;
  let expectedTotal: number | undefined;
  let totalPages = 1;

  do {
    const result = await listResources(
      { ...filters, page, limit },
      signal,
    );
    if (expectedTotal !== undefined && result.pagination.total !== expectedTotal) {
      throw new Error('The Resource catalogue changed while it was being loaded. Please retry.');
    }

    expectedTotal = result.pagination.total;
    totalPages = result.pagination.totalPages;
    for (const resource of result.data) {
      if (resourceIds.has(resource.id)) {
        throw new Error('The Resource catalogue changed while it was being loaded. Please retry.');
      }
      resourceIds.add(resource.id);
      resources.push(resource);
    }
    page += 1;
  } while (page <= totalPages);

  if (resources.length !== expectedTotal) {
    throw new Error('The Resource API returned incomplete catalogue data.');
  }

  return resources;
}

export async function getAdminDashboard(
  signal?: AbortSignal,
): Promise<AdminDashboardData> {
  const data = await requestData<unknown>('/api/v1/admin/dashboard', signal);
  if (
    typeof data !== 'object' ||
    data === null ||
    !('resourceCounts' in data) ||
    typeof data.resourceCounts !== 'object' ||
    data.resourceCounts === null ||
    !('total' in data.resourceCounts) ||
    !('published' in data.resourceCounts) ||
    !('draft' in data.resourceCounts) ||
    !('unpublished' in data.resourceCounts) ||
    !('cleanupPending' in data.resourceCounts) ||
    !('deletedAllTime' in data.resourceCounts) ||
    !('recentActivity' in data) ||
    !Number.isInteger(data.resourceCounts.total) ||
    !Number.isInteger(data.resourceCounts.published) ||
    !Number.isInteger(data.resourceCounts.draft) ||
    !Number.isInteger(data.resourceCounts.unpublished) ||
    !Number.isInteger(data.resourceCounts.cleanupPending) ||
    !Number.isInteger(data.resourceCounts.deletedAllTime) ||
    !Array.isArray(data.recentActivity)
  ) {
    throw new Error('The Admin API returned invalid dashboard data.');
  }
  return data as AdminDashboardData;
}

export async function getAdminResources(
  filters: AdminResourceFilters,
  signal?: AbortSignal,
): Promise<PaginatedData<AdminResource>> {
  const params = new URLSearchParams({
    page: String(filters.page),
    limit: String(filters.limit),
  });
  if (filters.publicationStatus) params.set('publicationStatus', filters.publicationStatus);
  if (filters.type) params.set('type', filters.type);
  if (filters.courseId) params.set('courseId', filters.courseId);
  if (filters.subjectId) params.set('subjectId', filters.subjectId);
  if (filters.q?.trim()) params.set('q', filters.q.trim());

  const result = await requestEnvelope<AdminResource[]>(
    `/api/v1/admin/resources?${params.toString()}`,
    signal,
  );
  const pagination = result.pagination;
  if (
    !Array.isArray(result.data) ||
    !pagination ||
    pagination.page !== filters.page ||
    pagination.limit !== filters.limit ||
    !Number.isInteger(pagination.total) ||
    pagination.total < 0 ||
    !Number.isInteger(pagination.totalPages) ||
    pagination.totalPages !== Math.ceil(pagination.total / pagination.limit)
  ) {
    throw new Error('The Admin API returned invalid resource listing data.');
  }
  return { data: result.data, pagination };
}

export async function createAdminResource(formData: FormData): Promise<AdminResource> {
  return requestData<AdminResource>('/api/v1/admin/resources', undefined, {
    method: 'POST',
    body: formData,
  });
}

export async function replaceAdminResourceFile(
  resourceSlug: string,
  file: File,
): Promise<AdminResource> {
  const formData = new FormData();
  formData.append('file', file);
  return requestData<AdminResource>(
    `/api/v1/admin/resources/${encodeURIComponent(resourceSlug)}/file`,
    undefined,
    { method: 'PUT', body: formData },
  );
}

export async function updateAdminResource(
  resourceSlug: string,
  input: AdminResourceUpdateInput,
): Promise<AdminResource> {
  return requestData<AdminResource>(
    `/api/v1/admin/resources/${encodeURIComponent(resourceSlug)}`,
    undefined,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
}

export async function deleteAdminResource(
  resourceSlug: string,
): Promise<{ cleanupPending: boolean }> {
  const result = await requestEnvelope<{ status: 'cleanup_pending' | 'deleted' }>(
    `/api/v1/admin/resources/${encodeURIComponent(resourceSlug)}`,
    undefined,
    {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmation: 'DELETE' }),
    },
  );
  return { cleanupPending: result.status === 202 || result.data.status === 'cleanup_pending' };
}
