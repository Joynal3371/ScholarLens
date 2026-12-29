import {
  calculateHIndex,
  CoAuthorAffiliation,
  normalizePublicationsVenueConsistency,
  OfficialScholarMetrics,
  PortfolioCategory,
  Publication,
  Quartile,
  ResearcherProfile,
  getPublicationPortfolioCategory,
  isSameResearcherName,
  isCompactInitialNameMatch,
} from './scholarAnalytics';

export interface DepartmentFacultyRecord {
  scholarUserId: string;
  departmentId: string;
  ownerUid?: string;
  name: string;
  designation?: string;
  affiliation?: string;
  avatarUrl?: string;
  scholarUrl?: string;
  addedByUid?: string;
  addedAt?: string;
  updatedAt?: string;
  sortOrder?: number;
}

export interface DepartmentFacultyAnalytics extends DepartmentFacultyRecord {
  homeUniversity?: string;
  homeCountry?: string;
  fields: string[];
  totalCitations: number;
  hIndex: number;
  i10Index: number;
  publicationCount: number;
  q1Count: number;
  q2Count: number;
  conferenceCount: number;
  lastSyncedAt: string;
  syncStatus: 'live' | 'unavailable';
}

export interface DepartmentSummary {
  departmentId: string;
  departmentName: string;
  universityName: string;
  logoUrl?: string;
  country?: string;
  city?: string;
  website?: string;
  ownerUid: string;
  ownerName: string;
  facultyCount: number;
  createdAt: string;
  updatedAt: string;
  faculty?: DepartmentFacultyRecord[];
  cacheUpdatedAt?: string;
  cacheExpiresAt?: number;
}

export interface DepartmentDashboardPayload {
  department: DepartmentSummary;
  aggregatedProfile: ResearcherProfile;
  facultyAnalytics: DepartmentFacultyAnalytics[];
  metrics: {
    facultyCount: number;
    deduplicatedPublications: number;
    combinedPublicationsRaw: number;
    deduplicatedCitations: number;
    facultyCombinedCitations: number;
    departmentHIndex: number;
    departmentI10Index: number;
  };
  lastUpdatedAt: string;
  isOwner: boolean;
}

export interface FacultyProfileWithMeta {
  record: DepartmentFacultyRecord;
  profile: ResearcherProfile | null;
  syncedAt: string;
}

const QUARTILE_RANK: Record<Quartile, number> = {
  Q1: 1,
  Q2: 2,
  Q3: 3,
  Q4: 4,
  Unranked: 5,
};

export function slugifyDepartmentId(
  universityName: string,
  departmentName: string,
  suffix?: string
): string {
  const slugPart = (val: string, max: number) =>
    String(val || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, max);

  const uni = slugPart(universityName, 36) || 'univ';
  const dept = slugPart(departmentName, 36) || 'dept';
  const rand =
    suffix ||
    Math.random()
      .toString(36)
      .slice(2, 7);
  return `dept_${uni}_${dept}_${rand}`.slice(0, 120);
}

const IDENTITY_STOP_WORDS = new Set([
  'of',
  'the',
  'and',
  'for',
  'in',
  'at',
  'on',
  'to',
  'de',
  'la',
  'du',
]);

interface NormalizedEntityIdentity {
  base: string;
  aliases: string[];
  acronym: string;
  isSingleToken: boolean;
}

function normalizeIdentityText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildEntityIdentity(
  raw: string,
  stripDepartmentPrefix: boolean
): NormalizedEntityIdentity {
  const input = String(raw || '').trim();
  const aliases: string[] = [];
  const withoutParens = input.replace(/\(([^)]+)\)/g, (_match, inner: string) => {
    const cleanAlias = normalizeIdentityText(inner);
    if (cleanAlias) aliases.push(cleanAlias);
    return ' ';
  });

  let baseRaw = withoutParens.trim() ? withoutParens : input;
  if (stripDepartmentPrefix) {
    baseRaw = baseRaw
      .replace(/^(?:the\s+)?(?:department|dept\.?)\s+of\s+/i, '')
      .replace(/\s+(?:department|dept\.?)$/i, '');
  }

  const base = normalizeIdentityText(baseRaw) || normalizeIdentityText(input);
  const words = base ? base.split(' ').filter(Boolean) : [];
  const sigWords = words.filter((w) => !IDENTITY_STOP_WORDS.has(w));
  const acronym =
    sigWords.length >= 2 ? sigWords.map((w) => w[0]).join('') : '';

  return {
    base,
    aliases: Array.from(new Set(aliases)),
    acronym,
    isSingleToken: words.length === 1,
  };
}

function isSameEntityIdentity(
  a: NormalizedEntityIdentity,
  b: NormalizedEntityIdentity
): boolean {
  if (!a.base || !b.base) return false;
  if (a.base === b.base) return true;

  // Match when one side is an explicit parenthetical alias of the other (e.g. "ULAB" vs "University of Liberal Arts Bangladesh (ULAB)")
  if (a.isSingleToken && a.base.length >= 2 && b.aliases.includes(a.base)) {
    return true;
  }
  if (b.isSingleToken && b.base.length >= 2 && a.aliases.includes(b.base)) {
    return true;
  }

  // Match when one side is a >=3-letter acronym matching the other's multi-word initialism (e.g. "EEE" vs "Electrical and Electronic Engineering", "ULAB" vs "University of Liberal Arts Bangladesh")
  if (a.isSingleToken && a.base.length >= 3 && b.acronym === a.base) {
    return true;
  }
  if (b.isSingleToken && b.base.length >= 3 && a.acronym === b.base) {
    return true;
  }

  return false;
}

export function isSameDepartmentIdentity(
  a: { universityName: string; departmentName: string },
  b: { universityName: string; departmentName: string }
): boolean {
  const uniA = buildEntityIdentity(a.universityName, false);
  const uniB = buildEntityIdentity(b.universityName, false);
  if (!isSameEntityIdentity(uniA, uniB)) return false;

  const deptA = buildEntityIdentity(a.departmentName, true);
  const deptB = buildEntityIdentity(b.departmentName, true);
  return isSameEntityIdentity(deptA, deptB);
}

function normalizeDoiKey(doi?: string): string {
  return String(doi || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/\s+/g, '');
}

function normalizeTitleKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 110);
}

function isGenericVenueName(venue?: string): boolean {
  const v = String(venue || '').trim().toLowerCase();
  return (
    !v ||
    v === 'google scholar' ||
    v === 'academic venue' ||
    v === 'peer-reviewed publication' ||
    v === 'peer-reviewed research' ||
    v === 'unknown venue' ||
    v === 'preprint'
  );
}

function normalizeFullTitleKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function hasTrailingTruncation(title: string): boolean {
  return /[\u2013\u2014\-\u2026]\s*$/.test(String(title || '').trim()) || /\.\.\.\s*$/.test(String(title || '').trim());
}

function arePublicationRecordsDuplicate(a: Publication, b: Publication): boolean {
  const na = normalizeFullTitleKey(a.title);
  const nb = normalizeFullTitleKey(b.title);
  if (!na || !nb) return false;

  const yearClose =
    !a.year || !b.year || Math.abs(a.year - b.year) <= 1;

  if (na === nb) return yearClose;

  const shorter = na.length <= nb.length ? a : b;
  const longer = na.length <= nb.length ? b : a;
  const sKey = na.length <= nb.length ? na : nb;
  const lKey = na.length <= nb.length ? nb : na;

  if (sKey.length >= 40 && lKey.startsWith(sKey)) {
    if (yearClose) return true;
    const shorterTruncated = hasTrailingTruncation(shorter.title);
    const shorterGenericVenue = isGenericVenueName(shorter.venue);
    const shorterYearInLongerTitle =
      shorter.year >= 1950 && lKey.includes(String(shorter.year));
    if (shorterTruncated || (shorterGenericVenue && shorterYearInLongerTitle)) {
      return true;
    }
  }
  return false;
}

function hasValidInstitutionName(uniName?: string, uniId?: string): boolean {
  const clean = String(uniName || '').trim();
  if (!clean || /unlisted|independent\s*\/\s*unlisted/i.test(clean)) return false;
  if (uniId && uniId.toLowerCase() === 'unlisted') return false;
  return true;
}

function isBareInitialName(rawName?: string): boolean {
  const words = String(rawName || '')
    .toLowerCase()
    .replace(/[^\p{L}\s-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.length === 2 && words[0].length === 1;
}

function isSameAuthorOnPaper(nameA: string, nameB: string): boolean {
  return (
    isSameResearcherName(nameA, nameB) || isCompactInitialNameMatch(nameA, nameB)
  );
}

function nameCompletenessScore(rawName: string): number {
  const tokens = String(rawName || '')
    .replace(/[^a-zA-Z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const fullWords = tokens.filter((t) => t.length >= 3).length;
  return fullWords * 100 + String(rawName || '').trim().length;
}

function hasCompactInitialAbbreviation(authors: CoAuthorAffiliation[]): boolean {
  return authors.some((a) => {
    if (a.isDepartmentFaculty) return false;
    const words = String(a.name || '')
      .replace(/[^a-zA-Z\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    return words.length === 2 && words[0].length <= 3 && words[0] === words[0].toUpperCase();
  });
}

function mergeCoAuthors(
  existing: CoAuthorAffiliation[],
  incoming: CoAuthorAffiliation[],
  options?: { allowAppendNew?: boolean }
): CoAuthorAffiliation[] {
  const allowAppendNew = options?.allowAppendNew !== false;
  const merged: CoAuthorAffiliation[] = [];

  // First pass: deduplicate existing entries while keeping exact original order
  for (const cand of existing) {
    const dupIdx = merged.findIndex((m) => {
      if (
        cand.scholarUserId &&
        m.scholarUserId &&
        cand.scholarUserId.toLowerCase() === m.scholarUserId.toLowerCase()
      ) {
        return true;
      }
      if (!isSameAuthorOnPaper(m.name, cand.name)) {
        return false;
      }
      const mBare = isBareInitialName(m.name);
      const cBare = isBareInitialName(cand.name);
      if (mBare !== cBare && Boolean(m.scholarUserId) !== Boolean(cand.scholarUserId)) {
        return false;
      }
      return true;
    });
    if (dupIdx === -1) {
      merged.push(cand);
    } else {
      const cur = merged[dupIdx];
      const curHasValidUni = hasValidInstitutionName(cur.universityName, cur.universityId);
      const candHasValidUni = hasValidInstitutionName(cand.universityName, cand.universityId);
      const preferCandName = nameCompletenessScore(cand.name) > nameCompletenessScore(cur.name);
      const preferCandUni = !curHasValidUni && candHasValidUni;
      merged[dupIdx] = {
        ...cur,
        ...(preferCandName ? { name: cand.name } : {}),
        ...(preferCandUni
          ? {
              universityId: cand.universityId,
              universityName: cand.universityName,
              city: cand.city,
              country: cand.country,
              countryCode: cand.countryCode,
              continent: cand.continent,
              lat: cand.lat,
              lng: cand.lng,
              isHomeInstitution: Boolean(cand.isHomeInstitution),
            }
          : {}),
        isDepartmentFaculty: Boolean(
          cur.isDepartmentFaculty || cand.isDepartmentFaculty
        ),
        scholarUserId: cur.scholarUserId || cand.scholarUserId,
        orcid: cur.orcid || cand.orcid,
        avatarUrl: cur.avatarUrl || cand.avatarUrl,
      };
    }
  }

  for (const cand of incoming) {
    const dupIdx = merged.findIndex((m) => {
      if (
        cand.scholarUserId &&
        m.scholarUserId &&
        cand.scholarUserId.toLowerCase() === m.scholarUserId.toLowerCase()
      ) {
        return true;
      }
      if (!isSameAuthorOnPaper(m.name, cand.name)) {
        return false;
      }
      // Never let a bare initial alias (e.g. "K Ahmed") carrying an ID merge into
      // or contaminate a distinct full name (e.g. "Kamran Ahmed") lacking that ID.
      const mBare = isBareInitialName(m.name);
      const cBare = isBareInitialName(cand.name);
      if (mBare !== cBare && Boolean(m.scholarUserId) !== Boolean(cand.scholarUserId)) {
        return false;
      }
      return true;
    });
    if (dupIdx === -1) {
      if (allowAppendNew || cand.isDepartmentFaculty) {
        merged.push(cand);
      }
    } else {
      const cur = merged[dupIdx];
      const curHasValidUni = hasValidInstitutionName(cur.universityName, cur.universityId);
      const candHasValidUni = hasValidInstitutionName(cand.universityName, cand.universityId);
      const preferCandName = nameCompletenessScore(cand.name) > nameCompletenessScore(cur.name);
      // Preserve whichever record already carries the paper's real historical institution;
      // only replace missing/unlisted affiliation metadata.
      const preferCandUni = !curHasValidUni && candHasValidUni;
      merged[dupIdx] = {
        ...cur,
        ...(preferCandName ? { name: cand.name } : {}),
        ...(preferCandUni
          ? {
              universityId: cand.universityId,
              universityName: cand.universityName,
              city: cand.city,
              country: cand.country,
              countryCode: cand.countryCode,
              continent: cand.continent,
              lat: cand.lat,
              lng: cand.lng,
              isHomeInstitution: Boolean(cand.isHomeInstitution),
            }
          : {}),
        isDepartmentFaculty: Boolean(
          cur.isDepartmentFaculty || cand.isDepartmentFaculty
        ),
        scholarUserId: cur.scholarUserId || cand.scholarUserId,
        orcid: cur.orcid || cand.orcid,
        avatarUrl: cur.avatarUrl || cand.avatarUrl,
      };
    }
  }
  return merged;
}

function getPublicationAuthorOrderScore(pub: Publication): number {
  let score = 0;
  if (typeof pub.authorPosition === 'number' && pub.authorPosition >= 0) score += 1000;
  if (pub.doi) score += 500;
  if (!hasTrailingTruncation(pub.title)) score += 300;
  if (pub.authorshipRole === 'First Author') score += 200;
  const list = pub.coAuthors || [];
  if (list.length > 0 && !hasCompactInitialAbbreviation(list)) score += 150;
  score += Math.min(list.length, 40) * 5;
  return score;
}

function insertFacultyAuthorInOrder(
  externalCoAuthors: CoAuthorAffiliation[],
  facultyAuthor: CoAuthorAffiliation,
  pub: Publication,
  referenceOrder?: string[]
): CoAuthorAffiliation[] {
  const dedupedExternal = mergeCoAuthors(externalCoAuthors, []);
  const existingIdx = dedupedExternal.findIndex(
    (ca) =>
      (facultyAuthor.scholarUserId &&
        ca.scholarUserId &&
        ca.scholarUserId.toLowerCase() === facultyAuthor.scholarUserId.toLowerCase()) ||
      isSameAuthorOnPaper(ca.name, facultyAuthor.name)
  );
  if (existingIdx !== -1) {
    const mergedList = [...dedupedExternal];
    const cur = mergedList[existingIdx];
    const curHasValidUni = hasValidInstitutionName(cur.universityName, cur.universityId);
    const facHasValidUni = hasValidInstitutionName(
      facultyAuthor.universityName,
      facultyAuthor.universityId
    );
    mergedList[existingIdx] = {
      ...cur,
      ...(facHasValidUni && !curHasValidUni
        ? {
            universityId: facultyAuthor.universityId,
            universityName: facultyAuthor.universityName,
            city: facultyAuthor.city,
            country: facultyAuthor.country,
            countryCode: facultyAuthor.countryCode,
            continent: facultyAuthor.continent,
            lat: facultyAuthor.lat,
            lng: facultyAuthor.lng,
            isHomeInstitution: Boolean(facultyAuthor.isHomeInstitution),
          }
        : {}),
      name:
        nameCompletenessScore(facultyAuthor.name) >= nameCompletenessScore(cur.name)
          ? facultyAuthor.name
          : cur.name,
      isDepartmentFaculty: true,
      scholarUserId: facultyAuthor.scholarUserId || cur.scholarUserId,
      orcid: facultyAuthor.orcid || cur.orcid,
      avatarUrl: facultyAuthor.avatarUrl || cur.avatarUrl,
    };
    return reorderByReferenceList(mergedList, referenceOrder);
  }

  // If a reference full author sequence exists for this exact paper, honor it verbatim.
  if (referenceOrder && referenceOrder.length > 0) {
    const combined = [...dedupedExternal, facultyAuthor];
    return reorderByReferenceList(combined, referenceOrder);
  }

  // If exact 0-based authorPosition is recorded from OpenAlex/Crossref/Scholar, place precisely.
  if (typeof pub.authorPosition === 'number' && pub.authorPosition >= 0) {
    const idx = Math.min(pub.authorPosition, dedupedExternal.length);
    return [
      ...dedupedExternal.slice(0, idx),
      facultyAuthor,
      ...dedupedExternal.slice(idx),
    ];
  }

  // Legacy fallback (no authorPosition yet): place First Author at index 0, never bump Co-Author ahead of First Author.
  if (pub.authorshipRole === 'First Author') {
    return [facultyAuthor, ...dedupedExternal];
  }
  return [...dedupedExternal, facultyAuthor];
}

function reorderByReferenceList(
  authors: CoAuthorAffiliation[],
  referenceOrder?: string[]
): CoAuthorAffiliation[] {
  if (!referenceOrder || referenceOrder.length === 0) return authors;
  const getRank = (author: CoAuthorAffiliation): number => {
    const idx = referenceOrder.findIndex((refName) =>
      isSameAuthorOnPaper(author.name, refName)
    );
    return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
  };
  return authors
    .map((author, origIdx) => ({ author, origIdx, rank: getRank(author) }))
    .sort((a, b) => a.rank - b.rank || a.origIdx - b.origIdx)
    .map((item) => item.author);
}

function mergePublicationRecords(
  primary: Publication,
  secondary: Publication
): { merged: Publication; duplicateCitationsRemoved: number } {
  const priCit = Number(primary.citations || 0);
  const secCit = Number(secondary.citations || 0);
  const duplicateCitationsRemoved = Math.min(priCit, secCit);
  const bestCit = Math.max(priCit, secCit);

  const priRank = QUARTILE_RANK[primary.quartile] ?? 5;
  const secRank = QUARTILE_RANK[secondary.quartile] ?? 5;
  const bestQuartile = secRank < priRank ? secondary.quartile : primary.quartile;

  const priGeneric = isGenericVenueName(primary.venue);
  const secGeneric = isGenericVenueName(secondary.venue);
  const bestVenue = !priGeneric
    ? primary.venue
    : !secGeneric
    ? secondary.venue
    : primary.venue || secondary.venue;

  const priTrunc = hasTrailingTruncation(primary.title);
  const secTrunc = hasTrailingTruncation(secondary.title);
  const bestTitle =
    priTrunc && !secTrunc
      ? secondary.title
      : secTrunc && !priTrunc
      ? primary.title
      : !priGeneric && secGeneric
      ? primary.title
      : priGeneric && !secGeneric
      ? secondary.title
      : primary.title.length >= secondary.title.length
      ? primary.title
      : secondary.title;

  const bestYear =
    !priTrunc && !priGeneric && primary.year > 0
      ? primary.year
      : !secTrunc && !secGeneric && secondary.year > 0
      ? secondary.year
      : primary.year > 0
      ? primary.year
      : secondary.year;

  const priOrderScore = getPublicationAuthorOrderScore(primary);
  const secOrderScore = getPublicationAuthorOrderScore(secondary);
  const orderBase = priOrderScore >= secOrderScore ? primary : secondary;
  const orderOther = priOrderScore >= secOrderScore ? secondary : primary;
  const otherIsTruncatedOrAbbrev =
    hasTrailingTruncation(orderOther.title) ||
    (!orderOther.doi && Boolean(orderBase.doi)) ||
    hasCompactInitialAbbreviation(orderOther.coAuthors || []);
  const allowAppendFromOther = !otherIsTruncatedOrAbbrev;

  const merged: Publication = {
    ...primary,
    title: bestTitle,
    citations: bestCit,
    quartile: bestQuartile,
    venue: bestVenue,
    year: bestYear,
    doi: primary.doi || secondary.doi,
    url: primary.url || secondary.url,
    openAccess: Boolean(primary.openAccess || secondary.openAccess),
    impactFactor:
      primary.impactFactor !== undefined && secondary.impactFactor !== undefined
        ? Math.max(primary.impactFactor, secondary.impactFactor)
        : primary.impactFactor ?? secondary.impactFactor,
    authorPosition: orderBase.authorPosition ?? orderOther.authorPosition,
    coAuthors: mergeCoAuthors(orderBase.coAuthors || [], orderOther.coAuthors || [], {
      allowAppendNew: allowAppendFromOther,
    }),
  };

  return { merged, duplicateCitationsRemoved };
}

export function aggregateDepartmentResearcherProfiles(
  department: DepartmentSummary,
  facultyEntries: FacultyProfileWithMeta[],
  viewerUid?: string | null,
  referenceProfiles?: Array<Pick<ResearcherProfile, 'name' | 'publications'>>,
  authorOrderByDoi?: Map<string, string[]>
): DepartmentDashboardPayload {
  const facultyAnalytics: DepartmentFacultyAnalytics[] = [];
  const dedupedPublications: Publication[] = [];
  const doiIndex = new Map<string, number>();
  const titleIndex = new Map<string, number[]>();

  // Build authoritative reference author sequences from First Author / complete papers
  // across the department and any optional cached researcher profiles so every paper
  // restores its true published author order even if an individual copy omitted authorPosition.
  const referenceOrderByDoi = new Map<string, string[]>();
  const referenceOrderByTitle = new Map<string, string[]>();
  const referenceOrderScoreByDoi = new Map<string, number>();
  const referenceOrderScoreByTitle = new Map<string, number>();

  // Highest priority: authoritative published author sequences resolved directly from OpenAlex/Crossref by DOI.
  if (authorOrderByDoi && authorOrderByDoi.size > 0) {
    for (const [rawDoi, names] of authorOrderByDoi.entries()) {
      const doiKey = normalizeDoiKey(rawDoi);
      if (doiKey && Array.isArray(names) && names.length >= 1) {
        referenceOrderByDoi.set(doiKey, names);
        referenceOrderScoreByDoi.set(doiKey, 1_000_000);
      }
    }
  }

  const registerReferenceOrder = (
    ownerName: string | undefined,
    pub: Publication
  ) => {
    const cleanOwner = String(ownerName || '').trim();
    const rawList = (pub.coAuthors || [])
      .map((ca) => String(ca.name || '').trim())
      .filter(Boolean);
    if (rawList.length === 0 && !cleanOwner) return;

    let fullOrder: string[] | null = null;
    if (cleanOwner) {
      const ownerIdx = rawList.findIndex((nm) => isSameAuthorOnPaper(nm, cleanOwner));
      if (ownerIdx !== -1) {
        fullOrder = rawList;
      } else if (typeof pub.authorPosition === 'number' && pub.authorPosition >= 0) {
        const clamped = Math.min(pub.authorPosition, rawList.length);
        fullOrder = [...rawList.slice(0, clamped), cleanOwner, ...rawList.slice(clamped)];
      } else if (pub.authorshipRole === 'First Author') {
        fullOrder = [cleanOwner, ...rawList];
      }
    } else if (rawList.length >= 2) {
      fullOrder = rawList;
    }
    if (!fullOrder || fullOrder.length < 2) return;

    // Deduplicate same-author dual-affiliation repeats in reference sequence while keeping first position
    const dedupedOrder: string[] = [];
    for (const nm of fullOrder) {
      if (!dedupedOrder.some((ex) => isSameAuthorOnPaper(ex, nm))) {
        dedupedOrder.push(nm);
      }
    }

    const score =
      getPublicationAuthorOrderScore(pub) +
      (pub.authorshipRole === 'First Author' ? 400 : 0) +
      (typeof pub.authorPosition === 'number' && pub.authorPosition >= 0 ? 500 : 0);

    const doiKey = normalizeDoiKey(pub.doi);
    if (doiKey && score > (referenceOrderScoreByDoi.get(doiKey) ?? -1)) {
      referenceOrderScoreByDoi.set(doiKey, score);
      referenceOrderByDoi.set(doiKey, dedupedOrder);
    }
    const tKey = normalizeTitleKey(pub.title);
    if (tKey && score > (referenceOrderScoreByTitle.get(tKey) ?? -1)) {
      referenceOrderScoreByTitle.set(tKey, score);
      referenceOrderByTitle.set(tKey, dedupedOrder);
    }
  };

  for (const fe of facultyEntries) {
    if (!fe.profile) continue;
    const ownerName = fe.profile.name || fe.record.name;
    for (const p of fe.profile.publications || []) {
      registerReferenceOrder(ownerName, p);
    }
  }
  if (referenceProfiles && referenceProfiles.length > 0) {
    for (const rp of referenceProfiles) {
      if (!rp?.publications) continue;
      for (const p of rp.publications) {
        registerReferenceOrder(rp.name, p);
      }
    }
  }

  let combinedPublicationsRaw = 0;
  let sharedDuplicateCitationsRemoved = 0;
  let facultyCombinedCitations = 0;

  const fieldFrequency = new Map<string, number>();

  const rawYearlyCitations = new Map<number, number>();
  const rawYearlyPapers = new Map<number, number>();

  const normalizeUniName = (val: string) =>
    String(val || '')
      .replace(/\s*\([A-Z]{2,8}\)\s*/g, ' ')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

  const preLocationCandidates: Array<{
    homeUniversityId: string;
    homeUniversity: string;
    homeCity: string;
    homeCountry: string;
    homeLat: number;
    homeLng: number;
    verifiedDomain: string;
  }> = [];
  for (const entry of facultyEntries) {
    const prof = entry.profile;
    if (prof && (prof.homeUniversity || prof.homeCountry)) {
      preLocationCandidates.push({
        homeUniversityId: prof.homeUniversityId,
        homeUniversity: prof.homeUniversity,
        homeCity: prof.homeCity,
        homeCountry: prof.homeCountry,
        homeLat: prof.homeLat,
        homeLng: prof.homeLng,
        verifiedDomain: prof.verifiedDomain,
      });
    }
  }

  const normDeptUni = normalizeUniName(department.universityName);
  const preMatchedLocation = preLocationCandidates.find((loc) => {
    const locNorm = normalizeUniName(loc.homeUniversity);
    return (
      Boolean(locNorm && normDeptUni) &&
      (locNorm.includes(normDeptUni) || normDeptUni.includes(locNorm))
    );
  });
  const preFallbackGeo =
    preLocationCandidates.find(
      (loc) =>
        department.country &&
        loc.homeCountry.toLowerCase().trim() === department.country.toLowerCase().trim()
    ) || preLocationCandidates[0];

  const resolvedHomeLocation = preMatchedLocation || {
    homeUniversityId: department.departmentId,
    homeUniversity: department.universityName,
    homeCity: department.city || preFallbackGeo?.homeCity || 'Global',
    homeCountry: department.country || preFallbackGeo?.homeCountry || 'Global',
    homeLat: preFallbackGeo?.homeLat || 20,
    homeLng: preFallbackGeo?.homeLng || 0,
    verifiedDomain: department.website || '',
  };

  const deptHomeUniversityId =
    resolvedHomeLocation.homeUniversityId || department.departmentId;
  const deptHomeUniversity =
    department.universityName || resolvedHomeLocation.homeUniversity;
  const deptHomeCity = department.city || resolvedHomeLocation.homeCity || 'Global';
  const deptHomeCountry =
    department.country || resolvedHomeLocation.homeCountry || 'Global';
  const deptHomeLat = resolvedHomeLocation.homeLat || 20;
  const deptHomeLng = resolvedHomeLocation.homeLng || 0;

  // Derive countryCode & continent from any matching publication affiliation when available
  let deptHomeCountryCode = deptHomeCountry
    ? deptHomeCountry.slice(0, 2).toUpperCase()
    : 'UN';
  let deptHomeContinent: CoAuthorAffiliation['continent'] = 'Asia';
  for (const entry of facultyEntries) {
    const pubs = entry.profile?.publications || [];
    for (const p of pubs) {
      const sample =
        (p.authorAffiliation &&
          p.authorAffiliation.country.toLowerCase().trim() ===
            deptHomeCountry.toLowerCase().trim() &&
          p.authorAffiliation) ||
        (p.coAuthors || []).find(
          (ca) =>
            ca.country.toLowerCase().trim() ===
              deptHomeCountry.toLowerCase().trim() &&
            ca.countryCode &&
            ca.countryCode !== 'UN'
        );
      if (sample && sample.countryCode && sample.countryCode !== 'UN') {
        deptHomeCountryCode = sample.countryCode;
        deptHomeContinent = sample.continent || deptHomeContinent;
        break;
      }
    }
    if (deptHomeCountryCode !== 'UN' && deptHomeCountryCode.length === 2) break;
  }

  const isDepartmentHomeUniversity = (uniName?: string): boolean => {
    const norm = normalizeUniName(uniName || '');
    return Boolean(
      norm &&
        normDeptUni &&
        (norm === normDeptUni ||
          norm.includes(normDeptUni) ||
          normDeptUni.includes(norm))
    );
  };

  // Never duplicate large inline base64 data: image URIs across hundreds of publication rows;
  // serve avatars through the cached /api/scholar/avatar proxy so payloads stay small and fast on mobile/serverless.
  const compactAvatarUrl = (
    rawUrl: string | undefined,
    scholarUserId?: string,
    name?: string
  ): string | undefined => {
    const clean = String(rawUrl || '').trim();
    const id = String(scholarUserId || '').trim();
    if (clean && !clean.startsWith('data:')) {
      return clean;
    }
    if (id) {
      return `/api/scholar/avatar?userId=${encodeURIComponent(id)}&name=${encodeURIComponent(
        String(name || '').trim()
      )}`;
    }
    return undefined;
  };

  // Pre-index all registered department faculty so any appearance across publications
  // is accurately tagged with isDepartmentFaculty without altering historical paper affiliations.
  const deptFacultyLookup: Array<{
    scholarUserIdLower: string;
    scholarUserId: string;
    name: string;
    avatarUrl?: string;
    orcid?: string;
  }> = facultyEntries.map((fe) => {
    const sid = String(fe.record.scholarUserId || '').trim();
    const nm = fe.profile?.name || fe.record.name || '';
    return {
      scholarUserIdLower: sid.toLowerCase(),
      scholarUserId: sid,
      name: nm,
      avatarUrl: compactAvatarUrl(fe.profile?.avatarUrl || fe.record.avatarUrl, sid, nm),
      orcid: fe.profile?.orcid || undefined,
    };
  });

  const findRegisteredDepartmentFaculty = (
    name?: string,
    scholarUserId?: string
  ) => {
    const idLower = String(scholarUserId || '').trim().toLowerCase();
    if (idLower) {
      const byId = deptFacultyLookup.find(
        (f) => f.scholarUserIdLower && f.scholarUserIdLower === idLower
      );
      if (byId) return byId;
    }
    const cleanName = String(name || '').trim();
    if (!cleanName || isBareInitialName(cleanName)) return undefined;
    const matches = deptFacultyLookup.filter(
      (f) => f.name && isSameResearcherName(f.name, cleanName)
    );
    return matches.length === 1 ? matches[0] : undefined;
  };

  for (const entry of facultyEntries) {
    const rec = entry.record;
    const prof = entry.profile;

    if (!prof) {
      facultyAnalytics.push({
        ...rec,
        fields: [],
        totalCitations: 0,
        hIndex: 0,
        i10Index: 0,
        publicationCount: 0,
        q1Count: 0,
        q2Count: 0,
        conferenceCount: 0,
        lastSyncedAt: entry.syncedAt,
        syncStatus: 'unavailable',
      });
      continue;
    }

    const pubs = normalizePublicationsVenueConsistency(prof.publications || []);
    combinedPublicationsRaw += pubs.length;

    const pubSumForFaculty = pubs.reduce((acc, p) => acc + (p.citations || 0), 0);
    const officialTotal = prof.officialMetrics?.totalCitations ?? pubSumForFaculty;
    const facultyTotalCitations = Math.max(officialTotal, pubSumForFaculty);
    facultyCombinedCitations += facultyTotalCitations;

    const facultyHIndex =
      prof.officialMetrics?.hIndex ??
      calculateHIndex(pubs.map((p) => p.citations || 0));
    const facultyI10Index =
      prof.officialMetrics?.i10Index ??
      pubs.filter((p) => (p.citations || 0) >= 10).length;

    const facultyDisplayName = prof.name || rec.name;
    const facultyUnlistedAffiliation: CoAuthorAffiliation = {
      name: facultyDisplayName,
      universityId: 'unlisted',
      universityName: '',
      city: '',
      country: '',
      countryCode: 'UN',
      continent: deptHomeContinent,
      lat: 0,
      lng: 0,
      isHomeInstitution: false,
      isDepartmentFaculty: true,
      scholarUserId: rec.scholarUserId,
      ...(prof.orcid ? { orcid: prof.orcid } : {}),
      ...(compactAvatarUrl(prof.avatarUrl || rec.avatarUrl, rec.scholarUserId, facultyDisplayName)
        ? {
            avatarUrl: compactAvatarUrl(
              prof.avatarUrl || rec.avatarUrl,
              rec.scholarUserId,
              facultyDisplayName
            ),
          }
        : {}),
    };

    let q1Count = 0;
    let q2Count = 0;
    let conferenceCount = 0;

    for (const pub of pubs) {
      const cat: PortfolioCategory = getPublicationPortfolioCategory(pub);
      if (cat === 'Q1') q1Count++;
      else if (cat === 'Q2') q2Count++;
      else if (cat === 'Conference') conferenceCount++;

      // Normalize co-authors while preserving every paper's original historical institution name.
      // Only mark isHomeInstitution=true when the paper's actual institution matches the department's university,
      // and tag any registered department faculty member with isDepartmentFaculty=true.
      const normalizedExternalCoAuthors: CoAuthorAffiliation[] = (pub.coAuthors || []).map(
        (ca) => {
          const matchesHomeUni = isDepartmentHomeUniversity(ca.universityName);
          const matchedFaculty = findRegisteredDepartmentFaculty(
            ca.name,
            ca.scholarUserId
          );
          const cleanCaAvatar = compactAvatarUrl(
            ca.avatarUrl,
            ca.scholarUserId || matchedFaculty?.scholarUserId,
            ca.name
          );
          const { avatarUrl: _ignoredAvatar, ...caWithoutAvatar } = ca;
          return {
            ...caWithoutAvatar,
            ...(cleanCaAvatar ? { avatarUrl: cleanCaAvatar } : {}),
            ...(matchesHomeUni ? { universityId: deptHomeUniversityId } : {}),
            isHomeInstitution: matchesHomeUni,
            ...(matchedFaculty
              ? {
                  isDepartmentFaculty: true,
                  scholarUserId: ca.scholarUserId || matchedFaculty.scholarUserId,
                  ...(matchedFaculty.avatarUrl && !cleanCaAvatar
                    ? { avatarUrl: matchedFaculty.avatarUrl }
                    : {}),
                  ...(matchedFaculty.orcid && !ca.orcid
                    ? { orcid: matchedFaculty.orcid }
                    : {}),
                }
              : {}),
          };
        }
      );

      // Build this faculty author's entry for THIS specific paper, strictly preserving
      // the institution recorded on the paper itself (pub.authorAffiliation or matching coAuthor)
      // because professors change institutions over their careers.
      const existingSelfOnPaper = normalizedExternalCoAuthors.find(
        (ca) =>
          (rec.scholarUserId &&
            ca.scholarUserId &&
            ca.scholarUserId.toLowerCase() === rec.scholarUserId.toLowerCase()) ||
          isSameResearcherName(ca.name, facultyDisplayName)
      );
      const paperAffSource = hasValidInstitutionName(
        pub.authorAffiliation?.universityName,
        pub.authorAffiliation?.universityId
      )
        ? pub.authorAffiliation!
        : existingSelfOnPaper &&
            hasValidInstitutionName(
              existingSelfOnPaper.universityName,
              existingSelfOnPaper.universityId
            )
          ? existingSelfOnPaper
          : facultyUnlistedAffiliation;
      const paperAffMatchesDept = isDepartmentHomeUniversity(
        paperAffSource.universityName
      );
      const facultyCompactAvatar = compactAvatarUrl(
        prof.avatarUrl || rec.avatarUrl || paperAffSource.avatarUrl,
        rec.scholarUserId,
        facultyDisplayName
      );
      const { avatarUrl: _paperAffAvatar, ...paperAffWithoutAvatar } = paperAffSource;
      const paperFacultyAuthorEntry: CoAuthorAffiliation = {
        ...paperAffWithoutAvatar,
        name: facultyDisplayName,
        ...(paperAffMatchesDept ? { universityId: deptHomeUniversityId } : {}),
        isHomeInstitution: paperAffMatchesDept,
        isDepartmentFaculty: true,
        scholarUserId: rec.scholarUserId,
        ...(prof.orcid || paperAffSource.orcid
          ? { orcid: prof.orcid || paperAffSource.orcid }
          : {}),
        ...(facultyCompactAvatar ? { avatarUrl: facultyCompactAvatar } : {}),
      };

      const refOrder =
        (normalizeDoiKey(pub.doi)
          ? referenceOrderByDoi.get(normalizeDoiKey(pub.doi))
          : undefined) ||
        (normalizeTitleKey(pub.title)
          ? referenceOrderByTitle.get(normalizeTitleKey(pub.title))
          : undefined);

      const pubAffCompactAvatar = pub.authorAffiliation
        ? compactAvatarUrl(
            pub.authorAffiliation.avatarUrl,
            pub.authorAffiliation.scholarUserId || rec.scholarUserId,
            pub.authorAffiliation.name || facultyDisplayName
          )
        : undefined;
      const pubWithFacultyAuthor: Publication = {
        ...pub,
        ...(pub.authorAffiliation
          ? {
              authorAffiliation: {
                ...(({ avatarUrl: _a, ...rest }) => rest)(pub.authorAffiliation),
                ...(pubAffCompactAvatar ? { avatarUrl: pubAffCompactAvatar } : {}),
                ...(isDepartmentHomeUniversity(pub.authorAffiliation.universityName)
                  ? { universityId: deptHomeUniversityId, isHomeInstitution: true }
                  : { isHomeInstitution: false }),
                isDepartmentFaculty: true,
              },
            }
          : {}),
        coAuthors: insertFacultyAuthorInOrder(
          normalizedExternalCoAuthors,
          paperFacultyAuthorEntry,
          pub,
          refOrder
        ),
      };

      const doiKey = normalizeDoiKey(pub.doi);
      const tKey = normalizeTitleKey(pub.title);

      let matchIdx: number | undefined;
      if (doiKey && doiIndex.has(doiKey)) {
        matchIdx = doiIndex.get(doiKey);
      } else if (tKey && titleIndex.has(tKey)) {
        const candidates = titleIndex.get(tKey)!;
        matchIdx = candidates.find((idx) =>
          arePublicationRecordsDuplicate(dedupedPublications[idx], pubWithFacultyAuthor)
        );
      }
      if (matchIdx === undefined) {
        const pubNormLen = normalizeFullTitleKey(pubWithFacultyAuthor.title).length;
        if (pubNormLen >= 40) {
          const prefixIdx = dedupedPublications.findIndex((existingPub) =>
            arePublicationRecordsDuplicate(existingPub, pubWithFacultyAuthor)
          );
          if (prefixIdx !== -1) {
            matchIdx = prefixIdx;
          }
        }
      }

      if (matchIdx !== undefined) {
        const { merged, duplicateCitationsRemoved } = mergePublicationRecords(
          dedupedPublications[matchIdx],
          pubWithFacultyAuthor
        );
        dedupedPublications[matchIdx] = merged;
        sharedDuplicateCitationsRemoved += duplicateCitationsRemoved;
        if (doiKey && !doiIndex.has(doiKey)) {
          doiIndex.set(doiKey, matchIdx);
        }
        const mergedKey = normalizeTitleKey(merged.title);
        if (mergedKey && mergedKey !== tKey) {
          const arr = titleIndex.get(mergedKey) || [];
          if (!arr.includes(matchIdx)) {
            arr.push(matchIdx);
            titleIndex.set(mergedKey, arr);
          }
        }
      } else {
        const nextIdx = dedupedPublications.length;
        const normalizedCopy: Publication = {
          ...pubWithFacultyAuthor,
          id: `${prof.scholarUserId || rec.scholarUserId}__${pub.id}`,
        };
        dedupedPublications.push(normalizedCopy);
        if (doiKey) doiIndex.set(doiKey, nextIdx);
        if (tKey) {
          const arr = titleIndex.get(tKey) || [];
          arr.push(nextIdx);
          titleIndex.set(tKey, arr);
        }
      }
    }

    for (const f of prof.fields || []) {
      const cleanField = String(f || '').trim();
      if (cleanField) {
        fieldFrequency.set(cleanField, (fieldFrequency.get(cleanField) || 0) + 1);
      }
    }

    if (prof.officialMetrics?.citationsByYear) {
      for (const [yrStr, val] of Object.entries(prof.officialMetrics.citationsByYear)) {
        const yr = Number(yrStr);
        if (Number.isFinite(yr) && yr > 1950) {
          rawYearlyCitations.set(yr, (rawYearlyCitations.get(yr) || 0) + Number(val || 0));
        }
      }
    }

    facultyAnalytics.push({
      ...rec,
      name: prof.name || rec.name,
      affiliation: prof.affiliation || rec.affiliation || '',
      avatarUrl:
        compactAvatarUrl(
          prof.avatarUrl || rec.avatarUrl,
          rec.scholarUserId,
          prof.name || rec.name
        ) || '',
      scholarUrl: prof.scholarUrl || rec.scholarUrl || '',
      homeUniversity: prof.homeUniversity,
      homeCountry: prof.homeCountry,
      fields: prof.fields || [],
      totalCitations: facultyTotalCitations,
      hIndex: facultyHIndex,
      i10Index: facultyI10Index,
      publicationCount: pubs.length,
      q1Count,
      q2Count,
      conferenceCount,
      lastSyncedAt: entry.syncedAt,
      syncStatus: 'live',
    });
  }

  for (let i = 0; i < dedupedPublications.length; i++) {
    const pub = dedupedPublications[i];
    const doiKey = normalizeDoiKey(pub.doi);
    const tKey = normalizeTitleKey(pub.title);
    const refOrder =
      (doiKey ? referenceOrderByDoi.get(doiKey) : undefined) ||
      (tKey ? referenceOrderByTitle.get(tKey) : undefined);
    if (refOrder && refOrder.length > 0 && pub.coAuthors.length > 1) {
      dedupedPublications[i] = {
        ...pub,
        coAuthors: reorderByReferenceList(pub.coAuthors, refOrder),
      };
    }
  }

  dedupedPublications.sort((a, b) => (b.citations || 0) - (a.citations || 0) || (b.year || 0) - (a.year || 0));
  const hasCustomFacultyOrder = facultyAnalytics.some(
    (f) => typeof f.sortOrder === 'number' && Number.isFinite(f.sortOrder)
  );
  facultyAnalytics.sort((a, b) => {
    if (hasCustomFacultyOrder) {
      const orderA =
        typeof a.sortOrder === 'number' && Number.isFinite(a.sortOrder)
          ? a.sortOrder
          : Number.MAX_SAFE_INTEGER;
      const orderB =
        typeof b.sortOrder === 'number' && Number.isFinite(b.sortOrder)
          ? b.sortOrder
          : Number.MAX_SAFE_INTEGER;
      if (orderA !== orderB) return orderA - orderB;
    }
    return b.totalCitations - a.totalCitations || b.hIndex - a.hIndex;
  });

  const dedupPubCitSum = dedupedPublications.reduce(
    (sum, p) => sum + (p.citations || 0),
    0
  );

  const deduplicatedCitations =
    facultyEntries.length === 1 && facultyAnalytics[0]?.syncStatus === 'live'
      ? Math.max(dedupPubCitSum, facultyCombinedCitations)
      : Math.max(
          dedupPubCitSum,
          Math.max(0, facultyCombinedCitations - sharedDuplicateCitationsRemoved)
        );

  const departmentHIndex =
    facultyEntries.length === 1 && facultyAnalytics[0]?.syncStatus === 'live'
      ? Math.max(
          facultyAnalytics[0].hIndex,
          calculateHIndex(dedupedPublications.map((p) => p.citations || 0))
        )
      : calculateHIndex(dedupedPublications.map((p) => p.citations || 0));

  const departmentI10Index =
    facultyEntries.length === 1 && facultyAnalytics[0]?.syncStatus === 'live'
      ? Math.max(
          facultyAnalytics[0].i10Index,
          dedupedPublications.filter((p) => (p.citations || 0) >= 10).length
        )
      : dedupedPublications.filter((p) => (p.citations || 0) >= 10).length;

  for (const pub of dedupedPublications) {
    if (pub.year > 1950 && pub.year <= new Date().getFullYear() + 1) {
      rawYearlyPapers.set(pub.year, (rawYearlyPapers.get(pub.year) || 0) + 1);
    }
  }

  const dedupRatio =
    facultyCombinedCitations > 0 && deduplicatedCitations < facultyCombinedCitations
      ? deduplicatedCitations / facultyCombinedCitations
      : 1;

  const citationsByYear: Record<number, number> = {};
  for (const [yr, count] of rawYearlyCitations.entries()) {
    citationsByYear[yr] = Math.round(count * dedupRatio);
  }
  const papersByYear: Record<number, number> = {};
  for (const [yr, count] of rawYearlyPapers.entries()) {
    papersByYear[yr] = count;
  }

  // Ensure ONLY the department's own university renders as the home institution (single orange map marker)
  // while preserving every paper's original historical institution name.
  for (const pub of dedupedPublications) {
    if (pub.authorAffiliation) {
      pub.authorAffiliation = {
        ...pub.authorAffiliation,
        isHomeInstitution: isDepartmentHomeUniversity(
          pub.authorAffiliation.universityName
        ),
      };
    }
    pub.coAuthors = (pub.coAuthors || []).map((ca) => ({
      ...ca,
      isHomeInstitution: isDepartmentHomeUniversity(ca.universityName),
    }));
  }

  const bestLocation = resolvedHomeLocation;

  const topFields = Array.from(fieldFrequency.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([field]) => field);

  const officialMetrics: OfficialScholarMetrics = {
    totalCitations: deduplicatedCitations,
    hIndex: departmentHIndex,
    i10Index: departmentI10Index,
    citationsByYear,
    papersByYear,
  };

  const aggregatedProfile: ResearcherProfile = {
    id: `dept-${department.departmentId}`,
    scholarUserId: department.departmentId,
    scholarUrl: department.website || '',
    name: department.departmentName,
    affiliation: department.universityName,
    homeUniversityId: bestLocation.homeUniversityId || department.departmentId,
    homeUniversity: department.universityName || bestLocation.homeUniversity,
    homeCity: department.city || bestLocation.homeCity || 'Global',
    homeCountry: department.country || bestLocation.homeCountry || 'Global',
    homeLat: bestLocation.homeLat || 20,
    homeLng: bestLocation.homeLng || 0,
    verifiedDomain: department.website || bestLocation.verifiedDomain || '',
    fields: topFields,
    officialMetrics,
    publications: dedupedPublications,
  };

  const lastUpdatedAt = new Date().toISOString();
  return {
    department: {
      ...department,
      country: department.country || bestLocation.homeCountry || '',
      city: department.city || bestLocation.homeCity || '',
      facultyCount: facultyAnalytics.length,
    },
    aggregatedProfile,
    facultyAnalytics,
    metrics: {
      facultyCount: facultyAnalytics.length,
      deduplicatedPublications: dedupedPublications.length,
      combinedPublicationsRaw,
      deduplicatedCitations,
      facultyCombinedCitations,
      departmentHIndex,
      departmentI10Index,
    },
    lastUpdatedAt,
    isOwner: Boolean(viewerUid && department.ownerUid === viewerUid),
  };
}

/**
 * Reconstructs a previously live faculty member's ResearcherProfile from an existing
 * cached DepartmentDashboardPayload when their standalone profile entry was evicted or
 * is temporarily unreachable during upstream rate limits.
 */
export function reconstructFacultyProfileFromDepartmentPayload(
  payload: DepartmentDashboardPayload | null | undefined,
  faculty: DepartmentFacultyRecord
): { profile: ResearcherProfile; syncedAt: string } | null {
  const cleanId = String(faculty?.scholarUserId || '').trim();
  const cleanIdLower = cleanId.toLowerCase();
  if (!payload || !cleanIdLower) return null;

  const row = (payload.facultyAnalytics || []).find(
    (f) => String(f.scholarUserId || '').trim().toLowerCase() === cleanIdLower
  );
  if (!row || row.syncStatus !== 'live') return null;

  const prefixLower = `${cleanIdLower}__`;
  const extractedPubs: Publication[] = [];
  for (const pub of payload.aggregatedProfile?.publications || []) {
    const pubIdLower = String(pub.id || '').toLowerCase();
    const matchesOwnerAffil =
      String(pub.authorAffiliation?.scholarUserId || '')
        .trim()
        .toLowerCase() === cleanIdLower;
    const matchesCoAuthor = (pub.coAuthors || []).some(
      (ca) => String(ca.scholarUserId || '').trim().toLowerCase() === cleanIdLower
    );
    if (pubIdLower.startsWith(prefixLower) || matchesOwnerAffil || matchesCoAuthor) {
      extractedPubs.push(pub);
    }
  }

  // Only reconstruct when we can preserve their actual publications (unless they genuinely had 0 pubs)
  if (extractedPubs.length === 0 && (row.publicationCount || 0) > 0) {
    return null;
  }

  const papersByYear: Record<number, number> = {};
  for (const pub of extractedPubs) {
    if (pub.year > 1950 && pub.year <= new Date().getFullYear() + 1) {
      papersByYear[pub.year] = (papersByYear[pub.year] || 0) + 1;
    }
  }

  const homeUni =
    row.homeUniversity ||
    payload.department?.universityName ||
    payload.aggregatedProfile?.homeUniversity ||
    '';
  const homeCountry =
    row.homeCountry ||
    payload.department?.country ||
    payload.aggregatedProfile?.homeCountry ||
    'Global';

  const profile: ResearcherProfile = {
    id: cleanId,
    scholarUserId: cleanId,
    scholarUrl:
      row.scholarUrl ||
      faculty.scholarUrl ||
      `https://scholar.google.com/citations?user=${encodeURIComponent(cleanId)}&hl=en`,
    name: row.name || faculty.name || cleanId,
    affiliation: row.affiliation || faculty.affiliation || homeUni,
    avatarUrl:
      row.avatarUrl ||
      faculty.avatarUrl ||
      `/api/scholar/avatar?userId=${encodeURIComponent(cleanId)}&name=${encodeURIComponent(
        row.name || faculty.name || cleanId
      )}`,
    homeUniversityId:
      (homeUni
        ? homeUni
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
        : '') ||
      payload.aggregatedProfile?.homeUniversityId ||
      cleanIdLower,
    homeUniversity: homeUni,
    homeCity:
      payload.department?.city ||
      payload.aggregatedProfile?.homeCity ||
      'Global',
    homeCountry,
    homeLat: payload.aggregatedProfile?.homeLat || 20,
    homeLng: payload.aggregatedProfile?.homeLng || 0,
    verifiedDomain: payload.aggregatedProfile?.verifiedDomain || '',
    fields: Array.isArray(row.fields) ? row.fields : [],
    officialMetrics: {
      totalCitations: row.totalCitations || 0,
      hIndex: row.hIndex || 0,
      i10Index: row.i10Index || 0,
      ...(Object.keys(papersByYear).length > 0 ? { papersByYear } : {}),
    },
    publications: extractedPubs,
  };

  return {
    profile,
    syncedAt: row.lastSyncedAt || payload.lastUpdatedAt || new Date().toISOString(),
  };
}

