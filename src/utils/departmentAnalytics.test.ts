import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateDepartmentResearcherProfiles,
  slugifyDepartmentId,
  DepartmentSummary,
} from './departmentAnalytics';
import { ResearcherProfile } from './scholarAnalytics';

function makeFacultyProfile(
  scholarUserId: string,
  name: string,
  totalCitations: number,
  hIndex: number,
  publications: ResearcherProfile['publications']
): ResearcherProfile {
  return {
    id: `scholar-${scholarUserId}`,
    scholarUserId,
    scholarUrl: `https://scholar.google.com/citations?user=${scholarUserId}&hl=en`,
    name,
    affiliation: 'Professor, Dept. of EEE, Green University of Bangladesh',
    homeUniversityId: 'green-university-of-bangladesh',
    homeUniversity: 'Green University of Bangladesh',
    homeCity: 'Dhaka',
    homeCountry: 'Bangladesh',
    homeLat: 23.79,
    homeLng: 90.41,
    verifiedDomain: 'green.edu.bd',
    fields: ['Power Systems', 'Renewable Energy'],
    officialMetrics: {
      totalCitations,
      hIndex,
      i10Index: publications.filter((p) => p.citations >= 10).length,
      citationsByYear: { 2024: Math.floor(totalCitations * 0.4), 2025: Math.ceil(totalCitations * 0.6) },
    },
    publications,
  };
}

const baseDept: DepartmentSummary = {
  departmentId: 'dept_gub_eee_01',
  departmentName: 'Department of Electrical & Electronic Engineering',
  universityName: 'Green University of Bangladesh',
  logoUrl: 'https://example.edu/eee-logo.png',
  ownerUid: 'owner_1',
  ownerName: 'Chair',
  facultyCount: 2,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

test('slugifyDepartmentId creates Firestore-safe ID matching ^[a-zA-Z0-9_-]+$', () => {
  const id = slugifyDepartmentId(
    'Massachusetts Institute of Technology (MIT)',
    'Electrical Engineering & Computer Science!',
    'abc12'
  );
  assert.match(id, /^[a-zA-Z0-9_\-]+$/);
  assert.ok(id.length >= 10 && id.length <= 120);
});

test('aggregateDepartmentResearcherProfiles deduplicates shared faculty publications without double-counting citations', () => {
  const profA = makeFacultyProfile('facA', 'Dr. Alice', 100, 2, [
    {
      id: 'p1',
      title: 'Smart Microgrid Optimization in Urban Grids',
      year: 2024,
      citations: 40,
      venue: 'IEEE Access',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'First Author',
      openAccess: true,
      doi: '10.1109/access.2024.001',
      coAuthors: [],
    },
    {
      id: 'p2',
      title: 'Solar PV Forecasting Using Deep LSTMs',
      year: 2023,
      citations: 60,
      venue: 'Applied Energy',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'Corresponding Author',
      openAccess: false,
      coAuthors: [],
    },
  ]);

  const profB = makeFacultyProfile('facB', 'Dr. Bob', 55, 2, [
    {
      id: 'b1',
      title: 'Smart Microgrid Optimization in Urban Grids',
      year: 2024,
      citations: 40,
      venue: 'IEEE Access',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'Co-Author',
      openAccess: true,
      doi: 'https://doi.org/10.1109/ACCESS.2024.001',
      coAuthors: [],
    },
    {
      id: 'b2',
      title: 'Harmonic Mitigation in Distribution Feeders',
      year: 2025,
      citations: 15,
      venue: 'Energy Reports',
      quartile: 'Q2',
      type: 'Journal',
      authorshipRole: 'First Author',
      openAccess: true,
      coAuthors: [],
    },
  ]);

  const dashboard = aggregateDepartmentResearcherProfiles(
    baseDept,
    [
      {
        record: { scholarUserId: 'facA', departmentId: baseDept.departmentId, name: 'Dr. Alice' },
        profile: profA,
        syncedAt: '2026-12-09T00:00:00.000Z',
      },
      {
        record: { scholarUserId: 'facB', departmentId: baseDept.departmentId, name: 'Dr. Bob' },
        profile: profB,
        syncedAt: '2026-12-09T00:00:00.000Z',
      },
    ],
    'owner_1'
  );

  assert.equal(dashboard.metrics.facultyCount, 2);
  assert.equal(dashboard.metrics.combinedPublicationsRaw, 4);
  assert.equal(dashboard.metrics.deduplicatedPublications, 3);
  assert.equal(dashboard.metrics.facultyCombinedCitations, 155);
  assert.equal(dashboard.metrics.deduplicatedCitations, 115); // 60 + 40 + 15
  assert.equal(dashboard.metrics.departmentHIndex, 3); // 60, 40, 15 -> all >= 3
  assert.equal(dashboard.metrics.departmentI10Index, 3);
  assert.equal(dashboard.isOwner, true);
  assert.equal(dashboard.aggregatedProfile.homeCountry, 'Bangladesh');
});
