import React, { useState, useEffect, useCallback } from 'react';
import {
  Building2,
  Search,
  Plus,
  ArrowRight,
  AlertCircle,
} from 'lucide-react';
import {
  DepartmentDashboardPayload,
  DepartmentSummary,
} from '../utils/departmentAnalytics';
import { clientDailyCache } from '../utils/clientDailyCache';

const inFlightDepartmentPrefetches = new Set<string>();

function prefetchDepartmentsInBackground(list: DepartmentSummary[]): void {
  if (typeof window === 'undefined' || !Array.isArray(list) || list.length === 0) {
    return;
  }
  const candidates = list
    .filter(
      (dept) =>
        dept.departmentId &&
        !inFlightDepartmentPrefetches.has(dept.departmentId) &&
        clientDailyCache.isDepartmentPrefetchNeeded(
          dept.departmentId,
          dept.cacheUpdatedAt
        )
    )
    .slice(0, 5);

  if (candidates.length === 0) return;

  void (async () => {
    for (const dept of candidates) {
      const id = dept.departmentId;
      if (inFlightDepartmentPrefetches.has(id)) continue;
      inFlightDepartmentPrefetches.add(id);
      try {
        const resp = await fetch(
          `/api/departments/${encodeURIComponent(id)}?prefetch=1`,
          {
            credentials: 'same-origin',
            headers: { Accept: 'application/json' },
          }
        );
        if (!resp.ok || resp.status === 202) continue;
        const cacheStatus = (
          resp.headers.get('X-ScholarLens-Cache') || ''
        ).toUpperCase();
        if (
          cacheStatus === 'STALE' ||
          cacheStatus === 'STALE-REVALIDATING' ||
          cacheStatus === 'STALE-HYDRATED'
        ) {
          continue;
        }
        const expiresAtHeader = Number(
          resp.headers.get('X-Cache-Expires-At') || ''
        );
        const payload = (await resp.json()) as DepartmentDashboardPayload;
        if (payload?.department && payload?.aggregatedProfile) {
          clientDailyCache.setDepartment(
            payload,
            Number.isFinite(expiresAtHeader) && expiresAtHeader > Date.now()
              ? expiresAtHeader
              : undefined
          );
        }
      } catch {
        // Silent background warmup — ignore network failures
      } finally {
        inFlightDepartmentPrefetches.delete(id);
      }
    }
  })();
}

interface DepartmentDirectorySectionProps {
  onSelectDepartment: (departmentId: string) => void;
  onCreateDepartment: () => void;
}

export const DepartmentDirectorySection: React.FC<
  DepartmentDirectorySectionProps
> = ({ onSelectDepartment, onCreateDepartment }) => {
  const [query, setQuery] = useState('');
  const [departments, setDepartments] = useState<DepartmentSummary[]>(
    () => clientDailyCache.getCachedDepartmentList() || []
  );
  const [isLoading, setIsLoading] = useState(
    () => !clientDailyCache.getCachedDepartmentList()
  );
  const [error, setError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const loadDepartments = useCallback(
    async (searchTerm: string, signal?: AbortSignal, retryCount = 0) => {
      setIsLoading(true);
      setError(null);
      try {
        const params = searchTerm.trim()
          ? `?q=${encodeURIComponent(searchTerm.trim())}`
          : '';
        const resp = await fetch(`/api/departments${params}`, {
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
          signal,
        });
        const contentType = (resp.headers.get('content-type') || '').toLowerCase();
        const rawText = await resp.text();
        const trimmed = rawText.trim();

        let data: { departments?: DepartmentSummary[]; error?: string } | null =
          null;
        if (
          contentType.includes('application/json') ||
          trimmed.startsWith('{') ||
          trimmed.startsWith('[')
        ) {
          try {
            data = JSON.parse(rawText);
          } catch {
            data = null;
          }
        }

        // Transient HTML response (e.g. during server reload or static preview proxy)
        if (!data) {
          if (retryCount < 1 && !signal?.aborted) {
            await new Promise((resolve) => window.setTimeout(resolve, 650));
            if (!signal?.aborted) {
              await loadDepartments(searchTerm, signal, retryCount + 1);
            }
            return;
          }
          setDepartments([]);
          return;
        }

        if (!resp.ok) {
          throw new Error(data.error || 'Could not load departments.');
        }

        const nextList = Array.isArray(data.departments) ? data.departments : [];
        if (!searchTerm.trim()) {
          clientDailyCache.setCachedDepartmentList(nextList);
        }
        setDepartments(nextList);
        prefetchDepartmentsInBackground(nextList);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setError(
          err instanceof Error && !err.message.includes('<!doctype')
            ? err.message
            : 'Unable to load departments right now.'
        );
      } finally {
        if (!signal?.aborted) {
          setIsLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    const controller = new AbortController();
    const trimmed = query.trim();
    const cachedFullList = clientDailyCache.getCachedDepartmentList();
    if (cachedFullList) {
      if (!trimmed) {
        setDepartments(cachedFullList);
        setIsLoading(false);
        prefetchDepartmentsInBackground(cachedFullList);
        return () => controller.abort();
      }
      const qLower = trimmed.toLowerCase();
      const instantFiltered = cachedFullList.filter((d) => {
        const hay = [
          d.departmentName,
          d.universityName,
          d.country,
          d.city,
          ...(d.faculty || []).flatMap((f) => [
            f.name,
            f.scholarUserId,
            f.designation,
          ]),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return hay.includes(qLower);
      });
      setDepartments(instantFiltered);
      setIsLoading(false);
      return () => controller.abort();
    }

    const delayMs = trimmed ? 120 : 0;
    const timer = window.setTimeout(() => {
      void loadDepartments(query, controller.signal);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, loadDepartments]);

  const handleAnalyzeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (departments.length > 0) {
      onSelectDepartment(departments[0].departmentId);
      return;
    }
    if (!isLoading) {
      setSubmitError(
        query.trim()
          ? 'No matching department found.'
          : 'No departments registered yet. Create one below to get started.'
      );
    }
  };

  const activeError = error || submitError;

  return (
    <section
      aria-label="Department Analytics"
      data-testid="department-directory-section"
      className="w-full flex-1 min-h-0 flex flex-col pt-[8vh] sm:pt-[11vh] pb-2 px-4"
    >
      <div className="w-full max-w-[580px] mx-auto flex-1 min-h-0 flex flex-col">
        <div className="shrink-0">
          <div className="text-center mb-6">
            <h1 className="font-display text-2xl sm:text-[2rem] font-semibold text-[#0B1120] tracking-[-0.03em] leading-[1.2]">
              Department Analytics
            </h1>
            <p className="text-sm leading-5 text-slate-500 mt-2">
              Search institutional departments or build a faculty portfolio.
            </p>
          </div>

          <form onSubmit={handleAnalyzeSubmit} noValidate className="space-y-2.5">
            <div className="search-bar-orbit">
              <div className="relative z-10 flex flex-col sm:flex-row items-stretch sm:items-center gap-1.5 bg-white rounded-[14.5px] p-1.5">
                <div className="relative flex-1">
                  <label
                    htmlFor="department-directory-search-input"
                    className="sr-only"
                  >
                    Search by department, institution, location, or faculty
                  </label>
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="department-directory-search-input"
                    type="text"
                    autoFocus
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      if (submitError) setSubmitError(null);
                    }}
                    data-testid="department-directory-search-input"
                    aria-label="Search by department, institution, location, or faculty"
                    placeholder="Search by department, institution, or faculty..."
                    className="w-full h-10 pl-10 pr-3.5 text-sm leading-5 bg-transparent rounded-xl text-[#0B1120] placeholder:text-slate-400 focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  className="h-10 px-4 text-sm font-semibold text-white bg-[#0B1120] hover:bg-[#1E293B] rounded-xl transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <span>Search</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {activeError && (
              <div
                role="alert"
                className="flex items-center gap-2 text-xs text-[#BE123C] bg-[#FFF1F2] border border-[#FECDD3] rounded-xl px-3.5 py-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 text-[#BE123C]" />
                <span>{activeError}</span>
              </div>
            )}
          </form>

          {/* Quiet Utility Row */}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5 text-xs text-slate-400">
            {isLoading && departments.length === 0 ? (
              <span>Loading departments...</span>
            ) : departments.length === 0 ? (
              <>
                {query.trim() && <span>No matching departments found.</span>}
                <button
                  type="button"
                  onClick={onCreateDepartment}
                  data-testid="open-create-department-btn"
                  className="inline-flex items-center gap-1 font-medium text-[#0B1120] hover:text-[#1E3A8A] transition-colors cursor-pointer"
                >
                  <span>Register your department now</span>
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onCreateDepartment}
                data-testid="open-create-department-btn"
                className="inline-flex items-center gap-1 font-medium text-[#0B1120] hover:text-[#1E3A8A] transition-colors cursor-pointer"
              >
                <span>Register your department now</span>
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Independently Scrollable Hairline List of Registered Departments */}
        {departments.length > 0 && (
          <div
            data-testid="department-directory-scroll-list"
            className="mt-5 w-full max-w-[490px] mx-auto flex-1 min-h-0 overflow-y-auto overscroll-contain pr-1"
          >
            <div className="border-t border-[#E7E5DD] divide-y divide-[#E7E5DD] pb-2">
              {departments.map((dept) => {
                const facultyTotal =
                  dept.facultyCount || (dept.faculty ? dept.faculty.length : 0);
                const metaLine = [
                  dept.universityName,
                  [dept.city, dept.country].filter(Boolean).join(', '),
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <article
                    key={dept.departmentId}
                    data-testid={`department-card-${dept.departmentId}`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectDepartment(dept.departmentId)}
                      data-testid={`open-department-btn-${dept.departmentId}`}
                      className="group w-full text-left py-2.5 px-2 rounded-lg hover:bg-white/75 transition-colors flex items-center justify-between gap-3 cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className="w-6 h-6 rounded-md flex items-center justify-center overflow-hidden shrink-0">
                          {dept.logoUrl ? (
                            <img
                              src={dept.logoUrl}
                              alt={`${dept.departmentName} logo`}
                              className="w-full h-full object-contain"
                            />
                          ) : (
                            <Building2 className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#0B1120] transition-colors" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-display text-[13px] leading-snug font-semibold text-[#0B1120] group-hover:text-[#1E3A8A] tracking-[-0.01em] truncate transition-colors">
                            {dept.departmentName}
                          </div>
                          {metaLine && (
                            <div className="text-[11px] leading-tight text-slate-500 truncate mt-0.5">
                              {metaLine}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[11px] font-mono text-slate-400 tabular-nums whitespace-nowrap">
                          {facultyTotal} faculty
                        </span>
                        <ArrowRight className="w-3 h-3 text-slate-400 group-hover:text-[#0B1120] group-hover:translate-x-0.5 transition-all" />
                      </div>
                    </button>
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
