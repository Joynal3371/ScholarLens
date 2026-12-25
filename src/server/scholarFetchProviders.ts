export type ScholarProviderFetchStatus =
  | 'ok'
  | 'not_found'
  | 'rate_limited'
  | 'error';

export interface ScholarHtmlProvider {
  id: 'scraperapi' | 'scrapingbee' | 'zenrows' | 'custom-proxy';
  buildUrl: (targetUrl: string) => string;
}

export interface ScholarProviderFetchResult {
  html: string | null;
  status: ScholarProviderFetchStatus;
  provider?: ScholarHtmlProvider['id'];
  retryAfterSeconds?: number;
}

const SCHOLAR_VALID_MARKERS = [
  'gsc_prf_in',
  'gsc_a_tr',
  'gs_ai_chpr',
  'gsc_uco_b',
  'gsc_1usr',
  'gsc_sa_ccl',
  'gs_ai_name',
];

export function isScholarChallengeDocument(html: string): boolean {
  if (!html) return false;
  const lower = html.toLowerCase();
  const hasValidShell =
    lower.includes('gsc_prf_in') ||
    lower.includes('gsc_1usr') ||
    lower.includes('gsc_sa_ccl');
  return (
    lower.includes('unusual traffic from your computer') ||
    lower.includes('/sorry/index') ||
    lower.includes('please show you&#39;re not a robot') ||
    lower.includes("please show you're not a robot") ||
    lower.includes('gs_captcha_c') ||
    lower.includes('g-recaptcha') ||
    (lower.includes('captcha') && !hasValidShell) ||
    (lower.includes('our systems have detected unusual traffic') && !hasValidShell)
  );
}

export function isValidScholarHtmlDocument(html: string): boolean {
  if (!html || isScholarChallengeDocument(html)) return false;
  return SCHOLAR_VALID_MARKERS.some((marker) => html.includes(marker));
}

export function buildCustomProxyUrl(template: string, targetUrl: string): string {
  const clean = String(template || '').trim();
  const encoded = encodeURIComponent(targetUrl);
  if (clean.includes('{URL}')) {
    return clean.replaceAll('{URL}', encoded);
  }
  if (clean.includes('{url}')) {
    return clean.replaceAll('{url}', encoded);
  }
  if (clean.endsWith('=') || clean.endsWith('/')) {
    return `${clean}${encoded}`;
  }
  const sep = clean.includes('?') ? '&' : '?';
  return `${clean}${sep}url=${encoded}`;
}

export function getConfiguredScholarHtmlProviders(
  env: Record<string, string | undefined> = process.env
): ScholarHtmlProvider[] {
  const providers: ScholarHtmlProvider[] = [];

  const customProxy = String(env.SCHOLAR_PROXY_URL || '').trim();
  if (customProxy && /^https?:\/\//i.test(customProxy)) {
    providers.push({
      id: 'custom-proxy',
      buildUrl: (targetUrl: string) => buildCustomProxyUrl(customProxy, targetUrl),
    });
  }

  const scraperApiKey = String(env.SCRAPERAPI_API_KEY || '').trim();
  if (scraperApiKey) {
    providers.push({
      id: 'scraperapi',
      buildUrl: (targetUrl: string) =>
        `https://api.scraperapi.com/?api_key=${encodeURIComponent(
          scraperApiKey
        )}&url=${encodeURIComponent(targetUrl)}`,
    });
  }

  const scrapingBeeKey = String(env.SCRAPINGBEE_API_KEY || '').trim();
  if (scrapingBeeKey) {
    providers.push({
      id: 'scrapingbee',
      buildUrl: (targetUrl: string) =>
        `https://app.scrapingbee.com/api/v1/?api_key=${encodeURIComponent(
          scrapingBeeKey
        )}&render_js=false&url=${encodeURIComponent(targetUrl)}`,
    });
  }

  const zenRowsKey = String(env.ZENROWS_API_KEY || '').trim();
  if (zenRowsKey) {
    providers.push({
      id: 'zenrows',
      buildUrl: (targetUrl: string) =>
        `https://api.zenrows.com/v1/?apikey=${encodeURIComponent(
          zenRowsKey
        )}&url=${encodeURIComponent(targetUrl)}`,
    });
  }

  return providers;
}

export function hasAnyHtmlProxyProvider(
  env: Record<string, string | undefined> = process.env
): boolean {
  return getConfiguredScholarHtmlProviders(env).length > 0;
}

export function hasAnyScholarApiProvider(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(String(env.SERPAPI_API_KEY || '').trim()) || hasAnyHtmlProxyProvider(env);
}

export async function fetchScholarHtmlViaProviders(
  targetUrl: string,
  options?: {
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  }
): Promise<ScholarProviderFetchResult> {
  const providers = getConfiguredScholarHtmlProviders(options?.env ?? process.env);
  if (providers.length === 0) {
    return { html: null, status: 'error' };
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 12000;
  let sawRateLimit = false;
  let lastRetryAfter: number | undefined;

  for (const provider of providers) {
    try {
      const resp = await fetchFn(provider.buildUrl(targetUrl), {
        headers: {
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (resp.status === 404) {
        return { html: null, status: 'not_found', provider: provider.id };
      }
      if (resp.status === 429 || resp.status === 503) {
        sawRateLimit = true;
        const retryHeader = Number(resp.headers.get('retry-after') || '');
        if (Number.isFinite(retryHeader) && retryHeader > 0) {
          lastRetryAfter = retryHeader;
        }
        continue;
      }
      if (!resp.ok) {
        continue;
      }

      const html = await resp.text();
      if (isScholarChallengeDocument(html)) {
        sawRateLimit = true;
        continue;
      }
      if (isValidScholarHtmlDocument(html)) {
        return { html, status: 'ok', provider: provider.id };
      }
    } catch {
      // Try next configured provider
    }
  }

  return {
    html: null,
    status: sawRateLimit ? 'rate_limited' : 'error',
    ...(lastRetryAfter ? { retryAfterSeconds: lastRetryAfter } : {}),
  };
}
