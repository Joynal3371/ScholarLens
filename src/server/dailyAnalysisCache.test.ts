import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  DAILY_CACHE_TTL_MS,
  DEPARTMENT_REFRESH_TTL_MS,
  STALE_DEPARTMENT_RETENTION_MS,
  DailyAnalysisCache,
  type CachedProfilePayload,
} from './dailyAnalysisCache';
import type { DepartmentDashboardPayload } from '../utils/departmentAnalytics';
import type { ResearcherProfile } from '../utils/scholarAnalytics';

function makeProfile(id: string, name: string, citations: number): CachedProfilePayload {
  const profile: ResearcherProfile = {
    id,
    scholarUserId: id,
    scholarUrl: `https://scholar.google.com/citations?user=${id}&hl=en`,
    name,
    affiliation: 'University of Liberal Arts Bangladesh (ULAB)',
    homeUniversityId: 'ulab',
    homeUniversity: 'University of Liberal Arts Bangladesh (ULAB)',
    homeCity: 'Dhaka',
    homeCountry: 'Bangladesh',
    homeLat: 23.75,
    homeLng: 90.37,
    verifiedDomain: 'ulab.edu.bd',
    fields: ['Electrical Engineering'],
    officialMetrics: {
      totalCitations: citations,
      hIndex: 10,
      i10Index: 12,
      citationsByYear: { 2025: 100 },
      papersByYear: { 2025: 4 },
    },
    publications: [],
  };
  return { profile, source: 'live-google-scholar' };
}

function makeDepartmentPayload(
  departmentId: string,
  ownerUid: string,
  citations: number
): DepartmentDashboardPayload {
  const agg = makeProfile(departmentId, 'Department of EEE', citations).profile;
  return {
    department: {
      departmentId,
      departmentName: 'Department of Electrical and Electronic Engineering (EEE)',
      universityName: 'University of Liberal Arts Bangladesh (ULAB)',
      country: 'Bangladesh',
      city: 'Dhaka',
      ownerUid,
      ownerName: 'Joynal Abadin',
      facultyCount: 16,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    aggregatedProfile: agg,
    facultyAnalytics: [],
    metrics: {
      facultyCount: 16,
      deduplicatedPublications: 120,
      combinedPublicationsRaw: 140,
      deduplicatedCitations: citations,
      facultyCombinedCitations: citations + 50,
      departmentHIndex: 25,
      departmentI10Index: 60,
    },
    lastUpdatedAt: '2026-01-01T00:00:00.000Z',
    isOwner: true,
  };
}

test('DailyAnalysisCache serves cached researcher profiles for 24h and expires automatically on the next day', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholarlens-cache-'));
  const cacheFile = path.join(tmpDir, 'daily.json');
  let clock = Date.UTC(2026, 5, 1, 8, 0, 0);

  const cache = new DailyAnalysisCache({
    cacheFilePath: cacheFile,
    ttlMs: DAILY_CACHE_TTL_MS,
    now: () => clock,
    persistDebounceMs: 0,
  });

  const day1Profile = makeProfile('be8uiCkAAAAJ', 'ASM Shihavuddin', 2500);
  cache.setProfile(day1Profile, {
    requestedUserId: 'be8uiCkAAAAJ',
    queryName: 'ASM Shihavuddin',
  });

  clock += 12 * 60 * 60 * 1000;
  const hitById = cache.getProfile('be8uiCkAAAAJ');
  assert.ok(hitById, 'Expected cache hit by Scholar ID within 24 hours');
  assert.equal(hitById.data.profile.officialMetrics?.totalCitations, 2500);

  const hitByName = cache.getProfile('', 'asm shihavuddin');
  assert.ok(hitByName, 'Expected cache hit by researcher name within 24 hours');
  assert.equal(hitByName.data.profile.scholarUserId, 'be8uiCkAAAAJ');

  const reloadedCache = new DailyAnalysisCache({
    cacheFilePath: cacheFile,
    ttlMs: DAILY_CACHE_TTL_MS,
    now: () => clock,
    persistDebounceMs: 0,
  });
  const persistedHit = reloadedCache.getProfile('be8uiCkAAAAJ');
  assert.ok(persistedHit, 'Expected persisted cache hit after restart within 24 hours');

  clock += 12 * 60 * 60 * 1000 + 1000;
  assert.equal(cache.getProfile('be8uiCkAAAAJ'), null, 'Expected profile cache to expire after 24 hours');
  assert.equal(cache.getProfile('', 'asm shihavuddin'), null, 'Expected name alias to expire after 24 hours');

  const day2Profile = makeProfile('be8uiCkAAAAJ', 'ASM Shihavuddin', 2540);
  cache.setProfile(day2Profile, { requestedUserId: 'be8uiCkAAAAJ' });
  const day2Hit = cache.getProfile('be8uiCkAAAAJ');
  assert.ok(day2Hit);
  assert.equal(day2Hit.data.profile.officialMetrics?.totalCitations, 2540);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('DailyAnalysisCache caches department dashboards for 24h, isolates isOwner per viewer, and invalidates on updates', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholarlens-dept-cache-'));
  const cacheFile = path.join(tmpDir, 'daily.json');
  let clock = Date.UTC(2026, 5, 1, 9, 0, 0);

  const cache = new DailyAnalysisCache({
    cacheFilePath: cacheFile,
    ttlMs: DAILY_CACHE_TTL_MS,
    now: () => clock,
    persistDebounceMs: 0,
  });

  const deptId = 'dept_ulab_eee';
  const ownerUid = 'qyswngTMSoY97qWQNlLLQjVWq7E2';
  cache.setDepartment(deptId, makeDepartmentPayload(deptId, ownerUid, 4800));

  clock += 6 * 60 * 60 * 1000;
  const ownerHit = cache.getDepartment(deptId, ownerUid);
  assert.ok(ownerHit);
  assert.equal(ownerHit.data.isOwner, true);
  assert.equal(ownerHit.data.metrics.deduplicatedCitations, 4800);

  const guestHit = cache.getDepartment(deptId, null);
  assert.ok(guestHit);
  assert.equal(guestHit.data.isOwner, false);
  const otherUserHit = cache.getDepartment(deptId, 'someone_else_uid');
  assert.ok(otherUserHit);
  assert.equal(otherUserHit.data.isOwner, false);

  cache.invalidateDepartment(deptId);
  assert.equal(cache.getDepartment(deptId, ownerUid), null);

  cache.setDepartment(deptId, makeDepartmentPayload(deptId, ownerUid, 4950));
  clock += DAILY_CACHE_TTL_MS + 1;
  assert.equal(cache.getDepartment(deptId, ownerUid), null);

  const staleHit = cache.getDepartmentWithStatus(deptId, ownerUid);
  assert.ok(staleHit, 'Expected stale department snapshot to remain available for zero-delay SWR');
  assert.equal(staleHit.isStale, true);
  assert.equal(staleHit.data.isOwner, true);
  assert.equal(staleHit.data.metrics.deduplicatedCitations, 4950);

  cache.pruneExpired();
  assert.ok(
    cache.getDepartmentWithStatus(deptId, null),
    'Expected stale department snapshot to survive pruneExpired within retention window'
  );

  clock += STALE_DEPARTMENT_RETENTION_MS;
  assert.equal(cache.getDepartmentWithStatus(deptId, ownerUid), null);

  cache.setDepartment(deptId, makeDepartmentPayload(deptId, ownerUid, 5100));
  assert.equal(cache.getDepartmentWithStatus(deptId, ownerUid)?.isStale, false);
  cache.invalidateDepartment(deptId);
  assert.equal(cache.getDepartmentWithStatus(deptId, ownerUid), null);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('DailyAnalysisCache getStaleProfile retains expired verified profiles across pruneExpired until stale retention expires', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholarlens-stale-profile-'));
  const cacheFile = path.join(tmpDir, 'daily.json');
  let clock = Date.UTC(2026, 5, 1, 10, 0, 0);

  const cache = new DailyAnalysisCache({
    cacheFilePath: cacheFile,
    ttlMs: DAILY_CACHE_TTL_MS,
    now: () => clock,
    persistDebounceMs: 0,
  });

  const payload = makeProfile('3nI1dHsAAAAJ', 'Joynal Abadin', 0);
  payload.source = 'google-scholar-official';
  cache.setProfile(payload, {
    requestedUserId: '3nI1dHsAAAAJ',
    queryName: 'Joynal Abadin',
  });

  clock += DAILY_CACHE_TTL_MS + 1000;
  assert.equal(
    cache.getProfile('3nI1dHsAAAAJ'),
    null,
    'Expected fresh getProfile to return null once 24h TTL expires'
  );

  cache.pruneExpired();

  const staleById = cache.getStaleProfile('3nI1dHsAAAAJ');
  assert.ok(staleById, 'Expected stale profile snapshot by ID within 7-day retention');
  assert.equal(staleById.isStale, true);
  assert.equal(staleById.data.profile.scholarUserId, '3nI1dHsAAAAJ');

  const staleByName = cache.getStaleProfile('', 'Joynal Abadin');
  assert.ok(staleByName, 'Expected stale profile snapshot by name within 7-day retention');
  assert.equal(staleByName.isStale, true);

  clock += STALE_DEPARTMENT_RETENTION_MS;
  assert.equal(
    cache.getStaleProfile('3nI1dHsAAAAJ'),
    null,
    'Expected stale profile to expire after STALE_DEPARTMENT_RETENTION_MS'
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('DailyAnalysisCache enforces departmentTtlMs independently of 24h profile ttlMs and supports maxAgeMs/expiresAtOverride', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholarlens-dept-ttl-'));
  const cacheFile = path.join(tmpDir, 'daily.json');
  let clock = Date.UTC(2026, 5, 1, 12, 0, 0);

  // Simulate an older persisted department entry whose expiresAt was saved with a 24h TTL
  const initialCache = new DailyAnalysisCache({
    cacheFilePath: cacheFile,
    ttlMs: DAILY_CACHE_TTL_MS,
    now: () => clock,
    persistDebounceMs: 0,
  });
  initialCache.setDepartment('dept_hourly', makeDepartmentPayload('dept_hourly', 'owner_1', 1000));
  initialCache.setProfile(makeProfile('fac_1', 'Dr. One', 500), { requestedUserId: 'fac_1' });

  assert.equal(DEPARTMENT_REFRESH_TTL_MS, 24 * 60 * 60 * 1000);
  assert.equal(DEPARTMENT_REFRESH_TTL_MS, DAILY_CACHE_TTL_MS);
  const customDeptTtlMs = 2 * 60 * 60 * 1000;
  const deptCache = new DailyAnalysisCache({
    cacheFilePath: cacheFile,
    ttlMs: DAILY_CACHE_TTL_MS,
    departmentTtlMs: customDeptTtlMs,
    now: () => clock,
    persistDebounceMs: 0,
  });

  // Before half TTL: both department and profile are fresh (including under maxAgeMs)
  clock += Math.floor(customDeptTtlMs / 2);
  assert.ok(deptCache.getDepartment('dept_hourly', null));
  assert.equal(deptCache.getDepartmentWithStatus('dept_hourly', null)?.isStale, false);
  assert.ok(deptCache.getProfile('fac_1'));
  assert.ok(deptCache.getProfile('fac_1', undefined, customDeptTtlMs));

  // Just past customDeptTtlMs: department is stale and maxAgeMs expires profile, while 24h profile stays fresh
  clock += Math.floor(customDeptTtlMs / 2) + 1000;
  assert.equal(deptCache.getDepartment('dept_hourly', null), null);
  assert.equal(deptCache.getDepartmentWithStatus('dept_hourly', null)?.isStale, true);
  assert.equal(deptCache.getProfile('fac_1', undefined, customDeptTtlMs), null);
  assert.ok(deptCache.getProfile('fac_1'));

  // Progressive partial save with expiresAtOverride = clock keeps snapshot updated but marked stale until complete
  deptCache.setDepartment(
    'dept_hourly',
    makeDepartmentPayload('dept_hourly', 'owner_1', 1250),
    clock
  );
  const partialStatus = deptCache.getDepartmentWithStatus('dept_hourly', null);
  assert.ok(partialStatus);
  assert.equal(partialStatus.data.metrics.deduplicatedCitations, 1250);
  assert.equal(partialStatus.isStale, true);

  // Final save without override restores full DEPARTMENT_REFRESH_TTL_MS freshness
  deptCache.setDepartment('dept_hourly', makeDepartmentPayload('dept_hourly', 'owner_1', 1400));
  const finalStatus = deptCache.getDepartmentWithStatus('dept_hourly', null);
  assert.ok(finalStatus);
  assert.equal(finalStatus.data.metrics.deduplicatedCitations, 1400);
  assert.equal(finalStatus.isStale, false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
