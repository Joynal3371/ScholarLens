import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  Search,
  FileDown,
  AlertCircle,
  Lock,
  LayoutDashboard,
  BarChart3,
  Globe2,
  BookOpen,
  Users,
  Award,
  TrendingUp,
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  User,
  Building2,
  RefreshCw,
  Edit3,
} from 'lucide-react';
import {
  parseGoogleScholarInput,
  computeProfileStatistics,
  filterAndSortPublications,
  aggregateUniversityCollaborations,
  aggregateCoAuthors,
  aggregateCountries,
  aggregateJournals,
  normalizePublicationsVenueConsistency,
  DEFAULT_FILTER_STATE,
  PublicationFilterState,
  Quartile,
  PublicationType,
  ResearcherProfile,
  getPublicationUrl,
  getPublicationPortfolioCategory,
} from './utils/scholarAnalytics';
import {
  DepartmentDashboardPayload,
  DepartmentSummary,
} from './utils/departmentAnalytics';
import { getAuthorizedHeaders } from './utils/authHeaders';
import { clientDailyCache } from './utils/clientDailyCache';
import {
  exportChartSvgAsPng,
  generateResearcherPdfReport,
} from './utils/exportReport';
import {
  auth,
  onAuthStateChanged,
  firebaseSignOut,
  logExportToFirestore,
  syncOrFetchGoogleUserProfile,
} from './firebase';
import {
  AuthGateModal,
  AuthenticatedResearcher,
} from './components/AuthGateModal';
import { UserProfileModal } from './components/UserProfileModal';
import { PortfolioBreakdownSection } from './components/PortfolioBreakdownSection';
import {
  GlobeCollaborationMap,
  FlatWorldCollaborationMap,
} from './components/GlobeCollaborationMap';
import { PublicationsExplorer } from './components/PublicationsExplorer';
import { ResearchDirectoriesSection } from './components/ResearchDirectoriesSection';
import { ScholarProfileAvatar } from './components/ScholarProfileAvatar';
import { ScholarProfileLoadingVisualizer } from './components/ScholarProfileLoadingVisualizer';
import { OverviewMetricsSection } from './components/OverviewMetricsSection';
import { DepartmentDirectorySection } from './components/DepartmentDirectorySection';
import { CreateDepartmentModal } from './components/CreateDepartmentModal';
import { DepartmentFacultyPanel } from './components/DepartmentFacultyPanel';
import { ResearcherLandingSection } from './components/ResearcherLandingSection';

export type AppPage =
  | 'overview'
  | 'charts'
  | 'map'
  | 'publications'
  | 'directories'
  | 'departments';

type PendingExportTask =
  | { type: 'pdf' }
  | {
      type: 'png';
      chartId: string;
      title: string;
      filename: string;
      darkTheme?: boolean;
    };

const SESSION_STORAGE_KEY = 'scholarlens_active_auth_user';

const PAGE_METADATA: {
  id: AppPage;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  {
    id: 'overview',
    label: 'Executive Overview',
    shortLabel: 'Overview',
    icon: LayoutDashboard,
  },
  {
    id: 'charts',
    label: 'Bibliometric Analytics',
    shortLabel: 'Analytics',
    icon: BarChart3,
  },
  {
    id: 'map',
    label: 'Global Collaboration Network',
    shortLabel: 'Network Map',
    icon: Globe2,
  },
  {
    id: 'publications',
    label: 'Publication Portfolio',
    shortLabel: 'Publications',
    icon: BookOpen,
  },
  {
    id: 'directories',
    label: 'Institutional & Co-Author Registry',
    shortLabel: 'Registry',
    icon: Users,
  },
];

export default function App() {
  const [activePage, setActivePage] = useState<AppPage>(() => {
    const params = new URLSearchParams(window.location.search);
    const p = params.get('page') as AppPage | null;
    if (
      p &&
      [
        'overview',
        'charts',
        'map',
        'publications',
        'directories',
        'departments',
      ].includes(p)
    ) {
      return p;
    }
    return 'overview';
  });
  const [activeProfile, setActiveProfile] = useState<ResearcherProfile | null>(
    null
  );
  const [activeProfileIsEstimate, setActiveProfileIsEstimate] =
    useState<boolean>(false);
  const [activeDepartment, setActiveDepartment] =
    useState<DepartmentDashboardPayload | null>(null);
  const [isDeptModalOpen, setIsDeptModalOpen] = useState<boolean>(false);
  const [editingDepartment, setEditingDepartment] =
    useState<DepartmentSummary | null>(null);
  const [pendingCreateDeptAfterAuth, setPendingCreateDeptAfterAuth] =
    useState<boolean>(false);
  const [pendingOpenOwnProfileAfterAuth, setPendingOpenOwnProfileAfterAuth] =
    useState<boolean>(false);

  const [navHistory, setNavHistory] = useState<
    Array<{
      page: AppPage;
      profile: ResearcherProfile | null;
      department: DepartmentDashboardPayload | null;
    }>
  >([]);
  const [scholarUrlInput, setScholarUrlInput] = useState<string>('');
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [analyzingTarget, setAnalyzingTarget] = useState<{
    scholarUserId?: string;
    label?: string;
    isDepartment?: boolean;
  } | null>(null);
  const analyzeAbortRef = useRef<AbortController | null>(null);
  const popStateHandlerRef = useRef<() => void>(() => {});
  const [urlError, setUrlError] = useState<string | null>(null);

  const [filter, setFilter] = useState<PublicationFilterState>(
    DEFAULT_FILTER_STATE
  );

  // Authentication & Editable User Profile State
  const [authUser, setAuthUser] = useState<AuthenticatedResearcher | null>(
    () => {
      try {
        const raw = localStorage.getItem(SESSION_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<AuthenticatedResearcher>;
        if (!parsed || typeof parsed !== 'object') return null;
        return {
          uid: parsed.uid || 'anonymous',
          name: parsed.name || 'Researcher',
          emailOrId: parsed.emailOrId || '',
          photoURL: parsed.photoURL || '',
          scholarUrl: parsed.scholarUrl || '',
          scholarUserId: parsed.scholarUserId || '',
          orcidId: parsed.orcidId || '',
          verified: Boolean(parsed.verified),
          provider: parsed.provider || 'email',
        };
      } catch {
        return null;
      }
    }
  );
  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [authExternalError, setAuthExternalError] = useState<string | null>(null);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState<boolean>(false);
  const [pendingExport, setPendingExport] = useState<PendingExportTask | null>(
    null
  );

  const saveSessionUser = (user: AuthenticatedResearcher | null) => {
    setAuthUser(user);
    try {
      if (user) {
        localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user));
      } else {
        localStorage.removeItem(SESSION_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  };

  useEffect(() => {
    const url = new URL(window.location.href);
    const params = url.searchParams;
    const orcidAuthStatus = params.get('orcid_auth');
    const orcidAuthError = params.get('orcid_auth_error');

    if (orcidAuthStatus || orcidAuthError) {
      params.delete('orcid_auth');
      params.delete('orcid_auth_error');
      window.history.replaceState({}, '', url.pathname + (params.toString() ? `?${params.toString()}` : '') + url.hash);
    }

    if (orcidAuthError) {
      setAuthExternalError(orcidAuthError);
      setIsAuthModalOpen(true);
    }

    if (params.get('googleAuthBridge') === '1' && window.opener) {
      import('./firebase').then(async ({ signInWithGoogleAccount }) => {
        try {
          const { user, profile, idToken } = await signInWithGoogleAccount();
          window.opener.postMessage(
            {
              type: 'GOOGLE_BRIDGE_AUTH_SUCCESS',
              idToken,
              uid: user.uid,
              name: profile.displayName || user.displayName || user.email,
              email: user.email,
              photoURL: profile.photoURL || user.photoURL || '',
            },
            '*'
          );
          window.close();
        } catch {
          window.close();
        }
      });
    }

    // Hydrate / validate server-managed HttpOnly session cookie (supports ORCID OAuth & redirect fallback)
    let cancelled = false;
    void fetch('/api/auth/session', { credentials: 'same-origin' })
      .then(async (resp) => {
        if (!resp.ok) return null;
        return (await resp.json()) as {
          authenticated?: boolean;
          user?: AuthenticatedResearcher | null;
        };
      })
      .then((sessionData) => {
        if (cancelled || !sessionData) return;
        if (sessionData.authenticated && sessionData.user) {
          if (orcidAuthStatus === 'success') {
            handleAuthenticatedSuccess(sessionData.user);
          } else {
            saveSessionUser(sessionData.user);
          }
        } else if (sessionData.authenticated === false) {
          setAuthUser((prev) => {
            if (prev?.provider === 'orcid') {
              try {
                localStorage.removeItem(SESSION_STORAGE_KEY);
              } catch {
                // ignore
              }
              return null;
            }
            return prev;
          });
        }
      })
      .catch(() => {
        // Offline / transient error: keep existing local session intact
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      if (firebaseUser) {
        const synced = await syncOrFetchGoogleUserProfile(firebaseUser);
        setAuthUser((prev) => {
          const prevSameUser = prev && prev.uid === firebaseUser.uid ? prev : null;
          const resolvedScholarUrl =
            (synced.scholarUrl && synced.scholarUrl.trim()) ||
            prevSameUser?.scholarUrl ||
            '';
          const parsedScholar = resolvedScholarUrl
            ? parseGoogleScholarInput(resolvedScholarUrl)
            : null;
          const resolvedScholarUserId =
            (parsedScholar?.valid && parsedScholar.userId) ||
            prevSameUser?.scholarUserId ||
            '';
          const sessionUser: AuthenticatedResearcher = {
            uid: firebaseUser.uid,
            name:
              synced.displayName ||
              prevSameUser?.name ||
              firebaseUser.displayName ||
              firebaseUser.email ||
              'Authenticated Researcher',
            emailOrId: firebaseUser.email || firebaseUser.uid,
            photoURL:
              synced.photoURL ||
              prevSameUser?.photoURL ||
              firebaseUser.photoURL ||
              '',
            scholarUrl: resolvedScholarUrl,
            ...(resolvedScholarUserId
              ? { scholarUserId: resolvedScholarUserId }
              : {}),
            verified: Boolean(firebaseUser.emailVerified),
            provider: 'google',
          };
          try {
            localStorage.setItem(
              SESSION_STORAGE_KEY,
              JSON.stringify(sessionUser)
            );
          } catch {
            // Ignore storage errors
          }
          return sessionUser;
        });
      }
    });
    return () => unsub();
  }, []);

  // Support browser / Android Back and Forward navigation across pages and views
  useEffect(() => {
    const onPopState = () => {
      popStateHandlerRef.current();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleCancelProfileLoading = () => {
    if (analyzeAbortRef.current) {
      analyzeAbortRef.current.abort();
      analyzeAbortRef.current = null;
    }
    setIsAnalyzing(false);
    setAnalyzingTarget(null);
  };

  const syncUrlParams = (
    page: AppPage,
    profile: ResearcherProfile | null,
    department: DepartmentDashboardPayload | null,
    mode: 'push' | 'replace' = 'replace'
  ) => {
    try {
      const url = new URL(window.location.href);
      if (department) {
        url.searchParams.delete('user');
        url.searchParams.set('dept', department.department.departmentId);
      } else if (profile?.scholarUserId) {
        url.searchParams.delete('dept');
        url.searchParams.set('user', profile.scholarUserId);
      } else {
        url.searchParams.delete('dept');
        url.searchParams.delete('user');
      }

      if (page === 'overview') {
        url.searchParams.delete('page');
      } else {
        url.searchParams.set('page', page);
      }

      const nextHref = url.toString();
      if (nextHref === window.location.href) return;

      if (mode === 'push') {
        window.history.pushState(
          {
            page,
            user: profile?.scholarUserId || null,
            dept: department?.department.departmentId || null,
          },
          '',
          nextHref
        );
      } else {
        window.history.replaceState(
          {
            page,
            user: profile?.scholarUserId || null,
            dept: department?.department.departmentId || null,
          },
          '',
          nextHref
        );
      }
    } catch {
      // Ignore history errors in restricted frames
    }
  };

  const applyResolvedProfile = (
    resolved: ResearcherProfile,
    options?: { fromPopState?: boolean }
  ) => {
    setActiveDepartment(null);
    setActiveProfile(resolved);
    if (authUser && resolved.avatarUrl && !authUser.photoURL) {
      const isUserMatch =
        (authUser.scholarUserId &&
          resolved.scholarUserId === authUser.scholarUserId) ||
        resolved.name.trim().toLowerCase() === authUser.name.trim().toLowerCase();
      if (isUserMatch) {
        saveSessionUser({ ...authUser, photoURL: resolved.avatarUrl });
      }
    }
    setScholarUrlInput('');
    setFilter(DEFAULT_FILTER_STATE);

    try {
      if (resolved.scholarUserId) {
        const url = new URL(window.location.href);
        const prevUser = url.searchParams.get('user');
        const prevDept = url.searchParams.get('dept');
        const shouldPush =
          !options?.fromPopState &&
          (prevUser !== resolved.scholarUserId || Boolean(prevDept));
        syncUrlParams(
          'overview',
          resolved,
          null,
          shouldPush ? 'push' : 'replace'
        );
      }
    } catch {
      // Ignore history errors in restricted frames
    }

    const nextUnis = aggregateUniversityCollaborations(
      resolved.publications,
      resolved
    );
    const firstPartner =
      nextUnis.find((u) => u.universityId !== resolved.homeUniversityId) ||
      nextUnis[0];
    if (firstPartner) {
      setSelectedGlobeUniId(firstPartner.universityId);
    }
  };

  const fetchProfileFromServer = async (
    userId: string,
    queryName?: string,
    forceRefresh: boolean = false,
    options?: { fromPopState?: boolean }
  ) => {
    if (analyzeAbortRef.current) {
      analyzeAbortRef.current.abort();
      analyzeAbortRef.current = null;
    }

    setScholarUrlInput('');
    setUrlError(null);

    if (!forceRefresh) {
      const cachedProfile = clientDailyCache.getProfile(userId, queryName);
      if (cachedProfile) {
        setIsAnalyzing(false);
        setAnalyzingTarget(null);
        setActiveProfileIsEstimate(false);
        applyResolvedProfile(cachedProfile, options);
        return;
      }
    }

    const controller = new AbortController();
    analyzeAbortRef.current = controller;

    let loaderTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (analyzeAbortRef.current === controller) {
        setActiveDepartment(null);
        setIsAnalyzing(true);
        setAnalyzingTarget({
          scholarUserId: userId,
          label: queryName?.trim() || undefined,
        });
      }
    }, 350);

    try {
      const params = new URLSearchParams({
        userId,
        ...(queryName ? { queryName } : {}),
        ...(forceRefresh ? { refresh: '1' } : {}),
      });
      const res = await fetch(`/api/scholar/analyze?${params.toString()}`, {
        signal: controller.signal,
      });
      const cacheStatus = (
        res.headers.get('X-ScholarLens-Cache') || ''
      ).toUpperCase();
      const expiresAtHeader = Number(res.headers.get('X-Cache-Expires-At') || '');
      const data = await res.json();
      if (!res.ok || !data.profile) {
        setUrlError(
          data.error ||
            'Could not retrieve public publications for that Google Scholar profile.'
        );
        return;
      }
      const rawProfile: ResearcherProfile = data.profile;
      const resolved: ResearcherProfile = {
        ...rawProfile,
        avatarUrl:
          rawProfile.avatarUrl ||
          `/api/scholar/avatar?userId=${encodeURIComponent(
            rawProfile.scholarUserId
          )}&name=${encodeURIComponent(rawProfile.name)}`,
        publications: normalizePublicationsVenueConsistency(
          rawProfile.publications || []
        ),
      };
      const isFreshOfficialProfile =
        cacheStatus !== 'STALE' &&
        cacheStatus !== 'FALLBACK' &&
        !data.usedStaleFallback &&
        (!data.source || data.source === 'google-scholar-official');
      if (isFreshOfficialProfile) {
        clientDailyCache.setProfile(
          resolved,
          { requestedUserId: userId, queryName },
          Number.isFinite(expiresAtHeader) && expiresAtHeader > Date.now()
            ? expiresAtHeader
            : undefined
        );
      }
      setActiveProfileIsEstimate(!isFreshOfficialProfile);
      applyResolvedProfile(resolved, options);
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setUrlError('Network error while analyzing Google Scholar profile.');
    } finally {
      if (loaderTimer) {
        clearTimeout(loaderTimer);
        loaderTimer = null;
      }
      if (analyzeAbortRef.current === controller) {
        analyzeAbortRef.current = null;
        setIsAnalyzing(false);
        setAnalyzingTarget(null);
      }
    }
  };

  const activeDepartmentIdRef = useRef<string | null>(null);
  const activeDepartmentUpdatedAtRef = useRef<string | null>(null);
  const syncPollTokenRef = useRef<number>(0);

  useEffect(() => {
    activeDepartmentIdRef.current =
      activeDepartment?.department.departmentId || null;
    activeDepartmentUpdatedAtRef.current =
      activeDepartment?.lastUpdatedAt || null;
  }, [activeDepartment?.department.departmentId, activeDepartment?.lastUpdatedAt]);

  const applyDepartmentPayload = useCallback(
    (
      payload: DepartmentDashboardPayload,
      options?: {
        fromPopState?: boolean;
        expiresAt?: number;
        skipClientCacheWrite?: boolean;
        preserveViewState?: boolean;
      }
    ) => {
      const normalizedProfile: ResearcherProfile = {
        ...payload.aggregatedProfile,
        publications: normalizePublicationsVenueConsistency(
          payload.aggregatedProfile.publications || []
        ),
      };
      const normalizedPayload: DepartmentDashboardPayload = {
        ...payload,
        aggregatedProfile: normalizedProfile,
      };
      if (!options?.skipClientCacheWrite) {
        clientDailyCache.setDepartment(normalizedPayload, options?.expiresAt);
      }
      setActiveDepartment(normalizedPayload);
      setActiveProfile(normalizedProfile);
      activeDepartmentUpdatedAtRef.current =
        normalizedPayload.lastUpdatedAt || null;
      if (options?.preserveViewState) {
        return;
      }
      setFilter(DEFAULT_FILTER_STATE);

      try {
        const url = new URL(window.location.href);
        const prevDept = url.searchParams.get('dept');
        const prevUser = url.searchParams.get('user');
        const shouldPush =
          !options?.fromPopState &&
          (prevDept !== payload.department.departmentId || Boolean(prevUser));
        syncUrlParams(
          'overview',
          normalizedProfile,
          normalizedPayload,
          shouldPush ? 'push' : 'replace'
        );
      } catch {
        // Ignore history errors in restricted frames
      }

      const nextUnis = aggregateUniversityCollaborations(
        normalizedProfile.publications,
        normalizedProfile
      );
      const firstPartner =
        nextUnis.find(
          (u) => u.universityId !== normalizedProfile.homeUniversityId
        ) || nextUnis[0];
      if (firstPartner) {
        setSelectedGlobeUniId(firstPartner.universityId);
      }
    },
    []
  );

  const pollDepartmentSyncUpdates = useCallback(
    (departmentId: string, initialUpdatedAt: string | null) => {
      const cleanId = departmentId.trim();
      if (!cleanId) return;
      const token = ++syncPollTokenRef.current;
      let lastSeenUpdatedAt = initialUpdatedAt;
      let lastSyncStepAt = 0;

      void (async () => {
        const maxAttempts = 150; // ~10 minutes at 4s intervals
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          await new Promise((resolve) => window.setTimeout(resolve, 4000));
          if (
            syncPollTokenRef.current !== token ||
            activeDepartmentIdRef.current !== cleanId
          ) {
            return;
          }
          try {
            const statusRes = await fetch(
              `/api/departments/${encodeURIComponent(cleanId)}/sync-status`,
              { credentials: 'same-origin' }
            );
            if (!statusRes.ok) continue;
            const status = (await statusRes.json()) as {
              lastUpdatedAt: string | null;
              expiresAt: number | null;
              isStale: boolean;
              isSyncing: boolean;
              nextRetryAt?: number | null;
              rateLimited?: boolean;
            };
            const hasNewerSnapshot =
              Boolean(status.lastUpdatedAt) &&
              status.lastUpdatedAt !== lastSeenUpdatedAt;
            if (hasNewerSnapshot) {
              const pollHeaders = await getAuthorizedHeaders(false);
              const pollRes = await fetch(
                `/api/departments/${encodeURIComponent(cleanId)}`,
                { credentials: 'same-origin', headers: pollHeaders }
              );
              if (pollRes.ok) {
                const pollCacheStatus = (
                  pollRes.headers.get('X-ScholarLens-Cache') || ''
                ).toUpperCase();
                const pollExpiresAt = Number(
                  pollRes.headers.get('X-Cache-Expires-At') || ''
                );
                const pollData =
                  (await pollRes.json()) as DepartmentDashboardPayload;
                if (
                  pollData?.department &&
                  pollData?.aggregatedProfile &&
                  syncPollTokenRef.current === token &&
                  activeDepartmentIdRef.current === cleanId
                ) {
                  const isStillStale =
                    pollCacheStatus === 'STALE' ||
                    pollCacheStatus === 'STALE-REVALIDATING' ||
                    pollCacheStatus === 'STALE-HYDRATED';
                  const validExpires =
                    !isStillStale &&
                    Number.isFinite(pollExpiresAt) &&
                    pollExpiresAt > Date.now()
                      ? pollExpiresAt
                      : undefined;
                  lastSeenUpdatedAt = pollData.lastUpdatedAt;
                  applyDepartmentPayload(pollData, {
                    fromPopState: true,
                    expiresAt: validExpires,
                    skipClientCacheWrite: isStillStale,
                    preserveViewState: true,
                  });
                }
              }
            }
            if (!status.isStale && !status.isSyncing) {
              return;
            }
            const inCooldown = Boolean(
              status.nextRetryAt && status.nextRetryAt > Date.now()
            );
            if (!status.isSyncing && inCooldown) {
              return;
            }
            // Serverless / idle-wake continuation: if background sync is not currently running
            // on the server and GS is healthy, advance one budgeted batch via POST /sync-step.
            if (
              status.isStale &&
              !status.isSyncing &&
              !status.rateLimited &&
              !inCooldown &&
              Date.now() - lastSyncStepAt >= 2000
            ) {
              lastSyncStepAt = Date.now();
              const stepHeaders = await getAuthorizedHeaders(false);
              const stepRes = await fetch(
                `/api/departments/${encodeURIComponent(cleanId)}/sync-step`,
                {
                  method: 'POST',
                  credentials: 'same-origin',
                  headers: stepHeaders,
                }
              );
              if (
                stepRes.ok &&
                syncPollTokenRef.current === token &&
                activeDepartmentIdRef.current === cleanId
              ) {
                const stepData = (await stepRes.json()) as {
                  payload?: DepartmentDashboardPayload | null;
                  lastUpdatedAt?: string | null;
                  expiresAt?: number | null;
                  isStale?: boolean;
                  isSyncing?: boolean;
                  nextRetryAt?: number | null;
                  rateLimited?: boolean;
                };
                if (
                  stepData?.payload?.department &&
                  stepData?.payload?.aggregatedProfile
                ) {
                  const stepStale = Boolean(stepData.isStale);
                  const validStepExpires =
                    !stepStale &&
                    typeof stepData.expiresAt === 'number' &&
                    stepData.expiresAt > Date.now()
                      ? stepData.expiresAt
                      : undefined;
                  if (stepData.payload.lastUpdatedAt) {
                    lastSeenUpdatedAt = stepData.payload.lastUpdatedAt;
                  }
                  applyDepartmentPayload(stepData.payload, {
                    fromPopState: true,
                    expiresAt: validStepExpires,
                    skipClientCacheWrite: stepStale,
                    preserveViewState: true,
                  });
                }
                if (!stepData.isStale && !stepData.isSyncing) {
                  return;
                }
                if (
                  stepData.rateLimited ||
                  (stepData.nextRetryAt && stepData.nextRetryAt > Date.now())
                ) {
                  return;
                }
              }
            }
          } catch {
            // Ignore transient polling error
          }
        }
      })();
    },
    [applyDepartmentPayload]
  );

  useEffect(() => {
    const checkActiveDepartmentFreshness = () => {
      if (document.visibilityState !== 'visible') return;
      const cleanId = activeDepartmentIdRef.current;
      if (!cleanId) return;
      void (async () => {
        try {
          const statusRes = await fetch(
            `/api/departments/${encodeURIComponent(cleanId)}/sync-status`,
            { credentials: 'same-origin' }
          );
          if (!statusRes.ok) return;
          const status = (await statusRes.json()) as {
            lastUpdatedAt: string | null;
            isStale: boolean;
            isSyncing: boolean;
            nextRetryAt?: number | null;
          };
          const currentUpdatedAt = activeDepartmentUpdatedAtRef.current;
          const serverHasNewer =
            Boolean(status.lastUpdatedAt) &&
            status.lastUpdatedAt !== currentUpdatedAt;
          if (serverHasNewer) {
            const headers = await getAuthorizedHeaders(false);
            const res = await fetch(
              `/api/departments/${encodeURIComponent(cleanId)}`,
              { credentials: 'same-origin', headers }
            );
            if (!res.ok) return;
            const cacheStatus = (
              res.headers.get('X-ScholarLens-Cache') || ''
            ).toUpperCase();
            const expiresAtHeader = Number(
              res.headers.get('X-Cache-Expires-At') || ''
            );
            const data = (await res.json()) as DepartmentDashboardPayload;
            if (
              data?.department &&
              data?.aggregatedProfile &&
              activeDepartmentIdRef.current === cleanId
            ) {
              const isStaleResp =
                cacheStatus === 'STALE' ||
                cacheStatus === 'STALE-REVALIDATING' ||
                cacheStatus === 'STALE-HYDRATED';
              applyDepartmentPayload(data, {
                fromPopState: true,
                skipClientCacheWrite: isStaleResp,
                expiresAt:
                  !isStaleResp &&
                  Number.isFinite(expiresAtHeader) &&
                  expiresAtHeader > Date.now()
                    ? expiresAtHeader
                    : undefined,
                preserveViewState: true,
              });
            }
          }
          const inCooldown = Boolean(
            !status.isSyncing &&
              status.nextRetryAt &&
              status.nextRetryAt > Date.now()
          );
          if ((status.isStale || status.isSyncing) && !inCooldown) {
            pollDepartmentSyncUpdates(
              cleanId,
              status.lastUpdatedAt || currentUpdatedAt
            );
          }
        } catch {
          // Silent visibility refresh check
        }
      })();
    };
    document.addEventListener('visibilitychange', checkActiveDepartmentFreshness);
    const intervalId = window.setInterval(
      checkActiveDepartmentFreshness,
      5 * 60 * 1000
    );
    return () => {
      document.removeEventListener(
        'visibilitychange',
        checkActiveDepartmentFreshness
      );
      window.clearInterval(intervalId);
    };
  }, [applyDepartmentPayload, pollDepartmentSyncUpdates]);

  const fetchDepartmentFromServer = async (
    departmentId: string,
    forceRefresh: boolean = false,
    options?: { silent?: boolean; fromPopState?: boolean }
  ) => {
    const cleanId = departmentId.trim();
    if (!cleanId) return;

    setUrlError(null);

    if (!forceRefresh && !options?.silent) {
      const cachedMeta = clientDailyCache.getDepartmentWithMeta(
        cleanId,
        authUser?.uid || auth.currentUser?.uid || null
      );
      const cachedDepartment = cachedMeta?.data || null;
      const hasActiveAuth = Boolean(authUser || auth.currentUser);
      const needsPendingClaimSync = Boolean(
        cachedDepartment &&
          !cachedDepartment.isOwner &&
          hasActiveAuth &&
          cachedDepartment.department.ownerUid.startsWith('pending_')
      );
      if (cachedDepartment && !needsPendingClaimSync) {
        if (analyzeAbortRef.current) {
          analyzeAbortRef.current.abort();
          analyzeAbortRef.current = null;
        }
        setIsAnalyzing(false);
        setAnalyzingTarget(null);
        applyDepartmentPayload(cachedDepartment, {
          fromPopState: options?.fromPopState,
          skipClientCacheWrite: true,
        });
        if (!options?.fromPopState) {
          setActivePage('overview');
        }
        // Always run a silent background check against the server with zero loading delay
        // so progressive or newly completed Google Scholar updates swap in immediately.
        void (async () => {
          try {
            const headers = await getAuthorizedHeaders(false);
            const bgRes = await fetch(
              `/api/departments/${encodeURIComponent(cleanId)}`,
              { credentials: 'same-origin', headers }
            );
            if (!bgRes.ok) return;
            const bgCacheStatus = (
              bgRes.headers.get('X-ScholarLens-Cache') || ''
            ).toUpperCase();
            const isBgStale =
              bgCacheStatus === 'STALE' ||
              bgCacheStatus === 'STALE-REVALIDATING' ||
              bgCacheStatus === 'STALE-HYDRATED';
            const bgExpiresAt = Number(
              bgRes.headers.get('X-Cache-Expires-At') || ''
            );
            const bgData = (await bgRes.json()) as DepartmentDashboardPayload;
            if (!bgData?.department || !bgData?.aggregatedProfile) return;
            const validExpires =
              !isBgStale &&
              Number.isFinite(bgExpiresAt) &&
              bgExpiresAt > Date.now()
                ? bgExpiresAt
                : undefined;
            const serverIsNewer =
              bgData.lastUpdatedAt !== cachedDepartment.lastUpdatedAt ||
              bgData.isOwner !== cachedDepartment.isOwner ||
              bgData.metrics?.deduplicatedCitations !==
                cachedDepartment.metrics?.deduplicatedCitations ||
              bgData.metrics?.deduplicatedPublications !==
                cachedDepartment.metrics?.deduplicatedPublications;
            if (serverIsNewer && activeDepartmentIdRef.current === cleanId) {
              applyDepartmentPayload(bgData, {
                fromPopState: true,
                expiresAt: validExpires,
                skipClientCacheWrite: isBgStale,
                preserveViewState: true,
              });
            }
            if (isBgStale) {
              pollDepartmentSyncUpdates(cleanId, bgData.lastUpdatedAt);
            }
          } catch {
            // Silent background freshness check
          }
        })();
        return;
      }
    }

    if (!options?.silent && analyzeAbortRef.current) {
      analyzeAbortRef.current.abort();
    }
    const controller = new AbortController();
    let loaderTimer: ReturnType<typeof setTimeout> | null = null;
    if (!options?.silent) {
      analyzeAbortRef.current = controller;
      loaderTimer = setTimeout(() => {
        if (analyzeAbortRef.current === controller) {
          setIsAnalyzing(true);
          setAnalyzingTarget({
            scholarUserId: cleanId,
            label: undefined,
            isDepartment: true,
          });
        }
      }, 350);
    }

    try {
      const headers = await getAuthorizedHeaders(false);
      const url = `/api/departments/${encodeURIComponent(cleanId)}${
        forceRefresh ? '?refresh=1' : ''
      }`;
      const res = await fetch(url, {
        credentials: 'same-origin',
        headers,
        signal: controller.signal,
      });
      const cacheStatus = (
        res.headers.get('X-ScholarLens-Cache') || ''
      ).toUpperCase();
      const isStaleRevalidating =
        cacheStatus === 'STALE' ||
        cacheStatus === 'STALE-REVALIDATING' ||
        cacheStatus === 'STALE-HYDRATED';
      const expiresAtHeader = Number(res.headers.get('X-Cache-Expires-At') || '');
      const data = await res.json();
      if (!res.ok || !data.department) {
        setUrlError(
          data.error || 'Could not load department dashboard.'
        );
        return;
      }
      applyDepartmentPayload(data as DepartmentDashboardPayload, {
        fromPopState: options?.fromPopState,
        skipClientCacheWrite: isStaleRevalidating,
        expiresAt:
          !isStaleRevalidating &&
          Number.isFinite(expiresAtHeader) &&
          expiresAtHeader > Date.now()
            ? expiresAtHeader
            : undefined,
      });
      if (!options?.fromPopState) {
        setActivePage('overview');
      }
      if (isStaleRevalidating) {
        pollDepartmentSyncUpdates(
          cleanId,
          (data as DepartmentDashboardPayload).lastUpdatedAt
        );
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setUrlError('Network error while loading department dashboard.');
    } finally {
      if (loaderTimer) {
        clearTimeout(loaderTimer);
        loaderTimer = null;
      }
      if (!options?.silent && analyzeAbortRef.current === controller) {
        analyzeAbortRef.current = null;
        setIsAnalyzing(false);
        setAnalyzingTarget(null);
      }
    }
  };

  popStateHandlerRef.current = () => {
    const params = new URLSearchParams(window.location.search);
    const rawPage = params.get('page') as AppPage | null;
    const validPage: AppPage =
      rawPage &&
      [
        'overview',
        'charts',
        'map',
        'publications',
        'directories',
        'departments',
      ].includes(rawPage)
        ? rawPage
        : 'overview';
    setActivePage(validPage);

    const deptId = params.get('dept')?.trim() || '';
    const userId = params.get('user')?.trim() || '';

    if (deptId) {
      if (activeDepartment?.department.departmentId !== deptId) {
        void fetchDepartmentFromServer(deptId, false, { fromPopState: true });
      }
      return;
    }

    if (userId) {
      if (
        !activeProfile ||
        activeDepartment ||
        activeProfile.scholarUserId !== userId
      ) {
        void fetchProfileFromServer(userId, undefined, false, {
          fromPopState: true,
        });
      }
      return;
    }

    handleCancelProfileLoading();
    setActiveDepartment(null);
    setActiveProfile(null);
    setUrlError(null);
  };

  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const initialDept = urlParams.get('dept')?.trim() || '';
    const initialUser = urlParams.get('user')?.trim() || '';
    if (initialDept) {
      void fetchDepartmentFromServer(initialDept, false);
    } else if (initialUser) {
      void fetchProfileFromServer(initialUser, undefined, false);
    }
  }, []);

  useEffect(() => {
    if (!authUser?.uid || !activeDepartment) return;
    if (
      activeDepartment.department.ownerUid === authUser.uid &&
      !activeDepartment.isOwner
    ) {
      setActiveDepartment((prev) =>
        prev ? { ...prev, isOwner: true } : prev
      );
      return;
    }
    if (
      !activeDepartment.isOwner &&
      activeDepartment.department.ownerUid.startsWith('pending_')
    ) {
      void fetchDepartmentFromServer(
        activeDepartment.department.departmentId,
        false,
        { silent: true }
      );
    }
  }, [authUser?.uid, activeDepartment?.department.departmentId, activeDepartment?.department.ownerUid, activeDepartment?.isOwner]);

  const stats = useMemo(
    () =>
      activeProfile
        ? computeProfileStatistics(
            activeProfile.publications,
            activeProfile.homeCountry,
            new Date().getFullYear(),
            activeProfile.officialMetrics
          )
        : null,
    [activeProfile]
  );

  const universities = useMemo(
    () =>
      activeProfile
        ? aggregateUniversityCollaborations(
            activeProfile.publications,
            activeProfile
          )
        : [],
    [activeProfile]
  );

  const collaboratingUnis = useMemo(
    () => universities.filter((u) => !u.isHomeInstitution),
    [universities]
  );

  const coAuthors = useMemo(
    () =>
      activeProfile
        ? aggregateCoAuthors(activeProfile.publications, activeProfile.name)
        : [],
    [activeProfile]
  );

  const countries = useMemo(
    () =>
      activeProfile ? aggregateCountries(activeProfile.publications) : [],
    [activeProfile]
  );

  const journals = useMemo(
    () => (activeProfile ? aggregateJournals(activeProfile.publications) : []),
    [activeProfile]
  );

  const filteredPublications = useMemo(
    () =>
      activeProfile
        ? filterAndSortPublications(activeProfile.publications, filter)
        : [],
    [activeProfile, filter]
  );

  const defaultPartnerUniId = useMemo(() => {
    if (!activeProfile) return '';
    const partner = universities.find(
      (u) => u.universityId !== activeProfile.homeUniversityId
    );
    return partner ? partner.universityId : universities[0]?.universityId || '';
  }, [universities, activeProfile]);

  const [selectedGlobeUniId, setSelectedGlobeUniId] = useState<string>('');

  const currentGlobeUniId = useMemo(() => {
    if (universities.some((u) => u.universityId === selectedGlobeUniId)) {
      return selectedGlobeUniId;
    }
    return defaultPartnerUniId;
  }, [universities, selectedGlobeUniId, defaultPartnerUniId]);

  const executeExportTask = async (task: PendingExportTask) => {
    if (!activeProfile || !stats) return;
    if (task.type === 'pdf') {
      await generateResearcherPdfReport({
        profile: activeProfile,
        stats,
        universities,
        coAuthors,
        countries,
        journals,
        departmentFaculty: activeDepartment?.facultyAnalytics,
      });
      const safeName =
        activeProfile.name
          .trim()
          .replace(/[^a-zA-Z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '') || activeProfile.scholarUserId;
      await logExportToFirestore(
        activeProfile.name,
        'pdf',
        `${safeName}_ScholarLense.pdf`
      );
    } else {
      const ok = await exportChartSvgAsPng(
        task.chartId,
        task.title,
        `${activeProfile.name} (${activeProfile.affiliation})`,
        task.filename,
        task.darkTheme
      );
      if (ok) {
        await logExportToFirestore(activeProfile.name, 'png', task.filename);
      }
    }
  };

  // Restriction for exporting PDF/PNG dossiers (set to false for now per user request; change to true later to re-activate)
  const REQUIRE_AUTH_FOR_EXPORT = false;

  const handleRequestPdfReport = () => {
    const task: PendingExportTask = { type: 'pdf' };
    if (REQUIRE_AUTH_FOR_EXPORT && !authUser) {
      setPendingExport(task);
      setIsAuthModalOpen(true);
      return;
    }
    void executeExportTask(task);
  };

  const handleRequestChartPng = (
    chartId: string,
    title: string,
    filename: string,
    darkTheme: boolean = false
  ) => {
    const task: PendingExportTask = {
      type: 'png',
      chartId,
      title,
      filename,
      darkTheme,
    };
    if (REQUIRE_AUTH_FOR_EXPORT && !authUser) {
      setPendingExport(task);
      setIsAuthModalOpen(true);
      return;
    }
    void executeExportTask(task);
  };

  const handleAuthenticatedSuccess = (user: AuthenticatedResearcher) => {
    const parsedFromUrl = user.scholarUrl
      ? parseGoogleScholarInput(user.scholarUrl)
      : null;
    const normalizedUser: AuthenticatedResearcher = {
      ...user,
      scholarUserId:
        user.scholarUserId ||
        (parsedFromUrl?.valid && parsedFromUrl.userId
          ? parsedFromUrl.userId
          : undefined),
    };
    saveSessionUser(normalizedUser);
    setIsAuthModalOpen(false);
    setAuthExternalError(null);
    const shouldOpenOwnProfile = pendingOpenOwnProfileAfterAuth;
    setPendingOpenOwnProfileAfterAuth(false);

    if (pendingCreateDeptAfterAuth) {
      setPendingCreateDeptAfterAuth(false);
      setEditingDepartment(null);
      setIsDeptModalOpen(true);
      return;
    }

    if (activeDepartment && !shouldOpenOwnProfile) {
      void fetchDepartmentFromServer(
        activeDepartment.department.departmentId,
        false,
        { silent: true }
      );
    } else {
      const targetScholar =
        normalizedUser.scholarUserId || normalizedUser.scholarUrl;
      if (targetScholar) {
        const parsed = parseGoogleScholarInput(targetScholar);
        const queryId =
          parsed.valid && parsed.userId ? parsed.userId : targetScholar;
        if (activeProfile || activeDepartment || activePage !== 'overview') {
          pushNavHistory();
        }
        setActivePage('overview');
        void fetchProfileFromServer(queryId, undefined, false);
      }
    }

    if (pendingExport) {
      const task = pendingExport;
      setPendingExport(null);
      void executeExportTask(task);
    }
  };

  const handleOpenCreateDepartment = () => {
    setEditingDepartment(null);
    if (!authUser) {
      setPendingCreateDeptAfterAuth(true);
      setIsAuthModalOpen(true);
      return;
    }
    setIsDeptModalOpen(true);
  };

  const handleSignOut = async () => {
    if (authUser?.provider === 'google') {
      await firebaseSignOut(auth);
    }
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      });
    } catch {
      // Ignore network errors when clearing session cookie
    }
    saveSessionUser(null);
    if (activeDepartment) {
      setActiveDepartment((prev) => (prev ? { ...prev, isOwner: false } : null));
    }
  };

  const handleRemoveAccount = () => {
    try {
      void fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      });
    } catch {
      // Ignore
    }
    saveSessionUser(null);
    if (activeDepartment) {
      setActiveDepartment((prev) => (prev ? { ...prev, isOwner: false } : null));
    }
  };

  const pushNavHistory = () => {
    setNavHistory((prev) => [
      ...prev.slice(-24),
      { page: activePage, profile: activeProfile, department: activeDepartment },
    ]);
  };

  const returnToSearchHome = (options?: {
    skipHistory?: boolean;
    historyMode?: 'push' | 'replace';
  }) => {
    handleCancelProfileLoading();
    if (!options?.skipHistory) {
      setNavHistory([]);
    }
    setActiveDepartment(null);
    setActiveProfile(null);
    setUrlError(null);
    setScholarUrlInput('');
    setActivePage('overview');
    syncUrlParams('overview', null, null, options?.historyMode || 'push');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleGoBack = () => {
    if (isAnalyzing) {
      returnToSearchHome({
        skipHistory: true,
        historyMode: 'replace',
      });
      return;
    }
    if (navHistory.length === 0) {
      if (activeProfile || activeDepartment || activePage !== 'overview') {
        returnToSearchHome({
          skipHistory: true,
          historyMode: 'replace',
        });
      } else if (window.history.length > 1) {
        window.history.back();
      }
      return;
    }
    const prevEntry = navHistory[navHistory.length - 1];
    setNavHistory((prev) => prev.slice(0, -1));
    setActiveProfile(prevEntry.profile);
    setActiveDepartment(prevEntry.department);
    setActivePage(prevEntry.page);
    setUrlError(null);
    syncUrlParams(
      prevEntry.page,
      prevEntry.profile,
      prevEntry.department,
      'replace'
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAnalyzeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseGoogleScholarInput(scholarUrlInput);
    if (!parsed.valid || !parsed.userId) {
      setUrlError(
        parsed.error || 'Enter a valid Google Scholar profile link.'
      );
      return;
    }
    if (
      !activeProfile ||
      activeProfile.scholarUserId !== parsed.userId ||
      Boolean(activeDepartment)
    ) {
      pushNavHistory();
    }
    setActivePage('overview');
    await fetchProfileFromServer(parsed.userId, parsed.queryName);
  };

  const navigateToPage = (
    page: AppPage,
    options?: { skipHistory?: boolean }
  ) => {
    if (!options?.skipHistory && page !== activePage) {
      pushNavHistory();
    }
    setActivePage(page);
    syncUrlParams(page, activeProfile, activeDepartment, 'push');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleQuickFilterQuartile = (quartile: Quartile) => {
    setFilter((prev) => ({
      ...DEFAULT_FILTER_STATE,
      quartiles:
        prev.quartiles.length === 1 && prev.quartiles[0] === quartile
          ? []
          : [quartile],
    }));
    navigateToPage('publications');
  };

  const handleQuickFilterType = (pubType: PublicationType) => {
    setFilter((prev) => ({
      ...DEFAULT_FILTER_STATE,
      types:
        prev.types.length === 1 && prev.types[0] === pubType ? [] : [pubType],
    }));
    navigateToPage('publications');
  };

  const handleFilterByUniversity = (universityId: string) => {
    setFilter({
      ...DEFAULT_FILTER_STATE,
      universityId,
    });
    navigateToPage('publications');
  };

  const handleFilterByCoAuthor = (coAuthorName: string) => {
    setFilter({
      ...DEFAULT_FILTER_STATE,
      coAuthorName,
    });
    navigateToPage('publications');
  };

  const handleFilterByCountry = (country: string) => {
    setFilter({
      ...DEFAULT_FILTER_STATE,
      country,
    });
    navigateToPage('publications');
  };

  const handleFilterByVenue = (venue: string) => {
    setFilter({
      ...DEFAULT_FILTER_STATE,
      venue,
    });
    navigateToPage('publications');
  };

  const handleInspectUniversityOnGlobe = (universityId: string) => {
    setSelectedGlobeUniId(universityId);
    navigateToPage('map');
  };

  const handleOpenResearcherProfile = (
    authorName: string,
    scholarUserId?: string
  ) => {
    const cleanName = authorName.trim();
    const cleanId = scholarUserId?.trim() || '';
    if (!cleanName && !cleanId) return;
    setScholarUrlInput('');
    pushNavHistory();
    navigateToPage('overview', { skipHistory: true });
    if (cleanId) {
      const effectiveName =
        cleanName && cleanName !== cleanId ? cleanName : undefined;
      void fetchProfileFromServer(cleanId, effectiveName, false);
      return;
    }
    const parsed = parseGoogleScholarInput(cleanName);
    if (parsed.valid && parsed.userId) {
      const effectiveName =
        parsed.queryName && parsed.queryName !== parsed.userId
          ? parsed.queryName
          : undefined;
      void fetchProfileFromServer(parsed.userId, effectiveName, false);
    }
  };

  const handleOpenDepartmentDashboard = (departmentId: string) => {
    const cleanId = departmentId.trim();
    if (!cleanId) return;
    pushNavHistory();
    void fetchDepartmentFromServer(cleanId, false);
  };

  const userInitials = authUser
    ? String(authUser.name || 'Researcher')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w[0] || '')
        .join('')
        .toUpperCase()
        .slice(0, 2)
    : '';

  const isProfileAnalyticsView = activePage !== 'departments';
  const isOnHomeSearch =
    !isAnalyzing &&
    !activeProfile &&
    !activeDepartment &&
    activePage === 'overview';
  const canGoBack = !isOnHomeSearch;
  const hasActiveDashboard = Boolean(activeProfile || activeDepartment || isAnalyzing);
  const signedInScholarId = useMemo(() => {
    if (!authUser) return '';
    if (authUser.scholarUserId) return authUser.scholarUserId;
    if (authUser.scholarUrl) {
      const parsed = parseGoogleScholarInput(authUser.scholarUrl);
      if (parsed.valid && parsed.userId) return parsed.userId;
    }
    return '';
  }, [authUser]);
  const isViewingOwnSignedInProfile = Boolean(
    signedInScholarId &&
      activeProfile &&
      !activeDepartment &&
      activeProfile.scholarUserId === signedInScholarId &&
      activePage !== 'departments'
  );

  return (
    <div
      className={`min-h-screen flex flex-col bg-transparent text-[#0B1120] ${
        activePage === 'departments'
          ? 'h-[100dvh] overflow-hidden pb-20'
          : activePage === 'directories' ||
              activePage === 'map' ||
              activePage === 'publications' ||
              activePage === 'charts'
            ? 'pb-24 lg:h-screen lg:overflow-hidden lg:pb-16'
            : 'pb-24 lg:pb-24'
      }`}
    >
      {/* Top Bar: Brand Logo and Right Actions */}
      <header className="sticky top-0 z-40 bg-[#F9F8F4]/92 backdrop-blur-md border-b border-[#E7E5DD] px-4 sm:px-6 py-3 shrink-0">
        <div className="max-w-[1760px] mx-auto flex items-center justify-between gap-4">
          {/* Left: Brand Logo */}
          <div className="flex items-center min-w-0 shrink-0">
            <button
              type="button"
              onClick={() => returnToSearchHome()}
              data-testid="brand-logo-button"
              title="ScholarLens Home"
              className="inline-flex items-center gap-2.5 text-lg font-bold tracking-tight text-[#0B1120] whitespace-nowrap shrink-0 font-display cursor-pointer group"
            >
              <span className="w-8 h-8 rounded-lg bg-[#0B1120] flex items-center justify-center shadow-xs group-hover:bg-[#1E3A8A] transition-colors duration-200 shrink-0 ring-1 ring-inset ring-white/10">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                  className="w-4.5 h-4.5 text-white"
                  aria-hidden="true"
                >
                  <circle
                    cx="10.5"
                    cy="10.5"
                    r="6.5"
                    stroke="currentColor"
                    strokeWidth="2.1"
                  />
                  <path
                    d="M15.5 15.5L20.5 20.5"
                    stroke="currentColor"
                    strokeWidth="2.3"
                    strokeLinecap="round"
                  />
                  <path
                    d="M8 12.5V10.5M10.5 12.5V8.3M13 12.5V9.5"
                    stroke="#60A5FA"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              <span className="tracking-[-0.02em]">
                Scholar<span className="text-[#1E3A8A]">Lens</span>
              </span>
            </button>
          </div>

          {/* Right: New Search Action + User Account Badge / Sign In */}
          <div className="flex items-center gap-2.5 shrink-0">
            {hasActiveDashboard && (
              <button
                type="button"
                onClick={() => returnToSearchHome()}
                data-testid="header-new-search-button"
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Search className="w-3.5 h-3.5 shrink-0" />
                <span>New Search</span>
              </button>
            )}
            {authUser ? (
              <button
                type="button"
                onClick={() => setIsProfileModalOpen(true)}
                data-testid="corner-profile-button"
                aria-label="Open profile settings"
                title="Profile Settings"
                className="flex items-center gap-2 pl-1.5 pr-3 py-1 bg-white hover:bg-[#F3F1EB] border border-[#E7E5DD] rounded-full transition-colors cursor-pointer"
              >
                {(() => {
                  const authUserAvatarUrl =
                    (authUser.photoURL && authUser.photoURL.trim()) ||
                    (activeProfile &&
                      ((authUser.scholarUserId &&
                        activeProfile.scholarUserId === authUser.scholarUserId) ||
                        activeProfile.name.trim().toLowerCase() ===
                          authUser.name.trim().toLowerCase()) &&
                      activeProfile.avatarUrl
                        ? activeProfile.avatarUrl
                        : '') ||
                    (authUser.scholarUserId || authUser.name
                      ? `/api/scholar/avatar?userId=${encodeURIComponent(
                          authUser.scholarUserId || ''
                        )}&name=${encodeURIComponent(authUser.name || '')}${
                          authUser.orcidId
                            ? `&orcid=${encodeURIComponent(authUser.orcidId)}`
                            : ''
                        }`
                      : '');
                  return (
                    <div className="relative w-7 h-7 shrink-0">
                      <div className="w-full h-full rounded-full bg-[#0B1120] text-white text-xs font-bold flex items-center justify-center overflow-hidden">
                        {authUserAvatarUrl ? (
                          <img
                            src={authUserAvatarUrl}
                            alt={authUser.name}
                            className="w-full h-full object-cover"
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              (e.currentTarget as HTMLElement).style.display = 'none';
                            }}
                          />
                        ) : null}
                        <span
                          className={
                            authUserAvatarUrl
                              ? 'absolute inset-0 flex items-center justify-center -z-10'
                              : ''
                          }
                        >
                          {userInitials || <User className="w-3.5 h-3.5" />}
                        </span>
                      </div>
                      {authUser.orcidId && (
                        <span
                          title={`Verified ORCID: ${authUser.orcidId}`}
                          className="absolute -bottom-1 -right-1 w-3.5 h-3.5 bg-[#A6CE39] text-[#283800] rounded-full border border-white text-[8px] font-black flex items-center justify-center leading-none shadow-xs z-10 pointer-events-none"
                        >
                          iD
                        </span>
                      )}
                    </div>
                  );
                })()}
                <div className="flex flex-col text-left">
                  <span
                    data-testid="authenticated-user-badge"
                    className="text-xs font-semibold text-[#0B1120] max-w-[110px] sm:max-w-[140px] truncate"
                  >
                    {authUser.name}
                  </span>
                  {authUser.orcidId && (
                    <span className="text-[9px] font-mono text-[#0F766E] font-semibold leading-none">
                      {authUser.orcidId}
                    </span>
                  )}
                </div>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setPendingExport(null);
                  setIsAuthModalOpen(true);
                }}
                data-testid="corner-login-button"
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-[#0B1120] hover:bg-[#1E293B] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
              >
                <User className="w-3.5 h-3.5" />
                <span>Sign In</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Centered Multi-Page Workspace */}
      <div
        className={`flex-1 w-[94%] sm:w-[90%] md:w-[84%] max-w-[1380px] mx-auto ${
          activePage === 'departments'
            ? 'py-3 sm:py-4 flex flex-col min-h-0 overflow-hidden'
            : activePage === 'directories' ||
                activePage === 'map' ||
                activePage === 'publications' ||
                activePage === 'charts'
              ? 'py-3 sm:py-4 lg:flex lg:flex-col lg:min-h-0 lg:overflow-hidden'
              : 'py-6 sm:py-8'
        }`}
      >
        <main
          className={`relative w-full ${
            activePage === 'departments'
              ? 'flex-1 min-h-0 flex flex-col'
              : activePage === 'directories' ||
                  activePage === 'map' ||
                  activePage === 'publications' ||
                  activePage === 'charts'
                ? 'lg:flex-1 lg:min-h-0 lg:flex lg:flex-col gap-3.5'
                : isOnHomeSearch
                  ? ''
                  : 'space-y-6'
          }`}
        >
          {/* Contextual Back Bar (shown outside Home Search & Departments when Navigator isn't already hosting Back) */}
          {canGoBack &&
            activePage !== 'departments' &&
            !(!isAnalyzing && activeProfile && isProfileAnalyticsView) && (
            <div className="shrink-0 flex items-center justify-start">
              <button
                type="button"
                onClick={handleGoBack}
                data-testid="header-back-button"
                aria-label="Go back"
                title="Back"
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white hover:bg-[#F3F1EB] text-slate-700 hover:text-[#0B1120] border border-[#E7E5DD] hover:border-[#D6D3C7] text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                <span>Back</span>
              </button>
            </div>
          )}

          {/* Profile Analytics Navigator Strip (open hairline tab bar, zero floating boxes) */}
          {!isAnalyzing && activeProfile && isProfileAnalyticsView && (
            <div className="shrink-0 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E7E5DD]">
                <button
                  type="button"
                  onClick={handleGoBack}
                  data-testid="header-back-button"
                  aria-label="Go back"
                  title="Back"
                  className="inline-flex items-center gap-1.5 py-2.5 text-xs font-medium text-slate-500 hover:text-[#0B1120] transition-colors cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                  <span>Back</span>
                </button>

                <div className="overflow-x-auto flex-1 flex justify-start sm:justify-center">
                  <nav
                    data-testid="profile-navigator-panel"
                    aria-label="Profile Analytics Navigation"
                    className="inline-flex items-center gap-1 sm:gap-5 shrink-0"
                  >
                    {PAGE_METADATA.map((item) => {
                      const Icon = item.icon;
                      const isActive = activePage === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => navigateToPage(item.id)}
                          aria-current={isActive ? 'page' : undefined}
                          className={`relative inline-flex items-center gap-1.5 px-2.5 sm:px-1 py-2.5 text-xs transition-colors whitespace-nowrap cursor-pointer ${
                            isActive
                              ? 'text-[#0B1120] font-semibold'
                              : 'text-slate-500 hover:text-[#0B1120] font-medium'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span>{item.shortLabel}</span>
                          {isActive && (
                            <span
                              aria-hidden="true"
                              className="absolute inset-x-0 -bottom-px h-[2px] bg-[#0B1120] rounded-full"
                            />
                          )}
                        </button>
                      );
                    })}
                  </nav>
                </div>

                <button
                  type="button"
                  disabled={!activeProfile}
                  onClick={handleRequestPdfReport}
                  className="inline-flex items-center gap-1.5 py-2.5 text-xs font-semibold text-[#1E3A8A] hover:text-[#0B1120] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  {authUser || !REQUIRE_AUTH_FOR_EXPORT ? (
                    <FileDown className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>PDF Report</span>
                </button>
              </div>

              {urlError && (
                <div
                  role="alert"
                  className="max-w-2xl mx-auto flex items-center gap-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                  <span>{urlError}</span>
                </div>
              )}
            </div>
          )}

          {/* Open Editorial Masthead (when a profile or department is loaded on overview) */}
          {!isAnalyzing && activeProfile && activePage === 'overview' && (
            <section
              aria-label={
                activeDepartment
                  ? 'University Department Profile Header'
                  : 'Google Scholar Profile Header'
              }
              className="surface-card rounded-2xl p-5 sm:p-6"
            >
              {activeDepartment ? (
                <div className="flex flex-col sm:flex-row items-center sm:items-center text-center sm:text-left gap-5 sm:gap-6 min-w-0">
                  <div
                    className={`w-20 h-20 sm:w-24 sm:h-24 rounded-2xl flex items-center justify-center shrink-0 overflow-hidden ${
                      activeDepartment.department.logoUrl
                        ? 'bg-white border border-[#E7E5DD] p-1.5'
                        : 'bg-[#0B1120] text-white'
                    }`}
                  >
                    {activeDepartment.department.logoUrl ? (
                      <img
                        src={activeDepartment.department.logoUrl}
                        alt={`${activeDepartment.department.departmentName} logo`}
                        data-testid="active-department-logo"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <Building2 className="w-9 h-9" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h1
                          data-testid="active-department-name"
                          className="font-display text-2xl sm:text-3xl font-bold text-[#0B1120] tracking-[-0.025em] leading-tight break-words"
                        >
                          {activeDepartment.department.departmentName}
                        </h1>
                        <div className="text-sm text-slate-600 font-medium break-words mt-1 leading-snug">
                          {activeDepartment.department.universityName}
                          {[
                            activeDepartment.department.city,
                            activeDepartment.department.country,
                          ]
                            .filter(Boolean)
                            .join(', ')
                            ? ` · ${[
                                activeDepartment.department.city,
                                activeDepartment.department.country,
                              ]
                                .filter(Boolean)
                                .join(', ')}`
                            : ''}
                        </div>
                      </div>
                      {activeDepartment.isOwner && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingDepartment(activeDepartment.department);
                            setIsDeptModalOpen(true);
                          }}
                          data-testid="edit-department-btn"
                          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0B1120] bg-[#F3F1EB] hover:bg-[#E7E5DD] border border-[#E7E5DD] rounded-lg transition-colors cursor-pointer shrink-0 self-center sm:self-start"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit Department</span>
                        </button>
                      )}
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-center sm:justify-start gap-2.5 text-xs">
                      <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-[#F9F8F4] border border-[#E7E5DD] font-mono font-semibold text-[#0B1120] tabular-nums">
                        {activeDepartment.metrics.facultyCount}{' '}
                        {activeDepartment.metrics.facultyCount === 1
                          ? 'faculty member'
                          : 'faculty members'}
                      </span>
                      {activeDepartment.department.website && (
                        <a
                          href={activeDepartment.department.website}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#DBEAFE] border border-[#C7D8F8] transition-colors"
                        >
                          <span>Official Website</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row items-center sm:items-center text-center sm:text-left gap-5 sm:gap-6 min-w-0">
                  <ScholarProfileAvatar
                    scholarUserId={activeProfile.scholarUserId}
                    name={activeProfile.name}
                    orcid={activeProfile.orcid}
                    university={activeProfile.homeUniversity}
                    avatarUrl={
                      activeProfile.avatarUrl?.startsWith('data:image/')
                        ? activeProfile.avatarUrl
                        : authUser?.scholarUserId &&
                          authUser.scholarUserId === activeProfile.scholarUserId &&
                          authUser.photoURL?.trim()
                        ? authUser.photoURL.trim()
                        : activeProfile.avatarUrl
                    }
                    className="w-24 h-24 sm:w-[116px] sm:h-[116px]"
                  />
                  <div className="min-w-0 flex-1">
                    <h1
                      data-testid="active-researcher-name"
                      className="font-display text-2xl sm:text-3xl font-bold text-[#0B1120] tracking-[-0.025em] leading-tight break-words"
                    >
                      {activeProfile.name}
                    </h1>
                    <div className="text-sm text-slate-600 font-medium break-words mt-1 leading-snug max-w-3xl">
                      {activeProfile.affiliation}
                    </div>
                    {activeProfile.fields && activeProfile.fields.length > 0 && (
                      <div
                        data-testid="active-researcher-fields"
                        aria-label="Research Areas"
                        className="mt-2 flex flex-wrap items-center justify-center sm:justify-start gap-1.5 max-w-3xl"
                      >
                        {activeProfile.fields.map((field) => (
                          <span
                            key={field}
                            className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-medium text-slate-600 bg-[#F9F8F4] border border-[#E7E5DD]"
                          >
                            {field}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="mt-3 flex flex-wrap items-center justify-center sm:justify-start gap-3 text-xs text-slate-500">
                      <a
                        href={activeProfile.scholarUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold text-[#1E3A8A] bg-[#EFF4FF]/70 hover:bg-[#DBEAFE] border border-[#C7D8F8] transition-colors"
                      >
                        <span>Google Scholar Profile</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    </div>
                    {activeProfileIsEstimate && activeProfile.scholarUserId && (
                      <div className="mt-3 inline-flex flex-wrap items-center justify-center sm:justify-start gap-2.5 px-3 py-2 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] text-xs text-[#92400E]">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          Google Scholar temporarily limited live syncing. Showing estimated data until the live profile responds.
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            fetchProfileFromServer(
                              activeProfile.scholarUserId,
                              activeProfile.name,
                              true
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-[#FCD34D] text-[#92400E] font-semibold hover:bg-[#FEF3C7] transition-colors cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>Retry live sync</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Researcher Landing Page (when no profile or department is loaded yet) */}
          {!isAnalyzing && !activeProfile && isProfileAnalyticsView && (
            <ResearcherLandingSection
              scholarUrlInput={scholarUrlInput}
              onScholarUrlInputChange={setScholarUrlInput}
              isAnalyzing={isAnalyzing}
              urlError={urlError}
              onClearUrlError={() => setUrlError(null)}
              onAnalyzeSubmit={handleAnalyzeSubmit}
              onOpenResearcher={handleOpenResearcherProfile}
              ownScholarUserId={signedInScholarId || undefined}
              ownScholarName={authUser?.name || undefined}
            />
          )}

          {/* Full-Screen Antigravity Chromatic Loading Visualization (Researcher & Department) */}
          {isAnalyzing && (
            <ScholarProfileLoadingVisualizer
              targetLabel={analyzingTarget?.label}
              scholarUserId={analyzingTarget?.scholarUserId}
              isDepartment={Boolean(analyzingTarget?.isDepartment)}
              onCancel={handleCancelProfileLoading}
            />
          )}

          {/* PAGE 1: OVERVIEW */}
          {!isAnalyzing && activeProfile && stats && activePage === 'overview' && (
            <div className="space-y-6">
              <OverviewMetricsSection
                stats={stats}
                universitiesCount={
                  activeDepartment
                    ? collaboratingUnis.length
                    : universities.length
                }
                countriesCount={countries.length}
                isDepartment={Boolean(activeDepartment)}
                onFilterQuartile={handleQuickFilterQuartile}
                onFilterType={handleQuickFilterType}
              />

              {/* Row 3: Global Collaboration Map */}
              <FlatWorldCollaborationMap
                profile={activeProfile}
                universities={universities}
                onSelectUniversity={handleInspectUniversityOnGlobe}
              />

              {/* Department Faculty Roster & Live Management Panel */}
              {activeDepartment && (
                <DepartmentFacultyPanel
                  dashboard={activeDepartment}
                  onDepartmentUpdated={(payload) => {
                    clientDailyCache.invalidateDepartmentList();
                    applyDepartmentPayload(payload, { preserveViewState: true });
                  }}
                  onDepartmentDeleted={() => {
                    clientDailyCache.invalidateDepartment(
                      activeDepartment.department.departmentId
                    );
                    clientDailyCache.invalidateDepartmentList();
                    setActiveDepartment(null);
                    setActiveProfile(null);
                    navigateToPage('departments');
                  }}
                  onInspectFacultyProfile={handleOpenResearcherProfile}
                  onRequireSignIn={() => {
                    setPendingExport(null);
                    setIsAuthModalOpen(true);
                  }}
                />
              )}

              {/* Quick Section Navigation Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <button
                  type="button"
                  onClick={() => navigateToPage('charts')}
                  className="surface-card-interactive rounded-xl p-4 flex items-center justify-between gap-3 text-left group cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-lg bg-[#EFF4FF] text-[#1E3A8A] flex items-center justify-center shrink-0">
                      <BarChart3 className="w-4 h-4" />
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-[#0B1120] group-hover:text-[#1E3A8A] transition-colors truncate">
                      Bibliometric Analytics
                    </span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#1E3A8A] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() => navigateToPage('map')}
                  className="surface-card-interactive rounded-xl p-4 flex items-center justify-between gap-3 text-left group cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-lg bg-[#ECFDF5] text-[#0F766E] flex items-center justify-center shrink-0">
                      <Globe2 className="w-4 h-4" />
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-[#0B1120] group-hover:text-[#1E3A8A] transition-colors truncate">
                      Collaboration Network
                    </span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#1E3A8A] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() => navigateToPage('publications')}
                  className="surface-card-interactive rounded-xl p-4 flex items-center justify-between gap-3 text-left group cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-lg bg-[#EEF2FF] text-[#4338CA] flex items-center justify-center shrink-0">
                      <BookOpen className="w-4 h-4" />
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-[#0B1120] group-hover:text-[#1E3A8A] transition-colors truncate">
                      Publication Portfolio
                    </span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#1E3A8A] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() => navigateToPage('directories')}
                  className="surface-card-interactive rounded-xl p-4 flex items-center justify-between gap-3 text-left group cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-lg bg-[#FEF3C7] text-[#B45309] flex items-center justify-center shrink-0">
                      <Users className="w-4 h-4" />
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-[#0B1120] group-hover:text-[#1E3A8A] transition-colors truncate">
                      Institutional Registry
                    </span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#1E3A8A] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>
              </div>

              {/* Two-Column Summary Cards: Leading Partner Institutions & Most Cited Publications */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {(() => {
                  const overviewInstitutions = activeDepartment
                    ? collaboratingUnis
                    : universities;
                  return (
                    <div className="surface-card rounded-2xl p-5 sm:p-6">
                      <div className="flex items-center justify-between pb-3.5 border-b border-[#EAEFF6]">
                        <h3 className="font-display text-[15px] font-semibold text-[#0B1120] tracking-[-0.015em]">
                          Leading Collaborating Institutions{' '}
                          <span className="font-mono text-xs font-normal text-slate-400 tabular-nums">
                            ({overviewInstitutions.length})
                          </span>
                        </h3>
                        <button
                          type="button"
                          onClick={() => navigateToPage('map')}
                          className="text-xs font-semibold text-[#1E3A8A] hover:text-[#0B1120] cursor-pointer transition-colors"
                        >
                          Network Map →
                        </button>
                      </div>
                      <div className="divide-y divide-[#EAEFF6]">
                        {overviewInstitutions.length === 0 ? (
                          <div className="py-6 text-xs text-slate-500">
                            No external collaborating institutions indexed yet.
                          </div>
                        ) : (
                          overviewInstitutions.slice(0, 5).map((uni, idx) => (
                            <div
                              key={`${uni.universityId}-${idx}`}
                              className="py-3.5 flex items-center justify-between gap-3"
                            >
                              <div className="min-w-0 flex-1 pr-2">
                                <div className="text-xs font-semibold text-[#0B1120] truncate flex items-center gap-2">
                                  <span className="truncate">
                                    {uni.universityName}
                                  </span>
                                  {!activeDepartment && uni.isHomeInstitution && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#B45309] text-[10px] font-semibold shrink-0">
                                      Home
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 truncate mt-0.5">
                                  {uni.city}, {uni.country} ·{' '}
                                  {uni.coAuthors.length}{' '}
                                  {activeDepartment
                                    ? uni.coAuthors.length === 1
                                      ? 'collaborator'
                                      : 'collaborators'
                                    : uni.coAuthors.length === 1
                                    ? 'co-author'
                                    : 'co-authors'}
                                </div>
                              </div>
                              <div className="flex items-center gap-3 shrink-0">
                                <span className="text-xs font-mono font-semibold text-[#0B1120] tabular-nums whitespace-nowrap">
                                  {uni.paperCount}{' '}
                                  {uni.paperCount === 1 ? 'paper' : 'papers'}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleInspectUniversityOnGlobe(
                                      uni.universityId
                                    )
                                  }
                                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#DBEAFE] cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                                >
                                  Locate
                                </button>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  );
                })()}

                <div className="surface-card rounded-2xl p-5 sm:p-6">
                  <div className="flex items-center justify-between pb-3.5 border-b border-[#EAEFF6]">
                    <h3 className="font-display text-[15px] font-semibold text-[#0B1120] tracking-[-0.015em]">
                      Most Cited Publications
                    </h3>
                    <button
                      type="button"
                      onClick={() => navigateToPage('publications')}
                      className="text-xs font-semibold text-[#1E3A8A] hover:text-[#0B1120] cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                    >
                      Full Portfolio ({stats.totalPapers}) →
                    </button>
                  </div>
                  <div className="divide-y divide-[#EAEFF6]">
                    {activeProfile.publications.slice(0, 5).map((pub) => {
                      const cat = getPublicationPortfolioCategory(pub);
                      return (
                        <div
                          key={pub.id}
                          className="py-3.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0 flex-1 pr-3 overflow-hidden">
                            <a
                              href={getPublicationUrl(pub)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-xs font-semibold text-[#0B1120] hover:text-[#1E3A8A] hover:underline flex items-center gap-1.5 w-full min-w-0 group"
                            >
                              <span className="block truncate flex-1 min-w-0">
                                {pub.title}
                              </span>
                              <ExternalLink className="w-3 h-3 shrink-0 text-slate-400 group-hover:text-[#1E3A8A]" />
                            </a>
                            <div className="text-[11px] text-slate-500 truncate mt-0.5">
                              {pub.venue}
                              {pub.year > 0 ? ` · ${pub.year}` : ''} ·{' '}
                              <span className="font-semibold text-slate-700">
                                {cat === 'Non-Indexed' ? 'Others' : cat}
                              </span>
                            </div>
                          </div>
                          <div className="shrink-0 text-right">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#F3F1EB] text-xs font-mono font-semibold text-[#0B1120] tabular-nums whitespace-nowrap">
                              {pub.citations.toLocaleString()}{' '}
                              <span className="font-sans font-normal text-slate-500 ml-1">
                                {pub.citations === 1 ? 'cite' : 'cites'}
                              </span>
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* PAGE 2: CHARTS (Kept mounted offscreen so PDF report can serialize chart SVGs from any tab) */}
          {activeProfile && stats && (
            <div
              className={
                !isAnalyzing && activePage === 'charts'
                  ? 'lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:pr-1 pb-2'
                  : 'fixed -left-[9999px] -top-[9999px] pointer-events-none opacity-0 select-none'
              }
            >
              <PortfolioBreakdownSection
                stats={stats}
                countries={countries}
                journals={journals}
                coAuthors={coAuthors}
                isDepartment={Boolean(activeDepartment)}
                departmentFaculty={activeDepartment?.facultyAnalytics}
                onQuickFilterQuartile={handleQuickFilterQuartile}
                onQuickFilterType={handleQuickFilterType}
                onExportChartPng={handleRequestChartPng}
                onSelectResearcher={handleOpenResearcherProfile}
              />
            </div>
          )}

          {/* PAGE 3: WORLD COLLABORATION MAP (Kept mounted offscreen so PDF report can serialize flat map from any tab) */}
          {activeProfile && stats && (
            <div
              className={
                !isAnalyzing && activePage === 'map'
                  ? 'lg:flex-1 lg:min-h-0 lg:flex lg:flex-col'
                  : 'fixed -left-[9999px] -top-[9999px] pointer-events-none opacity-0 select-none'
              }
            >
              <GlobeCollaborationMap
                profile={activeProfile}
                universities={universities}
                selectedUniversityId={currentGlobeUniId}
                isDepartment={Boolean(activeDepartment)}
                onSelectUniversity={setSelectedGlobeUniId}
                onFilterByUniversity={handleFilterByUniversity}
                onFilterByCoAuthor={handleFilterByCoAuthor}
                onExportChartPng={handleRequestChartPng}
                onSelectResearcher={handleOpenResearcherProfile}
              />
            </div>
          )}

          {/* PAGE 4: PUBLICATIONS EXPLORER */}
          {!isAnalyzing && activeProfile && stats && activePage === 'publications' && (
            <div className="lg:flex-1 lg:min-h-0 lg:flex lg:flex-col">
              <PublicationsExplorer
                allPublications={activeProfile.publications}
                filteredPublications={filteredPublications}
                filter={filter}
                onChangeFilter={setFilter}
                universities={universities}
                coAuthors={coAuthors}
                countries={countries}
                isDepartment={Boolean(activeDepartment)}
                onInspectUniversityOnGlobe={handleInspectUniversityOnGlobe}
                onSelectResearcher={handleOpenResearcherProfile}
              />
            </div>
          )}

          {/* PAGE 5: COLLABORATION DIRECTORIES */}
          {!isAnalyzing && activeProfile && stats && activePage === 'directories' && (
            <div className="lg:flex-1 lg:min-h-0 lg:flex lg:flex-col">
              <ResearchDirectoriesSection
                profile={activeProfile}
                coAuthors={coAuthors}
                universities={universities}
                countries={countries}
                journals={journals}
                isDepartment={Boolean(activeDepartment)}
                facultyAnalytics={activeDepartment?.facultyAnalytics}
                onFilterByCoAuthor={handleFilterByCoAuthor}
                onFilterByUniversity={handleFilterByUniversity}
                onFilterByCountry={handleFilterByCountry}
                onFilterByVenue={handleFilterByVenue}
                onInspectUniversityOnGlobe={handleInspectUniversityOnGlobe}
                onSelectResearcher={handleOpenResearcherProfile}
              />
            </div>
          )}

          {/* PAGE 6: UNIVERSITY DEPARTMENTS DIRECTORY */}
          {!isAnalyzing && activePage === 'departments' && (
            <>
              {urlError && (
                <div className="max-w-5xl mx-auto mb-4 flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                  <span>{urlError}</span>
                  <button
                    type="button"
                    onClick={() => setUrlError(null)}
                    className="text-xs font-semibold underline cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              )}
              <DepartmentDirectorySection
                onSelectDepartment={handleOpenDepartmentDashboard}
                onCreateDepartment={handleOpenCreateDepartment}
              />
            </>
          )}
        </main>
      </div>

      {/* Persistent Obsidian Glass Bottom Navigation Dock */}
      <div className="fixed bottom-4 inset-x-0 z-40 flex justify-center px-3 pointer-events-none">
        <nav
          aria-label="Primary Workspace Navigation"
          data-testid="bottom-navigation-bar"
          className="pointer-events-auto inline-flex items-center gap-1 bg-[#0B1120]/95 backdrop-blur-md border border-white/10 p-1.5 rounded-2xl shadow-2xl shadow-slate-950/30"
        >
          <button
            type="button"
            onClick={() => returnToSearchHome()}
            data-testid="bottom-nav-researcher"
            aria-current={
              activePage !== 'departments' &&
              !activeDepartment &&
              !isViewingOwnSignedInProfile
                ? 'page'
                : undefined
            }
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
              activePage !== 'departments' &&
              !activeDepartment &&
              !isViewingOwnSignedInProfile
                ? 'bg-white text-[#0B1120] font-semibold shadow-sm'
                : 'text-slate-300 hover:text-white hover:bg-white/10'
            }`}
          >
            <Search className="w-3.5 h-3.5 shrink-0" />
            <span>Researcher</span>
          </button>

          <button
            type="button"
            onClick={() => navigateToPage('departments')}
            data-testid="bottom-nav-departments"
            aria-current={
              activePage === 'departments' || Boolean(activeDepartment)
                ? 'page'
                : undefined
            }
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
              activePage === 'departments' || Boolean(activeDepartment)
                ? 'bg-white text-[#0B1120] font-semibold shadow-sm'
                : 'text-slate-300 hover:text-white hover:bg-white/10'
            }`}
          >
            <Building2 className="w-3.5 h-3.5 shrink-0" />
            <span>Departments</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (authUser) {
                const targetScholar =
                  signedInScholarId ||
                  authUser.scholarUrl ||
                  '';
                if (targetScholar) {
                  const parsed = parseGoogleScholarInput(targetScholar);
                  const queryId =
                    parsed?.valid && parsed.userId ? parsed.userId : targetScholar;

                  if (
                    activePage !== 'overview' ||
                    Boolean(activeDepartment) ||
                    activeProfile?.scholarUserId !== queryId
                  ) {
                    if (activeProfile || activeDepartment || activePage !== 'overview') {
                      pushNavHistory();
                    }
                    setActivePage('overview');
                  }
                  void fetchProfileFromServer(queryId, undefined, false);
                  return;
                }
                setIsProfileModalOpen(true);
                return;
              }

              setPendingExport(null);
              setPendingCreateDeptAfterAuth(false);
              setPendingOpenOwnProfileAfterAuth(true);
              setIsAuthModalOpen(true);
            }}
            data-testid="bottom-nav-profile"
            aria-current={isViewingOwnSignedInProfile ? 'page' : undefined}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
              isViewingOwnSignedInProfile
                ? 'bg-white text-[#0B1120] font-semibold shadow-sm'
                : 'text-slate-300 hover:text-white hover:bg-white/10'
            }`}
          >
            <User className="w-3.5 h-3.5 shrink-0" />
            <span>Profile</span>
          </button>
        </nav>
      </div>

      {/* Authentication Modal (Google Sign-In & Email Verification Code) */}
      <AuthGateModal
        isOpen={isAuthModalOpen}
        externalError={authExternalError}
        defaultScholarUrl={
          authUser?.scholarUrl ||
          (authUser?.scholarUserId
            ? `https://scholar.google.com/citations?user=${authUser.scholarUserId}`
            : '')
        }
        pendingActionLabel={
          pendingExport?.type === 'pdf'
            ? 'Full Profile PDF Report'
            : pendingExport?.type === 'png'
            ? `PNG Chart (${pendingExport.title})`
            : null
        }
        onClose={() => {
          setIsAuthModalOpen(false);
          setAuthExternalError(null);
          setPendingExport(null);
          setPendingCreateDeptAfterAuth(false);
          setPendingOpenOwnProfileAfterAuth(false);
        }}
        onAuthenticated={handleAuthenticatedSuccess}
      />

      {/* Department Creation / Edit Modal */}
      <CreateDepartmentModal
        isOpen={isDeptModalOpen}
        existingDepartment={editingDepartment}
        onClose={() => {
          setIsDeptModalOpen(false);
          setEditingDepartment(null);
        }}
        onDepartmentSaved={(payload) => {
          clientDailyCache.invalidateDepartmentList();
          applyDepartmentPayload(payload);
          setActivePage('overview');
        }}
        onRequireSignIn={() => {
          setIsDeptModalOpen(false);
          setPendingCreateDeptAfterAuth(true);
          setIsAuthModalOpen(true);
        }}
      />

      {/* Profile Settings Modal */}
      <UserProfileModal
        isOpen={isProfileModalOpen}
        user={authUser}
        onClose={() => setIsProfileModalOpen(false)}
        onUpdateUser={(updated) => {
          saveSessionUser(updated);
          if (updated.scholarUrl) {
            const parsed = parseGoogleScholarInput(updated.scholarUrl);
            if (
              parsed.valid &&
              parsed.userId &&
              (!activeProfile || activeProfile.scholarUserId !== parsed.userId)
            ) {
              void fetchProfileFromServer(parsed.userId, parsed.queryName);
            }
          }
          if (pendingExport) {
            const task = pendingExport;
            setPendingExport(null);
            void executeExportTask(task);
          }
        }}
        onSignOut={handleSignOut}
        onRemoveAccount={handleRemoveAccount}
      />
    </div>
  );
}
