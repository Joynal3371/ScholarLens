import type { ResearcherProfile } from './scholarAnalytics';
import type {
  DepartmentDashboardPayload,
  DepartmentSummary,
} from './departmentAnalytics';

export const CLIENT_DAILY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const CLIENT_DEPARTMENT_CACHE_TTL_MS = 5 * 60 * 1000;
const CLIENT_CACHE_SCHEMA_VERSION = 5;
const STORAGE_KEY = 'scholarlens_daily_cache_v5';
const MAX_PERSISTED_PROFILES = 12;
const MAX_PERSISTED_DEPARTMENTS = 6;
const DEPARTMENT_LIST_TTL_MS = 60 * 1000;

interface CachedEntry<T> {
  cachedAt: number;
  expiresAt: number;
  data: T;
}

interface PersistedClientCache {
  schemaVersion: number;
  profiles: Record<string, CachedEntry<ResearcherProfile>>;
  aliases: Record<string, { targetKey: string; expiresAt: number }>;
  departments: Record<string, CachedEntry<DepartmentDashboardPayload>>;
}

function normalizeKey(raw?: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

class ClientDailyCache {
  private profiles = new Map<string, CachedEntry<ResearcherProfile>>();
  private aliases = new Map<string, { targetKey: string; expiresAt: number }>();
  private departments = new Map<string, CachedEntry<DepartmentDashboardPayload>>();
  private departmentListCache: {
    cachedAt: number;
    data: DepartmentSummary[];
  } | null = null;
  private hydrated = false;

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    if (typeof window === 'undefined' || !window.localStorage) return;

    try {
      window.localStorage.removeItem('scholarlens_daily_cache_v4');
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedClientCache>;
      if (!parsed || parsed.schemaVersion !== CLIENT_CACHE_SCHEMA_VERSION) {
        window.localStorage.removeItem(STORAGE_KEY);
        return;
      }

      const now = Date.now();
      if (parsed.profiles && typeof parsed.profiles === 'object') {
        for (const [k, entry] of Object.entries(parsed.profiles)) {
          if (entry && typeof entry.expiresAt === 'number' && entry.expiresAt > now && entry.data) {
            this.profiles.set(k, entry);
          }
        }
      }
      if (parsed.aliases && typeof parsed.aliases === 'object') {
        for (const [k, meta] of Object.entries(parsed.aliases)) {
          if (
            meta &&
            typeof meta.targetKey === 'string' &&
            typeof meta.expiresAt === 'number' &&
            meta.expiresAt > now &&
            this.profiles.has(meta.targetKey)
          ) {
            this.aliases.set(k, meta);
          }
        }
      }
      if (parsed.departments && typeof parsed.departments === 'object') {
        for (const [k, entry] of Object.entries(parsed.departments)) {
          if (
            entry &&
            typeof entry.expiresAt === 'number' &&
            entry.expiresAt > now &&
            entry.data?.department &&
            entry.data?.aggregatedProfile
          ) {
            this.departments.set(k, entry);
          }
        }
      }
    } catch {
      // Ignore corrupt localStorage payload
    }
  }

  private persistToStorage(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;

    const buildPayload = (maxProf: number, maxDept: number): PersistedClientCache => {
      const now = Date.now();
      const freshProfiles = Array.from(this.profiles.entries())
        .filter(([, e]) => e.expiresAt > now)
        .sort((a, b) => b[1].cachedAt - a[1].cachedAt)
        .slice(0, maxProf);
      const keptProfileKeys = new Set(freshProfiles.map(([k]) => k));
      const freshAliases = Array.from(this.aliases.entries()).filter(
        ([, meta]) => meta.expiresAt > now && keptProfileKeys.has(meta.targetKey)
      );
      const freshDepartments = Array.from(this.departments.entries())
        .filter(([, e]) => e.expiresAt > now)
        .sort((a, b) => b[1].cachedAt - a[1].cachedAt)
        .slice(0, maxDept);

      return {
        schemaVersion: CLIENT_CACHE_SCHEMA_VERSION,
        profiles: Object.fromEntries(freshProfiles),
        aliases: Object.fromEntries(freshAliases),
        departments: Object.fromEntries(freshDepartments),
      };
    };

    try {
      const serialized = JSON.stringify(
        buildPayload(MAX_PERSISTED_PROFILES, MAX_PERSISTED_DEPARTMENTS)
      );
      window.localStorage.setItem(STORAGE_KEY, serialized);
    } catch {
      // Quota exceeded: fall back to smaller localStorage footprint while keeping full RAM cache
      try {
        const compact = JSON.stringify(buildPayload(4, 2));
        window.localStorage.setItem(STORAGE_KEY, compact);
      } catch {
        try {
          window.localStorage.removeItem(STORAGE_KEY);
        } catch {
          // Ignore storage unavailability
        }
      }
    }
  }

  public getProfile(
    scholarUserId?: string,
    queryName?: string
  ): ResearcherProfile | null {
    this.ensureHydrated();
    const now = Date.now();
    const cleanId = normalizeKey(scholarUserId);
    const cleanName = normalizeKey(queryName);

    const resolveKey = (candidate: string): string | null => {
      if (!candidate) return null;
      if (this.profiles.has(candidate)) return candidate;
      const alias = this.aliases.get(candidate);
      if (alias) {
        if (now >= alias.expiresAt) {
          this.aliases.delete(candidate);
          return null;
        }
        if (this.profiles.has(alias.targetKey)) return alias.targetKey;
        this.aliases.delete(candidate);
      }
      return null;
    };

    const targetKey =
      resolveKey(cleanId) ||
      resolveKey(cleanName ? `name::${cleanName}` : '') ||
      resolveKey(cleanId || cleanName ? `req::${cleanId}::${cleanName}` : '');

    if (!targetKey) return null;

    const entry = this.profiles.get(targetKey);
    if (!entry) return null;

    if (now >= entry.expiresAt) {
      this.profiles.delete(targetKey);
      for (const [aliasKey, meta] of this.aliases.entries()) {
        if (meta.targetKey === targetKey) {
          this.aliases.delete(aliasKey);
        }
      }
      this.persistToStorage();
      return null;
    }

    return entry.data;
  }

  public setProfile(
    profile: ResearcherProfile,
    aliases?: { requestedUserId?: string; queryName?: string },
    expiresAtOverride?: number
  ): void {
    this.ensureHydrated();
    const cachedAt = Date.now();
    const expiresAt =
      typeof expiresAtOverride === 'number' && expiresAtOverride > cachedAt
        ? expiresAtOverride
        : cachedAt + CLIENT_DAILY_CACHE_TTL_MS;

    const canonicalId = normalizeKey(
      profile.scholarUserId || aliases?.requestedUserId
    );
    const cleanQueryName = normalizeKey(aliases?.queryName);
    const cleanProfileName = normalizeKey(profile.name);
    const canonicalKey =
      canonicalId ||
      (cleanProfileName ? `name::${cleanProfileName}` : '') ||
      (cleanQueryName ? `name::${cleanQueryName}` : '');

    if (!canonicalKey) return;

    this.profiles.set(canonicalKey, {
      cachedAt,
      expiresAt,
      data: profile,
    });

    const aliasMeta = { targetKey: canonicalKey, expiresAt };
    const reqId = normalizeKey(aliases?.requestedUserId);
    if (reqId && reqId !== canonicalKey) {
      this.aliases.set(reqId, aliasMeta);
    }
    if (cleanQueryName) {
      this.aliases.set(`name::${cleanQueryName}`, aliasMeta);
    }
    if (cleanProfileName) {
      this.aliases.set(`name::${cleanProfileName}`, aliasMeta);
    }
    if (reqId || cleanQueryName) {
      this.aliases.set(`req::${reqId}::${cleanQueryName}`, aliasMeta);
    }

    this.persistToStorage();
  }

  public getDepartmentWithMeta(
    departmentId: string,
    viewerUid?: string | null
  ): {
    data: DepartmentDashboardPayload;
    cachedAt: number;
    expiresAt: number;
  } | null {
    this.ensureHydrated();
    const cleanId = String(departmentId || '').trim();
    if (!cleanId) return null;

    const entry = this.departments.get(cleanId);
    if (!entry) return null;

    if (Date.now() >= entry.expiresAt) {
      this.departments.delete(cleanId);
      this.persistToStorage();
      return null;
    }

    return {
      data: {
        ...entry.data,
        isOwner: Boolean(viewerUid && entry.data.department.ownerUid === viewerUid),
      },
      cachedAt: entry.cachedAt,
      expiresAt: entry.expiresAt,
    };
  }

  public getDepartment(
    departmentId: string,
    viewerUid?: string | null
  ): DepartmentDashboardPayload | null {
    return this.getDepartmentWithMeta(departmentId, viewerUid)?.data || null;
  }

  public isDepartmentPrefetchNeeded(
    departmentId: string,
    serverCacheUpdatedAt?: string
  ): boolean {
    const existing = this.getDepartmentWithMeta(departmentId, null);
    if (!existing) return true;
    if (serverCacheUpdatedAt) {
      const serverTs = Date.parse(serverCacheUpdatedAt);
      const localTs = Date.parse(existing.data.lastUpdatedAt || '');
      if (Number.isFinite(serverTs)) {
        if (!Number.isFinite(localTs) || serverTs > localTs) {
          return true;
        }
      }
    }
    return false;
  }

  public setDepartment(
    payload: DepartmentDashboardPayload,
    expiresAtOverride?: number
  ): void {
    this.ensureHydrated();
    const cleanId = String(payload.department?.departmentId || '').trim();
    if (!cleanId) return;

    const cachedAt = Date.now();
    const maxExpiresAt = cachedAt + CLIENT_DEPARTMENT_CACHE_TTL_MS;
    const expiresAt =
      typeof expiresAtOverride === 'number' && expiresAtOverride > cachedAt
        ? Math.min(expiresAtOverride, maxExpiresAt)
        : maxExpiresAt;

    const viewerNeutral: DepartmentDashboardPayload = {
      ...payload,
      isOwner: false,
    };

    this.departments.set(cleanId, {
      cachedAt,
      expiresAt,
      data: viewerNeutral,
    });

    this.persistToStorage();
  }

  public invalidateDepartment(departmentId: string): void {
    this.ensureHydrated();
    const cleanId = String(departmentId || '').trim();
    if (!cleanId) return;
    if (this.departments.delete(cleanId)) {
      this.persistToStorage();
    }
  }

  public getCachedDepartmentList(): DepartmentSummary[] | null {
    if (!this.departmentListCache) return null;
    if (Date.now() - this.departmentListCache.cachedAt >= DEPARTMENT_LIST_TTL_MS) {
      this.departmentListCache = null;
      return null;
    }
    return this.departmentListCache.data;
  }

  public setCachedDepartmentList(list: DepartmentSummary[]): void {
    this.departmentListCache = {
      cachedAt: Date.now(),
      data: list,
    };
  }

  public invalidateDepartmentList(): void {
    this.departmentListCache = null;
  }
}

export const clientDailyCache = new ClientDailyCache();
