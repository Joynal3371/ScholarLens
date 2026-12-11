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

test('aggregateDepartmentResearcherProfiles marks ONLY the department university as home institution (single orange dot)', async () => {
  const { aggregateUniversityCollaborations } = await import('./scholarAnalytics');
  const ulabDept: DepartmentSummary = {
    ...baseDept,
    departmentId: 'dept_ulab_eee',
    departmentName: 'Department of Electrical and Electronic Engineering (EEE)',
    universityName: 'University of Liberal Arts Bangladesh (ULAB)',
    country: 'Bangladesh',
    city: 'Dhaka',
  };

  const facOnLeave = makeFacultyProfile('facUS', 'Lecturer On Leave', 30, 1, [
    {
      id: 'us1',
      title: 'Photonic Interconnects',
      year: 2025,
      citations: 30,
      venue: 'IEEE Photonics',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'First Author',
      openAccess: true,
      authorAffiliation: {
        name: 'Lecturer On Leave',
        universityId: 'mit-us',
        universityName: 'Massachusetts Institute of Technology',
        city: 'Cambridge',
        country: 'United States',
        countryCode: 'US',
        continent: 'North America',
        lat: 42.36,
        lng: -71.09,
        isHomeInstitution: true,
      },
      coAuthors: [
        {
          name: 'Prof. UK Collaborator',
          universityId: 'imperial-uk',
          universityName: 'Imperial College London',
          city: 'London',
          country: 'United Kingdom',
          countryCode: 'GB',
          continent: 'Europe',
          lat: 51.49,
          lng: -0.17,
          isHomeInstitution: true,
        },
        {
          name: 'Dr. ULAB Colleague',
          universityId: 'ulab',
          universityName: 'University of Liberal Arts Bangladesh',
          city: 'Dhaka',
          country: 'Bangladesh',
          countryCode: 'BD',
          continent: 'Asia',
          lat: 23.75,
          lng: 90.37,
          isHomeInstitution: true,
        },
      ],
    },
  ]);
  facOnLeave.homeUniversityId = 'mit-us';
  facOnLeave.homeUniversity = 'Massachusetts Institute of Technology';
  facOnLeave.homeCity = 'Cambridge';
  facOnLeave.homeCountry = 'United States';
  facOnLeave.homeLat = 42.36;
  facOnLeave.homeLng = -71.09;

  const facUlab = makeFacultyProfile('facULAB', 'Prof. ULAB', 50, 2, []);
  facUlab.homeUniversityId = 'ulab';
  facUlab.homeUniversity = 'University of Liberal Arts Bangladesh';
  facUlab.homeCity = 'Dhaka';
  facUlab.homeCountry = 'Bangladesh';
  facUlab.homeLat = 23.75;
  facUlab.homeLng = 90.37;

  const dashboard = aggregateDepartmentResearcherProfiles(
    ulabDept,
    [
      {
        record: { scholarUserId: 'facUS', departmentId: ulabDept.departmentId, name: 'Lecturer On Leave' },
        profile: facOnLeave,
        syncedAt: '2026-12-11T00:00:00.000Z',
      },
      {
        record: { scholarUserId: 'facULAB', departmentId: ulabDept.departmentId, name: 'Prof. ULAB' },
        profile: facUlab,
        syncedAt: '2026-12-11T00:00:00.000Z',
      },
    ],
    null
  );

  const universities = aggregateUniversityCollaborations(
    dashboard.aggregatedProfile.publications,
    dashboard.aggregatedProfile
  );
  const homeUnis = universities.filter(
    (u) => u.isHomeInstitution || u.universityId === dashboard.aggregatedProfile.homeUniversityId
  );

  assert.equal(homeUnis.length, 1);
  assert.match(homeUnis[0].universityName, /University of Liberal Arts Bangladesh/i);
  assert.equal(
    universities.some((u) => /Massachusetts Institute/i.test(u.universityName) && u.isHomeInstitution),
    false
  );
  assert.equal(
    universities.some((u) => /Imperial College/i.test(u.universityName) && u.isHomeInstitution),
    false
  );
});

