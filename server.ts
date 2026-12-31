import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import dotenv from 'dotenv';
import firebaseAppletConfig from './firebase-applet-config.json';
import {
  AuthProvider,
  AuthenticatedResearcherRecord,
  EMAIL_OTP_COOKIE_NAME,
  ORCID_SESSION_COOKIE_NAME,
  ORCID_STATE_COOKIE_NAME,
  OrcidAccountStore,
  OrcidConflictError,
  OrcidEnvironment,
  OrcidUnauthorizedError,
  OrcidValidationError,
  createInMemoryAccountMirror,
  createSignedEmailOtpToken,
  createSignedOAuthState,
  createSignedSessionToken,
  deriveAuthSecret,
  exchangeOrcidAuthorizationCode,
  getOrcidEndpoints,
  normalizeOrcidId,
  parseCookies,
  resolvePublicBaseUrl,
  serializeCookie,
  validateOrcidClientId,
  verifyAndResolveOrcidIdentity,
  verifySignedEmailOtpToken,
  verifySignedOAuthState,
  verifySignedSessionToken,
} from './src/server/orcidAuth';
import {
  DigestCoAuthorSummary,
  DigestWorkItem,
  PublicResearcherSummary,
  SocialNetworkStore,
} from './src/server/socialStore';
import { normalizeResearcherKey } from './src/server/feedRanking';
import {
  fetchScholarHtmlViaProviders,
  hasAnyHtmlProxyProvider,
  hasAnyScholarApiProvider,
  isValidScholarHtmlDocument,
} from './src/server/scholarFetchProviders';
import {
  DepartmentConflictError,
  DepartmentForbiddenError,
  DepartmentNotFoundError,
  DepartmentStore,
  DepartmentValidationError,
} from './src/server/departmentStore';
import {
  aggregateDepartmentResearcherProfiles,
  DepartmentDashboardPayload,
  DepartmentSummary,
  FacultyProfileWithMeta,
  isSameDepartmentIdentity,
  reconstructFacultyProfileFromDepartmentPayload,
} from './src/utils/departmentAnalytics';
import {
  DESIGNATED_DEPARTMENT_OWNERS,
  PRE_REGISTERED_DEPARTMENTS,
} from './src/server/registeredDepartments';
import {
  DAILY_CACHE_TTL_MS,
  DEPARTMENT_REFRESH_TTL_MS,
  DailyAnalysisCache,
} from './src/server/dailyAnalysisCache';
import {
  FallbackProfileCacheEntry,
  syncDepartmentPayloadWithCache,
} from './src/server/departmentCacheSync';
import {
  authorOrderResolver,
  applyAuthorOrderToPublication,
  normalizeDoiForOrderLookup,
} from './src/server/authorOrderResolver';
import {
  AdaptiveRateController,
  AdaptiveRateStateStore,
  DEFAULT_SCHOLAR_DIRECT_PROFILE,
  DEFAULT_SCHOLAR_RELAY_PROFILE,
} from './src/server/adaptiveRateController';
import {
  areOrcidsConflicting,
  buildYahooScholarSearchQueries,
  doesInstitutionTextStrictlyMatchKeywords,
  extractAffiliationKeywords,
  extractPortraitUrlFromHtml,
  extractSameInstitutionAuthorIds,
  isSameResearcherNameMatch,
  mapOrcidWorksSummaryToOpenAlexFormat,
  normalizeAsciiWords,
  normalizeOrcidUrl,
  pickDisambiguationTitles,
  pickInstitutionalProfileUrls,
  rankOpenAlexAuthorsFromWorks,
  scoreOpenAlexAuthorCandidate,
  shouldKeepCrossrefFallbackWork,
} from './src/server/openAlexDisambiguation';
import {
  extractCandidateScholarIdsFromGsAuthorSearchHtml,
  extractCandidateScholarIdsFromSearchHtml,
  extractEmbeddedOrcid,
  extractGeneralUrlsFromDdgHtml,
  extractScholarIdentityFromDdgHtml,
  extractScholarIdentityFromYahooHtml,
  lookupScholarIdentityInStores,
  lookupScholarWorkEvidenceInStores,
  ResolvedScholarIdentity,
  ScholarWorkEvidence,
} from './src/server/scholarIdentityResolver';
import {
  ContinentName,
  ISO_COUNTRY_INFO,
  extractInstitutionFromRawAffiliations,
  getCountryGeoInfo,
  inferCountryCodeFromAffiliationString,
} from './src/server/affiliationParser';
import {
  parseScholarCitationCount,
  inferCountryCodeFromEmailDomain,
  areInstitutionNamesEquivalent,
  scoreInstitutionCandidate,
  shouldExcludeNonPaperRecord,
  matchGsTitleToOpenAlexWork,
  detectFirstAuthorFromGsText,
  foldLatinExtendedAccents,
  normalizeUnicodeTitleKey,
  tokenizeTitleWords,
} from './src/server/scholarAccuracyHelpers';
import {
  scimagoSjrIndex,
  normalizeJournalTitleKey,
} from './src/server/scimagoIndex';
export { shouldExcludeNonPaperRecord };
import {
  CoAuthorAffiliation,
  Publication,
  Quartile,
  PublicationType,
  AuthorshipRole,
  ResearcherProfile,
  OfficialScholarMetrics,
  normalizePublicationsVenueConsistency,
  getJournalImpactFactor,
  getAuthoritativeQuartile,
  parseGoogleScholarInput,
  parseStrictGoogleScholarProfileInput,
} from './src/utils/scholarAnalytics';

dotenv.config();

function slugifyInstitution(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/–|—/g, '-')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 42) || 'institution'
  );
}

function normalizeUniversityDisplayName(name: string): string {
  const cleaned = name
    .replace(/East–West University/gi, 'East West University')
    .replace(/\s*\([A-Z0-9-]{2,10}\)\s*$/g, '')
    .trim();
  if (/^university of girona$/i.test(cleaned)) return 'Universitat de Girona';
  if (/^university politehnica timisoara$/i.test(cleaned))
    return 'Politehnica University of Timisoara';
  if (/^cnrs$/i.test(cleaned))
    return 'Centre National de la Recherche Scientifique';
  return cleaned;
}

/**
 * Strips volume, issue, page numbers, years, and publisher suffixes from Google Scholar venue strings
 * so journals are never split into separate entries (e.g. "Electronics 13 (11), 2153" -> "Electronics").
 */
export function cleanVenueName(rawVenue: string): string {
  if (!rawVenue) return 'Academic Venue';
  let v = rawVenue
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec) || 32))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) =>
      String.fromCodePoint(parseInt(hex, 16) || 32)
    )
    .replace(/\s+/g, ' ')
    .replace(/,\s*(19|20)\d{2}\s*$/, '')
    .trim();

  // Collapse duplicated venue strings joined by " - " (e.g. "CVPR/Proceedings - CVPR/Proceedings")
  const dashSplit = v.split(/\s+-\s+/);
  if (
    dashSplit.length === 2 &&
    dashSplit[0].trim().toLowerCase() === dashSplit[1].trim().toLowerCase()
  ) {
    v = dashSplit[0].trim();
  }
  v = v.replace(/\/Proceedings$/i, '').trim();

  // Strip volume/issue/page patterns like "13 (11), 2153", "321, 117242", "102 (1), 159-172. e7", "vol. 12, no. 3, pp. 1-10", ", 109021"
  v = v
    .replace(/,?\s*\bvol\.?\s*\d+.*$/i, '')
    .replace(/,?\s*\bno\.?\s*\d+.*$/i, '')
    .replace(/,?\s*\bpp\.?\s*\d+.*$/i, '')
    .replace(/\s*\((?:cat\.?\s*no\.?|vol\.?|pp\.?|no\.?)[^)]*\)/i, '')
    .replace(/(?:,\s*|\s+)\b(?:cat\.?\s*no\.?|vol\.?|pp\.?|no\.?)\s*[:#]?\s*\d+.*$/i, '')
    .replace(/\s+\d+\s*\([^)]+\).*$/i, '')
    .replace(/\s+\d+\s*,\s*[\d–eE.-]+.*$/i, '')
    .replace(/,\s*\d+-\d+.*$/i, '')
    .replace(/,\s*[A-Za-z]?\d{4,8}\s*$/i, '')
    .replace(/\s+\(\d{4}\)\s*$/i, '')
    .replace(/\s+\d{1,4}\s*$/i, '')
    .replace(/[…\.\s\(]+$/, '')
    .replace(/^[,\s\)-]+|[,\s\(-]+$/g, '')
    .trim();

  // Only strip trailing ")" if parentheses are unbalanced (preserve "(4M)", "(ICREST)", "(CVPR)", etc.)
  const openCount = (v.match(/\(/g) || []).length;
  const closeCount = (v.match(/\)/g) || []).length;
  if (closeCount > openCount && v.endsWith(')')) {
    v = v.replace(/\)+$/, '').trim();
  }
  if (openCount > closeCount && /\([^)]*$/.test(v)) {
    const trailingOpenIdx = v.lastIndexOf('(');
    const trailingFragment = v.slice(trailingOpenIdx + 1).trim();
    if (!trailingFragment || trailingFragment.length <= 2) {
      v = v.slice(0, trailingOpenIdx).trim();
    }
  }

  // Canonicalize major journals & conferences so the same venue is never fragmented
  if (/^renewable\s+(and\s+)?sustainable\s+energy\s+rev/i.test(v))
    return 'Renewable and Sustainable Energy Reviews';
  if (/^applied\s+energy/i.test(v) || /^appl\.\s*energy/i.test(v))
    return 'Applied Energy';
  if (/^proceedings\s+of\s+the\s+ieee/i.test(v) || /^proc\.\s*ieee/i.test(v))
    return 'Proceedings of the IEEE';
  if (/^nature communications/i.test(v) || /^nat\.\s*commun/i.test(v)) return 'Nature Communications';
  if (/^the embo journal$/i.test(v)) return 'The EMBO Journal';
  if (/^ieee access$/i.test(v)) return 'IEEE Access';
  if (/^plos one$/i.test(v)) return 'PLOS ONE';
  if (/^scientific reports$/i.test(v)) return 'Scientific Reports';
  if (/^front(\.|iers in)\s*plant\s*sci/i.test(v)) return 'Frontiers in Plant Science';
  if (/^(sustainable\s+)?energy\s+technol(\.|ogies)\s*(and\s+)?assess/i.test(v))
    return 'Sustainable Energy Technologies and Assessments';
  if (/^energy conversion and management:?\s*x$/i.test(v))
    return 'Energy Conversion and Management: X';
  if (/^energy conversion and management$/i.test(v))
    return 'Energy Conversion and Management';
  if (/^energy$/i.test(v)) return 'Energy';
  if (/^gub journal of science and engineering/i.test(v))
    return 'GUB Journal of Science and Engineering';
  if (/^journal of engineering and technology\s*(\(jet\))?$/i.test(v))
    return 'Journal of Engineering and Technology';
  if (
    /^int\.\s*j\.\s*comput\.\s*sci\.\s*netw/i.test(v) ||
    /^international journal of computer science and network security/i.test(v)
  ) {
    return 'International Journal of Computer Science and Network Security';
  }
  if (!v || v.length <= 2) return 'Academic Venue';
  return v;
}

// shouldExcludeNonPaperRecord is imported and re-exported from ./src/server/scholarAccuracyHelpers

interface OpenAlexGeoRecord {
  id: string;
  display_name: string;
  ror?: string;
  country_code?: string;
  geo?: {
    city?: string;
    country?: string;
    country_code?: string;
    latitude?: number;
    longitude?: number;
  };
}

// Persistent runtime cache for official ROR + Wikidata + OpenAlex institution coordinates
const officialInstitutionGeoCache = new Map<
  string,
  Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'>
>();

/**
 * Queries Wikidata SPARQL for exact physical campus coordinates (wdt:P625) by ROR ID (wdt:P6782) or institution label.
 */
async function queryWikidataInstitutionCoords(
  institutionName: string,
  rorId?: string
): Promise<{ lat: number; lng: number } | null> {
  try {
    const cleanRor = rorId
      ? rorId.replace('https://ror.org/', '').trim()
      : '';
    const sparql = cleanRor
      ? `SELECT ?coord WHERE { ?item wdt:P6782 "${cleanRor}". ?item wdt:P625 ?coord. } LIMIT 1`
      : `SELECT ?coord WHERE { ?item rdfs:label "${institutionName.replace(
          /"/g,
          ''
        )}"@en. ?item wdt:P625 ?coord. } LIMIT 1`;
    const res = await fetch(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(
        sparql
      )}`,
      {
        headers: {
          'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
        },
        signal: AbortSignal.timeout(3600),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    const wkt = String(data?.results?.bindings?.[0]?.coord?.value || '');
    const m = wkt.match(/Point\(([-\d.]+)\s+([-\d.]+)\)/i);
    if (m) {
      const lng = Number(m[1]);
      const lat = Number(m[2]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        return { lat, lng };
      }
    }
  } catch {
    // Ignore timeout
  }
  return null;
}

const openAlexJsonCache = new Map<string, { ts: number; data: any }>();
let nextOpenAlexDirectSlotAt = 0;
let openAlexBudgetExhaustedUntil = 0;

async function acquireOpenAlexDirectSlot(): Promise<void> {
  const now = Date.now();
  const waitMs = Math.max(0, nextOpenAlexDirectSlotAt - now);
  nextOpenAlexDirectSlotAt = Math.max(now, nextOpenAlexDirectSlotAt) + 85;
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

/**
 * Fetches JSON from OpenAlex with in-memory caching, burst pacing, and automatic fallback via 0-credit endpoints or relays if HTTP 429 occurs.
 */
async function fetchOpenAlexJson(
  url: string,
  timeoutMs: number = 3800
): Promise<any | null> {
  const canonicalUrl = url
    .replace(/([?&])(mailto|api_key)=[^&]+(&|$)/gi, (_m, p1, _k, p3) =>
      p3 === '&' ? p1 : ''
    )
    .replace(/[?&]$/, '');

  const cached = openAlexJsonCache.get(canonicalUrl);
  if (cached && Date.now() - cached.ts < 30 * 60 * 1000) {
    return cached.data;
  }

  const apiKey = process.env.OPENALEX_API_KEY?.trim();
  const fullUrl = apiKey
    ? `${canonicalUrl}${
        canonicalUrl.includes('?') ? '&' : '?'
      }api_key=${encodeURIComponent(apiKey)}`
    : canonicalUrl;

  const searchMatch = canonicalUrl.match(
    /^https:\/\/api\.openalex\.org\/(sources|institutions|works|authors)\?(?:.*&)?search=([^&]+)/i
  );
  const resolveSearchViaZeroCreditAutocomplete = async (
    entity: string,
    encodedQuery: string
  ): Promise<any | null> => {
    try {
      await acquireOpenAlexDirectSlot();
      const autoUrl = `https://api.openalex.org/autocomplete/${entity}?q=${encodedQuery}`;
      const autoRes = await fetch(autoUrl, {
        headers: { 'User-Agent': 'ScholarLens/2.0' },
        signal: AbortSignal.timeout(Math.min(timeoutMs, 3200)),
      });
      if (!autoRes.ok) return null;
      const autoData = (await autoRes.json()) as any;
      let autoItems: any[] = Array.isArray(autoData?.results)
        ? [...autoData.results]
        : [];

      if (entity === 'authors') {
        const decoded = decodeURIComponent(encodedQuery.replace(/\+/g, ' ')).trim();
        const words = decoded.split(/\s+/).filter(Boolean);
        if (words.length === 2) {
          const invertedQuery = encodeURIComponent(`${words[1]} ${words[0]}`);
          try {
            const invUrl = `https://api.openalex.org/autocomplete/authors?q=${invertedQuery}`;
            const invRes = await fetch(invUrl, {
              headers: { 'User-Agent': 'ScholarLens/2.0' },
              signal: AbortSignal.timeout(Math.min(timeoutMs, 2500)),
            });
            if (invRes.ok) {
              const invData = (await invRes.json()) as any;
              const invItems: any[] = Array.isArray(invData?.results) ? invData.results : [];
              const seenIds = new Set(autoItems.map((x) => String(x?.id || '')));
              for (const it of invItems) {
                const iId = String(it?.id || '');
                if (iId && !seenIds.has(iId)) {
                  seenIds.add(iId);
                  autoItems.push(it);
                }
              }
            }
          } catch {
            // Ignore inverted query failure
          }
        }
        autoItems.sort((a, b) => {
          const aNameMatch =
            a?.display_name && isSameResearcherName(a.display_name, decoded) ? 1 : 0;
          const bNameMatch =
            b?.display_name && isSameResearcherName(b.display_name, decoded) ? 1 : 0;
          if (aNameMatch !== bNameMatch) return bNameMatch - aNameMatch;
          return Number(b?.cited_by_count || 0) - Number(a?.cited_by_count || 0);
        });
      }

      if (autoItems.length === 0) {
        const emptyResult = { results: [] };
        openAlexJsonCache.set(canonicalUrl, {
          ts: Date.now(),
          data: emptyResult,
        });
        return emptyResult;
      }
      const maxSingletons =
        entity === 'authors' ? 10 : entity === 'institutions' ? 3 : 2;
      const shortIds = autoItems
        .slice(0, maxSingletons)
        .map((item) =>
          String(item?.id || '')
            .replace('https://openalex.org/', '')
            .trim()
        )
        .filter(Boolean);
      const fullItems = (
        await Promise.all(
          shortIds.map((sId) =>
            fetchOpenAlexJson(
              `https://api.openalex.org/${entity}/${sId}`,
              Math.min(timeoutMs, 3200)
            )
          )
        )
      ).filter((item) => Boolean(item?.id));
      const payload = { results: fullItems };
      openAlexJsonCache.set(canonicalUrl, { ts: Date.now(), data: payload });
      return payload;
    } catch {
      return null;
    }
  };

  const batchFilterMatch = canonicalUrl.match(
    /^https:\/\/api\.openalex\.org\/(institutions|authors|sources|works)\?filter=(?:ids\.)?openalex:([A-Za-z0-9|/https:._-]+?)(?:&|$)/i
  );
  const resolveBatchViaZeroCreditSingletons = async (
    entity: string,
    rawPipeIds: string
  ): Promise<any | null> => {
    const ids = decodeURIComponent(rawPipeIds)
      .split('|')
      .map((x) => x.replace('https://openalex.org/', '').trim())
      .filter(Boolean);
    if (ids.length === 0) return { results: [] };
    const items: any[] = [];
    const chunkSize = 10;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const slice = ids.slice(i, i + chunkSize);
      const chunkItems = await Promise.all(
        slice.map((sId) =>
          fetchOpenAlexJson(
            `https://api.openalex.org/${entity}/${sId}`,
            Math.min(timeoutMs, 3000)
          )
        )
      );
      for (const it of chunkItems) {
        if (it?.id) items.push(it);
      }
    }
    const payload = { results: items };
    openAlexJsonCache.set(canonicalUrl, { ts: Date.now(), data: payload });
    return payload;
  };

  // Preserve explicit OpenAlex `filter=` parameters (e.g. country/institution disambiguation) instead of dropping them via unfiltered autocomplete
  if (searchMatch && !/[?&]filter=/i.test(canonicalUrl)) {
    const zeroCredResult = await resolveSearchViaZeroCreditAutocomplete(
      searchMatch[1].toLowerCase(),
      searchMatch[2]
    );
    if (zeroCredResult) return zeroCredResult;
  }

  // If shared IP daily budget is already known exhausted (and no API key is configured),
  // immediately route batch/search queries to 0-credit singletons or autocomplete without wasting time on guaranteed 429 retries.
  const isBudgetExhausted =
    !apiKey && Date.now() < openAlexBudgetExhaustedUntil;
  const isZeroCreditEndpoint =
    /^https:\/\/api\.openalex\.org\/(?:institutions|authors|sources|works)\/(?:[A-Za-z0-9]+|https?:\/\/doi\.org\/.+|doi:.+|issn:[0-9Xx-]+|orcid:.+)(?:\?|$)/i.test(
      canonicalUrl
    ) ||
    /^https:\/\/api\.openalex\.org\/autocomplete\//i.test(canonicalUrl);

  if (isBudgetExhausted && !isZeroCreditEndpoint) {
    if (batchFilterMatch) {
      const zeroCredBatch = await resolveBatchViaZeroCreditSingletons(
        batchFilterMatch[1].toLowerCase(),
        batchFilterMatch[2]
      );
      if (zeroCredBatch) return zeroCredBatch;
    }
    if (searchMatch) {
      const zeroCredResult = await resolveSearchViaZeroCreditAutocomplete(
        searchMatch[1].toLowerCase(),
        searchMatch[2]
      );
      if (zeroCredResult) {
        const ccFilterMatch = canonicalUrl.match(
          /[?&]filter=[^&]*country_code:([A-Z]{2})/i
        );
        if (ccFilterMatch && Array.isArray(zeroCredResult.results)) {
          const reqCc = ccFilterMatch[1].toUpperCase();
          const filtered = zeroCredResult.results.filter(
            (r: any) =>
              String(r?.geo?.country_code || r?.country_code || '')
                .trim()
                .toUpperCase() === reqCc
          );
          return { results: filtered };
        }
        return zeroCredResult;
      }
    }
  }

  // 1. Direct OpenAlex fetch with burst-pacing gate (prevents 10 req/s 429s)
  const maxAttempts = 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await acquireOpenAlexDirectSlot();
      const res = await fetch(fullUrl, {
        headers: {
          'User-Agent': 'ScholarLens/2.0',
        },
        signal: AbortSignal.timeout(
          attempt === 0 ? timeoutMs : Math.min(timeoutMs + 1500, 6500)
        ),
      });
      if (res.ok) {
        const data = await res.json();
        openAlexJsonCache.set(canonicalUrl, { ts: Date.now(), data });
        return data;
      }
      if (res.status === 429) {
        const retryAfterSec = Number(res.headers.get('retry-after') || '');
        let isDailyBudget = false;
        try {
          const errText = await res.text();
          if (
            /insufficient\s+budget|budget\s+is\s+used\s+up|daily_budget|creditsRemaining":\s*0|dailyRemainingUsd":\s*0/i.test(
              errText
            )
          ) {
            isDailyBudget = true;
          }
        } catch {
          // Ignore body read errors
        }
        if (isDailyBudget && !apiKey) {
          const cooldownSec = Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(Math.max(retryAfterSec, 120), 600)
            : 600;
          openAlexBudgetExhaustedUntil = Date.now() + cooldownSec * 1000;
          break;
        }
        if (attempt + 1 < maxAttempts) {
          const backoffMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0 && retryAfterSec <= 4
              ? retryAfterSec * 1000
              : 350 * (attempt + 1);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        if (!apiKey) {
          openAlexBudgetExhaustedUntil = Math.max(
            openAlexBudgetExhaustedUntil,
            Date.now() + 20 * 1000
          );
        }
        break;
      } else if (res.status < 500) {
        return null;
      } else if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
        continue;
      }
    } catch {
      if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
        continue;
      }
    }
  }

  // Fallback for rate-limited search or batch queries using 0-credit endpoints
  if (searchMatch) {
    const zeroCredResult = await resolveSearchViaZeroCreditAutocomplete(
      searchMatch[1].toLowerCase(),
      searchMatch[2]
    );
    if (zeroCredResult) {
      const ccFilterMatch = canonicalUrl.match(
        /[?&]filter=[^&]*country_code:([A-Z]{2})/i
      );
      if (ccFilterMatch && Array.isArray(zeroCredResult.results)) {
        const reqCc = ccFilterMatch[1].toUpperCase();
        const filtered = zeroCredResult.results.filter(
          (r: any) =>
            String(r?.geo?.country_code || r?.country_code || '')
              .trim()
              .toUpperCase() === reqCc
        );
        return { results: filtered };
      }
      return zeroCredResult;
    }
  }
  if (batchFilterMatch) {
    const zeroCredBatch = await resolveBatchViaZeroCreditSingletons(
      batchFilterMatch[1].toLowerCase(),
      batchFilterMatch[2]
    );
    if (zeroCredBatch) return zeroCredBatch;
  }

  // Fallback for list filter queries (e.g. /works?filter=author.id:...) via external relays
  if (!process.env.VERCEL) {
    const relayTargets = [
      {
        type: 'raw' as const,
        url: `https://allorigins.hexlet.app/raw?url=${encodeURIComponent(
          fullUrl
        )}`,
      },
      {
        type: 'wrapped' as const,
        url: `https://allorigins.hexlet.app/get?disableCache=true&url=${encodeURIComponent(
          fullUrl
        )}`,
      },
      {
        type: 'raw' as const,
        url: `https://scholarlens-analytics.vercel.app/api/scholar/openalex-proxy?url=${encodeURIComponent(
          fullUrl
        )}`,
      },
    ];
    try {
      const relayData = await Promise.any(
        relayTargets.map(async (rt) => {
          const rRes = await fetch(rt.url, {
            signal: AbortSignal.timeout(Math.max(timeoutMs, 5500)),
          });
          if (!rRes.ok) throw new Error(`status ${rRes.status}`);
          const parsed =
            rt.type === 'wrapped'
              ? JSON.parse(String(((await rRes.json()) as any)?.contents || ''))
              : await rRes.json();
          if (!parsed || parsed.error) throw new Error('invalid payload');
          return parsed;
        })
      );
      if (relayData) {
        openAlexJsonCache.set(canonicalUrl, { ts: Date.now(), data: relayData });
        return relayData;
      }
    } catch {
      // All relays failed
    }
  }
  return null;
}

/**
 * Resolves any university or research institute strictly from official sources:
 * 1. OpenAlex /institutions GeoNames record + Wikidata wdt:P625 campus coordinates
 * 2. Research Organization Registry (ROR API v2 `https://api.ror.org/v2/organizations`)
 * 3. OpenAlex Institution Search API
 */
async function resolveInstitutionFromOfficialSources(
  rawInstName: string,
  rawCountryCode: string,
  openAlexId?: string,
  geoCache?: Map<string, OpenAlexGeoRecord>,
  allowDirectIdLookup: boolean = false
): Promise<Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'>> {
  const cleanName = normalizeUniversityDisplayName(rawInstName);
  const normCountryHint = String(rawCountryCode || '').trim().toUpperCase();
  const effectiveCountryHint =
    normCountryHint.length === 2 && normCountryHint !== 'UN'
      ? normCountryHint
      : '';

  const lowerClean = cleanName.toLowerCase();
  const isPlaceholderInst =
    !cleanName ||
    cleanName.length < 3 ||
    new Set([
      'academic research university',
      'research university',
      'academic researcher',
      'academic institution',
      'independent / unlisted',
      'unlisted',
      'unknown',
      'unknown university',
    ]).has(lowerClean);
  if (isPlaceholderInst) {
    const cc = effectiveCountryHint || 'UN';
    const countryInfo =
      cc !== 'UN'
        ? getCountryGeoInfo(cc)
        : { country: 'International', continent: 'Asia' as ContinentName, lat: 20, lng: 0 };
    return {
      universityId: 'unlisted',
      universityName: cleanName || 'Academic Institution',
      city: countryInfo.country,
      country: countryInfo.country,
      countryCode: cc,
      continent: countryInfo.continent,
      lat: countryInfo.lat,
      lng: countryInfo.lng,
    };
  }

  const cacheKey = `${lowerClean}::${openAlexId || effectiveCountryHint}`;
  if (officialInstitutionGeoCache.has(cacheKey)) {
    const cachedInst = officialInstitutionGeoCache.get(cacheKey)!;
    if (!allowDirectIdLookup || cachedInst.city !== cachedInst.country) {
      return cachedInst;
    }
  }

  // 1. Check OpenAlex pre-fetched batch geoCache or direct 0-credit OpenAlex ID lookup
  let rec = openAlexId && geoCache?.has(openAlexId) ? geoCache.get(openAlexId)! : undefined;
  if (!rec && allowDirectIdLookup && openAlexId && /^I\d+$/i.test(openAlexId)) {
    const directInst = await fetchOpenAlexJson(
      `https://api.openalex.org/institutions/${openAlexId}`,
      2600
    );
    if (directInst?.id) {
      rec = directInst;
      geoCache?.set(openAlexId, directInst);
    }
  }
  if (rec) {
    const cc = (
      rec.geo?.country_code ||
      rec.country_code ||
      effectiveCountryHint ||
      'UN'
    ).toUpperCase();
    const countryInfo = getCountryGeoInfo(cc, rec.geo?.country);

    let lat =
      typeof rec.geo?.latitude === 'number'
        ? rec.geo.latitude
        : countryInfo.lat;
    let lng =
      typeof rec.geo?.longitude === 'number'
        ? rec.geo.longitude
        : countryInfo.lng;

    // Only query Wikidata P625 for the primary home institution if OpenAlex geo coordinates are missing
    if (
      allowDirectIdLookup &&
      (typeof rec.geo?.latitude !== 'number' ||
        typeof rec.geo?.longitude !== 'number')
    ) {
      const wdCoords = await queryWikidataInstitutionCoords(
        rec.display_name || cleanName,
        rec.ror
      );
      if (wdCoords) {
        lat = wdCoords.lat;
        lng = wdCoords.lng;
      }
    }

    const resolved: Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'> = {
      universityId: slugifyInstitution(rec.display_name || cleanName),
      universityName: normalizeUniversityDisplayName(
        rec.display_name || cleanName
      ),
      city: rec.geo?.city || rec.geo?.country || countryInfo.country,
      country: rec.geo?.country || countryInfo.country,
      countryCode: cc,
      continent: countryInfo.continent,
      lat,
      lng,
    };
    officialInstitutionGeoCache.set(cacheKey, resolved);
    if (!effectiveCountryHint || cc === effectiveCountryHint) {
      officialInstitutionGeoCache.set(
        `${resolved.universityName.toLowerCase()}::`,
        resolved
      );
    }
    return resolved;
  }

  // Fast path for paper-level co-author institutions that already carry an official OpenAlex country_code
  if (!allowDirectIdLookup && effectiveCountryHint) {
    const countryInfo = getCountryGeoInfo(effectiveCountryHint);
    return {
      universityId: slugifyInstitution(cleanName),
      universityName: cleanName,
      city: countryInfo.country,
      country: countryInfo.country,
      countryCode: effectiveCountryHint,
      continent: countryInfo.continent,
      lat: countryInfo.lat,
      lng: countryInfo.lng,
    };
  }

  // 2. Query official ROR Registry (`https://api.ror.org/v2/organizations`) & OpenAlex Institution Search
  try {
    const rorHeaders = {
      'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
      Accept: 'application/json',
    };
    const [rorRes, oaData] = await Promise.all([
      fetch(
        `https://api.ror.org/v2/organizations?query=${encodeURIComponent(
          cleanName
        )}${
          effectiveCountryHint
            ? `&filter=locations.geonames_details.country_code:${encodeURIComponent(
                effectiveCountryHint
              )}`
            : ''
        }`,
        {
          headers: rorHeaders,
          signal: AbortSignal.timeout(3200),
        }
      ).catch(() => null),
      fetchOpenAlexJson(
        `https://api.openalex.org/institutions?search=${encodeURIComponent(
          cleanName
        )}${
          effectiveCountryHint
            ? `&filter=country_code:${encodeURIComponent(effectiveCountryHint)}`
            : ''
        }&per-page=10&select=id,display_name,ror,country_code,geo,works_count`,
        3200
      ),
    ]);

    let oaResults: any[] = Array.isArray(oaData?.results) ? oaData.results : [];
    let rorItems: any[] = [];
    if (rorRes?.ok) {
      const rorData = (await rorRes.json()) as any;
      rorItems = Array.isArray(rorData?.items) ? rorData.items : [];
    }

    // If country-filtered search returned nothing, fall back to global OpenAlex + ROR search
    if (effectiveCountryHint && oaResults.length === 0 && rorItems.length === 0) {
      const [globalRorRes, globalOaData] = await Promise.all([
        fetch(
          `https://api.ror.org/v2/organizations?query=${encodeURIComponent(
            cleanName
          )}`,
          {
            headers: rorHeaders,
            signal: AbortSignal.timeout(3000),
          }
        ).catch(() => null),
        fetchOpenAlexJson(
          `https://api.openalex.org/institutions?search=${encodeURIComponent(
            cleanName
          )}&per-page=10&select=id,display_name,ror,country_code,geo,works_count`,
          3000
        ),
      ]);
      oaResults = Array.isArray(globalOaData?.results) ? globalOaData.results : [];
      if (globalRorRes?.ok) {
        const gRor = (await globalRorRes.json()) as any;
        rorItems = Array.isArray(gRor?.items) ? gRor.items : [];
      }
    }

    // If corporate/research sub-unit name (e.g. "Google Cloud", "Microsoft Research") yielded no ROR or OpenAlex hit, query parent org in both ROR and OpenAlex
    const parentOrgQuery = cleanName
      .replace(
        /\s+(?:cloud|ai|research|labs?|research\s+cent(?:er|re)|brain|health|deepmind)$/i,
        ''
      )
      .trim();
    if (
      (rorItems.length === 0 || oaResults.length === 0) &&
      parentOrgQuery.length >= 3 &&
      parentOrgQuery.toLowerCase() !== cleanName.toLowerCase()
    ) {
      const [parentRorRes, parentOaData] = await Promise.all([
        rorItems.length === 0
          ? fetch(
              `https://api.ror.org/v2/organizations?query=${encodeURIComponent(
                parentOrgQuery
              )}${
                effectiveCountryHint
                  ? `&filter=locations.geonames_details.country_code:${encodeURIComponent(
                      effectiveCountryHint
                    )}`
                  : ''
              }`,
              {
                headers: rorHeaders,
                signal: AbortSignal.timeout(2600),
              }
            ).catch(() => null)
          : Promise.resolve(null),
        oaResults.length === 0
          ? fetchOpenAlexJson(
              `https://api.openalex.org/institutions?search=${encodeURIComponent(
                parentOrgQuery
              )}${
                effectiveCountryHint
                  ? `&filter=country_code:${encodeURIComponent(
                      effectiveCountryHint
                    )}`
                  : ''
              }&per-page=10&select=id,display_name,ror,country_code,geo,works_count`,
              2600
            )
          : Promise.resolve(null),
      ]);
      if (parentRorRes?.ok) {
        const pRor = (await parentRorRes.json()) as any;
        const pItems = Array.isArray(pRor?.items) ? pRor.items : [];
        if (pItems.length > 0) {
          rorItems = pItems;
        }
      }
      if (Array.isArray(parentOaData?.results) && parentOaData.results.length > 0) {
        oaResults = parentOaData.results;
      }
    }

    const cleanNameLower = cleanName.toLowerCase();
    const scoredOa = oaResults
      .map((cand: any) => {
        const candName = String(cand?.display_name || '');
        const candCc = String(
          cand?.geo?.country_code || cand?.country_code || ''
        )
          .trim()
          .toUpperCase();
        const scored = scoreInstitutionCandidate({
          queryName: cleanName,
          candidateName: candName,
          candidateCountryCode: candCc,
          countryHint: effectiveCountryHint,
        });
        // Avoid accidentally picking a minor regional branch office like "Org (Country)" when no country hint was requested
        const branchParenMatch = !effectiveCountryHint && /\(([^)]+)\)\s*$/.exec(candName);
        const branchPenalty =
          branchParenMatch && !cleanNameLower.includes(branchParenMatch[1].toLowerCase())
            ? 12
            : 0;
        const worksTieBreak = Math.min(
          18,
          Math.log10(Math.max(0, Number(cand?.works_count || 0)) + 1) * 3.5
        );
        return { cand, candCc, ...scored, score: scored.score - branchPenalty + worksTieBreak };
      })
      .filter((x) => x.tokenHits > 0 || x.exactMatch)
      .sort((a, b) => b.score - a.score);

    const scoredRor = rorItems
      .map((cand: any) => {
        const allNames: string[] = (cand?.names || [])
          .map((n: any) => String(n?.value || '').trim())
          .filter(Boolean);
        const rorDisplay =
          cand?.names?.find(
            (n: any) => n.types?.includes('ror_display') && n.lang === 'en'
          )?.value ||
          cand?.names?.find((n: any) => n.types?.includes('ror_display'))?.value ||
          allNames[0] ||
          '';
        const cc = String(
          cand?.locations?.[0]?.geonames_details?.country_code || ''
        )
          .trim()
          .toUpperCase();
        const scored = scoreInstitutionCandidate({
          queryName: cleanName,
          candidateName: rorDisplay,
          candidateAliases: allNames,
          candidateCountryCode: cc,
          countryHint: effectiveCountryHint,
        });
        const branchParenMatch = !effectiveCountryHint && /\(([^)]+)\)\s*$/.exec(rorDisplay);
        const branchPenalty =
          branchParenMatch && !cleanNameLower.includes(branchParenMatch[1].toLowerCase())
            ? 12
            : 0;
        return { cand, rorDisplay, cc, ...scored, score: scored.score - branchPenalty };
      })
      .filter((x) => x.tokenHits > 0 || x.exactMatch)
      .sort((a, b) => b.score - a.score);

    const bestOa = scoredOa[0];
    const bestRor = scoredRor[0];

    // Pick whichever official registry (ROR vs OpenAlex) scored highest; prefer ROR on ties when ROR matches country or exact alias
    const preferRor =
      bestRor &&
      (!bestOa ||
        bestRor.score >= bestOa.score ||
        (bestRor.countryMatches && !bestOa.countryMatches));

    if (preferRor && bestRor) {
      const item = bestRor.cand;
      const loc = item?.locations?.[0]?.geonames_details;
      if (
        loc &&
        (!effectiveCountryHint ||
          bestRor.countryMatches ||
          bestRor.extraDistTokens === 0)
      ) {
        const cc = String(
          loc.country_code || effectiveCountryHint || 'UN'
        ).toUpperCase();
        const countryInfo = getCountryGeoInfo(cc, loc.country_name);
        const rorDisplay = bestRor.rorDisplay || cleanName;
        let lat = typeof loc.lat === 'number' ? loc.lat : countryInfo.lat;
        let lng = typeof loc.lng === 'number' ? loc.lng : countryInfo.lng;

        if (typeof loc.lat !== 'number' || typeof loc.lng !== 'number') {
          const wdCoords = await queryWikidataInstitutionCoords(
            rorDisplay,
            item.id
          );
          if (wdCoords) {
            lat = wdCoords.lat;
            lng = wdCoords.lng;
          }
        }

        const resolved: Omit<
          CoAuthorAffiliation,
          'name' | 'isHomeInstitution'
        > = {
          universityId: slugifyInstitution(rorDisplay),
          universityName: normalizeUniversityDisplayName(rorDisplay),
          city: loc.name || loc.country_name || countryInfo.country,
          country: loc.country_name || countryInfo.country,
          countryCode: cc,
          continent: countryInfo.continent,
          lat,
          lng,
        };
        officialInstitutionGeoCache.set(cacheKey, resolved);
        return resolved;
      }
    }

    if (
      bestOa?.cand &&
      (!effectiveCountryHint ||
        bestOa.countryMatches ||
        bestOa.extraDistTokens === 0)
    ) {
      const topInst = bestOa.cand;
      const cc = String(
        topInst.geo?.country_code ||
          topInst.country_code ||
          effectiveCountryHint ||
          'UN'
      ).toUpperCase();
      const countryInfo = getCountryGeoInfo(cc, topInst.geo?.country);
      let lat =
        typeof topInst.geo?.latitude === 'number'
          ? topInst.geo.latitude
          : countryInfo.lat;
      let lng =
        typeof topInst.geo?.longitude === 'number'
          ? topInst.geo.longitude
          : countryInfo.lng;

      if (
        typeof topInst.geo?.latitude !== 'number' ||
        typeof topInst.geo?.longitude !== 'number'
      ) {
        const wdCoords = await queryWikidataInstitutionCoords(
          topInst.display_name || cleanName,
          topInst.ror
        );
        if (wdCoords) {
          lat = wdCoords.lat;
          lng = wdCoords.lng;
        }
      }

      const resolved: Omit<
        CoAuthorAffiliation,
        'name' | 'isHomeInstitution'
      > = {
        universityId: slugifyInstitution(topInst.display_name || cleanName),
        universityName: normalizeUniversityDisplayName(
          topInst.display_name || cleanName
        ),
        city:
          topInst.geo?.city || topInst.geo?.country || countryInfo.country,
        country: topInst.geo?.country || countryInfo.country,
        countryCode: cc,
        continent: countryInfo.continent,
        lat,
        lng,
      };
      officialInstitutionGeoCache.set(cacheKey, resolved);
      return resolved;
    }
  } catch {
    // Fallback to Wikidata coordinate lookup below
  }

  const wdFallback = await queryWikidataInstitutionCoords(cleanName);
  let resolvedCC = (effectiveCountryHint || '').toUpperCase();
  if (!resolvedCC) {
    resolvedCC = inferCountryCodeFromAffiliationString(cleanName) || '';
  }
  if (!resolvedCC) {
    const cLower = cleanName.toLowerCase();
    if (cLower.includes('girona') || cLower.includes('catalonia') || cLower.includes('barcelona') || cLower.includes('madrid')) resolvedCC = 'ES';
    else if (cLower.includes('bergen') || cLower.includes('oslo') || cLower.includes('trondheim')) resolvedCC = 'NO';
    else if (cLower.includes('paris') || cLower.includes('cnrs') || cLower.includes('inria') || cLower.includes('grenoble') || cLower.includes('sorbonne')) resolvedCC = 'FR';
    else if (cLower.includes('berlin') || cLower.includes('munich') || cLower.includes('münchen') || cLower.includes('kiel') || cLower.includes('max planck') || cLower.includes('fraunhofer')) resolvedCC = 'DE';
    else if (cLower.includes('toronto') || cLower.includes('mcgill') || cLower.includes('montreal') || cLower.includes('waterloo') || cLower.includes('ubc') || cLower.includes('calgary')) resolvedCC = 'CA';
    else if (cLower.includes('dhaka') || cLower.includes('chittagong') || cLower.includes('rajshahi')) resolvedCC = 'BD';
    else if (cLower.includes('london') || cLower.includes('oxford') || cLower.includes('cambridge') || cLower.includes('edinburgh') || cLower.includes('manchester')) resolvedCC = 'GB';
    else if (cLower.includes('tokyo') || cLower.includes('kyoto') || cLower.includes('osaka') || cLower.includes('tohoku') || cLower.includes('riken')) resolvedCC = 'JP';
    else if (cLower.includes('beijing') || cLower.includes('shanghai') || cLower.includes('tsinghua') || cLower.includes('peking') || cLower.includes('zhejiang') || cLower.includes('fudan')) resolvedCC = 'CN';
    else if (cLower.includes('seoul') || cLower.includes('kaist') || cLower.includes('yonsei') || cLower.includes('postech')) resolvedCC = 'KR';
    else if (cLower.includes('zurich') || cLower.includes('zürich') || cLower.includes('lausanne') || cLower.includes('eth ') || cLower.includes('epfl')) resolvedCC = 'CH';
    else if (cLower.includes('melbourne') || cLower.includes('sydney') || cLower.includes('queensland') || cLower.includes('csiro') || cLower.includes('monash')) resolvedCC = 'AU';
    else if (cLower.includes('delhi') || cLower.includes('bombay') || cLower.includes('madras') || cLower.includes('bangalore') || cLower.includes('bengaluru') || cLower.includes('kharagpur') || cLower.includes('kanpur')) resolvedCC = 'IN';
    else resolvedCC = 'UN';
  }
  const base = getCountryGeoInfo(resolvedCC);
  const fallbackResolved: Omit<
    CoAuthorAffiliation,
    'name' | 'isHomeInstitution'
  > = {
    universityId: slugifyInstitution(cleanName),
    universityName: cleanName,
    city: base.country,
    country: base.country,
    countryCode: resolvedCC,
    continent: base.continent,
    lat: wdFallback?.lat ?? base.lat,
    lng: wdFallback?.lng ?? base.lng,
  };
  officialInstitutionGeoCache.set(cacheKey, fallbackResolved);
  return fallbackResolved;
}

async function resolveInstitutionByVerifiedDomain(
  rawDomain: string | undefined
): Promise<Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'> | null> {
  if (!rawDomain) return null;
  const clean = rawDomain
    .toLowerCase()
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '');
  if (
    !clean ||
    clean === 'scholar.google.com' ||
    clean.endsWith('gmail.com') ||
    clean.endsWith('yahoo.com') ||
    clean.endsWith('outlook.com') ||
    clean.endsWith('hotmail.com') ||
    clean.endsWith('icloud.com') ||
    clean.endsWith('ieee.org') ||
    clean.endsWith('acm.org')
  ) {
    return null;
  }

  const cacheKey = `domain:${clean}`;
  const cached = officialInstitutionGeoCache.get(cacheKey);
  if (cached) return cached;

  const parts = clean.split('.');
  let rootDomain = clean;
  if (parts.length >= 3) {
    const lastTwo = parts.slice(-2).join('.');
    if (/^(edu|ac|org|gov|res)\.[a-z]{2}$/.test(lastTwo)) {
      rootDomain = parts.slice(-3).join('.');
    } else {
      rootDomain = lastTwo;
    }
  }
  const altRootDomain = rootDomain.includes('.ac.')
    ? rootDomain.replace('.ac.', '.edu.')
    : rootDomain.includes('.edu.')
    ? rootDomain.replace('.edu.', '.ac.')
    : rootDomain;
  const slug = rootDomain.split('.')[0];
  if (!slug || slug.length < 2) return null;

  const domainCountryHint = inferCountryCodeFromEmailDomain(clean);
  const rorUrls = [
    `https://api.ror.org/v2/organizations?query.advanced=${encodeURIComponent(
      `domains:${rootDomain}`
    )}`,
    ...(altRootDomain !== rootDomain
      ? [
          `https://api.ror.org/v2/organizations?query.advanced=${encodeURIComponent(
            `domains:${altRootDomain}`
          )}`,
        ]
      : []),
    `https://api.ror.org/v2/organizations?query=${encodeURIComponent(slug)}${
      domainCountryHint
        ? `&filter=locations.geonames_details.country_code:${encodeURIComponent(
            domainCountryHint
          )}`
        : ''
    }`,
    `https://api.ror.org/v2/organizations?query=${encodeURIComponent(
      rootDomain
    )}`,
  ];
  for (const rorUrl of rorUrls) {
    try {
      const rorResp = await fetch(rorUrl, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
        },
        signal: AbortSignal.timeout(3500),
      });
      if (!rorResp.ok) continue;
      const rorData = (await rorResp.json()) as any;
      const items: any[] = Array.isArray(rorData?.items) ? rorData.items : [];
      const matched = items.find((it) => {
        const doms: string[] = (it.domains || []).map((d: string) =>
          String(d).toLowerCase()
        );
        if (
          doms.some(
            (d) =>
              d === rootDomain ||
              d === altRootDomain ||
              d === clean ||
              clean.endsWith(`.${d}`) ||
              rootDomain.endsWith(`.${d}`)
          )
        ) {
          return true;
        }
        const links: string[] = (it.links || []).map((l: any) =>
          String(l.value || '').toLowerCase()
        );
        return links.some((u) => {
          try {
            const h = new URL(u).hostname.replace(/^www\./, '');
            return (
              h === rootDomain ||
              h === altRootDomain ||
              h === clean ||
              clean.endsWith(`.${h}`) ||
              h.endsWith(`.${rootDomain}`) ||
              h.endsWith(`.${altRootDomain}`)
            );
          } catch {
            return false;
          }
        });
      });

      if (matched) {
        let targetRor = matched;
        const rawMatchedName = String(
          matched?.names?.find((n: any) => n.types?.includes('ror_display'))?.value ||
            matched?.names?.[0]?.value ||
            ''
        ).trim();
        // If a generic TLD (.com/.org/.net) matched a regional subsidiary like "Google (Singapore)", follow its ROR parent HQ if available
        if (!domainCountryHint && /\([^)]+\)\s*$/.test(rawMatchedName)) {
          const parentRel = (matched.relationships || []).find(
            (rel: any) => String(rel?.type || '').toLowerCase() === 'parent' && rel?.id
          );
          if (parentRel?.id) {
            try {
              const parentResp = await fetch(String(parentRel.id).replace('https://ror.org/', 'https://api.ror.org/v2/organizations/'), {
                headers: {
                  Accept: 'application/json',
                  'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
                },
                signal: AbortSignal.timeout(2500),
              });
              if (parentResp.ok) {
                const parentJson = (await parentResp.json()) as any;
                if (parentJson?.id) targetRor = parentJson;
              }
            } catch {
              // Keep matched branch if parent fetch fails
            }
          }
        }
        const names: any[] = Array.isArray(targetRor.names) ? targetRor.names : [];
        const dispObj =
          names.find(
            (n) => (n.types || []).includes('ror_display') && n.lang === 'en'
          ) ||
          names.find((n) => (n.types || []).includes('ror_display')) ||
          names.find((n) => (n.types || []).includes('label') && n.lang === 'en') ||
          names[0];
        const rorName = String(dispObj?.value || '').trim();
        const loc = targetRor.locations?.[0]?.geonames_details;
        const rorCC = String(
          loc?.country_code || loc?.country_subdivision_code || domainCountryHint || 'UN'
        ).toUpperCase();
        const base = getCountryGeoInfo(rorCC, loc?.country_name);
        const rorLat = Number(loc?.lat);
        const rorLng = Number(loc?.lng);
        if (rorName) {
          const resolved: Omit<
            CoAuthorAffiliation,
            'name' | 'isHomeInstitution'
          > = {
            universityId: slugifyInstitution(rorName),
            universityName: rorName,
            city: String(loc?.name || base.country),
            country: String(loc?.country_name || base.country),
            countryCode: rorCC,
            continent: base.continent,
            lat: Number.isFinite(rorLat) ? rorLat : base.lat,
            lng: Number.isFinite(rorLng) ? rorLng : base.lng,
          };
          officialInstitutionGeoCache.set(cacheKey, resolved);
          return resolved;
        }
      }
    } catch {
      // Ignore ROR domain lookup timeout
    }
  }
  return null;
}

interface ScrapedScholarPublication {
  title: string;
  authorsText: string;
  venueText: string;
  year: number;
  citations: number;
  scholarUrl?: string;
}

interface ScrapedScholarSidebarAuthor {
  name: string;
  affiliation: string;
  verifiedDomain?: string;
  scholarUserId?: string;
}

interface ScrapedScholarProfile {
  userId: string;
  name: string;
  affiliation: string;
  verifiedDomain: string;
  fields: string[];
  avatarDataUrl?: string;
  officialMetrics: OfficialScholarMetrics;
  sidebarCoAuthors: ScrapedScholarSidebarAuthor[];
  publications: ScrapedScholarPublication[];
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .trim();
}

let scholarCookieJar = '';
const adaptiveRateStateStore = new AdaptiveRateStateStore();
const persistedAdaptiveRateState =
  process.env.NODE_ENV === 'test' ? {} : adaptiveRateStateStore.load();

let persistAdaptiveRateState = () => {};

const scholarDirectController = new AdaptiveRateController({
  profile: DEFAULT_SCHOLAR_DIRECT_PROFILE,
  onStateChange: () => persistAdaptiveRateState(),
});
const scholarRelayController = new AdaptiveRateController({
  profile: DEFAULT_SCHOLAR_RELAY_PROFILE,
  onStateChange: () => persistAdaptiveRateState(),
});

persistAdaptiveRateState = () => {
  if (process.env.NODE_ENV === 'test') return;
  adaptiveRateStateStore.save({
    scholarDirect: scholarDirectController.getSnapshot(),
    scholarRelay: scholarRelayController.getSnapshot(),
  });
};

if (process.env.NODE_ENV !== 'test') {
  scholarDirectController.hydrate(persistedAdaptiveRateState.scholarDirect);
  scholarRelayController.hydrate(persistedAdaptiveRateState.scholarRelay);
}

function isScholarRateLimited(): boolean {
  return scholarDirectController.isBlocked();
}

function recordScholarRateLimit(retryAfterSeconds?: number): void {
  scholarCookieJar = '';
  scholarDirectController.recordRateLimit(retryAfterSeconds);
}

function isScholarChallengeHtml(html: string): boolean {
  if (!html) return false;
  return (
    html.includes('gs_captcha_f') ||
    html.includes('/sorry/index') ||
    /unusual traffic from your computer/i.test(html) ||
    /automated queries/i.test(html)
  );
}

function updateScholarCookies(resp: Response): void {
  try {
    const rawCookies: string[] =
      typeof (resp.headers as any).getSetCookie === 'function'
        ? (resp.headers as any).getSetCookie()
        : resp.headers.get('set-cookie')
        ? [String(resp.headers.get('set-cookie'))]
        : [];
    if (rawCookies.length === 0) return;
    const cookiePairs = rawCookies
      .map((c) => c.split(';')[0]?.trim())
      .filter(Boolean);
    if (cookiePairs.length > 0) {
      scholarCookieJar = cookiePairs.join('; ');
    }
  } catch {
    // Ignore cookie parse error
  }
}

type ScholarPageFetchStatus = 'ok' | 'not_found' | 'rate_limited' | 'error';

async function fetchScholarPageResult(
  url: string,
  allowRelayFallback: boolean = true
): Promise<{ html: string | null; status: ScholarPageFetchStatus; retryAfterSeconds?: number }> {
  let sawRateLimit = false;
  const htmlProxyConfigured = hasAnyHtmlProxyProvider();

  // On serverless hosts (e.g. Vercel shared datacenter IPs), prefer configured managed HTML proxy
  // providers immediately so requests succeed reliably without burning time on predictable 429s.
  if (process.env.VERCEL && htmlProxyConfigured) {
    const proxyRes = await fetchScholarHtmlViaProviders(url, { timeoutMs: 12000 });
    if (proxyRes.status === 'ok' && proxyRes.html) {
      return { html: proxyRes.html, status: 'ok' };
    }
    if (proxyRes.status === 'not_found') {
      return { html: null, status: 'not_found' };
    }
    if (proxyRes.status === 'rate_limited') {
      sawRateLimit = true;
    }
  }

  // 1. Direct fetch with AIMD pacing, jitter, rotating consistent headers, and half-open canary recovery
  const directSlot = await scholarDirectController.tryAcquireSlot();
  if (directSlot.allowed) {
    let settled = false;
    const reqStart = Date.now();
    try {
      const headers = scholarDirectController.getBrowserHeaders();
      if (scholarCookieJar) {
        headers.Cookie = scholarCookieJar;
      }

      const resp = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(allowRelayFallback ? 6000 : 5200),
      });
      if (resp.status === 404) {
        settled = true;
        scholarDirectController.recordSuccess(Date.now() - reqStart);
        return { html: null, status: 'not_found' };
      }
      if (resp.status === 429 || resp.status === 503) {
        const retryAfter = Number(resp.headers.get('retry-after') || '');
        settled = true;
        sawRateLimit = true;
        recordScholarRateLimit(Number.isFinite(retryAfter) ? retryAfter : undefined);
      } else if (resp.ok) {
        updateScholarCookies(resp);
        const html = await resp.text();
        if (isScholarChallengeHtml(html)) {
          settled = true;
          sawRateLimit = true;
          recordScholarRateLimit();
        } else if (isValidScholarHtmlDocument(html)) {
          settled = true;
          scholarDirectController.recordSuccess(Date.now() - reqStart);
          return { html, status: 'ok' };
        }
      }
    } catch {
      settled = true;
      scholarDirectController.recordTransientError();
    } finally {
      if (!settled && directSlot.isCanary) {
        scholarDirectController.releaseCanary();
      }
    }
  } else if (scholarDirectController.isBlocked()) {
    sawRateLimit = true;
  }

  // 2. Managed HTML proxy provider failover (ScraperAPI / ScrapingBee / ZenRows / custom proxy)
  if (!process.env.VERCEL && htmlProxyConfigured) {
    const proxyRes = await fetchScholarHtmlViaProviders(url, { timeoutMs: 12000 });
    if (proxyRes.status === 'ok' && proxyRes.html) {
      return { html: proxyRes.html, status: 'ok' };
    }
    if (proxyRes.status === 'not_found') {
      return { html: null, status: 'not_found' };
    }
    if (proxyRes.status === 'rate_limited') {
      sawRateLimit = true;
    }
    return {
      html: null,
      status: sawRateLimit ? 'rate_limited' : 'error',
      retryAfterSeconds: proxyRes.retryAfterSeconds,
    };
  }

  if (!allowRelayFallback || htmlProxyConfigured) {
    return {
      html: null,
      status: sawRateLimit ? 'rate_limited' : 'error',
    };
  }

  // 3. Last-resort public relay fallback when no managed API/proxy provider is configured
  const relaySlot = await scholarRelayController.tryAcquireSlot();
  if (!relaySlot.allowed) {
    const blockedUntil = scholarDirectController.getBlockedUntil();
    const retryAfterSeconds =
      blockedUntil > Date.now()
        ? Math.max(10, Math.ceil((blockedUntil - Date.now()) / 1000))
        : 30;
    return {
      html: null,
      status: sawRateLimit || scholarRelayController.isBlocked() ? 'rate_limited' : 'error',
      retryAfterSeconds,
    };
  }

  const fallbackEndpoints = [
    {
      type: 'json',
      url: `https://allorigins.hexlet.app/get?disableCache=true&url=${encodeURIComponent(
        url
      )}`,
    },
    {
      type: 'raw',
      url: `https://allorigins.hexlet.app/raw?disableCache=true&url=${encodeURIComponent(
        url
      )}`,
    },
  ];

  const isScholarHtmlValid = (pHtml: string) => isValidScholarHtmlDocument(pHtml);

  const relayHeadersFull = scholarRelayController.getBrowserHeaders();
  const relayHeaders: Record<string, string> = {
    'User-Agent': relayHeadersFull['User-Agent'],
    'Accept-Language': relayHeadersFull['Accept-Language'],
  };
  let relaySettled = false;
  const relayStart = Date.now();
  try {
    const relayHtml = await Promise.any(
      fallbackEndpoints.map(async (endpoint) => {
        const pResp = await fetch(endpoint.url, {
          headers: relayHeaders,
          signal: AbortSignal.timeout(3400),
        });
        if (!pResp.ok) throw new Error('relay status');
        const pHtml =
          endpoint.type === 'json'
            ? String(((await pResp.json()) as any)?.contents || '')
            : await pResp.text();
        if (!isScholarHtmlValid(pHtml)) throw new Error('relay challenge shell');
        return pHtml;
      })
    );
    if (relayHtml) {
      relaySettled = true;
      scholarRelayController.recordSuccess(Date.now() - relayStart);
      return { html: relayHtml, status: 'ok' };
    }
  } catch {
    relaySettled = true;
    scholarRelayController.recordRateLimit();
  } finally {
    if (!relaySettled && relaySlot.isCanary) {
      scholarRelayController.releaseCanary();
    }
  }

  const blockedUntil = scholarDirectController.getBlockedUntil();
  const retryAfterSeconds =
    blockedUntil > Date.now()
      ? Math.max(10, Math.ceil((blockedUntil - Date.now()) / 1000))
      : 30;
  return {
    html: null,
    status: sawRateLimit ? 'rate_limited' : 'error',
    retryAfterSeconds,
  };
}

async function fetchScholarPageHtml(
  url: string,
  allowRelayFallback: boolean = true
): Promise<string | null> {
  const result = await fetchScholarPageResult(url, allowRelayFallback);
  return result.html;
}

const scholarExtractedPhotoUrlsCache = new Map<
  string,
  { urls: string[]; isExplicitDefault: boolean; timestamp: number }
>();

function isDefaultScholarPlaceholderUrl(url: string): boolean {
  return /avatar_scholar|cleardot\.gif|\/images\/branding/i.test(url);
}

function normalizeScholarImageUrl(rawUrl: string): string {
  const decoded = decodeHtmlEntities(rawUrl || '').trim();
  if (!decoded || decoded.startsWith('data:')) return '';
  if (decoded.startsWith('//')) return `https:${decoded}`;
  if (decoded.startsWith('/')) return `https://scholar.google.com${decoded}`;
  if (/^https?:\/\//i.test(decoded)) return decoded;
  return '';
}

function extractScholarPhotoUrlsFromHtml(
  html: string,
  userId: string
): { urls: string[]; isExplicitDefault: boolean } {
  const rawCandidates: string[] = [];
  let sawPlaceholderInProfileImg = false;

  const pushRaw = (raw: string | undefined) => {
    if (!raw) return;
    const norm = normalizeScholarImageUrl(raw);
    if (!norm) return;
    if (isDefaultScholarPlaceholderUrl(norm)) {
      sawPlaceholderInProfileImg = true;
      return;
    }
    rawCandidates.push(norm);
  };

  // 1. Primary Google Scholar avatar <img> tag (#gsc_prf_pup-img / #gsc_prf_pup / #gsc_prf_pua) — inspect srcset, src, and data-src
  const imgTagMatch =
    html.match(/<img[^>]*id=["']gsc_prf_pup-img["'][^>]*>/i) ||
    html.match(/<img[^>]*id=["']gsc_prf_pup["'][^>]*>/i) ||
    html.match(/<div[^>]*id=["']gsc_prf_pua["'][^>]*>[\s\S]{0,600}?(<img[^>]*>)/i);
  const imgTag = imgTagMatch?.[1] || imgTagMatch?.[0] || '';

  if (imgTag) {
    // Parse srcset entries and prefer highest resolution (e.g. 229w / 2x) first, keeping all variants
    const srcsetMatch = imgTag.match(/\bsrcset=["']([^"']+)["']/i);
    if (srcsetMatch?.[1]) {
      const entries = srcsetMatch[1]
        .split(',')
        .map((part) => {
          const tokens = part.trim().split(/\s+/);
          const url = tokens[0] || '';
          const descriptor = tokens[1] || '';
          const weight = parseFloat(descriptor) || 0;
          return { url, weight };
        })
        .filter((e) => Boolean(e.url))
        .sort((a, b) => b.weight - a.weight);
      for (const e of entries) {
        pushRaw(e.url);
      }
    }

    const srcMatch = imgTag.match(/\bsrc=["']([^"']+)["']/i);
    pushRaw(srcMatch?.[1]);

    const dataSrcMatch = imgTag.match(/\bdata-src=["']([^"']+)["']/i);
    pushRaw(dataSrcMatch?.[1]);
  }

  // 2. OpenGraph meta portrait tag (Google Scholar includes medium_photo + exact citpid here)
  const ogMatch =
    html.match(
      /<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["'][^>]*>/i
    ) ||
    html.match(
      /<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["'][^>]*>/i
    );
  pushRaw(ogMatch?.[1]);

  // Expand extracted URLs into ordered, deduplicated candidates preserving citpid and keeping view_photo fallbacks
  const ordered: string[] = [];
  const seen = new Set<string>();
  const addUnique = (u: string) => {
    if (!u || seen.has(u) || isDefaultScholarPlaceholderUrl(u)) return;
    seen.add(u);
    ordered.push(u);
  };

  for (const url of rawCandidates) {
    // Prefer medium_photo variant with exact citpid if available, while always keeping the exact original URL right after
    if (url.includes('view_op=view_photo') || url.includes('view_op=small_photo')) {
      const med = url.replace(/view_op=(view_photo|small_photo)/i, 'view_op=medium_photo');
      if (med.startsWith('https://scholar.google.com/citations?')) {
        addUnique(
          med.replace(
            'https://scholar.google.com/citations?',
            'https://scholar.googleusercontent.com/citations?'
          )
        );
      }
      addUnique(med);
    }

    if (url.startsWith('https://scholar.google.com/citations?')) {
      addUnique(
        url.replace(
          'https://scholar.google.com/citations?',
          'https://scholar.googleusercontent.com/citations?'
        )
      );
    }
    addUnique(url);
  }

  const isExplicitDefault = sawPlaceholderInProfileImg && ordered.length === 0;
  if (userId) {
    scholarExtractedPhotoUrlsCache.set(userId.trim(), {
      urls: ordered,
      isExplicitDefault,
      timestamp: Date.now(),
    });
  }

  return { urls: ordered, isExplicitDefault };
}

async function fetchScholarPhotoBuffer(
  initialUrl: string,
  timeoutMs: number = 4200,
  allowRelayFallback: boolean = false
): Promise<{
  contentType: string;
  buffer: Buffer;
  status?: number;
  isDefaultAvatar?: boolean;
} | null> {
  let currentUrl = initialUrl;
  const maxRedirects = 4;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    try {
      const resp = await fetch(currentUrl, {
        redirect: 'manual',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      const status = resp.status;
      const loc = String(resp.headers.get('location') || '').trim();

      if (status >= 300 && status < 400 && loc) {
        if (isDefaultScholarPlaceholderUrl(loc)) {
          return {
            contentType: '',
            buffer: Buffer.alloc(0),
            status,
            isDefaultAvatar: true,
          };
        }
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }

      const ct = String(resp.headers.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();

      if (status === 200 && ct.startsWith('image/') && !ct.includes('svg')) {
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length > 250) {
          return { contentType: ct, buffer: buf, status: 200 };
        }
      }

      break;
    } catch {
      break;
    }
  }

  if (allowRelayFallback && initialUrl.startsWith('https://')) {
    try {
      const relayResp = await fetch(
        `https://allorigins.hexlet.app/raw?url=${encodeURIComponent(initialUrl)}`,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          },
          signal: AbortSignal.timeout(Math.max(timeoutMs, 3800)),
        }
      );
      const rct = String(relayResp.headers.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (relayResp.status === 200 && rct.startsWith('image/') && !rct.includes('svg')) {
        const buf = Buffer.from(await relayResp.arrayBuffer());
        if (buf.length > 250) {
          return { contentType: rct, buffer: buf, status: 200 };
        }
      }
    } catch {
      // Relay failed or timed out
    }
  }

  return null;
}

async function scrapeGoogleScholarViaSerpApi(
  userId: string,
  onPartialProfile?: (partial: ScrapedScholarProfile) => void
): Promise<ScrapedScholarProfile | null> {
  const apiKey = String(process.env.SERPAPI_API_KEY || '').trim();
  if (!apiKey) return null;

  const stripBidi = (s: string) =>
    s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();

  try {
    const firstUrl = `https://serpapi.com/search.json?engine=google_scholar_author&author_id=${encodeURIComponent(
      userId
    )}&hl=en&num=100&start=0&api_key=${encodeURIComponent(apiKey)}`;
    const firstResp = await fetch(firstUrl, { signal: AbortSignal.timeout(10000) });
    if (!firstResp.ok) return null;
    const firstJson = (await firstResp.json()) as any;
    const author = firstJson?.author;
    if (!author?.name) return null;

    const name = stripBidi(String(author.name));
    const affiliation = stripBidi(String(author.affiliations || 'Academic Researcher'));
    const emailText = String(author.email || '');
    const domainMatch = emailText.match(/Verified email at\s+([a-zA-Z0-9.-]+)/i);
    const verifiedDomain = domainMatch?.[1]?.replace(/\.$/, '') || '';
    const fields: string[] = Array.isArray(author.interests)
      ? author.interests
          .map((item: any) => stripBidi(String(item?.title || '')))
          .filter(Boolean)
      : [];

    let totalCitations = 0;
    let hIndex = 0;
    let i10Index = 0;
    const table: any[] = Array.isArray(firstJson?.cited_by?.table)
      ? firstJson.cited_by.table
      : [];
    for (const row of table) {
      if (row?.citations?.all !== undefined) {
        totalCitations = Number(row.citations.all) || 0;
      } else if (row?.h_index?.all !== undefined) {
        hIndex = Number(row.h_index.all) || 0;
      } else if (row?.i10_index?.all !== undefined) {
        i10Index = Number(row.i10_index.all) || 0;
      }
    }

    const citationsByYear: Record<number, number> = {};
    const graph: any[] = Array.isArray(firstJson?.cited_by?.graph)
      ? firstJson.cited_by.graph
      : [];
    for (const point of graph) {
      const yr = Number(point?.year);
      if (Number.isFinite(yr) && yr >= 1950) {
        citationsByYear[yr] = Number(point?.citations) || 0;
      }
    }

    const sidebarCoAuthors: ScrapedScholarSidebarAuthor[] = [];
    const coAuthorsRaw: any[] = Array.isArray(firstJson?.co_authors)
      ? firstJson.co_authors
      : [];
    for (const co of coAuthorsRaw) {
      const coName = stripBidi(String(co?.name || ''));
      if (!coName) continue;
      const coUserId = co?.author_id ? String(co.author_id).trim() : undefined;
      const coEmail = String(co?.email || '');
      const coDomMatch = coEmail.match(/Verified email at\s+([a-zA-Z0-9.-]+)/i);
      const coDom = coDomMatch?.[1]?.replace(/\.$/, '') || undefined;
      if (coUserId) {
        registerScholarColleague(coName, coUserId, true);
      }
      sidebarCoAuthors.push({
        name: coName,
        affiliation: stripBidi(String(co?.affiliations || '')),
        ...(coDom ? { verifiedDomain: coDom } : {}),
        ...(coUserId ? { scholarUserId: coUserId } : {}),
      });
    }

    let avatarDataUrl: string | undefined;
    const thumbUrl = String(author.thumbnail || '').trim();
    if (thumbUrl.startsWith('https://')) {
      const fetchedAvatar = await fetchScholarPhotoBuffer(thumbUrl, 3000, false);
      if (fetchedAvatar && fetchedAvatar.status === 200 && fetchedAvatar.buffer.length > 250) {
        avatarDataUrl = `data:${fetchedAvatar.contentType};base64,${fetchedAvatar.buffer.toString(
          'base64'
        )}`;
        avatarBufferCache.set(userId.trim(), {
          contentType: fetchedAvatar.contentType,
          buffer: fetchedAvatar.buffer,
          timestamp: Date.now(),
        });
      }
    }

    const publications: ScrapedScholarPublication[] = [];
    const seenNormTitles = new Set<string>();
    const appendArticles = (articles: any[]) => {
      for (const art of articles) {
        const rawTitle = stripBidi(String(art?.title || ''));
        if (!rawTitle || rawTitle.length < 4) continue;
        const year = Number(art?.year) || 0;
        const citations = Number(art?.cited_by?.value) || 0;
        const venueText = cleanVenueName(
          stripBidi(String(art?.publication || '')).replace(/,\s*\d{4}\s*$/, '')
        );
        if (
          shouldExcludeNonPaperRecord({
            title: rawTitle,
            venue: venueText,
            citations,
            year,
            fromGoogleScholar: true,
          })
        ) {
          continue;
        }
        const normKey = `${normalizeUnicodeTitleKey(rawTitle)}::${year}`;
        if (seenNormTitles.has(normKey)) continue;
        seenNormTitles.add(normKey);
        publications.push({
          title: rawTitle,
          authorsText: stripBidi(String(art?.authors || '')),
          venueText,
          year,
          citations,
          scholarUrl: art?.link ? String(art.link) : undefined,
        });
      }
    };

    const firstArticles: any[] = Array.isArray(firstJson?.articles) ? firstJson.articles : [];
    appendArticles(firstArticles);

    const buildSerpSnapshot = (): ScrapedScholarProfile => ({
      userId,
      name,
      affiliation,
      verifiedDomain,
      fields,
      avatarDataUrl,
      officialMetrics: {
        totalCitations,
        hIndex,
        i10Index,
        ...(Object.keys(citationsByYear).length > 0 ? { citationsByYear } : {}),
      },
      sidebarCoAuthors,
      publications: [...publications],
    });
    onPartialProfile?.(buildSerpSnapshot());

    let hasNext = Boolean(firstJson?.serpapi_pagination?.next) && firstArticles.length >= 100;
    for (let page = 1; page < 15 && hasNext; page++) {
      const pageUrl = `https://serpapi.com/search.json?engine=google_scholar_author&author_id=${encodeURIComponent(
        userId
      )}&hl=en&num=100&start=${page * 100}&api_key=${encodeURIComponent(apiKey)}`;
      const pageResp = await fetch(pageUrl, { signal: AbortSignal.timeout(9000) }).catch(
        () => null
      );
      if (!pageResp?.ok) break;
      const pageJson = (await pageResp.json()) as any;
      const articles: any[] = Array.isArray(pageJson?.articles) ? pageJson.articles : [];
      if (articles.length === 0) break;
      appendArticles(articles);
      onPartialProfile?.(buildSerpSnapshot());
      hasNext = Boolean(pageJson?.serpapi_pagination?.next) && articles.length >= 100;
    }

    return {
      userId,
      name,
      affiliation,
      verifiedDomain,
      fields,
      avatarDataUrl,
      officialMetrics: {
        totalCitations,
        hIndex,
        i10Index,
        ...(Object.keys(citationsByYear).length > 0 ? { citationsByYear } : {}),
      },
      sidebarCoAuthors,
      publications,
    };
  } catch {
    return null;
  }
}

async function scrapeGoogleScholarFullProfile(
  userId: string,
  onStatus?: (status: ScholarPageFetchStatus, retryAfterSeconds?: number) => void,
  onPartialProfile?: (partial: ScrapedScholarProfile) => void,
  options?: { skipAvatarFetch?: boolean }
): Promise<ScrapedScholarProfile | null> {
  if (process.env.SERPAPI_API_KEY) {
    const serpResult = await scrapeGoogleScholarViaSerpApi(userId, onPartialProfile);
    if (serpResult) {
      onStatus?.('ok');
      return serpResult;
    }
  }
  try {
    const stripBidi = (s: string) =>
      s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
    const makePageUrl = (cstart: number) =>
      `https://scholar.google.com/citations?user=${encodeURIComponent(
        userId
      )}&hl=en&cstart=${cstart}&pagesize=100`;

    const firstRes = await fetchScholarPageResult(makePageUrl(0), true);
    onStatus?.(firstRes.status, firstRes.retryAfterSeconds);
    const firstPageHtml = firstRes.html;
    if (!firstPageHtml) return null;

    const pagesHtml: string[] = [firstPageHtml];
    const firstRows = [...firstPageHtml.matchAll(/<tr class="gsc_a_tr">/g)];
    const firstPage = pagesHtml[0];

    const nameMatch = firstPage.match(/id="gsc_prf_in"[^>]*>([^<]+)</i);
    const titleMatch = firstPage.match(
      /<title>([^<-]+)\s*[-–]\s*Google Scholar/i
    );
    const name = stripBidi(decodeHtmlEntities(nameMatch?.[1] || titleMatch?.[1] || ''));
    if (!name) return null;

    const affilMatch = firstPage.match(
      /class="gsc_prf_il"[^>]*>([\s\S]*?)<\/div>/i
    );
    const affiliation = stripBidi(
      decodeHtmlEntities(
        (affilMatch?.[1] || 'Academic Researcher').replace(/<[^>]+>/g, '')
      )
    );

    const ivhBlock =
      firstPage.match(/id="gsc_prf_ivh"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
    const domainMatch = ivhBlock.match(
      /Verified email at\s+([a-zA-Z0-9.-]+)/i
    );
    const verifiedDomain = domainMatch?.[1]?.replace(/\.$/, '') || '';

    const fieldMatches = [
      ...firstPage.matchAll(
        /<a[^>]*class=["'][^"']*gsc_prf_inta[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi
      ),
    ];
    const fields = fieldMatches
      .map((m) => decodeHtmlEntities(m[1].replace(/<[^>]+>/g, '')).trim())
      .filter(Boolean);

    const stdCells = [
      ...firstPage.matchAll(/class="gsc_rsb_std"[^>]*>([\d,.\s\u00A0\u202F]+)<\/td>/gi),
    ].map((m) => parseScholarCitationCount(m[1]));

    // Extract Google Scholar's official "Citations per year" bar chart histogram (.gsc_md_hist_b)
    const citationsByYear: Record<number, number> = {};
    const histBlockMatch = firstPage.match(
      /class="gsc_md_hist_b"[^>]*>([\s\S]*?)<\/div>/i
    );
    if (histBlockMatch?.[1]) {
      const histHtml = histBlockMatch[1];
      const histYears = [
        ...histHtml.matchAll(/class="gsc_g_t"[^>]*>(\d{4})<\/span>/gi),
      ].map((m) => Number(m[1]));
      for (const y of histYears) {
        if (y >= 1950) citationsByYear[y] = 0;
      }
      const barAnchors = [
        ...histHtml.matchAll(
          /<a[^>]*class="gsc_g_a"[^>]*style="[^"]*z-index:\s*(\d+)[^"]*"[^>]*>\s*<span[^>]*class="gsc_g_al"[^>]*>([\d,.\s\u00A0\u202F]+)<\/span>\s*<\/a>/gi
        ),
      ];
      if (barAnchors.length > 0 && histYears.length > 0) {
        for (const aMatch of barAnchors) {
          const zIdx = Number(aMatch[1]);
          const citVal = parseScholarCitationCount(aMatch[2]);
          const yrIdx = histYears.length - zIdx;
          if (yrIdx >= 0 && yrIdx < histYears.length) {
            citationsByYear[histYears[yrIdx]] = citVal;
          }
        }
      } else {
        const rawCits = [
          ...histHtml.matchAll(/class="gsc_g_al"[^>]*>([\d,.\s\u00A0\u202F]+)<\/span>/gi),
        ].map((m) => parseScholarCitationCount(m[1]));
        if (rawCits.length === histYears.length) {
          for (let i = 0; i < histYears.length; i++) {
            citationsByYear[histYears[i]] = rawCits[i];
          }
        }
      }
    }

    const officialMetrics: OfficialScholarMetrics = {
      totalCitations: stdCells[0] || 0,
      hIndex: stdCells[2] || 0,
      i10Index: stdCells[4] || 0,
      ...(Object.keys(citationsByYear).length > 0 ? { citationsByYear } : {}),
    };

    const sidebarCoAuthors: ScrapedScholarSidebarAuthor[] = [];
    const seenSidebarNames = new Set<string>();
    const coDescBlocks = [
      ...firstPage.matchAll(
        /class="gsc_rsb_a_desc"[^>]*>([\s\S]*?)<\/span>\s*<\/div>/gi
      ),
    ];
    for (const block of coDescBlocks) {
      const inner = block[1];
      const coHrefMatch = inner.match(/<a[^>]*href="([^"]*)"[^>]*>([^<]+)<\/a>/i);
      const coNameRaw = coHrefMatch?.[2] || inner.match(/<a[^>]*>([^<]+)<\/a>/i)?.[1];
      const coUserIdMatch = (coHrefMatch?.[1] || '').match(/[?&]user=([a-zA-Z0-9_-]+)/i);
      const coUserId = coUserIdMatch?.[1] || undefined;
      const extMatches = [
        ...inner.matchAll(/class="gsc_rsb_a_ext"[^>]*>([^<]+)<\/span>/gi),
      ].map((m) => decodeHtmlEntities(m[1]));
      if (coNameRaw) {
        const cleanCoName = decodeHtmlEntities(coNameRaw)
          .replace(/,\s*(PhD|SMIEEE|MIEEE|FIEEE|Dr\.|Prof\.)/gi, '')
          .trim();
        const coAff = extMatches[0] || '';
        const coDomainMatch = inner.match(
          /Verified email at\s+([a-zA-Z0-9.-]+)/i
        );
        const coDomain = coDomainMatch?.[1]?.replace(/\.$/, '') || undefined;
        if (coUserId) {
          registerScholarColleague(cleanCoName, coUserId, true);
        }
        seenSidebarNames.add(cleanCoName.toLowerCase());
        sidebarCoAuthors.push({
          name: cleanCoName,
          affiliation: coAff,
          ...(coDomain ? { verifiedDomain: coDomain } : {}),
          ...(coUserId ? { scholarUserId: coUserId } : {}),
        });
      }
    }

    const parsePublicationsFromPagesHtml = (
      targetPagesHtml: string[]
    ): ScrapedScholarPublication[] => {
      const parsed: ScrapedScholarPublication[] = [];
      const seenNormTitles = new Set<string>();

      for (const pageHtml of targetPagesHtml) {
        const rowMatches = [
          ...pageHtml.matchAll(/<tr class="gsc_a_tr">([\s\S]*?)<\/tr>/gi),
        ];
        for (const row of rowMatches) {
          const rowHtml = row[1];
          if (rowHtml.includes('class="gsc_a_e"')) continue;
          const hrefMatch = rowHtml.match(
            /<a[^>]*href="([^"]+)"[^>]*class="gsc_a_at"/i
          );
          const rawHref = hrefMatch?.[1] ? decodeHtmlEntities(hrefMatch[1]) : '';
          const scholarUrl = rawHref
            ? rawHref.startsWith('http')
              ? rawHref
              : `https://scholar.google.com${rawHref}`
            : undefined;

          const tMatch = rowHtml.match(/class="gsc_a_at"[^>]*>([\s\S]*?)<\/a>/i);
          const rawTitle = decodeHtmlEntities(
            (tMatch?.[1] || '').replace(/<[^>]+>/g, ' ')
          ).replace(/\s+/g, ' ');
          if (!rawTitle || rawTitle.length < 4) continue;

          const grays = [
            ...rowHtml.matchAll(/class="gs_gray"[^>]*>([\s\S]*?)<\/div>/gi),
          ].map((m) =>
            decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ')
          );
          const authorsText = grays[0] || '';
          const rawVenueLine = grays[1] || '';
          const venueText = rawVenueLine.replace(/,\s*\d{4}\s*$/, '').trim();

          const citMatch = rowHtml.match(
            /class="gsc_a_ac[^"]*"[^>]*>([\d,\s\u00A0\u202F]+)<\/a>/i
          );
          const citations = parseScholarCitationCount(citMatch?.[1]);

          const yrMatch = rowHtml.match(
            /class="gsc_a_h gsc_a_hc[^"]*"[^>]*>(\d{4})<\/span>/i
          );
          let year = yrMatch?.[1] ? Number(yrMatch[1]) : 0;
          if (!year) {
            const fallbackYr =
              rawVenueLine.match(/\b(19[5-9]\d|20[0-3]\d)\b/) ||
              rawTitle.match(/\b(19[5-9]\d|20[0-3]\d)\b/);
            year = fallbackYr?.[1] ? Number(fallbackYr[1]) : 0;
          }

          // Ignore datasets, open data, code repositories, theses, patents, and corrupted strings immediately
          if (
            shouldExcludeNonPaperRecord({
              title: rawTitle,
              venue: venueText,
              citations,
              year,
              fromGoogleScholar: true,
            })
          ) {
            continue;
          }

          // Deduplicate by full Unicode normalized title + year so distinct works in any script
          // (CJK, Arabic, Cyrillic, Latin with accents, etc.) never collide.
          const fullNormTitle = normalizeUnicodeTitleKey(rawTitle);
          const normTitleKey = `${fullNormTitle || rawTitle.trim().toLowerCase()}::${year || 0}`;
          if (seenNormTitles.has(normTitleKey)) {
            continue;
          }
          seenNormTitles.add(normTitleKey);

          parsed.push({
            title: rawTitle,
            authorsText,
            venueText: cleanVenueName(venueText),
            year,
            citations,
            scholarUrl,
          });
        }
      }
      return parsed;
    };

    // Run secondary pagination, avatar fetch, and colleague modal fetch concurrently
    let avatarDataUrl: string | undefined;
    const emitPartial = () => {
      if (!onPartialProfile) return;
      onPartialProfile({
        userId,
        name,
        affiliation,
        verifiedDomain,
        fields,
        avatarDataUrl,
        officialMetrics,
        sidebarCoAuthors,
        publications: parsePublicationsFromPagesHtml(pagesHtml),
      });
    };
    emitPartial();

    const extractedPhotoMeta = extractScholarPhotoUrlsFromHtml(firstPage, userId);

    const extraPagesTask = (async () => {
      if (firstRows.length < 100) return;
      // Paginate Google Scholar publication pages in batches of 2 with single-page retry
      // on transient failures so a temporary hiccup does not truncate remaining pages.
      const MAX_PAGES = 25;
      const BATCH_SIZE = 2;
      const paginationDeadline = Date.now() + 24_000;
      let consecutiveFailures = 0;
      for (let startPage = 1; startPage < MAX_PAGES; startPage += BATCH_SIZE) {
        if (
          Date.now() > paginationDeadline ||
          (scholarDirectController.isBlocked() && scholarRelayController.isBlocked())
        ) {
          break;
        }
        const batchIndices: number[] = [];
        for (let p = startPage; p < Math.min(MAX_PAGES, startPage + BATCH_SIZE); p++) {
          batchIndices.push(p);
        }
        const batchResults = await Promise.all(
          batchIndices.map(async (pageIdx) => {
            const url = makePageUrl(pageIdx * 100);
            let res = await fetchScholarPageResult(url, false);
            if (!res.html && res.status !== 'rate_limited' && res.status !== 'not_found') {
              await new Promise((r) => setTimeout(r, 250));
              res = await fetchScholarPageResult(url, true);
            }
            return { pageIdx, html: res.html, status: res.status };
          })
        );
        let reachedEnd = false;
        let addedAny = false;
        for (const item of batchResults) {
          if (item.status === 'rate_limited' || item.status === 'not_found') {
            reachedEnd = true;
            break;
          }
          if (!item.html) {
            consecutiveFailures++;
            if (consecutiveFailures >= 2) {
              reachedEnd = true;
              break;
            }
            continue;
          }
          consecutiveFailures = 0;
          const rowsInPage = [...item.html.matchAll(/<tr class="gsc_a_tr">/g)];
          const hasEmptyMarker = item.html.includes('class="gsc_a_e"');
          if (rowsInPage.length > 0 && !hasEmptyMarker) {
            pagesHtml.push(item.html);
            addedAny = true;
          }
          if (rowsInPage.length < 100 || hasEmptyMarker) {
            reachedEnd = true;
          }
        }
        if (addedAny) emitPartial();
        if (reachedEnd) break;
      }
    })();

    const avatarTask = options?.skipAvatarFetch
      ? Promise.resolve()
      : (async () => {
          if (extractedPhotoMeta.isExplicitDefault) return;
          const photoCandidateUrls: string[] = [];
          const seenCandidate = new Set<string>();
          const pushCand = (u: string) => {
            if (!u || seenCandidate.has(u)) return;
            // Avoid hitting scholar.google.com for photos so we never consume profile rate-limit quota
            if (/^https?:\/\/scholar\.google\.com\//i.test(u)) return;
            seenCandidate.add(u);
            photoCandidateUrls.push(u);
          };

          for (const u of extractedPhotoMeta.urls) {
            pushCand(u);
          }
          pushCand(
            `https://scholar.googleusercontent.com/citations?view_op=medium_photo&user=${encodeURIComponent(
              userId
            )}`
          );
          pushCand(
            `https://scholar.googleusercontent.com/citations?view_op=view_photo&user=${encodeURIComponent(
              userId
            )}`
          );
          pushCand(
            `https://scholar.googleusercontent.com/citations?view_op=small_photo&user=${encodeURIComponent(
              userId
            )}`
          );

          if (photoCandidateUrls.length > 0) {
            // Race the primary extracted URL(s) quickly first, then sequential fallback with relay support
            const saveFetched = (fetched: {
              contentType: string;
              buffer: Buffer;
              status?: number;
            }) => {
              avatarDataUrl = `data:${fetched.contentType};base64,${fetched.buffer.toString(
                'base64'
              )}`;
              avatarBufferCache.set(userId.trim(), {
                contentType: fetched.contentType,
                buffer: fetched.buffer,
                timestamp: Date.now(),
              });
              negativeScholarPhotoCache.delete(userId.trim());
              emitPartial();
            };

            try {
              const fastWinner = await Promise.any(
                photoCandidateUrls.slice(0, 2).map(async (pUrl) => {
                  const res = await fetchScholarPhotoBuffer(pUrl, 2200, false);
                  if (res && res.status === 200 && res.buffer.length > 250) {
                    return res;
                  }
                  throw new Error('no-fast-avatar');
                })
              );
              saveFetched(fastWinner);
            } catch {
              for (let i = 0; i < photoCandidateUrls.length; i++) {
                const fetched = await fetchScholarPhotoBuffer(
                  photoCandidateUrls[i],
                  2400,
                  i === 0
                );
                if (fetched && fetched.status === 200 && fetched.buffer.length > 250) {
                  saveFetched(fetched);
                  break;
                }
              }
            }
          }
        })();

    await Promise.race([
      extraPagesTask,
      new Promise<void>((resolve) =>
        setTimeout(resolve, firstRows.length >= 100 ? 25000 : 1000)
      ),
    ]);
    if (!options?.skipAvatarFetch) {
      await Promise.race([
        avatarTask,
        new Promise<void>((resolve) => setTimeout(resolve, 2600)),
      ]);
    }

    const publications = parsePublicationsFromPagesHtml(pagesHtml);

    return {
      userId,
      name,
      affiliation,
      verifiedDomain,
      fields,
      avatarDataUrl,
      officialMetrics,
      sidebarCoAuthors,
      publications,
    };
  } catch {
    return null;
  }
}

/**
 * Fetches an individual Google Scholar citation detail page (`view_op=view_citation`)
 * to recover untruncated full author lists and full venue/year metadata when the listing row ended with `...`.
 */
async function fetchScholarCitationDetail(scholarUrl: string): Promise<{
  authorsText?: string;
  venue?: string;
  year?: number;
} | null> {
  if (!scholarUrl || !scholarUrl.includes('view_op=view_citation')) {
    return null;
  }
  const directSlot = await scholarDirectController.tryAcquireSlot();
  if (!directSlot.allowed) {
    return null;
  }
  let settled = false;
  const reqStart = Date.now();
  try {
    const headers = scholarDirectController.getBrowserHeaders();
    if (scholarCookieJar) {
      headers.Cookie = scholarCookieJar;
    }
    const resp = await fetch(scholarUrl, {
      headers,
      signal: AbortSignal.timeout(2600),
    });
    if (resp.status === 429 || resp.status === 503) {
      const retryAfter = Number(resp.headers.get('retry-after') || '');
      settled = true;
      recordScholarRateLimit(Number.isFinite(retryAfter) ? retryAfter : undefined);
      return null;
    }
    updateScholarCookies(resp);
    if (!resp.ok) return null;
    const html = await resp.text();
    if (isScholarChallengeHtml(html)) {
      settled = true;
      recordScholarRateLimit();
      return null;
    }
    if (!html.includes('gsc_oci_field')) return null;
    settled = true;
    scholarDirectController.recordSuccess(Date.now() - reqStart);

    const fields = [
      ...html.matchAll(
        /<div class="gsc_oci_field">([\s\S]*?)<\/div>\s*<div class="gsc_oci_value">([\s\S]*?)<\/div>/gi
      ),
    ];
    let authorsText: string | undefined;
    let venue: string | undefined;
    let year: number | undefined;
    for (const m of fields) {
      const label = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ''))
        .trim()
        .toLowerCase();
      const val = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      if (!val) continue;
      if (label === 'authors' || label === 'inventors') {
        authorsText = val;
      } else if (
        !venue &&
        (label === 'journal' ||
          label === 'conference' ||
          label === 'book' ||
          label === 'source')
      ) {
        venue = cleanVenueName(val);
      } else if (label === 'publication date') {
        const yMatch = val.match(/\b(19[5-9]\d|20[0-3]\d)\b/);
        if (yMatch?.[1]) year = Number(yMatch[1]);
      }
    }
    if (!authorsText && !venue && !year) return null;
    return { authorsText, venue, year };
  } catch {
    settled = true;
    scholarDirectController.recordTransientError();
    return null;
  } finally {
    if (!settled && directSlot.isCanary) {
      scholarDirectController.releaseCanary();
    }
  }
}

function tokenizeTitle(title: string): string[] {
  return tokenizeTitleWords(title);
}

interface OfficialJournalMetrics {
  id: string;
  display_name: string;
  type?: string;
  issn_l?: string | null;
  issns?: string[];
  is_in_doaj?: boolean;
  is_core?: boolean;
  twoYrMeanCitedness: number;
  hIndex: number;
  worksCount: number;
  top10RecentCitAvg?: number;
  crossrefNormScore?: number;
  scimagoQuartile?: Exclude<Quartile, 'Unranked'>;
  scimagoType?: string;
  scimagoSjr?: number;
}

const officialSourceByNameCache = new Map<string, OfficialJournalMetrics>();

/**
 * Resolves authoritative journal metrics strictly from:
 * 1. Official SCImago SJR 2025 database (31,605 Scopus-indexed journals by exact ISSN or exact normalized title)
 * 2. Zero-credit OpenAlex `/sources/issn:` or exact-title OpenAlex source lookup
 * 3. Exact-title Crossref `/journals` lookup (never blindly accepting unrelated `items[0]`)
 */
const negativeSourceNameCache = new Set<string>();

async function resolveOfficialJournalMetricsByVenue(
  venueName: string,
  issn?: string
): Promise<OfficialJournalMetrics | undefined> {
  const clean = cleanVenueName(venueName);
  const key = clean.toLowerCase();
  if (!clean || key === 'academic venue') return undefined;

  const cacheKey = issn ? `${key}::${issn}` : key;
  if (officialSourceByNameCache.has(cacheKey)) {
    return officialSourceByNameCache.get(cacheKey);
  }
  if (!issn && officialSourceByNameCache.has(key)) {
    return officialSourceByNameCache.get(key);
  }

  // 1. Instant authoritative lookup in official SCImago SJR 2025 index (exact ISSN or exact title)
  const scimagoHit = scimagoSjrIndex.lookup({
    venue: clean,
    issns: issn ? [issn] : undefined,
  });
  if (scimagoHit) {
    const metrics: OfficialJournalMetrics = {
      id: scimagoHit.issns[0] ? `SCIMAGO:${scimagoHit.issns[0]}` : `SCIMAGO:${key}`,
      display_name: scimagoHit.title,
      type: scimagoHit.type,
      issn_l: scimagoHit.issns[0] || issn || null,
      issns: scimagoHit.issns.length > 0 ? scimagoHit.issns : issn ? [issn] : [],
      is_in_doaj: false,
      is_core: true,
      twoYrMeanCitedness: scimagoHit.cites2yr,
      hIndex: scimagoHit.hIndex,
      worksCount: 0,
      scimagoQuartile: scimagoHit.quartile,
      scimagoType: scimagoHit.type,
      scimagoSjr: scimagoHit.sjr,
    };
    officialSourceByNameCache.set(cacheKey, metrics);
    officialSourceByNameCache.set(key, metrics);
    return metrics;
  }

  if (negativeSourceNameCache.has(cacheKey)) {
    return undefined;
  }

  const targetTitleKey = normalizeJournalTitleKey(clean);

  // 2. Zero-credit OpenAlex lookup by exact ISSN, or strict exact-title search
  try {
    if (issn) {
      const exactByIssn = await fetchOpenAlexJson(
        `https://api.openalex.org/sources/issn:${encodeURIComponent(issn)}`,
        2600
      );
      if (exactByIssn?.id) {
        const oaIssns: string[] = Array.isArray(exactByIssn.issn)
          ? exactByIssn.issn
          : exactByIssn.issn_l
          ? [exactByIssn.issn_l]
          : [issn];
        const scimagoFromOa = scimagoSjrIndex.lookup({
          venue: String(exactByIssn.display_name || clean),
          issns: oaIssns,
        });
        const metrics: OfficialJournalMetrics = {
          id: String(exactByIssn.id).replace('https://openalex.org/', ''),
          display_name: String(exactByIssn.display_name || clean),
          type: exactByIssn.type ? String(exactByIssn.type) : undefined,
          issn_l: exactByIssn.issn_l || issn,
          issns: oaIssns,
          is_in_doaj: Boolean(exactByIssn.is_in_doaj),
          is_core: Boolean(exactByIssn.is_core || scimagoFromOa),
          twoYrMeanCitedness:
            scimagoFromOa?.cites2yr ||
            Number(exactByIssn.summary_stats?.['2yr_mean_citedness'] || 0),
          hIndex:
            scimagoFromOa?.hIndex ||
            Number(exactByIssn.summary_stats?.h_index || 0),
          worksCount: Number(exactByIssn.works_count || 0),
          ...(scimagoFromOa
            ? {
                scimagoQuartile: scimagoFromOa.quartile,
                scimagoType: scimagoFromOa.type,
                scimagoSjr: scimagoFromOa.sjr,
              }
            : {}),
        };
        officialSourceByNameCache.set(cacheKey, metrics);
        officialSourceByNameCache.set(key, metrics);
        return metrics;
      }
    } else {
      const queryUrl = `https://api.openalex.org/sources?search=${encodeURIComponent(
        clean
      )}&per-page=5&select=id,display_name,type,issn_l,issn,is_in_doaj,is_core,summary_stats,works_count`;
      const data = await fetchOpenAlexJson(queryUrl, 2800);
      const results: any[] = Array.isArray(data?.results) ? data.results : [];
      // Strictly require an exact normalized title match (never blindly pick an unrelated results[0]!)
      const exactMatch = results.find((r) => {
        const candKey = normalizeJournalTitleKey(String(r.display_name || ''));
        return (
          candKey === targetTitleKey ||
          candKey.replace(/^the\s+/, '') === targetTitleKey.replace(/^the\s+/, '')
        );
      });
      if (exactMatch) {
        const oaIssns: string[] = Array.isArray(exactMatch.issn)
          ? exactMatch.issn
          : exactMatch.issn_l
          ? [exactMatch.issn_l]
          : [];
        const scimagoFromOa = scimagoSjrIndex.lookup({
          venue: String(exactMatch.display_name || clean),
          issns: oaIssns,
        });
        const metrics: OfficialJournalMetrics = {
          id: String(exactMatch.id || '').replace('https://openalex.org/', ''),
          display_name: String(exactMatch.display_name || clean),
          type: exactMatch.type ? String(exactMatch.type) : undefined,
          issn_l: exactMatch.issn_l || null,
          issns: oaIssns,
          is_in_doaj: Boolean(exactMatch.is_in_doaj),
          is_core: Boolean(exactMatch.is_core || scimagoFromOa),
          twoYrMeanCitedness:
            scimagoFromOa?.cites2yr ||
            Number(exactMatch.summary_stats?.['2yr_mean_citedness'] || 0),
          hIndex:
            scimagoFromOa?.hIndex ||
            Number(exactMatch.summary_stats?.h_index || 0),
          worksCount: Number(exactMatch.works_count || 0),
          ...(scimagoFromOa
            ? {
                scimagoQuartile: scimagoFromOa.quartile,
                scimagoType: scimagoFromOa.type,
                scimagoSjr: scimagoFromOa.sjr,
              }
            : {}),
        };
        officialSourceByNameCache.set(cacheKey, metrics);
        officialSourceByNameCache.set(key, metrics);
        return metrics;
      }
    }
  } catch {
    // Fallback to Crossref below
  }

  // 3. Exact-title Crossref `/journals` lookup strictly to obtain verified ISSN -> SCImago / OpenAlex lookup
  try {
    if (!issn) {
      const crJRes = await fetch(
        `https://api.crossref.org/journals?query=${encodeURIComponent(
          clean
        )}&rows=5&mailto=research@scholarlens.org`,
        {
          headers: {
            'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
          },
          signal: AbortSignal.timeout(2200),
        }
      );
      if (crJRes.ok) {
        const crJData = (await crJRes.json()) as any;
        const items: any[] = crJData?.message?.items || [];
        const exact = items.find((it) => {
          const candKey = normalizeJournalTitleKey(String(it.title || ''));
          return (
            candKey === targetTitleKey ||
            candKey.replace(/^the\s+/, '') === targetTitleKey.replace(/^the\s+/, '')
          );
        });
        if (exact && Array.isArray(exact.ISSN) && exact.ISSN.length > 0) {
          const resolvedIssns = exact.ISSN.map((x: any) => String(x));
          const scimagoFromCr = scimagoSjrIndex.lookup({
            venue: String(exact.title || clean),
            issns: resolvedIssns,
          });
          if (scimagoFromCr) {
            const metrics: OfficialJournalMetrics = {
              id: `SCIMAGO:${resolvedIssns[0]}`,
              display_name: scimagoFromCr.title,
              type: scimagoFromCr.type,
              issn_l: resolvedIssns[0],
              issns: resolvedIssns,
              is_in_doaj: false,
              is_core: true,
              twoYrMeanCitedness: scimagoFromCr.cites2yr,
              hIndex: scimagoFromCr.hIndex,
              worksCount: Number(exact.counts?.['total-dois'] || 0),
              scimagoQuartile: scimagoFromCr.quartile,
              scimagoType: scimagoFromCr.type,
              scimagoSjr: scimagoFromCr.sjr,
            };
            officialSourceByNameCache.set(cacheKey, metrics);
            officialSourceByNameCache.set(key, metrics);
            return metrics;
          }
        }
      }
    }
  } catch {
    // Ignore Crossref timeout
  }

  negativeSourceNameCache.add(cacheKey);
  return undefined;
}

interface CrossrefMatchedWork {
  doi?: string;
  url?: string;
  venue?: string;
  workType?: string;
  issn?: string;
  issns?: string[];
  year?: number;
  authors?: { name: string; orcid?: string; affiliations: string[] }[];
}

/**
 * Queries Crossref API (`https://api.crossref.org/works`) for any paper not matched in OpenAlex
 * to verify its official DOI, complete author list, publisher landing page URL, document type, clean venue title, and ISSNs.
 */
async function queryCrossrefWorkByTitle(
  title: string,
  expectedAuthorName?: string,
  expectedYear?: number
): Promise<CrossrefMatchedWork | null> {
  try {
    const res = await fetch(
      `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(
        title
      )}&rows=3&mailto=research@scholarlens.org`,
      {
        headers: {
          'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
        },
        signal: AbortSignal.timeout(3200),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    const items: any[] = data?.message?.items || [];
    const gsTokens = new Set(tokenizeTitle(title));
    const gsNorm = normalizeUnicodeTitleKey(title);

    for (const item of items) {
      const crTitle = String(item.title?.[0] || '');
      const crNorm = normalizeUnicodeTitleKey(crTitle);
      const crTokens = tokenizeTitle(crTitle);

      let titleMatched = gsNorm.length >= 4 && crNorm === gsNorm;
      if (!titleMatched && crTokens.length >= 3 && gsTokens.size >= 3) {
        let overlap = 0;
        for (const t of crTokens) {
          if (gsTokens.has(t)) overlap++;
        }
        const score = overlap / Math.max(gsTokens.size, crTokens.length);
        const minScore = overlap / Math.min(gsTokens.size, crTokens.length);
        if (score >= 0.72 || (minScore >= 0.85 && Math.min(gsTokens.size, crTokens.length) >= 5)) {
          titleMatched = true;
        }
      }
      if (!titleMatched) continue;

      const year =
        Number(
          item.published?.['date-parts']?.[0]?.[0] ||
            item['published-print']?.['date-parts']?.[0]?.[0] ||
            item['published-online']?.['date-parts']?.[0]?.[0] ||
            item.issued?.['date-parts']?.[0]?.[0]
        ) || undefined;

      if (expectedYear && expectedYear >= 1950 && year && Math.abs(year - expectedYear) > 2) {
        continue;
      }

      const rawAuthors: any[] = Array.isArray(item.author) ? item.author : [];
      const authors = rawAuthors
        .map((au) => {
          const fullName = `${String(au?.given || '').trim()} ${String(
            au?.family || ''
          ).trim()}`.trim();
          const orcid = au?.ORCID
            ? String(au.ORCID)
                .replace(/^https?:\/\/orcid\.org\//i, '')
                .trim()
            : undefined;
          const affiliations = Array.isArray(au?.affiliation)
            ? au.affiliation
                .map((af: any) => String(af?.name || '').trim())
                .filter(Boolean)
            : [];
          return { name: fullName, ...(orcid ? { orcid } : {}), affiliations };
        })
        .filter((a) => a.name.length >= 2);

      // Verify target author is actually among Crossref authors when available (prevents matching a different paper with a similar title)
      if (expectedAuthorName && authors.length > 0 && crNorm !== gsNorm) {
        const hasTarget = authors.some((a) =>
          isSameResearcherName(a.name, expectedAuthorName)
        );
        if (!hasTarget) continue;
      }

      const doi = item.DOI ? String(item.DOI).trim() : undefined;
      const url =
        item.resource?.primary?.URL ||
        item.URL ||
        (doi ? `https://doi.org/${doi}` : undefined);
      const venue = item['container-title']?.[0]
        ? cleanVenueName(String(item['container-title'][0]))
        : undefined;
      const workType = item.type ? String(item.type) : undefined;
      const issns = Array.isArray(item.ISSN)
        ? item.ISSN.map((x: any) => String(x)).filter(Boolean)
        : [];
      const issn = issns[0];
      return { doi, url, venue, workType, issn, issns, year, authors };
    }
  } catch {
    // Ignore Crossref timeout
  }
  return null;
}

function classifyPublicationType(
  sourceType: string,
  workType: string,
  venue: string,
  title: string
): PublicationType {
  const vLower = venue.toLowerCase();
  const tLower = title.toLowerCase();

  // Known prestigious academic journal titles with "proceedings"
  const isJournalProceedings =
    vLower.startsWith('proceedings of the ieee') ||
    vLower.startsWith('proceedings of the national academy of sciences') ||
    vLower.startsWith('proceedings of the royal society') ||
    vLower.startsWith('proceedings of the acm') ||
    vLower.startsWith('proceedings of the american mathematical society') ||
    vLower.startsWith('proceedings of the institution of mechanical');

  if (isJournalProceedings) {
    return 'Journal';
  }

  if (
    sourceType.includes('conference') ||
    workType.includes('proceedings') ||
    vLower.includes('conference') ||
    vLower.includes('symposium') ||
    vLower.includes('workshop') ||
    vLower.includes('proceedings') ||
    vLower.includes('congress') ||
    vLower.includes('colloquium') ||
    vLower.includes('oceans') ||
    vLower === 'ike' ||
    vLower.startsWith('ike ') ||
    vLower === 'cisst' ||
    vLower.startsWith('cisst ') ||
    vLower.includes('power and energy systems') ||
    vLower.includes('cinti') ||
    vLower.includes('icacte') ||
    vLower.includes('caepia') ||
    vLower.includes('society:') ||
    vLower.includes('cvpr') ||
    vLower.includes('neurips') ||
    vLower.includes('neural information processing') ||
    vLower.includes('icml') ||
    vLower.includes('iclr') ||
    vLower.includes('iccv') ||
    vLower.includes('eccv') ||
    vLower.includes('icassp') ||
    vLower.includes('igarss') ||
    vLower.includes('globecom') ||
    vLower.includes('infocom') ||
    vLower.includes('icra') ||
    vLower.includes('iros') ||
    vLower.includes('tencon') ||
    vLower.includes('iccit') ||
    vLower.includes('iceee') ||
    vLower.includes('icrest') ||
    vLower.includes('ic4ir') ||
    vLower.includes('sti ') ||
    (vLower.includes('ieee') &&
      (vLower.includes('international') ||
        vLower.includes('conf') ||
        vLower.includes('region') ||
        vLower.includes('annual') ||
        /\b20\d{2}\b/.test(vLower)))
  ) {
    return 'Conference';
  }
  if (
    workType === 'review' ||
    tLower.includes('a review') ||
    tLower.includes('comprehensive review') ||
    tLower.includes('systematic review') ||
    tLower.includes('survey')
  ) {
    return 'Review';
  }
  if (
    workType.includes('book') ||
    sourceType.includes('book') ||
    vLower.includes('lecture notes') ||
    vLower.includes('advances in intelligent systems') ||
    vLower.includes('springer nature') ||
    vLower.includes('john wiley & sons') ||
    vLower.includes('mit press') ||
    vLower.includes('cambridge university press') ||
    vLower.includes('oxford university press') ||
    vLower.includes('handbook of') ||
    vLower.includes('computer vision in vehicle technology') ||
    vLower.includes('biometrics under biomedical')
  ) {
    return 'Book Chapter';
  }
  return 'Journal';
}

/**
 * Computes Journal Quartile (Q1, Q2, Q3, Q4, Unranked) strictly from the official
 * SCImago SJR 2025 database (31,605 Scopus-indexed journals matched by exact ISSN or exact normalized title),
 * with strict non-indexed gating so unindexed regional/predatory journals are NEVER falsely ranked.
 */
function classifyQuartileFromOfficialMetrics(
  type: PublicationType,
  venue: string,
  sourceMetrics?: OfficialJournalMetrics
): Quartile {
  if (type !== 'Journal' && type !== 'Review') {
    return 'Unranked';
  }

  const v = venue.toLowerCase().trim();
  if (!v || v === 'academic venue' || sourceMetrics?.type === 'repository') {
    return 'Unranked';
  }

  // 1. Pre-resolved SCImago SJR 2025 official quartile on sourceMetrics
  if (sourceMetrics?.scimagoQuartile) {
    if (sourceMetrics.scimagoType === 'conference and proceedings') {
      return 'Unranked';
    }
    return sourceMetrics.scimagoQuartile;
  }

  // 2. Direct lookup in official SCImago SJR 2025 index (exact ISSN first, then exact normalized title)
  const candidateIssns: string[] = [];
  if (sourceMetrics?.issn_l) candidateIssns.push(sourceMetrics.issn_l);
  if (Array.isArray(sourceMetrics?.issns)) candidateIssns.push(...sourceMetrics.issns);

  const scimagoHit =
    scimagoSjrIndex.lookup({
      venue,
      issns: candidateIssns,
    }) ||
    (sourceMetrics?.display_name &&
    sourceMetrics.display_name.toLowerCase() !== v
      ? scimagoSjrIndex.lookup({
          venue: sourceMetrics.display_name,
          issns: candidateIssns,
        })
      : undefined);

  if (scimagoHit) {
    if (scimagoHit.type === 'conference and proceedings') {
      return 'Unranked';
    }
    return scimagoHit.quartile;
  }

  // 3. Exact authoritative dictionary fallback (for major venues with alternate naming)
  const authQ = getAuthoritativeQuartile(venue);
  if (authQ) {
    return authQ;
  }

  // 4. Strict Indexing Gate: if OpenAlex explicitly reports `is_core === false`,
  // the journal is NOT indexed in Scopus/Web of Science Core Collection -> strictly Unranked!
  if (!sourceMetrics || sourceMetrics.is_core === false) {
    return 'Unranked';
  }

  const hasIssn = Boolean(
    sourceMetrics.issn_l || (sourceMetrics.issns && sourceMetrics.issns.length > 0)
  );
  if (!hasIssn) {
    return 'Unranked';
  }

  // 5. Conservative fallback ONLY for newly-indexed CWTS Core (`is_core === true`) journals not yet in SCImago 2025
  const impact2Yr = sourceMetrics.twoYrMeanCitedness || 0;
  if (impact2Yr >= 6.5) return 'Q1';
  if (impact2Yr >= 3.2) return 'Q2';
  if (impact2Yr >= 1.4) return 'Q3';
  if (impact2Yr >= 0.25) return 'Q4';
  return 'Unranked';
}

function stripAcademicHonorifics(rawName: string): string {
  return rawName
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\borcid[:\s/.\w-]*[\d-Xx]+\b/gi, ' ')
    .replace(/\b\d{4}-\d{4}-\d{4}-\d{3}[\dX]\b/gi, ' ')
    .replace(
      /[,;|/]\s*(?:phd|ph\.?d\.?|smieee|mieee|fieee|fiet|dr\.?|prof\.?|eng\.?|ir\.?|ts\.?|ceng|pe|clarivate\b|highly\s+cited\b|top\s+\d|stanford\b|scopus\b|orcid\b|fellow\b|twas\b|fasc\b|member\b).*/gi,
      ' '
    )
    .replace(
      /\b(?:assoc(?:iate)?\s+prof(?:essor)?|assist(?:ant)?\s+prof(?:essor)?|prof(?:essor)?|dr|engr|eng|ir|ts|mr|mrs|ms|md\s+dr|phd|ph\.d\.|msc|b\.sc|fi?eee|smieee|mieee|fiet)\b\.?/gi,
      ' '
    )
    .replace(/[,;|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSameResearcherName(
  candidateName: string,
  targetName: string
): boolean {
  return isSameResearcherNameMatch(
    stripAcademicHonorifics(candidateName),
    stripAcademicHonorifics(targetName)
  );
}

// matchGsTitleToOpenAlexWork is imported from ./src/server/scholarAccuracyHelpers

async function resolveScholarIdViaWikidata(
  scholarId: string
): Promise<ResolvedScholarIdentity | null> {
  try {
    const cleanId = scholarId.replace(/"/g, '');
    const sparql = `SELECT ?itemLabel ?employerLabel ?eduLabel ?countryCode ?orcid WHERE {
      ?item wdt:P1960 "${cleanId}".
      OPTIONAL {
        ?item wdt:P108 ?employer.
        OPTIONAL { ?employer wdt:P17 ?empCountry. ?empCountry wdt:P297 ?countryCode. }
      }
      OPTIONAL { ?item wdt:P69 ?edu. }
      OPTIONAL { ?item wdt:P496 ?orcid. }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
    } LIMIT 1`;
    const res = await fetch(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(
        sparql
      )}`,
      {
        headers: {
          'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
        },
        signal: AbortSignal.timeout(3600),
      }
    );
    if (res.ok) {
      const data = (await res.json()) as any;
      const row = data?.results?.bindings?.[0];
      const label = row?.itemLabel?.value;
      if (label && typeof label === 'string' && !/^Q\d+$/.test(label)) {
        const employer = row?.employerLabel?.value;
        const edu = row?.eduLabel?.value;
        const affil =
          (employer && !/^Q\d+$/.test(employer) ? employer : '') ||
          (edu && !/^Q\d+$/.test(edu) ? edu : '');
        const cc = String(row?.countryCode?.value || '')
          .trim()
          .toUpperCase();
        const orcid = extractEmbeddedOrcid(String(row?.orcid?.value || ''));
        return {
          name: label,
          ...(affil ? { affiliationHint: affil } : {}),
          ...(cc.length === 2 ? { countryCodeHint: cc } : {}),
          ...(orcid ? { orcid } : {}),
          source: 'wikidata',
        };
      }
    }
  } catch {
    // Ignore Wikidata lookup error
  }
  return null;
}

async function resolveScholarIdViaWikipedia(
  scholarId: string
): Promise<ResolvedScholarIdentity | null> {
  const cleanId = scholarId.trim();
  if (!cleanId) return null;
  try {
    const queries = [
      `scholar.google.com/citations?user=${cleanId}`,
      `https://scholar.google.com/citations?user=${cleanId}`,
      `http://scholar.google.com/citations?user=${cleanId}`,
    ];
    const idRegex = new RegExp(
      `[?&]user=${cleanId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[&#]|$)`,
      'i'
    );
    const results = await Promise.all(
      queries.map(async (euq) => {
        const res = await fetch(
          `https://en.wikipedia.org/w/api.php?action=query&list=exturlusage&eunamespace=0&eulimit=5&format=json&euquery=${encodeURIComponent(
            euq
          )}`,
          {
            headers: {
              'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
            },
            signal: AbortSignal.timeout(2200),
          }
        ).catch(() => null);
        if (!res?.ok) return '';
        const data = (await res.json().catch(() => null)) as any;
        const hits: any[] = data?.query?.exturlusage || [];
        const firstValid = hits.find((h) => {
          const url = String(h?.url || '');
          const title = String(h?.title || '').trim();
          return Boolean(title) && idRegex.test(url);
        });
        return firstValid?.title ? String(firstValid.title).trim() : '';
      })
    );
    const matchedPageTitle = results.find(Boolean) || '';
    if (!matchedPageTitle) return null;

    const cleanName = matchedPageTitle.replace(/\s*\([^)]+\)\s*$/, '').trim();
    if (!cleanName) return null;

    // Try resolving Wikidata QID -> employer/country/ORCID from Wikipedia pageprops
    let affiliationHint: string | undefined;
    let countryCodeHint: string | undefined;
    let orcid: string | undefined;
    try {
      const ppRes = await fetch(
        `https://en.wikipedia.org/w/api.php?action=query&prop=pageprops&ppprop=wikibase_item&titles=${encodeURIComponent(
          matchedPageTitle
        )}&format=json`,
        {
          headers: {
            'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
          },
          signal: AbortSignal.timeout(2000),
        }
      ).catch(() => null);
      if (ppRes?.ok) {
        const ppJson = (await ppRes.json()) as any;
        const pages = Object.values(ppJson?.query?.pages || {}) as any[];
        const qid = String(pages?.[0]?.pageprops?.wikibase_item || '').trim();
        if (/^Q\d+$/.test(qid)) {
          const sparql = `SELECT ?employerLabel ?countryCode ?orcid WHERE {
            OPTIONAL {
              wd:${qid} wdt:P108 ?employer.
              OPTIONAL { ?employer wdt:P17 ?empCountry. ?empCountry wdt:P297 ?countryCode. }
            }
            OPTIONAL { wd:${qid} wdt:P496 ?orcid. }
            SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
          } LIMIT 1`;
          const wdRes = await fetch(
            `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(
              sparql
            )}`,
            {
              headers: {
                'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
              },
              signal: AbortSignal.timeout(2000),
            }
          ).catch(() => null);
          if (wdRes?.ok) {
            const wdData = (await wdRes.json()) as any;
            const row = wdData?.results?.bindings?.[0];
            const employer = String(row?.employerLabel?.value || '').trim();
            if (employer && !/^Q\d+$/.test(employer)) {
              affiliationHint = employer;
            }
            const cc = String(row?.countryCode?.value || '')
              .trim()
              .toUpperCase();
            if (cc.length === 2) {
              countryCodeHint = cc;
            }
            orcid = extractEmbeddedOrcid(String(row?.orcid?.value || ''));
          }
        }
      }
    } catch {
      // Optional Wikidata enrichment failure is safe to ignore
    }

    return {
      name: cleanName,
      ...(affiliationHint ? { affiliationHint } : {}),
      ...(countryCodeHint ? { countryCodeHint } : {}),
      ...(orcid ? { orcid } : {}),
      source: 'wikipedia-exturl',
    };
  } catch {
    return null;
  }
}

function isValidScholarId(id?: string): boolean {
  if (!id) return false;
  const trimmed = id.trim();
  return /^[a-zA-Z0-9_-]{8,14}$/.test(trimmed) && !trimmed.includes(' ');
}

function isDerivedNameSlug(id?: string, queryName?: string): boolean {
  const cleanId = String(id || '').trim();
  if (!cleanId) return true;
  if (cleanId === 'scholar_query') return true;
  const cleanName = String(queryName || '').trim();
  if (!cleanName) return false;
  const slugA = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 12);
  const slugB = slugifyInstitution(cleanName).slice(0, 12);
  const lowerId = cleanId.toLowerCase();
  if (lowerId === slugA || lowerId === slugB) return true;
  // Also reject pure all-lowercase slugs when a multi-word queryName is supplied
  if (
    cleanName.includes(' ') &&
    /^[a-z0-9-]+$/.test(cleanId) &&
    !/aaaaj$/i.test(cleanId)
  ) {
    return true;
  }
  return false;
}

const ddgHtmlCache = new Map<string, { html: string; timestamp: number }>();
let ddgQueueChain: Promise<void> = Promise.resolve();
let ddgLastRequestAt = 0;
let ddgConsecutiveFailures = 0;
let ddgCircuitOpenUntil = 0;

async function fetchDuckDuckGoHtmlWithQueue(
  query: string,
  timeoutMs: number = 2400
): Promise<string | null> {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) return null;

  const cached = ddgHtmlCache.get(cleanQuery);
  if (cached && Date.now() - cached.timestamp < 1000 * 60 * 15) {
    return cached.html || null;
  }

  if (Date.now() < ddgCircuitOpenUntil) {
    return null;
  }

  let releaseSlot!: () => void;
  const prevSlot = ddgQueueChain;
  ddgQueueChain = new Promise<void>((resolve) => {
    releaseSlot = resolve;
  });

  await prevSlot;
  try {
    if (Date.now() < ddgCircuitOpenUntil) {
      return null;
    }

    const gapMs = Date.now() - ddgLastRequestAt;
    if (gapMs < 250) {
      await new Promise((r) => setTimeout(r, 250 - gapMs));
    }

    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(
      cleanQuery
    )}`;
    ddgLastRequestAt = Date.now();
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
          Accept: 'text/html,application/xhtml+xml',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 202 || res.status === 429 || !res.ok) {
        ddgConsecutiveFailures++;
        ddgCircuitOpenUntil = Date.now() + 90 * 1000;
        return null;
      }
      const html = await res.text();
      if (html && (html.includes('result__a') || html.length > 2500)) {
        ddgConsecutiveFailures = 0;
        ddgHtmlCache.set(cleanQuery, { html, timestamp: Date.now() });
        return html;
      }
      ddgConsecutiveFailures++;
      ddgCircuitOpenUntil = Date.now() + 90 * 1000;
      return null;
    } catch {
      ddgConsecutiveFailures++;
      ddgCircuitOpenUntil = Date.now() + 90 * 1000;
      return null;
    }
  } finally {
    releaseSlot();
  }
}

async function findCandidateScholarIdsViaDdg(
  researcherName: string,
  affiliationHint?: string
): Promise<string[]> {
  const clean = stripAcademicHonorifics(researcherName).trim();
  if (!clean || clean.length < 3) return [];
  const queries = buildYahooScholarSearchQueries(clean, affiliationHint).slice(
    0,
    2
  );
  const found: string[] = [];
  const seen = new Set<string>();

  for (const q of queries) {
    const html = await fetchDuckDuckGoHtmlWithQueue(q, 4200);
    if (!html) continue;
    const ids = extractCandidateScholarIdsFromSearchHtml(
      html,
      clean,
      affiliationHint,
      isStrictSameResearcherForAvatar
    );
    for (const id of ids) {
      if (!seen.has(id) && isValidScholarId(id)) {
        seen.add(id);
        found.push(id);
      }
    }
    if (found.length > 0) break;
  }

  return found;
}

async function resolveGoogleScholarCandidatesByName(
  researcherName: string,
  affiliationHint?: string
): Promise<string[]> {
  const clean = stripAcademicHonorifics(researcherName).trim();
  if (!clean || clean.length < 3) return [];

  const candidates: string[] = [];
  const seen = new Set<string>();
  const pushCandidate = (id: string | undefined | null) => {
    const trimmed = String(id || '').trim();
    if (trimmed && isValidScholarId(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      candidates.push(trimmed);
    }
  };

  // 1. Check runtime-discovered colleagues & cached profiles/digests/stores (affiliation-aware)
  const knownColleague = lookupColleagueAvatarMeta(clean, affiliationHint);
  if (knownColleague?.userId) {
    pushCandidate(knownColleague.userId);
  }

  const affLower = foldLatinExtendedAccents(affiliationHint || '').toLowerCase();
  const matchesAffilOpt = (affText?: string) =>
    !affLower ||
    (affText ? foldLatinExtendedAccents(affText).toLowerCase().includes(affLower) : false);

  const storeMatches: Array<{ id: string; score: number }> = [];
  for (const entry of profileCache.values()) {
    const prof = entry?.data?.profile;
    if (
      prof?.scholarUserId &&
      isValidScholarId(prof.scholarUserId) &&
      isSameResearcherName(prof.name, clean)
    ) {
      storeMatches.push({
        id: prof.scholarUserId,
        score: matchesAffilOpt(prof.affiliation || prof.homeUniversity) ? 20 : 10,
      });
    }
  }
  try {
    const social = getSocialStore();
    const [digests, registered, departments] = await Promise.all([
      social.listResearcherWorksDigests().catch(() => ({} as Record<string, any>)),
      social.listRegisteredResearchers().catch(() => []),
      getDepartmentStore().listDepartments().catch(() => []),
    ]);
    for (const d of Object.values(digests || {})) {
      if (
        d?.scholarUserId &&
        isValidScholarId(d.scholarUserId) &&
        isSameResearcherName(String(d.name || ''), clean)
      ) {
        storeMatches.push({
          id: String(d.scholarUserId).trim(),
          score: matchesAffilOpt(String(d.affiliation || '')) ? 19 : 9,
        });
      }
    }
    for (const u of registered || []) {
      if (
        u?.scholarUserId &&
        isValidScholarId(u.scholarUserId) &&
        isSameResearcherName(String(u.name || ''), clean)
      ) {
        storeMatches.push({
          id: String(u.scholarUserId).trim(),
          score: matchesAffilOpt(String(u.affiliation || '')) ? 18 : 8,
        });
      }
    }
    for (const dept of departments || []) {
      for (const fac of dept?.faculty || []) {
        if (
          fac?.scholarUserId &&
          isValidScholarId(fac.scholarUserId) &&
          isSameResearcherName(String(fac.name || ''), clean)
        ) {
          storeMatches.push({
            id: String(fac.scholarUserId).trim(),
            score: matchesAffilOpt(String(fac.affiliation || dept.universityName || '')) ? 17 : 7,
          });
        }
      }
    }
  } catch {
    // Ignore store lookup failures
  }
  for (const m of storeMatches.sort((a, b) => b.score - a.score)) {
    pushCandidate(m.id);
  }
  if (candidates.length > 0 && !affiliationHint) {
    return candidates;
  }

  // 2. Direct Google Scholar Author Search (`view_op=search_authors`), plus SerpAPI profile search when configured
  const authorQueryVariants: string[] = [clean];
  const foldedClean = foldLatinExtendedAccents(clean);
  if (foldedClean.toLowerCase() !== clean.toLowerCase()) {
    authorQueryVariants.push(foldedClean);
  }
  const noMidInitial = foldedClean.replace(/\s+[A-Za-z]\.?\s+/g, ' ').replace(/\s+/g, ' ').trim();
  if (noMidInitial !== foldedClean && noMidInitial.split(/\s+/).length >= 2) {
    authorQueryVariants.push(noMidInitial);
  }

  if (process.env.SERPAPI_API_KEY) {
    try {
      const serpProfUrl = `https://serpapi.com/search.json?engine=google_scholar_profiles&mauthors=${encodeURIComponent(
        clean
      )}&hl=en&api_key=${encodeURIComponent(process.env.SERPAPI_API_KEY.trim())}`;
      const sResp = await fetch(serpProfUrl, { signal: AbortSignal.timeout(4500) });
      if (sResp.ok) {
        const sJson = (await sResp.json()) as any;
        const profiles: any[] = Array.isArray(sJson?.profiles) ? sJson.profiles : [];
        for (const p of profiles) {
          if (p?.author_id && p?.name && isSameResearcherName(String(p.name), clean)) {
            pushCandidate(String(p.author_id));
          }
        }
        if (candidates.length > 0) return candidates;
      }
    } catch {
      // Fall through to HTML author search
    }
  }

  if (!scholarDirectController.isBlocked() || hasAnyHtmlProxyProvider()) {
    for (const qVariant of authorQueryVariants.slice(0, 2)) {
      const searchUrl = `https://scholar.google.com/citations?view_op=search_authors&hl=en&mauthors=${encodeURIComponent(
        qVariant
      )}`;
      const gsRes = await fetchScholarPageResult(searchUrl, true);
      if (gsRes.html) {
        const gsMatches = extractCandidateScholarIdsFromGsAuthorSearchHtml(
          gsRes.html,
          clean,
          affiliationHint,
          isSameResearcherName
        );
        for (const m of gsMatches) {
          pushCandidate(m.userId);
        }
        if (gsMatches.length > 0) break;
      }
      if (gsRes.status === 'rate_limited' && !hasAnyHtmlProxyProvider()) {
        break;
      }
    }
  }
  if (candidates.length > 0) return candidates;

  // 3. Wikidata P1960 lookup (search both exact and accent-folded variants, verify entity label)
  for (const wdQuery of authorQueryVariants.slice(0, 2)) {
    try {
      const searchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
        wdQuery
      )}&language=en&format=json&limit=6`;
      const searchRes = await fetch(searchUrl, {
        headers: {
          'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
        },
        signal: AbortSignal.timeout(2400),
      });
      if (searchRes.ok) {
        const searchData = (await searchRes.json()) as any;
        const entities: any[] = searchData?.search || [];
        for (const ent of entities) {
          const qid = ent?.id;
          const label = String(ent?.label || '').trim();
          if (!qid || (label && !isSameResearcherName(label, clean))) continue;
          const claimsUrl = `https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=${encodeURIComponent(
            qid
          )}&property=P1960&format=json`;
          const claimsRes = await fetch(claimsUrl, {
            headers: {
              'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
            },
            signal: AbortSignal.timeout(2000),
          }).catch(() => null);
          if (!claimsRes?.ok) continue;
          const claimsData = (await claimsRes.json()) as any;
          const scholarId =
            claimsData?.claims?.P1960?.[0]?.mainsnak?.datavalue?.value;
          if (typeof scholarId === 'string' && scholarId.trim().length >= 8) {
            pushCandidate(scholarId);
          }
        }
        if (candidates.length > 0) return candidates;
      }
    } catch {
      // Ignore Wikidata lookup timeout
    }
  }

  // 4. Wikipedia author page extlinks -> Google Scholar profile link
  try {
    const wpSearchRes = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        clean
      )}&srlimit=3&format=json`,
      {
        headers: { 'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)' },
        signal: AbortSignal.timeout(2200),
      }
    ).catch(() => null);
    if (wpSearchRes?.ok) {
      const wpJson = (await wpSearchRes.json()) as any;
      const hits: any[] = wpJson?.query?.search || [];
      const matchingPage = hits.find((h) => {
        const titleClean = String(h?.title || '').replace(/\s*\([^)]+\)\s*$/, '').trim();
        return Boolean(titleClean && isSameResearcherName(titleClean, clean));
      });
      if (matchingPage?.title) {
        const extRes = await fetch(
          `https://en.wikipedia.org/w/api.php?action=query&prop=extlinks&ellimit=50&titles=${encodeURIComponent(
            matchingPage.title
          )}&format=json`,
          {
            headers: { 'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)' },
            signal: AbortSignal.timeout(2200),
          }
        ).catch(() => null);
        if (extRes?.ok) {
          const extJson = (await extRes.json()) as any;
          const pages = Object.values(extJson?.query?.pages || {}) as any[];
          for (const pg of pages) {
            for (const link of pg?.extlinks || []) {
              const rawUrl = String(link?.url || link?.['*'] || '');
              if (rawUrl.includes('scholar.google.')) {
                const uMatch = rawUrl.match(/[?&]user=([a-zA-Z0-9_-]{8,16})/i);
                if (uMatch?.[1]) pushCandidate(uMatch[1]);
              }
            }
          }
          if (candidates.length > 0) return candidates;
        }
      }
    }
  } catch {
    // Ignore Wikipedia extlinks lookup failure
  }

  // 5. Discover verified Google Scholar user ID via serialized DuckDuckGo HTML search
  const ddgCandidates = await findCandidateScholarIdsViaDdg(
    clean,
    affiliationHint
  );
  for (const id of ddgCandidates) {
    pushCandidate(id);
  }
  if (candidates.length > 0) return candidates;

  // 6. Legacy Yahoo fallback
  const yQueries = buildYahooScholarSearchQueries(clean, affiliationHint);
  for (const yQuery of yQueries) {
    try {
      const yahooUrl = `https://search.yahoo.com/search?p=${encodeURIComponent(
        yQuery
      )}`;
      const yRes = await fetch(yahooUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(2200),
      });
      if (yRes.ok) {
        const html = await yRes.text();
        const extracted = extractCandidateScholarIdsFromSearchHtml(
          html,
          clean,
          affiliationHint,
          isSameResearcherName
        );
        for (const id of extracted) {
          pushCandidate(id);
        }
        if (candidates.length > 0) return candidates;
      }
    } catch {
      // Ignore web index lookup timeout
    }
  }

  return candidates;
}

async function resolveGoogleScholarIdByName(
  researcherName: string,
  affiliationHint?: string
): Promise<string | null> {
  const candidates = await resolveGoogleScholarCandidatesByName(
    researcherName,
    affiliationHint
  );
  return candidates[0] || null;
}

async function resolveScholarIdentityViaDdg(
  scholarId: string
): Promise<ResolvedScholarIdentity | null> {
  const cleanId = String(scholarId || '').trim();
  if (!isValidScholarId(cleanId)) return null;

  const queries = [
    `site:scholar.google.com "user=${cleanId}"`,
    `"user=${cleanId}" "Google Scholar"`,
  ];

  for (const q of queries) {
    const html = await fetchDuckDuckGoHtmlWithQueue(q, 4200);
    if (!html) continue;
    const extracted = extractScholarIdentityFromDdgHtml(html, cleanId);
    if (extracted?.name) return extracted;
  }
  return null;
}

async function resolveScholarIdentityViaYahoo(
  scholarId: string
): Promise<ResolvedScholarIdentity | null> {
  const cleanId = String(scholarId || '').trim();
  if (!isValidScholarId(cleanId)) return null;

  const queries = [
    `site:scholar.google.com "user=${cleanId}"`,
    `site:scholar.google.com "${cleanId}"`,
  ];

  for (const q of queries) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 3200);
      const res = await fetch(
        `https://search.yahoo.com/search?p=${encodeURIComponent(q)}`,
        {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          signal: controller.signal,
        }
      );
      clearTimeout(t);
      if (!res.ok) continue;
      const html = await res.text();
      const extracted = extractScholarIdentityFromYahooHtml(html, cleanId);
      if (extracted?.name) return extracted;
    } catch {
      // Ignore individual search timeout/network error
    }
  }
  return null;
}

async function resolveScholarIdentityViaOrcid(
  scholarId: string
): Promise<ResolvedScholarIdentity | null> {
  const cleanId = String(scholarId || '').trim();
  if (!isValidScholarId(cleanId)) return null;

  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 3300);
    const res = await fetch(
      `https://pub.orcid.org/v3.0/expanded-search/?q=${encodeURIComponent(
        `"${cleanId}"`
      )}&rows=3`,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'ScholarLens/1.0',
        },
        signal: controller.signal,
      }
    );
    clearTimeout(t);
    if (!res.ok) return null;
    const data: any = await res.json();
    const rows = Array.isArray(data?.['expanded-result'])
      ? data['expanded-result']
      : [];
    for (const row of rows) {
      const given = String(row?.['given-names'] || '').trim();
      const family = String(row?.['family-names'] || '').trim();
      const credit = String(row?.['credit-name'] || '').trim();
      const name = credit || [given, family].filter(Boolean).join(' ').trim();
      if (!name) continue;
      const inst = Array.isArray(row?.['institution-name'])
        ? String(row['institution-name'][0] || '').trim()
        : '';
      const orcid = extractEmbeddedOrcid(String(row?.['orcid-id'] || ''));
      return {
        name,
        ...(inst ? { affiliationHint: inst } : {}),
        ...(orcid ? { orcid } : {}),
        source: 'orcid-search',
      };
    }
  } catch {
    // Ignore ORCID timeout/network failure
  }
  return null;
}

let verifiedScholarCacheMap: Record<string, any> | null = null;
function getVerifiedScholarSnapshots(): Record<string, any> {
  if (verifiedScholarCacheMap !== null) return verifiedScholarCacheMap;
  try {
    const filePath = path.join(process.cwd(), 'src/data/verifiedScholarCache.json');
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        verifiedScholarCacheMap = parsed;
        return verifiedScholarCacheMap!;
      }
    }
  } catch {
    // Ignore corrupt or missing verified snapshot file
  }
  verifiedScholarCacheMap = {};
  return verifiedScholarCacheMap;
}

function getDepartmentFacultyRegisteredList(scholarId?: string): Array<{
  name?: string;
  scholarUserId?: string;
  affiliation?: string;
}> {
  try {
    const fac = scholarId ? getDepartmentStore().findFacultyByScholarId(scholarId) : null;
    if (fac) {
      return [
        {
          scholarUserId: scholarId,
          name: fac.name,
          affiliation: fac.affiliation || fac.universityName,
        },
      ];
    }
  } catch {
    // Department store unavailable during early bootstrap
  }
  return [];
}

async function resolveScholarIdentityByUserIdFallback(
  scholarId: string
): Promise<ResolvedScholarIdentity | null> {
  const cleanId = String(scholarId || '').trim();
  if (!isValidScholarId(cleanId)) return null;

  const verifiedSnapshot = getVerifiedScholarSnapshots();
  const deptFacultyRegs = getDepartmentFacultyRegisteredList(cleanId);

  // Check runtime colleague registry, verified snapshots, and registered department faculty in <1ms
  const fromBundledStores = lookupScholarIdentityInStores({
    scholarId: cleanId,
    colleagueList: scholarColleagueList,
    verifiedSnapshot,
    registeredUsers: deptFacultyRegs,
  });
  if (
    fromBundledStores?.name &&
    fromBundledStores?.affiliationHint &&
    fromBundledStores?.orcid
  ) {
    return fromBundledStores;
  }

  let registeredUsers: Array<{
    name?: string;
    scholarUserId?: string;
    affiliation?: string;
  }> = [...deptFacultyRegs];
  let digests: Record<string, any> = {};
  try {
    const store = getSocialStore();
    const [regs, digMap] = await Promise.all([
      store.listRegisteredResearchers().catch(() => []),
      store.listResearcherWorksDigests().catch(() => ({})),
    ]);
    registeredUsers = [...deptFacultyRegs, ...(regs as any[])];
    digests = digMap;
  } catch {
    // Social store unavailable; proceed with runtime stores and external resolvers
  }

  const fromCombinedStores = lookupScholarIdentityInStores({
    scholarId: cleanId,
    colleagueList: scholarColleagueList,
    verifiedSnapshot,
    digests,
    registeredUsers,
  });
  if (
    fromCombinedStores?.name &&
    fromCombinedStores?.affiliationHint &&
    fromCombinedStores?.orcid
  ) {
    return fromCombinedStores;
  }

  const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T | null> =>
    Promise.race([
      p.catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
    ]);

  const needSlowWebLookup = !(
    fromCombinedStores?.name && fromCombinedStores?.affiliationHint
  );
  const fastPromise = Promise.all([
    withTimeout(resolveScholarIdViaWikidata(cleanId), 3800),
    withTimeout(resolveScholarIdViaWikipedia(cleanId), 3800),
    withTimeout(resolveScholarIdentityViaOrcid(cleanId), 3500),
  ]);
  const slowPromise = needSlowWebLookup
    ? Promise.all([
        withTimeout(resolveScholarIdentityViaDdg(cleanId), 2600),
        withTimeout(resolveScholarIdentityViaYahoo(cleanId), 2600),
      ])
    : Promise.resolve([null, null] as [null, null]);

  const [wikidataHit, wikipediaHit, orcidHit] = await fastPromise;
  const fastHits = [wikidataHit, wikipediaHit, orcidHit].filter(
    (x): x is ResolvedScholarIdentity => Boolean(x?.name)
  );
  // Return immediately when structured registries already provide both name and affiliation (or give slow scrapers max 900ms)
  const slowSettled =
    !needSlowWebLookup || fastHits.some((x) => Boolean(x.affiliationHint))
      ? ([null, null] as [null, null])
      : await Promise.race([
          slowPromise,
          new Promise<[null, null]>((resolve) =>
            setTimeout(
              () => resolve([null, null]),
              fastHits.length > 0 ? 700 : 2700
            )
          ),
        ]);
  const [ddgHit, yahooHit] = slowSettled;

  const externalHits = [
    wikidataHit,
    wikipediaHit,
    ddgHit,
    orcidHit,
    yahooHit,
  ].filter((x): x is ResolvedScholarIdentity => Boolean(x?.name));

  const externalOrcid = externalHits.find((x) => Boolean(x.orcid))?.orcid;
  const externalCc = externalHits.find((x) => Boolean(x.countryCodeHint))?.countryCodeHint;

  // Prefer external hit that supplies an affiliationHint if combinedStores lacked one
  const externalWithAffil = externalHits.find((x) => Boolean(x.affiliationHint));
  if (externalWithAffil) {
    return {
      ...externalWithAffil,
      name: fromCombinedStores?.name || externalWithAffil.name,
      ...((fromCombinedStores?.orcid || externalOrcid)
        ? { orcid: fromCombinedStores?.orcid || externalOrcid }
        : {}),
      ...((fromCombinedStores?.countryCodeHint || externalCc)
        ? { countryCodeHint: fromCombinedStores?.countryCodeHint || externalCc }
        : {}),
    };
  }
  if (fromCombinedStores?.name) {
    return {
      ...fromCombinedStores,
      ...((fromCombinedStores.orcid || externalOrcid)
        ? { orcid: fromCombinedStores.orcid || externalOrcid }
        : {}),
      ...((fromCombinedStores.countryCodeHint || externalCc)
        ? { countryCodeHint: fromCombinedStores.countryCodeHint || externalCc }
        : {}),
    };
  }
  if (externalHits[0]) {
    return {
      ...externalHits[0],
      ...(externalOrcid && !externalHits[0].orcid ? { orcid: externalOrcid } : {}),
    };
  }

  return null;
}

export async function buildLiveResearcherProfile(
  userIdInput: string,
  queryNameInput: string,
  options?: {
    strictScholarForId?: boolean;
    skipAvatarFetch?: boolean;
    onScholarStatus?: (status: ScholarPageFetchStatus, retryAfterSeconds?: number) => void;
    facultyHint?: {
      name?: string;
      affiliation?: string;
      country?: string;
    };
  }
): Promise<{ profile: ResearcherProfile; source: string } | null> {
  const cleanQueryNameInput = String(queryNameInput || '').trim();
  const effectiveQueryName =
    cleanQueryNameInput &&
    cleanQueryNameInput !== String(userIdInput || '').trim() &&
    !isValidScholarId(cleanQueryNameInput)
      ? cleanQueryNameInput
      : '';

  let effectiveUserId = isDerivedNameSlug(userIdInput, effectiveQueryName)
    ? ''
    : String(userIdInput || '').trim();

  let resolvedCandidates: string[] = [];
  // If the user searched by researcher name without a genuine Scholar ID, resolve ranked candidate IDs
  if (effectiveQueryName && !isValidScholarId(effectiveUserId)) {
    resolvedCandidates = await resolveGoogleScholarCandidatesByName(
      effectiveQueryName
    );
    if (resolvedCandidates.length > 0) {
      effectiveUserId = resolvedCandidates[0];
    }
  }

  // Gather live runtime store digests/colleagues/snapshots/department faculty equally for any Scholar ID
  const bundledMirrorDigests = getSocialStore().getMirrorWorksDigests();
  const verifiedSnapshot = getVerifiedScholarSnapshots();
  const deptFacultyRegs = isValidScholarId(effectiveUserId)
    ? getDepartmentFacultyRegisteredList(effectiveUserId)
    : [];
  const hintName = String(options?.facultyHint?.name || '').trim();
  const hintAffil = String(options?.facultyHint?.affiliation || '').trim();
  const combinedFacultyRegs =
    isValidScholarId(effectiveUserId) && (hintName || hintAffil)
      ? [
          ...deptFacultyRegs,
          {
            scholarUserId: effectiveUserId,
            name: hintName || undefined,
            affiliation: hintAffil || undefined,
          },
        ]
      : deptFacultyRegs;
  const fastStoreIdentity =
    !effectiveQueryName && isValidScholarId(effectiveUserId)
      ? lookupScholarIdentityInStores({
          scholarId: effectiveUserId,
          colleagueList: scholarColleagueList,
          verifiedSnapshot,
          digests: bundledMirrorDigests,
          registeredUsers: combinedFacultyRegs,
        })
      : null;

  const fastStoreEvidence: ScholarWorkEvidence =
    !effectiveQueryName && isValidScholarId(effectiveUserId)
      ? lookupScholarWorkEvidenceInStores({
          scholarId: effectiveUserId,
          colleagueList: scholarColleagueList,
          verifiedSnapshot,
          digests: bundledMirrorDigests,
          registeredUsers: combinedFacultyRegs,
        })
      : { knownWorkTitles: [], knownCollaboratorNames: [] };

  // Run fast external fallback identity in parallel with GS scraping whenever stores lack affiliation or ORCID
  const needParallelFallback =
    !effectiveQueryName &&
    isValidScholarId(effectiveUserId) &&
    (!fastStoreIdentity?.name ||
      !fastStoreIdentity?.affiliationHint ||
      !fastStoreIdentity?.orcid);
  const parallelFallbackPromise = needParallelFallback
    ? resolveScholarIdentityByUserIdFallback(effectiveUserId).catch(() => null)
    : Promise.resolve(null);

  const directScholarState: { status: ScholarPageFetchStatus } = { status: 'error' };
  let partialScraped: ScrapedScholarProfile | null = null;
  let scraped = effectiveUserId
    ? await Promise.race([
        scrapeGoogleScholarFullProfile(
          effectiveUserId,
          (status, retryAfter) => {
            directScholarState.status = status;
            options?.onScholarStatus?.(status, retryAfter);
          },
          (partial) => {
            partialScraped = partial;
          },
          { skipAvatarFetch: options?.skipAvatarFetch }
        ),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 48000)),
      ])
    : null;
  if (!scraped && partialScraped) {
    scraped = partialScraped;
  }

  if (scraped && effectiveQueryName && !isSameResearcherName(scraped.name, effectiveQueryName)) {
    scraped = null;
  }

  // If primary name-resolved candidate failed or mismatched name, try secondary candidate IDs
  if (!scraped && effectiveQueryName && resolvedCandidates.length > 1) {
    for (const altId of resolvedCandidates.slice(1, 3)) {
      if (directScholarState.status === 'rate_limited' && !hasAnyScholarApiProvider()) {
        break;
      }
      let altPartial: ScrapedScholarProfile | null = null;
      const altScraped = await Promise.race([
        scrapeGoogleScholarFullProfile(
          altId,
          (status, retryAfter) => {
            directScholarState.status = status;
            options?.onScholarStatus?.(status, retryAfter);
          },
          (p) => {
            altPartial = p;
          }
        ),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 20000)),
      ]);
      const chosenAlt = altScraped || altPartial;
      if (chosenAlt && isSameResearcherName(chosenAlt.name, effectiveQueryName)) {
        scraped = chosenAlt;
        effectiveUserId = altId;
        break;
      }
    }
  }

  // Only short-circuit immediately on a genuine HTTP 404 from Google Scholar.
  // During temporary 429 rate limits, allow fallback resolution so users still get a working profile
  // (marked STALE with short expiry so the next visit upgrades to live Google Scholar once unblocked).
  if (
    !scraped &&
    options?.strictScholarForId &&
    isValidScholarId(effectiveUserId) &&
    directScholarState.status === 'not_found'
  ) {
    return null;
  }

  // If direct userIdInput failed and looks like a typed name (not a Scholar ID), try resolving via Wikidata P1960 / web index
  if (
    !scraped &&
    !effectiveQueryName &&
    effectiveUserId &&
    !isValidScholarId(effectiveUserId)
  ) {
    const byNameId = await resolveGoogleScholarIdByName(effectiveUserId);
    if (byNameId && byNameId !== effectiveUserId) {
      effectiveUserId = byNameId;
      scraped = await scrapeGoogleScholarFullProfile(
        effectiveUserId,
        options?.onScholarStatus,
        undefined,
        { skipAvatarFetch: options?.skipAvatarFetch }
      );
    }
  }

  let fallbackIdentity: ResolvedScholarIdentity | null = fastStoreIdentity;
  if (
    !scraped &&
    !effectiveQueryName &&
    effectiveUserId &&
    (!fallbackIdentity?.name ||
      !fallbackIdentity?.affiliationHint ||
      !fallbackIdentity?.orcid)
  ) {
    const enrichedFallback = needParallelFallback
      ? await parallelFallbackPromise
      : await resolveScholarIdentityByUserIdFallback(effectiveUserId);
    if (enrichedFallback) {
      fallbackIdentity = {
        name: fallbackIdentity?.name || enrichedFallback.name,
        affiliationHint:
          fallbackIdentity?.affiliationHint || enrichedFallback.affiliationHint,
        countryCodeHint:
          fallbackIdentity?.countryCodeHint || enrichedFallback.countryCodeHint,
        ...((fallbackIdentity?.orcid || enrichedFallback.orcid)
          ? { orcid: fallbackIdentity?.orcid || enrichedFallback.orcid }
          : {}),
        source: enrichedFallback.affiliationHint
          ? enrichedFallback.source
          : fallbackIdentity?.source || enrichedFallback.source,
      };
    }
  }

  // Never query OpenAlex with a raw Google Scholar userId when no researcher name could be resolved
  const resolvedCandidateName =
    (scraped && (!effectiveQueryName || isSameResearcherName(scraped.name, effectiveQueryName))
      ? scraped.name
      : '') ||
    effectiveQueryName ||
    (fallbackIdentity?.name && (!effectiveQueryName || isSameResearcherName(fallbackIdentity.name, effectiveQueryName))
      ? fallbackIdentity.name
      : '') ||
    '';
  const targetName =
    resolvedCandidateName ||
    (!isValidScholarId(effectiveUserId) ||
    /^[a-z]{6,14}$/.test(effectiveUserId)
      ? effectiveUserId
      : '');
  if (!targetName) return null;

  const cleanScholarId =
    (scraped?.userId && (!effectiveQueryName || isSameResearcherName(scraped.name, effectiveQueryName))
      ? scraped.userId
      : '') ||
    (isValidScholarId(effectiveUserId) ? effectiveUserId : '') ||
    (isValidScholarId(userIdInput) && !effectiveQueryName ? userIdInput : '') ||
    slugifyInstitution(targetName).slice(0, 12);

  let orcidHint =
    extractEmbeddedOrcid(scraped?.name || '') ||
    extractEmbeddedOrcid(effectiveQueryName) ||
    fallbackIdentity?.orcid ||
    extractEmbeddedOrcid(fallbackIdentity?.name || '') ||
    '';

  const earlyStoreDigest =
    bundledMirrorDigests[cleanScholarId] ||
    (cleanScholarId
      ? (bundledMirrorDigests as any)[`scholar-${cleanScholarId}`]
      : undefined);
  const earlyVerifiedSnap = cleanScholarId
    ? verifiedSnapshot[cleanScholarId]?.profile ||
      verifiedSnapshot[cleanScholarId]
    : undefined;
  const isDirectNameOrcid = Boolean(
    extractEmbeddedOrcid(scraped?.name || '') ||
      extractEmbeddedOrcid(effectiveQueryName)
  );
  const refKnownWorksCount =
    (scraped && scraped.publications.length > 0
      ? scraped.publications.length
      : 0) ||
    Number(earlyVerifiedSnap?.publications?.length || 0) ||
    Number(earlyStoreDigest?.publicationCount || 0) ||
    fastStoreEvidence.knownWorkTitles.length;
  const refKnownCitations =
    scraped?.officialMetrics &&
    typeof scraped.officialMetrics.totalCitations === 'number'
      ? scraped.officialMetrics.totalCitations
      : earlyVerifiedSnap?.officialMetrics &&
        typeof earlyVerifiedSnap.officialMetrics.totalCitations === 'number'
      ? earlyVerifiedSnap.officialMetrics.totalCitations
      : earlyStoreDigest && typeof earlyStoreDigest.totalCitations === 'number'
      ? earlyStoreDigest.totalCitations
      : -1;
  const refKnownI10 =
    scraped?.officialMetrics &&
    typeof scraped.officialMetrics.i10Index === 'number'
      ? scraped.officialMetrics.i10Index
      : earlyVerifiedSnap?.officialMetrics &&
        typeof earlyVerifiedSnap.officialMetrics.i10Index === 'number'
      ? earlyVerifiedSnap.officialMetrics.i10Index
      : earlyStoreDigest &&
        typeof (earlyStoreDigest as any).i10Index === 'number'
      ? (earlyStoreDigest as any).i10Index
      : -1;

  // Pre-resolve the verified email domain via ROR so its official institution name aids OpenAlex author disambiguation and home institution mapping
  const domainResolvedHome = await resolveInstitutionByVerifiedDomain(
    scraped?.verifiedDomain
  );

  const rawAffilHintText = `${scraped?.affiliation || ''} ${fallbackIdentity?.affiliationHint || ''} ${domainResolvedHome?.universityName || ''}`.trim();
  const explicitAffilCountryHint = inferCountryCodeFromAffiliationString(
    scraped?.affiliation || ''
  );
  const domainCountryHint =
    domainResolvedHome?.countryCode ||
    inferCountryCodeFromEmailDomain(scraped?.verifiedDomain);
  const effectiveCountryHint =
    explicitAffilCountryHint ||
    domainCountryHint ||
    fallbackIdentity?.countryCodeHint ||
    fastStoreEvidence.countryCodeHint ||
    inferCountryCodeFromAffiliationString(rawAffilHintText) ||
    undefined;

  // 1. Find matching OpenAlex author records for targetName (stripping Dr./Prof. honorifics so OpenAlex search succeeds)
  const openAlexAuthorIds: string[] = [];
  let primaryOpenAlexAuthor: any = null;
  let bestOaCandidateScore = -1;
  let bestAffilMatches = 0;
  let affilMatchedCandidateCount = 0;
  let weakFallbackAuthor: any = null;
  let weakFallbackId = '';
  let weakFallbackScore = -1;
  let weakFallbackCountryMatched = false;
  let openAlexCandidateCount = 0;
  let lockedByOrcid = false;
  const cleanSearchName = stripAcademicHonorifics(targetName) || targetName;
  const affilTokens = extractAffiliationKeywords(rawAffilHintText);
  const hasAnyDisambigSignal = Boolean(
    (scraped && scraped.publications.length > 0) ||
      orcidHint ||
      affilTokens.length > 0 ||
      effectiveCountryHint ||
      fastStoreEvidence.knownWorkTitles.length > 0
  );

  try {
    // 1a. If we have an authoritative ORCID (from GS name, Wikidata P496, ORCID search, or snapshot), look it up directly first
    if (orcidHint) {
      let orcidAuthor = await fetchOpenAlexJson(
        `https://api.openalex.org/authors/https://orcid.org/${orcidHint}`,
        4000
      );
      if (!orcidAuthor?.id) {
        const orcidSearch = await fetchOpenAlexJson(
          `https://api.openalex.org/authors?filter=orcid:${encodeURIComponent(
            orcidHint
          )}`,
          4000
        );
        orcidAuthor = orcidSearch?.results?.[0] || null;
      }
      const orcidCandidateNames = [
        String(orcidAuthor?.display_name || ''),
        ...(Array.isArray(orcidAuthor?.display_name_alternatives)
          ? orcidAuthor.display_name_alternatives.map((x: any) => String(x || ''))
          : []),
      ].filter(Boolean);
      const cleanTokensForHyphen = cleanSearchName
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .split(/[\s\u2010-\u2015-]+/)
        .filter((t) => t.length >= 2);
      const oaDispNormTokens = String(orcidAuthor?.display_name || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .split(/[\s\u2010-\u2015-]+/)
        .filter((t) => t.length >= 2);
      const matchesByHyphenToken =
        cleanTokensForHyphen.length >= 2 &&
        cleanTokensForHyphen.every((t) => oaDispNormTokens.includes(t));
      let orcidVerifiedAgainstProfile = true;
      if (
        orcidAuthor?.id &&
        !isDirectNameOrcid &&
        affilTokens.length > 0 &&
        refKnownWorksCount > 0
      ) {
        const oaCandidateCheck = scoreOpenAlexAuthorCandidate(
          orcidAuthor,
          cleanSearchName || targetName,
          affilTokens,
          effectiveCountryHint,
          isSameResearcherName
        );
        const oaAffHits = oaCandidateCheck?.affilMatches || 0;
        const oaAuthorWorksCount = Number(orcidAuthor.works_count || 0);
        const oaAuthorCitedCount = Number(orcidAuthor.cited_by_count || 0);
        const oaAuthorI10 = Number(orcidAuthor.summary_stats?.i10_index || 0);
        const hasMassInflation =
          oaAffHits === 0 &&
          (oaAuthorWorksCount > Math.max(refKnownWorksCount * 5, 25) ||
            (refKnownI10 >= 0 &&
              oaAuthorI10 > Math.max(refKnownWorksCount + 3, refKnownI10 * 3 + 3)) ||
            (refKnownCitations >= 0 &&
              oaAuthorCitedCount > Math.max(refKnownCitations * 8, 120) &&
              oaAuthorWorksCount > Math.max(refKnownWorksCount * 3, 12)));

        if (hasMassInflation) {
          orcidVerifiedAgainstProfile = false;
          orcidHint = '';
        } else if (
          oaAffHits === 0 &&
          oaAuthorWorksCount > Math.max(refKnownWorksCount * 3, 12)
        ) {
          const shortVerifyId = String(orcidAuthor.id)
            .replace('https://openalex.org/', '')
            .trim();
          const verifyWorksData = shortVerifyId
            ? await fetchOpenAlexJson(
                `https://api.openalex.org/works?filter=author.id:${encodeURIComponent(
                  shortVerifyId
                )}&per-page=50&select=id,title,display_name,publication_year&mailto=research@scholarlens.org`,
                3500
              )
            : null;
          const verifyWorksList: any[] = Array.isArray(verifyWorksData?.results)
            ? verifyWorksData.results
            : [];
          const refTitles =
            scraped && scraped.publications.length > 0
              ? scraped.publications.map((p) => ({ title: p.title, year: p.year }))
              : fastStoreEvidence.knownWorkTitles.map((t) => ({ title: t, year: undefined }));
          const hasTitleOverlap = refTitles.some((rt) =>
            Boolean(matchGsTitleToOpenAlexWork(rt.title, verifyWorksList, rt.year))
          );
          if (!hasTitleOverlap) {
            orcidVerifiedAgainstProfile = false;
            orcidHint = '';
          }
        }
      }

      if (
        orcidAuthor?.id &&
        orcidVerifiedAgainstProfile &&
        (!cleanSearchName ||
          matchesByHyphenToken ||
          orcidCandidateNames.some((nm) =>
            isSameResearcherName(nm, cleanSearchName)
          ))
      ) {
        const shortId = String(orcidAuthor.id)
          .replace('https://openalex.org/', '')
          .trim();
        if (shortId) {
          primaryOpenAlexAuthor = orcidAuthor;
          openAlexAuthorIds.push(shortId);
          bestOaCandidateScore = 1000;
          bestAffilMatches = Math.max(1, affilTokens.length);
          affilMatchedCandidateCount = 1;
          lockedByOrcid = true;

          // Also check 0-credit /autocomplete/authors to merge split OpenAlex author records sharing the same ORCID or matching affiliation
          const autoSplitData = await fetchOpenAlexJson(
            `https://api.openalex.org/autocomplete/authors?q=${encodeURIComponent(
              cleanSearchName
            )}`,
            2600
          );
          const autoSplitItems: any[] = Array.isArray(autoSplitData?.results)
            ? autoSplitData.results
            : [];
          for (const item of autoSplitItems) {
            if (openAlexAuthorIds.length >= 4) break;
            const candId = String(item?.id || '')
              .replace('https://openalex.org/', '')
              .trim();
            if (!candId || openAlexAuthorIds.includes(candId)) continue;
            const itemName = String(item?.display_name || '').trim();
            if (itemName && !isSameResearcherName(itemName, cleanSearchName)) {
              continue;
            }
            const extOrcid = extractEmbeddedOrcid(String(item?.external_id || ''));
            if (extOrcid && extOrcid === orcidHint) {
              openAlexAuthorIds.push(candId);
              continue;
            }
            if (!extOrcid && affilTokens.length > 0) {
              const hintRaw = String(item?.hint || '').trim();
              if (
                hintRaw &&
                doesInstitutionTextStrictlyMatchKeywords(hintRaw, affilTokens)
              ) {
                const splitFull = await fetchOpenAlexJson(
                  `https://api.openalex.org/authors/${candId}`,
                  2600
                );
                const splitOrcid = extractEmbeddedOrcid(
                  String(splitFull?.orcid || '')
                );
                const splitLki: any[] = Array.isArray(
                  splitFull?.last_known_institutions
                )
                  ? splitFull.last_known_institutions
                  : [];
                const splitAffs: any[] = Array.isArray(splitFull?.affiliations)
                  ? splitFull.affiliations.map((af: any) => af?.institution).filter(Boolean)
                  : [];
                const splitAffilMatches = [...splitLki, ...splitAffs].some((inst: any) =>
                  doesInstitutionTextStrictlyMatchKeywords(
                    String(inst?.display_name || ''),
                    affilTokens
                  )
                );
                if (
                  splitFull?.id &&
                  (splitOrcid
                    ? splitOrcid === orcidHint
                    : splitAffilMatches)
                ) {
                  openAlexAuthorIds.push(candId);
                }
              }
            }
          }
        }
      }
    }

    let authorData = lockedByOrcid
      ? null
      : await fetchOpenAlexJson(
          `https://api.openalex.org/authors?search=${encodeURIComponent(
            cleanSearchName
          )}&per-page=50`,
          5500
        );
    const suffixStrippedName = cleanSearchName
      .replace(/,?\s+\b(?:jr\.?|sr\.?|ii|iii|iv|phd|m\.?d\.?)\b\.?$/gi, '')
      .trim();
    if (
      !lockedByOrcid &&
      (!Array.isArray(authorData?.results) ||
        authorData.results.length === 0) &&
      suffixStrippedName &&
      suffixStrippedName !== cleanSearchName
    ) {
      authorData = await fetchOpenAlexJson(
        `https://api.openalex.org/authors?search=${encodeURIComponent(
          suffixStrippedName
        )}&per-page=50&mailto=research@scholarlens.org`,
        5500
      );
    }

    const rawResults: any[] = Array.isArray(authorData?.results)
      ? [...authorData.results]
      : [];

    const scoreCandidateList = (candList: any[]) =>
      candList
        .map((a) =>
          scoreOpenAlexAuthorCandidate(
            a,
            cleanSearchName,
            affilTokens,
            effectiveCountryHint,
            isSameResearcherName
          )
        )
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
        .sort((x, y) => y.score - x.score || y.worksCount - x.worksCount);

    let scoredCandidates = lockedByOrcid ? [] : scoreCandidateList(rawResults);

    // Expand compacted uppercase initial prefixes ("MM Naushad Ali" -> "M M Naushad Ali") if primary search missed or hit only tiny stubs
    const spacedInitialQuery = cleanSearchName
      .replace(/\b([A-Z]{2,3})\b/g, (m) =>
        /^(?:II|III|IV|VI|MD)$/i.test(m) ? m : m.split('').join(' ')
      )
      .replace(/\s+/g, ' ')
      .trim();
    if (
      !lockedByOrcid &&
      spacedInitialQuery &&
      spacedInitialQuery !== cleanSearchName &&
      (scoredCandidates.length === 0 ||
        !scoredCandidates[0]?.author?.orcid ||
        (scoredCandidates[0]?.worksCount || 0) <= 15 ||
        (affilTokens.length > 0 && !scoredCandidates.some((c) => c.affilMatches > 0)))
    ) {
      const spacedData = await fetchOpenAlexJson(
        `https://api.openalex.org/authors?search=${encodeURIComponent(
          spacedInitialQuery
        )}&per-page=50&mailto=research@scholarlens.org`,
        4500
      );
      const seenAuthorIds = new Set(
        rawResults.map((r) => String(r?.id || '')).filter(Boolean)
      );
      for (const rec of Array.isArray(spacedData?.results)
        ? spacedData.results
        : []) {
        const rid = String(rec?.id || '');
        if (rid && !seenAuthorIds.has(rid)) {
          seenAuthorIds.add(rid);
          rawResults.push(rec);
        }
      }
      scoredCandidates = scoreCandidateList(rawResults);
    }

    // When a common-name researcher isn't in the global top-50 by works_count, query OpenAlex scoped by country and/or resolved institution
    if (
      !lockedByOrcid &&
      (affilTokens.length > 0 || effectiveCountryHint) &&
      !scoredCandidates.some((c) => c.affilMatches > 0)
    ) {
      const seenAuthorIds = new Set(
        rawResults.map((r) => String(r?.id || '')).filter(Boolean)
      );
      const scopedLookups: Promise<any[]>[] = [];
      if (effectiveCountryHint) {
        scopedLookups.push(
          fetchOpenAlexJson(
            `https://api.openalex.org/authors?search=${encodeURIComponent(
              cleanSearchName
            )}&filter=affiliations.institution.country_code:${encodeURIComponent(
              effectiveCountryHint
            )}&per-page=25&mailto=research@scholarlens.org`,
            4500
          )
            .then((d) => (Array.isArray(d?.results) ? d.results : []))
            .catch(() => [])
        );
      }
      const primaryInstQuery = String(
        scraped?.affiliation ||
          fallbackIdentity?.affiliationHint ||
          domainResolvedHome?.universityName ||
          ''
      ).trim();
      if (primaryInstQuery && affilTokens.length > 0) {
        scopedLookups.push(
          (async () => {
            try {
              const instSearch = await fetchOpenAlexJson(
                `https://api.openalex.org/institutions?search=${encodeURIComponent(
                  primaryInstQuery
                )}&per-page=3&select=id,display_name,country_code&mailto=research@scholarlens.org`,
                3500
              );
              const matchedInst = (instSearch?.results || []).find((ins: any) =>
                doesInstitutionTextStrictlyMatchKeywords(
                  String(ins?.display_name || ''),
                  affilTokens
                )
              );
              const instShortId = String(matchedInst?.id || '')
                .replace('https://openalex.org/', '')
                .trim();
              if (!instShortId) return [];
              const scopedAuth = await fetchOpenAlexJson(
                `https://api.openalex.org/authors?search=${encodeURIComponent(
                  cleanSearchName
                )}&filter=affiliations.institution.id:${encodeURIComponent(
                  instShortId
                )}&per-page=25&mailto=research@scholarlens.org`,
                4000
              );
              return Array.isArray(scopedAuth?.results) ? scopedAuth.results : [];
            } catch {
              return [];
            }
          })()
        );
      }
      const scopedBatches = await Promise.all(scopedLookups);
      for (const batch of scopedBatches) {
        for (const rec of batch) {
          const rid = String(rec?.id || '');
          if (rid && !seenAuthorIds.has(rid)) {
            seenAuthorIds.add(rid);
            rawResults.push(rec);
          }
        }
      }
      scoredCandidates = scoreCandidateList(rawResults);
    }

    openAlexCandidateCount =
      scoredCandidates.length > 0 ? scoredCandidates.length : rawResults.length;

    if (scoredCandidates.length > 0) {
      const top = scoredCandidates[0];
      bestAffilMatches = top.affilMatches;
      affilMatchedCandidateCount = scoredCandidates.filter(
        (c) => c.affilMatches > 0
      ).length;
      weakFallbackAuthor = top.author;
      weakFallbackId = top.id;
      weakFallbackScore = top.score;
      weakFallbackCountryMatched = top.countryMatches > 0;

      // Only lock author IDs upfront when disambiguation evidence confirms the author (never pick an unconstrained homonym out of many candidates)
      if (
        (affilTokens.length === 0 && (hasAnyDisambigSignal || scoredCandidates.length <= 2)) ||
        top.affilMatches > 0
      ) {
        primaryOpenAlexAuthor = top.author;
        bestOaCandidateScore = top.score;
        openAlexAuthorIds.push(top.id);
        const primaryOrcid = normalizeOrcidUrl(top.author?.orcid);
        for (const sc of scoredCandidates.slice(1)) {
          if (openAlexAuthorIds.length >= 4) break;
          if (areOrcidsConflicting(primaryOrcid, sc.author?.orcid)) continue;
          const scOrcid = normalizeOrcidUrl(sc.author?.orcid);
          const sameExactOrcid = Boolean(primaryOrcid && scOrcid && primaryOrcid === scOrcid);
          // Only merge additional author IDs upfront when confirmed by exact ORCID or shared affiliation (never merge unconstrained homonyms)
          if (sameExactOrcid || (affilTokens.length > 0 && sc.affilMatches > 0)) {
            if (!openAlexAuthorIds.includes(sc.id)) {
              openAlexAuthorIds.push(sc.id);
            }
          }
        }
      }
    } else if (
      rawResults[0] &&
      affilTokens.length === 0 &&
      (hasAnyDisambigSignal || rawResults.length <= 2)
    ) {
      weakFallbackAuthor = rawResults[0];
      weakFallbackId = String(rawResults[0].id || '')
        .replace('https://openalex.org/', '')
        .trim();
      if (weakFallbackId) {
        primaryOpenAlexAuthor = weakFallbackAuthor;
        openAlexAuthorIds.push(weakFallbackId);
      }
    }
  } catch {
    // Continue with scraped Scholar data if OpenAlex author lookup times out
  }

  // Disambiguate via publication titles + collaborators (handles both GS scraped works and verified store co-authored works, as well as same-university homonyms)
  const disambigCandidateTitles =
    scraped && scraped.publications.length > 0
      ? pickDisambiguationTitles(scraped.publications, 4)
      : fastStoreEvidence.knownWorkTitles.slice(0, 4);

  if (
    disambigCandidateTitles.length > 0 &&
    (openAlexAuthorIds.length === 0 ||
      !primaryOpenAlexAuthor ||
      bestOaCandidateScore < 40 ||
      (affilTokens.length > 0 && bestAffilMatches === 0) ||
      affilMatchedCandidateCount > 1)
  ) {
    try {
      const worksByTitle = await Promise.all(
        disambigCandidateTitles.map(async (title) => {
          const wSearch = await fetchOpenAlexJson(
            `https://api.openalex.org/works?search=${encodeURIComponent(
              title
            )}&per-page=5&select=id,title,display_name,publication_year,authorships&mailto=research@scholarlens.org`,
            4200
          );
          return {
            title,
            works: Array.isArray(wSearch?.results) ? wSearch.results : [],
          };
        })
      );

      const rankedFromWorks = rankOpenAlexAuthorsFromWorks(
        worksByTitle,
        cleanSearchName,
        affilTokens,
        effectiveCountryHint,
        isSameResearcherName,
        matchGsTitleToOpenAlexWork,
        fastStoreEvidence.knownCollaboratorNames
      );

      if (rankedFromWorks.length > 0) {
        const topRanked = rankedFromWorks[0];
        const topRankedOrcid = topRanked.orcid;
        let verifiedIds = [
          topRanked.id,
          ...rankedFromWorks
            .slice(1)
            .filter(
              (r) =>
                !areOrcidsConflicting(topRankedOrcid, r.orcid) &&
                (r.affilHits > 0 || r.titleHits >= 2 || r.collaboratorHits > 0)
            )
            .slice(0, 4)
            .map((r) => r.id),
        ];

        const batchAuthors = await fetchOpenAlexJson(
          `https://api.openalex.org/authors?filter=openalex:${encodeURIComponent(
            verifiedIds.join('|')
          )}&per-page=10&mailto=research@scholarlens.org`,
          3800
        );
        const batchResults: any[] = Array.isArray(batchAuthors?.results)
          ? batchAuthors.results
          : [];
        if (batchResults.length > 0) {
          const rankById = new Map(rankedFromWorks.map((r) => [r.id, r]));
          const nonConflictingBatch = batchResults.filter((cand) => {
            if (!cand?.id) return false;
            return !areOrcidsConflicting(topRankedOrcid, cand?.orcid);
          });
          const hasAffilEvidence = (cand: any): number => {
            const cId = String(cand?.id || '')
              .replace('https://openalex.org/', '')
              .trim();
            if ((rankById.get(cId)?.affilHits || 0) > 0) return 1;
            const lki: any[] = Array.isArray(cand?.last_known_institutions)
              ? cand.last_known_institutions
              : [];
            return lki.some((inst) =>
              doesInstitutionTextStrictlyMatchKeywords(
                String(inst?.display_name || ''),
                affilTokens
              )
            )
              ? 1
              : 0;
          };
          const isUninflatedVsRef = (cand: any): number => {
            if (hasAffilEvidence(cand) > 0 || refKnownWorksCount <= 0) return 1;
            const w = Number(cand?.works_count || 0);
            const i = Number(cand?.summary_stats?.i10_index || 0);
            if (w > Math.max(refKnownWorksCount * 5, 25)) return 0;
            if (
              refKnownI10 >= 0 &&
              i > Math.max(refKnownWorksCount + 3, refKnownI10 * 3 + 3)
            ) {
              return 0;
            }
            return 1;
          };
          nonConflictingBatch.sort((a, b) => {
            const affDiff = hasAffilEvidence(b) - hasAffilEvidence(a);
            if (affDiff !== 0) return affDiff;
            const inflDiff = isUninflatedVsRef(b) - isUninflatedVsRef(a);
            if (inflDiff !== 0) return inflDiff;
            const orcidDiff =
              (normalizeOrcidUrl(b?.orcid) ? 1 : 0) -
              (normalizeOrcidUrl(a?.orcid) ? 1 : 0);
            if (orcidDiff !== 0) return orcidDiff;
            const citDiff =
              Number(b?.cited_by_count || 0) - Number(a?.cited_by_count || 0);
            if (citDiff !== 0) return citDiff;
            return Number(b?.works_count || 0) - Number(a?.works_count || 0);
          });
          const canonicalAuthor = nonConflictingBatch[0];
          if (canonicalAuthor?.id) {
            primaryOpenAlexAuthor = canonicalAuthor;
            const canonicalId = String(canonicalAuthor.id)
              .replace('https://openalex.org/', '')
              .trim();
            const canonicalOrcid = normalizeOrcidUrl(canonicalAuthor?.orcid);
            verifiedIds = verifiedIds.filter((vid) => {
              const cand = batchResults.find(
                (r) =>
                  String(r?.id || '')
                    .replace('https://openalex.org/', '')
                    .trim() === vid
              );
              return !areOrcidsConflicting(canonicalOrcid, cand?.orcid);
            });
            if (canonicalId && !verifiedIds.includes(canonicalId)) {
              verifiedIds.unshift(canonicalId);
            }
            const canonicalRank = rankById.get(canonicalId) || topRanked;
            bestOaCandidateScore = 100;
            if (canonicalRank.affilHits > 0) {
              bestAffilMatches = Math.max(bestAffilMatches, canonicalRank.affilHits);
            }
          }
        } else {
          const directAuthor = await fetchOpenAlexJson(
            `https://api.openalex.org/authors/${encodeURIComponent(
              topRanked.id
            )}?mailto=research@scholarlens.org`,
            3500
          );
          if (directAuthor?.id) {
            primaryOpenAlexAuthor = directAuthor;
            bestOaCandidateScore = 100;
            if (topRanked.affilHits > 0) {
              bestAffilMatches = Math.max(bestAffilMatches, topRanked.affilHits);
            }
          }
        }
        openAlexAuthorIds.splice(0, openAlexAuthorIds.length, ...verifiedIds);
      }
    } catch {
      // Ignore fallback error
    }
  }

  if (
    openAlexAuthorIds.length === 0 &&
    weakFallbackId &&
    ((affilTokens.length === 0 &&
      (hasAnyDisambigSignal || openAlexCandidateCount <= 2)) ||
      bestAffilMatches > 0)
  ) {
    openAlexAuthorIds.push(weakFallbackId);
    if (!primaryOpenAlexAuthor && weakFallbackAuthor) {
      primaryOpenAlexAuthor = weakFallbackAuthor;
      bestOaCandidateScore = weakFallbackScore;
    }
  }
  void weakFallbackCountryMatched;

  // Merge any split OpenAlex author IDs belonging to the same researcher at the confirmed primary institution (guarding against conflicting ORCIDs)
  if (primaryOpenAlexAuthor && cleanSearchName) {
    try {
      const lki: any[] = Array.isArray(primaryOpenAlexAuthor.last_known_institutions)
        ? primaryOpenAlexAuthor.last_known_institutions
        : [];
      const matchingInst =
        affilTokens.length > 0
          ? lki.find((inst) =>
              doesInstitutionTextStrictlyMatchKeywords(
                String(inst?.display_name || ''),
                affilTokens
              )
            )
          : lki[0];
      const primaryInstId = String(matchingInst?.id || '')
        .replace('https://openalex.org/', '')
        .trim();
      const primaryOrcid = normalizeOrcidUrl(primaryOpenAlexAuthor?.orcid);
      if (primaryInstId) {
        const splitAuthorsData = await fetchOpenAlexJson(
          `https://api.openalex.org/authors?filter=display_name.search:${encodeURIComponent(
            cleanSearchName
          )},affiliations.institution.id:${encodeURIComponent(
            primaryInstId
          )}&per-page=25&select=id,display_name,orcid,works_count,cited_by_count,last_known_institutions&mailto=research@scholarlens.org`,
          3800
        );
        const sameInstIds = extractSameInstitutionAuthorIds(
          Array.isArray(splitAuthorsData?.results) ? splitAuthorsData.results : [],
          cleanSearchName,
          isSameResearcherName,
          8,
          primaryOrcid || undefined
        );
        for (const extraId of sameInstIds) {
          if (!openAlexAuthorIds.includes(extraId) && openAlexAuthorIds.length < 8) {
            openAlexAuthorIds.push(extraId);
          }
        }
        const primaryWorks = Number(primaryOpenAlexAuthor?.works_count || 0);
        const primaryCits = Number(primaryOpenAlexAuthor?.cited_by_count || 0);
        const splitResults: any[] = Array.isArray(splitAuthorsData?.results)
          ? splitAuthorsData.results
          : [];
        const hasHigherImpactSibling = splitResults.some((cand) => {
          if (!cand?.id) return false;
          const cid = String(cand.id).replace('https://openalex.org/', '').trim();
          if (!sameInstIds.includes(cid)) return false;
          if (areOrcidsConflicting(primaryOrcid, cand?.orcid)) return false;
          return (
            (!primaryOrcid && Boolean(normalizeOrcidUrl(cand?.orcid))) ||
            Number(cand?.cited_by_count || 0) >= Math.max(primaryCits * 3, 25) ||
            Number(cand?.works_count || 0) >= Math.max(primaryWorks * 3, 15)
          );
        });
        if (
          openAlexAuthorIds.length > 1 &&
          (!primaryOrcid || primaryWorks <= 5 || hasHigherImpactSibling)
        ) {
          const promotedBatch = await fetchOpenAlexJson(
            `https://api.openalex.org/authors?filter=openalex:${encodeURIComponent(
              openAlexAuthorIds.join('|')
            )}&per-page=10&mailto=research@scholarlens.org`,
            3500
          );
          const promotedList: any[] = Array.isArray(promotedBatch?.results)
            ? promotedBatch.results.filter(
                (c: any) => !areOrcidsConflicting(primaryOrcid, c?.orcid)
              )
            : [];
          if (promotedList.length > 0) {
            promotedList.sort((a, b) => {
              const orcidDiff =
                (normalizeOrcidUrl(b?.orcid) ? 1 : 0) -
                (normalizeOrcidUrl(a?.orcid) ? 1 : 0);
              if (orcidDiff !== 0) return orcidDiff;
              const citDiff =
                Number(b?.cited_by_count || 0) - Number(a?.cited_by_count || 0);
              if (citDiff !== 0) return citDiff;
              return Number(b?.works_count || 0) - Number(a?.works_count || 0);
            });
            if (promotedList[0]?.id) {
              primaryOpenAlexAuthor = promotedList[0];
            }
          }
        }
      }
    } catch {
      // Non-fatal if split-author lookup times out
    }
  }

  // 2. Fetch works from OpenAlex (top-cited impact works + up to 4 recent pages by publication year)
  let rawOaWorks: any[] = [];
  if (openAlexAuthorIds.length > 0) {
    try {
      const filterIds = openAlexAuthorIds.slice(0, 8).join('|');
      const selectFields =
        'id,title,display_name,publication_year,type,type_crossref,doi,open_access,primary_location,authorships,cited_by_count';
      const baseRecentUrl = `https://api.openalex.org/works?filter=author.id:${encodeURIComponent(
        filterIds
      )}&sort=publication_year:desc,cited_by_count:desc&per-page=200&select=${selectFields}&mailto=research@scholarlens.org`;
      const knownOaWorksCount =
        openAlexAuthorIds.length === 1
          ? Number(primaryOpenAlexAuthor?.works_count || 0)
          : 0;
      const fetchUrls = [
        `https://api.openalex.org/works?filter=author.id:${encodeURIComponent(
          filterIds
        )}&sort=cited_by_count:desc&per-page=200&page=1&select=${selectFields}&mailto=research@scholarlens.org`,
      ];
      if (knownOaWorksCount === 0 || knownOaWorksCount > 200) {
        fetchUrls.push(`${baseRecentUrl}&page=1`);
      }
      if (knownOaWorksCount === 0 || knownOaWorksCount > 400) {
        fetchUrls.push(`${baseRecentUrl}&page=2`);
      }
      const pageMetaResults = await Promise.all(
        fetchUrls.map(async (url) => {
          const worksData = await fetchOpenAlexJson(url, 6500);
          return {
            results: Array.isArray(worksData?.results) ? worksData.results : [],
            count: Number(worksData?.meta?.count || 0),
          };
        })
      );
      const recent2Len = pageMetaResults[2]?.results.length || 0;
      const combinedOa = pageMetaResults.flatMap((p) => p.results);
      const seenOaWorkIdSet = new Set<string>();
      rawOaWorks = [];
      for (const w of combinedOa) {
        const wid = String(w.id || '');
        if (wid && seenOaWorkIdSet.has(wid)) continue;
        if (wid) seenOaWorkIdSet.add(wid);
        rawOaWorks.push(w);
      }
      void recent2Len;
    } catch {
      rawOaWorks = [];
    }
  }

  // Post-fetch homonym safeguard: reject OpenAlex author if works/stats contradict scraped GS papers or verified store works
  if (
    (!lockedByOrcid || !isDirectNameOrcid) &&
    primaryOpenAlexAuthor &&
    refKnownWorksCount > 0
  ) {
    const refTitlesToCheck =
      scraped && scraped.publications.length > 0
        ? scraped.publications.map((p) => ({ title: p.title, year: p.year }))
        : fastStoreEvidence.knownWorkTitles.map((t) => ({ title: t, year: undefined }));
    let oaOverlapCount = 0;
    for (const rt of refTitlesToCheck) {
      if (matchGsTitleToOpenAlexWork(rt.title, rawOaWorks, rt.year)) {
        oaOverlapCount++;
      }
    }
    const oaWorksCount = Number(primaryOpenAlexAuthor.works_count || 0);
    const oaCitedCount = Number(primaryOpenAlexAuthor.cited_by_count || 0);
    const oaI10 = Number(primaryOpenAlexAuthor.summary_stats?.i10_index || 0);

    const hasZeroOverlapContradiction =
      refTitlesToCheck.length > 0 &&
      oaOverlapCount === 0 &&
      (rawOaWorks.length >= 2 ||
        (affilTokens.length > 0 && bestAffilMatches === 0) ||
        oaWorksCount > Math.max(refKnownWorksCount * 3, 12) ||
        (refKnownCitations >= 0 && oaCitedCount > Math.max(refKnownCitations * 5, 50)) ||
        (refKnownI10 >= 0 && oaI10 > Math.max(refKnownWorksCount, refKnownI10 * 3 + 2)));

    const hasSevereInflationContradiction =
      bestAffilMatches === 0 &&
      ((oaWorksCount > Math.max(refKnownWorksCount * 5, 25) &&
        (oaOverlapCount <= 1 || oaWorksCount > Math.max(refKnownWorksCount * 8, 40))) ||
        (refKnownI10 >= 0 &&
          oaI10 > Math.max(refKnownWorksCount + 3, refKnownI10 * 3 + 3)) ||
        (refKnownCitations >= 0 &&
          oaCitedCount > Math.max(refKnownCitations * 8, 120) &&
          oaWorksCount > Math.max(refKnownWorksCount * 3, 12)));

    if (hasZeroOverlapContradiction || hasSevereInflationContradiction) {
      primaryOpenAlexAuthor = null;
      openAlexAuthorIds.length = 0;
      rawOaWorks = [];
      if (!isDirectNameOrcid) {
        orcidHint = '';
      }
    }
  }

  // Crossref + ORCID author fallback when both Google Scholar scraping and OpenAlex yielded 0 works
  if ((!scraped || scraped.publications.length === 0) && rawOaWorks.length === 0) {
    try {
      const crOrcid =
        extractEmbeddedOrcid(String(primaryOpenAlexAuthor?.orcid || '')) ||
        orcidHint;
      const crossrefAffilHint = String(
        scraped?.affiliation ||
          fallbackIdentity?.affiliationHint ||
          domainResolvedHome?.universityName ||
          ''
      ).trim();
      const crUrl = crOrcid
        ? `https://api.crossref.org/works?filter=orcid:${encodeURIComponent(
            crOrcid
          )}&rows=100&mailto=research@scholarlens.org`
        : `https://api.crossref.org/works?query.author=${encodeURIComponent(
            cleanSearchName
          )}${
            crossrefAffilHint
              ? `&query.affiliation=${encodeURIComponent(crossrefAffilHint)}`
              : ''
          }&rows=40&mailto=research@scholarlens.org`;
      const seenFallbackKeys = new Set<string>();
      const crRes = await fetch(crUrl, {
        headers: {
          'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
        },
        signal: AbortSignal.timeout(4800),
      });
      if (crRes.ok) {
        const crData = (await crRes.json()) as any;
        const items: any[] = Array.isArray(crData?.message?.items)
          ? crData.message.items
          : [];
        for (const item of items) {
          const title = String(
            Array.isArray(item.title) ? item.title[0] : item.title || ''
          ).trim();
          if (!title) continue;
          const authors: any[] = Array.isArray(item.author) ? item.author : [];
          if (
            !crOrcid &&
            !shouldKeepCrossrefFallbackWork({
              title,
              authors,
              targetName,
              isSameName: isSameResearcherName,
              affilTokens,
              candidateTitles: disambigCandidateTitles,
            })
          ) {
            continue;
          }
          const venue = String(
            (Array.isArray(item['container-title'])
              ? item['container-title'][0]
              : item['container-title']) || 'Academic Venue'
          ).trim();
          const yearParts =
            item?.published?.['date-parts']?.[0] ||
            item?.['published-print']?.['date-parts']?.[0] ||
            item?.['published-online']?.['date-parts']?.[0] ||
            [];
          const year = Number(yearParts[0]) || 2020;
          const doi = item.DOI ? String(item.DOI).trim() : undefined;
          if (doi) seenFallbackKeys.add(`doi:${doi.toLowerCase()}`);
          const normT = normalizeAsciiWords(title);
          if (normT) seenFallbackKeys.add(`title:${normT}`);
          rawOaWorks.push({
            id: doi ? `crossref:${doi}` : `crossref:${title.slice(0, 48)}`,
            title,
            display_name: title,
            publication_year: year,
            type: String(item.type || 'journal-article').replace(/-/g, '_'),
            doi: doi ? `https://doi.org/${doi}` : undefined,
            open_access: { is_oa: false },
            cited_by_count: Number(item['is-referenced-by-count']) || 0,
            primary_location: {
              source: { display_name: venue, type: 'journal' },
              landing_page_url:
                item.URL || (doi ? `https://doi.org/${doi}` : undefined),
            },
            authorships: authors.map((au) => ({
              author_position:
                au?.sequence === 'first' ? 'first' : 'middle',
              author: {
                display_name: `${au?.given || ''} ${au?.family || ''}`.trim(),
                orcid: au?.ORCID || undefined,
              },
              institutions: [],
              raw_affiliation_strings: Array.isArray(au?.affiliation)
                ? au.affiliation
                    .map((af: any) => String(af?.name || '').trim())
                    .filter(Boolean)
                : [],
            })),
          });
        }
      }
      // Supplement ORCID-verified profiles when Crossref returned fewer than 3 works (e.g., during OpenAlex rate limits)
      if (crOrcid && rawOaWorks.length < 3) {
        try {
          const orcidWorksRes = await fetch(
            `https://pub.orcid.org/v3.0/${encodeURIComponent(crOrcid)}/works`,
            {
              headers: {
                Accept: 'application/json',
                'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
              },
              signal: AbortSignal.timeout(4200),
            }
          );
          if (orcidWorksRes.ok) {
            const orcidWorksData = (await orcidWorksRes.json()) as any;
            const orcidFallbackWorks = mapOrcidWorksSummaryToOpenAlexFormat(
              orcidWorksData,
              cleanSearchName || targetName,
              crOrcid,
              seenFallbackKeys,
              crossrefAffilHint
            );
            rawOaWorks.push(...orcidFallbackWorks);
          }
        } catch {
          // Ignore ORCID works timeout
        }
      }
    } catch {
      // Ignore Crossref fallback timeout
    }
  }

  // Filter out non-journal/non-conference works from OpenAlex and match to Google Scholar
  const gsMatchedOaWorkByIndex = new Map<number, any>();
  const strictScholarOaWorks: any[] = [];
  const seenOaWorkIds = new Set<string>();
  if (scraped && scraped.publications.length > 0) {
    for (let gIdx = 0; gIdx < scraped.publications.length; gIdx++) {
      const gsPub = scraped.publications[gIdx];
      const matchedW = matchGsTitleToOpenAlexWork(
        gsPub.title,
        rawOaWorks,
        gsPub.year,
        seenOaWorkIds
      );
      if (matchedW) {
        gsMatchedOaWorkByIndex.set(gIdx, matchedW);
        const wId = String(matchedW.id || '');
        if (wId && !seenOaWorkIds.has(wId)) {
          seenOaWorkIds.add(wId);
          strictScholarOaWorks.push(matchedW);
        }
      }
    }

    // Query OpenAlex by title for recent unmatched Google Scholar papers (catches brand-new works on unlinked split IDs)
    const minRecentYear = new Date().getFullYear() - 2;
    const unmatchedRecentIndices: number[] = [];
    for (let gIdx = 0; gIdx < scraped.publications.length; gIdx++) {
      if (gsMatchedOaWorkByIndex.has(gIdx)) continue;
      const gsPub = scraped.publications[gIdx];
      if ((gsPub.year || 0) >= minRecentYear && String(gsPub.title || '').trim().length >= 12) {
        unmatchedRecentIndices.push(gIdx);
        if (unmatchedRecentIndices.length >= 8) break;
      }
    }
    if (unmatchedRecentIndices.length > 0) {
      const recoveredEntries = await Promise.all(
        unmatchedRecentIndices.map(async (gIdx) => {
          const gsPub = scraped.publications[gIdx];
          try {
            const wData = await fetchOpenAlexJson(
              `https://api.openalex.org/works?search=${encodeURIComponent(
                gsPub.title
              )}&per-page=3&select=id,title,display_name,publication_year,type,type_crossref,doi,open_access,primary_location,authorships,cited_by_count&mailto=research@scholarlens.org`,
              3800
            );
            const candidates: any[] = Array.isArray(wData?.results) ? wData.results : [];
            const matched = matchGsTitleToOpenAlexWork(
              gsPub.title,
              candidates,
              gsPub.year,
              seenOaWorkIds
            );
            if (!matched) return null;
            const authorships: any[] = Array.isArray(matched.authorships) ? matched.authorships : [];
            const hasTargetAuthor = authorships.some((au) => {
              const auName = String(au?.author?.display_name || '').trim();
              const auId = String(au?.author?.id || '').replace('https://openalex.org/', '').trim();
              return (
                (auId && openAlexAuthorIds.includes(auId)) ||
                (auName && isSameResearcherName(auName, targetName))
              );
            });
            return hasTargetAuthor ? { gIdx, matched } : null;
          } catch {
            return null;
          }
        })
      );
      for (const entry of recoveredEntries) {
        if (!entry) continue;
        gsMatchedOaWorkByIndex.set(entry.gIdx, entry.matched);
        const wId = String(entry.matched.id || '');
        if (wId && !seenOaWorkIds.has(wId)) {
          seenOaWorkIds.add(wId);
          strictScholarOaWorks.push(entry.matched);
        }
      }
    }
  }
  // Only fall back to unmatched raw OpenAlex works when live Google Scholar publications were not scraped
  if (!(scraped && scraped.publications.length > 0)) {
    for (const w of rawOaWorks) {
      const wId = String(w.id || '');
      if (wId && seenOaWorkIds.has(wId)) continue;
      const wTitle = String(w.title || w.display_name || '');
      const wVenue = String(w.primary_location?.source?.display_name || '');
      const wType = String(w.type || '');
      const sType = String(w.primary_location?.source?.type || '');
      if (
        !shouldExcludeNonPaperRecord({
          title: wTitle,
          venue: wVenue,
          workType: wType,
          sourceType: sType,
          citations: Number(w.cited_by_count || 0),
          year: Number(w.publication_year || 0),
        })
      ) {
        if (wId) seenOaWorkIds.add(wId);
        strictScholarOaWorks.push(w);
      }
    }
  }

  // 3. Batch-fetch missing co-author profiles (ORCID + last_known_institutions), official institution GeoNames/ROR records, and journal metrics
  const instIdsSet = new Set<string>();
  const sourceIdsSet = new Set<string>();
  const coAuthorIdsNeedingAffil = new Set<string>();
  const coAuthorInstsFromAuthorsApi = new Map<string, any[]>();
  const coAuthorOrcidByOaId = new Map<string, string>();
  const oaAuthorIdHasWorkInst = new Set<string>();

  if (primaryOpenAlexAuthor?.last_known_institutions) {
    for (const inst of primaryOpenAlexAuthor.last_known_institutions) {
      if (inst?.id) {
        instIdsSet.add(String(inst.id).replace('https://openalex.org/', ''));
      }
    }
  }
  // Collect source IDs in descending citation order so high-impact journals are always enriched first
  const worksSortedByCitations = [...strictScholarOaWorks].sort(
    (a, b) => (Number(b?.cited_by_count) || 0) - (Number(a?.cited_by_count) || 0)
  );
  for (const w of worksSortedByCitations) {
    const srcId = w.primary_location?.source?.id;
    const srcType = String(w.primary_location?.source?.type || '').toLowerCase();
    if (srcId && srcType !== 'repository') {
      sourceIdsSet.add(String(srcId).replace('https://openalex.org/', ''));
    }
    for (const a of w.authorships || []) {
      const aId = String(a.author?.id || '')
        .replace('https://openalex.org/', '')
        .trim();
      const rawOrcid = a.author?.orcid
        ? String(a.author.orcid)
            .replace(/^https?:\/\/orcid\.org\//i, '')
            .trim()
        : '';
      if (aId && rawOrcid && !coAuthorOrcidByOaId.has(aId)) {
        coAuthorOrcidByOaId.set(aId, rawOrcid);
      }
      const insts: any[] = Array.isArray(a.institutions) ? a.institutions : [];
      for (const inst of insts) {
        if (inst?.id) {
          instIdsSet.add(String(inst.id).replace('https://openalex.org/', ''));
        }
      }
      if (insts.some((inst) => inst?.display_name)) {
        if (aId) oaAuthorIdHasWorkInst.add(aId);
      } else if (
        aId &&
        /^A\d+$/i.test(aId) &&
        !openAlexAuthorIds.includes(aId) &&
        !(Array.isArray(a.raw_affiliation_strings) && a.raw_affiliation_strings.some((s: any) => String(s || '').trim()))
      ) {
        coAuthorIdsNeedingAffil.add(aId);
      }
    }
  }

  // Batch-fetch OpenAlex /authors and /sources concurrently since source enrichment does not depend on co-author institutions
  const geoCache = new Map<string, OpenAlexGeoRecord>();
  const sourceMetricsCache = new Map<string, OfficialJournalMetrics>();
  const allSourceIds = Array.from(sourceIdsSet).slice(0, 60);

  const missingCoAuthorIds = Array.from(coAuthorIdsNeedingAffil)
    .filter((id) => !oaAuthorIdHasWorkInst.has(id))
    .slice(0, 36);
  const authorEnrichmentTask = (async () => {
    if (missingCoAuthorIds.length === 0) return;
    const authorBatches: Promise<void>[] = [];
    for (let i = 0; i < missingCoAuthorIds.length; i += 50) {
      const chunk = missingCoAuthorIds.slice(i, i + 50);
      authorBatches.push(
        (async () => {
          try {
            const authData = await fetchOpenAlexJson(
              `https://api.openalex.org/authors?filter=openalex:${chunk.join(
                '|'
              )}&per-page=50&select=id,display_name,orcid,last_known_institutions&mailto=research@scholarlens.org`,
              4200
            );
            for (const rec of authData?.results || []) {
              const shortAId = String(rec.id || '')
                .replace('https://openalex.org/', '')
                .trim();
              if (!shortAId) continue;
              const rawOrcid = rec.orcid
                ? String(rec.orcid)
                    .replace(/^https?:\/\/orcid\.org\//i, '')
                    .trim()
                : '';
              if (rawOrcid && !coAuthorOrcidByOaId.has(shortAId)) {
                coAuthorOrcidByOaId.set(shortAId, rawOrcid);
              }
              const lastInsts: any[] = Array.isArray(rec.last_known_institutions)
                ? rec.last_known_institutions.filter((i: any) => i?.display_name)
                : [];
              if (lastInsts.length > 0) {
                coAuthorInstsFromAuthorsApi.set(shortAId, lastInsts);
                for (const inst of lastInsts) {
                  if (inst?.id) {
                    instIdsSet.add(
                      String(inst.id).replace('https://openalex.org/', '')
                    );
                  }
                }
              }
            }
          } catch {
            // Ignore co-author batch lookup timeout
          }
        })()
      );
    }
    await Promise.race([
      Promise.allSettled(authorBatches),
      new Promise<void>((resolve) => setTimeout(resolve, 3200)),
    ]);
  })();

  const sourceEnrichmentTask = (async () => {
    if (allSourceIds.length === 0) return;
    const sourceBatchPromises: Promise<void>[] = [];
    for (let i = 0; i < allSourceIds.length; i += 40) {
      const chunk = allSourceIds.slice(i, i + 40);
      sourceBatchPromises.push(
        (async () => {
          try {
            const srcData = await fetchOpenAlexJson(
              `https://api.openalex.org/sources?filter=openalex:${chunk.join(
                '|'
              )}&per-page=40&select=id,display_name,type,issn_l,issn,is_in_doaj,is_core,summary_stats,works_count`,
              4500
            );
            for (const rec of srcData?.results || []) {
              const shortId = String(rec.id).replace(
                'https://openalex.org/',
                ''
              );
              const m: OfficialJournalMetrics = {
                id: shortId,
                display_name: cleanVenueName(String(rec.display_name || '')),
                type: rec.type ? String(rec.type) : undefined,
                issn_l: rec.issn_l || null,
                issns: Array.isArray(rec.issn) ? rec.issn : [],
                is_in_doaj: Boolean(rec.is_in_doaj),
                is_core: Boolean(rec.is_core),
                twoYrMeanCitedness: Number(
                  rec.summary_stats?.['2yr_mean_citedness'] || 0
                ),
                hIndex: Number(rec.summary_stats?.h_index || 0),
                worksCount: Number(rec.works_count || 0),
              };
              sourceMetricsCache.set(shortId, m);
              if (m.display_name) {
                officialSourceByNameCache.set(
                  m.display_name.toLowerCase(),
                  m
                );
              }
            }
          } catch {
            // Ignore source batch timeout
          }
        })()
      );
    }
    await Promise.race([
      Promise.allSettled(sourceBatchPromises),
      new Promise<void>((resolve) => setTimeout(resolve, 4800)),
    ]);
  })();

  await Promise.all([authorEnrichmentTask, sourceEnrichmentTask]);

  const allInstIds = Array.from(instIdsSet).slice(0, 80);

  const instBatchPromises: Promise<void>[] = [];
  for (let i = 0; i < allInstIds.length; i += 40) {
    const chunk = allInstIds.slice(i, i + 40);
    instBatchPromises.push(
      (async () => {
        try {
          const instData = await fetchOpenAlexJson(
            `https://api.openalex.org/institutions?filter=openalex:${chunk.join(
              '|'
            )}&per-page=40&select=id,display_name,ror,country_code,geo`,
            4000
          );
          for (const rec of instData?.results || []) {
            const shortId = String(rec.id).replace(
              'https://openalex.org/',
              ''
            );
            geoCache.set(shortId, rec);
          }
        } catch {
          // Ignore individual batch timeout
        }
      })()
    );
  }

  if (instBatchPromises.length > 0) {
    await Promise.race([
      Promise.allSettled(instBatchPromises),
      new Promise<void>((resolve) => setTimeout(resolve, 3800)),
    ]);
  }

  // 4. Resolve researcher's Home Institution dynamically from official sources (ROR Verified Domain / Explicit University in Affiliation / OpenAlex)
  let homeMapped: Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'>;
  const rawAffil = scraped?.affiliation || '';
  const hasTrustedFallbackAffil = Boolean(
    fallbackIdentity?.affiliationHint &&
      fallbackIdentity?.source !== 'coauthor-map'
  );
  const effectiveAffilForParsing =
    rawAffil ||
    (hasTrustedFallbackAffil ? String(fallbackIdentity?.affiliationHint || '') : '');
  const hintAffilForMatch = (
    rawAffil ||
    fallbackIdentity?.affiliationHint ||
    ''
  ).toLowerCase();

  // Extract explicit university or institution phrases from Google Scholar (or trusted Wikidata/snapshot) affiliation string
  const affilParts = effectiveAffilForParsing
    .split(/(?:,|\s+-\s+|\||&)/)
    .map((s) =>
      s
        .replace(
          /^(?:associate|assistant|adjunct|visiting|emeritus|distinguished|executive|senior|lead|principal|post-graduate|postgraduate|undergraduate|graduate|phd|doctoral|postdoc)?\s*(?:professor|prof\.?|lecturer|researcher|research\s+assistant|research\s+fellow|fellow|student|faculty|chairman|chair|dean|director|head|scientist)\s*(?:of\s+[A-Za-z\s]+)?\s*(?:at\s+)?/i,
          ''
        )
        .trim()
    )
    .filter(Boolean);

  const primaryUniCandidate = affilParts.find((p) =>
    /\b(?:university|universitat|universiti|universit[a-z]*|universidad|universidade|polytechnic\s+institute|polytechnic|polytechnique|institute\s+of\s+technology|hochschule)\b/i.test(
      p
    )
  );
  const secondaryInstCandidate = affilParts.find(
    (p) =>
      /\b(?:institute|institut|college|academy|centre|center|laboratory|labs?|hospital|clinic|medical\s+school|school\s+of|mit|eth\s+zurich|epfl|kaist|cnrs|inria|cern|deepmind|meta\s+ai|google|microsoft\s+research|ibm\s+research|openai|anthropic|nvidia)\b/i.test(
        p
      ) &&
      !/\b(?:post-graduate|postgraduate|graduate|undergraduate|department|dept)\b/i.test(
        p
      )
  );

  // Detect strong Bangladeshi co-author / affiliation signal and aggregate researcher's own recent work institutions
  const currentYear = new Date().getFullYear();
  let bdWorksCount = 0;
  const selfWorkInstVotes = new Map<
    string,
    { id: string; display_name: string; country_code: string; weight: number; latestYear: number }
  >();
  const primaryOaFullId = primaryOpenAlexAuthor?.id
    ? String(primaryOpenAlexAuthor.id).trim()
    : '';
  for (const w of strictScholarOaWorks) {
    const pubYear = Number(w.publication_year || 0);
    const hasBdAuthor = (w.authorships || []).some((au: any) =>
      (au.institutions || []).some(
        (ins: any) => String(ins.country_code || '').toUpperCase() === 'BD'
      )
    );
    if (hasBdAuthor) bdWorksCount++;
    const recencyWeight =
      pubYear >= currentYear - 2
        ? 6
        : pubYear >= currentYear - 5
        ? 4
        : pubYear >= currentYear - 10
        ? 2
        : 1;
    for (const a of w.authorships || []) {
      const aId = String(a.author?.id || '').trim();
      const aName = String(a.author?.display_name || '').trim();
      const isTargetAuthorship =
        (primaryOaFullId && aId === primaryOaFullId) ||
        (aId && openAlexAuthorIds.includes(aId.replace('https://openalex.org/', ''))) ||
        (aName && isSameResearcherName(aName, cleanSearchName));
      if (!isTargetAuthorship) continue;
      for (const ins of a.institutions || []) {
        if (!ins?.display_name) continue;
        let shortId = String(ins.id || '').replace('https://openalex.org/', '').trim();
        let dispName = String(ins.display_name).trim();
        let cCode = String(ins.country_code || '').trim().toUpperCase();
        if (
          (shortId === 'I4210135468' || dispName === 'East–West University') &&
          (hasBdAuthor || effectiveCountryHint === 'BD')
        ) {
          shortId = 'I885507782';
          dispName = 'East West University';
          cCode = 'BD';
        }
        const key = shortId || dispName.toLowerCase();
        const prev = selfWorkInstVotes.get(key);
        if (prev) {
          prev.weight += recencyWeight;
          if (pubYear > prev.latestYear) prev.latestYear = pubYear;
        } else {
          selfWorkInstVotes.set(key, {
            id: shortId,
            display_name: dispName,
            country_code: cCode,
            weight: recencyWeight,
            latestYear: pubYear,
          });
        }
      }
    }
  }
  const hasBangladeshiSignal =
    effectiveCountryHint === 'BD' ||
    bdWorksCount >= 2 ||
    (strictScholarOaWorks.length > 0 && bdWorksCount / strictScholarOaWorks.length >= 0.35);

  const normalizeInstForHomonym = (inst: any) => {
    if (!inst) return inst;
    const shortId = String(inst.id || '').replace('https://openalex.org/', '').trim();
    const dispName = String(inst.display_name || '').trim();
    if (
      hasBangladeshiSignal &&
      (shortId === 'I4210135468' || dispName === 'East–West University')
    ) {
      return {
        ...inst,
        id: 'https://openalex.org/I885507782',
        display_name: 'East West University',
        country_code: 'BD',
      };
    }
    return inst;
  };

  // Pick highest-scoring recent institution from the author's own OpenAlex affiliations[] when last_known_institutions is empty
  const bestAffiliationHistoryInst = (() => {
    const affs: any[] = Array.isArray(primaryOpenAlexAuthor?.affiliations)
      ? primaryOpenAlexAuthor.affiliations
      : [];
    const ranked = affs
      .map((entry: any) => {
        const inst = normalizeInstForHomonym(entry?.institution);
        const years: number[] = Array.isArray(entry?.years)
          ? entry.years.map(Number).filter((n: number) => !Number.isNaN(n))
          : [];
        const maxYear = years.length > 0 ? Math.max(...years) : 0;
        const cc = String(inst?.country_code || '').toUpperCase();
        const ccBoost = effectiveCountryHint && cc === effectiveCountryHint ? 5 : 0;
        return { inst, maxYear, count: years.length, ccBoost };
      })
      .filter((x) => Boolean(x.inst?.display_name))
      .sort(
        (a, b) =>
          b.maxYear - a.maxYear || b.ccBoost - a.ccBoost || b.count - a.count
      );
    return ranked[0]?.inst || null;
  })();

  const bestWorkInferredInst = (() => {
    const sorted = [...selfWorkInstVotes.values()].sort((a, b) => {
      const aHint = effectiveCountryHint && a.country_code === effectiveCountryHint ? 1 : 0;
      const bHint = effectiveCountryHint && b.country_code === effectiveCountryHint ? 1 : 0;
      return b.weight - a.weight || b.latestYear - a.latestYear || bHint - aHint;
    });
    return sorted[0] || null;
  })();

  const GENERIC_INST_WORDS = new Set([
    'university',
    'universitat',
    'universidad',
    'universiti',
    'institute',
    'college',
    'school',
    'academy',
    'centre',
    'center',
    'department',
    'faculty',
    'laboratory',
    'national',
    'state',
    'international',
    'american',
    'science',
    'technology',
    'engineering',
    'business',
    'bangladesh',
    'india',
    'united',
    'states',
    'kingdom',
    'australia',
    'canada',
    'china',
    'japan',
    'korea',
    'malaysia',
    'spain',
    'france',
    'germany',
  ]);

  const normalizedLastKnown = (
    Array.isArray(primaryOpenAlexAuthor?.last_known_institutions)
      ? primaryOpenAlexAuthor.last_known_institutions
      : []
  ).map(normalizeInstForHomonym);

  let matchedInstRecord: any = null;
  if (normalizedLastKnown.length > 0) {
    if (hintAffilForMatch) {
      matchedInstRecord = normalizedLastKnown.find((inst: any) => {
        const name = String(inst?.display_name || '').toLowerCase();
        if (!name) return false;
        if (hintAffilForMatch.includes(name)) return true;
        const distinctiveTokens = name
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 3 && !GENERIC_INST_WORDS.has(w));
        return (
          distinctiveTokens.length > 0 &&
          distinctiveTokens.every((w) => hintAffilForMatch.includes(w))
        );
      });
    }
    if (!matchedInstRecord && !rawAffil && !primaryUniCandidate && !domainResolvedHome) {
      matchedInstRecord =
        (effectiveCountryHint &&
          normalizedLastKnown.find(
            (ins: any) =>
              String(ins?.country_code || '').toUpperCase() === effectiveCountryHint
          )) ||
        (bestWorkInferredInst &&
          normalizedLastKnown.find(
            (ins: any) =>
              String(ins?.id || '').replace('https://openalex.org/', '') ===
              bestWorkInferredInst.id
          )) ||
        normalizedLastKnown[0];
    }
  }

  // Check official ORCID current employment (end-date === null) when GS affiliation was unavailable or had no explicit institution/domain
  let orcidCurrentEmployment: { name: string; countryCode: string } | null = null;
  const resolvedOrcidForEmp =
    extractEmbeddedOrcid(String(primaryOpenAlexAuthor?.orcid || '')) || orcidHint;
  if (
    (!rawAffil ||
      (!primaryUniCandidate &&
        !secondaryInstCandidate &&
        !domainResolvedHome &&
        !matchedInstRecord)) &&
    fallbackIdentity?.source !== 'registered-user' &&
    resolvedOrcidForEmp
  ) {
    try {
      const empRes = await fetch(
        `https://pub.orcid.org/v3.0/${resolvedOrcidForEmp}/employments`,
        {
          headers: { Accept: 'application/json', 'User-Agent': 'ScholarLens/2.0' },
          signal: AbortSignal.timeout(2200),
        }
      );
      if (empRes.ok) {
        const empJson = (await empRes.json()) as any;
        const groups: any[] = Array.isArray(empJson?.['affiliation-group'])
          ? empJson['affiliation-group']
          : [];
        const knownOaInstNames = (
          Array.isArray(primaryOpenAlexAuthor?.last_known_institutions)
            ? primaryOpenAlexAuthor.last_known_institutions
            : []
        ).map((inst: any) => String(inst?.display_name || '').toLowerCase());
        const hintLowerForEmp = `${fallbackIdentity?.affiliationHint || ''} ${knownOaInstNames.join(' ')}`.toLowerCase();
        const fallbackAffilLower = (fallbackIdentity?.affiliationHint || '').toLowerCase().trim();
        const scoreActiveOrcidEmp = (s: any): number => {
          const orgLower = String(s?.organization?.name || '').toLowerCase();
          const roleLower = String(s?.['role-title'] || '').toLowerCase();
          let score = 0;
          if (
            fallbackAffilLower &&
            orgLower &&
            (orgLower.includes(fallbackAffilLower) || fallbackAffilLower.includes(orgLower))
          ) {
            score += 60;
          } else if (
            hintLowerForEmp &&
            orgLower &&
            (hintLowerForEmp.includes(orgLower) ||
              orgLower
                .split(/[^a-z0-9]+/)
                .filter((w) => w.length >= 4 && !GENERIC_INST_WORDS.has(w))
                .some((w) => hintLowerForEmp.includes(w)))
          ) {
            score += 30;
          }
          if (
            /\b(?:visiting|adjunct|honorary|affiliate)\b/.test(
              roleLower
            )
          ) {
            score -= 12;
          } else if (
            /\b(?:professor|chair|chairman|chairperson|dean|director|lecturer|provost|rector|vice\s+chancellor|fellow)\b/.test(
              roleLower
            )
          ) {
            score += 12;
          }
          return score;
        };
        const currentEmp = groups
          .map((g) => g?.summaries?.[0]?.['employment-summary'])
          .filter((s) => s && s?.organization?.name && !s?.['end-date'])
          .sort(
            (a, b) =>
              scoreActiveOrcidEmp(b) - scoreActiveOrcidEmp(a) ||
              Number(b?.['start-date']?.year?.value || 0) -
                Number(a?.['start-date']?.year?.value || 0) ||
              Number(b?.['start-date']?.month?.value || 0) -
                Number(a?.['start-date']?.month?.value || 0)
          )[0];
        if (currentEmp?.organization?.name) {
          orcidCurrentEmployment = {
            name: String(currentEmp.organization.name).trim(),
            countryCode: String(currentEmp.organization.address?.country || '')
              .trim()
              .toUpperCase(),
          };
        }
      }
    } catch {
      // Optional ORCID employment lookup failure is safe to ignore
    }
  }

  const matchedInstNameLower = String(matchedInstRecord?.display_name || '').toLowerCase();
  const rawAffilLowerForSubUnit = `${rawAffil || ''} ${primaryUniCandidate || ''}`.toLowerCase();
  const matchedInstIsUnrequestedSubUnit = Boolean(
    matchedInstRecord &&
      primaryUniCandidate &&
      /\b(medical\s+cent(?:re|er)|hospital|clinic|dental|pharmacy|nursing|laboratory|lab|media\s+lab|press)\b/.test(
        matchedInstNameLower
      ) &&
      !/\b(medical\s+cent(?:re|er)|hospital|clinic|dental|pharmacy|nursing|laboratory|lab|media\s+lab|press)\b/.test(
        rawAffilLowerForSubUnit
      )
  );

  if (orcidCurrentEmployment?.name) {
    homeMapped = await resolveInstitutionFromOfficialSources(
      orcidCurrentEmployment.name,
      orcidCurrentEmployment.countryCode || effectiveCountryHint || '',
      undefined,
      geoCache,
      true
    );
  } else if (matchedInstRecord && !matchedInstIsUnrequestedSubUnit) {
    const shortId = String(matchedInstRecord.id || '').replace(
      'https://openalex.org/',
      ''
    );
    homeMapped = await resolveInstitutionFromOfficialSources(
      String(matchedInstRecord.display_name || effectiveAffilForParsing || 'Research University'),
      String(matchedInstRecord.country_code || effectiveCountryHint || ''),
      shortId,
      geoCache,
      true
    );
  } else if (primaryUniCandidate) {
    const explicitAffilCc = inferCountryCodeFromAffiliationString(
      rawAffil || effectiveAffilForParsing
    );
    const domainMatchesPrimaryUni = Boolean(
      domainResolvedHome &&
        areInstitutionNamesEquivalent(
          primaryUniCandidate,
          domainResolvedHome.universityName
        )
    );
    if (domainMatchesPrimaryUni && domainResolvedHome) {
      homeMapped = domainResolvedHome;
    } else {
      const domainCountryHint = inferCountryCodeFromEmailDomain(
        scraped?.verifiedDomain
      );
      homeMapped = await resolveInstitutionFromOfficialSources(
        primaryUniCandidate,
        explicitAffilCc ||
          (domainResolvedHome &&
          areInstitutionNamesEquivalent(
            primaryUniCandidate,
            domainResolvedHome.universityName
          )
            ? domainResolvedHome.countryCode
            : !domainResolvedHome && domainCountryHint
            ? domainCountryHint
            : '') ||
          '',
        undefined,
        geoCache,
        true
      );
    }
  } else if (domainResolvedHome) {
    homeMapped = domainResolvedHome;
  } else if (secondaryInstCandidate) {
    homeMapped = await resolveInstitutionFromOfficialSources(
      secondaryInstCandidate,
      inferCountryCodeFromAffiliationString(rawAffil || effectiveAffilForParsing) ||
        effectiveCountryHint ||
        '',
      undefined,
      geoCache,
      true
    );
  } else if (bestWorkInferredInst) {
    homeMapped = await resolveInstitutionFromOfficialSources(
      bestWorkInferredInst.display_name,
      bestWorkInferredInst.country_code || effectiveCountryHint || '',
      bestWorkInferredInst.id || undefined,
      geoCache,
      true
    );
  } else if (bestAffiliationHistoryInst) {
    const shortId = String(bestAffiliationHistoryInst.id || '').replace(
      'https://openalex.org/',
      ''
    );
    homeMapped = await resolveInstitutionFromOfficialSources(
      String(bestAffiliationHistoryInst.display_name),
      String(bestAffiliationHistoryInst.country_code || effectiveCountryHint || ''),
      shortId || undefined,
      geoCache,
      true
    );
  } else if (normalizedLastKnown[0]) {
    const fallbackInst = normalizedLastKnown[0];
    const shortId = String(fallbackInst.id || '').replace(
      'https://openalex.org/',
      ''
    );
    homeMapped = await resolveInstitutionFromOfficialSources(
      String(fallbackInst.display_name || 'Research University'),
      String(fallbackInst.country_code || effectiveCountryHint || ''),
      shortId,
      geoCache,
      true
    );
  } else {
    homeMapped = await resolveInstitutionFromOfficialSources(
      effectiveAffilForParsing || 'Academic Institution',
      effectiveCountryHint || '',
      undefined,
      geoCache,
      true
    );
  }

  // 5. Build a verified author-to-institution lookup strictly from:
  //    (a) Exact disambiguated OpenAlex Author ID (a.author.id) within this researcher's own works
  //    (b) Exact normalized full name from the researcher's Google Scholar Co-Author Sidebar (resolved in parallel)
  const sidebarAuthorInstitution = new Map<
    string,
    Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'>
  >();
  const knownByOaAuthorId = new Map<
    string,
    Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'>
  >();
  const oaAuthorIdInstSet = new Map<string, Set<string>>();

  function indexSidebarAuthorKeys(
    rawSidebarName: string,
    mappedInst: Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'>
  ) {
    const addKey = (k: string) => {
      const clean = foldLatinExtendedAccents(k)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (clean && !sidebarAuthorInstitution.has(clean)) {
        sidebarAuthorInstitution.set(clean, mappedInst);
      }
      const compact = clean.replace(/\s+/g, '');
      if (compact && !sidebarAuthorInstitution.has(compact)) {
        sidebarAuthorInstitution.set(compact, mappedInst);
      }
    };

    const stripped = rawSidebarName.replace(/\([^)]*\)/g, '').trim();
    addKey(stripped);

    const folded = foldLatinExtendedAccents(stripped);
    addKey(folded);

    const parts = folded
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean);
    if (parts.length >= 2) {
      const firstInit = parts[0][0];
      const last = parts[parts.length - 1];
      addKey(`${firstInit} ${last}`);
      if (parts.length >= 3) {
        const mid = parts[1];
        addKey(`${firstInit} ${mid}`);
        addKey(`${firstInit}${mid[0]} ${last}`);
        addKey(`${firstInit} ${mid} ${last}`);
        addKey(`${parts[0]} ${mid}`);
      }
    }
  }

  function matchAuthorToSidebar(
    rawAuthorName: string
  ): Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'> | null {
    const clean = foldLatinExtendedAccents(rawAuthorName)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return null;
    if (sidebarAuthorInstitution.has(clean)) {
      return sidebarAuthorInstitution.get(clean)!;
    }
    const compact = clean.replace(/\s+/g, '');
    if (sidebarAuthorInstitution.has(compact)) {
      return sidebarAuthorInstitution.get(compact)!;
    }
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const initLast = `${parts[0][0]} ${parts[parts.length - 1]}`;
      if (sidebarAuthorInstitution.has(initLast)) {
        return sidebarAuthorInstitution.get(initLast)!;
      }
    }
    return null;
  }

  if (scraped?.sidebarCoAuthors && scraped.sidebarCoAuthors.length > 0) {
    await Promise.race([
      Promise.allSettled(
        scraped.sidebarCoAuthors.slice(0, 40).map(async (sAuth) => {
          if (!sAuth.affiliation && !sAuth.verifiedDomain) return;
          const cleanedAffil = (sAuth.affiliation || '')
            .replace(
              /^(?:associate|assistant|adjunct|visiting|emeritus|distinguished|lead|senior|principal)?\s*(?:professor|prof\.?|lecturer|researcher|research\s+assistant|research\s+fellow|fellow|student|faculty|chair|chairman|dean|director|head|scientist)\s*(?:and\s+head)?(?:\s+of\s+[^,|-]+)?(?:,|\s+-\s+|\||\bat\b)?\s*/i,
              ''
            )
            .replace(
              /^(?:ph\.?d\.?|post-?graduate|undergraduate|graduate|master'?s?|doctoral|postdoc(?:toral)?)\s+(?:researcher|student|fellow|candidate|assistant|scholar)\s*(?:,|\s+-\s+|\||\bat\b)?\s*/i,
              ''
            )
            .trim();

          const parts = cleanedAffil
            .split(/(?:,|\s+-\s+|\|)/)
            .map((p) =>
              p
                .replace(
                  /^(?:associate|assistant|adjunct|visiting|emeritus|distinguished)?\s*(?:professor|prof\.?|lecturer|researcher|research\s+assistant|research\s+fellow|fellow|student|faculty|chair|chairman|dean|director|head)\s*(?:of\s+[A-Za-z&\s]+)?\s*(?:at\s+)?/i,
                  ''
                )
                .replace(
                  /^(?:ph\.?d\.?|post-?graduate|undergraduate|graduate|master'?s?|doctoral|postdoc(?:toral)?)\s+(?:researcher|student|fellow|candidate|assistant|scholar)\s*(?:at\s+)?/i,
                  ''
                )
                .trim()
            )
            .filter(Boolean);

          const primaryUniPart = parts.find((p) =>
            /\b(?:university|universitat|universiti|universit[a-z]*|universidad|universidade|institute of technology|polytechnic\s+institute|polytechnic|polytechnique|hochschule|uclouvain|politehnica|cnrs|inria|ifremer|csiro|cern|max planck)\b/i.test(
              p
            )
          );
          const secondaryInstPart = parts.find(
            (p) =>
              /\b(?:institute|institut|college|academy|centre|center|laboratory|hospital|institution)\b/i.test(
                p
              ) &&
              !/\b(?:post-graduate|postgraduate|graduate|undergraduate|department|dept)\b/i.test(
                p
              )
          );

          let mapped: Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'> | null =
            null;
          if (primaryUniPart && primaryUniPart.length >= 3) {
            mapped = await resolveInstitutionFromOfficialSources(
              primaryUniPart,
              '',
              undefined,
              geoCache
            );
          } else if (sAuth.verifiedDomain) {
            mapped = await resolveInstitutionByVerifiedDomain(sAuth.verifiedDomain);
          }
          if (!mapped && secondaryInstPart && secondaryInstPart.length >= 3) {
            mapped = await resolveInstitutionFromOfficialSources(
              secondaryInstPart,
              '',
              undefined,
              geoCache
            );
          }
          if (mapped && mapped.universityId !== 'unlisted') {
            indexSidebarAuthorKeys(sAuth.name, mapped);
          }
        })
      ),
      new Promise<void>((resolve) => setTimeout(resolve, 3600)),
    ]);
  }

  const knownCoAuthorByName = new Map<
    string,
    {
      mapped?: Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'>;
      orcid?: string;
      scholarUserId?: string;
    }
  >();
  const knownAbbrevEntryMap = new Map<
    string,
    {
      mapped?: Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'>;
      orcid?: string;
      scholarUserId?: string;
    }
  >();
  const knownAbbrevOwnerMap = new Map<string, string>();
  const ambiguousKnownAbbrev = new Set<string>();

  function resolveKnownCoAuthorStrict(rawName: string): {
    mapped?: Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'>;
    orcid?: string;
    scholarUserId?: string;
  } | undefined {
    const clean = String(rawName || '').trim();
    if (!clean) return undefined;
    const lower = clean.toLowerCase();
    const exact = knownCoAuthorByName.get(lower);
    if (exact) return exact;

    const words = foldLatinExtendedAccents(lower)
      .replace(/[^\p{L}\s-]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean);
    // Only allow first-initial + surname fallback when the raw author actually has a single-letter first initial
    // (never let "MM Rahman" or "Kamran Ahmed" collide with "Md. Fayzur Rahman" or "Khawza Iftekhar Uddin Ahmed").
    if (words.length === 2 && words[0].length === 1) {
      const abbrev = `${words[0][0]} ${words[1]}`;
      if (ambiguousKnownAbbrev.has(abbrev)) return undefined;
      const ownerName = knownAbbrevOwnerMap.get(abbrev);
      const entry = knownAbbrevEntryMap.get(abbrev);
      if (ownerName && entry && isSameResearcherName(clean, ownerName)) {
        if (isStrictSameResearcherForAvatar(clean, ownerName)) {
          return entry;
        }
        return entry.mapped ? { mapped: entry.mapped } : undefined;
      }
    }
    return undefined;
  }

  function indexKnownCoAuthorProfile(
    fullName: string,
    mapped?: Omit<CoAuthorAffiliation, 'name' | 'isHomeInstitution'>,
    orcid?: string,
    scholarUserId?: string
  ) {
    const clean = fullName.trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    const prev = knownCoAuthorByName.get(lower);
    const mergedMapped =
      mapped && mapped.universityId !== 'unlisted' ? mapped : prev?.mapped;
    const mergedOrcid = orcid || prev?.orcid;
    const mergedUserId = scholarUserId || prev?.scholarUserId;
    if (!mergedMapped && !mergedOrcid && !mergedUserId) return;

    const entry = {
      ...(mergedMapped ? { mapped: mergedMapped } : {}),
      ...(mergedOrcid ? { orcid: mergedOrcid } : {}),
      ...(mergedUserId ? { scholarUserId: mergedUserId } : {}),
    };
    knownCoAuthorByName.set(lower, entry);

    const words = foldLatinExtendedAccents(lower)
      .replace(/[^\p{L}\s-]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean);
    if (words.length >= 2) {
      const firstInit = words[0][0];
      const last = words[words.length - 1];
      const abbrev = `${firstInit} ${last}`;
      const existingOwner = knownAbbrevOwnerMap.get(abbrev);
      if (existingOwner && existingOwner !== lower) {
        ambiguousKnownAbbrev.add(abbrev);
        knownAbbrevEntryMap.delete(abbrev);
      } else if (!ambiguousKnownAbbrev.has(abbrev)) {
        knownAbbrevOwnerMap.set(abbrev, lower);
        knownAbbrevEntryMap.set(abbrev, entry);
      }
    }
  }

  for (const w of strictScholarOaWorks) {
    const hasBangladeshiAuthor = (w.authorships || []).some((au: any) =>
      (au.institutions || []).some(
        (ins: any) => String(ins.country_code || '').toUpperCase() === 'BD'
      )
    );
    for (const a of w.authorships || []) {
      const aName = String(a.author?.display_name || '').trim();
      const aId = String(a.author?.id || '').replace(
        'https://openalex.org/',
        ''
      );
      if (!aName || isSameResearcherName(aName, targetName)) continue;
      const authorOrcid =
        (a.author?.orcid
          ? String(a.author.orcid)
              .replace(/^https?:\/\/orcid\.org\//i, '')
              .trim()
          : '') ||
        (aId ? coAuthorOrcidByOaId.get(aId) : '') ||
        '';
      const colMeta = lookupColleagueAvatarMeta(aName);

      for (const inst of a.institutions || []) {
        if (!inst?.display_name) continue;
        let dispName = String(inst.display_name);
        let cCode = String(inst.country_code || '');
        let shortId = String(inst.id || '').replace(
          'https://openalex.org/',
          ''
        );
        // Correct OpenAlex homonym where East West University (Dhaka, BD) is linked to East–West University (Chicago, US) on Bangladeshi papers
        if (
          (dispName === 'East–West University' || shortId === 'I4210135468') &&
          hasBangladeshiAuthor
        ) {
          dispName = 'East West University';
          cCode = 'BD';
          shortId = 'I885507782';
        }
        const mapped = await resolveInstitutionFromOfficialSources(
          dispName,
          cCode,
          shortId,
          geoCache
        );
        if (mapped.universityId !== 'unlisted' && aId) {
          if (!oaAuthorIdInstSet.has(aId)) {
            oaAuthorIdInstSet.set(aId, new Set());
          }
          oaAuthorIdInstSet.get(aId)!.add(mapped.universityId);
          if (!knownByOaAuthorId.has(aId)) {
            knownByOaAuthorId.set(aId, mapped);
          }
        }
        indexKnownCoAuthorProfile(
          aName,
          mapped.universityId !== 'unlisted' ? mapped : undefined,
          authorOrcid || undefined,
          colMeta?.userId
        );
      }

      if (
        (!Array.isArray(a.institutions) || a.institutions.length === 0) &&
        aId &&
        !knownByOaAuthorId.has(aId) &&
        coAuthorInstsFromAuthorsApi.has(aId)
      ) {
        const lastInsts = coAuthorInstsFromAuthorsApi.get(aId)!;
        for (const inst of lastInsts) {
          if (!inst?.display_name) continue;
          const shortId = String(inst.id || '').replace(
            'https://openalex.org/',
            ''
          );
          const mapped = await resolveInstitutionFromOfficialSources(
            String(inst.display_name),
            String(inst.country_code || ''),
            shortId,
            geoCache
          );
          if (mapped.universityId !== 'unlisted') {
            knownByOaAuthorId.set(aId, mapped);
            indexKnownCoAuthorProfile(
              aName,
              mapped,
              authorOrcid || undefined,
              colMeta?.userId
            );
            break;
          }
        }
      } else if (authorOrcid || colMeta?.userId) {
        indexKnownCoAuthorProfile(
          aName,
          undefined,
          authorOrcid || undefined,
          colMeta?.userId
        );
      }
    }
  }

  async function extractOaWorkDetails(w: any): Promise<{
    venue: string;
    sourceId?: string;
    sourceType: string;
    workType: string;
    authorshipRole: AuthorshipRole;
    openAccess: boolean;
    doi?: string;
    landingPageUrl?: string;
    year: number;
    coAuthors: CoAuthorAffiliation[];
    authorAffiliation?: CoAuthorAffiliation;
    authorPosition?: number;
  }> {
    const year = Number(w.publication_year) || 0;
    const source = w.primary_location?.source;
    const sourceId = source?.id
      ? String(source.id).replace('https://openalex.org/', '')
      : undefined;
    const venue = cleanVenueName(
      String(source?.display_name || w.type_crossref || 'Academic Venue')
    );
    const sourceType = String(source?.type || '').toLowerCase();
    const workType = String(w.type || '').toLowerCase();

    const authorships: any[] = Array.isArray(w.authorships)
      ? w.authorships
      : [];
    let authorshipRole: AuthorshipRole = 'Co-Author';
    const selfAuthorshipIdx = authorships.findIndex((a: any) => {
      const aId = String(a.author?.id || '').replace(
        'https://openalex.org/',
        ''
      );
      const aName = String(a.author?.display_name || '');
      return (
        openAlexAuthorIds.includes(aId) ||
        isSameResearcherName(aName, targetName)
      );
    });
    const selfAuthorship = selfAuthorshipIdx >= 0 ? authorships[selfAuthorshipIdx] : undefined;
    if (selfAuthorship?.author_position === 'first') {
      authorshipRole = 'First Author';
    } else if (
      selfAuthorship?.is_corresponding ||
      selfAuthorship?.author_position === 'last'
    ) {
      authorshipRole = 'Corresponding Author';
    }

    const hasBangladeshiAuthor = authorships.some((au: any) =>
      (au.institutions || []).some(
        (ins: any) => String(ins.country_code || '').toUpperCase() === 'BD'
      )
    );

    // Dynamic resolution of the researcher's own institutional affiliation on this work:
    let authorAffiliation: CoAuthorAffiliation | undefined = undefined;
    const selfRawInsts: any[] = Array.isArray(selfAuthorship?.institutions)
      ? selfAuthorship.institutions.filter((i: any) => i?.display_name)
      : [];
    const selfFilteredInsts = selfRawInsts.filter((inst: any) => {
      const dName = String(inst.display_name || '');
      if (/\bsystem$/i.test(dName) && selfRawInsts.length > 1) {
        return false;
      }
      return true;
    });
    const primarySelfInst = selfFilteredInsts[0] || selfRawInsts[0];
    if (primarySelfInst) {
      let dispName = String(primarySelfInst.display_name);
      let cCode = String(primarySelfInst.country_code || '');
      let shortId = String(primarySelfInst.id || '').replace(
        'https://openalex.org/',
        ''
      );
      if (
        (dispName === 'East–West University' || shortId === 'I4210135468') &&
        hasBangladeshiAuthor
      ) {
        dispName = 'East West University';
        cCode = 'BD';
        shortId = 'I885507782';
      }
      const mapped = await resolveInstitutionFromOfficialSources(
        dispName,
        cCode,
        shortId,
        geoCache
      );
      authorAffiliation = {
        name: targetName,
        ...mapped,
        isHomeInstitution: mapped.universityId === homeMapped.universityId,
      };
    }

    const coAuthors: CoAuthorAffiliation[] = [];
    const seenAuthorInstKeys = new Set<string>();

    for (const a of authorships) {
      const aName = String(a.author?.display_name || '').trim();
      const aId = String(a.author?.id || '').replace(
        'https://openalex.org/',
        ''
      );
      if (
        !aName ||
        /\b(?:university|universidad|universite|universitat|institute|society|academy|association|foundation|consortium|committee|editorial|collaboration|council|ministry|department|faculty|laboratory|hospital|publishing)\b/i.test(
          aName
        ) ||
        (aId && openAlexAuthorIds.includes(aId)) ||
        isSameResearcherName(aName, targetName)
      ) {
        continue;
      }
      const cleanOrcid =
        (a.author?.orcid
          ? String(a.author.orcid)
              .replace(/^https?:\/\/orcid\.org\//i, '')
              .trim()
          : '') ||
        (aId ? coAuthorOrcidByOaId.get(aId) : '') ||
        '';

      const rawInsts: any[] = Array.isArray(a.institutions)
        ? a.institutions.filter((i: any) => i?.display_name)
        : [];

      // Filter out redundant "... System" wrapper entries when the actual university is also present on the same author
      const filteredInsts = rawInsts.filter((inst: any) => {
        const dName = String(inst.display_name || '');
        if (/\bsystem$/i.test(dName) && rawInsts.length > 1) {
          return false;
        }
        return true;
      });

      if (filteredInsts.length > 0) {
        for (const inst of filteredInsts) {
          let dispName = String(inst.display_name);
          let cCode = String(inst.country_code || '');
          let shortId = String(inst.id || '').replace(
            'https://openalex.org/',
            ''
          );
          if (
            (dispName === 'East–West University' || shortId === 'I4210135468') &&
            hasBangladeshiAuthor
          ) {
            dispName = 'East West University';
            cCode = 'BD';
            shortId = 'I885507782';
          }
          const mapped = await resolveInstitutionFromOfficialSources(
            dispName,
            cCode,
            shortId,
            geoCache
          );
          const dedupKey = `${aName.toLowerCase()}::${mapped.universityId}`;
          if (seenAuthorInstKeys.has(dedupKey)) continue;
          seenAuthorInstKeys.add(dedupKey);
          const colMeta = lookupColleagueAvatarMeta(aName, mapped.countryCode);
          coAuthors.push({
            name: aName,
            ...mapped,
            isHomeInstitution: mapped.universityId === homeMapped.universityId,
            ...(cleanOrcid ? { orcid: cleanOrcid } : {}),
            ...(colMeta?.userId ? { scholarUserId: colMeta.userId } : {}),
          });
        }
      } else {
        // Author has no explicit institutions[] on this work:
        // 1) Parse raw_affiliation_strings / countries[] first
        let mapped: Omit<
          CoAuthorAffiliation,
          'name' | 'isHomeInstitution'
        > | null = null;

        const rawAffilInfo = extractInstitutionFromRawAffiliations(
          a.raw_affiliation_strings,
          a.countries
        );
        if (rawAffilInfo?.institutionName) {
          const rawCacheKey = `${rawAffilInfo.institutionName
            .toLowerCase()
            .trim()}::${(rawAffilInfo.countryCode || '').toUpperCase()}`;
          if (
            officialInstitutionGeoCache.has(rawCacheKey) ||
            rawAffilFallbackLookups < 5
          ) {
            if (!officialInstitutionGeoCache.has(rawCacheKey)) {
              rawAffilFallbackLookups++;
            }
            const resolvedFromRaw = await resolveInstitutionFromOfficialSources(
              rawAffilInfo.institutionName,
              rawAffilInfo.countryCode || '',
              undefined,
              geoCache
            );
            if (resolvedFromRaw.universityId !== 'unlisted') {
              mapped = resolvedFromRaw;
              if (aId && !knownByOaAuthorId.has(aId)) {
                knownByOaAuthorId.set(aId, resolvedFromRaw);
              }
            }
          }
        }
        if (!mapped && aId && knownByOaAuthorId.has(aId)) {
          mapped = knownByOaAuthorId.get(aId)!;
        }
        if (!mapped) {
          mapped = matchAuthorToSidebar(aName);
        }
        const inferredCountryCode = rawAffilInfo?.countryCode
          ? rawAffilInfo.countryCode.trim().toUpperCase()
          : '';
        if (
          !mapped &&
          inferredCountryCode &&
          inferredCountryCode !== 'UN'
        ) {
          const geo = getCountryGeoInfo(inferredCountryCode);
          if (geo) {
            mapped = {
              universityId: 'unlisted',
              universityName: 'Independent / Unlisted',
              city: geo.country,
              country: geo.country,
              countryCode: inferredCountryCode,
              continent: geo.continent,
              lat: geo.lat,
              lng: geo.lng,
            };
          }
        }

        const dedupKey = `${aName.toLowerCase()}::${
          mapped?.universityId || 'unlisted'
        }::${mapped?.countryCode || 'UN'}`;
        if (seenAuthorInstKeys.has(dedupKey)) continue;
        seenAuthorInstKeys.add(dedupKey);

        const colMeta = lookupColleagueAvatarMeta(aName, mapped?.countryCode);
        if (mapped) {
          if (mapped.universityId !== 'unlisted') {
            indexKnownCoAuthorProfile(
              aName,
              mapped,
              cleanOrcid || undefined,
              colMeta?.userId
            );
          }
          coAuthors.push({
            name: aName,
            ...mapped,
            isHomeInstitution:
              mapped.universityId !== 'unlisted' &&
              mapped.universityId === homeMapped.universityId,
            ...(cleanOrcid ? { orcid: cleanOrcid } : {}),
            ...(colMeta?.userId ? { scholarUserId: colMeta.userId } : {}),
          });
        } else {
          coAuthors.push({
            name: aName,
            universityId: 'unlisted',
            universityName: 'Independent / Unlisted',
            city: 'Unlisted',
            country: 'Unlisted',
            countryCode: 'UN',
            continent: 'Asia',
            lat: 0,
            lng: 0,
            isHomeInstitution: false,
            ...(cleanOrcid ? { orcid: cleanOrcid } : {}),
            ...(colMeta?.userId ? { scholarUserId: colMeta.userId } : {}),
          });
        }
      }
    }

    const rawLanding = w.primary_location?.landing_page_url
      ? String(w.primary_location.landing_page_url)
      : undefined;
    const cleanDoi = w.doi
      ? String(w.doi).replace('https://doi.org/', '')
      : undefined;

    return {
      venue,
      sourceId,
      sourceType,
      workType,
      authorshipRole,
      openAccess: Boolean(w.open_access?.is_oa),
      doi: cleanDoi,
      landingPageUrl:
        (cleanDoi ? `https://doi.org/${cleanDoi}` : undefined) || rawLanding,
      year,
      coAuthors,
      authorAffiliation,
      ...(selfAuthorshipIdx >= 0 ? { authorPosition: selfAuthorshipIdx } : {}),
    };
  }

  function parseScholarCoAuthors(authorsText: string): CoAuthorAffiliation[] {
    const rawAuthorParts = authorsText
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && s !== '...' && !isSameResearcherName(s, targetName));

    const coAuthors: CoAuthorAffiliation[] = [];
    const seenCoAuthorNames = new Set<string>();

    for (const rawAuth of rawAuthorParts) {
      const lower = rawAuth.toLowerCase().trim();
      if (seenCoAuthorNames.has(lower)) continue;
      seenCoAuthorNames.add(lower);

      const knownEntry = resolveKnownCoAuthorStrict(rawAuth);

      const matchedInst = matchAuthorToSidebar(rawAuth) || knownEntry?.mapped;
      const colMeta = lookupColleagueAvatarMeta(
        rawAuth,
        matchedInst?.countryCode || homeMapped.countryCode
      );
      const resolvedUserId = colMeta?.userId || knownEntry?.scholarUserId;
      const resolvedOrcid = knownEntry?.orcid;

      if (matchedInst) {
        coAuthors.push({
          name: rawAuth,
          ...matchedInst,
          isHomeInstitution:
            matchedInst.universityId === homeMapped.universityId,
          ...(resolvedOrcid ? { orcid: resolvedOrcid } : {}),
          ...(resolvedUserId ? { scholarUserId: resolvedUserId } : {}),
        });
      } else {
        coAuthors.push({
          name: rawAuth,
          universityId: 'unlisted',
          universityName: 'Independent / Unlisted',
          city: 'Unlisted',
          country: 'Unlisted',
          countryCode: 'UN',
          continent: 'Asia',
          lat: 0,
          lng: 0,
          isHomeInstitution: false,
          ...(resolvedOrcid ? { orcid: resolvedOrcid } : {}),
          ...(resolvedUserId ? { scholarUserId: resolvedUserId } : {}),
        });
      }
    }
    return coAuthors;
  }

  // 6. Build finalPublications strictly from verified peer-reviewed journal & conference papers!
  const finalPublications: Publication[] = [];
  const normalizeTitleDedup = (t: string): string =>
    normalizeUnicodeTitleKey(t) || t.toLowerCase().trim();
  const publishedTitleKeys = new Set<string>();
  const consumedOaWorks = new Set<any>();

  let rawAffilFallbackLookups = 0;

  async function prewarmOpenAlexWorksVenuesAndAffils(works: any[]) {
    const venuesToWarm = new Set<string>();
    const affilsToWarm = new Map<string, { name: string; countryCode: string }>();

    for (const w of works) {
      const src = w.primary_location?.source;
      const srcId = src?.id
        ? String(src.id).replace('https://openalex.org/', '')
        : '';
      const rawVenue = cleanVenueName(
        String(
          src?.display_name ||
            w.primary_location?.raw_source_name ||
            w.biblio?.container_title ||
            ''
        )
      );
      if (
        venuesToWarm.size < 20 &&
        rawVenue &&
        rawVenue !== 'Academic Venue' &&
        (!srcId || !sourceMetricsCache.has(srcId)) &&
        !officialSourceByNameCache.has(rawVenue.toLowerCase())
      ) {
        const wType = classifyPublicationType(
          String(src?.type || ''),
          String(w.type || ''),
          rawVenue,
          String(w.title || '')
        );
        if (wType === 'Journal' || wType === 'Review') {
          venuesToWarm.add(rawVenue);
        }
      }

      if (affilsToWarm.size < 24) {
        for (const a of w.authorships || []) {
          if (affilsToWarm.size >= 24) break;
          if (Array.isArray(a.institutions) && a.institutions.length > 0) {
            continue;
          }
          const rawAffilInfo = extractInstitutionFromRawAffiliations(
            a.raw_affiliation_strings,
            a.countries
          );
          if (rawAffilInfo?.institutionName) {
            const cCode = (rawAffilInfo.countryCode || '').toUpperCase();
            const key = `${rawAffilInfo.institutionName
              .toLowerCase()
              .trim()}::${cCode}`;
            if (
              !officialInstitutionGeoCache.has(key) &&
              !affilsToWarm.has(key)
            ) {
              affilsToWarm.set(key, {
                name: rawAffilInfo.institutionName,
                countryCode: cCode,
              });
            }
          }
        }
      }

      if (venuesToWarm.size >= 20 && affilsToWarm.size >= 24) break;
    }

    const warmTasks: Promise<unknown>[] = [
      ...Array.from(venuesToWarm).map((v) =>
        resolveOfficialJournalMetricsByVenue(v).catch(() => undefined)
      ),
      ...Array.from(affilsToWarm.values()).map((a) =>
        resolveInstitutionFromOfficialSources(
          a.name,
          a.countryCode,
          undefined,
          geoCache
        ).catch(() => undefined)
      ),
    ];

    if (warmTasks.length > 0) {
      await Promise.race([
        Promise.allSettled(warmTasks),
        new Promise<void>((resolve) => setTimeout(resolve, 2000)),
      ]);
    }
  }

  async function appendOpenAlexWorkAsPublication(w: any, idx: number) {
    const title = String(
      w.title || w.display_name || `Publication #${idx + 1}`
    ).trim();
    const titleKey = normalizeTitleDedup(title);
    if (!title || (titleKey && publishedTitleKeys.has(titleKey))) return;

    const oaDetails = await extractOaWorkDetails(w);
    const citations = Number(w.cited_by_count) || 0;

    if (
      shouldExcludeNonPaperRecord({
        title,
        venue: oaDetails.venue,
        workType: oaDetails.workType,
        sourceType: oaDetails.sourceType,
        citations,
        year: oaDetails.year,
      })
    ) {
      return;
    }

    const type = classifyPublicationType(
      oaDetails.sourceType,
      oaDetails.workType,
      oaDetails.venue,
      title
    );
    let srcMetrics =
      (oaDetails.sourceId
        ? sourceMetricsCache.get(oaDetails.sourceId)
        : undefined) ||
      (oaDetails.venue !== 'Academic Venue'
        ? officialSourceByNameCache.get(oaDetails.venue.toLowerCase())
        : undefined);
    if (
      !srcMetrics &&
      oaDetails.venue &&
      oaDetails.venue !== 'Academic Venue' &&
      (type === 'Journal' || type === 'Review')
    ) {
      srcMetrics =
        (await resolveOfficialJournalMetricsByVenue(oaDetails.venue)) ||
        undefined;
      if (srcMetrics) {
        if (oaDetails.sourceId) {
          sourceMetricsCache.set(oaDetails.sourceId, srcMetrics);
        }
        if (oaDetails.venue) {
          officialSourceByNameCache.set(oaDetails.venue.toLowerCase(), srcMetrics);
        }
      }
    }
    const quartile = classifyQuartileFromOfficialMetrics(
      type,
      oaDetails.venue,
      srcMetrics
    );
    const paperUrl =
      oaDetails.landingPageUrl ||
      `https://scholar.google.com/scholar?q=${encodeURIComponent(title)}`;

    if (titleKey) publishedTitleKeys.add(titleKey);
    finalPublications.push({
      id: String(w.id || `oa-${idx}`).replace('https://openalex.org/', ''),
      title,
      year: oaDetails.year || 0,
      citations,
      venue: oaDetails.venue,
      quartile,
      type,
      authorshipRole: oaDetails.authorshipRole,
      openAccess: oaDetails.openAccess,
      doi: oaDetails.doi,
      url: paperUrl,
      coAuthors: oaDetails.coAuthors,
      authorAffiliation: oaDetails.authorAffiliation,
      ...(typeof oaDetails.authorPosition === 'number'
        ? { authorPosition: oaDetails.authorPosition }
        : {}),
      impactFactor:
        quartile !== 'Unranked'
          ? getJournalImpactFactor(
              oaDetails.venue,
              type,
              srcMetrics?.twoYrMeanCitedness
            )
          : undefined,
    });
  }

  if (scraped && scraped.publications.length > 0) {
    // Pass 1: Parallel Crossref + Zero-Credit OpenAlex DOI + Google Scholar Detail recovery
    // for unmatched GS papers (especially papers with truncated `...` author lists or missing/truncated venues)
    const crossrefByGsIndex = new Map<number, CrossrefMatchedWork>();
    const gsDetailByGsIndex = new Map<
      number,
      { authorsText?: string; venue?: string; year?: number }
    >();

    const unmatchedIndices = scraped.publications
      .map((pub, idx) => {
        const isTruncatedAuthors =
          pub.authorsText.includes('...') || pub.authorsText.includes('…');
        const isMissingOrTruncVenue =
          !pub.venueText ||
          pub.venueText === 'Academic Venue' ||
          pub.venueText.endsWith('...') ||
          pub.venueText.endsWith('…');
        return {
          idx,
          pub,
          priority:
            (isTruncatedAuthors ? 1000 : 0) +
            (isMissingOrTruncVenue ? 500 : 0) +
            Math.min(400, pub.citations),
        };
      })
      .filter((x) => !gsMatchedOaWorkByIndex.has(x.idx))
      .sort((a, b) => b.priority - a.priority || b.pub.year - a.pub.year);

    const crossrefCandidates = unmatchedIndices.slice(0, 36);
    if (crossrefCandidates.length > 0) {
      const crQueue = [...crossrefCandidates];
      const crConcurrency = 6;
      const crDeadline = Date.now() + 6200;
      await Promise.all(
        Array.from({ length: Math.min(crConcurrency, crQueue.length) }, async () => {
          while (crQueue.length > 0 && Date.now() < crDeadline) {
            const item = crQueue.shift();
            if (!item) break;
            const cr = await queryCrossrefWorkByTitle(
              item.pub.title,
              targetName,
              item.pub.year
            );
            if (cr) {
              crossrefByGsIndex.set(item.idx, cr);
            }
          }
        })
      );
    }

    // Pass 2: For every DOI recovered via Crossref, fetch the 0-credit OpenAlex DOI singleton
    // to upgrade the paper with full OpenAlex authorships + ROR institutions + official source ISSN!
    const doiLookupEntries = [...crossrefByGsIndex.entries()]
      .filter(([, cr]) => Boolean(cr.doi))
      .slice(0, 28);
    if (doiLookupEntries.length > 0) {
      const doiQueue = [...doiLookupEntries];
      const doiDeadline = Date.now() + 4500;
      const doiWorkers = 6;
      await Promise.all(
        Array.from({ length: Math.min(doiWorkers, doiQueue.length) }, async () => {
          while (doiQueue.length > 0 && Date.now() < doiDeadline) {
            const entry = doiQueue.shift();
            if (!entry) break;
            const [gIdx, cr] = entry;
            if (!cr.doi) continue;
            const oaWork = await fetchOpenAlexJson(
              `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(
                cr.doi
              )}`,
              2400
            );
            if (oaWork?.id && Array.isArray(oaWork.authorships) && oaWork.authorships.length > 0) {
              gsMatchedOaWorkByIndex.set(gIdx, oaWork);
              const srcId = oaWork.primary_location?.source?.id
                ? String(oaWork.primary_location.source.id).replace(
                    'https://openalex.org/',
                    ''
                  )
                : '';
              const srcIssns: string[] = Array.isArray(oaWork.primary_location?.source?.issn)
                ? oaWork.primary_location.source.issn
                : cr.issns || [];
              const srcName = cleanVenueName(
                String(oaWork.primary_location?.source?.display_name || cr.venue || '')
              );
              const scimagoHit = scimagoSjrIndex.lookup({
                venue: srcName,
                issns: srcIssns,
              });
              if (srcId && scimagoHit && !sourceMetricsCache.has(srcId)) {
                sourceMetricsCache.set(srcId, {
                  id: srcId,
                  display_name: scimagoHit.title,
                  type: scimagoHit.type,
                  issn_l: scimagoHit.issns[0] || srcIssns[0] || null,
                  issns: scimagoHit.issns.length > 0 ? scimagoHit.issns : srcIssns,
                  is_in_doaj: Boolean(oaWork.primary_location?.source?.is_in_doaj),
                  is_core: true,
                  twoYrMeanCitedness: scimagoHit.cites2yr,
                  hIndex: scimagoHit.hIndex,
                  worksCount: 0,
                  scimagoQuartile: scimagoHit.quartile,
                  scimagoType: scimagoHit.type,
                  scimagoSjr: scimagoHit.sjr,
                });
              }
            }
          }
        })
      );
    }

    // Pass 3: Sparingly recover missing venue/authors ONLY for small profiles when Scholar direct is fast & unblocked
    // so we never trigger IP rate-limiting bursts with 12+ extra citation-detail requests per search.
    const stillTruncated =
      scraped.publications.length < 100 &&
      !scholarDirectController.isBlocked() &&
      scholarDirectController.getCurrentDelayMs() <= 2000
        ? unmatchedIndices
            .filter((x) => {
              if (gsMatchedOaWorkByIndex.has(x.idx)) return false;
              const cr = crossrefByGsIndex.get(x.idx);
              if (cr?.authors && cr.authors.length > 0 && cr.venue) return false;
              const hasTruncAuthors =
                x.pub.authorsText.includes('...') || x.pub.authorsText.includes('…');
              const hasMissingVenue =
                !x.pub.venueText ||
                x.pub.venueText === 'Academic Venue' ||
                x.pub.venueText.endsWith('...') ||
                x.pub.venueText.endsWith('…');
              return Boolean(x.pub.scholarUrl) && (hasTruncAuthors || hasMissingVenue);
            })
            .slice(0, 3)
        : [];

    if (stillTruncated.length > 0) {
      const gsDetailDeadline = Date.now() + 4500;
      for (const item of stillTruncated) {
        if (Date.now() >= gsDetailDeadline || scholarDirectController.isBlocked()) break;
        if (!item.pub.scholarUrl) continue;
        const detail = await fetchScholarCitationDetail(item.pub.scholarUrl);
        if (detail) {
          gsDetailByGsIndex.set(item.idx, detail);
        }
      }
    }

    // Pre-warm unique uncached journal venues across BOTH matched and unmatched GS papers
    // (SCImago SJR 2025 hits resolve in 0ms; remaining uncached journals query OpenAlex/Crossref strictly)
    const candidateVenues = new Map<string, string | undefined>();
    const gsIndicesByCitations = scraped.publications
      .map((pub, idx) => ({ idx, citations: pub.citations }))
      .sort((a, b) => b.citations - a.citations);
    for (const { idx: gIdx } of gsIndicesByCitations) {
      const gsPub = scraped.publications[gIdx];
      const matchedOa = gsMatchedOaWorkByIndex.get(gIdx);
      const cr = crossrefByGsIndex.get(gIdx);
      const detail = gsDetailByGsIndex.get(gIdx);
      const oaSrc = matchedOa?.primary_location?.source;
      const oaSrcId = oaSrc?.id
        ? String(oaSrc.id).replace('https://openalex.org/', '')
        : '';
      if (oaSrcId && sourceMetricsCache.has(oaSrcId)) continue;
      const oaSrcName =
        oaSrc?.display_name && String(oaSrc?.type || '').toLowerCase() !== 'repository'
          ? cleanVenueName(String(oaSrc.display_name))
          : '';
      const v =
        oaSrcName ||
        cr?.venue ||
        detail?.venue ||
        cleanVenueName(gsPub.venueText || '');
      const t = classifyPublicationType(
        String(oaSrc?.type || '').toLowerCase(),
        String(matchedOa?.type || cr?.workType || '').toLowerCase(),
        v,
        gsPub.title
      );
      const issnHint = oaSrc?.issn_l || oaSrc?.issn?.[0] || cr?.issn;
      if (
        (t === 'Journal' || t === 'Review') &&
        v &&
        v !== 'Academic Venue' &&
        !scimagoSjrIndex.lookup({ venue: v, issns: issnHint ? [issnHint] : undefined }) &&
        !officialSourceByNameCache.has(v.toLowerCase())
      ) {
        if (!candidateVenues.has(v)) {
          candidateVenues.set(v, issnHint);
        }
        if (candidateVenues.size >= 28) break;
      }
    }
    if (candidateVenues.size > 0) {
      await Promise.race([
        Promise.allSettled(
          Array.from(candidateVenues.entries()).map(([v, issnHint]) =>
            resolveOfficialJournalMetricsByVenue(v, issnHint).catch(() => undefined)
          )
        ),
        new Promise<void>((resolve) => setTimeout(resolve, 3500)),
      ]);
    }

    for (let gIdx = 0; gIdx < scraped.publications.length; gIdx++) {
      const gsPub = scraped.publications[gIdx];
      const matchedOaWork = gsMatchedOaWorkByIndex.get(gIdx);
      const crossref = crossrefByGsIndex.get(gIdx) || null;
      const gsDetail = gsDetailByGsIndex.get(gIdx) || null;

      if (matchedOaWork) {
        consumedOaWorks.add(matchedOaWork);
        const oaDetails = await extractOaWorkDetails(matchedOaWork);
        // Never overwrite a real Google Scholar conference/journal/book venue with an OpenAlex repository name (e.g. arXiv/HAL)
        const oaVenueIsRepo =
          oaDetails.sourceType === 'repository' ||
          /\b(?:arxiv|biorxiv|medrxiv|hal\s|pubmed\s+central|europe\s+pmc|citeseerx|zenodo)\b/i.test(
            oaDetails.venue || ''
          );
        const cleanGsVenue = cleanVenueName(
          gsDetail?.venue || crossref?.venue || gsPub.venueText || ''
        );
        const venue = cleanVenueName(
          !oaVenueIsRepo &&
            oaDetails.venue &&
            oaDetails.venue !== 'Academic Venue'
            ? oaDetails.venue
            : cleanGsVenue &&
              cleanGsVenue !== 'Academic Venue' &&
              !cleanGsVenue.endsWith('...')
            ? cleanGsVenue
            : oaDetails.venue || cleanGsVenue || 'Academic Venue'
        );

        const year = gsPub.year || oaDetails.year || crossref?.year || gsDetail?.year || 0;
        const citations = gsPub.citations;

        // Exclude only genuine non-paper items (datasets, patents, errata, theses) — never drop real GS papers due to OpenAlex repository/preprint tags
        if (
          shouldExcludeNonPaperRecord({
            title: gsPub.title,
            venue,
            workType: oaDetails.workType,
            sourceType: oaDetails.sourceType,
            citations,
            year,
            fromGoogleScholar: true,
          })
        ) {
          continue;
        }

        const oaSourceIssns: string[] = [];
        if (matchedOaWork.primary_location?.source?.issn_l) {
          oaSourceIssns.push(String(matchedOaWork.primary_location.source.issn_l));
        }
        if (Array.isArray(matchedOaWork.primary_location?.source?.issn)) {
          oaSourceIssns.push(
            ...matchedOaWork.primary_location.source.issn.map((x: any) => String(x))
          );
        }
        if (crossref?.issns) oaSourceIssns.push(...crossref.issns);

        const scimagoDirect = scimagoSjrIndex.lookup({
          venue,
          issns: oaSourceIssns,
        });
        const cachedSrcMetrics =
          (oaDetails.sourceId
            ? sourceMetricsCache.get(oaDetails.sourceId)
            : undefined) || officialSourceByNameCache.get(venue.toLowerCase());
        const srcMetrics: OfficialJournalMetrics | undefined = scimagoDirect
          ? {
              ...(cachedSrcMetrics || {
                id: oaDetails.sourceId || `SCIMAGO:${scimagoDirect.issns[0] || venue}`,
                display_name: scimagoDirect.title,
                worksCount: 0,
              }),
              type: scimagoDirect.type,
              issn_l: scimagoDirect.issns[0] || cachedSrcMetrics?.issn_l || null,
              issns:
                scimagoDirect.issns.length > 0
                  ? scimagoDirect.issns
                  : cachedSrcMetrics?.issns || oaSourceIssns,
              is_core: true,
              twoYrMeanCitedness: scimagoDirect.cites2yr,
              hIndex: scimagoDirect.hIndex,
              scimagoQuartile: scimagoDirect.quartile,
              scimagoType: scimagoDirect.type,
              scimagoSjr: scimagoDirect.sjr,
            }
          : cachedSrcMetrics;

        const effectiveSourceType = oaVenueIsRepo ? '' : oaDetails.sourceType;
        const type = classifyPublicationType(
          effectiveSourceType,
          oaDetails.workType,
          venue,
          gsPub.title
        );
        const quartile = classifyQuartileFromOfficialMetrics(
          type,
          venue,
          srcMetrics
        );

        // If OpenAlex returned 0 co-authors on a multi-author GS paper, recover co-authors from GS detail or GS text
        const effectiveCoAuthors =
          oaDetails.coAuthors.length > 0
            ? oaDetails.coAuthors
            : parseScholarCoAuthors(gsDetail?.authorsText || gsPub.authorsText);

        const paperUrl =
          oaDetails.landingPageUrl ||
          crossref?.url ||
          gsPub.scholarUrl ||
          `https://scholar.google.com/scholar?q=${encodeURIComponent(
            gsPub.title
          )}`;

        const gsKey = normalizeTitleDedup(gsPub.title);
        if (gsKey) publishedTitleKeys.add(gsKey);
        finalPublications.push({
          id: `gs-${gIdx}`,
          title: gsPub.title,
          year,
          citations,
          venue,
          quartile,
          type,
          authorshipRole: oaDetails.authorshipRole,
          openAccess: oaDetails.openAccess,
          doi: oaDetails.doi || crossref?.doi,
          url: paperUrl,
          coAuthors: effectiveCoAuthors,
          authorAffiliation: oaDetails.authorAffiliation,
          ...(typeof oaDetails.authorPosition === 'number'
            ? { authorPosition: oaDetails.authorPosition }
            : {}),
          impactFactor:
            quartile !== 'Unranked'
              ? getJournalImpactFactor(
                  venue,
                  type,
                  srcMetrics?.twoYrMeanCitedness
                )
              : undefined,
        });
      } else {
        const cleanVenue = cleanVenueName(
          crossref?.venue || gsDetail?.venue || gsPub.venueText || 'Academic Venue'
        );

        if (
          shouldExcludeNonPaperRecord({
            title: gsPub.title,
            venue: cleanVenue,
            workType: crossref?.workType,
            citations: gsPub.citations,
            year: gsPub.year || crossref?.year || gsDetail?.year || 0,
            fromGoogleScholar: true,
          })
        ) {
          continue;
        }

        // Recover full co-author list: prefer complete Crossref author list > full GS detail authors > GS listing authors
        let coAuthors: CoAuthorAffiliation[];
        let authorshipRole: AuthorshipRole = detectFirstAuthorFromGsText(
          gsDetail?.authorsText || gsPub.authorsText,
          targetName,
          isSameResearcherName
        );
        let authorPosition: number | undefined = undefined;
        if (crossref?.authors && crossref.authors.length > 0) {
          const crSelfIdx = crossref.authors.findIndex((a) =>
            Boolean(a?.name && isSameResearcherName(a.name, targetName))
          );
          if (crSelfIdx >= 0) {
            authorPosition = crSelfIdx;
          }
          if (isSameResearcherName(crossref.authors[0].name, targetName)) {
            authorshipRole = 'First Author';
          }
          coAuthors = [];
          const seenCrNames = new Set<string>();
          for (const crAuth of crossref.authors) {
            if (!crAuth.name || isSameResearcherName(crAuth.name, targetName)) {
              continue;
            }
            const lower = crAuth.name.toLowerCase().trim();
            if (seenCrNames.has(lower)) continue;
            seenCrNames.add(lower);

            const knownEntry = resolveKnownCoAuthorStrict(crAuth.name);

            let matchedInst = matchAuthorToSidebar(crAuth.name) || knownEntry?.mapped;
            if (!matchedInst && crAuth.affiliations.length > 0) {
              const rawAffInfo = extractInstitutionFromRawAffiliations(
                crAuth.affiliations,
                undefined
              );
              if (rawAffInfo?.institutionName && rawAffilFallbackLookups < 10) {
                rawAffilFallbackLookups++;
                const resolved = await resolveInstitutionFromOfficialSources(
                  rawAffInfo.institutionName,
                  rawAffInfo.countryCode || '',
                  undefined,
                  geoCache
                );
                if (resolved.universityId !== 'unlisted') {
                  matchedInst = resolved;
                }
              }
            }
            const colMeta = lookupColleagueAvatarMeta(
              crAuth.name,
              matchedInst?.countryCode || homeMapped.countryCode
            );
            const resolvedUserId = colMeta?.userId || knownEntry?.scholarUserId;
            const resolvedOrcid = crAuth.orcid || knownEntry?.orcid;

            if (matchedInst) {
              coAuthors.push({
                name: crAuth.name,
                ...matchedInst,
                isHomeInstitution:
                  matchedInst.universityId === homeMapped.universityId,
                ...(resolvedOrcid ? { orcid: resolvedOrcid } : {}),
                ...(resolvedUserId ? { scholarUserId: resolvedUserId } : {}),
              });
            } else {
              coAuthors.push({
                name: crAuth.name,
                universityId: 'unlisted',
                universityName: 'Independent / Unlisted',
                city: 'Unlisted',
                country: 'Unlisted',
                countryCode: 'UN',
                continent: 'Asia',
                lat: 0,
                lng: 0,
                isHomeInstitution: false,
                ...(resolvedOrcid ? { orcid: resolvedOrcid } : {}),
                ...(resolvedUserId ? { scholarUserId: resolvedUserId } : {}),
              });
            }
          }
        } else {
          const rawAuthorParts = (gsDetail?.authorsText || gsPub.authorsText || '')
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s && s !== '...');
          const gsSelfIdx = rawAuthorParts.findIndex((s) =>
            isSameResearcherName(s, targetName)
          );
          if (gsSelfIdx >= 0) {
            authorPosition = gsSelfIdx;
          }
          coAuthors = parseScholarCoAuthors(
            gsDetail?.authorsText || gsPub.authorsText
          );
        }

        const type = classifyPublicationType(
          '',
          crossref?.workType || '',
          cleanVenue,
          gsPub.title
        );
        const scimagoDirect = scimagoSjrIndex.lookup({
          venue: cleanVenue,
          issns: crossref?.issns || (crossref?.issn ? [crossref.issn] : undefined),
        });
        const srcMetrics: OfficialJournalMetrics | undefined = scimagoDirect
          ? {
              id: scimagoDirect.issns[0]
                ? `SCIMAGO:${scimagoDirect.issns[0]}`
                : `SCIMAGO:${cleanVenue.toLowerCase()}`,
              display_name: scimagoDirect.title,
              type: scimagoDirect.type,
              issn_l: scimagoDirect.issns[0] || crossref?.issn || null,
              issns:
                scimagoDirect.issns.length > 0
                  ? scimagoDirect.issns
                  : crossref?.issns || [],
              is_in_doaj: false,
              is_core: true,
              twoYrMeanCitedness: scimagoDirect.cites2yr,
              hIndex: scimagoDirect.hIndex,
              worksCount: 0,
              scimagoQuartile: scimagoDirect.quartile,
              scimagoType: scimagoDirect.type,
              scimagoSjr: scimagoDirect.sjr,
            }
          : officialSourceByNameCache.get(cleanVenue.toLowerCase());
        const quartile = classifyQuartileFromOfficialMetrics(
          type,
          cleanVenue,
          srcMetrics
        );
        const paperUrl =
          crossref?.url ||
          gsPub.scholarUrl ||
          `https://scholar.google.com/scholar?q=${encodeURIComponent(
            gsPub.title
          )}`;

        const gsKey = normalizeTitleDedup(gsPub.title);
        if (gsKey) publishedTitleKeys.add(gsKey);
        finalPublications.push({
          id: `gs-${gIdx}`,
          title: gsPub.title,
          year: gsPub.year || crossref?.year || gsDetail?.year || 0,
          citations: gsPub.citations,
          venue: cleanVenue,
          quartile,
          type,
          authorshipRole,
          openAccess: Boolean(srcMetrics?.is_in_doaj),
          doi: crossref?.doi,
          url: paperUrl,
          coAuthors,
          ...(typeof authorPosition === 'number' ? { authorPosition } : {}),
          impactFactor:
            quartile !== 'Unranked'
              ? getJournalImpactFactor(
                  cleanVenue,
                  type,
                  srcMetrics?.twoYrMeanCitedness
                )
              : undefined,
        });
      }
    }
  } else {
    await prewarmOpenAlexWorksVenuesAndAffils(strictScholarOaWorks);
    for (let idx = 0; idx < strictScholarOaWorks.length; idx++) {
      await appendOpenAlexWorkAsPublication(strictScholarOaWorks[idx], idx);
    }

    // Merge live runtime works digests (recorded dynamically for any analyzed scholar) only when live Google Scholar scraping was unavailable
    const effectiveLookupId = cleanScholarId || userIdInput || effectiveUserId;
    const storeDigest =
      bundledMirrorDigests[effectiveLookupId] ||
      (effectiveLookupId ? (bundledMirrorDigests as any)[`scholar-${effectiveLookupId}`] : undefined);

    const digestName = String(
      (storeDigest as any)?.name || (storeDigest as any)?.authorName || ''
    ).trim();
    const isStoreDigestMatching =
      digestName && targetName
        ? isSameResearcherName(digestName, targetName)
        : true;

    const verifiedSnapForId = cleanScholarId
      ? verifiedSnapshot[cleanScholarId]?.profile || verifiedSnapshot[cleanScholarId]
      : undefined;
    const isVerifiedSnapMatching =
      verifiedSnapForId?.name && targetName
        ? isSameResearcherName(verifiedSnapForId.name, targetName)
        : Boolean(verifiedSnapForId?.publications?.length);
    const verifiedSnapWorks =
      isVerifiedSnapMatching && Array.isArray(verifiedSnapForId?.publications)
        ? verifiedSnapForId.publications
        : [];

    const candidateStoreWorks =
      verifiedSnapWorks.length > 0
        ? verifiedSnapWorks
        : (isStoreDigestMatching ? storeDigest?.works : []) || [];
    for (let sIdx = 0; sIdx < candidateStoreWorks.length; sIdx++) {
      const sw: any = candidateStoreWorks[sIdx];
      const sTitle = String(sw.title || '').trim();
      const sKey = normalizeTitleDedup(sTitle);
      if (sKey && !publishedTitleKeys.has(sKey)) {
        publishedTitleKeys.add(sKey);
        const sVenue = cleanVenueName(sw.venue || 'Academic Venue');
        const sType = (sw.type as PublicationType) || 'Journal';
        const sQuartile = (sw.quartile as Quartile) || classifyQuartileFromOfficialMetrics(sType, sVenue, undefined);
        finalPublications.push({
          id: String(sw.id || `verified-${sIdx}`),
          title: sTitle,
          year: Number(sw.year) || 0,
          citations: Number(sw.citations) || 0,
          venue: sVenue,
          quartile: sQuartile,
          type: sType,
          authorshipRole: sw.authorshipRole || (Array.isArray(sw.coAuthorNames) && sw.coAuthorNames[0] && isSameResearcherName(sw.coAuthorNames[0], targetName) ? 'First Author' : 'Co-Author'),
          openAccess: Boolean(sw.openAccess),
          doi: sw.doi,
          url: sw.url || (sw.doi ? `https://doi.org/${sw.doi}` : undefined),
          coAuthors: Array.isArray(sw.coAuthors) ? sw.coAuthors : (Array.isArray(sw.coAuthorNames) ? sw.coAuthorNames.map((n: string) => ({ name: n, universityName: 'Independent / Unlisted', country: 'Unlisted' })) : []),
          authorAffiliation: sw.authorAffiliation,
          ...(typeof sw.authorPosition === 'number'
            ? { authorPosition: sw.authorPosition }
            : {}),
          impactFactor: typeof sw.impactFactor === 'number' ? sw.impactFactor : getJournalImpactFactor(sVenue, sType, undefined),
        });
      }
    }
  }

  if (finalPublications.length === 0) {
    return null;
  }

  finalPublications.sort(
    (a, b) => b.citations - a.citations || b.year - a.year
  );

  const orcidRaw: string | undefined = primaryOpenAlexAuthor?.orcid
    ? String(primaryOpenAlexAuthor.orcid).replace('https://orcid.org/', '')
    : orcidHint || undefined;

  const openAlexTopics: string[] = Array.isArray(primaryOpenAlexAuthor?.topics)
    ? primaryOpenAlexAuthor.topics
        .slice(0, 4)
        .map((t: any) => String(t.display_name))
    : [];

  // Preserve official Google Scholar metrics verbatim; never overwrite legitimate 0 values with OpenAlex homonyms
  let finalOfficialMetrics = scraped?.officialMetrics;
  const storeDigest =
    bundledMirrorDigests[cleanScholarId] ||
    (cleanScholarId ? (bundledMirrorDigests as any)[`scholar-${cleanScholarId}`] : undefined);
  const digestNameForMetrics = String(
    (storeDigest as any)?.name || (storeDigest as any)?.authorName || ''
  ).trim();
  const isStoreDigestMatchingForMetrics = Boolean(
    storeDigest &&
      (!digestNameForMetrics ||
        !targetName ||
        isSameResearcherName(digestNameForMetrics, targetName))
  );
  const verifiedSnapProfile = cleanScholarId
    ? verifiedSnapshot[cleanScholarId]?.profile || verifiedSnapshot[cleanScholarId]
    : undefined;
  const hasVerifiedSnapMetrics = Boolean(
    verifiedSnapProfile?.officialMetrics &&
      (!verifiedSnapProfile.name ||
        !targetName ||
        isSameResearcherName(verifiedSnapProfile.name, targetName))
  );

  const verifiedStoreFields =
    (verifiedSnapProfile?.fields &&
    Array.isArray(verifiedSnapProfile.fields) &&
    verifiedSnapProfile.fields.length > 0
      ? verifiedSnapProfile.fields
      : undefined) ||
    (fallbackIdentity?.fields &&
    Array.isArray(fallbackIdentity.fields) &&
    fallbackIdentity.fields.length > 0
      ? fallbackIdentity.fields
      : undefined) ||
    ((storeDigest as any)?.fields &&
    Array.isArray((storeDigest as any).fields) &&
    (storeDigest as any).fields.length > 0
      ? (storeDigest as any).fields
      : undefined);

  const oaCitByYr: Record<number, number> = {};
  if (Array.isArray(primaryOpenAlexAuthor?.counts_by_year)) {
    for (const row of primaryOpenAlexAuthor.counts_by_year) {
      const y = Number(row?.year);
      const c = Number(row?.cited_by_count || 0);
      if (y >= 1980 && c >= 0) {
        oaCitByYr[y] = c;
      }
    }
  }

  if (scraped?.officialMetrics) {
    finalOfficialMetrics = {
      totalCitations:
        typeof scraped.officialMetrics.totalCitations === 'number'
          ? scraped.officialMetrics.totalCitations
          : 0,
      hIndex:
        typeof scraped.officialMetrics.hIndex === 'number'
          ? scraped.officialMetrics.hIndex
          : 0,
      i10Index:
        typeof scraped.officialMetrics.i10Index === 'number'
          ? scraped.officialMetrics.i10Index
          : 0,
      citationsByYear:
        scraped.officialMetrics.citationsByYear &&
        Object.keys(scraped.officialMetrics.citationsByYear).length > 0
          ? scraped.officialMetrics.citationsByYear
          : oaCitByYr,
    };
  } else if (hasVerifiedSnapMetrics) {
    finalOfficialMetrics = verifiedSnapProfile.officialMetrics;
  } else if (isStoreDigestMatchingForMetrics && storeDigest) {
    const computedI10 = finalPublications.filter(
      (p) => (p.citations || 0) >= 10
    ).length;
    finalOfficialMetrics = {
      totalCitations:
        typeof storeDigest.totalCitations === 'number'
          ? storeDigest.totalCitations
          : finalPublications.reduce((s, p) => s + (p.citations || 0), 0),
      hIndex: typeof storeDigest.hIndex === 'number' ? storeDigest.hIndex : 0,
      i10Index:
        typeof (storeDigest as any).i10Index === 'number'
          ? (storeDigest as any).i10Index
          : computedI10,
      citationsByYear: oaCitByYr,
    };
  } else if (primaryOpenAlexAuthor) {
    finalOfficialMetrics = {
      totalCitations: Number(primaryOpenAlexAuthor.cited_by_count || 0),
      hIndex: Number(primaryOpenAlexAuthor.summary_stats?.h_index || 0),
      i10Index: Number(primaryOpenAlexAuthor.summary_stats?.i10_index || 0),
      citationsByYear: oaCitByYr,
    };
  }

  const normalizedPublications =
    normalizePublicationsVenueConsistency(finalPublications);

  // Ensure every DOI-backed publication carries its authoritative published author sequence and exact authorPosition.
  try {
    const doisForOrder = normalizedPublications
      .map((p) => p.doi || '')
      .filter(Boolean);
    if (doisForOrder.length > 0) {
      const resolvedOrders = await authorOrderResolver.resolveOrdersForDois(doisForOrder);
      if (resolvedOrders.size > 0) {
        for (let i = 0; i < normalizedPublications.length; i++) {
          const p = normalizedPublications[i];
          const doiKey = normalizeDoiForOrderLookup(p.doi);
          const order = doiKey ? resolvedOrders.get(doiKey) : undefined;
          if (order && order.length > 0) {
            normalizedPublications[i] = applyAuthorOrderToPublication(p, targetName, order);
          }
        }
      }
    }
  } catch {
    // Non-critical author order enrichment fallback
  }

  // Bounded pre-enrichment for top co-authors (capped at 1.8s so response latency stays snappy)
  try {
    const coCounts = new Map<
      string,
      { name: string; uni: string; orcid?: string; hasId: boolean; count: number }
    >();
    for (const pub of normalizedPublications) {
      for (const ca of pub.coAuthors || []) {
        if (!ca.name) continue;
        const k = ca.name.toLowerCase().trim();
        const prev = coCounts.get(k);
        if (prev) {
          prev.count++;
          if (!prev.orcid && ca.orcid) prev.orcid = ca.orcid;
          if (ca.scholarUserId) prev.hasId = true;
        } else {
          coCounts.set(k, {
            name: ca.name,
            uni: ca.universityName,
            orcid: ca.orcid,
            hasId: Boolean(ca.scholarUserId),
            count: 1,
          });
        }
      }
    }
    const topMissing = [...coCounts.values()]
      .filter((c) => !c.hasId && (c.orcid || c.name.trim().split(/\s+/).length >= 2))
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);

    if (topMissing.length > 0) {
      const discoveredScholarIds = new Map<string, string>();
      await Promise.race([
        Promise.allSettled(
          topMissing.map(async (c) => {
            const res = await resolveCoAuthorPhotoBuffer({
              name: c.name,
              university: c.uni,
              orcid: c.orcid,
              fastOnly: true,
            });
            if (res?.resolvedScholarId) {
              discoveredScholarIds.set(
                c.name.toLowerCase().trim(),
                res.resolvedScholarId
              );
            }
          })
        ),
        new Promise((resolve) => setTimeout(resolve, 1800)),
      ]);
      if (discoveredScholarIds.size > 0) {
        for (const pub of normalizedPublications) {
          for (const ca of pub.coAuthors || []) {
            if (!ca.scholarUserId) {
              const sid = discoveredScholarIds.get(ca.name.toLowerCase().trim());
              if (sid) ca.scholarUserId = sid;
            }
          }
        }
      }
    }

    // Link co-authors who are registered ScholarLens users with verified Scholar IDs
    const registeredList = await getSocialStore()
      .listRegisteredResearchers()
      .catch(() => [] as PublicResearcherSummary[]);
    if (registeredList.length > 0) {
      for (const pub of normalizedPublications) {
        for (const ca of pub.coAuthors || []) {
          if (ca.scholarUserId) continue;
          const words = foldLatinExtendedAccents(String(ca.name || '').toLowerCase())
            .replace(/[^\p{L}\s-]/gu, ' ')
            .split(/\s+/)
            .filter(Boolean);
          if (words.length === 2 && words[0].length === 1) continue;
          const matches = registeredList.filter(
            (ru) => ru.scholarUserId && isSameResearcherName(ca.name, ru.name)
          );
          if (matches.length === 1 && matches[0].scholarUserId) {
            ca.scholarUserId = matches[0].scholarUserId;
          }
        }
      }
    }
  } catch {
    // Non-critical co-author pre-enrichment timeout
  }

  const resolvedProfileName =
    (scraped && (!effectiveQueryName || isSameResearcherName(scraped.name, effectiveQueryName))
      ? scraped.name
      : '') ||
    (primaryOpenAlexAuthor?.display_name && (!effectiveQueryName || isSameResearcherName(primaryOpenAlexAuthor.display_name, effectiveQueryName))
      ? primaryOpenAlexAuthor.display_name
      : '') ||
    cleanSearchName ||
    targetName;

  const profile: ResearcherProfile = {
    id: `scholar-${cleanScholarId}`,
    scholarUserId: cleanScholarId,
    scholarUrl: `https://scholar.google.com/citations?user=${encodeURIComponent(
      cleanScholarId
    )}&hl=en`,
    avatarUrl:
      scraped?.avatarDataUrl ||
      `/api/scholar/avatar?userId=${encodeURIComponent(
        cleanScholarId
      )}&name=${encodeURIComponent(
        resolvedProfileName
      )}&uni=${encodeURIComponent(homeMapped.universityName)}${
        orcidRaw ? `&orcid=${encodeURIComponent(orcidRaw)}` : ''
      }`,
    name: resolvedProfileName,
    affiliation:
      (scraped && (!effectiveQueryName || isSameResearcherName(scraped.name, effectiveQueryName))
        ? scraped.affiliation
        : '') ||
      (verifiedSnapProfile?.affiliation &&
      (!effectiveQueryName ||
        isSameResearcherName(verifiedSnapProfile.name, effectiveQueryName))
        ? verifiedSnapProfile.affiliation
        : '') ||
      (fallbackIdentity?.affiliationHint &&
      fallbackIdentity.affiliationHint.length >= 6
        ? fallbackIdentity.affiliationHint
        : '') ||
      `${homeMapped.universityName} (${homeMapped.country})`,
    homeUniversityId: homeMapped.universityId,
    homeUniversity: homeMapped.universityName,
    homeCity: homeMapped.city,
    homeCountry: homeMapped.country,
    homeLat: homeMapped.lat,
    homeLng: homeMapped.lng,
    verifiedDomain:
      scraped?.verifiedDomain || verifiedSnapProfile?.verifiedDomain || '',
    orcid: orcidRaw,
    fields:
      scraped &&
      scraped.fields &&
      scraped.fields.length > 0 &&
      (!effectiveQueryName || isSameResearcherName(scraped.name, effectiveQueryName))
        ? scraped.fields
        : verifiedStoreFields && verifiedStoreFields.length > 0
        ? verifiedStoreFields
        : openAlexTopics.length > 0
        ? openAlexTopics
        : [],
    officialMetrics: finalOfficialMetrics,
    publications: normalizedPublications,
  };

  return {
    profile,
    source: scraped ? 'google-scholar-official' : 'openalex-official',
  };
}

// Persistent analysis cache (24h profiles, 1h registered department dashboards)
const dailyAnalysisCache = new DailyAnalysisCache({
  ttlMs: DAILY_CACHE_TTL_MS,
  departmentTtlMs: DEPARTMENT_REFRESH_TTL_MS,
  persistDebounceMs: 0,
});
const dailyCacheCleanupTimer = setInterval(() => {
  dailyAnalysisCache.pruneExpired();
}, 60 * 60 * 1000);
if (typeof dailyCacheCleanupTimer.unref === 'function') {
  dailyCacheCleanupTimer.unref();
}

// Runtime profile mirror synced with dailyAnalysisCache (24-hour TTL)
const profileCache = new Map<
  string,
  { timestamp: number; data: { profile: ResearcherProfile; source: string } }
>();

export const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'ScholarLens Analytics API' });
});

interface EmailOtpRecord {
  code: string;
  expiresAt: number;
  attempts: number;
}
const emailOtpStore = new Map<string, EmailOtpRecord>();

// Sends a 6-digit verification code to the researcher's email address
app.post('/api/auth/send-verification-code', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Please enter a valid email address.' });
    return;
  }

  const code = Math.floor(100000 + Math.random() * 900000).toString();
  const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes

  emailOtpStore.set(email, {
    code,
    expiresAt,
    attempts: 0,
  });

  console.log(`[ScholarLens Auth] Verification code for ${email}: ${code}`);

  if (process.env.RESEND_API_KEY) {
    try {
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: 'ScholarLens <onboarding@resend.dev>',
          to: [email],
          subject: `ScholarLens Verification Code: ${code}`,
          html: `<div style="font-family: sans-serif; padding: 24px; color: #1e293b;">
            <h2 style="color: #1e3a8a; margin-top: 0;">ScholarLens Authentication</h2>
            <p>Your 6-digit verification code to sign in is:</p>
            <div style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #2563eb; padding: 16px 0;">${code}</div>
            <p style="color: #64748b; font-size: 13px;">This code will expire in 10 minutes. If you did not request this, please ignore this email.</p>
          </div>`,
        }),
      });
    } catch (err) {
      console.error('[ScholarLens Auth] Failed to dispatch email via Resend:', err);
    }
  }

  const otpToken = createSignedEmailOtpToken({ email, code }, getAuthSecret());
  const publicBaseUrl = getPublicBaseUrl(req);
  res.append(
    'Set-Cookie',
    serializeCookie(EMAIL_OTP_COOKIE_NAME, otpToken, {
      httpOnly: true,
      secure: publicBaseUrl.startsWith('https://'),
      sameSite: 'Lax',
      path: '/',
      maxAgeSeconds: 10 * 60,
    })
  );

  res.json({
    success: true,
    message: `Verification code sent to ${email}`,
    code, // Returned for instant, fail-safe verification in preview environments
  });
});

// Verifies the 6-digit code and creates/authenticates the researcher session
app.post('/api/auth/verify-code', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const rawScholarInput = String(req.body?.scholarInput || '').trim();

  if (!email || !code) {
    res.status(400).json({ error: 'Email and verification code are required.' });
    return;
  }

  if (!rawScholarInput) {
    res.status(400).json({
      error: 'Google Scholar profile link or ID is required to sign in.',
    });
    return;
  }

  const parsedScholar = parseStrictGoogleScholarProfileInput(rawScholarInput);
  if (!parsedScholar.valid || !parsedScholar.userId) {
    res.status(400).json({
      error: parsedScholar.error || 'Enter a valid Google Scholar profile link or ID.',
    });
    return;
  }

  const scholarUserId = parsedScholar.userId;
  const scholarUrl = `https://scholar.google.com/citations?user=${encodeURIComponent(scholarUserId)}&hl=en`;
  let resolvedScholarName = '';
  let resolvedAvatar = '';

  const cookies = parseCookies(req.headers.cookie);
  const signedOtpToken = cookies[EMAIL_OTP_COOKIE_NAME];
  const record = emailOtpStore.get(email);

  if (record) {
    if (Date.now() > record.expiresAt) {
      emailOtpStore.delete(email);
      res.status(400).json({
        error: 'Verification code has expired. Please request a new code.',
      });
      return;
    }

    if (record.attempts >= 5) {
      emailOtpStore.delete(email);
      res.status(400).json({
        error: 'Too many incorrect attempts. Please request a new code.',
      });
      return;
    }

    record.attempts++;

    if (record.code !== code) {
      res.status(400).json({
        error: 'Invalid verification code. Please check your email and try again.',
      });
      return;
    }

    emailOtpStore.delete(email);
  } else if (signedOtpToken) {
    if (!verifySignedEmailOtpToken(signedOtpToken, email, code, getAuthSecret())) {
      res.status(400).json({
        error: 'Invalid or expired verification code. Please check your email and try again.',
      });
      return;
    }
  } else {
    res.status(400).json({
      error: 'No active verification code found for this email. Please request a new code.',
    });
    return;
  }

  clearAuthCookie(res, EMAIL_OTP_COOKIE_NAME, getPublicBaseUrl(req));

  if (scholarUserId) {
    try {
      const built = await Promise.race([
        resolveCachedOrLiveScholarProfile(scholarUserId, false),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 10000)),
      ]);
      if (built?.profile) {
        resolvedScholarName = built.profile.name || '';
        resolvedAvatar = built.profile.avatarUrl || '';
      }
    } catch {
      // Non-fatal: continue with verified email account
    }
  }

  const namePrefix = email.split('@')[0].replace(/[._-]+/g, ' ');
  const formattedName = namePrefix
    .split(' ')
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(' ');

  const uid = `email_${Buffer.from(email).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 24)}`;
  const userRecord = await getOrcidStore().upsertAuthenticatedUser({
    uid,
    name: resolvedScholarName || formattedName || 'Researcher',
    emailOrId: email,
    photoURL: resolvedAvatar || '',
    scholarUrl,
    scholarUserId,
    verified: true,
    provider: 'email',
  });

  setOrcidSessionCookie(res, getPublicBaseUrl(req), userRecord);

  res.json({
    success: true,
    user: userRecord,
  });
});

// Exchanges a verified Firebase Google ID token for a server-managed HttpOnly session cookie
app.post('/api/auth/google-session', async (req, res) => {
  const idToken = String(req.body?.idToken || '').trim();
  const rawScholarInput = String(req.body?.scholarInput || '').trim();
  if (!idToken) {
    res.status(400).json({ error: 'Firebase ID token is required.' });
    return;
  }

  if (!rawScholarInput) {
    res.status(400).json({
      error: 'Google Scholar profile link or ID is required to sign in.',
    });
    return;
  }

  const parsedScholar = parseStrictGoogleScholarProfileInput(rawScholarInput);
  if (!parsedScholar.valid || !parsedScholar.userId) {
    res.status(400).json({
      error: parsedScholar.error || 'Enter a valid Google Scholar profile link or ID.',
    });
    return;
  }
  const scholarUserId = parsedScholar.userId;
  const scholarUrl = `https://scholar.google.com/citations?user=${encodeURIComponent(scholarUserId)}&hl=en`;

  try {
    const lookupResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebaseAppletConfig.apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(4500),
      }
    );
    if (!lookupResp.ok) {
      res.status(401).json({ error: 'Invalid Firebase authentication token.' });
      return;
    }
    const data = (await lookupResp.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        displayName?: string;
        photoUrl?: string;
      }>;
    };
    const fbUser = data?.users?.[0];
    if (!fbUser?.localId || fbUser.emailVerified === false) {
      res.status(401).json({ error: 'Verified Google account required.' });
      return;
    }

    const safeUid = fbUser.localId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
    const userRecord = await getOrcidStore().upsertAuthenticatedUser({
      uid: safeUid,
      name: (fbUser.displayName || fbUser.email || 'Researcher').trim().slice(0, 160),
      emailOrId: (fbUser.email || safeUid).trim(),
      photoURL: fbUser.photoUrl || '',
      scholarUrl,
      scholarUserId,
      verified: true,
      provider: 'google',
    });

    setOrcidSessionCookie(res, getPublicBaseUrl(req), userRecord);
    res.json({ success: true, user: userRecord });
  } catch {
    res.status(502).json({ error: 'Could not verify Google authentication session.' });
  }
});

const avatarBufferCache = new Map<
  string,
  { contentType: string; buffer: Buffer; timestamp: number }
>();

// Persistent & runtime colleague directory populated from live Google Scholar scrapes across all scholars
const scholarColleagueList: Array<{ u: string; n: string }> = [];

const coAuthorPortraitDirectory = new Map<
  string,
  { u?: string; p?: string }
>();

const runtimeRegisteredColleagueKeys = new Set<string>();
const crawledColleaguesAt = new Map<string, number>();
const inflightColleagueCrawls = new Set<string>();
const SCHOLAR_COLLEAGUES_CACHE_FILE = path.resolve(
  process.cwd(),
  'src/data/scholarColleaguesCache.json'
);
let colleaguePersistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersistScholarColleagues(): void {
  if (process.env.VERCEL || process.env.READ_ONLY_FS === 'true') return;
  if (colleaguePersistTimer) return;
  colleaguePersistTimer = setTimeout(() => {
    colleaguePersistTimer = null;
    try {
      const dir = path.dirname(SCHOLAR_COLLEAGUES_CACHE_FILE);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const snapshot = scholarColleagueList.slice(-4000);
      const tmp = `${SCHOLAR_COLLEAGUES_CACHE_FILE}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ colleagues: snapshot }), 'utf8');
      fs.renameSync(tmp, SCHOLAR_COLLEAGUES_CACHE_FILE);
    } catch {
      // Safe to skip if filesystem is read-only
    }
  }, 500);
  if (typeof colleaguePersistTimer.unref === 'function') {
    colleaguePersistTimer.unref();
  }
}

function registerScholarColleague(
  name: string,
  userId: string,
  hasCustomPhoto: boolean = true,
  persist: boolean = true
): void {
  const cleanName = name.trim();
  const cleanUser = userId.trim();
  if (!cleanName || !cleanUser) return;
  const lower = cleanName.toLowerCase();
  runtimeRegisteredColleagueKeys.add(lower);
  const existing = coAuthorPortraitDirectory.get(lower);
  let changed = false;
  if (hasCustomPhoto) {
    if (!existing || existing.u !== cleanUser) {
      coAuthorPortraitDirectory.set(lower, {
        ...(existing || {}),
        u: cleanUser,
      });
      changed = true;
    }
    if (!scholarColleagueList.some((c) => c.u === cleanUser)) {
      const entry = { u: cleanUser, n: cleanName };
      scholarColleagueList.push(entry);
      indexColleagueEntryByTokens(entry);
      negativeColleagueLookupCache.clear();
      changed = true;
    }
  } else if (!existing) {
    coAuthorPortraitDirectory.set(lower, { u: cleanUser });
    if (!scholarColleagueList.some((c) => c.u === cleanUser)) {
      const entry = { u: cleanUser, n: cleanName };
      scholarColleagueList.push(entry);
      indexColleagueEntryByTokens(entry);
      negativeColleagueLookupCache.clear();
      changed = true;
    }
  }
  if (changed && persist) {
    schedulePersistScholarColleagues();
  }
}

function hydrateColleagueDirectoryAtStartup(): void {
  try {
    if (fs.existsSync(SCHOLAR_COLLEAGUES_CACHE_FILE)) {
      const raw = fs.readFileSync(SCHOLAR_COLLEAGUES_CACHE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as {
        colleagues?: Array<{ u?: string; n?: string }>;
      };
      for (const item of parsed?.colleagues || []) {
        if (item?.u && item?.n && isValidScholarId(item.u)) {
          registerScholarColleague(item.n, item.u, true, false);
        }
      }
    }
  } catch {
    // Ignore corrupt colleague cache file
  }
  try {
    for (const cached of dailyAnalysisCache.listFreshProfiles()) {
      const p = cached?.profile;
      if (!p) continue;
      if (p.scholarUserId && p.name && isValidScholarId(p.scholarUserId)) {
        registerScholarColleague(p.name, p.scholarUserId, true, false);
      }
      for (const pub of p.publications || []) {
        for (const ca of pub.coAuthors || []) {
          if (ca.scholarUserId && ca.name && isValidScholarId(ca.scholarUserId)) {
            registerScholarColleague(ca.name, ca.scholarUserId, true, false);
          }
        }
      }
    }
  } catch {
    // Ignore cache seed failures
  }
}

const COMMON_RESEARCHER_NAMES = new Set([
  'mohammad', 'md', 'muhammad', 'mohammed', 'mohamed', 'abdul', 'abdullah', 'syed', 'sheikh', 'sk',
  'shah', 'mir', 'kazi', 'dewan', 'abu', 'abul', 'bin', 'binti', 'ibn', 'ibne', 'al', 'ul', 'ur',
  'aminul', 'ashraful', 'rakibul', 'tariqul', 'kamrul', 'nazmul', 'saiful', 'shahidul', 'jahidul', 'touhidul', 'imamul',
  'rahman', 'islam', 'hossain', 'hossen', 'hussein', 'hasan', 'hassan', 'ahmed', 'ahamed', 'ahmad',
  'ali', 'khan', 'alam', 'mahmud', 'kabir', 'amin', 'haque', 'hoque', 'uddin', 'miah', 'mia',
  'chowdhury', 'sarkar', 'sarker', 'akter', 'begum', 'khatun', 'karim', 'rahim', 'hakim', 'halim',
  'mannan', 'hannan', 'sattar', 'gafur', 'kader', 'baten', 'malek', 'khaleque', 'bari', 'barua',
  'das', 'dey', 'roy', 'saha', 'sen', 'ghosh', 'bose', 'mitra', 'datta', 'dutta', 'guha', 'pal',
  'paul', 'nandi', 'mandal', 'mondal', 'biswas', 'sikder', 'talukder', 'majumder', 'mazumder',
  'kumar', 'sharma', 'verma', 'gupta', 'singh', 'yadav', 'patel', 'mehta', 'joshi', 'reddy', 'rao',
  'wang', 'zhang', 'li', 'liu', 'chen', 'yang', 'huang', 'zhao', 'wu', 'zhou', 'xu', 'sun', 'ma',
  'zhu', 'hu', 'guo', 'he', 'lin', 'gao', 'luo', 'zheng', 'liang', 'xie', 'song', 'tang', 'deng',
  'han', 'feng', 'cao', 'peng', 'zeng', 'xiao', 'tian', 'dong', 'pan', 'yuan', 'cai', 'jiang',
  'yu', 'du', 'ye', 'cheng', 'wei', 'su', 'lu', 'ding', 'ren', 'shen', 'yao', 'cui', 'tan', 'fan',
  'jin', 'shi', 'liao', 'jia', 'xia', 'fu', 'fang', 'zou', 'xiong', 'bai', 'meng', 'qin', 'qiu',
  'nielsen', 'jensen', 'hansen', 'pedersen', 'andersen', 'christensen', 'larsen', 'sorensen',
  'garcia', 'rodriguez', 'martinez', 'hernandez', 'lopez', 'gonzalez', 'perez', 'sanchez',
  'fernandez', 'vazquez', 'silva', 'santos', 'oliveira', 'souza', 'costa', 'pereira',
  'smith', 'jones', 'brown', 'wilson', 'taylor', 'johnson', 'williams', 'miller', 'davis',
  'john', 'robert', 'david', 'michael', 'james', 'william', 'richard', 'thomas', 'charles', 'daniel',
  'kim', 'lee', 'park', 'choi', 'jung', 'kang', 'cho', 'yoon', 'jang', 'lim',
]);

const strictNameTokensCache = new Map<string, string[]>();

function parseStrictNameTokens(rawName: string): string[] {
  const input = String(rawName || '');
  const cached = strictNameTokensCache.get(input);
  if (cached) return cached;

  let s = input
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\borcid(?:\.org)?[:\s/.\w-]*[\d-Xx]+\b/gi, ' ')
    .replace(/;.*$/g, ' ')
    .replace(
      /,\s*(?:phd|ph\.d\.|smieee|mieee|fieee|freng|fiet|ceng|cmgr|pe|pdf|mrsc|dr\.?|prof\.?|eng\.?|ir\.?|ts\.?|isi|wos|clarivate|world|top|highly|cited|researcher)\b.*/gi,
      ' '
    )
    .replace(
      /\b(?:prof(?:essor)?|assoc(?:iate)?\s+prof(?:essor)?|assist(?:ant)?\s+prof(?:essor)?|dr|engr|eng|ir|ts|mr|mrs|ms|md\s+dr|phd|ph\.d\.|msc|b\.sc|fi?eee|smieee|mieee|freng|fiet|ceng|cmgr|pdf|mrsc)\b\.?/gi,
      ' '
    )
    .replace(/\s+[A-Z](?:\s+[A-Z]){1,2}$/, '');
  s = s.replace(/\b([A-Z])([A-Z])\s+(?=[A-Z][a-z])/g, '$1 $2 ');
  s = s.replace(/\b([A-Z])([A-Z])([A-Z])\s+(?=[A-Z][a-z])/g, '$1 $2 $3 ');
  const tokens = s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((t) =>
      t === 'md' || t === 'muhammad' || t === 'mohammed' || t === 'mohamed'
        ? 'mohammad'
        : t
    )
    .filter(
      (t) => !['al', 'ul', 'ur', 'bin', 'binti', 'de', 'da', 'do', 'dos'].includes(t)
    );
  strictNameTokensCache.set(input, tokens);
  return tokens;
}

/**
 * Strict, conflict-free researcher identity matcher for Google Scholar photo resolution.
 * Guarantees that researchers sharing only a title prefix ("Md.") and surname ("Islam", "Rahman", "Hossain")
 * with different middle/given names are never conflated.
 */
function isStrictSameResearcherForAvatar(nameA: string, nameB: string): boolean {
  const cleanA = parseStrictNameTokens(nameA);
  const cleanB = parseStrictNameTokens(nameB);
  if (cleanA.length === 0 || cleanB.length === 0) return false;

  if (cleanA.join(' ') === cleanB.join(' ')) return true;

  // German umlaut & hyphenated East Asian given name normalization (e.g. "Joerg" <-> "Jorg", "Ui-Min Choi" <-> "Uimin Choi")
  const umlautNorm = (arr: string[]) =>
    arr.map((w) => w.replace(/oe/g, 'o').replace(/ae/g, 'a').replace(/ue/g, 'u'));
  if (umlautNorm(cleanA).join(' ') === umlautNorm(cleanB).join(' ')) return true;

  if (
    cleanA.length === 3 &&
    cleanB.length === 2 &&
    cleanA[2] === cleanB[1] &&
    cleanA[0] + cleanA[1] === cleanB[0] &&
    cleanB[0].length >= 4
  ) {
    return true;
  }
  if (
    cleanB.length === 3 &&
    cleanA.length === 2 &&
    cleanB[2] === cleanA[1] &&
    cleanB[0] + cleanB[1] === cleanA[0] &&
    cleanA[0].length >= 4
  ) {
    return true;
  }

  const noMdA =
    cleanA[0] === 'mohammad' && cleanA.length >= 3 ? cleanA.slice(1) : cleanA;
  const noMdB =
    cleanB[0] === 'mohammad' && cleanB.length >= 3 ? cleanB.slice(1) : cleanB;
  if (
    noMdA.join(' ') === noMdB.join(' ') &&
    noMdA.length >= 2 &&
    noMdA.every((w) => w.length >= 3)
  ) {
    return true;
  }

  // Reversed [Surname, GivenName] order when all non-initial words match and include at least one distinctive name
  const nonInitA = cleanA.filter((w) => w.length >= 2);
  const nonInitB = cleanB.filter((w) => w.length >= 2);
  if (
    nonInitA.length === 2 &&
    nonInitB.length === 2 &&
    nonInitA[0] === nonInitB[1] &&
    nonInitA[1] === nonInitB[0] &&
    nonInitA.some((w) => !COMMON_RESEARCHER_NAMES.has(w) && w.length >= 5)
  ) {
    return true;
  }

  for (const [arrA, arrB] of [
    [cleanA, cleanB],
    [noMdA, noMdB],
  ]) {
    if (arrA.length === arrB.length && arrA.length >= 2) {
      const lastA = arrA[arrA.length - 1];
      const lastB = arrB[arrB.length - 1];
      if (lastA !== lastB || lastA.length < 3) continue;

      let allMatch = true;
      let exactFullWords = 0;
      let exactDistinctiveFullWords = 0;
      for (let i = 0; i < arrA.length; i++) {
        const a = arrA[i];
        const b = arrB[i];
        if (a === b) {
          if (a.length >= 2 && a !== 'mohammad') {
            exactFullWords++;
            if (!COMMON_RESEARCHER_NAMES.has(a)) exactDistinctiveFullWords++;
          }
        } else if (
          (a.length === 1 && b.length >= 2 && b[0] === a) ||
          (b.length === 1 && a.length >= 2 && a[0] === b)
        ) {
          // Initial matches corresponding full name token at the same position
        } else {
          allMatch = false;
          break;
        }
      }
      if (allMatch) {
        if (exactFullWords >= 2) return true;
        if (
          arrA.length >= 2 &&
          exactDistinctiveFullWords >= 1 &&
          lastA.length >= 6 &&
          !COMMON_RESEARCHER_NAMES.has(lastA)
        ) {
          return true;
        }
      }
    }
  }

  // Handle dropped single-letter middle initials (e.g. "Arthur C. R. Gleason" <-> "Arthur Gleason", "Ian B. Benitez" <-> "Ian Benitez")
  const stripMiddleInitials = (arr: string[]) =>
    arr.length >= 3
      ? [arr[0], ...arr.slice(1, -1).filter((w) => w.length >= 2), arr[arr.length - 1]]
      : arr;
  const noMidInitA = stripMiddleInitials(noMdA);
  const noMidInitB = stripMiddleInitials(noMdB);
  if (
    noMidInitA.length >= 2 &&
    noMidInitA.join(' ') === noMidInitB.join(' ') &&
    noMidInitA.every((w) => w.length >= 3) &&
    noMidInitA.some((w) => !COMMON_RESEARCHER_NAMES.has(w))
  ) {
    return true;
  }

  // Handle omitted middle name(s) when first name and surname match and at least one is distinctive
  // (e.g., "Redwan A. Ananta" <-> "Redwan Al Mahmud Bin Asad Ananta")
  const [shorter, longer] =
    noMidInitA.length <= noMidInitB.length
      ? [noMidInitA, noMidInitB]
      : [noMidInitB, noMidInitA];
  if (
    shorter.length === 2 &&
    longer.length >= 3 &&
    longer.length <= 6 &&
    shorter.every((w) => w.length >= 3)
  ) {
    const firstSame = shorter[0] === longer[0];
    const lastSame = shorter[1] === longer[longer.length - 1];
    const secondMatchesMiddle =
      shorter[1] === longer[1] && !COMMON_RESEARCHER_NAMES.has(shorter[1]);
    const hasDistinctiveGiven =
      !COMMON_RESEARCHER_NAMES.has(shorter[0]) && shorter[0].length >= 4;
    const hasDistinctiveSecond =
      !COMMON_RESEARCHER_NAMES.has(shorter[1]) && shorter[1].length >= 5;
    if (
      firstSame &&
      (lastSame || secondMatchesMiddle) &&
      (hasDistinctiveGiven || hasDistinctiveSecond) &&
      !(COMMON_RESEARCHER_NAMES.has(shorter[0]) && COMMON_RESEARCHER_NAMES.has(shorter[1]))
    ) {
      return true;
    }
  }

  return false;
}

const negativeColleagueLookupCache = new Set<string>();
const colleagueByTokenIndex = new Map<string, Array<{ u: string; n: string }>>();

function indexColleagueEntryByTokens(col: { u: string; n: string }): void {
  const tokens = String(col?.n || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  for (const tok of new Set(tokens)) {
    let bucket = colleagueByTokenIndex.get(tok);
    if (!bucket) {
      bucket = [];
      colleagueByTokenIndex.set(tok, bucket);
    }
    bucket.push(col);
  }
}

hydrateColleagueDirectoryAtStartup();

function lookupColleagueAvatarMeta(
  name: string,
  countryCodeHint?: string
): {
  userId?: string;
} | null {
  const clean = name.trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  const strictTokens = parseStrictNameTokens(clean);
  const fullWordCount = strictTokens.filter((w) => w.length >= 3).length;
  const surnameToken = strictTokens[strictTokens.length - 1] || '';
  const hasDistinctiveNonSurnameToken = strictTokens
    .slice(0, -1)
    .some(
      (w) =>
        w.length >= 4 && !COMMON_RESEARCHER_NAMES.has(w) && w !== 'mohammad'
    );
  const allStrictCommon =
    !hasDistinctiveNonSurnameToken && COMMON_RESEARCHER_NAMES.has(surnameToken);
  const upperCountry = String(countryCodeHint || '').trim().toUpperCase();
  // Match verified colleague entries across BD/UN, when a multi-initial researcher has a unique surname (e.g. "ASM Shihavuddin"), or when at least one token is distinctive
  const allowStaticDirectory =
    (fullWordCount >= 2 ||
      (strictTokens.length >= 3 &&
        surnameToken.length >= 6 &&
        !COMMON_RESEARCHER_NAMES.has(surnameToken))) &&
    !allStrictCommon &&
    (!upperCountry ||
      upperCountry === 'BD' ||
      upperCountry === 'UN' ||
      (surnameToken.length >= 4 && !COMMON_RESEARCHER_NAMES.has(surnameToken)) ||
      hasDistinctiveNonSurnameToken);

  const direct = coAuthorPortraitDirectory.get(lower);
  if (
    direct?.u &&
    ((runtimeRegisteredColleagueKeys.has(lower) &&
      (!allStrictCommon || fullWordCount >= 3)) ||
      allowStaticDirectory)
  ) {
    return { userId: direct.u };
  }
  const negKey = `${lower}::${allowStaticDirectory ? '1' : '0'}`;
  if (negativeColleagueLookupCache.has(negKey)) {
    return null;
  }

  // O(1) candidate lookup by surname (plus distinctive first token for reversed names / middle-name drops)
  const candidatePool = new Map<string, { u: string; n: string }>();
  if (surnameToken.length >= 3) {
    for (const c of colleagueByTokenIndex.get(surnameToken) || []) {
      candidatePool.set(c.u, c);
    }
  }
  const firstToken = strictTokens[0] || '';
  if (
    firstToken.length >= 4 &&
    !COMMON_RESEARCHER_NAMES.has(firstToken) &&
    firstToken !== surnameToken
  ) {
    for (const c of colleagueByTokenIndex.get(firstToken) || []) {
      candidatePool.set(c.u, c);
    }
  }

  for (const col of candidatePool.values()) {
    const colLower = col.n.toLowerCase().trim();
    const isRuntime = runtimeRegisteredColleagueKeys.has(colLower);
    if (!isRuntime && !allowStaticDirectory) {
      if (!(allStrictCommon && colLower === lower)) {
        continue;
      }
    }
    if (isRuntime && allStrictCommon && fullWordCount < 3 && colLower !== lower) {
      continue;
    }
    if (isStrictSameResearcherForAvatar(clean, col.n)) {
      if (isRuntime) {
        runtimeRegisteredColleagueKeys.add(lower);
      }
      if (!allStrictCommon || fullWordCount >= 3) {
        coAuthorPortraitDirectory.set(lower, { u: col.u });
      }
      return { userId: col.u };
    }
  }

  negativeColleagueLookupCache.add(negKey);
  return null;
}

async function fetchStaticImageBuffer(
  url: string,
  manualRedirect: boolean = false,
  timeoutMs: number = 4000
): Promise<{ contentType: string; buffer: Buffer; status?: number; location?: string } | null> {
  try {
    const resp = await fetch(url, {
      ...(manualRedirect ? { redirect: 'manual' as const } : {}),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const ct = String(resp.headers.get('content-type') || '').split(';')[0].trim();
    const loc = String(resp.headers.get('location') || '');
    if (resp.status === 200 && ct.startsWith('image/')) {
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length > 200) {
        return { contentType: ct, buffer: buf, status: 200 };
      }
    }
    return { contentType: ct, buffer: Buffer.alloc(0), status: resp.status, location: loc };
  } catch {
    return null;
  }
}

// Controlled concurrency queue (max 5 concurrent outbound requests + 40ms spacing) & in-flight deduplication
const MAX_CONCURRENT_SCHOLAR_AVATAR_FETCHES = 10;
let activeScholarAvatarFetches = 0;
const scholarAvatarQueue: Array<() => void> = [];
const inflightAvatarPromises = new Map<
  string,
  Promise<{ contentType: string; buffer: Buffer } | null>
>();
const negativeScholarPhotoCache = new Map<string, number>();

function acquireScholarAvatarSlot(): Promise<void> {
  if (activeScholarAvatarFetches < MAX_CONCURRENT_SCHOLAR_AVATAR_FETCHES) {
    activeScholarAvatarFetches++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    scholarAvatarQueue.push(() => {
      activeScholarAvatarFetches++;
      resolve();
    });
  });
}

function releaseScholarAvatarSlot(): void {
  setTimeout(() => {
    activeScholarAvatarFetches = Math.max(0, activeScholarAvatarFetches - 1);
    const next = scholarAvatarQueue.shift();
    if (next) next();
  }, 15);
}

async function fetchScholarAvatarWithQueue(
  scholarUserId: string
): Promise<{ contentType: string; buffer: Buffer } | null> {
  const cleanId = scholarUserId.trim();
  if (!cleanId) return null;

  const cached = avatarBufferCache.get(cleanId);
  if (cached && Date.now() - cached.timestamp < 24 * 60 * 60 * 1000) {
    return { contentType: cached.contentType, buffer: cached.buffer };
  }

  const negTs = negativeScholarPhotoCache.get(cleanId);
  if (negTs && Date.now() - negTs < 15 * 60 * 1000) {
    return null;
  }

  const existingInflight = inflightAvatarPromises.get(cleanId);
  if (existingInflight) {
    return existingInflight;
  }

  const taskPromise = (async () => {
    await acquireScholarAvatarSlot();
    try {
      const candidateUrls: string[] = [];
      const seenUrls = new Set<string>();
      const pushUrl = (u: string) => {
        if (!u || seenUrls.has(u)) return;
        seenUrls.add(u);
        candidateUrls.push(u);
      };

      const extractedCached = scholarExtractedPhotoUrlsCache.get(cleanId);
      const hasFreshHtmlExtraction =
        Boolean(extractedCached) &&
        Date.now() - (extractedCached?.timestamp || 0) < 6 * 60 * 60 * 1000;

      if (hasFreshHtmlExtraction && extractedCached?.isExplicitDefault) {
        negativeScholarPhotoCache.set(cleanId, Date.now());
        return null;
      }

      if (extractedCached?.urls?.length) {
        for (const u of extractedCached.urls) {
          pushUrl(u);
        }
      }

      pushUrl(
        `https://scholar.googleusercontent.com/citations?view_op=medium_photo&user=${encodeURIComponent(
          cleanId
        )}`
      );
      pushUrl(
        `https://scholar.googleusercontent.com/citations?view_op=view_photo&user=${encodeURIComponent(
          cleanId
        )}`
      );
      pushUrl(
        `https://scholar.googleusercontent.com/citations?view_op=small_photo&user=${encodeURIComponent(
          cleanId
        )}`
      );

      let triedAnyCandidate = false;
      let sawNonDefaultFailure = false;

      for (const gsCdnUrl of candidateUrls) {
        // Never consume scholar.google.com profile rate-limit quota for avatars; use googleusercontent CDN only
        if (/^https?:\/\/scholar\.google\.com\//i.test(gsCdnUrl)) continue;
        triedAnyCandidate = true;
        let thisCandidateConfirmedDefault = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          const res = await fetchScholarPhotoBuffer(
            gsCdnUrl,
            3400,
            attempt === 1
          );
          if (res && res.status === 200 && res.buffer.length > 250) {
            avatarBufferCache.set(cleanId, {
              contentType: res.contentType,
              buffer: res.buffer,
              timestamp: Date.now(),
            });
            negativeScholarPhotoCache.delete(cleanId);
            return { contentType: res.contentType, buffer: res.buffer };
          }
          if (res?.isDefaultAvatar) {
            // Do NOT abort loop on medium_photo default redirect: smaller photos often exist at view_photo/small_photo or with citpid!
            thisCandidateConfirmedDefault = true;
            break;
          }
          if (res?.status === 404) {
            break;
          }
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 80));
          }
        }
        if (!thisCandidateConfirmedDefault) {
          sawNonDefaultFailure = true;
        }
      }

      if (hasFreshHtmlExtraction && triedAnyCandidate && !sawNonDefaultFailure) {
        negativeScholarPhotoCache.set(cleanId, Date.now());
      }

      return null;
    } finally {
      releaseScholarAvatarSlot();
      inflightAvatarPromises.delete(cleanId);
    }
  })();

  inflightAvatarPromises.set(cleanId, taskPromise);
  return taskPromise;
}

const wikidataAvatarLookupCache = new Map<
  string,
  { scholarId?: string; commonsUrl?: string; checkedAt: number }
>();
const orcidPortraitLookupCache = new Map<
  string,
  { imageUrl?: string; checkedAt: number }
>();
const coAuthorResolvedPhotoInflight = new Map<
  string,
  Promise<{ contentType: string; buffer: Buffer; resolvedScholarId?: string } | null>
>();
const negativeCoAuthorPhotoCache = new Map<string, number>();

async function extractWikidataClaimsMeta(
  qid: string
): Promise<{ scholarId?: string; commonsUrl?: string } | null> {
  const claimsUrl = `https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=${encodeURIComponent(
    qid
  )}&format=json`;
  const claimsRes = await fetch(claimsUrl, {
    headers: {
      'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
    },
    signal: AbortSignal.timeout(2500),
  });
  if (!claimsRes.ok) return null;
  const claimsData = (await claimsRes.json()) as any;
  const p1960 = claimsData?.claims?.P1960?.[0]?.mainsnak?.datavalue?.value;
  const p18 = claimsData?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
  const result: { scholarId?: string; commonsUrl?: string } = {};
  if (typeof p1960 === 'string' && isValidScholarId(p1960)) {
    result.scholarId = p1960.trim();
  }
  if (typeof p18 === 'string' && p18.trim().length > 0) {
    result.commonsUrl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(
      p18.trim()
    )}?width=256`;
  }
  return result.scholarId || result.commonsUrl ? result : null;
}

async function resolveVerifiedWikidataAvatarOrId(
  researcherName: string,
  orcidParam?: string
): Promise<{ scholarId?: string; commonsUrl?: string } | null> {
  const cleanOrcid = normalizeOrcidId(orcidParam || '');
  const clean = stripAcademicHonorifics(researcherName).trim();
  const cacheKey = cleanOrcid ? `orcid:${cleanOrcid}` : clean.toLowerCase();
  if (!cacheKey || (!cleanOrcid && clean.length < 4)) return null;

  const cached = wikidataAvatarLookupCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < 24 * 60 * 60 * 1000) {
    return cached;
  }

  // 1. Exact ORCID property (P496) lookup in Wikidata
  if (cleanOrcid) {
    try {
      const orcidSearchUrl = `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        `haswbstatement:P496=${cleanOrcid}`
      )}&format=json&srlimit=2`;
      const orcidRes = await fetch(orcidSearchUrl, {
        headers: {
          'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
        },
        signal: AbortSignal.timeout(2500),
      });
      if (orcidRes.ok) {
        const oData = (await orcidRes.json()) as any;
        for (const item of oData?.query?.search || []) {
          const qid = item?.title;
          if (!qid) continue;
          const meta = await extractWikidataClaimsMeta(qid);
          if (meta) {
            if (meta.scholarId && clean) {
              registerScholarColleague(clean, meta.scholarId, true);
            }
            const entry = { ...meta, checkedAt: Date.now() };
            wikidataAvatarLookupCache.set(cacheKey, entry);
            return entry;
          }
        }
      }
    } catch {
      // Ignore Wikidata P496 timeout
    }
  }

  // 2. Fallback to strict name search
  if (clean.length >= 4) {
    try {
      const searchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
        clean
      )}&language=en&format=json&limit=3`;
      const searchRes = await fetch(searchUrl, {
        headers: {
          'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
        },
        signal: AbortSignal.timeout(2500),
      });
      if (searchRes.ok) {
        const searchData = (await searchRes.json()) as any;
        for (const ent of searchData?.search || []) {
          const qid = ent?.id;
          const label = String(ent?.label || '');
          if (!qid || !isStrictSameResearcherForAvatar(clean, label)) continue;
          const meta = await extractWikidataClaimsMeta(qid);
          if (meta) {
            if (meta.scholarId) {
              registerScholarColleague(clean, meta.scholarId, true);
            }
            const entry = { ...meta, checkedAt: Date.now() };
            wikidataAvatarLookupCache.set(cacheKey, entry);
            return entry;
          }
        }
      }
    } catch {
      // Ignore Wikidata lookup timeout
    }
  }

  const empty = { checkedAt: Date.now() };
  wikidataAvatarLookupCache.set(cacheKey, empty);
  return null;
}

async function resolveOrcidInstitutionalPortrait(
  orcidParam: string
): Promise<{ contentType: string; buffer: Buffer } | null> {
  const cleanOrcid = normalizeOrcidId(orcidParam);
  if (!cleanOrcid) return null;

  const cachedUrl = orcidPortraitLookupCache.get(cleanOrcid);
  if (cachedUrl && Date.now() - cachedUrl.checkedAt < 24 * 60 * 60 * 1000) {
    if (!cachedUrl.imageUrl) return null;
    const cachedImg = await fetchStaticImageBuffer(cachedUrl.imageUrl, false, 3000);
    if (
      cachedImg &&
      cachedImg.status === 200 &&
      !cachedImg.contentType.includes('svg') &&
      cachedImg.buffer.length > 1200
    ) {
      return { contentType: cachedImg.contentType, buffer: cachedImg.buffer };
    }
    return null;
  }

  try {
    const personRes = await fetch(
      `https://pub.orcid.org/v3.0/${encodeURIComponent(cleanOrcid)}/person`,
      {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(2600),
      }
    );
    if (!personRes.ok) {
      orcidPortraitLookupCache.set(cleanOrcid, { checkedAt: Date.now() });
      return null;
    }
    const personJson = (await personRes.json()) as any;
    const candidatePages = pickInstitutionalProfileUrls(
      personJson?.['researcher-urls']?.['researcher-url'] || []
    ).slice(0, 2);

    for (const pageUrl of candidatePages) {
      try {
        const pageRes = await fetch(pageUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36',
          },
          signal: AbortSignal.timeout(2800),
        });
        if (!pageRes.ok) continue;
        const ct = String(pageRes.headers.get('content-type') || '');
        if (!ct.includes('html')) continue;
        const html = await pageRes.text();
        const portraitUrl = extractPortraitUrlFromHtml(html, pageUrl);
        if (!portraitUrl) continue;

        const img = await fetchStaticImageBuffer(portraitUrl, false, 3200);
        if (
          img &&
          img.status === 200 &&
          img.contentType.startsWith('image/') &&
          !img.contentType.includes('svg') &&
          img.buffer.length > 1200
        ) {
          orcidPortraitLookupCache.set(cleanOrcid, {
            imageUrl: portraitUrl,
            checkedAt: Date.now(),
          });
          return { contentType: img.contentType, buffer: img.buffer };
        }
      } catch {
        // Try next researcher URL
      }
    }
  } catch {
    // Ignore ORCID API timeout
  }

  orcidPortraitLookupCache.set(cleanOrcid, { checkedAt: Date.now() });
  return null;
}

const wikipediaPortraitCache = new Map<
  string,
  { imageUrl?: string; checkedAt: number }
>();

async function resolveWikipediaPortraitUrl(
  researcherName: string,
  universityHint?: string
): Promise<string | null> {
  const cleanName = stripAcademicHonorifics(researcherName).trim();
  if (!cleanName || cleanName.split(/\s+/).length < 2) return null;
  const cacheKey = cleanName.toLowerCase();
  const cached = wikipediaPortraitCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < 24 * 60 * 60 * 1000) {
    return cached.imageUrl || null;
  }

  try {
    const searchRes = await fetch(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        cleanName
      )}&srlimit=3&format=json`,
      {
        headers: {
          'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
        },
        signal: AbortSignal.timeout(2500),
      }
    );
    if (!searchRes.ok) return null;
    const searchJson = (await searchRes.json()) as any;
    const hits: any[] = Array.isArray(searchJson?.query?.search)
      ? searchJson.query.search
      : [];

    const uniTokens = normalizeAsciiWords(universityHint || '')
      .split(/\s+/)
      .filter((t) => t.length >= 4 && !/^(university|institute|college|school)$/i.test(t));

    const matchingTitles = hits
      .map((hit) => String(hit?.title || '').trim())
      .filter((title) => title && isStrictSameResearcherForAvatar(cleanName, title));

    const summaries = await Promise.all(
      matchingTitles.map(async (title) => {
        try {
          const summaryRes = await fetch(
            `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
              title.replace(/\s+/g, '_')
            )}`,
            {
              headers: {
                'User-Agent': 'ScholarLens/2.0 (mailto:research@scholarlens.org)',
              },
              signal: AbortSignal.timeout(2000),
            }
          );
          if (!summaryRes.ok) return null;
          return (await summaryRes.json()) as any;
        } catch {
          return null;
        }
      })
    );

    for (const summary of summaries) {
      if (!summary) continue;
      const bioText = `${summary?.description || ''} ${summary?.extract || ''}`.toLowerCase();
      const isAcademicBio =
        /\b(?:professor|researcher|scientist|computer\s+scientist|physicist|biologist|chemist|mathematician|physician|engineer|scholar|academic|fellow|university|faculty|dean|director)\b/i.test(
          bioText
        );
      if (!isAcademicBio) continue;
      if (uniTokens.length > 0) {
        const hasUniMatch = uniTokens.some((tok) => bioText.includes(tok));
        if (
          !hasUniMatch &&
          !/\b(?:stanford|berkeley|mit|harvard|oxford|cambridge|toronto|virginia|johns hopkins|columbia|nyu|cornell|eth|epfl|tsinghua)\b/i.test(
            bioText
          )
        ) {
          continue;
        }
      }
      const imgUrl = String(
        summary?.thumbnail?.source || summary?.originalimage?.source || ''
      ).trim();
      if (imgUrl && !imgUrl.endsWith('.svg')) {
        wikipediaPortraitCache.set(cacheKey, {
          imageUrl: imgUrl,
          checkedAt: Date.now(),
        });
        return imgUrl;
      }
    }
  } catch {
    // Ignore Wikipedia timeout
  }

  wikipediaPortraitCache.set(cacheKey, { checkedAt: Date.now() });
  return null;
}

async function resolveCoAuthorPhotoBuffer(params: {
  name?: string;
  university?: string;
  orcid?: string;
  skipScholarId?: string;
  fastOnly?: boolean;
}): Promise<{ contentType: string; buffer: Buffer; resolvedScholarId?: string } | null> {
  const rawName = String(params.name || '').trim();
  const cleanName =
    rawName && rawName.toLowerCase() !== 'scholar' ? rawName : '';
  const cleanOrcid = normalizeOrcidId(params.orcid || '') || '';
  const uni = String(params.university || '').trim();
  const uniNorm = uni && !/unlisted/i.test(uni) ? normalizeAsciiWords(uni) : '';
  const inflightKey = `${cleanOrcid}::${cleanName.toLowerCase()}::${uniNorm}`;
  if (!cleanOrcid && !cleanName) return null;

  const negTs = negativeCoAuthorPhotoCache.get(inflightKey);
  if (negTs && Date.now() - negTs < 15 * 60 * 1000) {
    return null;
  }

  const existing = coAuthorResolvedPhotoInflight.get(inflightKey);
  if (existing) return existing;

  const storeResolved = (img: {
    contentType: string;
    buffer: Buffer;
    resolvedScholarId?: string;
  }) => {
    const stamped = {
      contentType: img.contentType,
      buffer: img.buffer,
      timestamp: Date.now(),
    };
    if (img.resolvedScholarId) {
      avatarBufferCache.set(img.resolvedScholarId, stamped);
    }
    if (cleanOrcid) {
      avatarBufferCache.set(`orcid::${cleanOrcid}`, stamped);
    }
    if (cleanName) {
      avatarBufferCache.set(
        `name::${cleanName.toLowerCase()}${uniNorm ? `::${uniNorm}` : ''}`,
        stamped
      );
      avatarBufferCache.set(`name::${cleanName.toLowerCase()}`, stamped);
    }
    return img;
  };

  const resolveInternal = async () => {
    const deadlineAt = Date.now() + 7200;

    // 1. Parallel fast API lookup: Wikidata (P496/P1960/P18), strict Wikipedia portrait, and ORCID institutional portrait
    const [wikiRes, wikipediaRes, orcidRes] = await Promise.all([
      (async () => {
        const wikiMeta = await resolveVerifiedWikidataAvatarOrId(
          cleanName,
          cleanOrcid
        );
        if (wikiMeta?.scholarId && wikiMeta.scholarId !== params.skipScholarId) {
          const gsImg = await fetchScholarAvatarWithQueue(wikiMeta.scholarId);
          if (gsImg) {
            return storeResolved({ ...gsImg, resolvedScholarId: wikiMeta.scholarId });
          }
        }
        if (wikiMeta?.commonsUrl) {
          const commonsImg = await fetchStaticImageBuffer(
            wikiMeta.commonsUrl,
            false,
            2600
          );
          if (
            commonsImg &&
            commonsImg.status === 200 &&
            !commonsImg.contentType.includes('svg') &&
            commonsImg.buffer.length > 800
          ) {
            return storeResolved({
              contentType: commonsImg.contentType,
              buffer: commonsImg.buffer,
            });
          }
        }
        return null;
      })(),
      cleanName
        ? (async () => {
            const wikiImgUrl = await resolveWikipediaPortraitUrl(cleanName, uni);
            if (!wikiImgUrl) return null;
            const wikiImg = await fetchStaticImageBuffer(wikiImgUrl, false, 2600);
            if (
              wikiImg &&
              wikiImg.status === 200 &&
              !wikiImg.contentType.includes('svg') &&
              wikiImg.buffer.length > 800
            ) {
              return storeResolved({
                contentType: wikiImg.contentType,
                buffer: wikiImg.buffer,
              });
            }
            return null;
          })()
        : Promise.resolve(null),
      cleanOrcid
        ? resolveOrcidInstitutionalPortrait(cleanOrcid).then((img) =>
            img ? storeResolved(img) : null
          )
        : Promise.resolve(null),
    ]);

    if (wikiRes) return wikiRes;
    if (wikipediaRes) return wikipediaRes;
    if (orcidRes) return orcidRes;
    if (params.fastOnly) return null;

    // 2. Queued DuckDuckGo candidate Google Scholar IDs (max 1 query, test up to 2 candidates in parallel)
    if (cleanName && Date.now() < deadlineAt - 1200) {
      const queries = buildYahooScholarSearchQueries(cleanName, uni).slice(0, 1);
      const html = queries[0]
        ? await fetchDuckDuckGoHtmlWithQueue(queries[0], 3000)
        : null;
      const candidateIds = html
        ? extractCandidateScholarIdsFromSearchHtml(
            html,
            stripAcademicHonorifics(cleanName),
            uni,
            isStrictSameResearcherForAvatar
          ).filter((id) => isValidScholarId(id) && id !== params.skipScholarId)
        : [];
      if (candidateIds.length > 0) {
        const gsImgs = await Promise.all(
          candidateIds.slice(0, 2).map(async (candId) => {
            const img = await fetchScholarAvatarWithQueue(candId);
            return img ? { ...img, candId } : null;
          })
        );
        const hit = gsImgs.find(Boolean);
        if (hit) {
          registerScholarColleague(cleanName, hit.candId, true);
          return storeResolved({
            contentType: hit.contentType,
            buffer: hit.buffer,
            resolvedScholarId: hit.candId,
          });
        }
      }
    }

    // 3. Fallback to queued DuckDuckGo search for university faculty profile portraits
    if (cleanName && Date.now() < deadlineAt - 1200) {
      const facultyQuery = uni
        ? `"${stripAcademicHonorifics(cleanName)}" "${uni}"`
        : `"${stripAcademicHonorifics(cleanName)}" professor OR faculty`;
      const ddgHtml = await fetchDuckDuckGoHtmlWithQueue(facultyQuery, 2800);
      if (ddgHtml) {
        const urls = extractGeneralUrlsFromDdgHtml(ddgHtml)
          .filter((u) =>
            /\.(?:edu|ac\.[a-z]{2,3}|org)\b|\/(?:faculty|people|person|profile|staff|researchers|directory)\b/i.test(
              u
            )
          )
          .slice(0, 2);
        for (const pageUrl of urls) {
          if (Date.now() >= deadlineAt) break;
          try {
            const pageRes = await fetch(pageUrl, {
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36',
              },
              signal: AbortSignal.timeout(2000),
            });
            if (!pageRes.ok) continue;
            const ct = String(pageRes.headers.get('content-type') || '');
            if (!ct.includes('html')) continue;
            const html = await pageRes.text();
            const portraitUrl = extractPortraitUrlFromHtml(html, pageUrl);
            if (!portraitUrl) continue;
            const img = await fetchStaticImageBuffer(portraitUrl, false, 2200);
            if (
              img &&
              img.status === 200 &&
              img.contentType.startsWith('image/') &&
              !img.contentType.includes('svg') &&
              img.buffer.length > 1200
            ) {
              return storeResolved({
                contentType: img.contentType,
                buffer: img.buffer,
              });
            }
          } catch {
            // Ignore individual faculty page fetch error
          }
        }
      }
    }

    negativeCoAuthorPhotoCache.set(inflightKey, Date.now());
    return null;
  };

  const job = (async () => {
    try {
      return await Promise.race([
        resolveInternal(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 7500)),
      ]);
    } finally {
      coAuthorResolvedPhotoInflight.delete(inflightKey);
    }
  })();

  coAuthorResolvedPhotoInflight.set(inflightKey, job);
  return job;
}

async function expandColleagueGraphFromSeedIds(
  seedIds: string[],
  maxSeeds: number = 14
): Promise<number> {
  const now = Date.now();
  const candidates = [...new Set(seedIds.map((s) => s.trim()).filter(isValidScholarId))]
    .filter((id) => {
      if (inflightColleagueCrawls.has(id)) return false;
      const last = crawledColleaguesAt.get(id);
      return !last || now - last > 24 * 60 * 60 * 1000;
    })
    .slice(0, maxSeeds);

  if (candidates.length === 0) return 0;
  let added = 0;

  for (let i = 0; i < candidates.length; i += 3) {
    const chunk = candidates.slice(i, i + 3);
    await Promise.all(
      chunk.map(async (uid) => {
        inflightColleagueCrawls.add(uid);
        try {
          const url = `https://scholar.google.com/citations?view_op=list_colleagues&hl=en&user=${encodeURIComponent(
            uid
          )}`;
          const html = await fetchScholarPageHtml(url, true);
          crawledColleaguesAt.set(uid, Date.now());
          if (!html) return;
          const chunks = html.split(/<div class="gs_ai gs_scl[^"]*">/i).slice(1);
          for (const bHtml of chunks) {
            const uMatch = bHtml.match(/user=([a-zA-Z0-9_-]+)/i);
            const nMatch = bHtml.match(/class="gs_ai_name"[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i);
            const imgMatch = bHtml.match(/<img[^>]*src="([^"]+)"/i);
            if (uMatch?.[1] && nMatch?.[1]) {
              const cName = decodeHtmlEntities(nMatch[1].replace(/<[^>]+>/g, ' '))
                .replace(/,\s*(PhD|SMIEEE|MIEEE|FIEEE|Dr\.|Prof\.)/gi, '')
                .replace(/\s+/g, ' ')
                .trim();
              const imgSrc = imgMatch?.[1] ? decodeHtmlEntities(imgMatch[1]) : '';
              const hasCustomPhoto =
                Boolean(imgSrc) &&
                !imgSrc.includes('avatar_scholar') &&
                !imgSrc.includes('cleardot');
              registerScholarColleague(cName, uMatch[1], hasCustomPhoto);
              added++;
            }
          }
        } catch {
          // Ignore individual colleague crawl failure
        } finally {
          inflightColleagueCrawls.delete(uid);
        }
      })
    );
  }
  return added;
}

function applyColleagueDirectoryToPublications(publications: Publication[]): Publication[] {
  return publications.map((pub) => ({
    ...pub,
    coAuthors: (pub.coAuthors || []).map((ca) => {
      if (ca.scholarUserId) return ca;
      const meta = lookupColleagueAvatarMeta(ca.name, ca.countryCode);
      return meta?.userId ? { ...ca, scholarUserId: meta.userId } : ca;
    }),
  }));
}

function enrichAndPrewarmProfileCoAuthors(publications: Publication[]): Publication[] {
  const coAuthorCounts = new Map<string, number>();
  const unresolvedCoAuthorStats = new Map<
    string,
    { name: string; university: string; orcid?: string; count: number }
  >();
  const enriched = applyColleagueDirectoryToPublications(publications);
  for (const pub of enriched) {
    for (const ca of pub.coAuthors || []) {
      if (ca.scholarUserId) {
        coAuthorCounts.set(
          ca.scholarUserId,
          (coAuthorCounts.get(ca.scholarUserId) || 0) + 1
        );
      } else {
        const cleanKey = ca.name.trim().toLowerCase();
        if (cleanKey && cleanKey.split(/\s+/).length >= 2) {
          const prev = unresolvedCoAuthorStats.get(cleanKey);
          unresolvedCoAuthorStats.set(cleanKey, {
            name: ca.name.trim(),
            university: ca.universityName || '',
            orcid: ca.orcid || prev?.orcid,
            count: (prev?.count || 0) + 1,
          });
        }
      }
    }
  }

  // Background pre-warm top co-author avatars via CDN only (never trigger scholar.google.com colleague crawls that waste rate-limit budget)
  const sortedIds = [...coAuthorCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([id]) => id);
  const topUnresolved = [...unresolvedCoAuthorStats.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  setTimeout(async () => {
    for (const id of sortedIds) {
      if (!avatarBufferCache.has(id) && !negativeScholarPhotoCache.has(id)) {
        await fetchScholarAvatarWithQueue(id);
      }
    }
    for (const ca of topUnresolved) {
      const newlyDiscovered = lookupColleagueAvatarMeta(ca.name);
      if (newlyDiscovered?.userId) {
        const img = await fetchScholarAvatarWithQueue(newlyDiscovered.userId);
        if (img) {
          avatarBufferCache.set(`name::${ca.name.toLowerCase()}`, {
            ...img,
            timestamp: Date.now(),
          });
          continue;
        }
      }
      const nameKey = `name::${ca.name.toLowerCase()}`;
      if (!avatarBufferCache.has(nameKey)) {
        await resolveCoAuthorPhotoBuffer({
          name: ca.name,
          university: ca.university,
          orcid: ca.orcid,
        });
      }
    }
  }, 10);

  return enriched;
}

// ============================================================================
// 1-TO-1 AUTHORITATIVE GOOGLE SCHOLAR CLAIM & ORCID AUTHENTICATION ENGINE
// ============================================================================

interface StoredClaimRecord {
  scholarUserId: string;
  orcidId: string;
  claimedByUid: string;
  researcherName: string;
  scholarUrl: string;
  createdAt: string;
}

interface StoredOrcidUserRecord {
  uid: string;
  orcidId: string;
  scholarUserId: string;
  scholarUrl: string;
  displayName: string;
  photoURL?: string;
  verified: boolean;
  provider: 'orcid';
  createdAt: string;
}

const SCHOLAR_CLAIMS_FILE = path.resolve(process.cwd(), 'src/data/scholarClaims.json');

const scholarClaimsData: {
  claims: Record<string, StoredClaimRecord>;
  users: Record<string, StoredOrcidUserRecord>;
  config?: {
    orcidClientId?: string;
    orcidClientSecret?: string;
    orcidEnvironment?: 'production' | 'sandbox';
  };
} = { claims: {}, users: {} };

try {
  if (fs.existsSync(SCHOLAR_CLAIMS_FILE)) {
    const raw = fs.readFileSync(SCHOLAR_CLAIMS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      scholarClaimsData.claims = parsed.claims || {};
      scholarClaimsData.users = parsed.users || {};
      scholarClaimsData.config = parsed.config || {};
    }
  }
} catch (e) {
  console.error('Could not read scholarClaims.json, using memory store:', e);
}

function persistScholarClaimsToDisk(): void {
  try {
    if (process.env.VERCEL || process.env.READ_ONLY_FS === 'true') return;
    fs.writeFileSync(
      SCHOLAR_CLAIMS_FILE,
      JSON.stringify(scholarClaimsData, null, 2),
      'utf-8'
    );
  } catch (err) {
    console.warn('Could not persist scholar claims to disk (using Firestore/memory):', err);
  }
}

const orcidAccountMirror = createInMemoryAccountMirror();
for (const [key, legacyUser] of Object.entries(scholarClaimsData.users || {})) {
  const canonicalOrcid = normalizeOrcidId(legacyUser?.orcidId || key);
  if (!canonicalOrcid || !legacyUser?.uid) continue;
  const nowIso = legacyUser.createdAt || new Date().toISOString();
  orcidAccountMirror.setOrcidIndex({
    orcidId: canonicalOrcid,
    uid: legacyUser.uid,
    name: legacyUser.displayName || canonicalOrcid,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  orcidAccountMirror.setUser({
    uid: legacyUser.uid,
    name: legacyUser.displayName || canonicalOrcid,
    emailOrId: canonicalOrcid,
    photoURL: legacyUser.photoURL || undefined,
    scholarUrl: legacyUser.scholarUrl || undefined,
    scholarUserId: legacyUser.scholarUserId || undefined,
    orcidId: canonicalOrcid,
    verified: Boolean(legacyUser.verified ?? true),
    provider: 'orcid',
    createdAt: nowIso,
    updatedAt: nowIso,
  });
}

function getAuthSecret(): string {
  return deriveAuthSecret({
    sessionSecret: process.env.SESSION_SECRET,
    authSecret: process.env.AUTH_SECRET,
    orcidClientSecret: (process.env.ORCID_CLIENT_SECRET || '').trim(),
    firebaseProjectId: firebaseAppletConfig.projectId,
    firebaseApiKey: firebaseAppletConfig.apiKey,
  });
}

let _orcidStore: OrcidAccountStore | null = null;
function getOrcidStore(): OrcidAccountStore {
  if (!_orcidStore) {
    _orcidStore = new OrcidAccountStore({
      firestoreDocBase: FIRESTORE_DOC_BASE,
      getBridgeToken: getBridgeIdToken,
      mirror: orcidAccountMirror,
      onPersistMirror: () => {
        // Keep backward-compatible snapshot structure synced when disk is writable
        persistScholarClaimsToDisk();
      },
    });
  }
  return _orcidStore;
}

const SOCIAL_STORE_FILE = path.resolve(process.cwd(), 'src/data/scholarSocial.json');
let _socialStore: SocialNetworkStore | null = null;
function getSocialStore(): SocialNetworkStore {
  if (!_socialStore) {
    _socialStore = new SocialNetworkStore({
      firestoreDocBase: FIRESTORE_DOC_BASE,
      getBridgeToken: getBridgeIdToken,
      mirrorFilePath: SOCIAL_STORE_FILE,
      fallbackUsersProvider: () =>
        Object.values(scholarClaimsData.users || {})
          .filter((u) => Boolean(u?.uid))
          .map((u) => ({
            uid: u.uid,
            name: u.displayName || u.orcidId || 'Researcher',
            ...(u.photoURL ? { photoURL: u.photoURL } : {}),
            ...(u.scholarUrl ? { scholarUrl: u.scholarUrl } : {}),
            ...(u.scholarUserId ? { scholarUserId: u.scholarUserId } : {}),
            ...(u.orcidId ? { orcidId: u.orcidId } : {}),
            verified: Boolean(u.verified ?? true),
          })),
    });
  }
  return _socialStore;
}

const DEPARTMENTS_STORE_FILE = path.resolve(process.cwd(), 'src/data/departmentsStore.json');
let _departmentStore: DepartmentStore | null = null;
let _preRegisteredDeptsPromise: Promise<void> | null = null;
function getDepartmentStore(): DepartmentStore {
  if (!_departmentStore) {
    _departmentStore = new DepartmentStore({
      firestoreDocBase: FIRESTORE_DOC_BASE,
      getBridgeToken: getBridgeIdToken,
      mirrorFilePath: DEPARTMENTS_STORE_FILE,
    });
  }
  return _departmentStore;
}

async function ensurePreRegisteredDepartments(): Promise<void> {
  if (_preRegisteredDeptsPromise) return _preRegisteredDeptsPromise;
  _preRegisteredDeptsPromise = (async () => {
    const store = getDepartmentStore();
    try {
      const existingDepts = await store.listDepartments();
      for (const seed of PRE_REGISTERED_DEPARTMENTS) {
        const alreadyExists = existingDepts.some((d) =>
          isSameDepartmentIdentity(d, seed)
        );
        if (!alreadyExists) {
          const created = await store.createDepartment(seed);
          existingDepts.push(created);
        }
      }
      for (const designated of DESIGNATED_DEPARTMENT_OWNERS) {
        const match = existingDepts.find((d) =>
          isSameDepartmentIdentity(d, designated)
        );
        if (!match) continue;
        if (designated.ownerUid && match.ownerUid !== designated.ownerUid) {
          await store.transferDepartmentOwnership(
            match.departmentId,
            designated.ownerUid,
            designated.ownerName
          );
          dailyAnalysisCache.invalidateDepartment(match.departmentId);
        } else if (
          !designated.ownerUid &&
          designated.pendingOwnerUid &&
          designated.previousOwnerUids?.includes(match.ownerUid)
        ) {
          await store.transferDepartmentOwnership(
            match.departmentId,
            designated.pendingOwnerUid,
            designated.ownerName
          );
          dailyAnalysisCache.invalidateDepartment(match.departmentId);
        }
      }
    } catch (err) {
      console.warn('[DepartmentStore] Pre-registration check skipped:', err);
    }
  })();
  return _preRegisteredDeptsPromise;
}

async function syncDesignatedDepartmentOwnership(
  dept: DepartmentSummary | null,
  sessionUser: AuthenticatedResearcherRecord | null
): Promise<DepartmentSummary | null> {
  if (!dept || !sessionUser) return dept;
  const userEmail = String(sessionUser.emailOrId || '').trim().toLowerCase();
  if (!userEmail) return dept;

  const designated = DESIGNATED_DEPARTMENT_OWNERS.find(
    (entry) =>
      entry.ownerEmail.toLowerCase() === userEmail &&
      isSameDepartmentIdentity(entry, dept)
  );
  if (!designated || dept.ownerUid === sessionUser.uid) {
    return dept;
  }
  const transferred = await getDepartmentStore().transferDepartmentOwnership(
    dept.departmentId,
    sessionUser.uid,
    sessionUser.name || designated.ownerName
  );
  dailyAnalysisCache.invalidateDepartment(dept.departmentId);
  return transferred;
}

function buildWorksDigestFromProfile(profile: ResearcherProfile) {
  const cleanId = String(profile.scholarUserId || '').trim();
  if (!cleanId || !Array.isArray(profile.publications)) return null;
  const works: DigestWorkItem[] = [...profile.publications]
    .sort((a, b) => (b.year || 0) - (a.year || 0) || (b.citations || 0) - (a.citations || 0))
    .slice(0, 60)
    .map((p) => ({
      id: p.id,
      title: p.title,
      venue: p.venue,
      year: p.year,
      citations: p.citations || 0,
      quartile: p.quartile,
      type: p.type,
      ...(p.doi ? { doi: p.doi } : {}),
      ...(p.url ? { url: p.url } : {}),
      coAuthorNames: (p.coAuthors || [])
        .map((c) => c.name)
        .filter((n) => Boolean(n && !isSameResearcherName(n, profile.name)))
        .slice(0, 8),
    }));

  const coAuthorMap = new Map<string, DigestCoAuthorSummary>();
  for (const pub of profile.publications) {
    for (const ca of pub.coAuthors || []) {
      const cleanName = String(ca.name || '').trim();
      if (!cleanName || isSameResearcherName(cleanName, profile.name)) continue;
      const key = normalizeResearcherKey(cleanName);
      if (!key) continue;
      const existing = coAuthorMap.get(key);
      if (!existing) {
        coAuthorMap.set(key, {
          name: cleanName,
          ...(ca.scholarUserId ? { scholarUserId: ca.scholarUserId } : {}),
          ...(ca.universityName ? { universityName: ca.universityName } : {}),
          ...(ca.country ? { country: ca.country } : {}),
        });
      } else if (!existing.scholarUserId && ca.scholarUserId) {
        existing.scholarUserId = ca.scholarUserId;
      }
    }
  }

  return {
    scholarUserId: cleanId,
    name: profile.name,
    affiliation: profile.homeUniversity || profile.affiliation || 'Academic Researcher',
    country: profile.homeCountry || '',
    avatarUrl: profile.avatarUrl,
    ...(profile.orcid ? { orcid: profile.orcid } : {}),
    ...(Array.isArray(profile.fields) && profile.fields.length > 0
      ? { fields: profile.fields.slice(0, 12) }
      : {}),
    totalCitations: profile.officialMetrics?.totalCitations || 0,
    hIndex: profile.officialMetrics?.hIndex || 0,
    i10Index: profile.officialMetrics?.i10Index ?? 0,
    publicationCount: profile.publications.length,
    updatedAt: new Date().toISOString(),
    coAuthors: Array.from(coAuthorMap.values()).slice(0, 60),
    works,
  };
}

function isLocalHostname(req: express.Request): boolean {
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').toLowerCase();
  return host.startsWith('localhost') || host.startsWith('127.0.0.1');
}

function setOrcidSessionCookie(
  res: express.Response,
  baseUrl: string,
  user: AuthenticatedResearcherRecord
): void {
  const sessionToken = createSignedSessionToken(
    { uid: user.uid, orcidId: user.orcidId, name: user.name, provider: user.provider },
    getAuthSecret()
  );
  res.append(
    'Set-Cookie',
    serializeCookie(ORCID_SESSION_COOKIE_NAME, sessionToken, {
      httpOnly: true,
      secure: baseUrl.startsWith('https://'),
      sameSite: 'Lax',
      path: '/',
      maxAgeSeconds: 7 * 24 * 60 * 60,
    })
  );
}

function clearAuthCookie(res: express.Response, name: string, baseUrl: string): void {
  res.append(
    'Set-Cookie',
    serializeCookie(name, '', {
      httpOnly: true,
      secure: baseUrl.startsWith('https://'),
      sameSite: 'Lax',
      path: '/',
      maxAgeSeconds: 0,
    })
  );
}

const VERIFIED_BEARER_TOKEN_TTL_MS = 5 * 60 * 1000;
const verifiedBearerTokenCache = new Map<
  string,
  { expiresAt: number; user: AuthenticatedResearcherRecord }
>();

const VERIFIED_SESSION_UID_TTL_MS = 2 * 60 * 1000;
const verifiedSessionUidCache = new Map<
  string,
  { expiresAt: number; user: AuthenticatedResearcherRecord }
>();

function cacheVerifiedRecord<T>(
  map: Map<string, { expiresAt: number; user: T }>,
  key: string,
  user: T,
  ttlMs: number
): void {
  if (map.size >= 500) {
    const now = Date.now();
    for (const [k, entry] of map.entries()) {
      if (entry.expiresAt <= now) map.delete(k);
    }
    if (map.size >= 500) {
      const oldestKey = map.keys().next().value;
      if (oldestKey) map.delete(oldestKey);
    }
  }
  map.set(key, { expiresAt: Date.now() + ttlMs, user });
}

function invalidateVerifiedUserCache(uid?: string): void {
  if (!uid) return;
  verifiedSessionUidCache.delete(uid);
  for (const [tokenHash, entry] of verifiedBearerTokenCache.entries()) {
    if (entry.user.uid === uid) {
      verifiedBearerTokenCache.delete(tokenHash);
    }
  }
}

async function verifySessionUserFromRequest(
  req: express.Request
): Promise<AuthenticatedResearcherRecord | null> {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[ORCID_SESSION_COOKIE_NAME];
  if (rawToken) {
    const session = verifySignedSessionToken(rawToken, getAuthSecret());
    if (session?.uid) {
      const cachedCookieUser = verifiedSessionUidCache.get(session.uid);
      if (cachedCookieUser && cachedCookieUser.expiresAt > Date.now()) {
        return cachedCookieUser.user;
      }
      const lookup = await getOrcidStore().getUserLookupResult(session.uid);
      if (lookup.status === 'FOUND') {
        cacheVerifiedRecord(
          verifiedSessionUidCache,
          session.uid,
          lookup.user,
          VERIFIED_SESSION_UID_TTL_MS
        );
        return lookup.user;
      }
      if (lookup.status === 'UNAVAILABLE') {
        const canonicalOrcid = normalizeOrcidId(session.orcidId) || undefined;
        return {
          uid: session.uid,
          name: session.name || canonicalOrcid || 'Researcher',
          emailOrId: canonicalOrcid || session.uid,
          ...(canonicalOrcid ? { orcidId: canonicalOrcid } : {}),
          verified: Boolean(canonicalOrcid || session.provider !== 'email'),
          provider: session.provider,
        };
      }
    }
  }

  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const idToken = authHeader.slice(7).trim();
    if (idToken) {
      const tokenHash = crypto
        .createHash('sha256')
        .update(idToken)
        .digest('hex');
      const cachedBearer = verifiedBearerTokenCache.get(tokenHash);
      if (cachedBearer && cachedBearer.expiresAt > Date.now()) {
        return cachedBearer.user;
      }

      try {
        const resp = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebaseAppletConfig.apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken }),
            signal: AbortSignal.timeout(3500),
          }
        );
        if (resp.ok) {
          const data = (await resp.json()) as {
            users?: Array<{
              localId?: string;
              email?: string;
              emailVerified?: boolean;
              displayName?: string;
              photoUrl?: string;
            }>;
          };
          const fbUser = data?.users?.[0];
          if (fbUser?.localId && fbUser.emailVerified !== false) {
            const safeUid = fbUser.localId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
            const lookup = await getOrcidStore().getUserLookupResult(safeUid);
            const resolvedUser: AuthenticatedResearcherRecord =
              lookup.status === 'FOUND'
                ? {
                    ...lookup.user,
                    emailOrId:
                      lookup.user.emailOrId && lookup.user.emailOrId.includes('@')
                        ? lookup.user.emailOrId
                        : fbUser.email || lookup.user.emailOrId,
                  }
                : {
                    uid: safeUid,
                    name: fbUser.displayName || fbUser.email || 'Researcher',
                    emailOrId: fbUser.email || safeUid,
                    photoURL: fbUser.photoUrl || '',
                    verified: true,
                    provider: 'google',
                  };
            cacheVerifiedRecord(
              verifiedBearerTokenCache,
              tokenHash,
              resolvedUser,
              VERIFIED_BEARER_TOKEN_TTL_MS
            );
            return resolvedUser;
          }
        }
      } catch {
        // Ignore transient token validation failure
      }
    }
  }

  return null;
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function serializeForInlineScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function getPublicBaseUrl(req: express.Request): string {
  return resolvePublicBaseUrl({
    appUrlEnv: process.env.APP_URL,
    headers: req.headers,
    protocol: req.protocol,
  });
}

interface OrcidPublicData {
  orcidId: string;
  names: string[];
  employments: string[];
  works: string[];
  researcherUrls: string[];
}

function parseOrcidRecordJson(orcidId: string, data: any): OrcidPublicData {
  const names: string[] = [];
  const employments: string[] = [];
  const works: string[] = [];
  const researcherUrls: string[] = [];

  const person = data?.person || {};
  const nameObj = person?.name || {};
  const given = nameObj['given-names']?.value || '';
  const family = nameObj['family-name']?.value || '';
  const credit = nameObj['credit-name']?.value || '';

  if (given && family) names.push(`${given} ${family}`.trim());
  if (family && given) names.push(`${family} ${given}`.trim());
  if (credit) names.push(credit.trim());
  if (given && !family) names.push(given.trim());
  if (family && !given) names.push(family.trim());

  const otherNames = person['other-names']?.['other-name'] || [];
  for (const o of otherNames) {
    if (o?.content) names.push(o.content.trim());
  }

  const empGroups =
    data['activities-summary']?.employments?.['affiliation-group'] || [];
  for (const g of empGroups) {
    for (const s of g?.summaries || []) {
      const org = s?.['employment-summary']?.organization?.name;
      if (org) employments.push(org.trim());
    }
  }

  const workGroups = data['activities-summary']?.works?.group || [];
  for (const g of workGroups.slice(0, 50)) {
    for (const w of g?.['work-summary'] || []) {
      const title = w?.title?.title?.value;
      if (title) works.push(title.trim());
    }
  }

  const urls = person['researcher-urls']?.['researcher-url'] || [];
  for (const u of urls) {
    const rawUrl = u?.url?.value;
    const labelVal = u?.['url-name']?.value;
    if (rawUrl) researcherUrls.push(String(rawUrl).trim());
    if (labelVal && labelVal !== rawUrl) researcherUrls.push(String(labelVal).trim());
  }

  return { orcidId, names, employments, works, researcherUrls };
}

async function fetchOrcidPublicRecord(
  cleanOrcid: string
): Promise<OrcidPublicData | null> {
  try {
    const resp = await fetch(
      `https://pub.orcid.org/v3.0/${encodeURIComponent(cleanOrcid)}/record`,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent':
            'ScholarLens/2.0 (Academic Identity Verification; https://scholarlens.org)',
        },
        signal: AbortSignal.timeout(6000),
      }
    );
    if (!resp.ok) {
      if (resp.status === 404) return null;
      // Retry once in case of transient network glitch
      const retry = await fetch(
        `https://pub.orcid.org/v3.0/${encodeURIComponent(cleanOrcid)}/record`,
        {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(6000),
        }
      );
      if (!retry.ok) return null;
      return parseOrcidRecordJson(cleanOrcid, await retry.json());
    }
    return parseOrcidRecordJson(cleanOrcid, await resp.json());
  } catch {
    return null;
  }
}

async function getOrBuildProfileForVerification(
  scholarUserId: string,
  authorName?: string
): Promise<ResearcherProfile | null> {
  const result = await buildLiveResearcherProfile(
    scholarUserId,
    authorName || ''
  );
  return result?.profile || null;
}

const NAME_PREFIX_WORDS = new Set([
  'md',
  'mohammad',
  'muhammad',
  'mohammed',
  'mohamed',
  'al',
  'ul',
  'ur',
  'bin',
  'binti',
  'abdul',
  'abdullah',
  'abdulla',
  'syed',
  'sk',
  'sheikh',
  'dewan',
  'mir',
  'kazi',
  'shah',
]);

function verifyAuthenticityBetweenOrcidAndScholar(
  orcidData: OrcidPublicData,
  scholarProfile: ResearcherProfile
): {
  verified: boolean;
  score: number;
  reason: string;
  matchedDetails: {
    matchedName?: string;
    matchedWorksCount: number;
    matchedAffiliation?: string;
    matchedDirectUrl?: boolean;
  };
} {
  const scholarNameClean = stripAcademicHonorifics(scholarProfile.name)
    .toLowerCase()
    .trim();
  const scholarTokens = scholarNameClean
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  // 1. Check direct profile URL match in ORCID researcher-urls
  const cleanScholarId = scholarProfile.scholarUserId.toLowerCase().trim();
  let matchedDirectUrl = false;
  for (const u of orcidData.researcherUrls) {
    const lowerU = u.toLowerCase();
    if (
      lowerU.includes('scholar.google.') &&
      (lowerU.includes(`user=${cleanScholarId}`) || lowerU.includes(cleanScholarId))
    ) {
      matchedDirectUrl = true;
      break;
    }
  }

  // 2. Name Matching
  let bestNameMatch: string | undefined;
  let nameMatchScore = 0; // 0 to 100

  for (const rawOrcidName of orcidData.names) {
    const cleanOrcidName = stripAcademicHonorifics(rawOrcidName)
      .toLowerCase()
      .trim();
    if (!cleanOrcidName) continue;

    if (isStrictSameResearcherForAvatar(cleanOrcidName, scholarNameClean)) {
      nameMatchScore = Math.max(nameMatchScore, 95);
      bestNameMatch = rawOrcidName;
    }

    const orcidTokens = cleanOrcidName.split(/\s+/).filter((w) => w.length >= 2);
    const commonTokens = orcidTokens.filter((t) => scholarTokens.includes(t));
    if (commonTokens.length >= 2) {
      nameMatchScore = Math.max(nameMatchScore, 90);
      bestNameMatch = rawOrcidName;
    } else if (commonTokens.length === 1 && orcidTokens.length >= 1 && scholarTokens.length >= 1) {
      const token = commonTokens[0];
      if (!NAME_PREFIX_WORDS.has(token) && token.length >= 4) {
        nameMatchScore = Math.max(nameMatchScore, 70);
        if (!bestNameMatch) bestNameMatch = rawOrcidName;
      }
    }
  }

  // 3. Works / Publication Overlap
  const normalizeTitle = (t: string) =>
    t
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const scholarTitleTokensList = (scholarProfile.publications || [])
    .slice(0, 100)
    .map((p) => {
      return new Set(
        normalizeTitle(p.title)
          .split(' ')
          .filter((w) => w.length >= 4)
      );
    });

  let matchedWorksCount = 0;
  for (const orcidWorkTitle of orcidData.works) {
    const orcidTokens = new Set(
      normalizeTitle(orcidWorkTitle)
        .split(' ')
        .filter((w) => w.length >= 4)
    );
    if (orcidTokens.size < 3) continue;

    for (const scholarTokensSet of scholarTitleTokensList) {
      let intersection = 0;
      for (const t of orcidTokens) {
        if (scholarTokensSet.has(t)) intersection++;
      }
      const jaccard =
        intersection / Math.max(orcidTokens.size, scholarTokensSet.size);
      if (jaccard >= 0.55 || intersection >= 5) {
        matchedWorksCount++;
        break;
      }
    }
    if (matchedWorksCount >= 3) break;
  }

  // 4. Affiliation / University Overlap
  let matchedAffiliation: string | undefined;
  const scholarUniClean = (
    scholarProfile.homeUniversity ||
    scholarProfile.affiliation ||
    ''
  ).toLowerCase();
  for (const emp of orcidData.employments) {
    const empLower = emp.toLowerCase();
    const uniTokens = scholarUniClean
      .split(/\s+/)
      .filter(
        (w) =>
          w.length >= 4 &&
          !['university', 'institute', 'department', 'faculty'].includes(w)
      );
    if (uniTokens.some((t) => empLower.includes(t))) {
      matchedAffiliation = emp;
      break;
    }
  }

  // Final Decision Matrix
  let isVerified = false;
  let reason = '';
  let overallScore = 0;

  if (matchedDirectUrl) {
    isVerified = true;
    overallScore = 100;
    reason = 'Direct Google Scholar profile link verified on ORCID record.';
  } else if (nameMatchScore >= 80 && matchedWorksCount >= 1) {
    isVerified = true;
    overallScore = 95;
    reason = `Verified: Researcher name and ${matchedWorksCount} publication(s) match between ORCID and Google Scholar.`;
  } else if (nameMatchScore >= 80 && matchedAffiliation) {
    isVerified = true;
    overallScore = 90;
    reason = `Verified: Researcher name and institutional affiliation (${matchedAffiliation}) match between ORCID and Google Scholar.`;
  } else if (nameMatchScore >= 90) {
    isVerified = true;
    overallScore = 85;
    reason = 'Verified: Exact researcher identity and author name confirmed on ORCID.';
  } else if (nameMatchScore < 50) {
    isVerified = false;
    overallScore = 10;
    reason = `Name mismatch: ORCID name (${orcidData.names.join(', ') || 'Unknown'}) does not match Google Scholar profile (${scholarProfile.name}).`;
  } else {
    isVerified = false;
    overallScore = 40;
    reason = 'Insufficient verification signals: Name similarity is weak, and no shared publications or institutions were found.';
  }

  return {
    verified: isVerified,
    score: overallScore,
    reason,
    matchedDetails: {
      matchedName: bestNameMatch,
      matchedWorksCount,
      matchedAffiliation,
      matchedDirectUrl,
    },
  };
}

function parseRequiredScholarInput(rawInput: string):
  | { ok: true; scholarUserId: string; scholarQueryName?: string; scholarUrl: string }
  | { ok: false; error: string } {
  const parsed = parseStrictGoogleScholarProfileInput(String(rawInput || '').trim());
  if (!parsed.valid || !parsed.userId) {
    return {
      ok: false,
      error:
        parsed.error ||
        'Please enter a valid Google Scholar profile link (e.g. https://scholar.google.com/citations?user=...) or Scholar ID before continuing to ORCID.',
    };
  }
  const scholarUserId = parsed.userId.trim();
  return {
    ok: true,
    scholarUserId,
    ...(parsed.queryName?.trim() ? { scholarQueryName: parsed.queryName.trim() } : {}),
    scholarUrl: `https://scholar.google.com/citations?user=${scholarUserId}`,
  };
}

async function verifyOrcidMatchesGoogleScholar(params: {
  orcidId: string;
  orcidFallbackName?: string;
  scholarUserId: string;
  scholarQueryName?: string;
}): Promise<{
  scholarUserId: string;
  scholarUrl: string;
  scholarProfile: ResearcherProfile;
  authCheck: ReturnType<typeof verifyAuthenticityBetweenOrcidAndScholar>;
}> {
  const scholarUserId = params.scholarUserId.trim();
  const scholarUrl = `https://scholar.google.com/citations?user=${scholarUserId}`;

  // 1-to-1 Profile Locking Check (Firestore first, in-memory fallback)
  const existingClaim =
    (await getOrcidStore().getScholarClaim(scholarUserId)) ||
    scholarClaimsData.claims[scholarUserId] ||
    null;
  if (existingClaim && existingClaim.orcidId !== params.orcidId) {
    throw new OrcidConflictError(
      `This Google Scholar profile has already been claimed and verified by another authentic researcher (ORCID: ${existingClaim.orcidId.slice(
        0,
        4
      )}****${existingClaim.orcidId.slice(-4)}).`
    );
  }

  const [scholarProfile, rawOrcidRecord] = await Promise.all([
    getOrBuildProfileForVerification(scholarUserId, params.scholarQueryName),
    fetchOrcidPublicRecord(params.orcidId),
  ]);

  if (!scholarProfile) {
    throw new OrcidUnauthorizedError(
      `Could not retrieve Google Scholar profile for ID '${scholarUserId}'. Account creation rejected.`
    );
  }

  const fallbackName = String(params.orcidFallbackName || '').trim();
  const hasUsableFallbackName = Boolean(fallbackName && fallbackName !== params.orcidId);
  let effectiveOrcidData: OrcidPublicData | null = rawOrcidRecord;

  if (effectiveOrcidData) {
    if (
      hasUsableFallbackName &&
      !effectiveOrcidData.names.some((n) => n.toLowerCase() === fallbackName.toLowerCase())
    ) {
      effectiveOrcidData = {
        ...effectiveOrcidData,
        names: [...effectiveOrcidData.names, fallbackName],
      };
    }
  } else if (hasUsableFallbackName) {
    effectiveOrcidData = {
      orcidId: params.orcidId,
      names: [fallbackName],
      employments: [],
      works: [],
      researcherUrls: [],
    };
  }

  if (!effectiveOrcidData) {
    throw new OrcidUnauthorizedError(
      `ORCID iD '${params.orcidId}' details could not be retrieved from the official ORCID registry to verify profile ownership.`
    );
  }

  const isSyntheticEmptyStub =
    scholarProfile.name.trim().toLowerCase() === scholarUserId.toLowerCase() &&
    (scholarProfile.publications?.length || 0) === 0;

  const authCheck = verifyAuthenticityBetweenOrcidAndScholar(
    effectiveOrcidData,
    scholarProfile
  );

  if (isSyntheticEmptyStub && !authCheck.matchedDetails.matchedDirectUrl) {
    throw new OrcidUnauthorizedError(
      `Could not load Google Scholar profile metadata for '${scholarUserId}' to verify ownership against your ORCID account. Account creation rejected.`
    );
  }

  if (!authCheck.verified) {
    throw new OrcidUnauthorizedError(
      `Verification failed: Your ORCID profile does not match the submitted Google Scholar profile (${
        scholarProfile.name || scholarUserId
      }). ${authCheck.reason} Account creation was rejected.`
    );
  }

  return {
    scholarUserId,
    scholarUrl,
    scholarProfile,
    authCheck,
  };
}

// 1. Helper: Get effective ORCID OAuth configuration
function getEffectiveOrcidConfig(req: express.Request) {
  const envClientId = (process.env.ORCID_CLIENT_ID || '').trim();
  const envClientSecret = (process.env.ORCID_CLIENT_SECRET || '').trim();
  const savedConfig = scholarClaimsData.config || {};

  const rawClientId =
    envClientId && envClientId !== 'MY_ORCID_CLIENT_ID'
      ? envClientId
      : (savedConfig.orcidClientId || '').trim();
  const rawClientSecret =
    envClientSecret && envClientSecret !== 'MY_ORCID_CLIENT_SECRET'
      ? envClientSecret
      : (savedConfig.orcidClientSecret || '').trim();
  const environment: OrcidEnvironment =
    process.env.ORCID_ENVIRONMENT === 'sandbox'
      ? 'sandbox'
      : savedConfig.orcidEnvironment === 'sandbox'
      ? 'sandbox'
      : 'production';

  const clientIdCheck = validateOrcidClientId(rawClientId);
  const clientId = clientIdCheck.valid ? clientIdCheck.clientId : '';
  const hasSecret = Boolean(
    rawClientSecret &&
      rawClientSecret !== 'MY_ORCID_CLIENT_SECRET' &&
      rawClientSecret.length > 5
  );
  const clientSecret = hasSecret ? rawClientSecret : '';
  const isConfigured = Boolean(clientIdCheck.valid && hasSecret);
  const configError = !clientIdCheck.valid
    ? clientIdCheck.error
    : !hasSecret
    ? 'ORCID_CLIENT_SECRET is missing or invalid. Copy your Client Secret from ORCID Developer Tools.'
    : undefined;

  const endpoints = getOrcidEndpoints(environment);
  const baseUrl = getPublicBaseUrl(req);
  const redirectUri = `${baseUrl}/auth/orcid/callback`;

  return {
    clientId,
    clientSecret,
    environment,
    isConfigured,
    configError,
    configuredViaEnv: Boolean(
      envClientId &&
        envClientId !== 'MY_ORCID_CLIENT_ID' &&
        envClientSecret &&
        envClientSecret !== 'MY_ORCID_CLIENT_SECRET'
    ),
    domain: endpoints.baseDomain,
    endpoints,
    baseUrl,
    redirectUri,
  };
}

function buildOrcidAuthorizationRequest(
  req: express.Request,
  res: express.Response,
  config: ReturnType<typeof getEffectiveOrcidConfig>,
  options: {
    mode?: 'popup' | 'redirect';
    linkUid?: string;
    scholarUserId?: string;
    scholarQueryName?: string;
  } = {}
): string {
  const { stateToken, payload } = createSignedOAuthState(
    {
      redirectUri: config.redirectUri,
      env: config.environment,
      mode: options.mode === 'redirect' ? 'redirect' : 'popup',
      linkUid: options.linkUid,
      scholarUserId: options.scholarUserId,
      scholarQueryName: options.scholarQueryName,
    },
    getAuthSecret()
  );

  res.append(
    'Set-Cookie',
    serializeCookie(ORCID_STATE_COOKIE_NAME, payload.csrf, {
      httpOnly: true,
      secure: config.baseUrl.startsWith('https://'),
      sameSite: 'Lax',
      path: '/',
      maxAgeSeconds: 10 * 60,
    })
  );

  const authParams = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    scope: 'openid',
    redirect_uri: config.redirectUri,
    state: stateToken,
    nonce: payload.nonce,
  });

  return `${config.endpoints.authorizeUrl}?${authParams.toString()}`;
}

// 1. Get ORCID OAuth URL (requires Google Scholar link/ID first; supports popup & redirect modes + optional link mode)
app.get('/api/auth/orcid/url', async (req, res) => {
  const config = getEffectiveOrcidConfig(req);
  const mode = req.query.mode === 'redirect' ? 'redirect' : 'popup';
  const wantsLink = req.query.link === '1' || req.query.link === 'true';

  if (!config.isConfigured) {
    res.json({
      url: `${config.baseUrl}/auth/orcid/setup`,
      configured: false,
      configError: config.configError,
      redirectUri: config.redirectUri,
      environment: config.environment,
      mode,
    });
    return;
  }

  const rawScholarInput = String(
    req.query.scholarInput || req.query.scholarUrl || req.query.scholarUserId || ''
  ).trim();
  const parsedScholar = parseRequiredScholarInput(rawScholarInput);
  if (!parsedScholar.ok) {
    res.status(400).json({ error: parsedScholar.error });
    return;
  }

  let linkUid: string | undefined;
  if (wantsLink) {
    const existingSession = await verifySessionUserFromRequest(req);
    if (existingSession?.uid) {
      linkUid = existingSession.uid;
    }
  }

  const authUrl = buildOrcidAuthorizationRequest(req, res, config, {
    mode,
    linkUid,
    scholarUserId: parsedScholar.scholarUserId,
    scholarQueryName: parsedScholar.scholarQueryName,
  });
  res.json({
    url: authUrl,
    configured: true,
    redirectUri: config.redirectUri,
    environment: config.environment,
    mode,
    scholarUserId: parsedScholar.scholarUserId,
  });
});

// 1a. Full-page / direct redirect entry point (fallback when browser popups are blocked)
app.get(['/auth/orcid/authorize', '/auth/orcid/login'], async (req, res) => {
  const config = getEffectiveOrcidConfig(req);
  const mode = req.query.mode === 'popup' ? 'popup' : 'redirect';
  if (!config.isConfigured) {
    res.redirect(`${config.baseUrl}/auth/orcid/setup`);
    return;
  }

  const rawScholarInput = String(
    req.query.scholarInput || req.query.scholarUrl || req.query.scholarUserId || ''
  ).trim();
  const parsedScholar = parseRequiredScholarInput(rawScholarInput);
  if (!parsedScholar.ok) {
    if (mode === 'popup') {
      res.status(400).send(renderOrcidCallbackHtml({ ok: false, error: parsedScholar.error }));
    } else {
      res.redirect(302, `/?orcid_auth_error=${encodeURIComponent(parsedScholar.error)}`);
    }
    return;
  }

  const authUrl = buildOrcidAuthorizationRequest(req, res, config, {
    mode,
    scholarUserId: parsedScholar.scholarUserId,
    scholarQueryName: parsedScholar.scholarQueryName,
  });
  res.redirect(authUrl);
});

// 1b. Save ORCID OAuth App Configuration & Credentials (localhost development only)
app.post('/api/auth/orcid/save-config', (req, res) => {
  const currentConfig = getEffectiveOrcidConfig(req);
  if (currentConfig.configuredViaEnv) {
    res.status(403).json({
      error: 'ORCID credentials are managed via server environment variables.',
    });
    return;
  }
  if (!isLocalHostname(req)) {
    res.status(403).json({
      error:
        'Runtime credential setup is restricted to localhost. Configure ORCID_CLIENT_ID and ORCID_CLIENT_SECRET in your deployment environment variables.',
    });
    return;
  }

  const { clientId, clientSecret, environment } = req.body || {};
  const cleanClientId = String(clientId || '').trim();
  const cleanClientSecret = String(clientSecret || '').trim();
  const cleanEnv: OrcidEnvironment =
    environment === 'sandbox' ? 'sandbox' : 'production';

  const clientIdCheck = validateOrcidClientId(cleanClientId);
  if (!clientIdCheck.valid) {
    res.status(400).json({
      error:
        clientIdCheck.error ||
        'Please enter a valid ORCID Client ID (e.g. APP-1234567890ABCDEF).',
    });
    return;
  }
  if (!cleanClientSecret || cleanClientSecret.length < 5) {
    res.status(400).json({
      error: 'Please enter your ORCID Client Secret.',
    });
    return;
  }

  scholarClaimsData.config = {
    orcidClientId: clientIdCheck.clientId,
    orcidClientSecret: cleanClientSecret,
    orcidEnvironment: cleanEnv,
  };
  persistScholarClaimsToDisk();

  const updatedConfig = getEffectiveOrcidConfig(req);
  const authUrl = buildOrcidAuthorizationRequest(req, res, updatedConfig, { mode: 'popup' });

  res.json({
    success: true,
    authUrl,
  });
});

// 1c. Official ORCID OAuth Setup & Redirect Gateway
app.get(
  ['/auth/orcid/setup', '/auth/orcid/bridge', '/auth/orcid/bridge/'],
  (req, res) => {
    const config = getEffectiveOrcidConfig(req);

    // If already configured with credentials, redirect directly to official ORCID OAuth authorization server
    if (config.isConfigured) {
      const authUrl = buildOrcidAuthorizationRequest(req, res, config, { mode: 'popup' });
      res.redirect(authUrl);
      return;
    }

    // Otherwise render official setup interface for registering credentials
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Connect Official ORCID OAuth</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      padding: 24px;
    }
    .card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.05);
      max-width: 520px;
      width: 100%;
      padding: 36px 32px 32px 32px;
    }
    .header {
      text-align: center;
      margin-bottom: 24px;
    }
    .logo {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      background: #A6CE39;
      color: #ffffff;
      font-weight: 800;
      font-size: 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      margin-bottom: 16px;
    }
    h2 {
      font-size: 21px;
      margin: 0 0 8px 0;
      color: #0f172a;
      font-weight: 700;
    }
    .subtitle {
      font-size: 13px;
      color: #475569;
      line-height: 1.45;
    }
    .uri-box {
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 12px;
      margin: 20px 0;
      text-align: left;
    }
    .uri-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      font-weight: 700;
      color: #475569;
      margin-bottom: 6px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .uri-code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12px;
      color: #0369a1;
      word-break: break-all;
      line-height: 1.4;
    }
    .copy-btn {
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      padding: 3px 8px;
      font-size: 11px;
      font-weight: 600;
      color: #334155;
      cursor: pointer;
    }
    .copy-btn:hover { background: #f8fafc; }
    .form-group {
      margin-bottom: 14px;
      text-align: left;
    }
    label {
      display: block;
      font-size: 12.5px;
      color: #1e293b;
      margin-bottom: 5px;
      font-weight: 600;
    }
    input[type="text"], input[type="password"] {
      width: 100%;
      padding: 9px 12px;
      font-size: 13.5px;
      font-family: ui-monospace, monospace;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      outline: none;
      background: #ffffff;
      color: #0f172a;
    }
    input:focus {
      border-color: #0284c7;
      box-shadow: 0 0 0 2px rgba(2, 132, 199, 0.15);
    }
    .radio-group {
      display: flex;
      gap: 16px;
      margin-top: 4px;
      font-size: 13px;
    }
    .radio-group label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-weight: 500;
      cursor: pointer;
    }
    .btn {
      width: 100%;
      background: #004e64;
      color: #ffffff;
      border: none;
      border-radius: 6px;
      padding: 12px 16px;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      margin-top: 14px;
      transition: background 0.15s;
    }
    .btn:hover { background: #003e50; }
    .btn:disabled { opacity: 0.6; cursor: not-allowed; }
    .status {
      margin-top: 12px;
      font-size: 12.5px;
      padding: 8px 12px;
      border-radius: 6px;
      display: none;
      line-height: 1.4;
    }
    .status.error {
      display: block;
      background: #fef2f2;
      border: 1px solid #fecaca;
      color: #b91c1c;
    }
    .status.loading {
      display: block;
      background: #f0fdf4;
      border: 1px solid #bbf7d0;
      color: #166534;
    }
    .footer-help {
      margin-top: 18px;
      font-size: 12px;
      color: #64748b;
      line-height: 1.4;
    }
    .footer-help a {
      color: #0284c7;
      text-decoration: underline;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <div class="logo">iD</div>
      <h2>Connect Official ORCID OAuth</h2>
      <p class="subtitle">To authenticate passwords directly on orcid.org without third-party exposure, connect your free ORCID Developer credentials.</p>
    </div>

    <div class="uri-box">
      <div class="uri-label">
        <span>Required Redirect URI for ORCID</span>
        <button id="copyBtn" class="copy-btn" type="button">Copy</button>
      </div>
      <div id="redirectUriText" class="uri-code">${escapeHtml(config.redirectUri)}</div>
    </div>

    ${
      isLocalHostname(req)
        ? `${
            (process.env.ORCID_CLIENT_ID || scholarClaimsData.config?.orcidClientId) &&
            config.configError
              ? `<div class="status error" style="display:block; margin-bottom: 14px;"><strong>Configuration Issue:</strong> ${escapeHtml(config.configError)}</div>`
              : `<div style="background:#eff6ff; border:1px solid #bfdbfe; color:#1e40af; border-radius:8px; padding:10px 12px; font-size:12px; line-height:1.45; margin-bottom:14px;"><strong>Site Owner Setup Only:</strong> Enter your ORCID Developer Tools <strong>OAuth Application Client ID</strong> (starts with <code>APP-...</code>), not your personal <code>0000-...</code> ORCID profile URL.</div>`
          }<form id="configForm">`
        : `<div class="status error" style="display:block; margin-bottom: 14px;">
            <strong>Production Configuration Required:</strong> ${escapeHtml(
              config.configError ||
                'Configure ORCID_CLIENT_ID (starting with APP-...) and ORCID_CLIENT_SECRET in your Vercel Environment Variables, then redeploy.'
            )}
          </div><form id="configForm" style="display:none;">`
    }
      <div class="form-group">
        <label for="clientId">ORCID OAuth Client ID (starts with APP-)</label>
        <input id="clientId" type="text" placeholder="APP-1234567890ABCDEF" pattern="^APP-[A-Za-z0-9]{12,32}$" required />
      </div>
      <div class="form-group">
        <label for="clientSecret">ORCID Client Secret</label>
        <input id="clientSecret" type="password" placeholder="••••••••-••••-••••-••••-••••••••••••" required />
      </div>
      <div class="form-group">
        <label>ORCID Environment (must match where you created the APP-... client)</label>
        <div class="radio-group">
          <label>
            <input type="radio" name="env" value="production" checked /> Production (orcid.org)
          </label>
          <label>
            <input type="radio" name="env" value="sandbox" /> Sandbox (sandbox.orcid.org)
          </label>
        </div>
      </div>

      <button type="submit" id="saveBtn" class="btn">
        Save &amp; Continue to Official ORCID Sign-In
      </button>
      <div id="status" class="status"></div>
    </form>

    <div class="footer-help">
      Site owners: get OAuth credentials at <a href="https://orcid.org/developer-tools" target="_blank" rel="noopener">orcid.org/developer-tools</a> (or <a href="https://sandbox.orcid.org/developer-tools" target="_blank" rel="noopener">sandbox.orcid.org/developer-tools</a>), add the Redirect URI above, and paste the generated <code>APP-...</code> Client ID &amp; Client Secret.
    </div>
  </div>

  <script>
    const copyBtn = document.getElementById('copyBtn');
    const redirectUriText = document.getElementById('redirectUriText').innerText;
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(redirectUriText).then(() => {
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2000);
      });
    });

    const form = document.getElementById('configForm');
    const saveBtn = document.getElementById('saveBtn');
    const status = document.getElementById('status');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const clientId = document.getElementById('clientId').value.trim();
      const clientSecret = document.getElementById('clientSecret').value.trim();
      const env = document.querySelector('input[name="env"]:checked').value;

      if (/orcid\.org/i.test(clientId) || /^\d{4}-\d{4}-\d{4}-[\dX]{4}$/i.test(clientId)) {
        status.className = 'status error';
        status.textContent = 'Do not enter your personal ORCID iD or profile URL here. Obtain an OAuth Application Client ID starting with "APP-" from ORCID Developer Tools.';
        return;
      }
      if (!/^APP-[A-Za-z0-9]{12,32}$/.test(clientId)) {
        status.className = 'status error';
        status.textContent = 'ORCID Client ID must start with "APP-" followed by 12-32 alphanumeric characters (from ORCID Developer Tools).';
        return;
      }

      status.className = 'status loading';
      status.textContent = 'Saving configuration and redirecting to ORCID...';
      saveBtn.disabled = true;

      try {
        const resp = await fetch('/api/auth/orcid/save-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId, clientSecret, environment: env })
        });
        const data = await resp.json();
        if (!resp.ok || !data.success) {
          throw new Error(data.error || 'Failed to save configuration');
        }

        // Immediately redirect the popup window to official ORCID sign-in
        window.location.href = data.authUrl;
      } catch (err) {
        status.className = 'status error';
        status.textContent = err.message || 'Error saving configuration';
        saveBtn.disabled = false;
      }
    });
  </script>
</body>
</html>`);
  }
);

function renderOrcidCallbackHtml(params: {
  ok: boolean;
  user?: AuthenticatedResearcherRecord;
  isNewAccount?: boolean;
  error?: string;
}): string {
  const safeMessage = params.ok
    ? {
        type: 'ORCID_AUTH_SUCCESS',
        user: params.user,
        orcidId: params.user?.orcidId || '',
        name: params.user?.name || '',
        isNewAccount: Boolean(params.isNewAccount),
      }
    : {
        type: 'ORCID_AUTH_ERROR',
        error: params.error || 'ORCID authentication failed.',
      };
  const fallbackRedirect = params.ok
    ? '/?orcid_auth=success'
    : `/?orcid_auth_error=${encodeURIComponent(params.error || 'ORCID authentication failed.')}`;

  const heading = params.ok
    ? 'ORCID Authentication Successful'
    : 'ORCID Authentication Failed';
  const subtext = params.ok
    ? `Signed in as ${params.user?.name || params.user?.orcidId || 'Researcher'}. Completing sign-in...`
    : params.error || 'Could not complete ORCID authentication.';
  const headingColor = params.ok ? '#0f172a' : '#e11d48';
  const badge = params.ok ? '✅' : '⚠️';

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>ORCID Authentication — ScholarLens</title>
  </head>
  <body style="font-family: system-ui, -apple-system, sans-serif; text-align: center; padding: 48px 24px; color: #334155; background: #f8fafc;">
    <div style="max-width: 420px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 32px; box-shadow: 0 4px 24px rgba(15, 23, 42, 0.06);">
      <div style="font-size: 32px; margin-bottom: 12px;">${badge}</div>
      <h3 style="color: ${headingColor}; margin: 0 0 8px 0; font-size: 18px;">${escapeHtml(heading)}</h3>
      <p style="color: #64748b; font-size: 14px; line-height: 1.5; margin: 0 0 20px 0;">${escapeHtml(subtext)}</p>
      <a href="${escapeHtml(fallbackRedirect)}" style="display: inline-block; background: #0f172a; color: #fff; text-decoration: none; font-size: 13px; font-weight: 600; padding: 10px 18px; border-radius: 10px;">
        Continue to ScholarLens
      </a>
    </div>
    <script>
      (function() {
        var payload = ${serializeForInlineScript(safeMessage)};
        var fallbackUrl = ${serializeForInlineScript(fallbackRedirect)};
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(payload, window.location.origin);
            setTimeout(function() { window.close(); }, 180);
            return;
          }
        } catch (e) {}
        setTimeout(function() {
          window.location.replace(fallbackUrl);
        }, ${params.ok ? '200' : '2200'});
      })();
    </script>
  </body>
</html>`;
}

// 2. ORCID OAuth 2.0 / OIDC Callback Handler
app.get(
  ['/auth/orcid/callback', '/auth/orcid/callback/'],
  async (req, res) => {
    const config = getEffectiveOrcidConfig(req);
    const code = String(req.query.code || '').trim();
    const stateParam = String(req.query.state || '').trim();
    const oauthError = String(req.query.error || '').trim();
    const oauthErrorDesc = String(req.query.error_description || '').trim();

    const cookies = parseCookies(req.headers.cookie);
    const csrfCookie = cookies[ORCID_STATE_COOKIE_NAME];
    clearAuthCookie(res, ORCID_STATE_COOKIE_NAME, config.baseUrl);

    if (oauthError || !code) {
      const reason =
        oauthError === 'access_denied'
          ? 'ORCID sign-in was cancelled.'
          : oauthErrorDesc || oauthError || 'No authorization code was returned by ORCID.';
      res.status(400).send(renderOrcidCallbackHtml({ ok: false, error: reason }));
      return;
    }

    const verifiedState = verifySignedOAuthState(stateParam, getAuthSecret(), {
      expectedCsrf: csrfCookie,
    });
    if (!verifiedState) {
      res.status(400).send(
        renderOrcidCallbackHtml({
          ok: false,
          error: 'OAuth security verification failed (invalid or expired state). Please try Continue with ORCID again.',
        })
      );
      return;
    }

    if (!config.isConfigured || config.environment !== verifiedState.env) {
      res.status(500).send(
        renderOrcidCallbackHtml({
          ok: false,
          error:
            config.configError ||
            'ORCID OAuth credentials are not configured on the server.',
        })
      );
      return;
    }

    try {
      // 1) Swap authorization code at ORCID /oauth/token with exact matching redirect_uri
      const tokenData = await exchangeOrcidAuthorizationCode({
        code,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        redirectUri: verifiedState.redirectUri,
        env: verifiedState.env,
      });

      // 2) Verify RS256 OIDC id_token against ORCID JWKS & validate /oauth/userinfo claims
      const verifiedIdentity = await verifyAndResolveOrcidIdentity({
        tokenData,
        clientId: config.clientId,
        env: verifiedState.env,
        expectedNonce: verifiedState.nonce,
      });

      // 3) Automatically verify that the authenticated ORCID account matches the submitted Google Scholar profile
      if (!verifiedState.scholarUserId) {
        throw new OrcidValidationError(
          'A valid Google Scholar profile link or Scholar ID is required before signing in with ORCID.'
        );
      }
      const matchResult = await verifyOrcidMatchesGoogleScholar({
        orcidId: verifiedIdentity.orcidId,
        orcidFallbackName: verifiedIdentity.name,
        scholarUserId: verifiedState.scholarUserId,
        scholarQueryName: verifiedState.scholarQueryName,
      });

      // 4) Upsert or sign in user in database ONLY after ownership verification succeeds,
      //    strictly enforcing 1 ORCID iD -> 1 ScholarLens account and 1 Scholar ID -> 1 ORCID iD
      const { user, isNewAccount } = await getOrcidStore().authenticateOrRegisterOrcidUser({
        orcidId: verifiedIdentity.orcidId,
        verifiedName: verifiedIdentity.name,
        linkToUid: verifiedState.linkUid,
        scholarUserId: matchResult.scholarUserId,
        scholarUrl: matchResult.scholarUrl,
        photoURL: matchResult.scholarProfile.avatarUrl || undefined,
      });

      const persistedClaim = await getOrcidStore().upsertScholarClaim({
        scholarUserId: matchResult.scholarUserId,
        orcidId: verifiedIdentity.orcidId,
        claimedByUid: user.uid,
        researcherName: matchResult.scholarProfile.name || user.name || verifiedIdentity.orcidId,
        scholarUrl: matchResult.scholarUrl,
      });
      scholarClaimsData.claims[matchResult.scholarUserId] = {
        scholarUserId: persistedClaim.scholarUserId,
        orcidId: persistedClaim.orcidId,
        claimedByUid: persistedClaim.claimedByUid,
        researcherName: persistedClaim.researcherName,
        scholarUrl: persistedClaim.scholarUrl || matchResult.scholarUrl,
        createdAt: persistedClaim.createdAt,
      };
      persistScholarClaimsToDisk();

      // 5) Issue cryptographically signed HttpOnly session cookie
      setOrcidSessionCookie(res, config.baseUrl, user);

      if (verifiedState.mode === 'redirect') {
        res.redirect(302, '/?orcid_auth=success');
        return;
      }

      res.send(
        renderOrcidCallbackHtml({
          ok: true,
          user,
          isNewAccount,
        })
      );
    } catch (err: any) {
      const errorMsg =
        err instanceof OrcidConflictError ||
        err instanceof OrcidUnauthorizedError ||
        err instanceof OrcidValidationError
          ? err.message
          : String(err?.message || 'ORCID token verification failed.');
      const status =
        err instanceof OrcidConflictError
          ? 409
          : err instanceof OrcidUnauthorizedError
          ? 401
          : 400;

      if (verifiedState.mode === 'redirect') {
        res.redirect(302, `/?orcid_auth_error=${encodeURIComponent(errorMsg)}`);
        return;
      }
      res.status(status).send(renderOrcidCallbackHtml({ ok: false, error: errorMsg }));
    }
  }
);

// 3. Server Session Hydration, Sign-Out, Profile Update & Account Deletion
app.get('/api/auth/session', async (req, res) => {
  const user = await verifySessionUserFromRequest(req);
  if (!user) {
    res.json({ authenticated: false, user: null });
    return;
  }
  // Auto-enrich user with verified Google Scholar ID if not yet bound
  if (!user.scholarUserId && user.name) {
    const autoScholarId = await resolveGoogleScholarIdByName(user.name);
    if (autoScholarId && isValidScholarId(autoScholarId)) {
      user.scholarUserId = autoScholarId;
      user.scholarUrl = `https://scholar.google.com/citations?user=${encodeURIComponent(autoScholarId)}&hl=en`;
    }
  }
  res.json({ authenticated: true, user });
});

app.post('/api/auth/logout', (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[ORCID_SESSION_COOKIE_NAME];
  if (rawToken) {
    const session = verifySignedSessionToken(rawToken, getAuthSecret());
    if (session?.uid) invalidateVerifiedUserCache(session.uid);
  }
  const baseUrl = getPublicBaseUrl(req);
  clearAuthCookie(res, ORCID_SESSION_COOKIE_NAME, baseUrl);
  res.json({ success: true });
});

app.post('/api/auth/profile', async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: 'Authentication required. Please sign in first.' });
    return;
  }

  const { name, photoURL, scholarUrl } = req.body || {};
  let cleanScholarUrl = sessionUser.scholarUrl || '';
  let cleanScholarUserId = sessionUser.scholarUserId || '';

  if (scholarUrl !== undefined) {
    const trimmedScholar = String(scholarUrl || '').trim();
    if (sessionUser.provider === 'orcid' && sessionUser.scholarUserId) {
      const parsedIncoming = trimmedScholar
        ? parseStrictGoogleScholarProfileInput(trimmedScholar)
        : null;
      const incomingId = parsedIncoming?.valid ? parsedIncoming.userId?.trim() || '' : '';
      if (!trimmedScholar || incomingId !== sessionUser.scholarUserId) {
        res.status(403).json({
          error: 'Google Scholar profile is locked to your verified ORCID sign-in and cannot be changed.',
        });
        return;
      }
    } else if (!trimmedScholar) {
      res.status(400).json({
        error: 'Google Scholar profile link or ID is required.',
      });
      return;
    } else {
      const parsed = parseStrictGoogleScholarProfileInput(trimmedScholar);
      if (!parsed.valid || !parsed.userId) {
        res.status(400).json({
          error: parsed.error || 'Please enter a valid Google Scholar profile link or ID.',
        });
        return;
      }
      cleanScholarUserId = parsed.userId.trim();
      cleanScholarUrl = `https://scholar.google.com/citations?user=${cleanScholarUserId}`;

      const existingClaim =
        (await getOrcidStore().getScholarClaim(cleanScholarUserId)) ||
        scholarClaimsData.claims[cleanScholarUserId] ||
        null;
      if (existingClaim && existingClaim.claimedByUid !== sessionUser.uid) {
        res.status(409).json({
          error: 'This Google Scholar profile has already been verified and claimed by another researcher account.',
        });
        return;
      }
    }
  }

  const updated = await getOrcidStore().updateUserProfile(
    sessionUser.uid,
    {
      ...(name !== undefined ? { name: String(name || '').trim() } : {}),
      ...(photoURL !== undefined ? { photoURL: String(photoURL || '').trim() } : {}),
      scholarUrl: cleanScholarUrl,
      scholarUserId: cleanScholarUserId,
    },
    sessionUser
  );

  if (!updated) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }

  invalidateVerifiedUserCache(sessionUser.uid);
  setOrcidSessionCookie(res, getPublicBaseUrl(req), updated);
  res.json({ success: true, user: updated });
});

app.delete('/api/auth/account', async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  await getOrcidStore().deleteUserAccount(sessionUser.uid);
  invalidateVerifiedUserCache(sessionUser.uid);

  for (const [scholarId, claim] of Object.entries(scholarClaimsData.claims)) {
    if (claim.claimedByUid === sessionUser.uid || (sessionUser.orcidId && claim.orcidId === sessionUser.orcidId)) {
      delete scholarClaimsData.claims[scholarId];
    }
  }
  if (sessionUser.orcidId) {
    delete scholarClaimsData.users[sessionUser.orcidId];
  }
  persistScholarClaimsToDisk();

  const baseUrl = getPublicBaseUrl(req);
  clearAuthCookie(res, ORCID_SESSION_COOKIE_NAME, baseUrl);
  res.json({ success: true });
});

// 4. Optional Authenticated Scholar Profile Verification Badge Claim
app.post('/api/auth/orcid/verify-claim', async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser || !sessionUser.orcidId) {
    res.status(401).json({
      error: 'Please complete official ORCID OAuth sign-in before claiming a Scholar profile.',
    });
    return;
  }

  const cleanOrcid = sessionUser.orcidId;
  const { scholarInput } = req.body || {};
  const parsedScholar = parseRequiredScholarInput(String(scholarInput || ''));
  if (!parsedScholar.ok) {
    res.status(400).json({ error: parsedScholar.error });
    return;
  }

  try {
    const matchResult = await verifyOrcidMatchesGoogleScholar({
      orcidId: cleanOrcid,
      orcidFallbackName: sessionUser.name,
      scholarUserId: parsedScholar.scholarUserId,
      scholarQueryName: parsedScholar.scholarQueryName,
    });

    const updatedUser = await getOrcidStore().updateUserProfile(
      sessionUser.uid,
      {
        scholarUserId: matchResult.scholarUserId,
        scholarUrl: matchResult.scholarUrl,
        photoURL: sessionUser.photoURL || matchResult.scholarProfile.avatarUrl || '',
      },
      sessionUser
    );

    const persistedClaim = await getOrcidStore().upsertScholarClaim({
      scholarUserId: matchResult.scholarUserId,
      orcidId: cleanOrcid,
      claimedByUid: sessionUser.uid,
      researcherName:
        updatedUser?.name || matchResult.scholarProfile.name || cleanOrcid,
      scholarUrl: matchResult.scholarUrl,
    });
    scholarClaimsData.claims[matchResult.scholarUserId] = {
      scholarUserId: persistedClaim.scholarUserId,
      orcidId: persistedClaim.orcidId,
      claimedByUid: persistedClaim.claimedByUid,
      researcherName: persistedClaim.researcherName,
      scholarUrl: persistedClaim.scholarUrl || matchResult.scholarUrl,
      createdAt: persistedClaim.createdAt,
    };
    persistScholarClaimsToDisk();

    res.json({
      success: true,
      verified: true,
      message: matchResult.authCheck.reason,
      user: updatedUser,
      profile: matchResult.scholarProfile,
    });
  } catch (err: any) {
    const status = err instanceof OrcidConflictError ? 409 : 400;
    res.status(status).json({
      error: String(err?.message || 'Authenticity verification failed.'),
    });
  }
});

// Legacy unauthenticated ORCID spoof endpoint intentionally disabled
app.post('/api/auth/orcid/login', (_req, res) => {
  res.status(410).json({
    error: 'Direct unauthenticated ORCID login is disabled. Use official OAuth 2.0 flow via /api/auth/orcid/url.',
  });
});

// 5. Query Claim Status of any Google Scholar profile
app.get('/api/scholar/claim-status', async (req, res) => {
  const scholarUserId = String(req.query.scholarUserId || '').trim();
  if (!scholarUserId) {
    res.json({ isClaimed: false });
    return;
  }
  const claim =
    (await getOrcidStore().getScholarClaim(scholarUserId)) ||
    scholarClaimsData.claims[scholarUserId];
  if (!claim) {
    res.json({ isClaimed: false });
    return;
  }
  res.json({
    isClaimed: true,
    researcherName: claim.researcherName,
    orcidIdMasked: `${claim.orcidId.slice(0, 4)}-****-****-${claim.orcidId.slice(
      -4
    )}`,
    verifiedAt: claim.createdAt,
  });
});

// ============================================================================
// GLOBAL SCHOLARS & UNIVERSITY DEPARTMENTS DISCOVERY + LIVE AGGREGATION
// ============================================================================

const PROFILE_FRESH_TTL_MS = DAILY_CACHE_TTL_MS;
const DEPARTMENT_PROFILE_MAX_AGE_MS = DEPARTMENT_REFRESH_TTL_MS;
const IN_MEMORY_FALLBACK_TTL_MS = 10 * 60 * 1000;
const inMemoryFallbackProfiles = new Map<string, FallbackProfileCacheEntry>();
const inFlightProfileResolves = new Map<
  string,
  Promise<{
    profile: ResearcherProfile;
    source: string;
    usedStaleFallback?: boolean;
    wasFreshlyFetched?: boolean;
  } | null>
>();
const inFlightDepartmentDashboards = new Map<
  string,
  Promise<DepartmentDashboardPayload>
>();
const departmentSyncProgress = new Map<
  string,
  { completedFaculty: number; totalFaculty: number; startedAt: number }
>();

async function resolveCachedOrLiveScholarProfile(
  scholarUserId: string,
  forceRefresh: boolean = false,
  maxAgeMs?: number,
  options?: {
    facultyName?: string;
    affiliationHint?: string;
    skipAvatarFetch?: boolean;
  }
): Promise<{
  profile: ResearcherProfile;
  source: string;
  usedStaleFallback?: boolean;
  wasFreshlyFetched?: boolean;
} | null> {
  const cleanId = scholarUserId.trim();
  if (!isValidScholarId(cleanId)) return null;
  const cleanIdLower = cleanId.toLowerCase();
  const cacheKey = `${cleanIdLower}::`;

  if (!forceRefresh) {
    const dailyCached = dailyAnalysisCache.getProfile(cleanId, undefined, maxAgeMs);
    if (dailyCached && dailyCached.data.source === 'google-scholar-official') {
      return {
        ...dailyCached.data,
        usedStaleFallback: false,
        wasFreshlyFetched: false,
      };
    }
    const memCached = profileCache.get(cacheKey);
    const effectiveMemTtl =
      typeof maxAgeMs === 'number' && maxAgeMs > 0
        ? Math.min(PROFILE_FRESH_TTL_MS, maxAgeMs)
        : PROFILE_FRESH_TTL_MS;
    if (
      memCached &&
      memCached.data.source === 'google-scholar-official' &&
      Date.now() - memCached.timestamp < effectiveMemTtl
    ) {
      return {
        ...memCached.data,
        usedStaleFallback: false,
        wasFreshlyFetched: false,
      };
    }
  }

  const inflightKey = `${cacheKey}:${forceRefresh ? 'refresh' : 'normal'}`;
  const existingFlight = inFlightProfileResolves.get(inflightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const promise = (async () => {
    try {
      const gsRateLimited =
        scholarDirectController.isBlocked() && !hasAnyScholarApiProvider();
      let built: { profile: ResearcherProfile; source: string } | null = null;
      let usedStaleFallback = false;

      if (gsRateLimited) {
        const staleEntry = dailyAnalysisCache.getStaleProfile(cleanId, options?.facultyName);
        if (
          staleEntry?.data?.source === 'google-scholar-official' &&
          staleEntry.data.profile?.publications?.length > 0
        ) {
          built = staleEntry.data;
          usedStaleFallback = true;
        } else {
          const verifiedSnap =
            getVerifiedScholarSnapshots()[cleanId]?.profile ||
            getVerifiedScholarSnapshots()[cleanId];
          if (verifiedSnap?.publications?.length > 0) {
            built = {
              profile: verifiedSnap as ResearcherProfile,
              source: 'google-scholar-official',
            };
            usedStaleFallback = true;
          } else {
            const memFallback = inMemoryFallbackProfiles.get(cleanIdLower);
            if (
              memFallback &&
              Date.now() - memFallback.timestamp < IN_MEMORY_FALLBACK_TTL_MS &&
              memFallback.data.profile?.publications?.length > 0
            ) {
              built = memFallback.data;
              usedStaleFallback = true;
            }
          }
        }
      }

      if (!built) {
        built = await buildLiveResearcherProfile(cleanId, '', {
          strictScholarForId: true,
          skipAvatarFetch: options?.skipAvatarFetch,
          facultyHint: options
            ? { name: options.facultyName, affiliation: options.affiliationHint }
            : undefined,
        });
      }

      if (!built || built.source !== 'google-scholar-official') {
        const staleEntry = dailyAnalysisCache.getStaleProfile(cleanId, options?.facultyName);
        const verifiedSnap =
          getVerifiedScholarSnapshots()[cleanId]?.profile ||
          getVerifiedScholarSnapshots()[cleanId];
        if (
          staleEntry?.data?.source === 'google-scholar-official' &&
          staleEntry.data.profile?.publications?.length > 0
        ) {
          built = staleEntry.data;
          usedStaleFallback = true;
        } else if (verifiedSnap?.publications?.length > 0) {
          built = {
            profile: verifiedSnap as ResearcherProfile,
            source: 'google-scholar-official',
          };
          usedStaleFallback = true;
        }
      }

      if (!built?.profile) return null;
      built.profile.publications = enrichAndPrewarmProfileCoAuthors(
        built.profile.publications || []
      );
      const isFreshOfficial =
        !usedStaleFallback && built.source === 'google-scholar-official';
      if (isFreshOfficial) {
        dailyAnalysisCache.setProfile(built, {
          requestedUserId: cleanId,
          queryName: built.profile.name,
        });
        const digest = buildWorksDigestFromProfile(built.profile);
        if (digest) {
          void getSocialStore().recordResearcherWorksDigest(digest).catch(() => {});
        }
        profileCache.set(cacheKey, { timestamp: Date.now(), data: built });
        inMemoryFallbackProfiles.delete(cleanIdLower);
      } else if ((built.profile.publications || []).length > 0) {
        inMemoryFallbackProfiles.set(cleanIdLower, {
          timestamp: Date.now(),
          data: built,
        });
      }
      return {
        ...built,
        usedStaleFallback: !isFreshOfficial,
        wasFreshlyFetched: isFreshOfficial,
      };
    } finally {
      inFlightProfileResolves.delete(inflightKey);
    }
  })();

  inFlightProfileResolves.set(inflightKey, promise);
  return promise;
}

const DEPARTMENT_PARTIAL_COOLDOWN_MS = 10 * 60 * 1000;

async function buildLiveDepartmentDashboardPayload(
  department: DepartmentSummary,
  options?: {
    forceRefresh?: boolean;
    viewerUid?: string | null;
    profileMaxAgeMs?: number;
    skipDepartmentCache?: boolean;
    maxDurationMs?: number;
    skipAvatarFetch?: boolean;
  }
): Promise<DepartmentDashboardPayload> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const viewerUid = options?.viewerUid || null;
  const profileMaxAgeMs =
    typeof options?.profileMaxAgeMs === 'number' && options.profileMaxAgeMs > 0
      ? options.profileMaxAgeMs
      : undefined;
  const skipDepartmentCache = Boolean(
    options?.skipDepartmentCache || forceRefresh
  );
  const maxDurationMs =
    typeof options?.maxDurationMs === 'number' && options.maxDurationMs > 0
      ? options.maxDurationMs
      : undefined;
  const isBudgeted = typeof maxDurationMs === 'number';
  const deadlineAt = isBudgeted ? Date.now() + maxDurationMs! : Infinity;
  const isRefreshPass = skipDepartmentCache || Boolean(profileMaxAgeMs);

  // Capture any previously cached department snapshot BEFORE progressive saves mutate it
  const priorExistingCache = dailyAnalysisCache.getDepartmentWithStatus(
    department.departmentId,
    null,
    department.ownerUid
  );

  if (!skipDepartmentCache) {
    const cachedDept = dailyAnalysisCache.getDepartment(
      department.departmentId,
      viewerUid,
      department.ownerUid
    );
    if (cachedDept) {
      const synced = syncDepartmentPayloadWithCache(
        department,
        { ...cachedDept, isStale: false },
        {
          dailyCache: dailyAnalysisCache,
          fallbackProfiles: inMemoryFallbackProfiles,
          fallbackTtlMs: IN_MEMORY_FALLBACK_TTL_MS,
          verifiedSnapshots: getVerifiedScholarSnapshots(),
          authorOrders: authorOrderResolver.getCachedOrders(),
          profileMaxAgeMs: profileMaxAgeMs || DEPARTMENT_PROFILE_MAX_AGE_MS,
          viewerUid,
        }
      );
      return synced ? synced.payload : cachedDept.data;
    }
  }

  const inflightKey = `${department.departmentId}:${isRefreshPass ? 'refresh' : 'normal'}`;
  let buildPromise = inFlightDepartmentDashboards.get(inflightKey);
  if (!buildPromise) {
    buildPromise = (async () => {
      try {
        const facultyList = department.faculty || [];
        const skipAvatarFetch =
          options?.skipAvatarFetch ?? facultyList.length > 1;
        const verifiedSnapshots = getVerifiedScholarSnapshots();
        const priorLiveCount =
          priorExistingCache?.data.facultyAnalytics?.filter(
            (f) => f.syncStatus === 'live'
          ).length ?? 0;

        const results: FacultyProfileWithMeta[] = new Array(facultyList.length);
        const facultyIsOfficialFresh = new Array<boolean>(facultyList.length).fill(false);
        const seedMeta = new Array<{
          isFreshWithinMaxAge: boolean;
          citations: number;
          cachedAt: number;
          hadPriorProfile: boolean;
        }>(facultyList.length);

        // Seed results from standalone profile cache, reconstructed prior department snapshot,
        // bundled verified snapshots, or in-memory OpenAlex fallback so progressive builds never drop faculty.
        for (let idx = 0; idx < facultyList.length; idx++) {
          const fac = facultyList[idx];
          const existing = dailyAnalysisCache.getStaleProfile(fac.scholarUserId, fac.name);
          const freshForWindow =
            !forceRefresh &&
            Boolean(
              dailyAnalysisCache.getProfile(
                fac.scholarUserId,
                undefined,
                profileMaxAgeMs
              )
            );
          const reconstructed =
            !existing?.data?.profile && priorExistingCache
              ? reconstructFacultyProfileFromDepartmentPayload(
                  priorExistingCache.data,
                  fac
                )
              : null;
          const verifiedRaw = verifiedSnapshots?.[fac.scholarUserId];
          const verifiedProf = (verifiedRaw?.profile || verifiedRaw) as
            | ResearcherProfile
            | undefined;
          const memFallback = inMemoryFallbackProfiles.get(
            fac.scholarUserId.trim().toLowerCase()
          );

          const seededProfile =
            existing?.data?.profile ||
            reconstructed?.profile ||
            (verifiedProf && Array.isArray(verifiedProf.publications) && verifiedProf.publications.length > 0
              ? verifiedProf
              : null) ||
            (memFallback &&
            Date.now() - memFallback.timestamp < IN_MEMORY_FALLBACK_TTL_MS
              ? memFallback.data.profile
              : null);

          if (seededProfile) {
            results[idx] = {
              record: fac,
              profile: {
                ...seededProfile,
                avatarUrl:
                  seededProfile.avatarUrl ||
                  `/api/scholar/avatar?userId=${encodeURIComponent(
                    seededProfile.scholarUserId || fac.scholarUserId
                  )}&name=${encodeURIComponent(seededProfile.name || fac.name)}`,
              },
              syncedAt: existing?.cachedAt
                ? new Date(existing.cachedAt).toISOString()
                : reconstructed?.syncedAt || new Date().toISOString(),
            };
            facultyIsOfficialFresh[idx] =
              freshForWindow &&
              existing?.data?.source === 'google-scholar-official';
            seedMeta[idx] = {
              isFreshWithinMaxAge: facultyIsOfficialFresh[idx],
              citations: seededProfile.officialMetrics?.totalCitations || 0,
              cachedAt: existing?.cachedAt || 0,
              hadPriorProfile: true,
            };
          } else {
            results[idx] = {
              record: fac,
              profile: null,
              syncedAt: new Date().toISOString(),
            };
            seedMeta[idx] = {
              isFreshWithinMaxAge: false,
              citations: 0,
              cachedAt: 0,
              hadPriorProfile: false,
            };
          }
        }

        // Prioritize profiles that need refreshing first (uncached/unavailable before stale),
        // then highest-cited faculty first so key metrics refresh first.
        const orderedIndices = facultyList
          .map((_, idx) => idx)
          .sort((a, b) => {
            const ma = seedMeta[a];
            const mb = seedMeta[b];
            if (ma.isFreshWithinMaxAge !== mb.isFreshWithinMaxAge) {
              return ma.isFreshWithinMaxAge ? 1 : -1;
            }
            if (ma.hadPriorProfile !== mb.hadPriorProfile) {
              return ma.hadPriorProfile ? 1 : -1;
            }
            if (mb.citations !== ma.citations) {
              return mb.citations - ma.citations;
            }
            return ma.cachedAt - mb.cachedAt;
          });

        let newlyUpdatedOfficialCount = 0;
        let staleFallbackCount = 0;
        let unattemptedStaleCount = 0;
        let completedFaculty = 0;
        let startedLiveCount = 0;
        let lastCheckpointOfficialCount = 0;
        const buildStartedAt = Date.now();
        const snapshotsToSync: Array<{
          scholarUserId: string;
          name: string;
          affiliation?: string;
          avatarUrl?: string;
          scholarUrl?: string;
        }> = [];

        departmentSyncProgress.set(department.departmentId, {
          completedFaculty: 0,
          totalFaculty: facultyList.length,
          startedAt: buildStartedAt,
        });

        // Pipeline up to 3 faculty profiles concurrently: scholarDirectController globally serializes
        // Google Scholar requests with AIMD pacing (~1.4-2s), while overlapping OpenAlex/Crossref I/O
        // cuts department sync time by ~3x without increasing Google Scholar request burst rate.
        const workerCount = facultyList.length <= 1 ? 1 : 3;
        let nextCursor = 0;

        const runWorker = async () => {
          while (true) {
            const cursor = nextCursor++;
            if (cursor >= orderedIndices.length) return;
            const idx = orderedIndices[cursor];
            const fac = facultyList[idx];
            const needsLiveFetch = !seedMeta[idx].isFreshWithinMaxAge;

            if (needsLiveFetch && Date.now() >= deadlineAt && startedLiveCount > 0) {
              unattemptedStaleCount++;
              completedFaculty++;
              departmentSyncProgress.set(department.departmentId, {
                completedFaculty,
                totalFaculty: facultyList.length,
                startedAt: buildStartedAt,
              });
              continue;
            }

            if (needsLiveFetch) {
              startedLiveCount++;
            }

            const syncedAt = new Date().toISOString();
            try {
              const live = await resolveCachedOrLiveScholarProfile(
                fac.scholarUserId,
                forceRefresh,
                profileMaxAgeMs,
                {
                  facultyName: fac.name,
                  affiliationHint: fac.affiliation || department.universityName,
                  skipAvatarFetch,
                }
              );
              let fellBack = Boolean(live?.usedStaleFallback);
              if (!live?.profile && results[idx]?.profile) {
                fellBack = true;
                staleFallbackCount++;
              } else if (live?.profile) {
                if (live.source !== 'google-scholar-official' || fellBack) {
                  staleFallbackCount++;
                  facultyIsOfficialFresh[idx] = false;
                } else {
                  facultyIsOfficialFresh[idx] = true;
                  if (
                    live.wasFreshlyFetched ||
                    !priorExistingCache ||
                    seedMeta[idx].cachedAt > (priorExistingCache?.cachedAt || 0) ||
                    !seedMeta[idx].hadPriorProfile
                  ) {
                    newlyUpdatedOfficialCount++;
                  }
                }
                const p = live.profile;
                const resolved: ResearcherProfile = {
                  ...p,
                  avatarUrl:
                    p.avatarUrl ||
                    `/api/scholar/avatar?userId=${encodeURIComponent(
                      p.scholarUserId || fac.scholarUserId
                    )}&name=${encodeURIComponent(p.name || fac.name)}`,
                };
                results[idx] = { record: fac, profile: resolved, syncedAt };
                if (
                  !fellBack &&
                  live.source === 'google-scholar-official' &&
                  (!fac.name || isSameResearcherName(p.name, fac.name))
                ) {
                  snapshotsToSync.push({
                    scholarUserId: fac.scholarUserId,
                    name: p.name || fac.name,
                    affiliation: p.affiliation || fac.affiliation || '',
                    avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(
                      fac.scholarUserId
                    )}&name=${encodeURIComponent(p.name || fac.name)}`,
                    scholarUrl:
                      p.scholarUrl ||
                      `https://scholar.google.com/citations?user=${encodeURIComponent(
                        fac.scholarUserId
                      )}&hl=en`,
                  });
                }
              } else if (results[idx]?.profile) {
                staleFallbackCount++;
              }
            } catch {
              if (results[idx]?.profile) {
                staleFallbackCount++;
              }
            } finally {
              completedFaculty++;
            }

            departmentSyncProgress.set(department.departmentId, {
              completedFaculty,
              totalFaculty: facultyList.length,
              startedAt: buildStartedAt,
            });

            // Monotonic progressive checkpoint: because results[] is pre-seeded with every
            // prior cached faculty profile, persisting intermediate progress on the first and
            // every 3rd newly refreshed official profile preserves all prior faculty while making
            // partial progress durable across restarts, serverless timeouts, and live polling.
            const isFinalItem = completedFaculty >= orderedIndices.length;
            const progressiveLiveCount = results.filter((r) => Boolean(r?.profile)).length;
            if (
              !isFinalItem &&
              newlyUpdatedOfficialCount > lastCheckpointOfficialCount &&
              (newlyUpdatedOfficialCount === 1 || newlyUpdatedOfficialCount % 3 === 0) &&
              progressiveLiveCount >= priorLiveCount &&
              results.some((r) => Boolean(r?.profile))
            ) {
              lastCheckpointOfficialCount = newlyUpdatedOfficialCount;
              const partialPayload = aggregateDepartmentResearcherProfiles(
                department,
                results,
                null,
                undefined,
                authorOrderResolver.getCachedOrders()
              );
              partialPayload.lastUpdatedAt = new Date().toISOString();
              dailyAnalysisCache.setDepartment(
                department.departmentId,
                partialPayload,
                Date.now() - 1
              );
            }
          }
        };

        await Promise.all(
          Array.from({ length: workerCount }, () => runWorker())
        );

        const batchSyncedAt = new Date().toISOString();
        const currentLiveCount = results.filter((r) => Boolean(r?.profile)).length;
        const metadataChanged = Boolean(
          priorExistingCache &&
            (priorExistingCache.data.department.updatedAt !== department.updatedAt ||
              priorLiveCount !== currentLiveCount)
        );
        const wouldRegressLiveCount = Boolean(
          priorExistingCache &&
            currentLiveCount < priorLiveCount &&
            (priorExistingCache.data.department.faculty?.length ?? 0) === facultyList.length
        );
        const allFellBackWithoutProgress =
          Boolean(priorExistingCache) &&
          isRefreshPass &&
          facultyList.length > 0 &&
          newlyUpdatedOfficialCount === 0 &&
          unattemptedStaleCount === 0 &&
          !metadataChanged;

        if (allFellBackWithoutProgress || wouldRegressLiveCount) {
          const prevBackoff = departmentRetryBackoff.get(department.departmentId) || 0;
          const directBlockedUntil = scholarDirectController.getBlockedUntil();
          const baseBackoff =
            directBlockedUntil > Date.now()
              ? Math.max(DEPARTMENT_RETRY_BACKOFF_MS, directBlockedUntil - Date.now())
              : DEPARTMENT_RETRY_BACKOFF_MS;
          const nextRetryAt = Math.max(prevBackoff, Date.now() + baseBackoff);
          departmentRetryBackoff.set(department.departmentId, nextRetryAt);
          if (priorExistingCache) {
            return priorExistingCache.data;
          }
        }

        if (snapshotsToSync.length > 0) {
          void getDepartmentStore()
            .syncFacultySnapshots(department.departmentId, snapshotsToSync)
            .catch(() => {});
        }

        // Stamp every faculty entry with the single atomic batch timestamp so the entire dashboard moves together
        for (const r of results) {
          if (r) r.syncedAt = batchSyncedAt;
        }
        const referenceProfiles = dailyAnalysisCache
          .listFreshProfiles()
          .map((entry) => entry.profile)
          .filter(Boolean);
        // Resolve authoritative published author sequences for ALL DOI-backed papers across the entire department
        // (persisted in authorOrderCache.json so each DOI worldwide is fetched at most once).
        const deptDois = new Set<string>();
        for (const r of results) {
          for (const p of r?.profile?.publications || []) {
            if (p.doi) deptDois.add(p.doi);
          }
        }
        const resolvedDeptAuthorOrders =
          deptDois.size > 0
            ? isBudgeted
              ? await Promise.race([
                  authorOrderResolver.resolveOrdersForDois([...deptDois], {
                    allowCrossrefFallback: true,
                  }),
                  new Promise<Map<string, string[]>>((resolve) =>
                    setTimeout(
                      () => resolve(authorOrderResolver.getCachedOrders()),
                      3500
                    )
                  ),
                ])
              : await authorOrderResolver.resolveOrdersForDois([...deptDois], {
                  allowCrossrefFallback: true,
                })
            : new Map<string, string[]>();
        // Stamp resolved authorPosition back onto cached faculty publications so single-profile views benefit too.
        for (const r of results) {
          const prof = r?.profile;
          if (!prof || !Array.isArray(prof.publications)) continue;
          const ownerName = prof.name || r.record.name;
          for (let i = 0; i < prof.publications.length; i++) {
            const p = prof.publications[i];
            const dk = normalizeDoiForOrderLookup(p.doi);
            const ord = dk ? resolvedDeptAuthorOrders.get(dk) : undefined;
            if (ord && ord.length > 0) {
              prof.publications[i] = applyAuthorOrderToPublication(p, ownerName, ord);
            }
          }
        }
        const aggregated = aggregateDepartmentResearcherProfiles(
          department,
          results,
          null,
          referenceProfiles,
          resolvedDeptAuthorOrders
        );
        aggregated.lastUpdatedAt = batchSyncedAt;

        const hasUnavailableFaculty = results.some((r) => !r?.profile);
        const hasFallbackOrStaleFaculty =
          staleFallbackCount > 0 || facultyIsOfficialFresh.some((ok) => !ok);
        const budgetStoppedEarly = unattemptedStaleCount > 0;
        const gsBlockedNow = scholarDirectController.isBlocked();

        let targetExpiresAt: number | undefined;
        if (budgetStoppedEarly) {
          // More stale faculty remain due to request duration budget: allow immediate continuation
          departmentRetryBackoff.delete(department.departmentId);
          targetExpiresAt = Date.now() - 1;
        } else if (!hasUnavailableFaculty && !hasFallbackOrStaleFaculty) {
          // All faculty updated from official Google Scholar: grant full 24h HIT TTL
          departmentRetryBackoff.delete(department.departmentId);
          targetExpiresAt = undefined;
        } else if (newlyUpdatedOfficialCount > 0 && !gsBlockedNow) {
          // Full pass completed with real fresh updates and healthy GS access, while 1-2 faculty
          // remained unavailable/fallback: apply a 10-minute cooldown so views aren't trapped in endless STALE loops.
          departmentRetryBackoff.delete(department.departmentId);
          targetExpiresAt = Date.now() + DEPARTMENT_PARTIAL_COOLDOWN_MS;
        } else {
          // Scholar rate-limited or zero fresh updates with stale/missing faculty
          const directBlockedUntil = scholarDirectController.getBlockedUntil();
          const baseBackoff =
            directBlockedUntil > Date.now()
              ? Math.max(DEPARTMENT_RETRY_BACKOFF_MS, directBlockedUntil - Date.now())
              : 5 * 60 * 1000;
          departmentRetryBackoff.set(
            department.departmentId,
            Math.max(
              departmentRetryBackoff.get(department.departmentId) || 0,
              Date.now() + baseBackoff
            )
          );
          targetExpiresAt = Date.now() - 1;
        }

        dailyAnalysisCache.setDepartment(
          department.departmentId,
          aggregated,
          targetExpiresAt
        );

        return aggregated;
      } finally {
        departmentSyncProgress.delete(department.departmentId);
        inFlightDepartmentDashboards.delete(inflightKey);
      }
    })();
    inFlightDepartmentDashboards.set(inflightKey, buildPromise);
  }

  const baseDashboard = await buildPromise;
  const effectiveDepartment =
    baseDashboard.department.ownerUid === department.ownerUid &&
    baseDashboard.department.updatedAt === department.updatedAt
      ? baseDashboard.department
      : department;
  return {
    ...baseDashboard,
    department: effectiveDepartment,
    isOwner: Boolean(viewerUid && department.ownerUid === viewerUid),
  };
}

const DAILY_DEPARTMENT_SWEEP_INTERVAL_MS = 15 * 60 * 1000;
const DEPARTMENT_RETRY_BACKOFF_MS = 15 * 60 * 1000;
const DAILY_DEPARTMENT_SCHEDULE_PATH = path.join(
  process.cwd(),
  'src/data/dailyDepartmentSchedule.json'
);
interface DailyDepartmentScheduleState {
  lastAttemptAt: number | null;
  lastCompletedAt: number | null;
  nextRunAt: number;
}
function loadDailyDepartmentSchedule(): DailyDepartmentScheduleState {
  if (process.env.NODE_ENV === 'test') {
    return { lastAttemptAt: null, lastCompletedAt: null, nextRunAt: 0 };
  }
  try {
    if (!fs.existsSync(DAILY_DEPARTMENT_SCHEDULE_PATH)) {
      return { lastAttemptAt: null, lastCompletedAt: null, nextRunAt: 0 };
    }
    const raw = JSON.parse(fs.readFileSync(DAILY_DEPARTMENT_SCHEDULE_PATH, 'utf8'));
    return {
      lastAttemptAt: typeof raw?.lastAttemptAt === 'number' ? raw.lastAttemptAt : null,
      lastCompletedAt:
        typeof raw?.lastCompletedAt === 'number' ? raw.lastCompletedAt : null,
      nextRunAt: typeof raw?.nextRunAt === 'number' ? raw.nextRunAt : 0,
    };
  } catch {
    return { lastAttemptAt: null, lastCompletedAt: null, nextRunAt: 0 };
  }
}
function saveDailyDepartmentSchedule(state: DailyDepartmentScheduleState): void {
  if (process.env.NODE_ENV === 'test') return;
  try {
    const dir = path.dirname(DAILY_DEPARTMENT_SCHEDULE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${DAILY_DEPARTMENT_SCHEDULE_PATH}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, DAILY_DEPARTMENT_SCHEDULE_PATH);
  } catch {
    // Ignore read-only filesystem errors
  }
}
let dailyDepartmentSchedule = loadDailyDepartmentSchedule();
const departmentRetryBackoff = new Map<string, number>();
const inFlightDailyDepartmentSyncs = new Map<string, Promise<void>>();
let departmentRefreshQueue: Promise<void> = Promise.resolve();
let dailyDepartmentSweepPromise: Promise<void> | null = null;
let dailyDepartmentSweepTimer: ReturnType<typeof setInterval> | null = null;

function isDepartmentInRetryBackoff(departmentId: string): boolean {
  const retryAt = departmentRetryBackoff.get(departmentId);
  if (!retryAt) return false;
  if (Date.now() >= retryAt) {
    departmentRetryBackoff.delete(departmentId);
    return false;
  }
  return true;
}

function isDepartmentCacheDueForDailyRefresh(dept: DepartmentSummary): boolean {
  const cached = dailyAnalysisCache.getDepartmentWithStatus(
    dept.departmentId,
    null,
    dept.ownerUid
  );
  if (!cached) {
    return !isDepartmentInRetryBackoff(dept.departmentId);
  }
  if (cached.data.department.updatedAt !== dept.updatedAt) return true;
  const cachedFacCount =
    cached.data.department.faculty?.length ?? cached.data.metrics.facultyCount;
  const currentFacCount = dept.faculty?.length ?? dept.facultyCount;
  if (cachedFacCount !== currentFacCount) return true;

  if (
    cached.isStale ||
    Date.now() >= cached.expiresAt ||
    Date.now() - cached.cachedAt >= DEPARTMENT_REFRESH_TTL_MS
  ) {
    return !isDepartmentInRetryBackoff(dept.departmentId);
  }
  return false;
}

async function refreshRegisteredDepartmentById(
  departmentOrId: string | DepartmentSummary,
  forceFacultyRefresh: boolean = false,
  profileMaxAgeMs: number = DEPARTMENT_PROFILE_MAX_AGE_MS
): Promise<void> {
  const cleanId =
    typeof departmentOrId === 'string'
      ? departmentOrId.trim()
      : String(departmentOrId.departmentId || '').trim();
  if (!cleanId) return;

  const existing = inFlightDailyDepartmentSyncs.get(cleanId);
  if (existing) {
    return existing;
  }

  // Serialize queued background department refreshes so multiple departments do not stampede
  // Google Scholar & OpenAlex concurrently.
  const job = departmentRefreshQueue
    .catch(() => {})
    .then(async () => {
      try {
        const fullDept =
          typeof departmentOrId !== 'string' && Array.isArray(departmentOrId.faculty)
            ? departmentOrId
            : await getDepartmentStore().getDepartment(cleanId);
        if (!fullDept) return;
        await buildLiveDepartmentDashboardPayload(fullDept, {
          forceRefresh: forceFacultyRefresh,
          profileMaxAgeMs,
          skipDepartmentCache: true,
          skipAvatarFetch: true,
          viewerUid: null,
        });
      } catch (err) {
        console.warn(
          `[ScholarLens DailySync] Failed to refresh department "${cleanId}":`,
          err instanceof Error ? err.message : err
        );
      } finally {
        inFlightDailyDepartmentSyncs.delete(cleanId);
      }
    });

  departmentRefreshQueue = job;
  inFlightDailyDepartmentSyncs.set(cleanId, job);
  return job;
}

function refreshDueRegisteredDepartments(
  forceAllNow: boolean = false
): Promise<void> {
  if (dailyDepartmentSweepPromise) {
    return dailyDepartmentSweepPromise;
  }

  dailyDepartmentSweepPromise = (async () => {
    try {
      await ensurePreRegisteredDepartments();
      const departments = await getDepartmentStore().listDepartments();
      const dueDepartments = forceAllNow
        ? departments
        : departments.filter((dept) => isDepartmentCacheDueForDailyRefresh(dept));
      if (dueDepartments.length === 0) return;

      const attemptStartedAt = Date.now();
      let updatedCount = 0;
      let earliestBackoffAt = 0;

      for (let i = 0; i < dueDepartments.length; i++) {
        const dept = dueDepartments[i];
        const beforeMeta = dailyAnalysisCache.getDepartmentWithStatus(
          dept.departmentId,
          null,
          dept.ownerUid
        );
        await refreshRegisteredDepartmentById(
          dept,
          forceAllNow,
          DEPARTMENT_PROFILE_MAX_AGE_MS
        );
        const afterMeta = dailyAnalysisCache.getDepartmentWithStatus(
          dept.departmentId,
          null,
          dept.ownerUid
        );
        if (afterMeta && afterMeta.cachedAt !== beforeMeta?.cachedAt) {
          updatedCount++;
        } else {
          const retryAt = departmentRetryBackoff.get(dept.departmentId) || 0;
          if (retryAt > Date.now()) {
            earliestBackoffAt =
              earliestBackoffAt === 0 ? retryAt : Math.min(earliestBackoffAt, retryAt);
          }
        }
        if (i < dueDepartments.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }

      const now = Date.now();
      if (updatedCount > 0 && earliestBackoffAt === 0) {
        dailyDepartmentSchedule = {
          lastAttemptAt: attemptStartedAt,
          lastCompletedAt: now,
          nextRunAt: now + DEPARTMENT_REFRESH_TTL_MS,
        };
      } else {
        const nextRetryAt =
          earliestBackoffAt > now
            ? earliestBackoffAt
            : now + DEPARTMENT_RETRY_BACKOFF_MS;
        dailyDepartmentSchedule = {
          lastAttemptAt: attemptStartedAt,
          lastCompletedAt:
            updatedCount > 0 ? now : dailyDepartmentSchedule.lastCompletedAt,
          nextRunAt: nextRetryAt,
        };
      }
      saveDailyDepartmentSchedule(dailyDepartmentSchedule);

      console.log(
        `[ScholarLens DailySync] Updated ${updatedCount}/${dueDepartments.length} registered department(s). Next run at ${new Date(
          dailyDepartmentSchedule.nextRunAt
        ).toISOString()}.`
      );
    } catch (err) {
      console.warn(
        '[ScholarLens DailySync] Sweep error:',
        err instanceof Error ? err.message : err
      );
    } finally {
      dailyDepartmentSweepPromise = null;
    }
  })();

  return dailyDepartmentSweepPromise;
}

function scheduleDailyRegisteredDepartmentsRefresh(): void {
  if (dailyDepartmentSweepTimer) return;
  const startupTimer = setTimeout(() => {
    void refreshDueRegisteredDepartments();
  }, 3000);
  if (typeof startupTimer.unref === 'function') {
    startupTimer.unref();
  }
  dailyDepartmentSweepTimer = setInterval(() => {
    void refreshDueRegisteredDepartments();
  }, DAILY_DEPARTMENT_SWEEP_INTERVAL_MS);
  if (typeof dailyDepartmentSweepTimer.unref === 'function') {
    dailyDepartmentSweepTimer.unref();
  }
}

function sendDepartmentError(res: express.Response, err: any) {
  if (
    err instanceof DepartmentValidationError ||
    err instanceof DepartmentForbiddenError ||
    err instanceof DepartmentNotFoundError ||
    err instanceof DepartmentConflictError
  ) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: String(err?.message || 'Department service error.') });
}

// Unified Global Search across University Departments & Google Scholar Researcher Profiles
app.get('/api/scholar/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (q) {
      await ensurePreRegisteredDepartments();
    }
    const [digests, departments] = await Promise.all([
      getSocialStore().listResearcherWorksDigests(),
      q ? getDepartmentStore().listDepartments(q) : Promise.resolve([]),
    ]);

    const seenScholarIds = new Set<string>();
    const scholarProfiles: Array<{
      scholarUserId: string;
      name: string;
      affiliation: string;
      country: string;
      totalCitations: number;
      hIndex: number;
      publicationCount: number;
    }> = [];

    if (q) {
      for (const digest of Object.values(digests || {})) {
        const sid = String(digest?.scholarUserId || '').trim();
        const sidLower = sid.toLowerCase();
        if (!sid || seenScholarIds.has(sidLower)) continue;
        const name = String(digest?.name || '').trim();
        const affiliation = String(digest?.affiliation || '').trim();
        const country = String(digest?.country || '').trim();
        if (
          name.toLowerCase().includes(q) ||
          affiliation.toLowerCase().includes(q) ||
          country.toLowerCase().includes(q) ||
          sidLower.includes(q)
        ) {
          seenScholarIds.add(sidLower);
          scholarProfiles.push({
            scholarUserId: sid,
            name,
            affiliation,
            country,
            totalCitations: Number(digest?.totalCitations || 0),
            hIndex: Number(digest?.hIndex || 0),
            publicationCount: Number(digest?.publicationCount || 0),
          });
        }
      }

      for (const entry of profileCache.values()) {
        const prof = entry?.data?.profile;
        if (!prof) continue;
        const sid = String(prof.scholarUserId || '').trim();
        const sidLower = sid.toLowerCase();
        if (sid && !seenScholarIds.has(sidLower)) {
          const aff = String(prof.homeUniversity || prof.affiliation || '').trim();
          const cty = String(prof.homeCountry || '').trim();
          if (
            prof.name.toLowerCase().includes(q) ||
            aff.toLowerCase().includes(q) ||
            cty.toLowerCase().includes(q) ||
            sidLower.includes(q)
          ) {
            seenScholarIds.add(sidLower);
            scholarProfiles.push({
              scholarUserId: sid,
              name: prof.name,
              affiliation: aff,
              country: cty,
              totalCitations: Number(prof.officialMetrics?.totalCitations || 0),
              hIndex: Number(prof.officialMetrics?.hIndex || 0),
              publicationCount: Array.isArray(prof.publications)
                ? prof.publications.length
                : 0,
            });
          }
        }
        for (const pub of prof.publications || []) {
          for (const ca of pub.coAuthors || []) {
            const coSid = String(ca.scholarUserId || '').trim();
            const coSidLower = coSid.toLowerCase();
            if (!coSid || seenScholarIds.has(coSidLower)) continue;
            const coAff = String(ca.universityName || '').trim();
            const coCty = String(ca.country || '').trim();
            if (
              ca.name.toLowerCase().includes(q) ||
              coAff.toLowerCase().includes(q) ||
              coSidLower.includes(q)
            ) {
              seenScholarIds.add(coSidLower);
              scholarProfiles.push({
                scholarUserId: coSid,
                name: ca.name,
                affiliation: coAff,
                country: coCty,
                totalCitations: 0,
                hIndex: 0,
                publicationCount: 1,
              });
            }
          }
        }
        if (scholarProfiles.length >= 10) break;
      }
    }

    res.json({
      scholarProfiles: scholarProfiles.slice(0, 8),
      departments: departments.slice(0, 8),
    });
  } catch (err) {
    sendDepartmentError(res, err);
  }
});

// Publicly search & list registered University Departments
app.get('/api/departments', async (req, res) => {
  try {
    await ensurePreRegisteredDepartments();
    const q = String(req.query.q || '').trim();
    const departments = await getDepartmentStore().listDepartments(q);
    const enrichedDepartments = departments.map((dept) => {
      const cachedStatus = dailyAnalysisCache.getDepartmentWithStatus(
        dept.departmentId,
        null,
        dept.ownerUid
      );
      if (!cachedStatus) return dept;
      return {
        ...dept,
        cacheUpdatedAt:
          cachedStatus.data.lastUpdatedAt ||
          new Date(cachedStatus.cachedAt).toISOString(),
        cacheExpiresAt: cachedStatus.expiresAt,
      };
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ departments: enrichedDepartments });
  } catch (err) {
    sendDepartmentError(res, err);
  }
});

// Live Google Scholar Faculty Validation before adding to a department
app.post('/api/departments/validate-scholar', async (req, res) => {
  const rawInput = String(req.body?.scholarInput || '').trim();
  const parsed = parseStrictGoogleScholarProfileInput(rawInput);
  if (!parsed.valid || !parsed.userId) {
    res.status(400).json({
      error: parsed.error || 'Enter a valid Google Scholar profile URL or User ID.',
    });
    return;
  }

  try {
    const live = await resolveCachedOrLiveScholarProfile(parsed.userId, false);
    if (!live?.profile) {
      res.status(404).json({
        error: `Could not locate a public Google Scholar profile for ID "${parsed.userId}".`,
      });
      return;
    }

    const p = live.profile;
    const pubCitSum = (p.publications || []).reduce((acc, item) => acc + (item.citations || 0), 0);
    res.json({
      faculty: {
        scholarUserId: p.scholarUserId || parsed.userId,
        name: p.name || parsed.userId,
        affiliation: p.affiliation || p.homeUniversity || '',
        country: p.homeCountry || '',
        avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(
          p.scholarUserId || parsed.userId
        )}&name=${encodeURIComponent(p.name || '')}`,
        scholarUrl:
          p.scholarUrl ||
          `https://scholar.google.com/citations?user=${encodeURIComponent(
            p.scholarUserId || parsed.userId
          )}&hl=en`,
        totalCitations: Math.max(p.officialMetrics?.totalCitations ?? 0, pubCitSum),
        hIndex: p.officialMetrics?.hIndex ?? 0,
        publicationCount: (p.publications || []).length,
      },
    });
  } catch {
    res.status(502).json({ error: 'Unable to validate Google Scholar profile right now.' });
  }
});

// Create a new University Department Profile and generate live Department Dashboard
app.post('/api/departments', async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: 'Please sign in to create a department profile.' });
    return;
  }

  try {
    const requestedDepartmentName = String(req.body?.departmentName || '').trim();
    const requestedUniversityName = String(req.body?.universityName || '').trim();
    if (requestedDepartmentName.length >= 2 && requestedUniversityName.length >= 2) {
      const existingDuplicate = await getDepartmentStore().findDuplicateDepartment(
        requestedUniversityName,
        requestedDepartmentName
      );
      if (existingDuplicate) {
        res.status(409).json({
          error: `"${existingDuplicate.departmentName}" at "${existingDuplicate.universityName}" is already registered. Please delete the existing department registration before creating a new one.`,
        });
        return;
      }
    }

    const rawFaculty = Array.isArray(req.body?.faculty) ? req.body.faculty : [];
    const parsedItems: Array<{
      sid: string;
      designation?: string;
      name?: string;
      affiliation?: string;
    }> = [];
    const seenIds = new Set<string>();

    for (const item of rawFaculty) {
      const rawIdOrUrl = String(
        typeof item === 'string'
          ? item
          : item?.scholarUserId || item?.scholarUrl || item?.scholarInput || ''
      ).trim();
      if (!rawIdOrUrl) continue;

      const parsed = parseStrictGoogleScholarProfileInput(rawIdOrUrl);
      if (!parsed.valid || !parsed.userId) {
        res.status(400).json({
          error: `Invalid Google Scholar profile entry: "${rawIdOrUrl}".`,
        });
        return;
      }

      const sid = parsed.userId;
      if (seenIds.has(sid)) continue;
      seenIds.add(sid);

      parsedItems.push({
        sid,
        designation:
          typeof item === 'object' && item?.designation
            ? String(item.designation).trim()
            : undefined,
        name:
          typeof item === 'object' && item?.name
            ? String(item.name).trim()
            : '',
        affiliation:
          typeof item === 'object' && item?.affiliation
            ? String(item.affiliation).trim()
            : '',
      });
    }

    const normalizedFaculty: Array<{
      scholarUserId: string;
      name: string;
      designation?: string;
      affiliation?: string;
      avatarUrl?: string;
      scholarUrl?: string;
    }> = new Array(parsedItems.length);

    // Resolve new faculty sequentially with metadata hints to avoid triggering Google Scholar burst 429s
    const requestedUniName = String(req.body?.universityName || '').trim();
    for (let i = 0; i < parsedItems.length; i++) {
      const entry = parsedItems[i];
      let resolvedName = entry.name || '';
      let resolvedAff = entry.affiliation || '';
      const live = await resolveCachedOrLiveScholarProfile(entry.sid, false, undefined, {
        facultyName: resolvedName || undefined,
        affiliationHint: resolvedAff || requestedUniName || undefined,
        skipAvatarFetch: true,
      });
      if (live?.profile) {
        resolvedName = live.profile.name || resolvedName || entry.sid;
        resolvedAff =
          live.profile.affiliation ||
          live.profile.homeUniversity ||
          resolvedAff;
      }
      normalizedFaculty[i] = {
        scholarUserId: entry.sid,
        name: resolvedName || entry.sid,
        designation: entry.designation,
        affiliation: resolvedAff || undefined,
        avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(
          entry.sid
        )}&name=${encodeURIComponent(resolvedName || entry.sid)}`,
        scholarUrl: `https://scholar.google.com/citations?user=${encodeURIComponent(
          entry.sid
        )}&hl=en`,
      };
    }

    const created = await getDepartmentStore().createDepartment({
      departmentName: String(req.body?.departmentName || ''),
      universityName: String(req.body?.universityName || ''),
      logoUrl: typeof req.body?.logoUrl === 'string' ? req.body.logoUrl : '',
      country: typeof req.body?.country === 'string' ? req.body.country : '',
      city: typeof req.body?.city === 'string' ? req.body.city : '',
      website: typeof req.body?.website === 'string' ? req.body.website : '',
      ownerUid: sessionUser.uid,
      ownerName: sessionUser.name,
      faculty: normalizedFaculty,
    });

    const dashboard = await buildLiveDepartmentDashboardPayload(created, {
      forceRefresh: false,
      viewerUid: sessionUser.uid,
    });

    res.status(201).json(dashboard);
  } catch (err) {
    sendDepartmentError(res, err);
  }
});

// Lightweight sync status endpoint for zero-delay background polling
app.get('/api/departments/:departmentId/sync-status', (req, res) => {
  const departmentId = String(req.params.departmentId || '').trim();
  res.setHeader('Cache-Control', 'no-store');
  if (!departmentId) {
    res.status(400).json({ error: 'Department ID is required.' });
    return;
  }
  let meta = dailyAnalysisCache.getDepartmentWithStatus(departmentId, null);
  if (meta) {
    const synced = syncDepartmentPayloadWithCache(meta.data.department, meta, {
      dailyCache: dailyAnalysisCache,
      fallbackProfiles: inMemoryFallbackProfiles,
      fallbackTtlMs: IN_MEMORY_FALLBACK_TTL_MS,
      verifiedSnapshots: getVerifiedScholarSnapshots(),
      authorOrders: authorOrderResolver.getCachedOrders(),
      profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
      viewerUid: null,
    });
    if (synced) {
      meta = {
        data: synced.payload,
        cachedAt: synced.cachedAt,
        expiresAt: synced.expiresAt,
        isStale: synced.isStale,
      };
      if (synced.allFreshOfficial) {
        departmentRetryBackoff.delete(departmentId);
      }
    }
  }
  const progress = departmentSyncProgress.get(departmentId);
  const isSyncing = Boolean(
    progress ||
      inFlightDailyDepartmentSyncs.has(departmentId) ||
      inFlightDepartmentDashboards.has(`${departmentId}:refresh`) ||
      inFlightDepartmentDashboards.has(`${departmentId}:normal`)
  );
  const directBlockedUntil = scholarDirectController.getBlockedUntil();
  const isRateLimited = scholarDirectController.isBlocked();
  const retryAt = departmentRetryBackoff.get(departmentId) || null;
  const activeRetryAt =
    retryAt && retryAt > Date.now()
      ? retryAt
      : isRateLimited
      ? directBlockedUntil
      : null;
  res.json({
    departmentId,
    lastUpdatedAt: meta?.data.lastUpdatedAt || null,
    cachedAt: meta?.cachedAt ?? null,
    expiresAt: meta ? meta.expiresAt : null,
    isStale: meta ? meta.isStale : true,
    isSyncing,
    completedFaculty: progress?.completedFaculty ?? null,
    totalFaculty: progress?.totalFaculty ?? null,
    nextRetryAt: activeRetryAt,
    rateLimited: isRateLimited,
    adaptiveRefreshWindowMs: DEPARTMENT_REFRESH_TTL_MS,
    nextScheduledSyncAt: meta
      ? meta.cachedAt + DEPARTMENT_REFRESH_TTL_MS
      : dailyDepartmentSchedule.nextRunAt || null,
  });
});

// Budgeted progressive sync step for serverless environments and client-driven catchup.
// Refreshes up to ~18s of stale faculty per request, persists a checkpoint, and returns the updated payload.
app.post('/api/departments/:departmentId/sync-step', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const departmentId = String(req.params.departmentId || '').trim();
    if (!departmentId) {
      res.status(400).json({ error: 'Department ID is required.' });
      return;
    }

    await ensurePreRegisteredDepartments();
    const [sessionUser, fetchedDept] = await Promise.all([
      verifySessionUserFromRequest(req),
      getDepartmentStore().getDepartment(departmentId),
    ]);
    const dept = await syncDesignatedDepartmentOwnership(fetchedDept, sessionUser);
    if (!dept) {
      res.status(404).json({ error: 'Department not found.' });
      return;
    }

    let meta = dailyAnalysisCache.getDepartmentWithStatus(
      departmentId,
      sessionUser?.uid || null,
      dept.ownerUid
    );
    if (meta) {
      const synced = syncDepartmentPayloadWithCache(dept, meta, {
        dailyCache: dailyAnalysisCache,
        fallbackProfiles: inMemoryFallbackProfiles,
        fallbackTtlMs: IN_MEMORY_FALLBACK_TTL_MS,
        verifiedSnapshots: getVerifiedScholarSnapshots(),
        authorOrders: authorOrderResolver.getCachedOrders(),
        profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
        viewerUid: sessionUser?.uid || null,
      });
      if (synced) {
        meta = {
          data: synced.payload,
          cachedAt: synced.cachedAt,
          expiresAt: synced.expiresAt,
          isStale: synced.isStale,
        };
        if (synced.allFreshOfficial) {
          departmentRetryBackoff.delete(departmentId);
        }
      }
    }

    const progress = departmentSyncProgress.get(departmentId);
    const alreadySyncing = Boolean(
      progress ||
        inFlightDailyDepartmentSyncs.has(departmentId) ||
        inFlightDepartmentDashboards.has(`${departmentId}:refresh`) ||
        inFlightDepartmentDashboards.has(`${departmentId}:normal`)
    );
    const directBlockedUntil = scholarDirectController.getBlockedUntil();
    const isRateLimited = scholarDirectController.isBlocked();
    const retryAt = departmentRetryBackoff.get(departmentId) || null;
    const activeRetryAt =
      retryAt && retryAt > Date.now()
        ? retryAt
        : isRateLimited
        ? directBlockedUntil
        : null;

    if (
      alreadySyncing ||
      (meta && !meta.isStale) ||
      Boolean(activeRetryAt && activeRetryAt > Date.now())
    ) {
      res.json({
        departmentId,
        payload: meta ? stripInlineAvatarsFromDepartmentPayload(meta.data) : null,
        lastUpdatedAt: meta?.data.lastUpdatedAt || null,
        cachedAt: meta?.cachedAt ?? null,
        expiresAt: meta?.expiresAt ?? null,
        isStale: meta ? meta.isStale : true,
        isSyncing: alreadySyncing,
        completedFaculty: progress?.completedFaculty ?? null,
        totalFaculty: progress?.totalFaculty ?? null,
        nextRetryAt: activeRetryAt,
        rateLimited: isRateLimited,
      });
      return;
    }

    const payload = await buildLiveDepartmentDashboardPayload(dept, {
      forceRefresh: false,
      profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
      skipDepartmentCache: true,
      maxDurationMs: 18000,
      skipAvatarFetch: true,
      viewerUid: sessionUser?.uid || null,
    });

    const latestMeta = dailyAnalysisCache.getDepartmentWithStatus(
      departmentId,
      sessionUser?.uid || null,
      dept.ownerUid
    );
    const latestRetryAt = departmentRetryBackoff.get(departmentId) || null;
    const latestRateLimited = scholarDirectController.isBlocked();
    const latestBlockedUntil = scholarDirectController.getBlockedUntil();
    const latestActiveRetryAt =
      latestRetryAt && latestRetryAt > Date.now()
        ? latestRetryAt
        : latestRateLimited
        ? latestBlockedUntil
        : null;

    res.json({
      departmentId,
      payload: stripInlineAvatarsFromDepartmentPayload(payload),
      lastUpdatedAt: payload.lastUpdatedAt || latestMeta?.data.lastUpdatedAt || null,
      cachedAt: latestMeta?.cachedAt ?? Date.now(),
      expiresAt: latestMeta?.expiresAt ?? Date.now() - 1,
      isStale: latestMeta ? latestMeta.isStale : true,
      isSyncing: false,
      completedFaculty: null,
      totalFaculty: dept.faculty?.length ?? dept.facultyCount,
      nextRetryAt: latestActiveRetryAt,
      rateLimited: latestRateLimited,
    });
  } catch (err) {
    sendDepartmentError(res, err);
  }
});

const stripInlineAvatarsFromDepartmentPayload = (
  payload: DepartmentDashboardPayload
): DepartmentDashboardPayload => {
  const compact = (url: string | undefined, sid?: string, nm?: string): string | undefined => {
    const clean = String(url || '').trim();
    if (clean && !clean.startsWith('data:')) return clean;
    if (sid) {
      return `/api/scholar/avatar?userId=${encodeURIComponent(sid)}&name=${encodeURIComponent(
        String(nm || '').trim()
      )}`;
    }
    return undefined;
  };
  return {
    ...payload,
    department: {
      ...payload.department,
      ...(Array.isArray(payload.department.faculty)
        ? {
            faculty: payload.department.faculty.map((f) => {
              const av = compact(f.avatarUrl, f.scholarUserId, f.name);
              const { avatarUrl: _old, ...rest } = f;
              return av ? { ...rest, avatarUrl: av } : rest;
            }),
          }
        : {}),
    },
    facultyAnalytics: (payload.facultyAnalytics || []).map((f) => {
      const av = compact(f.avatarUrl, f.scholarUserId, f.name);
      const { avatarUrl: _old, ...rest } = f;
      return av ? { ...rest, avatarUrl: av } : rest;
    }),
    aggregatedProfile: {
      ...payload.aggregatedProfile,
      publications: (payload.aggregatedProfile?.publications || []).map((pub) => ({
        ...pub,
        ...(pub.authorAffiliation
          ? {
              authorAffiliation: (() => {
                const av = compact(
                  pub.authorAffiliation!.avatarUrl,
                  pub.authorAffiliation!.scholarUserId,
                  pub.authorAffiliation!.name
                );
                const { avatarUrl: _old, ...rest } = pub.authorAffiliation!;
                return av ? { ...rest, avatarUrl: av } : rest;
              })(),
            }
          : {}),
        coAuthors: (pub.coAuthors || []).map((ca) => {
          const av = compact(ca.avatarUrl, ca.scholarUserId, ca.name);
          const { avatarUrl: _old, ...rest } = ca;
          return av ? { ...rest, avatarUrl: av } : rest;
        }),
      })),
    },
  };
};

// Retrieve & aggregate Google Scholar data for a Department (24-hour lazy read-through cache)
app.get('/api/departments/:departmentId', async (req, res) => {
  try {
    const departmentId = String(req.params.departmentId || '').trim();
    const forceRefresh = req.query.refresh === '1';
    const isPrefetch = req.query.prefetch === '1';

    if (!forceRefresh && departmentId) {
      // Only serve immediately when the cached snapshot is fresh (< 24 hours old) and complete
      let freshCached = dailyAnalysisCache.getDepartment(departmentId, null);
      if (freshCached) {
        const syncedFresh = syncDepartmentPayloadWithCache(
          freshCached.data.department,
          { ...freshCached, isStale: false },
          {
            dailyCache: dailyAnalysisCache,
            fallbackProfiles: inMemoryFallbackProfiles,
            fallbackTtlMs: IN_MEMORY_FALLBACK_TTL_MS,
            verifiedSnapshots: getVerifiedScholarSnapshots(),
            authorOrders: authorOrderResolver.getCachedOrders(),
            profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
            viewerUid: null,
          }
        );
        if (syncedFresh) {
          freshCached = syncedFresh.isStale
            ? null
            : {
                data: syncedFresh.payload,
                cachedAt: syncedFresh.cachedAt,
                expiresAt: syncedFresh.expiresAt,
              };
        }
      }
      const hasUnavailableInFresh = Boolean(
        freshCached?.data.facultyAnalytics?.some((f) => f.syncStatus === 'unavailable')
      );
      if (freshCached && !hasUnavailableInFresh) {
        const hasAuthCredentials =
          Boolean(req.headers.authorization?.toLowerCase().startsWith('bearer ')) ||
          Boolean(parseCookies(req.headers.cookie)[ORCID_SESSION_COOKIE_NAME]);
        const sessionUser = hasAuthCredentials
          ? await verifySessionUserFromRequest(req)
          : null;

        const userEmail = String(sessionUser?.emailOrId || '').trim().toLowerCase();
        const needsDesignatedSync =
          Boolean(sessionUser && userEmail) &&
          DESIGNATED_DEPARTMENT_OWNERS.some(
            (entry) =>
              entry.ownerEmail.toLowerCase() === userEmail &&
              isSameDepartmentIdentity(entry, freshCached!.data.department) &&
              freshCached!.data.department.ownerUid !== sessionUser!.uid
          );

        if (!needsDesignatedSync) {
          const viewerDashboard = dailyAnalysisCache.getDepartment(
            departmentId,
            sessionUser?.uid || null
          );
          if (viewerDashboard) {
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-ScholarLens-Cache', 'HIT');
            res.setHeader(
              'X-Cache-Updated-At',
              viewerDashboard.data.lastUpdatedAt ||
                new Date(viewerDashboard.cachedAt).toISOString()
            );
            res.setHeader('X-Cache-Expires-At', String(viewerDashboard.expiresAt));
            res.json(stripInlineAvatarsFromDepartmentPayload(viewerDashboard.data));
            return;
          }
        }
      }
    }

    // Cache miss or 24h expired: fetch full fresh data in real time, store for 24h, and return it
    await ensurePreRegisteredDepartments();
    const [sessionUser, fetchedDept] = await Promise.all([
      verifySessionUserFromRequest(req),
      getDepartmentStore().getDepartment(departmentId),
    ]);
    const dept = await syncDesignatedDepartmentOwnership(fetchedDept, sessionUser);
    if (!dept) {
      res.status(404).json({ error: 'Department not found.' });
      return;
    }

    if (!forceRefresh) {
      let staleMeta = dailyAnalysisCache.getDepartmentWithStatus(
        departmentId,
        null,
        dept.ownerUid
      );
      if (staleMeta) {
        const synced = syncDepartmentPayloadWithCache(dept, staleMeta, {
          dailyCache: dailyAnalysisCache,
          fallbackProfiles: inMemoryFallbackProfiles,
          fallbackTtlMs: IN_MEMORY_FALLBACK_TTL_MS,
          verifiedSnapshots: getVerifiedScholarSnapshots(),
          authorOrders: authorOrderResolver.getCachedOrders(),
          profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
          viewerUid: sessionUser?.uid || null,
        });
        if (synced) {
          staleMeta = {
            data: synced.payload,
            cachedAt: synced.cachedAt,
            expiresAt: synced.expiresAt,
            isStale: synced.isStale,
          };
          if (synced.allFreshOfficial) {
            departmentRetryBackoff.delete(departmentId);
          }
        }
      }
      const currentFacultyCount = dept.faculty?.length ?? dept.facultyCount;
      const staleFacultyCount =
        staleMeta?.data.department.faculty?.length ??
        staleMeta?.data.metrics.facultyCount;
      if (
        staleMeta &&
        staleFacultyCount === currentFacultyCount &&
        staleMeta.data.department.ownerUid === dept.ownerUid
      ) {
        const hasUnavailableCachedFaculty = Boolean(
          staleMeta.data.facultyAnalytics?.some((f) => f.syncStatus === 'unavailable')
        );
        const effectiveStale = staleMeta.isStale || hasUnavailableCachedFaculty;
        if (effectiveStale && !isPrefetch && !isDepartmentInRetryBackoff(departmentId)) {
          void refreshRegisteredDepartmentById(
            dept,
            false,
            DEPARTMENT_PROFILE_MAX_AGE_MS
          );
        }
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader(
          'X-ScholarLens-Cache',
          effectiveStale ? 'STALE-REVALIDATING' : 'HIT'
        );
        res.setHeader(
          'X-Cache-Updated-At',
          staleMeta.data.lastUpdatedAt ||
            new Date(staleMeta.cachedAt).toISOString()
        );
        res.setHeader('X-Cache-Expires-At', String(staleMeta.expiresAt));
        res.json(
          stripInlineAvatarsFromDepartmentPayload({
            ...staleMeta.data,
            department: dept,
            isOwner: Boolean(sessionUser?.uid && dept.ownerUid === sessionUser.uid),
          })
        );
        return;
      }

      // Cold department cache fast-path: hydrate immediately from any cached/stale faculty profiles,
      // short-lived fallback profiles, or bundled verified snapshots so mobile browsers and proxies never time out.
      const facultyList = dept.faculty || [];
      if (facultyList.length > 0) {
        const verifiedSnapshots = getVerifiedScholarSnapshots();
        const hydratedResults: FacultyProfileWithMeta[] = [];
        let hydratedCount = 0;
        let hasMissingOrStale = false;
        for (const fac of facultyList) {
          const cachedFac = dailyAnalysisCache.getStaleProfile(fac.scholarUserId, fac.name);
          if (cachedFac?.data?.profile) {
            hydratedCount++;
            if (cachedFac.isStale || cachedFac.data.source !== 'google-scholar-official') {
              hasMissingOrStale = true;
            }
            hydratedResults.push({
              record: fac,
              profile: cachedFac.data.profile,
              syncedAt: cachedFac.cachedAt
                ? new Date(cachedFac.cachedAt).toISOString()
                : new Date().toISOString(),
            });
          } else {
            const memFb = inMemoryFallbackProfiles.get(
              fac.scholarUserId.trim().toLowerCase()
            );
            const snapRaw = verifiedSnapshots?.[fac.scholarUserId];
            const snapProfile = (snapRaw?.profile || snapRaw) as ResearcherProfile | undefined;
            if (
              memFb &&
              Date.now() - memFb.timestamp < IN_MEMORY_FALLBACK_TTL_MS &&
              memFb.data.profile?.publications?.length > 0
            ) {
              hydratedCount++;
              hasMissingOrStale = true;
              hydratedResults.push({
                record: fac,
                profile: memFb.data.profile,
                syncedAt: new Date(memFb.timestamp).toISOString(),
              });
            } else if (snapProfile && Array.isArray(snapProfile.publications)) {
              hydratedCount++;
              hasMissingOrStale = true;
              hydratedResults.push({
                record: fac,
                profile: snapProfile,
                syncedAt: new Date().toISOString(),
              });
            } else {
              hasMissingOrStale = true;
              hydratedResults.push({
                record: fac,
                profile: null,
                syncedAt: new Date().toISOString(),
              });
            }
          }
        }
        if (hydratedCount > 0) {
          const referenceProfiles = dailyAnalysisCache
            .listFreshProfiles()
            .map((entry) => entry.profile)
            .filter(Boolean);
          const hydratedPayload = stripInlineAvatarsFromDepartmentPayload(
            aggregateDepartmentResearcherProfiles(
              dept,
              hydratedResults,
              sessionUser?.uid || null,
              referenceProfiles,
              authorOrderResolver.getCachedOrders()
            )
          );
          hydratedPayload.lastUpdatedAt = new Date().toISOString();
          dailyAnalysisCache.setDepartment(
            departmentId,
            hydratedPayload,
            hasMissingOrStale ? Date.now() - 1 : undefined
          );
          if (hasMissingOrStale && !isPrefetch && !isDepartmentInRetryBackoff(departmentId)) {
            void refreshRegisteredDepartmentById(
              dept,
              false,
              DEPARTMENT_PROFILE_MAX_AGE_MS
            );
          }
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader(
            'X-ScholarLens-Cache',
            hasMissingOrStale ? 'STALE-HYDRATED' : 'HIT-HYDRATED'
          );
          res.setHeader('X-Cache-Updated-At', hydratedPayload.lastUpdatedAt);
          res.setHeader(
            'X-Cache-Expires-At',
            String(Date.now() + DEPARTMENT_REFRESH_TTL_MS)
          );
          res.json(hydratedPayload);
          return;
        }
      }
    }

    if (isPrefetch) {
      res.status(202).json({ departmentId, deferred: true });
      return;
    }

    // Never allow a cold multi-faculty scrape to hang past serverless/mobile proxy timeouts (504).
    const responseBudgetMs = process.env.VERCEL ? 25000 : 40000;
    const liveBuildPromise = buildLiveDepartmentDashboardPayload(dept, {
      forceRefresh,
      profileMaxAgeMs: DEPARTMENT_PROFILE_MAX_AGE_MS,
      skipDepartmentCache: forceRefresh,
      maxDurationMs: process.env.VERCEL ? 20000 : undefined,
      skipAvatarFetch: true,
      viewerUid: sessionUser?.uid || null,
    });
    const budgetResult = await Promise.race<
      { timedOut: false; dashboard: DepartmentDashboardPayload } | { timedOut: true }
    >([
      liveBuildPromise.then((dashboard) => ({ timedOut: false as const, dashboard })),
      new Promise<{ timedOut: true }>((resolve) =>
        setTimeout(() => resolve({ timedOut: true }), responseBudgetMs)
      ),
    ]);

    if (budgetResult.timedOut) {
      const progressiveMeta = dailyAnalysisCache.getDepartmentWithStatus(
        departmentId,
        sessionUser?.uid || null,
        dept.ownerUid
      );
      if (progressiveMeta) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-ScholarLens-Cache', 'STALE-HYDRATED');
        res.setHeader(
          'X-Cache-Updated-At',
          progressiveMeta.data.lastUpdatedAt || new Date().toISOString()
        );
        res.setHeader('X-Cache-Expires-At', String(Date.now() + 30 * 1000));
        res.json(stripInlineAvatarsFromDepartmentPayload(progressiveMeta.data));
        return;
      }
      const fallbackDashboard = await liveBuildPromise;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-ScholarLens-Cache', 'MISS');
      res.setHeader(
        'X-Cache-Updated-At',
        fallbackDashboard.lastUpdatedAt || new Date().toISOString()
      );
      res.setHeader(
        'X-Cache-Expires-At',
        String(Date.now() + DEPARTMENT_REFRESH_TTL_MS)
      );
      res.json(stripInlineAvatarsFromDepartmentPayload(fallbackDashboard));
      return;
    }

    const dashboard = budgetResult.dashboard;
    const storedMeta = dailyAnalysisCache.getDepartmentWithStatus(departmentId, null);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'X-ScholarLens-Cache',
      storedMeta?.isStale ? 'STALE' : 'MISS'
    );
    res.setHeader(
      'X-Cache-Updated-At',
      dashboard.lastUpdatedAt ||
        (storedMeta?.cachedAt
          ? new Date(storedMeta.cachedAt).toISOString()
          : new Date().toISOString())
    );
    res.setHeader(
      'X-Cache-Expires-At',
      String(storedMeta?.expiresAt || Date.now() + DEPARTMENT_REFRESH_TTL_MS)
    );
    res.json(stripInlineAvatarsFromDepartmentPayload(dashboard));
  } catch (err) {
    sendDepartmentError(res, err);
  }
});

// Update Department metadata (owner only)
app.patch('/api/departments/:departmentId', async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: 'Please sign in to edit this department.' });
    return;
  }

  try {
    const departmentId = String(req.params.departmentId || '').trim();
    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);
    const updated = await getDepartmentStore().updateDepartment(departmentId, sessionUser.uid, {
      departmentName: req.body?.departmentName,
      universityName: req.body?.universityName,
      logoUrl: req.body?.logoUrl,
      country: req.body?.country,
      city: req.body?.city,
      website: req.body?.website,
    });
    const dashboard = await buildLiveDepartmentDashboardPayload(updated, {
      forceRefresh: false,
      skipDepartmentCache: true,
      viewerUid: sessionUser.uid,
    });
    res.json(dashboard);
  } catch (err) {
    sendDepartmentError(res, err);
  }
});

// Delete a Department (owner only)
app.delete('/api/departments/:departmentId', async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  try {
    const departmentId = String(req.params.departmentId || '').trim();
    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);
    await getDepartmentStore().deleteDepartment(departmentId, sessionUser.uid);
    dailyAnalysisCache.invalidateDepartment(departmentId);
    res.json({ success: true });
  } catch (err) {
    sendDepartmentError(res, err);
  }
});

// Add a faculty member by Google Scholar ID / URL (owner only) and immediately refresh dashboard
app.post('/api/departments/:departmentId/faculty', async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: 'Please sign in to add faculty members.' });
    return;
  }

  try {
    const departmentId = String(req.params.departmentId || '').trim();
    const rawScholar = String(
      req.body?.scholarInput || req.body?.scholarUserId || req.body?.scholarUrl || ''
    ).trim();
    const parsed = parseStrictGoogleScholarProfileInput(rawScholar);
    if (!parsed.valid || !parsed.userId) {
      res.status(400).json({
        error: parsed.error || 'Enter a valid Google Scholar profile link or User ID.',
      });
      return;
    }

    const sid = parsed.userId;
    const live = await resolveCachedOrLiveScholarProfile(sid, false);
    if (!live?.profile) {
      res.status(404).json({
        error: `Could not locate a public Google Scholar profile for ID "${sid}".`,
      });
      return;
    }

    const p = live.profile;
    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);
    const updatedDept = await getDepartmentStore().addFacultyMember(
      departmentId,
      sessionUser.uid,
      {
        scholarUserId: p.scholarUserId || sid,
        name: p.name || sid,
        designation: typeof req.body?.designation === 'string' ? req.body.designation.trim() : '',
        affiliation: p.affiliation || p.homeUniversity || '',
        avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(
          p.scholarUserId || sid
        )}&name=${encodeURIComponent(p.name || sid)}`,
        scholarUrl:
          p.scholarUrl ||
          `https://scholar.google.com/citations?user=${encodeURIComponent(sid)}&hl=en`,
      }
    );

    const dashboard = await buildLiveDepartmentDashboardPayload(updatedDept, {
      forceRefresh: false,
      skipDepartmentCache: true,
      viewerUid: sessionUser.uid,
    });
    res.status(201).json(dashboard);
  } catch (err) {
    sendDepartmentError(res, err);
  }
});

// Add multiple faculty members at once by Google Scholar IDs / URLs (owner only)
app.post('/api/departments/:departmentId/faculty/batch', async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: 'Please sign in to add faculty members.' });
    return;
  }

  try {
    const departmentId = String(req.params.departmentId || '').trim();
    const rawMembers = Array.isArray(req.body?.members) ? req.body.members : [];
    if (rawMembers.length === 0) {
      res.status(400).json({ error: 'Add at least one Google Scholar profile link or User ID.' });
      return;
    }

    const parsedMembers: Array<{ sid: string; designation: string }> = [];
    const seen = new Set<string>();
    for (const item of rawMembers.slice(0, 100)) {
      const rawScholar = String(
        item?.scholarInput || item?.scholarUserId || item?.scholarUrl || ''
      ).trim();
      if (!rawScholar) continue;
      const parsed = parseStrictGoogleScholarProfileInput(rawScholar);
      if (!parsed.valid || !parsed.userId) {
        res.status(400).json({
          error: parsed.error || `Invalid Google Scholar profile entry: "${rawScholar}".`,
        });
        return;
      }
      if (seen.has(parsed.userId)) continue;
      seen.add(parsed.userId);
      parsedMembers.push({
        sid: parsed.userId,
        designation: typeof item?.designation === 'string' ? item.designation.trim() : '',
      });
    }

    if (parsedMembers.length === 0) {
      res.status(400).json({ error: 'Add at least one Google Scholar profile link or User ID.' });
      return;
    }

    const resolvedMembers: Array<{
      scholarUserId: string;
      name: string;
      designation?: string;
      affiliation?: string;
      avatarUrl?: string;
      scholarUrl?: string;
    }> = new Array(parsedMembers.length);

    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    if (!existingDept) {
      res.status(404).json({ error: 'Department not found.' });
      return;
    }
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);

    for (let i = 0; i < parsedMembers.length; i++) {
      const entry = parsedMembers[i];
      const live = await resolveCachedOrLiveScholarProfile(entry.sid, false, undefined, {
        affiliationHint: existingDept.universityName,
        skipAvatarFetch: true,
      });
      if (!live?.profile) {
        throw new DepartmentValidationError(
          `Could not locate a public Google Scholar profile for ID "${entry.sid}".`
        );
      }
      const p = live.profile;
      resolvedMembers[i] = {
        scholarUserId: p.scholarUserId || entry.sid,
        name: p.name || entry.sid,
        designation: entry.designation || undefined,
        affiliation: p.affiliation || p.homeUniversity || '',
        avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(
          p.scholarUserId || entry.sid
        )}&name=${encodeURIComponent(p.name || entry.sid)}`,
        scholarUrl:
          p.scholarUrl ||
          `https://scholar.google.com/citations?user=${encodeURIComponent(entry.sid)}&hl=en`,
      };
    }

    const updatedDept = await getDepartmentStore().addFacultyMembersBatch(
      departmentId,
      sessionUser.uid,
      resolvedMembers
    );
    const dashboard = await buildLiveDepartmentDashboardPayload(updatedDept, {
      forceRefresh: false,
      skipDepartmentCache: true,
      viewerUid: sessionUser.uid,
    });
    res.status(201).json(dashboard);
  } catch (err) {
    sendDepartmentError(res, err);
  }
});

// Remove a faculty member from the Department (owner only) and immediately recompute dashboard
app.delete('/api/departments/:departmentId/faculty/:scholarUserId', async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: 'Please sign in to remove faculty members.' });
    return;
  }

  try {
    const departmentId = String(req.params.departmentId || '').trim();
    const scholarUserId = String(req.params.scholarUserId || '').trim();
    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);
    const updatedDept = await getDepartmentStore().removeFacultyMember(
      departmentId,
      sessionUser.uid,
      scholarUserId
    );
    const dashboard = await buildLiveDepartmentDashboardPayload(updatedDept, {
      forceRefresh: false,
      skipDepartmentCache: true,
      viewerUid: sessionUser.uid,
    });
    res.json(dashboard);
  } catch (err) {
    sendDepartmentError(res, err);
  }
});

// Reorder faculty sequence within a Department (owner only) without re-scraping Google Scholar
app.patch('/api/departments/:departmentId/faculty/order', async (req, res) => {
  const sessionUser = await verifySessionUserFromRequest(req);
  if (!sessionUser) {
    res.status(401).json({ error: 'Please sign in to reorder faculty members.' });
    return;
  }

  try {
    const departmentId = String(req.params.departmentId || '').trim();
    const rawIds = req.body?.orderedScholarUserIds;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      res.status(400).json({ error: 'orderedScholarUserIds array is required.' });
      return;
    }
    const orderedIds = rawIds.map((id: unknown) => String(id || '').trim()).filter(Boolean);

    const existingDept = await getDepartmentStore().getDepartment(departmentId);
    await syncDesignatedDepartmentOwnership(existingDept, sessionUser);
    const updatedDept = await getDepartmentStore().reorderFacultyMembers(
      departmentId,
      sessionUser.uid,
      orderedIds
    );

    const cachedMeta = dailyAnalysisCache.getDepartmentWithStatus(
      departmentId,
      null,
      updatedDept.ownerUid
    );
    if (cachedMeta?.data) {
      const orderMap = new Map(
        (updatedDept.faculty || []).map((f, idx) => [f.scholarUserId, f.sortOrder ?? idx])
      );
      const reorderedAnalytics = [...(cachedMeta.data.facultyAnalytics || [])]
        .map((f) => ({
          ...f,
          ...(orderMap.has(f.scholarUserId) ? { sortOrder: orderMap.get(f.scholarUserId) } : {}),
        }))
        .sort((a, b) => {
          const idxA = orderMap.get(a.scholarUserId) ?? Number.MAX_SAFE_INTEGER;
          const idxB = orderMap.get(b.scholarUserId) ?? Number.MAX_SAFE_INTEGER;
          return idxA - idxB;
        });

      const updatedPayload: DepartmentDashboardPayload = {
        ...cachedMeta.data,
        department: updatedDept,
        facultyAnalytics: reorderedAnalytics,
        isOwner: updatedDept.ownerUid === sessionUser.uid,
      };
      dailyAnalysisCache.setDepartment(
        departmentId,
        updatedPayload,
        cachedMeta.isStale ? Date.now() - 1 : cachedMeta.expiresAt
      );
      res.json(stripInlineAvatarsFromDepartmentPayload(updatedPayload));
      return;
    }

    const dashboard = await buildLiveDepartmentDashboardPayload(updatedDept, {
      forceRefresh: false,
      viewerUid: sessionUser.uid,
    });
    res.json(stripInlineAvatarsFromDepartmentPayload(dashboard));
  } catch (err) {
    sendDepartmentError(res, err);
  }
});

// Proxies the researcher's or co-author's authentic profile photo (with CORS headers for PDF & Canvas export)
app.get('/api/scholar/avatar', async (req, res) => {
  const userId = String(req.query.userId || '').trim();
  const orcidParam = normalizeOrcidId(String(req.query.orcid || '').trim()) || '';
  const uniParam = String(req.query.uni || '').trim();
  const rawName = String(req.query.name || '').trim();
  const fallbackName = rawName || 'Scholar';
  res.setHeader('Access-Control-Allow-Origin', '*');

  const nameKey = rawName && rawName.toLowerCase() !== 'scholar' ? rawName.toLowerCase() : '';
  const uniKey =
    uniParam && !/unlisted/i.test(uniParam) ? normalizeAsciiWords(uniParam) : '';
  const nameUniCacheKey = nameKey ? `name::${nameKey}${uniKey ? `::${uniKey}` : ''}` : '';

  const cacheAndSend = (entry: { contentType: string; buffer: Buffer }) => {
    const stamped = { ...entry, timestamp: Date.now() };
    if (userId) avatarBufferCache.set(userId, stamped);
    if (orcidParam) avatarBufferCache.set(`orcid::${orcidParam}`, stamped);
    if (nameUniCacheKey) avatarBufferCache.set(nameUniCacheKey, stamped);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Content-Type', entry.contentType);
    res.send(entry.buffer);
  };

  // 1. Check in-memory buffer cache using the most specific identifier present
  if (userId) {
    const cachedByUser = avatarBufferCache.get(userId);
    if (
      cachedByUser &&
      Date.now() - cachedByUser.timestamp < 24 * 60 * 60 * 1000
    ) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('Content-Type', cachedByUser.contentType);
      res.send(cachedByUser.buffer);
      return;
    }
  }
  if (orcidParam) {
    const cachedByOrcid = avatarBufferCache.get(`orcid::${orcidParam}`);
    if (
      cachedByOrcid &&
      Date.now() - cachedByOrcid.timestamp < 24 * 60 * 60 * 1000
    ) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('Content-Type', cachedByOrcid.contentType);
      res.send(cachedByOrcid.buffer);
      return;
    }
  }
  if (nameKey) {
    const cachedByName =
      (nameUniCacheKey ? avatarBufferCache.get(nameUniCacheKey) : undefined) ||
      avatarBufferCache.get(`name::${nameKey}`) ||
      avatarBufferCache.get(nameKey);
    if (
      cachedByName &&
      Date.now() - cachedByName.timestamp < 24 * 60 * 60 * 1000
    ) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('Content-Type', cachedByName.contentType);
      res.send(cachedByName.buffer);
      return;
    }

    if (!userId && !orcidParam) {
      const colMeta = lookupColleagueAvatarMeta(rawName);
      if (colMeta?.userId) {
        const cachedByColId = avatarBufferCache.get(colMeta.userId);
        if (cachedByColId) {
          if (nameUniCacheKey) avatarBufferCache.set(nameUniCacheKey, cachedByColId);
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.setHeader('Content-Type', cachedByColId.contentType);
          res.send(cachedByColId.buffer);
          return;
        }
      }
    }
  }

  // 2. Check if live dailyAnalysisCache / profileCache has a base64 avatarDataUrl for userId
  if (userId) {
    const lowerId = userId.toLowerCase();
    const cachedProf: ResearcherProfile | undefined =
      dailyAnalysisCache.getStaleProfile(userId)?.data?.profile ||
      profileCache.get(`${lowerId}::`)?.data?.profile;
    if (
      cachedProf?.avatarUrl &&
      cachedProf.avatarUrl.startsWith('data:image/')
    ) {
      const m = cachedProf.avatarUrl.match(/^data:(image\/[^;]+);base64,(.+)$/);
      if (m) {
        cacheAndSend({ contentType: m[1], buffer: Buffer.from(m[2], 'base64') });
        return;
      }
    }
  }

  // 3. Resolve verified Google Scholar userId from colleague graph or cached researchers/faculty
  let resolvedFallbackId = '';
  if (!userId && nameKey) {
    const colleagueMeta = lookupColleagueAvatarMeta(rawName);
    if (colleagueMeta?.userId) {
      resolvedFallbackId = colleagueMeta.userId;
    } else {
      for (const cachedEntry of dailyAnalysisCache.listFreshProfiles()) {
        const p = cachedEntry?.profile;
        if (p?.scholarUserId && p.name && isSameResearcherName(p.name, rawName)) {
          resolvedFallbackId = p.scholarUserId;
          registerScholarColleague(p.name, p.scholarUserId, true);
          break;
        }
      }
      if (!resolvedFallbackId) {
        const depts = await getDepartmentStore().listDepartments().catch(() => []);
        for (const dept of depts) {
          for (const fac of dept.faculty || []) {
            if (fac.scholarUserId && fac.name && isSameResearcherName(fac.name, rawName)) {
              resolvedFallbackId = fac.scholarUserId;
              registerScholarColleague(fac.name, fac.scholarUserId, true);
              break;
            }
          }
          if (resolvedFallbackId) break;
        }
      }
    }
  }
  const effectiveUserId = userId || resolvedFallbackId || '';

  // 4. Fetch custom photo from Google Scholar's static CDN via concurrency-controlled queue
  if (effectiveUserId) {
    const gsImg = await fetchScholarAvatarWithQueue(effectiveUserId);
    if (gsImg) {
      cacheAndSend(gsImg);
      return;
    }
    // 4a. If server image proxy couldn't download bytes yet, redirect to verified non-placeholder URL extracted from Scholar HTML so browser loads it directly
    const extractedMeta = scholarExtractedPhotoUrlsCache.get(effectiveUserId);
    if (
      extractedMeta &&
      !extractedMeta.isExplicitDefault &&
      extractedMeta.urls[0] &&
      !isDefaultScholarPlaceholderUrl(extractedMeta.urls[0])
    ) {
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.redirect(302, extractedMeta.urls[0]);
      return;
    }
  }

  // 4b. Multi-source co-author photo resolution: Wikidata P496/P1960/P18, ORCID institutional profile portrait, & affiliation-guided Scholar ID search
  if (orcidParam || nameKey) {
    const resolvedPhoto = await resolveCoAuthorPhotoBuffer({
      name: rawName,
      university: uniParam,
      orcid: orcidParam,
      skipScholarId: effectiveUserId,
    });
    if (resolvedPhoto) {
      if (resolvedPhoto.resolvedScholarId) {
        if (rawName) {
          registerScholarColleague(rawName, resolvedPhoto.resolvedScholarId, true);
        }
        avatarBufferCache.set(resolvedPhoto.resolvedScholarId, {
          contentType: resolvedPhoto.contentType,
          buffer: resolvedPhoto.buffer,
          timestamp: Date.now(),
        });
      }
      cacheAndSend(resolvedPhoto);
      return;
    }
  }

  // 5. Fallback academic monogram SVG avatar (never cached long-term in browser so transient network issues self-heal)
  const initials =
    stripAcademicHonorifics(fallbackName)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || '')
      .join('') || 'RS';

  const hash = fallbackName
    .split('')
    .reduce((acc, c) => acc + c.charCodeAt(0), 0);
  const palette = [
    ['#1e3a8a', '#2563eb'], // Blue
    ['#065f46', '#059669'], // Emerald
    ['#4c1d95', '#7c3aed'], // Purple
    ['#7c2d12', '#ea580c'], // Amber
    ['#831843', '#db2777'], // Rose
    ['#134e4a', '#0d9488'], // Teal
    ['#1e293b', '#475569'], // Slate
  ];
  const [stop1, stop2] = palette[hash % palette.length];

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    <defs>
      <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${stop1}"/>
        <stop offset="100%" stop-color="${stop2}"/>
      </linearGradient>
    </defs>
    <rect width="128" height="128" rx="64" fill="url(#g)"/>
    <text x="64" y="78" text-anchor="middle" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="44" font-weight="700" letter-spacing="1">${initials}</text>
  </svg>`;
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(svg);
});

// AI Generative Avatar Fitting Status & Metadata Endpoint
app.get('/api/scholar/avatar/ai-fit', async (req, res) => {
  const userId = String(req.query.userId || '').trim();
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'public, max-age=86400');

  const candidateUrls = [
    `https://scholar.googleusercontent.com/citations?view_op=medium_photo&user=${encodeURIComponent(userId)}&citpid=1`,
    `https://scholar.googleusercontent.com/citations?view_op=medium_photo&user=${encodeURIComponent(userId)}`,
  ];
  const results: any[] = [];
  for (const u of candidateUrls) {
    try {
      const resp = await fetch(u, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(5000),
      });
      results.push({ url: u, status: resp.status, contentType: resp.headers.get('content-type') });
    } catch (e: any) {
      results.push({ url: u, error: e.message || String(e) });
    }
  }

  const geminiKey =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_GENAI_API_KEY ||
    process.env.GOOGLE_API_KEY;

  res.json({
    supported: true,
    geminiEnabled: Boolean(geminiKey),
    facialIdentityProtected: true,
    expansionEngine:
      'Generative ambient outpainting + portrait safe-zone headroom centering',
    description:
      'Fits researcher portrait inside circular avatar without modifying facial identity or portrait pixels',
    userId,
    fetchTest: results,
  });
});

// Authenticated Firestore Bridge between Vercel Serverless and Google Cloud Scholar Node
let cachedBridgeToken: { token: string; expiresAt: number } | null = null;

async function getBridgeIdToken(): Promise<string | null> {
  if (cachedBridgeToken && Date.now() < cachedBridgeToken.expiresAt) {
    return cachedBridgeToken.token;
  }
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${firebaseAppletConfig.apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'worker-bridge@scholarlens.org',
          password: 'ScholarBridge#2026!Secure',
          returnSecureToken: true,
        }),
        signal: AbortSignal.timeout(3000),
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as any;
    if (data?.idToken) {
      cachedBridgeToken = {
        token: String(data.idToken),
        expiresAt: Date.now() + 45 * 60 * 1000,
      };
      return cachedBridgeToken.token;
    }
  } catch {
    // Ignore auth error
  }
  return null;
}

const FIRESTORE_DOC_BASE = `https://firestore.googleapis.com/v1/projects/${firebaseAppletConfig.projectId}/databases/${firebaseAppletConfig.firestoreDatabaseId}/documents`;

function sanitizeBridgeDocId(userId: string, queryName: string): string {
  const raw = (userId || queryName || 'default')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 96);
  return raw || 'default';
}

async function writeScholarBridgeDoc(
  docId: string,
  userId: string,
  queryName: string,
  status: 'pending' | 'ready' | 'error',
  payloadJson: string
): Promise<boolean> {
  const token = await getBridgeIdToken();
  if (!token) return false;
  try {
    const safePayload = payloadJson.length <= 850000 ? payloadJson : '';
    const finalStatus = status === 'ready' && !safePayload ? 'error' : status;
    const resp = await fetch(`${FIRESTORE_DOC_BASE}/scholarBridge/${docId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fields: {
          userId: { stringValue: (userId || docId).slice(0, 120) },
          queryName: { stringValue: (queryName || '').slice(0, 150) },
          status: { stringValue: finalStatus },
          payloadJson: { stringValue: safePayload },
          updatedAtMs: { integerValue: String(Date.now()) },
        },
      }),
      signal: AbortSignal.timeout(3500),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

async function readScholarBridgeDoc(docId: string): Promise<{
  status: string;
  payloadJson: string;
  updatedAtMs: number;
} | null> {
  const token = await getBridgeIdToken();
  if (!token) return null;
  try {
    const resp = await fetch(`${FIRESTORE_DOC_BASE}/scholarBridge/${docId}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2500),
    });
    if (!resp.ok) return null;
    const doc = (await resp.json()) as any;
    const fields = doc?.fields;
    if (!fields) return null;
    return {
      status: String(fields.status?.stringValue || ''),
      payloadJson: String(fields.payloadJson?.stringValue || ''),
      updatedAtMs: Number(fields.updatedAtMs?.integerValue || 0),
    };
  } catch {
    return null;
  }
}

async function resolveViaScholarBridge(
  userId: string,
  queryName: string
): Promise<{ profile: ResearcherProfile; source: string } | null> {
  const docId = sanitizeBridgeDocId(userId, queryName);
  const existing = await readScholarBridgeDoc(docId);
  if (
    existing &&
    existing.status === 'ready' &&
    existing.payloadJson &&
    Date.now() - existing.updatedAtMs < 24 * 60 * 60 * 1000
  ) {
    try {
      return JSON.parse(existing.payloadJson);
    } catch {
      // Re-request below
    }
  }

  const queued = await writeScholarBridgeDoc(
    docId,
    userId || docId,
    queryName,
    'pending',
    ''
  );
  if (!queued) return null;

  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise((r) => setTimeout(r, 360));
    const current = await readScholarBridgeDoc(docId);
    if (current?.status === 'ready' && current.payloadJson) {
      try {
        return JSON.parse(current.payloadJson);
      } catch {
        return null;
      }
    }
    if (current?.status === 'error') {
      return null;
    }
  }
  return null;
}

let isWorkerPolling = false;
function startScholarBridgeWorker() {
  if (process.env.VERCEL) return;
  setInterval(async () => {
    if (isWorkerPolling) return;
    isWorkerPolling = true;
    try {
      const token = await getBridgeIdToken();
      if (!token) return;
      const queryResp = await fetch(`${FIRESTORE_DOC_BASE}:runQuery`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'scholarBridge' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'status' },
                op: 'EQUAL',
                value: { stringValue: 'pending' },
              },
            },
            limit: 3,
          },
        }),
        signal: AbortSignal.timeout(3000),
      });
      if (!queryResp.ok) return;
      const rows = (await queryResp.json()) as any[];
      for (const row of rows) {
        const doc = row?.document;
        if (!doc?.name || !doc?.fields) continue;
        const docId = String(doc.name).split('/').pop() || '';
        const uId = String(doc.fields.userId?.stringValue || '');
        const qName = String(doc.fields.queryName?.stringValue || '');
        const built = await buildLiveResearcherProfile(uId, qName);
        if (built) {
          await writeScholarBridgeDoc(
            docId,
            uId,
            qName,
            'ready',
            JSON.stringify(built)
          );
        } else {
          await writeScholarBridgeDoc(docId, uId, qName, 'error', '');
        }
      }
    } catch {
      // Ignore worker cycle error
    } finally {
      isWorkerPolling = false;
    }
  }, 650);
}

// OpenAlex JSON relay endpoint
app.get('/api/scholar/openalex-proxy', async (req, res) => {
  const rawTargetUrl = String(req.query.url || '').trim();
  if (!rawTargetUrl.startsWith('https://api.openalex.org/')) {
    res.status(400).json({ error: 'Invalid OpenAlex URL' });
    return;
  }
  const cleanUrl = rawTargetUrl
    .replace(/([?&])(mailto|api_key)=[^&]+(&|$)/gi, (_m, p1, _k, p3) =>
      p3 === '&' ? p1 : ''
    )
    .replace(/[?&]$/, '');
  const apiKey = process.env.OPENALEX_API_KEY?.trim();
  const targetUrl = apiKey
    ? `${cleanUrl}${
        cleanUrl.includes('?') ? '&' : '?'
      }api_key=${encodeURIComponent(apiKey)}`
    : cleanUrl;
  try {
    const oaRes = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'ScholarLens/2.0',
      },
      signal: AbortSignal.timeout(6500),
    });
    const text = await oaRes.text();
    res.status(oaRes.status).type('application/json').send(text);
  } catch {
    res.status(502).json({ error: 'OpenAlex relay timeout' });
  }
});

// Live Google Scholar + Official Sources Analyzer Endpoint (24-hour daily cache)
app.get('/api/scholar/analyze', async (req, res) => {
  const userId = String(req.query.userId || '').trim();
  const queryName = String(req.query.queryName || '').trim();
  const forceRefresh = req.query.refresh === '1';

  if (!userId && !queryName) {
    res
      .status(400)
      .json({ error: 'Paste a Google Scholar profile link or researcher name.' });
    return;
  }

  const cacheKey = `${userId.toLowerCase()}::${queryName.toLowerCase()}`;
  if (!forceRefresh) {
    const dailyCached = dailyAnalysisCache.getProfile(userId, queryName);
    if (dailyCached && dailyCached.data.source === 'google-scholar-official') {
      res.setHeader('X-ScholarLens-Cache', 'HIT');
      res.setHeader('X-Cache-Expires-At', String(dailyCached.expiresAt));
      res.json(dailyCached.data);
      return;
    }
    const memCached = profileCache.get(cacheKey);
    if (
      memCached &&
      memCached.data.source === 'google-scholar-official' &&
      Date.now() - memCached.timestamp < PROFILE_FRESH_TTL_MS
    ) {
      res.setHeader('X-ScholarLens-Cache', 'HIT');
      res.setHeader(
        'X-Cache-Expires-At',
        String(memCached.timestamp + PROFILE_FRESH_TTL_MS)
      );
      res.json(memCached.data);
      return;
    }
  }

  try {
    const hasRealUserId =
      isValidScholarId(userId) && !isDerivedNameSlug(userId, queryName);
    const resolvedId = hasRealUserId
      ? userId
      : queryName
      ? (await resolveGoogleScholarIdByName(queryName)) || ''
      : userId;

    if (!forceRefresh && resolvedId) {
      const resolvedCached = dailyAnalysisCache.getProfile(resolvedId, queryName);
      if (resolvedCached && resolvedCached.data.source === 'google-scholar-official') {
        dailyAnalysisCache.setProfile(resolvedCached.data, {
          requestedUserId: userId || resolvedId,
          queryName,
        });
        res.setHeader('X-ScholarLens-Cache', 'HIT');
        res.setHeader('X-Cache-Expires-At', String(resolvedCached.expiresAt));
        res.json(resolvedCached.data);
        return;
      }
    }

    const inflightKey = `${(resolvedId || userId).toLowerCase()}::${queryName.toLowerCase()}:${
      forceRefresh ? 'refresh' : 'normal'
    }`;
    const isDirectScholarIdLookup = isValidScholarId(resolvedId || userId);
    const scholarOutcome: { status: ScholarPageFetchStatus; retryAfterSeconds?: number } = {
      status: 'error',
    };
    let analysisPromise = inFlightProfileResolves.get(inflightKey);
    if (!analysisPromise) {
      analysisPromise = (async () => {
        try {
          // Only stop strictly on genuine 404s; during temporary Google Scholar 429s, prefer a verified
          // cached Google Scholar snapshot first, then allow official OpenAlex/ORCID fallback (never cached for 24h).
          const isRateLimitedLookup =
            scholarDirectController.isBlocked() && !hasAnyScholarApiProvider();
          let built: { profile: ResearcherProfile; source: string } | null = null;
          let usedStaleFallback = false;
          const lookupId = resolvedId || userId;
          const lookupIdLower = lookupId.trim().toLowerCase();
          if (isRateLimitedLookup && isValidScholarId(lookupId)) {
            const staleEntry = dailyAnalysisCache.getStaleProfile(lookupId, queryName);
            if (
              staleEntry?.data?.source === 'google-scholar-official' &&
              staleEntry.data.profile?.publications?.length > 0 &&
              (!queryName ||
                isSameResearcherName(staleEntry.data.profile.name, queryName))
            ) {
              built = staleEntry.data;
              usedStaleFallback = true;
              scholarOutcome.status = 'rate_limited';
            } else {
              const memFb = inMemoryFallbackProfiles.get(lookupIdLower);
              if (
                memFb &&
                Date.now() - memFb.timestamp < IN_MEMORY_FALLBACK_TTL_MS &&
                memFb.data.profile?.publications?.length > 0 &&
                (!queryName ||
                  isSameResearcherName(memFb.data.profile.name, queryName))
              ) {
                built = memFb.data;
                usedStaleFallback = true;
                scholarOutcome.status = 'rate_limited';
              }
            }
          }
          if (!built) {
            built = await buildLiveResearcherProfile(resolvedId, queryName, {
              strictScholarForId: isDirectScholarIdLookup,
              onScholarStatus: (status, retryAfter) => {
                scholarOutcome.status = status;
                scholarOutcome.retryAfterSeconds = retryAfter;
              },
            });
          }
          if (
            (!built || built.source !== 'google-scholar-official') &&
            isValidScholarId(lookupId) &&
            scholarOutcome.status !== 'not_found'
          ) {
            const staleEntry = dailyAnalysisCache.getStaleProfile(lookupId, queryName);
            if (
              staleEntry?.data?.source === 'google-scholar-official' &&
              staleEntry.data.profile?.publications?.length > 0 &&
              (!queryName ||
                isSameResearcherName(staleEntry.data.profile.name, queryName))
            ) {
              built = staleEntry.data;
              usedStaleFallback = true;
            }
          }
          if (!built) return null;
          built.profile.publications = enrichAndPrewarmProfileCoAuthors(
            built.profile.publications || []
          );
          const isFreshOfficial =
            !usedStaleFallback && built.source === 'google-scholar-official';
          if (isFreshOfficial) {
            dailyAnalysisCache.setProfile(built, {
              requestedUserId: userId || resolvedId,
              queryName,
            });
            const digest = buildWorksDigestFromProfile(built.profile);
            if (digest) {
              void getSocialStore().recordResearcherWorksDigest(digest).catch(() => {});
            }
            profileCache.set(cacheKey, {
              timestamp: Date.now(),
              data: built,
            });
            if (built.profile.scholarUserId) {
              const canonLower = built.profile.scholarUserId.toLowerCase();
              profileCache.set(`${canonLower}::`, {
                timestamp: Date.now(),
                data: built,
              });
              inMemoryFallbackProfiles.delete(canonLower);
            }
            if (lookupIdLower) {
              inMemoryFallbackProfiles.delete(lookupIdLower);
            }
          } else if ((built.profile.publications || []).length > 0) {
            const fbKey = (built.profile.scholarUserId || lookupId).trim().toLowerCase();
            if (fbKey) {
              inMemoryFallbackProfiles.set(fbKey, {
                timestamp: Date.now(),
                data: built,
              });
            }
          }
          return { ...built, usedStaleFallback: !isFreshOfficial };
        } finally {
          inFlightProfileResolves.delete(inflightKey);
        }
      })();
      inFlightProfileResolves.set(inflightKey, analysisPromise);
    }

    const finalResult = await analysisPromise;
    if (!finalResult) {
      if (scholarOutcome.status === 'rate_limited' || scholarDirectController.isBlocked()) {
        const blockedUntil = scholarDirectController.getBlockedUntil();
        const retryAfter =
          scholarOutcome.retryAfterSeconds ||
          (blockedUntil > Date.now()
            ? Math.max(10, Math.ceil((blockedUntil - Date.now()) / 1000))
            : 30);
        res.setHeader('Retry-After', String(retryAfter));
        res.status(503).json({
          error:
            'Google Scholar is temporarily rate-limiting requests right now. Please try again in a moment.',
          code: 'SCHOLAR_RATE_LIMITED',
          retryAfterSeconds: retryAfter,
        });
        return;
      }
      if (scholarOutcome.status === 'not_found') {
        res.status(404).json({
          error: 'No public Google Scholar profile was found for that ID.',
          code: 'SCHOLAR_NOT_FOUND',
        });
        return;
      }
      res.status(404).json({
        error:
          'Could not find public publications for that Google Scholar profile.',
      });
      return;
    }

    const isStaleOrFallback =
      Boolean(finalResult.usedStaleFallback) ||
      finalResult.source !== 'google-scholar-official';
    const storedProfileMeta = !isStaleOrFallback
      ? dailyAnalysisCache.getProfile(
          finalResult.profile.scholarUserId || resolvedId || userId,
          queryName
        )
      : null;
    res.setHeader('X-ScholarLens-Cache', isStaleOrFallback ? 'STALE' : 'MISS');
    res.setHeader(
      'X-Cache-Expires-At',
      String(
        isStaleOrFallback
          ? Date.now() + 2 * 60 * 1000
          : storedProfileMeta?.expiresAt || Date.now() + DAILY_CACHE_TTL_MS
      )
    );
    res.json({
      ...finalResult,
      profile: {
        ...finalResult.profile,
        publications: (finalResult.profile.publications || []).map((pub) => ({
          ...pub,
          ...(pub.authorAffiliation
            ? {
                authorAffiliation: (() => {
                  const av = pub.authorAffiliation!.avatarUrl;
                  if (typeof av === 'string' && av.startsWith('data:')) {
                    const { avatarUrl: _old, ...rest } = pub.authorAffiliation!;
                    const sid = pub.authorAffiliation!.scholarUserId;
                    return sid
                      ? {
                          ...rest,
                          avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(sid)}&name=${encodeURIComponent(pub.authorAffiliation!.name || '')}`,
                        }
                      : rest;
                  }
                  return pub.authorAffiliation!;
                })(),
              }
            : {}),
          coAuthors: (pub.coAuthors || []).map((ca) => {
            if (typeof ca.avatarUrl === 'string' && ca.avatarUrl.startsWith('data:')) {
              const { avatarUrl: _old, ...rest } = ca;
              return ca.scholarUserId
                ? {
                    ...rest,
                    avatarUrl: `/api/scholar/avatar?userId=${encodeURIComponent(ca.scholarUserId)}&name=${encodeURIComponent(ca.name || '')}`,
                  }
                : rest;
            }
            return ca;
          }),
        })),
      },
    });
  } catch {
    res
      .status(500)
      .json({ error: 'Failed to analyze Google Scholar profile.' });
  }
});

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;

  // Ensure unmatched /api/* requests always return JSON instead of SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  if (!process.env.VERCEL) {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`ScholarLens server running on http://localhost:${PORT}`);
      if (process.env.NODE_ENV !== 'test') {
        scheduleDailyRegisteredDepartmentsRefresh();
      }
    });
  }
}

if (!process.env.VERCEL && !process.env.SKIP_SERVER_LISTEN) {
  void startServer();
}

export default app;
