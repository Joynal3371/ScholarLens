import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCustomProxyUrl,
  fetchScholarHtmlViaProviders,
  getConfiguredScholarHtmlProviders,
  hasAnyScholarApiProvider,
  isValidScholarHtmlDocument,
} from './scholarFetchProviders';

const SAMPLE_VALID_HTML =
  '<html><body><div id="gsc_prf_in">Jane Doe</div><table><tr class="gsc_a_tr"></tr></table></body></html>';
const SAMPLE_CAPTCHA_HTML =
  '<html><body>Our systems have detected unusual traffic from your computer network.</body></html>';

test('scholarFetchProviders detects configured providers and builds encoded URLs properly', () => {
  assert.equal(hasAnyScholarApiProvider({}), false);
  assert.equal(hasAnyScholarApiProvider({ SERPAPI_API_KEY: 'serp-123' }), true);

  const providers = getConfiguredScholarHtmlProviders({
    SCHOLAR_PROXY_URL: 'https://proxy.example.com/fetch?target={URL}',
    SCRAPERAPI_API_KEY: 'sa-key',
    SCRAPINGBEE_API_KEY: 'sb-key',
    ZENROWS_API_KEY: 'zr-key',
  });
  assert.deepEqual(
    providers.map((p) => p.id),
    ['custom-proxy', 'scraperapi', 'scrapingbee', 'zenrows']
  );

  const target = 'https://scholar.google.com/citations?user=tJ_PrzgAAAAJ&hl=en';
  assert.equal(
    providers[0].buildUrl(target),
    `https://proxy.example.com/fetch?target=${encodeURIComponent(target)}`
  );
  assert.ok(providers[1].buildUrl(target).includes('api_key=sa-key'));
  assert.ok(providers[2].buildUrl(target).includes('api_key=sb-key'));
  assert.ok(providers[3].buildUrl(target).includes('apikey=zr-key'));

  assert.equal(
    buildCustomProxyUrl('https://worker.example.com', target),
    `https://worker.example.com?url=${encodeURIComponent(target)}`
  );
});

test('isValidScholarHtmlDocument accepts real Scholar HTML and rejects CAPTCHA challenge pages', () => {
  assert.equal(isValidScholarHtmlDocument(SAMPLE_VALID_HTML), true);
  assert.equal(
    isValidScholarHtmlDocument(
      '<html><body><div id="gsc_sa_ccl"><div class="gsc_1usr"><h3 class="gs_ai_name"><a href="/citations?user=xhR9KN8AAAAJ"><b>Magdalena</b> <b>Cerdá</b></a></h3></div></div></body></html>'
    ),
    true
  );
  assert.equal(isValidScholarHtmlDocument(SAMPLE_CAPTCHA_HTML), false);
  assert.equal(isValidScholarHtmlDocument('<html><body>Empty</body></html>'), false);
});

test('fetchScholarHtmlViaProviders fails over cleanly from rate-limited/challenge provider to healthy provider', async () => {
  const calls: string[] = [];
  const fakeFetch = (async (input: string | URL) => {
    const u = String(input);
    calls.push(u);
    if (u.includes('scraperapi.com')) {
      return new Response(SAMPLE_CAPTCHA_HTML, { status: 200 });
    }
    return new Response(SAMPLE_VALID_HTML, { status: 200 });
  }) as typeof fetch;

  const res = await fetchScholarHtmlViaProviders(
    'https://scholar.google.com/citations?user=tJ_PrzgAAAAJ&hl=en',
    {
      env: {
        SCRAPERAPI_API_KEY: 'sa',
        SCRAPINGBEE_API_KEY: 'sb',
      },
      fetchImpl: fakeFetch,
    }
  );
  assert.equal(res.status, 'ok');
  assert.equal(res.provider, 'scrapingbee');
  assert.equal(calls.length, 2);
});

test('fetchScholarHtmlViaProviders preserves genuine 404 status without wasting secondary provider credits', async () => {
  const calls: string[] = [];
  const fakeFetch = (async (input: string | URL) => {
    calls.push(String(input));
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  const res = await fetchScholarHtmlViaProviders(
    'https://scholar.google.com/citations?user=DOESNOTEXIST&hl=en',
    {
      env: {
        SCRAPERAPI_API_KEY: 'sa',
        SCRAPINGBEE_API_KEY: 'sb',
      },
      fetchImpl: fakeFetch,
    }
  );
  assert.equal(res.status, 'not_found');
  assert.equal(calls.length, 1);
});
