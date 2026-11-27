import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { Course, Subject } from '../../types';
import {
  ApiRequestError,
  createAdminResource,
  deleteAdminResource,
  getAdminResources,
  getCourseSubjects,
  getCourses,
  replaceAdminResourceFile,
  updateAdminResource,
  type AdminPdfResourceType,
  type AdminResource,
  type AdminResourceFilters,
  type AdminResourcePublicationStatus,
  type AdminResourceUpdateInput,
} from '../../utils/catalogApi';

const PAGE_SIZE = 20;
const MAX_PDF_SIZE = 25 * 1024 * 1024;
const resourceTypes = ['notes', 'pyq', 'solution', 'video'] as const;
const publicationStatuses: Array<AdminResourcePublicationStatus | 'all'> = [
  'all',
  'draft',
  'published',
  'unpublished',
  'deleted',
];

interface ResourceFormValues {
  slug: string;
  title: string;
  description: string;
  type: AdminPdfResourceType;
  courseId: string;
  subjectId: string;
  unitId: string;
  examYear: string;
  examSession: '' | 'Nov-Dec' | 'May-June';
  keywords: string;
  relatedResourceIds: string;
  authorOrSource: string;
}

interface ActionFeedback {
  type: 'success' | 'error';
  message: string;
}

function slugFromTitle(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

function splitCommaList(value: string): string[] {
  return value.split(',').map(item => item.trim()).filter(Boolean);
}

function pdfValidationError(file: File | undefined): string | null {
  if (!file) return 'Select a PDF file.';
  if (file.size > MAX_PDF_SIZE) return 'PDF files must not exceed 25 MB.';
  if (!file.name.toLowerCase().endsWith('.pdf')) return 'Choose a file with a .pdf extension.';
  if (file.type && file.type !== 'application/pdf') return 'The selected file is not a PDF.';
  return null;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return 'Size unavailable';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatStatus(status: AdminResourcePublicationStatus): string {
  return status === 'deleted' ? 'Deleted' : status.charAt(0).toUpperCase() + status.slice(1);
}

function statusStyles(status: AdminResourcePublicationStatus): string {
  if (status === 'published') {
    return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300';
  }
  if (status === 'deleted') {
    return 'bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300';
  }
  if (status === 'unpublished') {
    return 'bg-neutral-200 text-neutral-700 dark:bg-neutral-700 dark:text-neutral-300';
  }
  return 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300';
}

function apiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiRequestError) {
    if (error.status === 401) return 'Your Admin session has expired. Sign in again to continue.';
    if (error.status === 403) return 'Primary Admin authorization is required for this operation.';
    return error.message;
  }
  return error instanceof Error ? error.message : fallback;
}

function ResourceEditor({
  resource,
  courses,
  onClose,
  onSave,
}: {
  resource?: AdminResource;
  courses: Course[];
  onClose: () => void;
  onSave: (values: ResourceFormValues, file?: File) => Promise<void>;
}) {
  const [values, setValues] = useState<ResourceFormValues>(() => ({
    slug: resource?.slug ?? '',
    title: resource?.title ?? '',
    description: resource?.description ?? '',
    type: resource && resource.type !== 'video' ? resource.type : 'notes',
    courseId: resource?.courseSlug ?? '',
    subjectId: resource?.subjectSlug ?? '',
    unitId: resource?.unitId === undefined ? '' : String(resource.unitId),
    examYear: resource?.examYear ?? '',
    examSession: (resource?.examSession as ResourceFormValues['examSession']) ?? '',
    keywords: resource?.keywords.join(', ') ?? '',
    relatedResourceIds: resource?.relatedResourceIds.join(', ') ?? '',
    authorOrSource: resource?.authorOrSource ?? '',
  }));
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [subjectsLoading, setSubjectsLoading] = useState(false);
  const [subjectsError, setSubjectsError] = useState('');
  const [file, setFile] = useState<File>();
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [slugEdited, setSlugEdited] = useState(Boolean(resource));

  useEffect(() => {
    if (!values.courseId) {
      setSubjects([]);
      return;
    }
    const controller = new AbortController();
    setSubjectsLoading(true);
    setSubjectsError('');
    void getCourseSubjects(values.courseId, controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setSubjects(result);
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setSubjectsError(apiErrorMessage(error, 'Unable to load subjects for this course.'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setSubjectsLoading(false);
      });
    return () => controller.abort();
  }, [values.courseId]);

  const selectedSubject = subjects.find(subject => subject.id === values.subjectId);
  const semesterId = selectedSubject?.semester ?? resource?.semesterId;

  function update<K extends keyof ResourceFormValues>(key: K, value: ResourceFormValues[K]) {
    setValues(current => ({ ...current, [key]: value }));
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');
    const pdfError = resource ? null : pdfValidationError(file);
    if (pdfError) {
      setFormError(pdfError);
      return;
    }
    if (!values.courseId || !values.subjectId || !semesterId) {
      setFormError('Choose a course and subject with a valid semester.');
      return;
    }
    if (values.examYear && !/^\d{4}$/.test(values.examYear)) {
      setFormError('Exam year must contain four digits.');
      return;
    }
    if (!resource && !values.slug) {
      setFormError('Enter a title that can produce a valid resource slug.');
      return;
    }

    setSaving(true);
    try {
      await onSave(values, file);
    } catch (error) {
      setFormError(apiErrorMessage(error, 'Unable to save this resource.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="resource-editor-title"
        className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl bg-white p-5 shadow-2xl dark:bg-neutral-900 sm:rounded-2xl sm:p-6"
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#E6A02D]">
              {resource ? 'Resource metadata' : 'New resource'}
            </p>
            <h2 id="resource-editor-title" className="mt-1 text-xl font-bold text-[#25252B] dark:text-white">
              {resource ? 'Edit resource' : 'Upload a PDF resource'}
            </h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close form" className="rounded-lg p-2 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800">
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={event => void submit(event)} className="space-y-4">
          {!resource && (
            <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-200">
              PDF file
              <input
                type="file"
                accept="application/pdf,.pdf"
                required
                onChange={event => {
                  const selected = event.currentTarget.files?.[0];
                  setFile(selected);
                  setFormError(pdfValidationError(selected) ?? '');
                }}
                className="mt-1.5 block w-full rounded-xl border border-neutral-300 bg-white p-2 text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-amber-100 file:px-3 file:py-2 file:font-semibold file:text-amber-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200"
              />
              <span className="mt-1 block text-xs text-neutral-500">PDF only · maximum 25 MB. New resources are saved as drafts.</span>
            </label>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
              Title
              <input
                required
                maxLength={300}
                value={values.title}
                onChange={event => {
                  const title = event.currentTarget.value;
                  setValues(current => ({
                    ...current,
                    title,
                    ...(!slugEdited && !resource ? { slug: slugFromTitle(title) } : {}),
                  }));
                }}
                className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
              />
            </label>
            {!resource && (
              <label className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                Resource slug
                <input
                  required
                  maxLength={120}
                  pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                  value={values.slug}
                  onChange={event => {
                    setSlugEdited(true);
                    update('slug', event.currentTarget.value.toLowerCase());
                  }}
                  className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                />
              </label>
            )}
          </div>

          <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-200">
            Description
            <textarea
              required
              maxLength={6000}
              rows={3}
              value={values.description}
              onChange={event => update('description', event.currentTarget.value)}
              className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            {!resource ? (
              <label className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                Resource type
                <select
                  value={values.type}
                  onChange={event => update('type', event.currentTarget.value as AdminPdfResourceType)}
                  className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                >
                  <option value="notes">Notes</option>
                  <option value="pyq">Previous-year paper</option>
                  <option value="solution">Solution</option>
                </select>
              </label>
            ) : (
              <div className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                Resource type
                <p className="mt-1.5 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm capitalize dark:border-neutral-700 dark:bg-neutral-800">
                  {resource.type}
                </p>
              </div>
            )}
            <label className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
              Course
              <select
                required
                value={values.courseId}
                onChange={event => {
                  const courseId = event.currentTarget.value;
                  setValues(current => ({ ...current, courseId, subjectId: '' }));
                }}
                className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
              >
                <option value="">Select a course</option>
                {courses.map(course => (
                  <option key={course.id} value={course.id}>{course.code} · {course.name}</option>
                ))}
              </select>
            </label>
            <label className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
              Subject
              <select
                required
                value={values.subjectId}
                disabled={!values.courseId || subjectsLoading}
                onChange={event => update('subjectId', event.currentTarget.value)}
                className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm disabled:opacity-60 dark:border-neutral-700 dark:bg-neutral-950"
              >
                <option value="">{subjectsLoading ? 'Loading subjects…' : 'Select a subject'}</option>
                {subjects.map(subject => (
                  <option key={subject.id} value={subject.id}>
                    Sem {subject.semester} · {subject.code} · {subject.name}
                  </option>
                ))}
              </select>
              {subjectsError && <span role="alert" className="mt-1 block text-xs text-rose-600">{subjectsError}</span>}
            </label>
            <div className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
              Semester
              <p className="mt-1.5 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-800">
                {semesterId ? `Semester ${semesterId}` : 'Select a subject'}
              </p>
            </div>
          </div>

          <details className="rounded-xl border border-neutral-200 p-3 dark:border-neutral-700">
            <summary className="cursor-pointer text-sm font-semibold text-neutral-700 dark:text-neutral-200">
              Optional resource details
            </summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="text-sm text-neutral-700 dark:text-neutral-200">
                Unit number
                <input type="number" min={1} value={values.unitId} onChange={event => update('unitId', event.currentTarget.value)} className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 dark:border-neutral-700 dark:bg-neutral-950" />
              </label>
              <label className="text-sm text-neutral-700 dark:text-neutral-200">
                Exam year
                <input inputMode="numeric" maxLength={4} pattern="\d{4}" value={values.examYear} onChange={event => update('examYear', event.currentTarget.value)} className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 dark:border-neutral-700 dark:bg-neutral-950" />
              </label>
              <label className="text-sm text-neutral-700 dark:text-neutral-200">
                Exam session
                <select value={values.examSession} onChange={event => update('examSession', event.currentTarget.value as ResourceFormValues['examSession'])} className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 dark:border-neutral-700 dark:bg-neutral-950">
                  <option value="">Not specified</option>
                  <option value="Nov-Dec">Nov-Dec</option>
                  <option value="May-June">May-June</option>
                </select>
              </label>
              <label className="text-sm text-neutral-700 dark:text-neutral-200">
                Author or source
                <input maxLength={300} value={values.authorOrSource} onChange={event => update('authorOrSource', event.currentTarget.value)} className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 dark:border-neutral-700 dark:bg-neutral-950" />
              </label>
              <label className="text-sm text-neutral-700 dark:text-neutral-200">
                Keywords (comma-separated)
                <input value={values.keywords} onChange={event => update('keywords', event.currentTarget.value)} className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 dark:border-neutral-700 dark:bg-neutral-950" />
              </label>
              <label className="text-sm text-neutral-700 dark:text-neutral-200">
                Related resource slugs (comma-separated)
                <input value={values.relatedResourceIds} onChange={event => update('relatedResourceIds', event.currentTarget.value)} className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 dark:border-neutral-700 dark:bg-neutral-950" />
              </label>
            </div>
          </details>

          {formError && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">{formError}</p>}

          <div className="flex flex-col-reverse gap-2 border-t border-neutral-100 pt-4 dark:border-neutral-800 sm:flex-row sm:justify-end">
            <button type="button" onClick={onClose} className="rounded-xl border border-neutral-300 px-4 py-2 text-sm font-semibold text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800">
              Cancel
            </button>
            <button type="submit" disabled={saving || subjectsLoading || courses.length === 0} className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#E6A02D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#cf8e24] disabled:cursor-not-allowed disabled:opacity-60">
              {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : resource ? <Check className="h-4 w-4" /> : <Upload className="h-4 w-4" />}
              {saving ? 'Saving…' : resource ? 'Save changes' : 'Upload as draft'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

export const AdminResourceManagement: React.FC<{ onResourceChange: () => void }> = ({
  onResourceChange,
}) => {
  const [resources, setResources] = useState<AdminResource[]>([]);
  const [pagination, setPagination] = useState({ page: 1, limit: PAGE_SIZE, total: 0, totalPages: 0 });
  const [filters, setFilters] = useState<AdminResourceFilters>({ page: 1, limit: PAGE_SIZE });
  const [searchText, setSearchText] = useState('');
  const [courses, setCourses] = useState<Course[]>([]);
  const [filterSubjects, setFilterSubjects] = useState<Subject[]>([]);
  const [coursesError, setCoursesError] = useState('');
  const [filterSubjectsError, setFilterSubjectsError] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [editorResource, setEditorResource] = useState<AdminResource | null | undefined>();
  const [deleteTarget, setDeleteTarget] = useState<AdminResource>();
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [replacementTarget, setReplacementTarget] = useState<AdminResource>();
  const [replacementFile, setReplacementFile] = useState<File>();
  const [replacementError, setReplacementError] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getCourses(controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setCourses(result);
      })
      .catch(error => {
        if (!controller.signal.aborted) setCoursesError(apiErrorMessage(error, 'Unable to load courses.'));
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!filters.courseId) {
      setFilterSubjects([]);
      setFilterSubjectsError('');
      return;
    }
    const controller = new AbortController();
    setFilterSubjectsError('');
    void getCourseSubjects(filters.courseId, controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setFilterSubjects(result);
      })
      .catch(error => {
        if (!controller.signal.aborted) setFilterSubjectsError(apiErrorMessage(error, 'Unable to load subjects.'));
      });
    return () => controller.abort();
  }, [filters.courseId]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setFilters(current => current.q === searchText.trim()
        ? current
        : { ...current, q: searchText.trim() || undefined, page: 1 });
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [searchText]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void getAdminResources(filters, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        setResources(result.data);
        setPagination(result.pagination);
        if (result.pagination.totalPages > 0 && filters.page > result.pagination.totalPages) {
          setFilters(current => ({ ...current, page: result.pagination.totalPages }));
        }
      })
      .catch(error => {
        if (!controller.signal.aborted) setError(apiErrorMessage(error, 'Unable to load resources.'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [filters, refreshVersion]);

  const filterCourseName = useMemo(
    () => new Map(courses.map(course => [course.id, course.name])),
    [courses],
  );

  function updateFilters(update: Partial<AdminResourceFilters>) {
    setFilters(current => ({ ...current, ...update, page: 1 }));
    setFeedback(null);
  }

  async function saveResource(values: ResourceFormValues, file?: File) {
    if (editorResource) {
      const selectedSubject = await getSubjectForSave(values.courseId, values.subjectId);
      const input: AdminResourceUpdateInput = {
        title: values.title.trim(),
        description: values.description.trim(),
        courseId: values.courseId,
        subjectId: values.subjectId,
        semesterId: selectedSubject.semester,
        unitId: values.unitId ? Number(values.unitId) : null,
        examYear: values.examYear || null,
        examSession: values.examSession || null,
        relatedResourceIds: splitCommaList(values.relatedResourceIds),
        keywords: splitCommaList(values.keywords),
        authorOrSource: values.authorOrSource.trim() || null,
      };
      await updateAdminResource(editorResource.slug, input);
      setFeedback({ type: 'success', message: `“${values.title.trim()}” was updated.` });
    } else {
      const pdfError = pdfValidationError(file);
      if (pdfError) throw new Error(pdfError);
      const formData = new FormData();
      formData.append('file', file as File);
      formData.append('slug', values.slug.trim());
      formData.append('title', values.title.trim());
      formData.append('type', values.type);
      formData.append('description', values.description.trim());
      formData.append('courseId', values.courseId);
      formData.append('subjectId', values.subjectId);
      const selectedSubject = await getSubjectForSave(values.courseId, values.subjectId);
      formData.append('semesterId', String(selectedSubject.semester));
      if (values.unitId) formData.append('unitId', values.unitId);
      if (values.examYear) formData.append('examYear', values.examYear);
      if (values.examSession) formData.append('examSession', values.examSession);
      if (values.relatedResourceIds.trim()) formData.append('relatedResourceIds', values.relatedResourceIds);
      if (values.keywords.trim()) formData.append('keywords', values.keywords);
      if (values.authorOrSource.trim()) formData.append('authorOrSource', values.authorOrSource.trim());
      await createAdminResource(formData);
      setFeedback({
        type: 'success',
        message: 'Resource uploaded as a draft. Publish it when it is ready for students.',
      });
    }
    setEditorResource(undefined);
    setRefreshVersion(value => value + 1);
    onResourceChange();
  }

  async function getSubjectForSave(courseId: string, subjectId: string): Promise<Subject> {
    const subject = await getCourseSubjects(courseId);
    const selected = subject.find(item => item.id === subjectId);
    if (!selected) throw new Error('The selected subject is not available in this course.');
    return selected;
  }

  async function changePublication(resource: AdminResource) {
    const nextStatus = resource.publicationStatus === 'published' ? 'unpublished' : 'published';
    setBusyAction(resource.slug);
    setFeedback(null);
    try {
      await updateAdminResource(resource.slug, { publicationStatus: nextStatus });
      setFeedback({
        type: 'success',
        message: nextStatus === 'published'
          ? 'Resource published for students.'
          : 'Resource unpublished.',
      });
      setRefreshVersion(value => value + 1);
      onResourceChange();
    } catch (error) {
      setFeedback({
        type: 'error',
        message: apiErrorMessage(error, 'Unable to update publication status.'),
      });
    } finally {
      setBusyAction('');
    }
  }

  async function replaceFile() {
    if (!replacementTarget) return;
    const validationError = pdfValidationError(replacementFile);
    if (validationError) {
      setReplacementError(validationError);
      return;
    }
    setBusyAction(replacementTarget.slug);
    setReplacementError('');
    try {
      await replaceAdminResourceFile(replacementTarget.slug, replacementFile as File);
      setFeedback({ type: 'success', message: 'PDF replacement uploaded and saved.' });
      setReplacementTarget(undefined);
      setReplacementFile(undefined);
      setRefreshVersion(value => value + 1);
      onResourceChange();
    } catch (error) {
      setReplacementError(apiErrorMessage(error, 'Unable to replace the PDF.'));
    } finally {
      setBusyAction('');
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || deleteConfirmation !== 'DELETE') return;
    setBusyAction(deleteTarget.slug);
    setFeedback(null);
    try {
      const result = await deleteAdminResource(deleteTarget.slug);
      setFeedback({
        type: 'success',
        message: result.cleanupPending
          ? `“${deleteTarget.title}” is unavailable to students. Backblaze cleanup is pending and will be retried.`
          : `“${deleteTarget.title}” was deleted and storage cleanup completed.`,
      });
      setDeleteTarget(undefined);
      setDeleteConfirmation('');
      setRefreshVersion(value => value + 1);
      onResourceChange();
    } catch (error) {
      setFeedback({
        type: 'error',
        message: apiErrorMessage(error, 'Unable to delete the resource.'),
      });
    } finally {
      setBusyAction('');
    }
  }

  return (
    <section className="space-y-4" aria-labelledby="admin-resources-title">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#E6A02D]">Catalogue</p>
          <h2 id="admin-resources-title" className="mt-1 text-xl font-bold text-[#25252B] dark:text-white">
            Resource management
          </h2>
          <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
            Upload, organize, publish, replace, and remove learning resources.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setEditorResource(null)}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#E6A02D] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#cf8e24]"
        >
          <Plus className="h-4 w-4" />
          Add resource
        </button>
      </div>

      <div className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-700 dark:bg-neutral-800 sm:p-5">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
          <label className="relative block xl:col-span-2">
            <span className="sr-only">Search resources</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
            <input
              type="search"
              value={searchText}
              onChange={event => setSearchText(event.currentTarget.value)}
              placeholder="Search title, description, or keywords"
              className="w-full rounded-xl border border-neutral-300 bg-white py-2.5 pl-9 pr-3 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
          </label>
          <label>
            <span className="sr-only">Publication status</span>
            <select
              value={filters.publicationStatus ?? 'all'}
              onChange={event => updateFilters({
                publicationStatus: event.currentTarget.value === 'all'
                  ? undefined
                  : event.currentTarget.value as AdminResourcePublicationStatus,
              })}
              className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            >
              {publicationStatuses.map(status => (
                <option key={status} value={status}>{status === 'all' ? 'All statuses' : formatStatus(status)}</option>
              ))}
            </select>
          </label>
          <label>
            <span className="sr-only">Resource type</span>
            <select
              value={filters.type ?? 'all'}
              onChange={event => updateFilters({ type: event.currentTarget.value === 'all' ? undefined : event.currentTarget.value as AdminResourceFilters['type'] })}
              className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            >
              <option value="all">All types</option>
              {resourceTypes.map(type => <option key={type} value={type}>{type === 'pyq' ? 'Previous-year paper' : type[0].toUpperCase() + type.slice(1)}</option>)}
            </select>
          </label>
          <label>
            <span className="sr-only">Course</span>
            <select
              value={filters.courseId ?? ''}
              onChange={event => updateFilters({ courseId: event.currentTarget.value || undefined, subjectId: undefined })}
              className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            >
              <option value="">All courses</option>
              {courses.map(course => <option key={course.id} value={course.id}>{course.code} · {course.name}</option>)}
            </select>
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <label className="w-full sm:max-w-xs">
            <span className="sr-only">Subject</span>
            <select
              value={filters.subjectId ?? ''}
              disabled={!filters.courseId}
              onChange={event => updateFilters({ subjectId: event.currentTarget.value || undefined })}
              className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950"
            >
              <option value="">{filters.courseId ? 'All subjects' : 'Select a course to filter subjects'}</option>
              {filterSubjects.map(subject => <option key={subject.id} value={subject.id}>{subject.code} · {subject.name}</option>)}
            </select>
          </label>
          <button
            type="button"
            onClick={() => {
              setRefreshVersion(value => value + 1);
              onResourceChange();
            }}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl border border-neutral-300 px-3 py-2 text-sm font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-700"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
        {coursesError && <p role="alert" className="mt-3 text-sm text-rose-600">{coursesError}</p>}
        {filterSubjectsError && <p role="alert" className="mt-2 text-sm text-rose-600">{filterSubjectsError}</p>}
      </div>

      {feedback && (
        <p
          role={feedback.type === 'success' ? 'status' : 'alert'}
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200'
          }`}
        >
          {feedback.message}
        </p>
      )}

      {error ? (
        <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center dark:border-rose-900/50 dark:bg-rose-950/30">
          <AlertCircle className="mx-auto h-6 w-6 text-rose-600" />
          <p className="mt-2 text-sm text-rose-800 dark:text-rose-200">{error}</p>
          <button type="button" onClick={() => setRefreshVersion(value => value + 1)} className="mt-4 inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2 text-sm font-semibold text-neutral-800 shadow-sm dark:bg-neutral-800 dark:text-neutral-100">
            <RefreshCw className="h-4 w-4" /> Retry
          </button>
        </div>
      ) : loading ? (
        <div className="rounded-2xl border border-neutral-200 bg-white p-10 text-center dark:border-neutral-700 dark:bg-neutral-800" role="status">
          <LoaderCircle className="mx-auto h-7 w-7 animate-spin text-[#E6A02D]" />
          <p className="mt-3 text-sm text-neutral-500 dark:text-neutral-400">Loading resources…</p>
        </div>
      ) : resources.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-neutral-300 bg-white p-10 text-center dark:border-neutral-700 dark:bg-neutral-800">
          <FileText className="mx-auto h-7 w-7 text-neutral-400" />
          <h3 className="mt-3 font-semibold text-neutral-800 dark:text-neutral-100">No resources found</h3>
          <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">Try changing the filters or add a new resource.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {resources.map(resource => {
            const deleted = resource.publicationStatus === 'deleted';
            const busy = busyAction === resource.slug;
            return (
              <article key={resource.id} className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm dark:border-neutral-700 dark:bg-neutral-800 sm:p-5">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusStyles(resource.publicationStatus)}`}>
                        {formatStatus(resource.publicationStatus)}
                      </span>
                      <span className="rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-medium capitalize text-neutral-700 dark:bg-neutral-700 dark:text-neutral-200">
                        {resource.type === 'pyq' ? 'Previous-year paper' : resource.type}
                      </span>
                      {resource.deletionState === 'pending_cleanup' && (
                        <span className="rounded-full bg-orange-100 px-2.5 py-1 text-xs font-semibold text-orange-800 dark:bg-orange-950/40 dark:text-orange-300">
                          Storage cleanup pending
                        </span>
                      )}
                    </div>
                    <h3 className="mt-2 break-words text-base font-bold text-[#25252B] dark:text-white">{resource.title}</h3>
                    <p className="mt-1 line-clamp-2 text-sm text-neutral-600 dark:text-neutral-300">{resource.description}</p>
                    <dl className="mt-3 grid grid-cols-1 gap-x-5 gap-y-1 text-xs text-neutral-500 dark:text-neutral-400 sm:grid-cols-2 xl:grid-cols-3">
                      <div><dt className="inline font-semibold">Slug: </dt><dd className="inline break-all">{resource.slug}</dd></div>
                      <div><dt className="inline font-semibold">Course: </dt><dd className="inline">{resource.courseCode ? `${resource.courseCode} · ` : ''}{resource.courseName ?? filterCourseName.get(resource.courseSlug ?? '') ?? 'Course unavailable'}</dd></div>
                      <div><dt className="inline font-semibold">Subject: </dt><dd className="inline">{resource.subjectCode ? `${resource.subjectCode} · ` : ''}{resource.subjectName ?? 'Subject unavailable'}</dd></div>
                      <div><dt className="inline font-semibold">Semester: </dt><dd className="inline">{resource.semesterId}</dd></div>
                      <div><dt className="inline font-semibold">File: </dt><dd className="inline break-all">{resource.originalFilename ?? (resource.type === 'video' ? 'External video' : 'No file metadata')}</dd></div>
                      {resource.type !== 'video' && <div><dt className="inline font-semibold">Size: </dt><dd className="inline">{formatBytes(resource.fileSize)}</dd></div>}
                    </dl>
                  </div>
                  <div className="flex flex-wrap gap-2 lg:max-w-[18rem] lg:justify-end">
                    {!deleted && (
                      <>
                        <button type="button" disabled={busy} onClick={() => setEditorResource(resource)} className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700">
                          <Pencil className="h-3.5 w-3.5" /> Edit
                        </button>
                        <button type="button" disabled={busy} onClick={() => void changePublication(resource)} className="rounded-lg border border-neutral-300 px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700">
                          {busy ? 'Saving…' : resource.publicationStatus === 'published' ? 'Unpublish' : 'Publish'}
                        </button>
                        {resource.type !== 'video' && (
                          <button type="button" disabled={busy} onClick={() => { setReplacementTarget(resource); setReplacementFile(undefined); setReplacementError(''); }} className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-600 dark:text-neutral-200 dark:hover:bg-neutral-700">
                            <Upload className="h-3.5 w-3.5" /> Replace PDF
                          </button>
                        )}
                        <button type="button" disabled={busy} onClick={() => { setDeleteTarget(resource); setDeleteConfirmation(''); }} className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/30">
                          <Trash2 className="h-3.5 w-3.5" /> Delete
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {!error && pagination.totalPages > 0 && (
        <div className="flex flex-col gap-2 text-sm text-neutral-500 dark:text-neutral-400 sm:flex-row sm:items-center sm:justify-between">
          <p>{pagination.total} resources · Page {pagination.page} of {pagination.totalPages}</p>
          <div className="flex gap-2">
            <button type="button" disabled={loading || filters.page <= 1} onClick={() => setFilters(current => ({ ...current, page: current.page - 1 }))} className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 px-3 py-2 disabled:opacity-50 dark:border-neutral-700">
              <ChevronLeft className="h-4 w-4" /> Previous
            </button>
            <button type="button" disabled={loading || filters.page >= pagination.totalPages} onClick={() => setFilters(current => ({ ...current, page: current.page + 1 }))} className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 px-3 py-2 disabled:opacity-50 dark:border-neutral-700">
              Next <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {editorResource !== undefined && (
        <ResourceEditor
          key={editorResource?.id ?? 'new'}
          resource={editorResource ?? undefined}
          courses={courses}
          onClose={() => setEditorResource(undefined)}
          onSave={saveResource}
        />
      )}

      {replacementTarget && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="replace-pdf-title" className="w-full max-w-lg rounded-t-2xl bg-white p-5 shadow-2xl dark:bg-neutral-900 sm:rounded-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="replace-pdf-title" className="text-lg font-bold text-neutral-900 dark:text-white">Replace PDF</h3>
                <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">{replacementTarget.title}</p>
              </div>
              <button type="button" onClick={() => setReplacementTarget(undefined)} aria-label="Close replacement dialog" className="rounded-lg p-2 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"><X className="h-5 w-5" /></button>
            </div>
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={event => {
                const selected = event.currentTarget.files?.[0];
                setReplacementFile(selected);
                setReplacementError(pdfValidationError(selected) ?? '');
              }}
              className="mt-4 block w-full rounded-xl border border-neutral-300 bg-white p-2 text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-amber-100 file:px-3 file:py-2 file:font-semibold file:text-amber-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-200"
            />
            <p className="mt-1 text-xs text-neutral-500">PDF only · maximum 25 MB. The existing file remains available until the replacement is stored.</p>
            {replacementError && <p role="alert" className="mt-3 text-sm text-rose-600">{replacementError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setReplacementTarget(undefined)} className="rounded-xl border border-neutral-300 px-4 py-2 text-sm font-semibold dark:border-neutral-700">Cancel</button>
              <button type="button" disabled={!replacementFile || Boolean(pdfValidationError(replacementFile)) || Boolean(busyAction)} onClick={() => void replaceFile()} className="inline-flex items-center gap-2 rounded-xl bg-[#E6A02D] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {busyAction === replacementTarget.slug ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                Replace PDF
              </button>
            </div>
          </section>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="delete-resource-title" className="w-full max-w-lg rounded-t-2xl bg-white p-5 shadow-2xl dark:bg-neutral-900 sm:rounded-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="delete-resource-title" className="text-lg font-bold text-neutral-900 dark:text-white">Delete resource?</h3>
                <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-300">{deleteTarget.title}</p>
              </div>
              <button type="button" onClick={() => setDeleteTarget(undefined)} aria-label="Close delete dialog" className="rounded-lg p-2 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"><X className="h-5 w-5" /></button>
            </div>
            <p className="mt-3 text-sm text-neutral-500 dark:text-neutral-400">
              Student access is revoked first. Storage cleanup may continue after this request; the dashboard will show pending cleanup when applicable.
            </p>
            <label className="mt-4 block text-sm font-medium text-neutral-700 dark:text-neutral-200">
              Type <span className="font-bold">DELETE</span> to confirm
              <input value={deleteConfirmation} onChange={event => setDeleteConfirmation(event.currentTarget.value)} autoComplete="off" className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950" />
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteTarget(undefined)} className="rounded-xl border border-neutral-300 px-4 py-2 text-sm font-semibold dark:border-neutral-700">Cancel</button>
              <button type="button" disabled={deleteConfirmation !== 'DELETE' || Boolean(busyAction)} onClick={() => void confirmDelete()} className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {busyAction === deleteTarget.slug ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                Delete resource
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
};
