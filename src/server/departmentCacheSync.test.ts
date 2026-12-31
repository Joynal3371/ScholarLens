import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DAILY_CACHE_TTL_MS, DailyAnalysisCache } from './dailyAnalysisCache';
import {
  syncDepartmentPayloadWithCache,
  type FallbackProfileCacheEntry,
} from './departmentCacheSync';
import {
  aggregateDepartmentResearcherProfiles,
  reconstructFacultyProfileFromDepartmentPayload,
  type DepartmentSummary,
} from '../utils/departmentAnalytics';
import type { ResearcherProfile } from '../utils/scholarAnalytics';

function makeResearcherProfile(
  id: string,
  name: string,
  citations: number,
  paperTitle: string
): ResearcherProfile {
  return {
    id,
    scholarUserId: id,
    scholarUrl: `https://scholar.google.com/citations?user=${id}&hl=en`,
    name,
    affiliation: 'Green University of Bangladesh',
    homeUniversityId: 'green-university-of-bangladesh',
    homeUniversity: 'Green University of Bangladesh',
    homeCity: 'Dhaka',
    homeCountry: 'Bangladesh',
    homeLat: 23.78,
    homeLng: 90.4,
    verifiedDomain: 'green.edu.bd',
    fields: ['Electrical Engineering'],
    officialMetrics: {
      totalCitations: citations,
      hIndex: citations >= 100 ? 10 : 2,
      i10Index: citations >= 100 ? 10 : 1,
      citationsByYear: { 2025: citations },
      papersByYear: { 2025: 1 },
    },
    publications: [
      {
        id: `pub-${id}-1`,
        title: paperTitle,
        year: 2025,
        citations,
        venue: 'IEEE Access',
        type: 'Journal',
        quartile: 'Q1',
        doi: `10.1109/TEST.${id}.1`,
        authorPosition: 1,
        authorshipRole: 'First Author',
        openAccess: false,
        authorAffiliation: {
          name,
          scholarUserId: id,
          universityName: 'Green University of Bangladesh',
          universityId: 'green-university-of-bangladesh',
          country: 'Bangladesh',
          countryCode: 'BD',
          continent: 'Asia',
          city: 'Dhaka',
          lat: 23.78,
          lng: 90.4,
          isHomeInstitution: true,
        },
        coAuthors: [],
      },
    ],
  };
}

test('syncDepartmentPayloadWithCache syncs newer individual researcher updates and reconstructs evicted faculty cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholarlens-sync-test-'));
  const cacheFile = path.join(tmpDir, 'daily.json');
  let clock = Date.UTC(2026, 6, 1, 10, 0, 0);

  const cache = new DailyAnalysisCache({
    cacheFilePath: cacheFile,
    ttlMs: DAILY_CACHE_TTL_MS,
    now: () => clock,
    persistDebounceMs: 0,
  });

  const dept: DepartmentSummary = {
    departmentId: 'dept_gub_test',
    departmentName: 'Department of EEE',
    universityName: 'Green University of Bangladesh',
    country: 'Bangladesh',
    city: 'Dhaka',
    ownerUid: 'owner_1',
    ownerName: 'Chair',
    facultyCount: 2,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    faculty: [
      {
        scholarUserId: 'fac_alpha',
        departmentId: 'dept_gub_test',
        name: 'Faculty Alpha',
        sortOrder: 0,
      },
      {
        scholarUserId: 'fac_beta',
        departmentId: 'dept_gub_test',
        name: 'Faculty Beta',
        sortOrder: 1,
      },
    ],
  };

  // Seed department at t0 with fac_alpha live (300 cites) and fac_beta initially unavailable
  const alphaProfT0 = makeResearcherProfile(
    'fac_alpha',
    'Faculty Alpha',
    300,
    'Power Electronics Modulation'
  );
  const initialAgg = aggregateDepartmentResearcherProfiles(dept, [
    {
      record: dept.faculty![0],
      profile: alphaProfT0,
      syncedAt: new Date(clock).toISOString(),
    },
    {
      record: dept.faculty![1],
      profile: null,
      syncedAt: new Date(clock).toISOString(),
    },
  ]);
  cache.setDepartment(dept.departmentId, initialAgg, clock - 1);

  // Notice fac_alpha is NOT in standalone dailyAnalysisCache.profiles (simulates LRU eviction)
  const reconstructedAlpha = reconstructFacultyProfileFromDepartmentPayload(
    initialAgg,
    dept.faculty![0]
  );
  assert.ok(reconstructedAlpha, 'Expected live faculty to be reconstructed from department snapshot');
  assert.equal(reconstructedAlpha.profile.officialMetrics?.totalCitations, 300);
  assert.equal(reconstructedAlpha.profile.publications.length, 1);

  // Later at t1, an individual lookup loads fac_beta via OpenAlex fallback (26 cites)
  clock += 30_000;
  const fallbackMap = new Map<string, FallbackProfileCacheEntry>([
    [
      'fac_beta',
      {
        timestamp: clock,
        data: {
          source: 'openalex-official',
          profile: makeResearcherProfile(
            'fac_beta',
            'Faculty Beta',
            26,
            'Smart Grid Optimization'
          ),
        },
      },
    ],
  ]);

  const staleEntry = cache.getDepartmentWithStatus(dept.departmentId, null);
  assert.ok(staleEntry);

  const syncedFromFallback = syncDepartmentPayloadWithCache(dept, staleEntry, {
    dailyCache: cache,
    fallbackProfiles: fallbackMap,
    profileMaxAgeMs: DAILY_CACHE_TTL_MS,
    now: clock,
  });

  assert.ok(syncedFromFallback, 'Expected fallback profile recovery to trigger immediate sync');
  assert.equal(syncedFromFallback.isStale, true, 'Expected OpenAlex fallback + reconstructed profile to stay marked stale');
  assert.equal(syncedFromFallback.allFreshOfficial, false);
  assert.equal(syncedFromFallback.payload.metrics.deduplicatedPublications, 2);
  assert.equal(syncedFromFallback.payload.metrics.deduplicatedCitations, 326);
  assert.equal(
    syncedFromFallback.payload.facultyAnalytics.filter((f) => f.syncStatus === 'live').length,
    2,
    'Expected both fac_alpha (reconstructed) and fac_beta (OpenAlex fallback) to be live'
  );

  // Later at t2, individual lookups fetch BOTH researchers officially from Google Scholar
  clock += 60_000;
  cache.setProfile(
    {
      source: 'google-scholar-official',
      profile: makeResearcherProfile(
        'fac_alpha',
        'Faculty Alpha',
        312,
        'Power Electronics Modulation'
      ),
    },
    { requestedUserId: 'fac_alpha', queryName: 'Faculty Alpha' }
  );
  cache.setProfile(
    {
      source: 'google-scholar-official',
      profile: makeResearcherProfile(
        'fac_beta',
        'Faculty Beta',
        29,
        'Smart Grid Optimization'
      ),
    },
    { requestedUserId: 'fac_beta', queryName: 'Faculty Beta' }
  );

  const latestMeta = cache.getDepartmentWithStatus(dept.departmentId, 'owner_1');
  assert.ok(latestMeta);
  const syncedFullOfficial = syncDepartmentPayloadWithCache(dept, latestMeta, {
    dailyCache: cache,
    fallbackProfiles: new Map(),
    profileMaxAgeMs: DAILY_CACHE_TTL_MS,
    viewerUid: 'owner_1',
    now: clock,
  });

  assert.ok(syncedFullOfficial);
  assert.equal(syncedFullOfficial.allFreshOfficial, true);
  assert.equal(syncedFullOfficial.isStale, false, 'Expected promotion to fresh 24h HIT once all faculty are official');
  assert.equal(syncedFullOfficial.payload.metrics.deduplicatedCitations, 341);
  assert.equal(syncedFullOfficial.payload.isOwner, true);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('syncDepartmentPayloadWithCache detects metric drift even if individual cache timestamp is older than snapshot timestamp', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholarlens-drift-test-'));
  const cacheFile = path.join(tmpDir, 'daily.json');
  let clock = Date.UTC(2026, 6, 2, 12, 0, 0);

  const cache = new DailyAnalysisCache({
    cacheFilePath: cacheFile,
    ttlMs: DAILY_CACHE_TTL_MS,
    now: () => clock,
    persistDebounceMs: 0,
  });

  const dept: DepartmentSummary = {
    departmentId: 'dept_drift_test',
    departmentName: 'Department of EEE',
    universityName: 'ULAB',
    country: 'Bangladesh',
    city: 'Dhaka',
    ownerUid: 'owner_2',
    ownerName: 'Chair',
    facultyCount: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    faculty: [
      {
        scholarUserId: 'fac_one',
        departmentId: 'dept_drift_test',
        name: 'Faculty One',
        sortOrder: 0,
      },
    ],
  };

  // Individual profile is cached at t0 with 500 citations
  cache.setProfile(
    {
      source: 'google-scholar-official',
      profile: makeResearcherProfile('fac_one', 'Faculty One', 500, 'Clean Energy Control'),
    },
    { requestedUserId: 'fac_one', queryName: 'Faculty One' }
  );

  // Department snapshot is saved later at t1 with older 450 citation count
  clock += 10_000;
  const staleSnap = aggregateDepartmentResearcherProfiles(dept, [
    {
      record: dept.faculty![0],
      profile: makeResearcherProfile('fac_one', 'Faculty One', 450, 'Clean Energy Control'),
      syncedAt: new Date(clock).toISOString(),
    },
  ]);
  cache.setDepartment(dept.departmentId, staleSnap, clock - 1);

  const meta = cache.getDepartmentWithStatus(dept.departmentId, null);
  assert.ok(meta);

  const synced = syncDepartmentPayloadWithCache(dept, meta, {
    dailyCache: cache,
    profileMaxAgeMs: DAILY_CACHE_TTL_MS,
    now: clock,
  });

  assert.ok(synced, 'Expected citation drift to trigger resync even when snapshot timestamp is newer');
  assert.equal(synced.allFreshOfficial, true);
  assert.equal(synced.isStale, false);
  assert.equal(synced.payload.metrics.deduplicatedCitations, 500);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
