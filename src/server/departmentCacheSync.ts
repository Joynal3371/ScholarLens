import type { ResearcherProfile } from '../utils/scholarAnalytics';
import {
  aggregateDepartmentResearcherProfiles,
  reconstructFacultyProfileFromDepartmentPayload,
  type DepartmentDashboardPayload,
  type DepartmentSummary,
  type FacultyProfileWithMeta,
} from '../utils/departmentAnalytics';
import type { DailyAnalysisCache } from './dailyAnalysisCache';

export interface FallbackProfileCacheEntry {
  timestamp: number;
  data: {
    profile: ResearcherProfile;
    source: string;
  };
}

export interface SyncDepartmentWithCacheOptions {
  dailyCache: DailyAnalysisCache;
  fallbackProfiles?: ReadonlyMap<string, FallbackProfileCacheEntry>;
  fallbackTtlMs?: number;
  verifiedSnapshots?: Record<string, any>;
  authorOrders?: ReadonlyMap<string, string[]>;
  profileMaxAgeMs: number;
  viewerUid?: string | null;
  now?: number;
}

export interface SyncedDepartmentResult {
  payload: DepartmentDashboardPayload;
  cachedAt: number;
  expiresAt: number;
  isStale: boolean;
  allFreshOfficial: boolean;
}

const DEFAULT_FALLBACK_TTL_MS = 10 * 60 * 1000;

function extractVerifiedProfile(
  verifiedSnapshots: Record<string, any> | undefined,
  scholarUserId: string
): ResearcherProfile | null {
  if (!verifiedSnapshots) return null;
  const raw = verifiedSnapshots[scholarUserId];
  const prof = (raw?.profile || raw) as ResearcherProfile | undefined;
  if (prof && Array.isArray(prof.publications) && prof.publications.length > 0) {
    return prof;
  }
  return null;
}

function normalizeFacultySignature(
  faculty: Array<{
    scholarUserId?: string;
    sortOrder?: number;
    designation?: string;
    name?: string;
  }> = []
): string {
  return faculty
    .map((f) => {
      const id = String(f.scholarUserId || '').trim().toLowerCase();
      const ord =
        typeof f.sortOrder === 'number' && Number.isFinite(f.sortOrder)
          ? String(f.sortOrder)
          : '';
      const des = String(f.designation || '').trim();
      return `${id}|${ord}|${des}`;
    })
    .join(';');
}

/**
 * Checks whether any faculty member belonging to `department` now has fresher or newly
 * recovered data in `dailyCache` / `fallbackProfiles` / `verifiedSnapshots` than what is stored
 * inside `existingEntry`, or whether the faculty roster/order metadata changed.
 *
 * If updates exist, re-aggregates purely from in-memory/cached profiles in <25ms without any
 * external HTTP calls so Individual Researcher views and Registered Department views stay in sync.
 */
export function syncDepartmentPayloadWithCache(
  department: DepartmentSummary,
  existingEntry: {
    data: DepartmentDashboardPayload;
    cachedAt: number;
    expiresAt: number;
    isStale: boolean;
  },
  options: SyncDepartmentWithCacheOptions
): SyncedDepartmentResult | null {
  const facultyList = department.faculty || [];
  if (facultyList.length === 0) return null;

  const now = options.now ?? Date.now();
  const fallbackTtlMs = options.fallbackTtlMs ?? DEFAULT_FALLBACK_TTL_MS;
  const cachedData = existingEntry.data;
  const analyticsById = new Map(
    (cachedData.facultyAnalytics || []).map((row) => [
      String(row.scholarUserId || '').trim().toLowerCase(),
      row,
    ])
  );

  const deptMetaChanged =
    cachedData.department.updatedAt !== department.updatedAt ||
    normalizeFacultySignature(cachedData.department.faculty || cachedData.facultyAnalytics) !==
      normalizeFacultySignature(facultyList);

  let needsSync = deptMetaChanged;

  const results: FacultyProfileWithMeta[] = [];
  const isFreshOfficialFlags: boolean[] = [];
  let maxSyncedTimestamp = existingEntry.cachedAt || 0;

  for (const fac of facultyList) {
    const cleanId = String(fac.scholarUserId || '').trim();
    const cleanIdLower = cleanId.toLowerCase();
    const cachedRow = analyticsById.get(cleanIdLower);

    const staleProf = options.dailyCache.getStaleProfile(cleanId);
    const freshProf = options.dailyCache.getProfile(
      cleanId,
      undefined,
      options.profileMaxAgeMs
    );
    const isFreshOfficial = Boolean(
      freshProf && freshProf.data.source === 'google-scholar-official'
    );

    const fbRaw = options.fallbackProfiles?.get(cleanIdLower);
    const validFallback =
      fbRaw && now - fbRaw.timestamp < fallbackTtlMs ? fbRaw : null;

    const verifiedSnap = extractVerifiedProfile(options.verifiedSnapshots, cleanId);
    const priorReconstructed = reconstructFacultyProfileFromDepartmentPayload(
      cachedData,
      fac
    );

    // Detect if individual cache has newer data than the department snapshot
    // or if live counts in the standalone official profile diverged from the department row
    const cachedRowTotalCitations = cachedRow?.totalCitations;
    const cachedRowPubCount = cachedRow?.publicationCount;
    const staleOfficialProf =
      staleProf?.data?.source === 'google-scholar-official'
        ? staleProf.data.profile
        : null;
    const staleOfficialPubs = Array.isArray(staleOfficialProf?.publications)
      ? staleOfficialProf.publications
      : [];
    const staleOfficialPubSum = staleOfficialPubs.reduce(
      (acc, p) => acc + (p.citations || 0),
      0
    );
    const staleExpectedCitations = staleOfficialProf
      ? Math.max(
          staleOfficialProf.officialMetrics?.totalCitations ?? staleOfficialPubSum,
          staleOfficialPubSum
        )
      : undefined;
    const staleMetricsDiverged = Boolean(
      staleOfficialProf &&
        cachedRow &&
        cachedRow.syncStatus === 'live' &&
        (staleExpectedCitations !== cachedRowTotalCitations ||
          staleOfficialPubs.length !== cachedRowPubCount)
    );
    if (
      (staleProf &&
        staleProf.cachedAt > existingEntry.cachedAt &&
        (staleProf.data.source === 'google-scholar-official' ||
          cachedRow?.syncStatus !== 'live')) ||
      staleMetricsDiverged
    ) {
      needsSync = true;
    }

    // Detect if an unavailable faculty row now has ANY non-empty profile source
    if (!cachedRow || cachedRow.syncStatus !== 'live') {
      const hasRecoverySource = Boolean(
        staleProf?.data?.profile ||
          (validFallback?.data?.profile?.publications?.length ?? 0) > 0 ||
          verifiedSnap
      );
      if (hasRecoverySource) {
        needsSync = true;
      }
    }

    let chosenProfile: ResearcherProfile | null = null;
    let chosenSyncedAt = cachedRow?.lastSyncedAt || cachedData.lastUpdatedAt;

    if (
      staleProf?.data?.profile &&
      staleProf.data.source === 'google-scholar-official'
    ) {
      chosenProfile = staleProf.data.profile;
      chosenSyncedAt = new Date(staleProf.cachedAt).toISOString();
      maxSyncedTimestamp = Math.max(maxSyncedTimestamp, staleProf.cachedAt);
    } else if (
      staleProf?.data?.profile &&
      staleProf.cachedAt >= existingEntry.cachedAt
    ) {
      chosenProfile = staleProf.data.profile;
      chosenSyncedAt = new Date(staleProf.cachedAt).toISOString();
      maxSyncedTimestamp = Math.max(maxSyncedTimestamp, staleProf.cachedAt);
    } else if (priorReconstructed?.profile) {
      chosenProfile = priorReconstructed.profile;
      chosenSyncedAt = priorReconstructed.syncedAt;
    } else if (staleProf?.data?.profile) {
      chosenProfile = staleProf.data.profile;
      chosenSyncedAt = new Date(staleProf.cachedAt).toISOString();
      maxSyncedTimestamp = Math.max(maxSyncedTimestamp, staleProf.cachedAt);
    } else if (validFallback?.data?.profile) {
      chosenProfile = validFallback.data.profile;
      chosenSyncedAt = new Date(validFallback.timestamp).toISOString();
      maxSyncedTimestamp = Math.max(maxSyncedTimestamp, validFallback.timestamp);
    } else if (verifiedSnap) {
      chosenProfile = verifiedSnap;
      chosenSyncedAt = new Date(existingEntry.cachedAt || now).toISOString();
    }

    isFreshOfficialFlags.push(Boolean(chosenProfile) && isFreshOfficial);
    results.push({
      record: fac,
      profile: chosenProfile
        ? {
            ...chosenProfile,
            avatarUrl:
              chosenProfile.avatarUrl ||
              `/api/scholar/avatar?userId=${encodeURIComponent(
                chosenProfile.scholarUserId || cleanId
              )}&name=${encodeURIComponent(chosenProfile.name || fac.name)}`,
          }
        : null,
      syncedAt: chosenSyncedAt,
    });
  }

  if (!needsSync) {
    return null;
  }

  const allFreshOfficial =
    results.length > 0 && isFreshOfficialFlags.every(Boolean);
  const referenceProfiles = options.dailyCache
    .listFreshProfiles()
    .map((entry) => entry.profile)
    .filter(Boolean);

  const aggregated = aggregateDepartmentResearcherProfiles(
    department,
    results,
    options.viewerUid || null,
    referenceProfiles,
    options.authorOrders ? new Map(options.authorOrders) : undefined
  );

  // Stamp atomic batch timestamp matching the newest data incorporated
  const batchIso = new Date(
    Math.max(maxSyncedTimestamp || 0, existingEntry.cachedAt || 0, now)
  ).toISOString();
  aggregated.lastUpdatedAt = batchIso;
  aggregated.facultyAnalytics = aggregated.facultyAnalytics.map((f) => ({
    ...f,
    lastSyncedAt: f.syncStatus === 'live' ? f.lastSyncedAt || batchIso : batchIso,
  }));

  const stored = options.dailyCache.setDepartment(
    department.departmentId,
    aggregated,
    allFreshOfficial ? undefined : now - 1
  );

  const viewerPayload: DepartmentDashboardPayload = {
    ...aggregated,
    isOwner: Boolean(
      options.viewerUid && department.ownerUid === options.viewerUid
    ),
  };

  return {
    payload: viewerPayload,
    cachedAt: stored.cachedAt,
    expiresAt: stored.expiresAt,
    isStale: !allFreshOfficial,
    allFreshOfficial,
  };
}
