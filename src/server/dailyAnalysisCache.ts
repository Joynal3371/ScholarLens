import fs from 'fs';
import path from 'path';
import type { ResearcherProfile } from '../utils/scholarAnalytics';
import type { DepartmentDashboardPayload } from '../utils/departmentAnalytics';

export const DAILY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const DEPARTMENT_REFRESH_TTL_MS = DAILY_CACHE_TTL_MS;
export const STALE_DEPARTMENT_RETENTION_MS = 7 * DAILY_CACHE_TTL_MS;
const CACHE_SCHEMA_VERSION = 4;
const DEFAULT_MAX_PROFILES = 1000;
const DEFAULT_MAX_DEPARTMENTS = 100;

export interface CachedProfilePayload {
  profile: ResearcherProfile;
  source: string;
  [key: string]: unknown;
}

interface CacheEntry<T> {
  cachedAt: number;
  expiresAt: number;
  data: T;
}

interface PersistedDailyCache {
  schemaVersion: number;
  profiles: Record<string, CacheEntry<CachedProfilePayload>>;
  nameAliases: Record<string, { targetKey: string; expiresAt: number }>;
  departments: Record<string, CacheEntry<DepartmentDashboardPayload>>;
}

export interface DailyAnalysisCacheOptions {
  cacheFilePath?: string;
  ttlMs?: number;
  departmentTtlMs?: number;
  now?: () => number;
  maxProfiles?: number;
  maxDepartments?: number;
  persistDebounceMs?: number;
}

function normalizeLookupKey(raw?: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export class DailyAnalysisCache {
  private readonly cacheFilePath: string;
  private readonly ttlMs: number;
  private readonly departmentTtlMs: number;
  private readonly now: () => number;
  private readonly maxProfiles: number;
  private readonly maxDepartments: number;
  private readonly persistDebounceMs: number;

  private profiles = new Map<string, CacheEntry<CachedProfilePayload>>();
  private nameAliases = new Map<string, { targetKey: string; expiresAt: number }>();
  private departments = new Map<string, CacheEntry<DepartmentDashboardPayload>>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: DailyAnalysisCacheOptions = {}) {
    this.cacheFilePath =
      options.cacheFilePath ||
      path.join(process.cwd(), 'src/data/dailyAnalysisCache.json');
    this.ttlMs =
      typeof options.ttlMs === 'number' && options.ttlMs > 0
        ? options.ttlMs
        : DAILY_CACHE_TTL_MS;
    this.departmentTtlMs =
      typeof options.departmentTtlMs === 'number' && options.departmentTtlMs > 0
        ? options.departmentTtlMs
        : this.ttlMs;
    this.now = options.now || (() => Date.now());
    this.maxProfiles = options.maxProfiles || DEFAULT_MAX_PROFILES;
    this.maxDepartments = options.maxDepartments || DEFAULT_MAX_DEPARTMENTS;
    this.persistDebounceMs =
      typeof options.persistDebounceMs === 'number' ? options.persistDebounceMs : 1500;

    this.loadFromDisk();
    this.pruneExpired();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.cacheFilePath)) return;
      const raw = fs.readFileSync(this.cacheFilePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<PersistedDailyCache>;
      if (!parsed || parsed.schemaVersion !== CACHE_SCHEMA_VERSION) {
        return;
      }

      if (parsed.profiles && typeof parsed.profiles === 'object') {
        for (const [key, entry] of Object.entries(parsed.profiles)) {
          if (
            entry &&
            typeof entry.cachedAt === 'number' &&
            typeof entry.expiresAt === 'number' &&
            entry.data?.profile
          ) {
            this.profiles.set(key, entry);
          }
        }
      }

      if (parsed.nameAliases && typeof parsed.nameAliases === 'object') {
        for (const [alias, meta] of Object.entries(parsed.nameAliases)) {
          if (meta && typeof meta.targetKey === 'string' && typeof meta.expiresAt === 'number') {
            this.nameAliases.set(alias, meta);
          }
        }
      }

      if (parsed.departments && typeof parsed.departments === 'object') {
        for (const [deptId, entry] of Object.entries(parsed.departments)) {
          if (
            entry &&
            typeof entry.cachedAt === 'number' &&
            typeof entry.expiresAt === 'number' &&
            entry.data?.department &&
            entry.data?.aggregatedProfile
          ) {
            this.departments.set(deptId, entry);
          }
        }
      }
    } catch {
      // Ignore corrupt or inaccessible cache file and start clean
    }
  }

  private schedulePersist(): void {
    if (this.persistDebounceMs <= 0) {
      this.flushSync();
      return;
    }
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushSync();
    }, this.persistDebounceMs);
    if (typeof this.persistTimer.unref === 'function') {
      this.persistTimer.unref();
    }
  }

  public flushSync(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    try {
      const dir = path.dirname(this.cacheFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const payload: PersistedDailyCache = {
        schemaVersion: CACHE_SCHEMA_VERSION,
        profiles: Object.fromEntries(this.profiles.entries()),
        nameAliases: Object.fromEntries(this.nameAliases.entries()),
        departments: Object.fromEntries(this.departments.entries()),
      };
      const tmpPath = `${this.cacheFilePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmpPath, this.cacheFilePath);
    } catch {
      // Gracefully skip disk persistence on read-only filesystems
    }
  }

  public pruneExpired(): number {
    const currentNow = this.now();
    let removed = 0;

    for (const [key, entry] of this.profiles.entries()) {
      if (currentNow >= entry.cachedAt + STALE_DEPARTMENT_RETENTION_MS) {
        this.profiles.delete(key);
        removed++;
      }
    }

    for (const [alias, meta] of this.nameAliases.entries()) {
      const targetEntry = this.profiles.get(meta.targetKey);
      if (
        !targetEntry ||
        currentNow >= targetEntry.cachedAt + STALE_DEPARTMENT_RETENTION_MS
      ) {
        this.nameAliases.delete(alias);
        removed++;
      }
    }

    for (const [deptId, entry] of this.departments.entries()) {
      if (currentNow >= entry.cachedAt + STALE_DEPARTMENT_RETENTION_MS) {
        this.departments.delete(deptId);
        removed++;
      }
    }

    if (removed > 0) {
      this.schedulePersist();
    }
    return removed;
  }

  private enforceProfileCap(): void {
    if (this.profiles.size <= this.maxProfiles) return;
    const sorted = Array.from(this.profiles.entries()).sort(
      (a, b) => a[1].cachedAt - b[1].cachedAt
    );
    const excess = this.profiles.size - this.maxProfiles;
    const evictedKeys = new Set<string>();
    for (let i = 0; i < excess; i++) {
      const [key] = sorted[i];
      this.profiles.delete(key);
      evictedKeys.add(key);
    }
    if (evictedKeys.size > 0) {
      for (const [alias, meta] of this.nameAliases.entries()) {
        if (evictedKeys.has(meta.targetKey)) {
          this.nameAliases.delete(alias);
        }
      }
    }
  }

  private enforceDepartmentCap(): void {
    if (this.departments.size <= this.maxDepartments) return;
    const sorted = Array.from(this.departments.entries()).sort(
      (a, b) => a[1].cachedAt - b[1].cachedAt
    );
    const excess = this.departments.size - this.maxDepartments;
    for (let i = 0; i < excess; i++) {
      this.departments.delete(sorted[i][0]);
    }
  }

  public getProfile(
    scholarUserId?: string,
    queryName?: string,
    maxAgeMs?: number
  ): { data: CachedProfilePayload; cachedAt: number; expiresAt: number } | null {
    const currentNow = this.now();
    const cleanId = normalizeLookupKey(scholarUserId);
    const cleanName = normalizeLookupKey(queryName);

    const resolveKey = (candidateKey: string): string | null => {
      if (!candidateKey) return null;
      if (this.profiles.has(candidateKey)) return candidateKey;
      const alias = this.nameAliases.get(candidateKey);
      if (alias) {
        if (currentNow >= alias.expiresAt) {
          return null;
        }
        if (this.profiles.has(alias.targetKey)) {
          return alias.targetKey;
        }
        this.nameAliases.delete(candidateKey);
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

    const effectiveExpiresAt =
      typeof maxAgeMs === 'number' && maxAgeMs > 0
        ? Math.min(entry.expiresAt, entry.cachedAt + maxAgeMs)
        : entry.expiresAt;

    if (currentNow >= effectiveExpiresAt) {
      if (currentNow >= entry.cachedAt + STALE_DEPARTMENT_RETENTION_MS) {
        this.profiles.delete(targetKey);
        for (const [alias, meta] of this.nameAliases.entries()) {
          if (meta.targetKey === targetKey) {
            this.nameAliases.delete(alias);
          }
        }
        this.schedulePersist();
      }
      return null;
    }

    return {
      data: entry.data,
      cachedAt: entry.cachedAt,
      expiresAt: effectiveExpiresAt,
    };
  }

  public getStaleProfile(
    scholarUserId?: string,
    queryName?: string
  ): {
    data: CachedProfilePayload;
    cachedAt: number;
    expiresAt: number;
    isStale: boolean;
  } | null {
    const currentNow = this.now();
    const cleanId = normalizeLookupKey(scholarUserId);
    const cleanName = normalizeLookupKey(queryName);

    const resolveAnyKey = (candidateKey: string): string | null => {
      if (!candidateKey) return null;
      if (this.profiles.has(candidateKey)) return candidateKey;
      const alias = this.nameAliases.get(candidateKey);
      if (alias && this.profiles.has(alias.targetKey)) {
        return alias.targetKey;
      }
      return null;
    };

    const targetKey =
      resolveAnyKey(cleanId) ||
      resolveAnyKey(cleanName ? `name::${cleanName}` : '') ||
      resolveAnyKey(cleanId || cleanName ? `req::${cleanId}::${cleanName}` : '');

    if (!targetKey) return null;
    const entry = this.profiles.get(targetKey);
    if (!entry) return null;
    if (currentNow >= entry.cachedAt + STALE_DEPARTMENT_RETENTION_MS) {
      return null;
    }

    return {
      data: entry.data,
      cachedAt: entry.cachedAt,
      expiresAt: entry.expiresAt,
      isStale: currentNow >= entry.expiresAt,
    };
  }

  public setProfile(
    payload: CachedProfilePayload,
    aliases?: { requestedUserId?: string; queryName?: string }
  ): { cachedAt: number; expiresAt: number } {
    const cachedAt = this.now();
    const expiresAt = cachedAt + this.ttlMs;

    const canonicalId = normalizeLookupKey(
      payload.profile?.scholarUserId || aliases?.requestedUserId
    );
    const cleanQueryName = normalizeLookupKey(aliases?.queryName);
    const cleanProfileName = normalizeLookupKey(payload.profile?.name);
    const canonicalKey =
      canonicalId ||
      (cleanProfileName ? `name::${cleanProfileName}` : '') ||
      (cleanQueryName ? `name::${cleanQueryName}` : '');

    if (!canonicalKey) {
      return { cachedAt, expiresAt };
    }

    this.profiles.set(canonicalKey, {
      cachedAt,
      expiresAt,
      data: payload,
    });

    const aliasMeta = { targetKey: canonicalKey, expiresAt };
    const reqId = normalizeLookupKey(aliases?.requestedUserId);
    if (reqId && reqId !== canonicalKey) {
      this.nameAliases.set(reqId, aliasMeta);
    }
    if (cleanQueryName) {
      this.nameAliases.set(`name::${cleanQueryName}`, aliasMeta);
    }
    if (cleanProfileName) {
      this.nameAliases.set(`name::${cleanProfileName}`, aliasMeta);
    }
    if (reqId || cleanQueryName) {
      this.nameAliases.set(`req::${reqId}::${cleanQueryName}`, aliasMeta);
    }

    this.pruneExpired();
    this.enforceProfileCap();
    this.schedulePersist();
    return { cachedAt, expiresAt };
  }

  public invalidateProfile(scholarUserId: string): void {
    const key = normalizeLookupKey(scholarUserId);
    if (!key) return;
    let changed = this.profiles.delete(key);
    for (const [alias, meta] of this.nameAliases.entries()) {
      if (meta.targetKey === key || alias === key) {
        this.nameAliases.delete(alias);
        changed = true;
      }
    }
    if (changed) {
      this.schedulePersist();
    }
  }

  public listFreshProfiles(): CachedProfilePayload[] {
    const currentNow = this.now();
    const list: CachedProfilePayload[] = [];
    for (const entry of this.profiles.values()) {
      if (currentNow < entry.expiresAt) {
        list.push(entry.data);
      }
    }
    return list;
  }

  private buildViewerSafeDepartment(
    entry: CacheEntry<DepartmentDashboardPayload>,
    viewerUid?: string | null,
    currentOwnerUid?: string
  ): DepartmentDashboardPayload {
    const effectiveOwnerUid = currentOwnerUid || entry.data.department.ownerUid;
    return {
      ...entry.data,
      department:
        currentOwnerUid && currentOwnerUid !== entry.data.department.ownerUid
          ? { ...entry.data.department, ownerUid: currentOwnerUid }
          : entry.data.department,
      isOwner: Boolean(viewerUid && effectiveOwnerUid === viewerUid),
    };
  }

  public getDepartment(
    departmentId: string,
    viewerUid?: string | null,
    currentOwnerUid?: string
  ): { data: DepartmentDashboardPayload; cachedAt: number; expiresAt: number } | null {
    const cleanId = String(departmentId || '').trim();
    if (!cleanId) return null;

    const entry = this.departments.get(cleanId);
    if (!entry) return null;

    const effectiveExpiresAt = Math.min(
      entry.expiresAt,
      entry.cachedAt + this.departmentTtlMs
    );
    const currentNow = this.now();
    if (currentNow >= effectiveExpiresAt) {
      return null;
    }

    return {
      data: this.buildViewerSafeDepartment(entry, viewerUid, currentOwnerUid),
      cachedAt: entry.cachedAt,
      expiresAt: effectiveExpiresAt,
    };
  }

  public getDepartmentWithStatus(
    departmentId: string,
    viewerUid?: string | null,
    currentOwnerUid?: string
  ): {
    data: DepartmentDashboardPayload;
    cachedAt: number;
    expiresAt: number;
    isStale: boolean;
  } | null {
    const cleanId = String(departmentId || '').trim();
    if (!cleanId) return null;

    const entry = this.departments.get(cleanId);
    if (!entry) return null;

    const currentNow = this.now();
    if (currentNow >= entry.cachedAt + STALE_DEPARTMENT_RETENTION_MS) {
      this.departments.delete(cleanId);
      this.schedulePersist();
      return null;
    }

    const effectiveExpiresAt = Math.min(
      entry.expiresAt,
      entry.cachedAt + this.departmentTtlMs
    );

    return {
      data: this.buildViewerSafeDepartment(entry, viewerUid, currentOwnerUid),
      cachedAt: entry.cachedAt,
      expiresAt: effectiveExpiresAt,
      isStale: currentNow >= effectiveExpiresAt,
    };
  }

  public setDepartment(
    departmentId: string,
    payload: DepartmentDashboardPayload,
    expiresAtOverride?: number
  ): { cachedAt: number; expiresAt: number } {
    const cleanId = String(departmentId || '').trim();
    const cachedAt = this.now();
    const expiresAt =
      typeof expiresAtOverride === 'number'
        ? expiresAtOverride
        : cachedAt + this.departmentTtlMs;
    if (!cleanId) return { cachedAt, expiresAt };

    const viewerNeutralPayload: DepartmentDashboardPayload = {
      ...payload,
      isOwner: false,
    };

    this.departments.set(cleanId, {
      cachedAt,
      expiresAt,
      data: viewerNeutralPayload,
    });

    this.pruneExpired();
    this.enforceDepartmentCap();
    this.schedulePersist();
    return { cachedAt, expiresAt };
  }

  public invalidateDepartment(departmentId: string): void {
    const cleanId = String(departmentId || '').trim();
    if (!cleanId) return;
    if (this.departments.delete(cleanId)) {
      this.schedulePersist();
    }
  }
}
