import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Activity, AlertCircle, BookOpen, CheckCircle2, FileText, RefreshCw, Trash2 } from 'lucide-react';
import { AdminResourceManagement } from '../components/admin/AdminResourceManagement';
import { ApiRequestError, getAdminDashboard, type AdminDashboardData } from '../utils/catalogApi';

function formatAction(action: string): string {
  return action
    .replace(/^resource_/, '')
    .replaceAll('_', ' ')
    .replace(/^./, (first) => first.toUpperCase());
}

export const AdminDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [dashboard, setDashboard] = useState<AdminDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const refreshController = useRef<AbortController | null>(null);

  const loadDashboard = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const result = await getAdminDashboard(signal);
      if (!signal.aborted) setDashboard(result);
    } catch (requestError: unknown) {
      if (signal.aborted) return;
      if (requestError instanceof ApiRequestError && requestError.status === 401) {
        navigate('/login?redirect=%2Fadmin', { replace: true });
        return;
      }
      if (requestError instanceof ApiRequestError && requestError.status === 403) {
        setError('Administrator access is required to view this dashboard.');
        return;
      }
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to load the Admin dashboard.',
      );
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [navigate]);

  useEffect(() => {
    const controller = new AbortController();
    void loadDashboard(controller.signal);
    return () => controller.abort();
  }, [loadDashboard, reload]);

  useEffect(() => () => refreshController.current?.abort(), []);

  const refreshDashboard = useCallback(async () => {
    refreshController.current?.abort();
    const controller = new AbortController();
    refreshController.current = controller;
    try {
      const result = await getAdminDashboard(controller.signal);
      if (!controller.signal.aborted) {
        setDashboard(result);
        setError(null);
      }
    } catch (requestError: unknown) {
      if (controller.signal.aborted) return;
      if (requestError instanceof ApiRequestError && requestError.status === 401) {
        navigate('/login?redirect=%2Fadmin', { replace: true });
        return;
      }
      if (requestError instanceof ApiRequestError && requestError.status === 403) {
        setError('Administrator access is required to view this dashboard.');
        return;
      }
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Unable to refresh the Admin dashboard.',
      );
    } finally {
      if (refreshController.current === controller) {
        refreshController.current = null;
      }
    }
  }, [navigate]);

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto py-16 text-center" role="status">
        <div className="w-8 h-8 border-2 border-[#E6A02D] border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="mt-3 text-sm text-neutral-500 dark:text-neutral-400">
          Loading Admin dashboard…
        </p>
      </div>
    );
  }

  if (error || !dashboard) {
    const denied = error?.includes('Administrator access is required');
    return (
      <div className="max-w-xl mx-auto py-16 text-center space-y-4">
        <AlertCircle className="w-8 h-8 text-rose-500 mx-auto" />
        <h1 className="text-xl font-bold text-[#25252B] dark:text-white">
          {denied ? 'Access restricted' : 'Dashboard unavailable'}
        </h1>
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          {error || 'Dashboard data is unavailable.'}
        </p>
        {!denied && (
          <button
            type="button"
            onClick={() => setReload((value) => value + 1)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#E6A02D] text-white text-sm font-semibold cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            Retry
          </button>
        )}
      </div>
    );
  }

  const stats = [
    { label: 'Total resources', count: dashboard.resourceCounts.total, icon: BookOpen },
    { label: 'Published', count: dashboard.resourceCounts.published, icon: CheckCircle2 },
    { label: 'Drafts', count: dashboard.resourceCounts.draft, icon: FileText },
    { label: 'Unpublished', count: dashboard.resourceCounts.unpublished, icon: FileText },
    { label: 'Cleanup pending', count: dashboard.resourceCounts.cleanupPending, icon: RefreshCw },
    { label: 'Deleted (all-time)', count: dashboard.resourceCounts.deletedAllTime, icon: Trash2 },
  ];

  return (
    <div className="max-w-7xl mx-auto space-y-6 pb-12">
      <header className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-widest text-[#E6A02D]">
          Administration
        </p>
        <h1 className="text-2xl sm:text-3xl font-bold text-[#25252B] dark:text-white font-['Poppins']">
          Admin Dashboard
        </h1>
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          Resource catalogue status and recent administrative activity.
        </p>
      </header>

      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3" aria-label="Resource status">
        {stats.map(({ label, count, icon: Icon }) => (
          <article
            key={label}
            className="bg-white dark:bg-neutral-800 rounded-2xl border border-neutral-200 dark:border-neutral-700 p-5 shadow-sm"
          >
            <div className="flex items-center justify-between">
              <span className="text-sm text-neutral-500 dark:text-neutral-400">{label}</span>
              <Icon className="w-5 h-5 text-[#E6A02D]" />
            </div>
            <p className="mt-3 text-3xl font-bold text-[#25252B] dark:text-white">{count}</p>
          </article>
        ))}
      </section>

      <AdminResourceManagement onResourceChange={() => void refreshDashboard()} />

      <section className="bg-white dark:bg-neutral-800 rounded-2xl border border-neutral-200 dark:border-neutral-700 shadow-sm">
        <div className="flex items-center gap-2 p-5 border-b border-neutral-100 dark:border-neutral-700">
          <Activity className="w-4 h-4 text-[#E6A02D]" />
          <h2 className="text-base font-bold text-[#25252B] dark:text-white">
            Recent Admin activity
          </h2>
        </div>
        {dashboard.recentActivity.length === 0 ? (
          <p className="p-6 text-sm text-neutral-500 dark:text-neutral-400">
            No administrative activity has been recorded yet.
          </p>
        ) : (
          <ul className="divide-y divide-neutral-100 dark:divide-neutral-700">
            {dashboard.recentActivity.map((entry) => (
              <li key={entry.id} className="p-4 sm:px-5 flex flex-wrap justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-[#25252B] dark:text-white">
                    {formatAction(entry.action)}
                    {entry.resourceTitle ? `: ${entry.resourceTitle}` : ''}
                  </p>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    {entry.actorName}
                    {entry.resourceSlug ? ` · ${entry.resourceSlug}` : ''}
                  </p>
                </div>
                <time
                  className="text-xs text-neutral-400"
                  dateTime={entry.createdAt}
                >
                  {new Date(entry.createdAt).toLocaleString()}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
