import fs from 'node:fs';
import path from 'node:path';
import {
  Publication,
  CoAuthorAffiliation,
  isSameResearcherName,
  isCompactInitialNameMatch,
} from '../utils/scholarAnalytics';

const CACHE_FILE = path.join(process.cwd(), 'src', 'data', 'authorOrderCache.json');
const OPENALEX_BATCH_SIZE = 40;
const BATCH_CONCURRENCY = 3;
const OPENALEX_TIMEOUT_MS = 7000;
const CROSSREF_TIMEOUT_MS = 5000;
const MAX_CROSSREF_FALLBACK_PER_CALL = 15;

export function normalizeDoiForOrderLookup(rawDoi?: string): string {
  const s = String(rawDoi || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)\]]+$/, '')
    .trim();
  return /^10\.\d{4,9}\/\S+$/i.test(s) ? s : '';
}

function isSameAuthorName(a: string, b: string): boolean {
  return isSameResearcherName(a, b) || isCompactInitialNameMatch(a, b);
}

function dedupeOrderedNames(names: string[]): string[] {
  const out: string[] = [];
  for (const raw of names) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    if (!out.some((existing) => isSameAuthorName(existing, clean))) {
      out.push(clean);
    }
  }
  return out;
}

class AuthorOrderResolver {
  private cache = new Map<string, string[]>();
  private missingCache = new Map<string, number>();
  private loaded = false;
  private persistTimer: NodeJS.Timeout | null = null;
  private readonly MISSING_TTL_MS = 24 * 60 * 60 * 1000;

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (fs.existsSync(CACHE_FILE)) {
        const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
        if (raw && typeof raw === 'object') {
          for (const [doi, arr] of Object.entries(raw)) {
            if (Array.isArray(arr) && arr.length > 0) {
              this.cache.set(doi.toLowerCase(), arr.map((x) => String(x)));
            }
          }
        }
      }
    } catch {
      // Corrupt cache file will be recreated cleanly on next persist
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, 1500);
    if (typeof this.persistTimer.unref === 'function') {
      this.persistTimer.unref();
    }
  }

  public persistNow(): void {
    try {
      const obj: Record<string, string[]> = {};
      for (const [k, v] of this.cache.entries()) {
        obj[k] = v;
      }
      const dir = path.dirname(CACHE_FILE);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${CACHE_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(obj));
      fs.renameSync(tmp, CACHE_FILE);
    } catch {
      // Non-fatal persistence error
    }
  }

  public getCachedOrders(): Map<string, string[]> {
    this.ensureLoaded();
    return this.cache;
  }

  public async resolveOrdersForDois(
    rawDois: string[],
    options?: { allowCrossrefFallback?: boolean }
  ): Promise<Map<string, string[]>> {
    this.ensureLoaded();
    const result = new Map<string, string[]>();
    const missing: string[] = [];
    const seen = new Set<string>();
    const now = Date.now();

    for (const raw of rawDois) {
      const doi = normalizeDoiForOrderLookup(raw);
      if (!doi || seen.has(doi)) continue;
      seen.add(doi);
      const cached = this.cache.get(doi);
      if (cached && cached.length > 0) {
        result.set(doi, cached);
        continue;
      }
      const missAt = this.missingCache.get(doi);
      if (missAt && now - missAt < this.MISSING_TTL_MS) {
        continue;
      }
      missing.push(doi);
    }

    if (missing.length === 0) {
      return result;
    }

    const chunks: string[][] = [];
    for (let i = 0; i < missing.length; i += OPENALEX_BATCH_SIZE) {
      chunks.push(missing.slice(i, i + OPENALEX_BATCH_SIZE));
    }

    let discoveredAny = false;

    const fetchOpenAlexBatch = async (batch: string[]) => {
      const filterVal = batch.map((d) => encodeURIComponent(d)).join('|');
      const url = `https://api.openalex.org/works?filter=doi:${filterVal}&select=doi,authorships&per-page=50&mailto=research@scholarlens.app`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), OPENALEX_TIMEOUT_MS);
      try {
        const res = await fetch(url, {
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'ScholarLens/1.0 (mailto:research@scholarlens.app)',
          },
        });
        if (!res.ok) return;
        const json: any = await res.json();
        const works: any[] = Array.isArray(json?.results) ? json.results : [];
        for (const w of works) {
          const doi = normalizeDoiForOrderLookup(w?.doi);
          if (!doi) continue;
          const authorships: any[] = Array.isArray(w?.authorships) ? w.authorships : [];
          const names = dedupeOrderedNames(
            authorships.map((a: any) => String(a?.author?.display_name || '').trim())
          );
          if (names.length > 0) {
            this.cache.set(doi, names);
            result.set(doi, names);
            this.missingCache.delete(doi);
            discoveredAny = true;
          }
        }
      } catch {
        // Ignore transient network/timeout failure; remaining DOIs stay eligible for retry
      } finally {
        clearTimeout(timer);
      }
    };

    for (let i = 0; i < chunks.length; i += BATCH_CONCURRENCY) {
      await Promise.allSettled(chunks.slice(i, i + BATCH_CONCURRENCY).map(fetchOpenAlexBatch));
    }

    // Optional Crossref fallback for any DOI not returned by OpenAlex
    const stillMissing = missing.filter((d) => !result.has(d));
    if (options?.allowCrossrefFallback !== false && stillMissing.length > 0) {
      const fallbackSlice = stillMissing.slice(0, MAX_CROSSREF_FALLBACK_PER_CALL);
      await Promise.allSettled(
        fallbackSlice.map(async (doi) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), CROSSREF_TIMEOUT_MS);
          try {
            const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}?mailto=research@scholarlens.app`;
            const res = await fetch(url, {
              signal: controller.signal,
              headers: {
                Accept: 'application/json',
                'User-Agent': 'ScholarLens/1.0 (mailto:research@scholarlens.app)',
              },
            });
            if (!res.ok) return;
            const json: any = await res.json();
            const rawAuthors: any[] = Array.isArray(json?.message?.author)
              ? json.message.author
              : [];
            const names = dedupeOrderedNames(
              rawAuthors.map((a: any) => {
                const given = String(a?.given || '').trim();
                const family = String(a?.family || '').trim();
                return `${given} ${family}`.trim() || String(a?.name || '').trim();
              })
            );
            if (names.length > 0) {
              this.cache.set(doi, names);
              result.set(doi, names);
              this.missingCache.delete(doi);
              discoveredAny = true;
            } else {
              this.missingCache.set(doi, Date.now());
            }
          } catch {
            // Transient timeout; do not poison cache
          } finally {
            clearTimeout(timer);
          }
        })
      );
    }

    if (discoveredAny) {
      this.schedulePersist();
    }
    return result;
  }
}

export const authorOrderResolver = new AuthorOrderResolver();

export function applyAuthorOrderToPublication(
  pub: Publication,
  ownerName: string,
  order: string[]
): Publication {
  if (!order || order.length === 0) return pub;
  const selfIdx = order.findIndex((nm) => isSameAuthorName(nm, ownerName));
  const getRank = (ca: CoAuthorAffiliation): number => {
    const idx = order.findIndex((nm) => isSameAuthorName(ca.name, nm));
    return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
  };
  const reorderedCoAuthors = (pub.coAuthors || [])
    .map((ca, origIdx) => ({ ca, origIdx, rank: getRank(ca) }))
    .sort((a, b) => a.rank - b.rank || a.origIdx - b.origIdx)
    .map((x) => x.ca);

  return {
    ...pub,
    ...(selfIdx >= 0 ? { authorPosition: selfIdx } : {}),
    ...(selfIdx === 0 ? { authorshipRole: 'First Author' as const } : {}),
    coAuthors: reorderedCoAuthors,
  };
}
