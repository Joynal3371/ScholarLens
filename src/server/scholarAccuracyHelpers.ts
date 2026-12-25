import { ISO_COUNTRY_INFO } from './affiliationParser';

/**
 * Parses Google Scholar citation counts that may include thousands separators
 * (commas, narrow no-break spaces, or regular spaces).
 */
export function parseScholarCitationCount(raw: string | undefined | null): number {
  if (!raw) return 0;
  const trimmed = String(raw).trim();
  // Normalize standard thousands separators (commas, NBSP, narrow NBSP, spaces) and dot-grouped integers (e.g. "1.234")
  const normalizedDots = /^\d{1,3}(?:\.\d{3})+$/.test(trimmed)
    ? trimmed.replace(/\./g, '')
    : trimmed;
  const cleaned = normalizedDots.replace(/[,\s\u00A0\u202F]/g, '').trim();
  if (!/^\d+$/.test(cleaned)) return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

const EXTENDED_LATIN_MAP: Record<string, string> = {
  ø: 'o',
  Ø: 'O',
  ł: 'l',
  Ł: 'L',
  đ: 'd',
  Đ: 'D',
  ð: 'd',
  Ð: 'D',
  þ: 'th',
  Þ: 'Th',
  ß: 'ss',
  ẞ: 'Ss',
  ı: 'i',
  İ: 'I',
  æ: 'ae',
  Æ: 'Ae',
  œ: 'oe',
  Œ: 'Oe',
};

/**
 * Folds Latin diacritics and non-decomposing Latin characters (ø, ł, đ, ß, ı, æ, œ)
 * while preserving all non-Latin scripts (CJK, Arabic, Cyrillic, Greek, Hebrew, Indic, etc.).
 */
export function foldLatinExtendedAccents(input: string): string {
  return String(input || '')
    .normalize('NFKC')
    .replace(/[øØłŁđĐðÐþÞßẞıİæÆœŒ]/g, (ch) => EXTENDED_LATIN_MAP[ch] || ch)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Unicode-safe title key for deduplication and matching across all writing systems worldwide.
 */
export function normalizeUnicodeTitleKey(title: string): string {
  return foldLatinExtendedAccents(title)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

const COMMERCIALIZED_CCTLDS = new Set([
  'IO',
  'AI',
  'CO',
  'TV',
  'ME',
  'CC',
  'GG',
  'LY',
  'TO',
  'SH',
  'SO',
  'FM',
  'AM',
  'AC',
  'NU',
  'WS',
  'BZ',
  'MS',
  'LA',
  'ST',
  'TK',
]);

/**
 * Extracts a reliable ISO-3166 alpha-2 country code from an academic verified email domain
 * (e.g. "seu.edu.bd" -> "BD", "ox.ac.uk" -> "GB", "uow.edu.au" -> "AU", "aau.dk" -> "DK").
 * Returns undefined for generic TLDs (.com, .org, .net, .edu) or commercialized ccTLDs (.io, .ai).
 */
export function inferCountryCodeFromEmailDomain(
  rawDomain: string | undefined | null
): string | undefined {
  if (!rawDomain) return undefined;
  const clean = String(rawDomain)
    .toLowerCase()
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '');
  if (!clean || clean === 'scholar.google.com') return undefined;

  const parts = clean.split('.').filter(Boolean);
  if (parts.length < 2) return undefined;
  const tld = parts[parts.length - 1].toUpperCase();

  if (tld === 'UK') return 'GB';
  if (tld.length !== 2) return undefined;

  // Allow commercialized ccTLD only when explicitly structured as academic second-level (e.g. .edu.ly, .ac.me)
  if (COMMERCIALIZED_CCTLDS.has(tld)) {
    const sld = parts.length >= 3 ? parts[parts.length - 2] : '';
    if (!['edu', 'ac', 'gov', 'res', 'uni'].includes(sld)) {
      return undefined;
    }
  }

  return ISO_COUNTRY_INFO[tld] ? tld : undefined;
}

const INSTITUTION_GENERIC_WORDS = new Set([
  'university',
  'universitat',
  'universite',
  'universidad',
  'universidade',
  'universiti',
  'universita',
  'universiteit',
  'institute',
  'institut',
  'institution',
  'college',
  'polytechnic',
  'polytechnique',
  'technology',
  'technological',
  'science',
  'sciences',
  'research',
  'national',
  'international',
  'center',
  'centre',
  'computing',
  'engineering',
  'department',
  'school',
  'academy',
  'foundation',
  'hospital',
  'medical',
  'faculty',
  'laboratory',
  'labs',
  'lab',
  'the',
  'and',
  'for',
  'of',
  'in',
  'at',
  'de',
  'la',
  'del',
  'des',
  'di',
  'du',
  'van',
  'von',
]);

export function normalizeInstitutionText(name: string): string {
  return foldLatinExtendedAccents(name)
    .toLowerCase()
    .replace(/[–—-]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeInstitutionCompact(name: string): string {
  return normalizeInstitutionText(name).replace(/\s+/g, '');
}

export function extractDistinctiveInstitutionTokens(name: string): string[] {
  return normalizeInstitutionText(name)
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !INSTITUTION_GENERIC_WORDS.has(t));
}

/**
 * Checks whether two institution names refer to the same institution, allowing
 * spacing/hyphenation variations ("South East University" <-> "Southeast University",
 * "East-West University" <-> "East West University") while rejecting distinct institutions
 * that add distinguishing qualifiers ("South East University" != "South East European University").
 */
export function areInstitutionNamesEquivalent(
  nameA: string,
  nameB: string
): boolean {
  const normA = normalizeInstitutionText(nameA);
  const normB = normalizeInstitutionText(nameB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;

  const compactA = normA.replace(/\s+/g, '');
  const compactB = normB.replace(/\s+/g, '');
  if (compactA === compactB) return true;

  const distA = extractDistinctiveInstitutionTokens(normA);
  const distB = extractDistinctiveInstitutionTokens(normB);
  if (distA.length === 0 || distB.length === 0) return false;

  const joinedA = distA.join('');
  const joinedB = distB.join('');
  if (joinedA === joinedB && joinedA.length >= 3) return true;

  // Check if all distinctive tokens match symmetrically (no extra distinguishing qualifier)
  const setA = new Set(distA);
  const setB = new Set(distB);
  const aInB = distA.every((t) => setB.has(t) || joinedB.includes(t));
  const bInA = distB.every((t) => setA.has(t) || joinedA.includes(t));
  return aInB && bInA;
}

export interface InstitutionScoreResult {
  score: number;
  tokenHits: number;
  exactMatch: boolean;
  countryMatches: boolean;
  extraDistTokens: number;
}

const INSTITUTION_SUBUNIT_QUALIFIERS = new Set([
  'medical',
  'hospital',
  'clinic',
  'dental',
  'pharmacy',
  'nursing',
  'veterinary',
  'school',
  'faculty',
  'department',
  'laboratory',
  'labs',
  'lab',
  'center',
  'centre',
  'press',
  'museum',
  'library',
  'observatory',
]);

/**
 * Scores an official institution candidate (from OpenAlex or ROR) against a parsed
 * query name and optional ISO country hint, with compound-word awareness and strict
 * penalty for extra distinguishing qualifiers, unrequested sub-units, or wrong country.
 */
export function scoreInstitutionCandidate(params: {
  queryName: string;
  candidateName: string;
  candidateAliases?: string[];
  candidateCountryCode?: string;
  countryHint?: string;
}): InstitutionScoreResult {
  const qNorm = normalizeInstitutionText(params.queryName);
  const qCompact = qNorm.replace(/\s+/g, '');
  const qAllWords = qNorm.split(/\s+/).filter(Boolean);
  const qAllWordSet = new Set(qAllWords);
  const qTokens = extractDistinctiveInstitutionTokens(qNorm);
  const qJoined = qTokens.join('');

  const allNames = [
    params.candidateName,
    ...(params.candidateAliases || []),
  ].filter(Boolean);

  const candCc = String(params.candidateCountryCode || '')
    .trim()
    .toUpperCase();
  const hintCc = String(params.countryHint || '')
    .trim()
    .toUpperCase();
  const countryMatches = Boolean(hintCc && candCc && candCc === hintCc);

  let bestNameScore = -999;
  let bestTokenHits = 0;
  let bestExact = false;
  let bestExtraDist = 0;

  for (const rawCand of allNames) {
    const cNorm = normalizeInstitutionText(rawCand);
    if (!cNorm) continue;
    const cCompact = cNorm.replace(/\s+/g, '');
    const cAllWords = cNorm.split(/\s+/).filter(Boolean);
    const cAllWordSet = new Set(cAllWords);
    const cTokens = extractDistinctiveInstitutionTokens(cNorm);
    const cJoined = cTokens.join('');

    const unrequestedSubunits = cAllWords.filter(
      (w) => INSTITUTION_SUBUNIT_QUALIFIERS.has(w) && !qAllWordSet.has(w)
    ).length;
    const missingSubunits = qAllWords.filter(
      (w) => INSTITUTION_SUBUNIT_QUALIFIERS.has(w) && !cAllWordSet.has(w)
    ).length;

    const isExact =
      unrequestedSubunits === 0 &&
      missingSubunits === 0 &&
      (cNorm === qNorm ||
        cCompact === qCompact ||
        (qJoined.length >= 4 && qJoined === cJoined));

    let hits = 0;
    for (const qt of qTokens) {
      if (
        cTokens.includes(qt) ||
        (qt.length >= 3 && cCompact.includes(qt))
      ) {
        hits++;
      }
    }
    // Also detect compound-joined pairs (e.g. "south" + "east" matching "southeast")
    if (hits < qTokens.length && qTokens.length >= 2) {
      for (let i = 0; i < qTokens.length - 1; i++) {
        const pair = qTokens[i] + qTokens[i + 1];
        if (pair.length >= 5 && cTokens.some((ct) => ct === pair)) {
          hits = Math.min(qTokens.length, hits + 2);
        }
      }
    }

    const extraDist = cTokens.filter(
      (ct) =>
        !qTokens.includes(ct) &&
        !qJoined.includes(ct) &&
        !(ct.length >= 4 && qCompact.includes(ct))
    ).length;

    let score = hits * 25;
    if (isExact) score += 90;
    else if (
      qTokens.length > 0 &&
      hits === qTokens.length &&
      extraDist === 0 &&
      unrequestedSubunits === 0
    ) {
      score += 55;
    }
    if (extraDist > 0) {
      score -= extraDist * 22;
    }
    if (unrequestedSubunits > 0) {
      score -= unrequestedSubunits * 35;
    }
    if (missingSubunits > 0) {
      score -= missingSubunits * 18;
    }

    if (score > bestNameScore) {
      bestNameScore = score;
      bestTokenHits = hits;
      bestExact = isExact;
      bestExtraDist = extraDist + unrequestedSubunits;
    }
  }

  let totalScore = bestNameScore === -999 ? -100 : bestNameScore;
  if (hintCc) {
    if (candCc === hintCc) totalScore += 95;
    else if (candCc) totalScore -= 95;
  }

  return {
    score: totalScore,
    tokenHits: bestTokenHits,
    exactMatch: bestExact,
    countryMatches,
    extraDistTokens: bestExtraDist,
  };
}

/**
 * Strict, globally fair filter for non-paper items (datasets, preprints, code repositories,
 * theses, errata, patents, corrupted citation strings) without falsely dropping real papers
 * with short titles, numeric prefixes, or single-word journals (Nature, Science, Sensors, etc.).
 */
export function shouldExcludeNonPaperRecord(params: {
  title: string;
  venue?: string;
  workType?: string;
  sourceType?: string;
  citations?: number;
  year?: number;
  fromGoogleScholar?: boolean;
}): boolean {
  const title = (params.title || '').trim();
  const rawVenue = (params.venue || '').trim();
  const tLower = title.toLowerCase();
  const vLower = rawVenue.toLowerCase();
  const wType = (params.workType || '').toLowerCase();
  const sType = (params.sourceType || '').toLowerCase();
  const fromGs = Boolean(params.fromGoogleScholar);

  if (!title || title.length < 4) return true;

  // 1. Corrupted Google Scholar duplicate/footnote strings or author-list fragments in venue
  if (/,\s*0(\s|$)/.test(title) || /,\s*0(\s|$)/.test(rawVenue)) return true;
  if (
    tLower.includes('the author (s)') ||
    tLower.includes('the author(s)') ||
    /^[a-z]{1,3}\d{4,}$/i.test(title) ||
    /^[a-z]{1,3}\d{4,}\b/i.test(tLower) ||
    /^\[\d+\]\s*/.test(title) ||
    /^\d+$/.test(title) ||
    /\bpp\.\s*\d+/i.test(title) ||
    /\bet\s+al\b/i.test(vLower) ||
    // Venues that are actually author citation headers (e.g., "Surname, F., 2020" or "Surname, A. B.")
    (!/journal|conf|proc|trans|ieee|lett|rev|symp|ann|bull|arch|commun|adv|res|rep|chem|phys|eng|med|sci/i.test(
      vLower
    ) &&
      /^[a-z]+,\s*[a-z]\.?(?:\s+[a-z]\.?)?(?:,\s*(?:19|20)\d{2})?$/i.test(
        vLower
      )) ||
    /^seta-d-\d+/i.test(vLower) ||
    (!fromGs &&
      (rawVenue.includes('…') || rawVenue.includes('...')) &&
      !/conference|symposium|workshop|proceedings|journal|ieee|international|lecture|transactions|nature|science|acm|springer|elsevier|wiley|mdpi/i.test(
        vLower
      ) &&
      rawVenue.length < 20)
  ) {
    return true;
  }

  // 2. Official Crossref / OpenAlex non-article work types
  // Note: OpenAlex frequently labels peer-reviewed NeurIPS/ICLR/Handbook/Letters papers as
  // 'repository', 'preprint', 'posted-content', 'report', or 'letter'. Never drop a verified
  // Google Scholar publication solely because of those OpenAlex tags.
  const strictNonPaperTypes = [
    'dataset',
    'dissertation',
    'thesis',
    'peer-review',
    'component',
    'grant',
    'standard',
    'paratext',
    'erratum',
    'corrigendum',
    'retraction',
    'editorial',
  ];
  const oaOnlyExcludedTypes = [
    'posted-content',
    'preprint',
    'report',
    'letter',
  ];
  const excludedTypes = fromGs
    ? strictNonPaperTypes
    : [...strictNonPaperTypes, ...oaOnlyExcludedTypes];
  if (excludedTypes.some((et) => wType === et || wType.includes(et))) {
    return true;
  }
  if (!fromGs && sType === 'repository') {
    return true;
  }

  // 3. Open Data, Datasets, Code Repositories, Theses & Patents in Venue
  // Preprint servers (arXiv, bioRxiv, medRxiv, SSRN) are excluded only on OpenAlex-only fallback
  // to avoid duplicating published journal versions; direct Google Scholar profile entries are preserved.
  const alwaysExcludedVenuePatterns = [
    'mendeley data',
    'mendeley',
    'dataverse',
    'harvard dataverse',
    'dans data station',
    'data archiving and networked services',
    '(dans)',
    '[google scholar]',
    'stays neutral with regard to jurisdictional claims',
    'zenodo',
    'figshare',
    'dryad',
    'kaggle',
    'github',
    'gitlab',
    'bitbucket',
    'sourceforge',
    'code ocean',
    'open science framework',
    'osf.io',
    'virological',
  ];
  const alwaysExcludedVenueRegexes: RegExp[] = [
    /\b(?:phd|master'?s?|bachelor'?s?|doctoral|honor'?s?)?\s*thesis\b/i,
    /\bdissertation\b/i,
    /\bposter(?:s|\s+session|\s+presentation)?\b/i,
    /\b(?:us\s+)?patents?\b/i,
  ];
  const oaOnlyPreprintVenuePatterns = [
    'arxiv',
    'biorxiv',
    'medrxiv',
    'techrxiv',
    'chemrxiv',
    'engrxiv',
    'ssrn',
    'research square',
    'preprints',
    'authorea',
    'hal-',
    'technical report',
    'working paper',
    'white paper',
  ];
  const nonPaperVenuePatterns = fromGs
    ? alwaysExcludedVenuePatterns
    : [...alwaysExcludedVenuePatterns, ...oaOnlyPreprintVenuePatterns];
  if (
    nonPaperVenuePatterns.some((pat) => vLower.includes(pat)) ||
    alwaysExcludedVenueRegexes.some((rx) => rx.test(vLower))
  ) {
    return true;
  }

  // 4. Open data repositories in Title or Venue
  const repositoryPatterns = [
    'zenodo',
    'dataverse',
    'figshare',
    'dryad',
    'mendeley data',
    'kaggle',
    'github.com',
    'code ocean',
    '[data set]',
    '[dataset]',
    'replication data',
    'open data repository',
  ];
  if (
    repositoryPatterns.some(
      (pat) => tLower.includes(pat) || vLower.includes(pat)
    )
  ) {
    return true;
  }

  // 5. Dataset repository versions, supplementary files, theses & dissertations
  if (
    /\bversion\s+v?\d+/i.test(vLower) ||
    /\bversion\s+v?\d+/i.test(tLower) ||
    /\bv\d+\.\[google/i.test(vLower) ||
    /^data\s+for:/i.test(tLower) ||
    /^supplementary\s+(data|material|information)/i.test(tLower) ||
    /\bcode\s+repository\b/i.test(tLower) ||
    /\b(phd|master'?s|doctoral)\s+(thesis|dissertation)\b/i.test(tLower)
  ) {
    return true;
  }

  // 6. Unverified entries with no venue, zero citations, and no valid publication year
  if (
    (!vLower || vLower === 'academic venue') &&
    (params.citations || 0) === 0 &&
    (!params.year || params.year <= 0)
  ) {
    return true;
  }

  // 7. Malformed Google Scholar citation fragments where the title is just a truncated author list
  if (
    title.length < 40 &&
    (/,\s*[A-Z]\.?(\s*,\s*|\s+and\s*$|$)/.test(title) ||
      /^(?:[A-Z]\.?\s+){2,}[A-Z][a-z]+(?:\s*,\s*|\s+and\b|$)/.test(title))
  ) {
    return true;
  }

  return false;
}

const CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,}/gu;

export function tokenizeTitleWords(title: string): string[] {
  const folded = foldLatinExtendedAccents(title).toLowerCase();
  const tokens: string[] = [];
  const seen = new Set<string>();
  const addTok = (tok: string) => {
    if (tok && !seen.has(tok)) {
      seen.add(tok);
      tokens.push(tok);
    }
  };

  for (const rawTok of folded.match(/[\p{L}\p{N}]+/gu) || []) {
    const isAsciiOnly = /^[a-z0-9]+$/.test(rawTok);
    if (isAsciiOnly) {
      if (rawTok.length > 2) addTok(rawTok);
    } else if (rawTok.length >= 2) {
      addTok(rawTok);
    }
  }

  // Emit overlapping 2-character shingles for unspaced CJK phrases so fuzzy Crossref/OpenAlex matching works
  for (const cjkRun of folded.match(CJK_RUN_RE) || []) {
    if (cjkRun.length >= 4) {
      for (let i = 0; i < cjkRun.length - 1; i++) {
        addTok(cjkRun.slice(i, i + 2));
      }
    }
  }

  return tokens;
}

/**
 * Matches a Google Scholar publication title to its corresponding OpenAlex work record
 * without falsely colliding distinct papers that share a common opening prefix
 * (e.g. "A comprehensive review of ...") while supporting all Unicode scripts.
 */
export function matchGsTitleToOpenAlexWork(
  gsTitle: string,
  oaWorks: any[],
  gsYear?: number,
  excludeOaIds?: Set<string>
): any | null {
  const gsNorm = normalizeUnicodeTitleKey(gsTitle);
  const hasCjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
    gsTitle || ''
  );
  if (gsNorm.length < (hasCjk ? 3 : 4)) return null;

  const hasValidGsYear = typeof gsYear === 'number' && gsYear >= 1950;
  const availableWorks = excludeOaIds
    ? oaWorks.filter((w) => {
        const id = String(w?.id || '');
        return !id || !excludeOaIds.has(id);
      })
    : oaWorks;

  const isYearCompatible = (w: any, isExactTitle: boolean): boolean => {
    if (!hasValidGsYear) return true;
    const oaYear = Number(w?.publication_year || 0);
    if (oaYear < 1950) return true;
    const diff = Math.abs(oaYear - gsYear!);
    // Short ambiguous ASCII titles (e.g. "Deep learning") require exact year match when another edition exists
    if (!hasCjk && gsNorm.length <= 20) return diff === 0;
    return isExactTitle ? diff <= 2 : diff <= 2;
  };

  const pickClosestYear = (matches: any[]): any | null => {
    if (matches.length === 0) return null;
    if (!hasValidGsYear || matches.length === 1) return matches[0];
    return [...matches].sort((a, b) => {
      const da = Math.abs((Number(a?.publication_year) || gsYear!) - gsYear!);
      const db = Math.abs((Number(b?.publication_year) || gsYear!) - gsYear!);
      return da - db;
    })[0];
  };

  // 1. Exact normalized match
  const exactMatches: any[] = [];
  for (const w of availableWorks) {
    const oaTitle = String(w?.title || w?.display_name || '');
    const oaNorm = normalizeUnicodeTitleKey(oaTitle);
    if (!oaNorm) continue;
    if (oaNorm === gsNorm && isYearCompatible(w, true)) {
      exactMatches.push(w);
    }
  }
  if (exactMatches.length > 0) return pickClosestYear(exactMatches);

  // 2. High-coverage containment match (handles truncated titles or subtitle variants safely)
  const containmentMatches: any[] = [];
  const minContainLen = hasCjk ? 10 : 28;
  for (const w of availableWorks) {
    const oaTitle = String(w?.title || w?.display_name || '');
    const oaNorm = normalizeUnicodeTitleKey(oaTitle);
    if (!oaNorm) continue;
    const minLen = Math.min(gsNorm.length, oaNorm.length);
    const maxLen = Math.max(gsNorm.length, oaNorm.length);
    if (
      minLen >= minContainLen &&
      minLen / maxLen >= 0.7 &&
      (oaNorm.includes(gsNorm) || gsNorm.includes(oaNorm)) &&
      isYearCompatible(w, false)
    ) {
      containmentMatches.push(w);
    }
  }
  if (containmentMatches.length > 0) return pickClosestYear(containmentMatches);

  // 3. Token overlap scored against max token count (prevents short titles matching long unrelated titles)
  const gsTokens = new Set(tokenizeTitleWords(gsTitle));
  if (gsTokens.size < 3) return null;
  let bestWork: any = null;
  let bestScore = 0;

  for (const w of availableWorks) {
    if (!isYearCompatible(w, false)) continue;
    const oaTitle = String(w?.title || w?.display_name || '');
    const oaTokens = Array.from(new Set(tokenizeTitleWords(oaTitle)));
    if (oaTokens.length < 3) continue;
    let overlap = 0;
    for (const t of oaTokens) {
      if (gsTokens.has(t)) overlap++;
    }
    const maxSize = Math.max(gsTokens.size, oaTokens.length);
    const score = overlap / maxSize;
    if (score > bestScore && score >= 0.72) {
      bestScore = score;
      bestWork = w;
    }
  }
  return bestWork;
}

/**
 * Determines whether the target researcher is the first author in a Google Scholar
 * authors string (which formats names as "J Smith, A Jones, B Brown" or "MR Amin, ...").
 */
export function detectFirstAuthorFromGsText(
  authorsText: string,
  targetName: string,
  isSameNameFn: (candidate: string, target: string) => boolean
): 'First Author' | 'Co-Author' {
  const firstAuthor = String(authorsText || '')
    .split(',')[0]
    ?.replace(/\.\.\./g, '')
    .trim();
  if (!firstAuthor || !targetName) return 'Co-Author';
  return isSameNameFn(firstAuthor, targetName) ? 'First Author' : 'Co-Author';
}
