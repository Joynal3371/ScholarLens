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
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  User,
  Award,
  TrendingUp,
  Building2,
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
import { DepartmentDirectorySection } from './components/DepartmentDirectorySection';
import { CreateDepartmentModal } from './components/CreateDepartmentModal';
import { DepartmentFacultyPanel } from './components/DepartmentFacultyPanel';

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

function SearchLoadingDots({
  size = 'xs',
  color = 'bg-slate-400',
}: {
  size?: 'xs' | 'sm' | 'md';
  color?: string;
}) {
  const dotSize =
    size === 'xs' ? 'w-1 h-1' : size === 'sm' ? 'w-1.5 h-1.5' : 'w-2 h-2';
  return (
    <div
      role="status"
      aria-label="Loading profile"
      className="flex items-center gap-0.5 shrink-0 select-none pointer-events-none"
    >
      <span
        className={`${dotSize} rounded-full ${color} animate-bounce`}
        style={{ animationDelay: '-0.32s', animationDuration: '0.8s' }}
      />
      <span
        className={`${dotSize} rounded-full ${color} animate-bounce`}
        style={{ animationDelay: '-0.16s', animationDuration: '0.8s' }}
      />
      <span
        className={`${dotSize} rounded-full ${color} animate-bounce`}
        style={{ animationDuration: '0.8s' }}
      />
    </div>
  );
}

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

  const fetchProfileFromServer = async (
    userId: string,
    queryName?: string,
    forceRefresh: boolean = true,
    options?: { fromPopState?: boolean }
  ) => {
    if (analyzeAbortRef.current) {
      analyzeAbortRef.current.abort();
    }
    const controller = new AbortController();
    analyzeAbortRef.current = controller;

    setScholarUrlInput('');
    setActiveDepartment(null);
    setIsAnalyzing(true);
    setAnalyzingTarget({
      scholarUserId: userId,
      label: queryName?.trim() || undefined,
    });
    setUrlError(null);

    try {
      const params = new URLSearchParams({
        userId,
        ...(queryName ? { queryName } : {}),
        ...(forceRefresh ? { refresh: '1' } : {}),
      });
      const res = await fetch(`/api/scholar/analyze?${params.toString()}`, {
        signal: controller.signal,
      });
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
      setActiveDepartment(null);
      setActiveProfile(resolved);
      if (authUser && resolved.avatarUrl && !authUser.photoURL) {
        const isUserMatch =
          (authUser.scholarUserId && resolved.scholarUserId === authUser.scholarUserId) ||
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
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setUrlError('Network error while analyzing Google Scholar profile.');
    } finally {
      if (analyzeAbortRef.current === controller) {
        analyzeAbortRef.current = null;
        setIsAnalyzing(false);
        setAnalyzingTarget(null);
      }
    }
  };

  const applyDepartmentPayload = useCallback(
    (
      payload: DepartmentDashboardPayload,
      options?: { fromPopState?: boolean }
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
      setActiveDepartment(normalizedPayload);
      setActiveProfile(normalizedProfile);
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

  const fetchDepartmentFromServer = async (
    departmentId: string,
    forceRefresh: boolean = true,
    options?: { silent?: boolean; fromPopState?: boolean }
  ) => {
    const cleanId = departmentId.trim();
    if (!cleanId) return;

    if (!options?.silent && analyzeAbortRef.current) {
      analyzeAbortRef.current.abort();
    }
    const controller = new AbortController();
    if (!options?.silent) {
      analyzeAbortRef.current = controller;
      setIsAnalyzing(true);
      setAnalyzingTarget({
        scholarUserId: cleanId,
        label: undefined,
      });
    }

    setUrlError(null);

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
      const data = await res.json();
      if (!res.ok || !data.department) {
        setUrlError(
          data.error || 'Could not load department dashboard.'
        );
        return;
      }
      applyDepartmentPayload(data as DepartmentDashboardPayload, {
        fromPopState: options?.fromPopState,
      });
      if (!options?.fromPopState) {
        setActivePage('overview');
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setUrlError('Network error while loading department dashboard.');
    } finally {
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
      void fetchDepartmentFromServer(initialDept, true);
    } else if (initialUser) {
      void fetchProfileFromServer(initialUser, undefined, true);
    }
  }, []);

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
        void fetchProfileFromServer(queryId, undefined, true);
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
      void fetchProfileFromServer(cleanId, effectiveName, true);
      return;
    }
    const parsed = parseGoogleScholarInput(cleanName);
    if (parsed.valid && parsed.userId) {
      const effectiveName =
        parsed.queryName && parsed.queryName !== parsed.userId
          ? parsed.queryName
          : undefined;
      void fetchProfileFromServer(parsed.userId, effectiveName, true);
    }
  };

  const handleOpenDepartmentDashboard = (departmentId: string) => {
    const cleanId = departmentId.trim();
    if (!cleanId) return;
    pushNavHistory();
    void fetchDepartmentFromServer(cleanId, true);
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
      className={`min-h-screen flex flex-col bg-transparent text-[#0B1120] pb-24 ${
        activePage === 'directories' || activePage === 'map'
          ? 'lg:h-screen lg:overflow-hidden lg:pb-16'
          : 'lg:pb-24'
      }`}
    >
      {/* Top Bar: Brand Logo and Right Actions */}
      <header className="sticky top-0 z-40 bg-white/88 backdrop-blur-md border-b border-[#E2E7F0] px-4 sm:px-6 py-3 shrink-0">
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
                className="flex items-center gap-2 pl-1.5 pr-3 py-1 bg-[#F5F7FA] hover:bg-[#EAEFF6] border border-[#DCE3EE] rounded-full transition-colors cursor-pointer"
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
          activePage === 'directories' || activePage === 'map'
            ? 'py-3 sm:py-4 lg:flex lg:flex-col lg:min-h-0 lg:overflow-hidden'
            : 'py-6 sm:py-8'
        }`}
      >
        <main
          className={`w-full ${
            activePage === 'directories' || activePage === 'map'
              ? 'lg:flex-1 lg:min-h-0 lg:flex lg:flex-col gap-3.5'
              : 'space-y-6'
          }`}
        >
          {/* Contextual Back Bar (shown outside Home Search when Navigator isn't already hosting Back) */}
          {canGoBack && !(!isAnalyzing && activeProfile && isProfileAnalyticsView) && (
            <div className="shrink-0 flex items-center justify-start">
              <button
                type="button"
                onClick={handleGoBack}
                data-testid="header-back-button"
                aria-label="Go back"
                title="Back"
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white hover:bg-[#F5F7FA] text-slate-700 hover:text-[#0B1120] border border-[#DCE3EE] hover:border-[#B9C7DC] text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                <span>Back</span>
              </button>
            </div>
          )}

          {/* Profile Analytics Navigator Panel: Shown inside Profile view so users can analyze & generate PDF reports */}
          {!isAnalyzing && activeProfile && isProfileAnalyticsView && (
            <div className="shrink-0 space-y-2.5">
              <div className="flex flex-col lg:grid lg:grid-cols-[1fr_auto_1fr] lg:items-center gap-3">
                <div className="flex items-center justify-start">
                  <button
                    type="button"
                    onClick={handleGoBack}
                    data-testid="header-back-button"
                    aria-label="Go back"
                    title="Back"
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white hover:bg-[#F5F7FA] text-slate-700 hover:text-[#0B1120] border border-[#DCE3EE] hover:border-[#B9C7DC] text-xs font-semibold shadow-2xs transition-colors cursor-pointer shrink-0"
                  >
                    <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                    <span>Back</span>
                  </button>
                </div>

                <div className="w-full overflow-x-auto pb-0.5 flex justify-start lg:justify-center">
                  <nav
                    data-testid="profile-navigator-panel"
                    aria-label="Profile Analytics Navigation"
                    className="inline-flex items-center gap-1 bg-white border border-[#DCE3EE] p-1 rounded-xl shadow-2xs shrink-0"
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
                          className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                            isActive
                              ? 'bg-[#0B1120] text-white font-semibold shadow-xs'
                              : 'text-slate-600 hover:text-[#0B1120] hover:bg-[#F1F5F9]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span>{item.shortLabel}</span>
                        </button>
                      );
                    })}

                    <div className="w-px h-4 bg-[#E2E7F0] mx-0.5 shrink-0" aria-hidden="true" />

                    <button
                      type="button"
                      disabled={!activeProfile}
                      onClick={handleRequestPdfReport}
                      className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold text-[#1E3A8A] hover:bg-[#EFF4FF] transition-all whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:hover:bg-transparent disabled:cursor-not-allowed"
                    >
                      {authUser || !REQUIRE_AUTH_FOR_EXPORT ? (
                        <FileDown className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Lock className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>PDF Report</span>
                    </button>
                  </nav>
                </div>

                <div className="hidden lg:block" aria-hidden="true" />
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

          {/* Author / Department Header & Initial Landing Search */}
          {!isAnalyzing &&
            ((activeProfile && activePage === 'overview') ||
              (!activeProfile && isProfileAnalyticsView)) && (
            <section
              aria-label={
                activeDepartment
                  ? 'University Department Profile Header'
                  : 'Google Scholar Profile Header'
              }
              className={
                activeProfile
                  ? 'surface-card rounded-2xl p-6 sm:p-7 md:p-8 bg-gradient-to-br from-white via-white to-[#F4F7FC]'
                  : 'surface-card rounded-3xl overflow-hidden relative'
              }
            >
              {activeProfile ? (
                activeDepartment ? (
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                    <div className="flex flex-col sm:flex-row items-center sm:items-start text-center sm:text-left gap-5 sm:gap-7 min-w-0">
                      <div
                        className={`w-24 h-24 sm:w-28 sm:h-28 rounded-2xl flex items-center justify-center shadow-sm shrink-0 overflow-hidden ${
                          activeDepartment.department.logoUrl
                            ? 'bg-white border border-[#DCE3EE]'
                            : 'bg-gradient-to-br from-[#0B1120] to-[#1E3A8A] text-white'
                        }`}
                      >
                        {activeDepartment.department.logoUrl ? (
                          <img
                            src={activeDepartment.department.logoUrl}
                            alt={`${activeDepartment.department.departmentName} logo`}
                            data-testid="active-department-logo"
                            className="w-full h-full object-contain p-2.5"
                          />
                        ) : (
                          <Building2 className="w-11 h-11" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-[#1E3A8A] mb-1">
                          University Department Dossier
                        </div>
                        <h1
                          data-testid="active-department-name"
                          className="font-editorial text-2xl sm:text-3xl md:text-[2.15rem] font-semibold text-[#0B1120] tracking-[-0.02em] leading-[1.15] break-words"
                        >
                          {activeDepartment.department.departmentName}
                        </h1>
                        <div className="text-sm sm:text-base text-slate-600 font-medium break-words mt-1.5 leading-snug">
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

                        <div className="mt-3.5 flex flex-wrap items-center justify-center sm:justify-start gap-x-4 gap-y-2 text-xs text-slate-600">
                          <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-[#0B1120] tabular-nums">
                            <Users className="w-3.5 h-3.5 text-[#1E3A8A]" />
                            <span>
                              {activeDepartment.metrics.facultyCount}{' '}
                              {activeDepartment.metrics.facultyCount === 1
                                ? 'Faculty Member'
                                : 'Faculty Members'}
                            </span>
                          </span>
                          {activeDepartment.department.website && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <a
                                href={activeDepartment.department.website}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-semibold text-[#1E3A8A] hover:text-[#0B1120] hover:underline transition-colors"
                              >
                                <span>Official Website</span>
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                    <div className="flex flex-col sm:flex-row items-center sm:items-start text-center sm:text-left gap-5 sm:gap-7 min-w-0">
                      <ScholarProfileAvatar
                        scholarUserId={activeProfile.scholarUserId}
                        name={activeProfile.name}
                        avatarUrl={
                          authUser?.scholarUserId &&
                          authUser.scholarUserId === activeProfile.scholarUserId &&
                          authUser.photoURL?.trim()
                            ? authUser.photoURL.trim()
                            : activeProfile.avatarUrl
                        }
                        className="w-24 h-24 sm:w-28 sm:h-28 md:w-32 md:h-32"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-[#1E3A8A] mb-1">
                          Researcher Bibliometric Profile
                        </div>
                        <h1
                          data-testid="active-researcher-name"
                          className="font-editorial text-2xl sm:text-3xl md:text-[2.25rem] font-semibold text-[#0B1120] tracking-[-0.02em] leading-[1.15] break-words"
                        >
                          {activeProfile.name}
                        </h1>
                        <div className="text-sm sm:text-base text-slate-600 font-medium break-words mt-1.5 leading-snug max-w-3xl">
                          {activeProfile.affiliation}
                        </div>

                        <div className="mt-4 flex flex-wrap items-center justify-center sm:justify-start gap-x-4 gap-y-2 text-xs">
                          <a
                            href={activeProfile.scholarUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 font-semibold text-[#1E3A8A] hover:text-[#0B1120] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8] px-3.5 py-1.5 rounded-lg transition-colors"
                          >
                            <span>Google Scholar Profile</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                          {activeProfile.homeCountry && (
                            <span className="text-slate-500 font-medium">
                              {activeProfile.homeCountry}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )
              ) : null}

              {/* Initial View Search Hero (when neither researcher nor department dashboard is loaded yet) */}
              {!activeProfile && (
                <div className="hero-architectural-grid relative px-6 py-10 sm:px-10 sm:py-14 md:px-14 md:py-16">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/75 via-white/90 to-white"
                  />
                  <div className="relative max-w-3xl mx-auto">
                    <div className="text-center space-y-4 mb-8 sm:mb-10">
                      <h1 className="font-editorial text-3xl sm:text-4xl md:text-[2.85rem] font-semibold text-[#0B1120] tracking-[-0.025em] leading-[1.1]">
                        Bibliometric Intelligence, Rendered with Clarity
                      </h1>
                      <p className="text-sm sm:text-base text-slate-600 max-w-xl mx-auto leading-relaxed">
                        Analyze Google Scholar profiles with SCImago Q1–Q4 journal breakdowns,
                        impact-factor filtering, and interactive global collaboration mapping.
                      </p>
                    </div>

                    <form
                      onSubmit={handleAnalyzeSubmit}
                      noValidate
                      className="space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 bg-white border border-[#CFD8E6] focus-within:border-[#1E3A8A] focus-within:ring-4 focus-within:ring-[#1E3A8A]/10 rounded-2xl p-1.5 shadow-sm transition-all">
                        <div className="relative flex-1">
                          <label htmlFor="scholar-url-input-initial" className="sr-only">
                            Google Scholar Profile Link or User ID
                          </label>
                          {isAnalyzing ? (
                            <div className="absolute left-10 top-1/2 -translate-y-1/2 flex items-center gap-1.5 pointer-events-none select-none z-10">
                              <span className="text-xs sm:text-sm font-semibold text-[#1E3A8A] font-sans tracking-tight">
                                Loading
                              </span>
                              <SearchLoadingDots size="xs" color="bg-[#1E3A8A]" />
                            </div>
                          ) : null}
                          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            id="scholar-url-input-initial"
                            type="text"
                            autoFocus
                            disabled={isAnalyzing}
                            value={isAnalyzing ? '' : scholarUrlInput}
                            onChange={(e) => {
                              setScholarUrlInput(e.target.value);
                              if (urlError) setUrlError(null);
                            }}
                            placeholder={
                              isAnalyzing
                                ? ''
                                : 'Paste a Google Scholar profile URL or User ID...'
                            }
                            aria-label="Google Scholar Profile Link or User ID"
                            className={`w-full pl-10 pr-4 py-2.5 text-sm font-sans bg-transparent rounded-xl text-[#0B1120] placeholder:text-slate-400 focus:outline-none disabled:opacity-60 ${
                              isAnalyzing ? 'text-transparent' : ''
                            }`}
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={isAnalyzing}
                          className="px-6 py-2.5 text-sm font-semibold text-white bg-[#0B1120] hover:bg-[#1E3A8A] rounded-xl transition-colors duration-200 whitespace-nowrap shrink-0 disabled:opacity-75 cursor-pointer shadow-xs flex items-center justify-center gap-2"
                        >
                          {isAnalyzing ? (
                            <>
                              <SearchLoadingDots size="xs" color="bg-white" />
                              <span>Loading...</span>
                            </>
                          ) : (
                            <>
                              <Search className="w-4 h-4" />
                              <span>Analyze Profile</span>
                            </>
                          )}
                        </button>
                      </div>

                      {urlError && (
                        <div
                          role="alert"
                          className="flex items-center gap-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5"
                        >
                          <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                          <span>{urlError}</span>
                        </div>
                      )}
                    </form>

                    {/* Editorial 3-Pillar Capability Index */}
                    <div className="mt-12 pt-8 border-t border-[#E2E7F0] grid grid-cols-1 sm:grid-cols-3 gap-6 sm:gap-8 text-left">
                      <div className="space-y-1.5">
                        <div className="text-xs font-mono font-semibold text-[#1E3A8A] tabular-nums">
                          01. Bibliometrics
                        </div>
                        <div className="text-sm font-semibold text-[#0B1120]">
                          Quartile &amp; Impact Precision
                        </div>
                        <p className="text-xs text-slate-500 leading-relaxed">
                          Inspect Q1–Q4 journal composition, Clarivate impact factors, and multi-year citation trajectories.
                        </p>
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-xs font-mono font-semibold text-[#0F766E] tabular-nums">
                          02. Cartography
                        </div>
                        <div className="text-sm font-semibold text-[#0B1120]">
                          Global Collaboration Atlas
                        </div>
                        <p className="text-xs text-slate-500 leading-relaxed">
                          Explore co-authorship arcs across partner universities and nations on an interactive 3D orthographic globe.
                        </p>
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-xs font-mono font-semibold text-[#4338CA] tabular-nums">
                          03. Institutions
                        </div>
                        <div className="text-sm font-semibold text-[#0B1120]">
                          Department Portfolios
                        </div>
                        <p className="text-xs text-slate-500 leading-relaxed">
                          Aggregate deduplicated faculty output into unified department dashboards with print-ready PDF dossiers.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Interactive Loading Visualization (shown on initial load and when switching profiles) */}
          {isAnalyzing && isProfileAnalyticsView && (
            <ScholarProfileLoadingVisualizer
              targetLabel={analyzingTarget?.label}
              scholarUserId={analyzingTarget?.scholarUserId}
              onCancel={handleCancelProfileLoading}
            />
          )}

          {/* PAGE 1: OVERVIEW */}
          {!isAnalyzing && activeProfile && stats && activePage === 'overview' && (
            <div className="space-y-6">
              {/* Row 1: Unified Architectural Core Scholar Metrics Ledger */}
              <section
                aria-label="Core Profile Metrics"
                className="surface-card rounded-2xl overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#E8EDF5]"
              >
                {/* 1. Verified Publications */}
                <div className="p-5 sm:p-6 flex flex-col justify-between hover:bg-[#FAFBFD] transition-colors">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-500">
                      Verified Publications
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-[#EFF4FF] text-[#1E3A8A] flex items-center justify-center shrink-0">
                      <BookOpen className="w-3.5 h-3.5" />
                    </div>
                  </div>
                  <div className="mt-3">
                    <div
                      data-testid="kpi-total-papers"
                      className="text-2xl sm:text-3xl font-bold font-mono text-[#0B1120] tracking-tight tabular-nums"
                    >
                      {stats.totalPapers}
                    </div>
                    <div className="text-xs text-slate-500 mt-1">
                      {activeDepartment
                        ? 'Unique department publications'
                        : 'Peer-reviewed corpus'}
                    </div>
                  </div>
                </div>

                {/* 2. Cumulative Citations */}
                <div className="p-5 sm:p-6 flex flex-col justify-between hover:bg-[#FAFBFD] transition-colors">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-500">
                      Cumulative Citations
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-[#ECFDF5] text-[#0F766E] flex items-center justify-center shrink-0">
                      <Award className="w-3.5 h-3.5" />
                    </div>
                  </div>
                  <div className="mt-3">
                    <div
                      data-testid="kpi-total-citations"
                      className="text-2xl sm:text-3xl font-bold font-mono text-[#0B1120] tracking-tight tabular-nums"
                    >
                      {stats.totalCitations.toLocaleString()}
                    </div>
                    <div className="text-xs text-slate-500 mt-1 tabular-nums">
                      ~{stats.meanCitationsPerPaper} citations per paper
                    </div>
                  </div>
                </div>

                {/* 3. Citation Indices (h-index & i10-index) */}
                <div className="p-5 sm:p-6 flex flex-col justify-between hover:bg-[#FAFBFD] transition-colors">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-500">
                      h-index / i10-index
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-[#EEF2FF] text-[#4338CA] flex items-center justify-center shrink-0">
                      <TrendingUp className="w-3.5 h-3.5" />
                    </div>
                  </div>
                  <div className="mt-3">
                    <div className="text-2xl sm:text-3xl font-bold font-mono text-[#0B1120] tracking-tight tabular-nums flex items-baseline gap-1.5">
                      <span>{stats.hIndex}</span>
                      <span className="text-base font-normal text-slate-300">/</span>
                      <span className="text-xl sm:text-2xl text-slate-600">{stats.i10Index}</span>
                    </div>
                    <div className="text-xs text-slate-500 mt-1 tabular-nums">
                      {stats.i10Index} papers with 10+ citations
                    </div>
                  </div>
                </div>

                {/* 4. Institutional Network */}
                <div className="p-5 sm:p-6 flex flex-col justify-between hover:bg-[#FAFBFD] transition-colors">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-500">
                      Institutional Network
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-[#FEF3C7]/70 text-[#B45309] flex items-center justify-center shrink-0">
                      <Globe2 className="w-3.5 h-3.5" />
                    </div>
                  </div>
                  <div className="mt-3">
                    <div className="text-2xl sm:text-3xl font-bold font-mono text-[#0B1120] tracking-tight tabular-nums">
                      {universities.length}
                    </div>
                    <div className="text-xs text-slate-500 mt-1 tabular-nums">
                      Across {countries.length} collaborating nations
                    </div>
                  </div>
                </div>
              </section>

              {/* Row 2: Separate Q1, Q2, Q3, Q4, Conference & Others Percentage Breakdown */}
              <section
                aria-label="Publication Indexing and Quartile Distribution"
                className="surface-card rounded-2xl p-5 sm:p-6 space-y-5"
              >
                <div className="flex items-center justify-between gap-4 pb-3 border-b border-[#EAEFF6]">
                  <h2 className="text-sm font-bold text-[#0B1120] tracking-tight">
                    Journal Quartile &amp; Indexing Distribution
                  </h2>
                  <span className="text-xs text-slate-500 font-medium hidden sm:inline">
                    Select any tier to filter publications
                  </span>
                </div>

                {/* 6 Category Interactive Cards with Top Accent Rule */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  {/* 1. Q1 */}
                  <button
                    type="button"
                    onClick={() => handleQuickFilterQuartile('Q1')}
                    className="relative overflow-hidden text-left p-3.5 rounded-xl border border-[#E2E7F0] bg-[#FAFBFD] hover:bg-[#EFF4FF]/60 hover:border-[#93B4EE] transition-all cursor-pointer group"
                  >
                    <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[3px] bg-[#1E40AF]" />
                    <div className="text-xs font-semibold text-slate-600 group-hover:text-[#1E3A8A]">
                      Q1 Journals
                    </div>
                    <div
                      data-testid="kpi-q1-percentage"
                      className="text-xl font-bold font-mono text-[#0B1120] group-hover:text-[#1E40AF] tabular-nums mt-1.5"
                    >
                      {stats.portfolioDistribution.Q1.percentage}%
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                      {stats.portfolioDistribution.Q1.count} papers
                    </div>
                  </button>

                  {/* 2. Q2 */}
                  <button
                    type="button"
                    onClick={() => handleQuickFilterQuartile('Q2')}
                    className="relative overflow-hidden text-left p-3.5 rounded-xl border border-[#E2E7F0] bg-[#FAFBFD] hover:bg-[#ECFDF5]/60 hover:border-[#6EE7B7] transition-all cursor-pointer group"
                  >
                    <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[3px] bg-[#0F766E]" />
                    <div className="text-xs font-semibold text-slate-600 group-hover:text-[#0F766E]">
                      Q2 Journals
                    </div>
                    <div
                      data-testid="kpi-q2-percentage"
                      className="text-xl font-bold font-mono text-[#0B1120] group-hover:text-[#0F766E] tabular-nums mt-1.5"
                    >
                      {stats.portfolioDistribution.Q2.percentage}%
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                      {stats.portfolioDistribution.Q2.count} papers
                    </div>
                  </button>

                  {/* 3. Q3 */}
                  <button
                    type="button"
                    onClick={() => handleQuickFilterQuartile('Q3')}
                    className="relative overflow-hidden text-left p-3.5 rounded-xl border border-[#E2E7F0] bg-[#FAFBFD] hover:bg-[#FFFBEB]/80 hover:border-[#FCD34D] transition-all cursor-pointer group"
                  >
                    <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[3px] bg-[#C27803]" />
                    <div className="text-xs font-semibold text-slate-600 group-hover:text-[#92400E]">
                      Q3 Journals
                    </div>
                    <div
                      data-testid="kpi-q3-percentage"
                      className="text-xl font-bold font-mono text-[#0B1120] group-hover:text-[#B45309] tabular-nums mt-1.5"
                    >
                      {stats.portfolioDistribution.Q3.percentage}%
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                      {stats.portfolioDistribution.Q3.count} papers
                    </div>
                  </button>

                  {/* 4. Q4 */}
                  <button
                    type="button"
                    onClick={() => handleQuickFilterQuartile('Q4')}
                    className="relative overflow-hidden text-left p-3.5 rounded-xl border border-[#E2E7F0] bg-[#FAFBFD] hover:bg-[#FFF1F2]/70 hover:border-[#FDA4AF] transition-all cursor-pointer group"
                  >
                    <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[3px] bg-[#BE123C]" />
                    <div className="text-xs font-semibold text-slate-600 group-hover:text-[#9F1239]">
                      Q4 Journals
                    </div>
                    <div
                      data-testid="kpi-q4-percentage"
                      className="text-xl font-bold font-mono text-[#0B1120] group-hover:text-[#BE123C] tabular-nums mt-1.5"
                    >
                      {stats.portfolioDistribution.Q4.percentage}%
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                      {stats.portfolioDistribution.Q4.count} papers
                    </div>
                  </button>

                  {/* 5. Conference */}
                  <button
                    type="button"
                    onClick={() => handleQuickFilterType('Conference')}
                    className="relative overflow-hidden text-left p-3.5 rounded-xl border border-[#E2E7F0] bg-[#FAFBFD] hover:bg-[#EEF2FF]/70 hover:border-[#A5B4FC] transition-all cursor-pointer group"
                  >
                    <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[3px] bg-[#4338CA]" />
                    <div className="text-xs font-semibold text-slate-600 group-hover:text-[#3730A3]">
                      Conference
                    </div>
                    <div
                      data-testid="kpi-conference-percentage"
                      className="text-xl font-bold font-mono text-[#0B1120] group-hover:text-[#4338CA] tabular-nums mt-1.5"
                    >
                      {stats.portfolioDistribution.Conference.percentage}%
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                      {stats.portfolioDistribution.Conference.count} papers
                    </div>
                  </button>

                  {/* 6. Others / Non-Indexed */}
                  <button
                    type="button"
                    onClick={() => handleQuickFilterQuartile('Unranked')}
                    className="relative overflow-hidden text-left p-3.5 rounded-xl border border-[#E2E7F0] bg-[#FAFBFD] hover:bg-[#F1F5F9] hover:border-[#CBD5E1] transition-all cursor-pointer group"
                  >
                    <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[3px] bg-[#64748B]" />
                    <div className="text-xs font-semibold text-slate-600 group-hover:text-[#0B1120]">
                      Others
                    </div>
                    <div
                      data-testid="kpi-others-percentage"
                      className="text-xl font-bold font-mono text-[#0B1120] tabular-nums mt-1.5"
                    >
                      {stats.portfolioDistribution['Non-Indexed'].percentage}%
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                      {stats.portfolioDistribution['Non-Indexed'].count} papers
                    </div>
                  </button>
                </div>

                {/* Sleek Segmented Distribution Track */}
                <div
                  aria-label="100% Portfolio Distribution Bar"
                  className="h-2.5 w-full rounded-full bg-[#EEF2F7] overflow-hidden flex gap-0.5 p-0.5"
                >
                  <div
                    style={{
                      width: `${stats.portfolioDistribution.Q1.percentage}%`,
                    }}
                    className="bg-[#1E40AF] h-full rounded-full"
                    title={`Q1 Journals: ${stats.portfolioDistribution.Q1.percentage}% (${stats.portfolioDistribution.Q1.count} papers)`}
                  />
                  <div
                    style={{
                      width: `${stats.portfolioDistribution.Q2.percentage}%`,
                    }}
                    className="bg-[#0F766E] h-full rounded-full"
                    title={`Q2 Journals: ${stats.portfolioDistribution.Q2.percentage}% (${stats.portfolioDistribution.Q2.count} papers)`}
                  />
                  <div
                    style={{
                      width: `${stats.portfolioDistribution.Q3.percentage}%`,
                    }}
                    className="bg-[#C27803] h-full rounded-full"
                    title={`Q3 Journals: ${stats.portfolioDistribution.Q3.percentage}% (${stats.portfolioDistribution.Q3.count} papers)`}
                  />
                  <div
                    style={{
                      width: `${stats.portfolioDistribution.Q4.percentage}%`,
                    }}
                    className="bg-[#BE123C] h-full rounded-full"
                    title={`Q4 Journals: ${stats.portfolioDistribution.Q4.percentage}% (${stats.portfolioDistribution.Q4.count} papers)`}
                  />
                  <div
                    style={{
                      width: `${stats.portfolioDistribution.Conference.percentage}%`,
                    }}
                    className="bg-[#4338CA] h-full rounded-full"
                    title={`Conference: ${stats.portfolioDistribution.Conference.percentage}% (${stats.portfolioDistribution.Conference.count} papers)`}
                  />
                  <div
                    style={{
                      width: `${stats.portfolioDistribution['Non-Indexed'].percentage}%`,
                    }}
                    className="bg-[#64748B] h-full rounded-full"
                    title={`Others: ${stats.portfolioDistribution['Non-Indexed'].percentage}% (${stats.portfolioDistribution['Non-Indexed'].count} papers)`}
                  />
                </div>
              </section>

              {/* Row 3: Flattened Global Collaboration Map */}
              <FlatWorldCollaborationMap
                profile={activeProfile}
                universities={universities}
                onSelectUniversity={handleInspectUniversityOnGlobe}
              />

              {/* Department Faculty Roster & Live Management Panel */}
              {activeDepartment && (
                <DepartmentFacultyPanel
                  dashboard={activeDepartment}
                  onDepartmentUpdated={applyDepartmentPayload}
                  onDepartmentDeleted={() => {
                    setActiveDepartment(null);
                    setActiveProfile(null);
                    navigateToPage('departments');
                  }}
                  onOpenEditModal={() => {
                    setEditingDepartment(activeDepartment.department);
                    setIsDeptModalOpen(true);
                  }}
                  onInspectFacultyProfile={handleOpenResearcherProfile}
                  onRequireSignIn={() => {
                    setPendingExport(null);
                    setIsAuthModalOpen(true);
                  }}
                />
              )}

              {/* Quick Navigation Cards to Dedicated Pages */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                <button
                  type="button"
                  onClick={() => navigateToPage('charts')}
                  className="surface-card-interactive text-left rounded-xl p-4 flex items-center justify-between group cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-[#EFF4FF] text-[#1E3A8A] flex items-center justify-center shrink-0">
                      <BarChart3 className="w-4 h-4" />
                    </div>
                    <div className="text-sm font-semibold text-[#0B1120]">
                      Bibliometric Analytics
                    </div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#1E3A8A] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() => navigateToPage('map')}
                  className="surface-card-interactive text-left rounded-xl p-4 flex items-center justify-between group cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-[#ECFEFF] text-[#0E7490] flex items-center justify-center shrink-0">
                      <Globe2 className="w-4 h-4" />
                    </div>
                    <div className="text-sm font-semibold text-[#0B1120]">
                      Collaboration Network
                    </div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#1E3A8A] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() => navigateToPage('publications')}
                  className="surface-card-interactive text-left rounded-xl p-4 flex items-center justify-between group cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-[#EEF2FF] text-[#4338CA] flex items-center justify-center shrink-0">
                      <BookOpen className="w-4 h-4" />
                    </div>
                    <div className="text-sm font-semibold text-[#0B1120]">
                      Publication Portfolio
                    </div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#1E3A8A] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() => navigateToPage('directories')}
                  className="surface-card-interactive text-left rounded-xl p-4 flex items-center justify-between group cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-[#ECFDF5] text-[#0F766E] flex items-center justify-center shrink-0">
                      <Users className="w-4 h-4" />
                    </div>
                    <div className="text-sm font-semibold text-[#0B1120]">
                      Institutional Registry
                    </div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-[#1E3A8A] group-hover:translate-x-0.5 transition-all shrink-0" />
                </button>
              </div>

              {/* Overview Summary Split: Leading Partner Institutions & Most Cited Publications */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="surface-card rounded-2xl p-5 sm:p-6">
                  <div className="flex items-center justify-between pb-3 mb-1 border-b border-[#EAEFF6]">
                    <h3 className="text-sm font-bold text-[#0B1120]">
                      Leading Collaborating Institutions ({universities.length})
                    </h3>
                    <button
                      type="button"
                      onClick={() => navigateToPage('map')}
                      className="text-xs font-semibold text-[#1E3A8A] hover:text-[#0B1120] cursor-pointer transition-colors"
                    >
                      Network Map →
                    </button>
                  </div>
                  <div className="divide-y divide-[#F0F3F8]">
                    {universities.slice(0, 5).map((uni, idx) => (
                      <div
                        key={`${uni.universityId}-${idx}`}
                        className="py-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1 pr-2">
                          <div className="text-xs font-semibold text-[#0B1120] truncate flex items-center gap-2">
                            <span className="truncate">{uni.universityName}</span>
                            {uni.isHomeInstitution && (
                              <span className="text-[11px] font-medium text-[#B45309] shrink-0">
                                · Home
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate mt-0.5">
                            {uni.city}, {uni.country} · {uni.coAuthors.length}{' '}
                            {uni.coAuthors.length === 1
                              ? 'co-author'
                              : 'co-authors'}
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="text-xs font-mono font-semibold text-[#0B1120] tabular-nums whitespace-nowrap">
                            {uni.paperCount}{' '}
                            {uni.paperCount === 1 ? 'paper' : 'papers'}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              handleInspectUniversityOnGlobe(uni.universityId)
                            }
                            className="px-2.5 py-1 text-xs font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] rounded-md cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                          >
                            Locate
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="surface-card rounded-2xl p-5 sm:p-6">
                  <div className="flex items-center justify-between pb-3 mb-1 border-b border-[#EAEFF6]">
                    <h3 className="text-sm font-bold text-[#0B1120]">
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
                  <div className="divide-y divide-[#F0F3F8]">
                    {activeProfile.publications.slice(0, 5).map((pub) => {
                      const cat = getPublicationPortfolioCategory(pub);
                      return (
                        <div
                          key={pub.id}
                          className="py-3 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0 flex-1 pr-3 overflow-hidden">
                            <a
                              href={getPublicationUrl(pub)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-xs font-semibold text-[#0B1120] hover:text-[#1E3A8A] hover:underline flex items-center gap-1.5 w-full min-w-0 group"
                            >
                              <span className="block truncate flex-1 min-w-0">{pub.title}</span>
                              <ExternalLink className="w-3 h-3 shrink-0 text-slate-400 group-hover:text-[#1E3A8A]" />
                            </a>
                            <div className="text-[11px] text-slate-500 truncate mt-0.5">
                              {pub.venue}{pub.year > 0 ? ` · ${pub.year}` : ''} ·{' '}
                              <span className="font-semibold text-slate-700">
                                {cat === 'Non-Indexed' ? 'Others' : cat}
                              </span>
                            </div>
                          </div>
                          <div className="shrink-0 text-right">
                            <span className="text-xs font-mono font-bold text-[#0B1120] tabular-nums whitespace-nowrap">
                              {pub.citations.toLocaleString()}{' '}
                              <span className="font-sans font-normal text-slate-500">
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
                  ? 'block'
                  : 'fixed -left-[9999px] -top-[9999px] pointer-events-none opacity-0 select-none'
              }
            >
              <PortfolioBreakdownSection
                stats={stats}
                countries={countries}
                journals={journals}
                coAuthors={coAuthors}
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
            <PublicationsExplorer
              allPublications={activeProfile.publications}
              filteredPublications={filteredPublications}
              filter={filter}
              onChangeFilter={setFilter}
              universities={universities}
              coAuthors={coAuthors}
              countries={countries}
              onInspectUniversityOnGlobe={handleInspectUniversityOnGlobe}
              onSelectResearcher={handleOpenResearcherProfile}
            />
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
          {activePage === 'departments' && (
            <DepartmentDirectorySection
              onSelectDepartment={handleOpenDepartmentDashboard}
              onCreateDepartment={handleOpenCreateDepartment}
            />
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
                  void fetchProfileFromServer(queryId, undefined, true);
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
