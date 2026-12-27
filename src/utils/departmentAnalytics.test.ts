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

test('isSameResearcherName and aggregateDepartmentResearcherProfiles keep M. M. Naushad Ali distinct from Muhammad Masroor Ali and collapse truncated duplicate papers', async () => {
  const { aggregateCoAuthors, isSameResearcherName } = await import('./scholarAnalytics');
  const { isSameResearcherNameMatch } = await import('../server/openAlexDisambiguation');

  assert.equal(
    isSameResearcherName('Muhammad Masroor Ali', 'M. M. Naushad Ali'),
    false,
    'Client name matcher must not merge Muhammad Masroor Ali with M. M. Naushad Ali'
  );
  assert.equal(
    isSameResearcherNameMatch('Muhammad Masroor Ali', 'M. M. Naushad Ali'),
    false,
    'Server name matcher must not merge Muhammad Masroor Ali with M. M. Naushad Ali'
  );
  assert.equal(
    isSameResearcherName('M. M. Naushad Ali', 'M M Naushad Ali'),
    true
  );
  assert.equal(
    isSameResearcherName('MA Ali', 'M. M. Naushad Ali'),
    false,
    'Compact initials MA Ali must not match M. M. Naushad Ali'
  );
  assert.equal(
    isSameResearcherName('MT Ali', 'M. M. Naushad Ali'),
    false,
    'Compact initials MT Ali must not match M. M. Naushad Ali'
  );
  assert.equal(
    isSameResearcherName('MMN Ali', 'M. M. Naushad Ali'),
    true,
    'Prefix-matching initialism MMN Ali should still match M. M. Naushad Ali'
  );

  const dept: DepartmentSummary = {
    ...baseDept,
    departmentId: 'dept_regression_naushad_joynal',
    universityName: 'University of Liberal Arts Bangladesh',
    departmentName: 'Department of EEE',
    country: 'Bangladesh',
    city: 'Dhaka',
  };

  const facLead = makeFacultyProfile('leadId', 'ASM Shihavuddin', 4092, 30, [
    {
      id: 'gs-143',
      title: 'A 25-year Landsat-derived environmental observation dataset for Narayanganj, Bangladesh, 2001–2025',
      year: 2026,
      citations: 0,
      venue: 'Data in Brief',
      quartile: 'Q2',
      type: 'Journal',
      authorshipRole: 'Corresponding Author',
      openAccess: true,
      coAuthors: [
        {
          name: 'Joynal Abadin',
          scholarUserId: '3nI1dHsAAAAJ',
          universityId: 'green-university-of-bangladesh',
          universityName: 'Green University of Bangladesh',
          city: 'Dhaka',
          country: 'Bangladesh',
          countryCode: 'BD',
          continent: 'Asia',
          lat: 23.81,
          lng: 90.41,
          isHomeInstitution: false,
        },
        {
          name: 'ASM Shihavuddin',
          scholarUserId: 'leadId',
          universityId: 'unlisted',
          universityName: '',
          city: '',
          country: '',
          countryCode: 'UN',
          continent: 'Asia',
          lat: 0,
          lng: 0,
          isHomeInstitution: false,
        },
      ],
    },
    {
      id: 'gs-dtu-2019',
      title: 'Earlier Wind Inspection Paper at DTU',
      year: 2019,
      citations: 100,
      venue: 'Energies',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'First Author',
      openAccess: true,
      authorAffiliation: {
        name: 'ASM Shihavuddin',
        universityId: 'dtu',
        universityName: 'Technical University of Denmark',
        city: 'Lyngby',
        country: 'Denmark',
        countryCode: 'DK',
        continent: 'Europe',
        lat: 55.78,
        lng: 12.52,
        isHomeInstitution: false,
      },
      coAuthors: [],
    },
    {
      id: 'gs-187',
      title: 'A 25-year Landsat-derived environmental observation dataset for Narayanganj, Bangladesh, 2001–',
      year: 2001,
      citations: 0,
      venue: 'Academic Venue',
      quartile: 'Unranked',
      type: 'Journal',
      authorshipRole: 'Co-Author',
      openAccess: false,
      coAuthors: [
        {
          name: 'J Abadin',
          scholarUserId: '3nI1dHsAAAAJ',
          universityId: 'green-university-of-bangladesh',
          universityName: 'Green University of Bangladesh',
          city: 'Dhaka',
          country: 'Bangladesh',
          countryCode: 'BD',
          continent: 'Asia',
          lat: 23.81,
          lng: 90.41,
          isHomeInstitution: false,
        },
      ],
    },
    {
      id: 'gs-masroor',
      title: 'Robust Face Recognition in Partial Occlusion Condition with Enhanced Feature Selection',
      year: 2024,
      citations: 12,
      venue: 'IEEE Access',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'Co-Author',
      openAccess: true,
      coAuthors: [
        {
          name: 'Muhammad Masroor Ali',
          universityId: 'green-university-of-bangladesh',
          universityName: 'Green University of Bangladesh',
          city: 'Dhaka',
          country: 'Bangladesh',
          countryCode: 'BD',
          continent: 'Asia',
          lat: 23.81,
          lng: 90.41,
          isHomeInstitution: false,
        },
      ],
    },
    {
      id: 'gs-naushad-2025',
      title: 'Smart Energy Management Framework Using Edge Intelligence',
      year: 2025,
      citations: 8,
      venue: 'Energy Reports',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'Co-Author',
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
          name: 'M. M. Naushad Ali',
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

  const facNaushad = makeFacultyProfile('l_OkK7IAAAAJ', 'M. M. Naushad  Ali', 830, 17, [
    {
      id: 'n-1',
      title: 'Smart Energy Management Framework Using Edge Intelligence',
      year: 2025,
      citations: 8,
      venue: 'Energy Reports',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'First Author',
      openAccess: true,
      authorAffiliation: {
        name: 'M. M. Naushad Ali',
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
      coAuthors: [],
    },
  ]);

  const dashboard = aggregateDepartmentResearcherProfiles(
    dept,
    [
      {
        record: { scholarUserId: 'leadId', departmentId: dept.departmentId, name: 'ASM Shihavuddin' },
        profile: facLead,
        syncedAt: '2026-12-23T00:00:00.000Z',
      },
      {
        record: { scholarUserId: 'l_OkK7IAAAAJ', departmentId: dept.departmentId, name: 'M. M. Naushad  Ali' },
        profile: facNaushad,
        syncedAt: '2026-12-23T00:00:00.000Z',
      },
    ],
    null
  );

  // Truncated duplicate paper must be merged into complete 2026 Data in Brief record
  const landsatPapers = dashboard.aggregatedProfile.publications.filter((p) =>
    /Landsat-derived environmental observation dataset/i.test(p.title)
  );
  assert.equal(landsatPapers.length, 1, 'Truncated Google Scholar duplicate must collapse into 1 paper');
  assert.equal(landsatPapers[0].year, 2026);
  assert.equal(landsatPapers[0].venue, 'Data in Brief');

  const authors = aggregateCoAuthors(
    dashboard.aggregatedProfile.publications,
    dashboard.aggregatedProfile.name
  );
  const joynal = authors.find((a) => /Joynal Abadin/i.test(a.name));
  assert.equal(joynal?.paperCount, 1, 'Joynal Abadin must show 1 paper, not 2');

  const naushad = authors.find((a) => a.scholarUserId === 'l_OkK7IAAAAJ');
  assert.ok(naushad);
  assert.match(naushad.name, /Naushad\s+Ali/i, 'M. M. Naushad Ali name must not be replaced by Muhammad Masroor Ali');
  assert.match(naushad.universityName, /University of Liberal Arts Bangladesh/i);

  const masroor = authors.find((a) => /Muhammad Masroor Ali/i.test(a.name));
  assert.ok(masroor, 'Muhammad Masroor Ali should remain a separate external co-author');
  assert.notEqual(masroor.scholarUserId, 'l_OkK7IAAAAJ');
  assert.equal(Boolean(masroor.isDepartmentFaculty), false);

  const lead = authors.find((a) => a.scholarUserId === 'leadId');
  assert.ok(lead);
  assert.match(
    lead.universityName,
    /University of Liberal Arts Bangladesh/i,
    'Most recent publication affiliation (2025 ULAB) should beat older 2024/2019 DTU affiliation'
  );
});

test('aggregateDepartmentResearcherProfiles does not bind bare initial co-author aliases to faculty IDs or taint distinct full names', () => {
  const dept: DepartmentSummary = {
    departmentId: 'dept_example_uni_ee',
    ownerUid: 'owner-uid',
    ownerName: 'Owner Name',
    universityName: 'Example University',
    departmentName: 'Electrical Engineering',
    city: 'City',
    country: 'Country',
    facultyCount: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const facAlice = makeFacultyProfile('facAlice', 'Alice Marie Johnson', 10, 1, [
    {
      id: 'p1',
      title: 'Shared Control Systems Architecture',
      year: 2025,
      citations: 10,
      venue: 'Control Journal',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'First Author',
      openAccess: true,
      coAuthors: [
        {
          name: 'A Johnson',
          universityId: 'unlisted',
          universityName: '',
          city: '',
          country: '',
          countryCode: 'UN',
          continent: 'North America',
          lat: 0,
          lng: 0,
          isHomeInstitution: false,
        },
        {
          name: 'Arthur Johnson',
          universityId: 'unlisted',
          universityName: '',
          city: '',
          country: '',
          countryCode: 'UN',
          continent: 'North America',
          lat: 0,
          lng: 0,
          isHomeInstitution: false,
        },
      ],
    },
  ]);

  const dashboard = aggregateDepartmentResearcherProfiles(
    dept,
    [
      {
        record: { scholarUserId: 'facAlice', departmentId: dept.departmentId, name: 'Alice Marie Johnson' },
        profile: facAlice,
        syncedAt: '2026-01-02T00:00:00.000Z',
      },
    ],
    null
  );

  const pub = dashboard.aggregatedProfile.publications[0];
  const bare = pub.coAuthors?.find((ca) => ca.name === 'A Johnson');
  const arthur = pub.coAuthors?.find((ca) => ca.name === 'Arthur Johnson');
  assert.notEqual(bare?.scholarUserId, 'facAlice', 'Bare initial alias must not auto-bind to faculty scholarUserId');
  assert.notEqual(arthur?.scholarUserId, 'facAlice', 'Distinct full name must not inherit faculty scholarUserId');
});

test('aggregateDepartmentResearcherProfiles preserves exact paper author sequence and collapses compact-initial and dual-affiliation duplicates', () => {
  const dept: DepartmentSummary = {
    departmentId: 'dept_example_uni_seq',
    ownerUid: 'owner-uid',
    ownerName: 'Owner Name',
    universityName: 'Example University',
    departmentName: 'Electrical Engineering',
    city: 'City',
    country: 'Country',
    facultyCount: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const makeCa = (name: string, uni = 'Example University') => ({
    name,
    universityId: uni.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    universityName: uni,
    city: 'City',
    country: 'Country',
    countryCode: 'US',
    continent: 'North America' as const,
    lat: 0,
    lng: 0,
    isHomeInstitution: false,
  });

  const facBob = makeFacultyProfile('facBob', 'Bob Middle Smith', 200, 5, [
    {
      id: 'p-seq-1',
      title: 'Accurate Author Order Study',
      year: 2024,
      citations: 120,
      venue: 'Energy Journal',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'Co-Author',
      openAccess: true,
      doi: '10.1000/order.2024',
      coAuthors: [
        makeCa('Lead First Author', 'University A'),
        makeCa('Second Author', 'University B'),
        makeCa('Dual Affil Author', 'University C'),
        makeCa('Dual Affil Author', 'University D'),
        makeCa('Last Author', 'University E'),
      ],
    },
    {
      id: 'p-seq-2',
      title: 'Wind Turbine Blade Inspection Analysis',
      year: 2023,
      citations: 80,
      venue: 'Energies',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'First Author',
      authorPosition: 0,
      openAccess: true,
      doi: '10.1000/wind.2023',
      coAuthors: [
        makeCa('Anders Nymark Christensen', 'Technical University of Denmark'),
        makeCa('Nicolai A. B. Riis', 'Technical University of Denmark'),
      ],
    },
    {
      id: 'p-seq-2-dup',
      title: 'Wind Turbine Blade Inspection Analysis. Energies 12, 4',
      year: 2023,
      citations: 10,
      venue: 'Energies',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'First Author',
      openAccess: true,
      coAuthors: [
        makeCa('AN Christensen', 'Technical University of Denmark'),
        makeCa('NAB Riis', 'Technical University of Denmark'),
      ],
    },
  ]);

  const referenceLeadProfile = makeFacultyProfile('extLead', 'Lead First Author', 500, 10, [
    {
      id: 'ref-1',
      title: 'Accurate Author Order Study',
      year: 2024,
      citations: 120,
      venue: 'Energy Journal',
      quartile: 'Q1',
      type: 'Journal',
      authorshipRole: 'First Author',
      authorPosition: 0,
      openAccess: true,
      doi: '10.1000/order.2024',
      coAuthors: [
        makeCa('Second Author', 'University B'),
        makeCa('Dual Affil Author', 'University C'),
        makeCa('Bob Middle Smith', 'Example University'),
        makeCa('Last Author', 'University E'),
      ],
    },
  ]);

  const dashboard = aggregateDepartmentResearcherProfiles(
    dept,
    [
      {
        record: { scholarUserId: 'facBob', departmentId: dept.departmentId, name: 'Bob Middle Smith' },
        profile: facBob,
        syncedAt: '2026-01-02T00:00:00.000Z',
      },
    ],
    null,
    [referenceLeadProfile]
  );

  const orderedPaper = dashboard.aggregatedProfile.publications.find(
    (p) => p.doi === '10.1000/order.2024'
  );
  assert.ok(orderedPaper);
  assert.deepEqual(
    orderedPaper.coAuthors.map((c) => c.name),
    [
      'Lead First Author',
      'Second Author',
      'Dual Affil Author',
      'Bob Middle Smith',
      'Last Author',
    ],
    'Co-author faculty must remain at their exact paper position and dual affiliations must collapse'
  );

  const windPaper = dashboard.aggregatedProfile.publications.find(
    (p) => p.doi === '10.1000/wind.2023'
  );
  assert.ok(windPaper);
  assert.deepEqual(
    windPaper.coAuthors.map((c) => c.name),
    ['Bob Middle Smith', 'Anders Nymark Christensen', 'Nicolai A. B. Riis'],
    'Compact initial duplicates (AN Christensen, NAB Riis) must collapse cleanly without appending duplicates'
  );
});

test('DepartmentStore.reorderFacultyMembers and aggregateDepartmentResearcherProfiles persist custom faculty sequence', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholarlens-reorder-'));
  const mirrorPath = path.join(tmpDir, 'departments.json');

  const store = new DepartmentStore({
    firestoreDocBase: 'https://firestore.googleapis.com/v1/projects/test/databases/(default)/documents',
    getBridgeToken: async () => null,
    mirrorFilePath: mirrorPath,
  });

  const created = await store.createDepartment({
    universityName: 'Test Tech University',
    departmentName: 'Department of Electrical Engineering',
    ownerUid: 'owner_1',
    ownerName: 'Chair',
    faculty: [
      { scholarUserId: 'fac1', name: 'Dr. Alpha', designation: 'Professor' },
      { scholarUserId: 'fac2', name: 'Dr. Beta', designation: 'Associate Professor' },
      { scholarUserId: 'fac3', name: 'Dr. Gamma', designation: 'Assistant Professor' },
    ],
  });

  const profAlpha = makeFacultyProfile('fac1', 'Dr. Alpha', 900, 15, []);
  const profBeta = makeFacultyProfile('fac2', 'Dr. Beta', 400, 10, []);
  const profGamma = makeFacultyProfile('fac3', 'Dr. Gamma', 120, 6, []);

  // Without custom sortOrder, facultyAnalytics defaults to citations descending
  const defaultDash = aggregateDepartmentResearcherProfiles(
    created,
    [
      { record: created.faculty![0], profile: profAlpha, syncedAt: '2026-01-01T00:00:00.000Z' },
      { record: created.faculty![1], profile: profBeta, syncedAt: '2026-01-01T00:00:00.000Z' },
      { record: created.faculty![2], profile: profGamma, syncedAt: '2026-01-01T00:00:00.000Z' },
    ],
    'owner_1'
  );
  assert.deepEqual(
    defaultDash.facultyAnalytics.map((f) => f.scholarUserId),
    ['fac1', 'fac2', 'fac3']
  );

  // Move Dr. Gamma to first, then Dr. Beta, then Dr. Alpha
  const reordered = await store.reorderFacultyMembers(created.departmentId, 'owner_1', [
    'fac3',
    'fac2',
    'fac1',
  ]);
  assert.deepEqual(
    (reordered.faculty || []).map((f) => [f.scholarUserId, f.sortOrder]),
    [
      ['fac3', 0],
      ['fac2', 1],
      ['fac1', 2],
    ]
  );

  // Reload from disk mirror to confirm sequence persists across restarts
  const reloadedStore = new DepartmentStore({
    firestoreDocBase: 'https://firestore.googleapis.com/v1/projects/test/databases/(default)/documents',
    getBridgeToken: async () => null,
    mirrorFilePath: mirrorPath,
  });
  const reloadedDept = await reloadedStore.getDepartment(created.departmentId);
  assert.ok(reloadedDept);
  assert.deepEqual(
    (reloadedDept.faculty || []).map((f) => f.scholarUserId),
    ['fac3', 'fac2', 'fac1']
  );

  // Aggregation must preserve the custom faculty sequence even though citations differ
  const customDash = aggregateDepartmentResearcherProfiles(
    reloadedDept,
    [
      { record: reloadedDept.faculty![2], profile: profAlpha, syncedAt: '2026-01-01T00:00:00.000Z' },
      { record: reloadedDept.faculty![1], profile: profBeta, syncedAt: '2026-01-01T00:00:00.000Z' },
      { record: reloadedDept.faculty![0], profile: profGamma, syncedAt: '2026-01-01T00:00:00.000Z' },
    ],
    'owner_1'
  );
  assert.deepEqual(
    customDash.facultyAnalytics.map((f) => f.scholarUserId),
    ['fac3', 'fac2', 'fac1']
  );

  // Newly added faculty member appends to the end of the custom order
  const withFourth = await reloadedStore.addFacultyMember(created.departmentId, 'owner_1', {
    scholarUserId: 'fac4',
    name: 'Dr. Delta',
  });
  assert.deepEqual(
    (withFourth.faculty || []).map((f) => [f.scholarUserId, f.sortOrder]),
    [
      ['fac3', 0],
      ['fac2', 1],
      ['fac1', 2],
      ['fac4', 3],
    ]
  );
});
