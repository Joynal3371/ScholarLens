import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  aggregateDepartmentResearcherProfiles,
  isSameDepartmentIdentity,
  slugifyDepartmentId,
  DepartmentSummary,
} from './departmentAnalytics';
import { ResearcherProfile } from './scholarAnalytics';
import {
  DepartmentConflictError,
  DepartmentStore,
} from '../server/departmentStore';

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

test('isSameDepartmentIdentity detects duplicate department variants while allowing distinct departments', () => {
  const ulabBase = {
    universityName: 'University of Liberal Arts Bangladesh',
    departmentName: 'Department of Electrical and Electronic Engineering',
  };

  assert.equal(
    isSameDepartmentIdentity(ulabBase, {
      universityName: 'University of Liberal Arts Bangladesh (ULAB)',
      departmentName: 'Department of Electrical and Electronic Engineering (EEE)',
    }),
    true
  );
  assert.equal(
    isSameDepartmentIdentity(ulabBase, {
      universityName: 'ULAB',
      departmentName: 'Dept. of Electrical & Electronic Engineering',
    }),
    true
  );
  assert.equal(
    isSameDepartmentIdentity(ulabBase, {
      universityName: 'University of Liberal Arts Bangladesh',
      departmentName: 'Department of EEE',
    }),
    true
  );

  // Different department at same university is allowed
  assert.equal(
    isSameDepartmentIdentity(ulabBase, {
      universityName: 'University of Liberal Arts Bangladesh',
      departmentName: 'Department of Computer Science and Engineering',
    }),
    false
  );

  // Same department at different university is allowed
  assert.equal(
    isSameDepartmentIdentity(ulabBase, {
      universityName: 'Bangladesh University of Engineering and Technology',
      departmentName: 'Department of Electrical and Electronic Engineering',
    }),
    false
  );

  // Two distinct multi-word departments sharing a 2-letter initialism do NOT collide
  assert.equal(
    isSameDepartmentIdentity(
      { universityName: 'MIT', departmentName: 'Department of Civil Engineering' },
      { universityName: 'MIT', departmentName: 'Department of Computer Engineering' }
    ),
    false
  );
});

test('DepartmentStore blocks duplicate department registration until existing registration is deleted', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dept-store-test-'));
  const mirrorPath = path.join(tmpDir, 'departments.json');
  try {
    const store = new DepartmentStore({
      firestoreDocBase: 'https://invalid.local/documents',
      getBridgeToken: async () => null,
      mirrorFilePath: mirrorPath,
    });

    const created = await store.createDepartment({
      universityName: 'University of Liberal Arts Bangladesh',
      departmentName: 'Department of Electrical and Electronic Engineering',
      ownerUid: 'owner_ulab',
      ownerName: 'Joynal Abadin',
      faculty: [{ scholarUserId: 'be8uiCkAAAAJ', name: 'ASM Shihavuddin' }],
    });

    // Exact or parenthetical/acronym duplicate must be rejected with 409
    await assert.rejects(
      () =>
        store.createDepartment({
          universityName: 'University of Liberal Arts Bangladesh (ULAB)',
          departmentName: 'Department of Electrical and Electronic Engineering (EEE)',
          ownerUid: 'other_user',
          ownerName: 'Other User',
          faculty: [{ scholarUserId: 'be8uiCkAAAAJ', name: 'ASM Shihavuddin' }],
        }),
      (err: unknown) => err instanceof DepartmentConflictError && err.statusCode === 409
    );

    // Different department at the same university succeeds
    const cse = await store.createDepartment({
      universityName: 'University of Liberal Arts Bangladesh',
      departmentName: 'Department of Computer Science and Engineering',
      ownerUid: 'owner_ulab',
      ownerName: 'Joynal Abadin',
      faculty: [{ scholarUserId: 'aoMPQTUAAAAJ', name: 'Prof. Kibria' }],
    });

    // Renaming another department to collide with EEE is also rejected
    await assert.rejects(
      () =>
        store.updateDepartment(cse.departmentId, 'owner_ulab', {
          departmentName: 'Dept. of EEE',
        }),
      (err: unknown) => err instanceof DepartmentConflictError && err.statusCode === 409
    );

    // After deleting the original EEE registration, creating EEE again is allowed
    await store.deleteDepartment(created.departmentId, 'owner_ulab');
    const recreated = await store.createDepartment({
      universityName: 'University of Liberal Arts Bangladesh (ULAB)',
      departmentName: 'Department of Electrical and Electronic Engineering (EEE)',
      ownerUid: 'owner_ulab',
      ownerName: 'Joynal Abadin',
      faculty: [{ scholarUserId: 'be8uiCkAAAAJ', name: 'ASM Shihavuddin' }],
    });
    assert.ok(recreated.departmentId);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('aggregateDepartmentResearcherProfiles tags department faculty with isDepartmentFaculty while preserving historical paper institutions', async () => {
  const { aggregateCoAuthors } = await import('./scholarAnalytics');

  const ulabDept: DepartmentSummary = {
    ...baseDept,
    departmentId: 'dept_ulab_eee_authors',
    departmentName: 'Department of Electrical and Electronic Engineering',
    universityName: 'University of Liberal Arts Bangladesh',
    country: 'Bangladesh',
    city: 'Dhaka',
  };

  const facLead = makeFacultyProfile('leadId', 'Prof. ASM Shihavuddin', 300, 12, [
    {
      id: 'l1',
      title: 'Deep Learning for Grid Stability',
      year: 2025,
      citations: 50,
      venue: 'IEEE Transactions on Smart Grid',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'First Author',
      openAccess: true,
      authorAffiliation: {
        name: 'ASM Shihavuddin',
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
      coAuthors: [
        {
          name: 'Dr. External Collaborator',
          universityId: 'green-univ',
          universityName: 'Green University of Bangladesh',
          city: 'Dhaka',
          country: 'Bangladesh',
          countryCode: 'BD',
          continent: 'Asia',
          lat: 23.79,
          lng: 90.41,
          isHomeInstitution: false,
        },
      ],
    },
    {
      id: 'l2',
      title: 'Solar Microgrid Diagnostics',
      year: 2024,
      citations: 40,
      venue: 'Energy Reports',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'Corresponding Author',
      openAccess: true,
      coAuthors: [],
    },
    {
      id: 'l3',
      title: 'Wind Turbine Anomaly Detection',
      year: 2019,
      citations: 30,
      venue: 'Renewable Energy',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'First Author',
      openAccess: false,
      authorAffiliation: {
        name: 'ASM Shihavuddin',
        universityId: 'dtu-dk',
        universityName: 'Technical University of Denmark',
        city: 'Kongens Lyngby',
        country: 'Denmark',
        countryCode: 'DK',
        continent: 'Europe',
        lat: 55.78,
        lng: 12.52,
        isHomeInstitution: true,
      },
      coAuthors: [
        {
          name: 'Dr. External Collaborator',
          universityId: 'green-univ',
          universityName: 'Green University of Bangladesh',
          city: 'Dhaka',
          country: 'Bangladesh',
          countryCode: 'BD',
          continent: 'Asia',
          lat: 23.79,
          lng: 90.41,
          isHomeInstitution: false,
        },
      ],
    },
  ]);

  const facSecond = makeFacultyProfile('secId', 'Dr. Second Faculty', 100, 6, [
    {
      id: 's1',
      title: 'Deep Learning for Grid Stability',
      year: 2025,
      citations: 50,
      venue: 'IEEE Transactions on Smart Grid',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'Co-Author',
      openAccess: true,
      coAuthors: [
        {
          name: 'Prof. ASM Shihavuddin',
          universityId: 'older-university',
          universityName: 'Previous University',
          city: 'Dhaka',
          country: 'Bangladesh',
          countryCode: 'BD',
          continent: 'Asia',
          lat: 23.79,
          lng: 90.41,
          isHomeInstitution: false,
        },
      ],
    },
  ]);

  const dashboard = aggregateDepartmentResearcherProfiles(
    ulabDept,
    [
      {
        record: { scholarUserId: 'leadId', departmentId: ulabDept.departmentId, name: 'Prof. ASM Shihavuddin' },
        profile: facLead,
        syncedAt: '2026-12-11T00:00:00.000Z',
      },
      {
        record: { scholarUserId: 'secId', departmentId: ulabDept.departmentId, name: 'Dr. Second Faculty' },
        profile: facSecond,
        syncedAt: '2026-12-11T00:00:00.000Z',
      },
    ],
    null
  );

  // Verify historical paper affiliation is NOT overwritten by the professor's current department university
  const windPaper = dashboard.aggregatedProfile.publications.find((p) =>
    /Wind Turbine Anomaly Detection/i.test(p.title)
  );
  assert.ok(windPaper, 'Historical 2019 paper should exist in aggregated profile');
  assert.equal(
    windPaper.authorAffiliation?.universityName,
    'Technical University of Denmark',
    'Historical paper institution must remain Technical University of Denmark'
  );
  assert.equal(
    windPaper.authorAffiliation?.isHomeInstitution,
    false,
    'Historical institution must not become home university orange dot'
  );
  assert.equal(
    windPaper.authorAffiliation?.isDepartmentFaculty,
    true,
    'Department author on historical paper must still be tagged isDepartmentFaculty=true'
  );
  const windLeadCoAuthor = windPaper.coAuthors.find((ca) => /ASM Shihavuddin/i.test(ca.name));
  assert.equal(windLeadCoAuthor?.universityName, 'Technical University of Denmark');
  assert.equal(windLeadCoAuthor?.isDepartmentFaculty, true);
  assert.equal(windLeadCoAuthor?.isHomeInstitution, false);

  const authors = aggregateCoAuthors(
    dashboard.aggregatedProfile.publications,
    dashboard.aggregatedProfile.name
  );

  const leadAuthor = authors.find((a) => a.name === 'ASM Shihavuddin');
  const secondAuthor = authors.find((a) => a.name === 'Second Faculty');
  const extAuthor = authors.find((a) => a.name === 'External Collaborator');

  assert.ok(leadAuthor, 'Department lead faculty must appear in aggregated authors');
  assert.equal(authors[0].name, 'ASM Shihavuddin', 'Top department author should rank #1');
  assert.equal(leadAuthor.paperCount, 3, 'Department author should count all 3 authored papers');
  assert.equal(leadAuthor.totalCitations, 120);
  assert.equal(leadAuthor.isDepartmentFaculty, true, 'Department faculty must be marked isDepartmentFaculty=true');
  assert.equal(leadAuthor.isHomeInstitution, true, 'Current home paper marks isHomeInstitution=true');
  assert.match(leadAuthor.universityName, /University of Liberal Arts Bangladesh/i);

  assert.ok(secondAuthor, 'Second department faculty must appear in aggregated authors');
  assert.equal(secondAuthor.isDepartmentFaculty, true);
  assert.equal(secondAuthor.paperCount, 1);

  assert.ok(extAuthor, 'External collaborator should still appear in coAuthors list');
  assert.equal(Boolean(extAuthor.isDepartmentFaculty), false, 'External collaborator must NOT be marked isDepartmentFaculty');
  assert.equal(Boolean(extAuthor.isHomeInstitution), false, 'External collaborator must not be highlighted as home university');
  assert.equal(extAuthor.paperCount, 2);
});



