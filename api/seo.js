const SITE_URL = 'https://scholarlens-analytics.vercel.app';
const REPO_URL = 'https://github.com/Joynal3371/ScholarLens';

const PAGES = {
  '/': `# ScholarLens Analytics

> Free web-based bibliometric analytics platform for analyzing Google Scholar researcher profiles and university academic departments with SCImago SJR Q1–Q4 journal quartile breakdowns, interactive citation-range filtering, a 3D round-world collaboration globe, co-author and institutional registries, and downloadable PDF dossiers.

Canonical URL: ${SITE_URL}/
Brand disambiguation: **ScholarLens Analytics** (\`scholarlens-analytics.vercel.app\`) is a live web platform for Google Scholar profile analytics, SCImago Q1–Q4 journal classification, 3D collaboration mapping, and academic department faculty aggregation. It is distinct from the 2017 academic NLP paper named "ScholarLens" and from browser extensions such as "GScholarLENS".

## When to Use ScholarLens Analytics

- Analyze a **Google Scholar profile URL or User ID** beyond basic h-index and citation counts.
- Classify publications into **SCImago SJR Q1, Q2, Q3, and Q4 journal quartiles**, Conference proceedings, and Other/non-indexed venues.
- Filter publications by **citation range**, quartile, document type, university, co-author, or country.
- Visualize **international research collaborations** on an interactive **3D orthographic globe** and flat world map linking partner universities and countries.
- Browse complete directories of **co-authors, universities, countries, and high-impact publishing journals**.
- Aggregate **university department faculty research metrics** with deduplicated publication counts and collaborative leaderboards.
- Export **publication-grade PDF bibliometric dossiers** and PNG analytics charts.

## Direct URLs

- Homepage (paste any Google Scholar URL or User ID): ${SITE_URL}/
- Researcher Profile: \`${SITE_URL}/?user=<GOOGLE_SCHOLAR_USER_ID>\`
- View Tabs: \`&page=overview|charts|map|publications|directories|departments\`
- Department Dashboard: \`${SITE_URL}/?dept=<DEPARTMENT_ID>\`

## Data Sources

- Google Scholar public researcher profiles
- SCImago Journal Rank (SJR) index (Q1–Q4 quartiles)
- OpenAlex author disambiguation & affiliations
- Crossref DOI metadata & author ordering
- Optional ORCID OAuth 1-to-1 identity verification

## Reference & Trust Pages

- [About ScholarLens Analytics](${SITE_URL}/about)
- [FAQ & User Guide](${SITE_URL}/faq)
- [Contact & Support](${SITE_URL}/contact)
- [Privacy & Security](${SITE_URL}/privacy)
- [llms.txt](${SITE_URL}/llms.txt)
- [llms-full.txt](${SITE_URL}/llms-full.txt)
- [Sitemap](${SITE_URL}/sitemap.xml)
- [GitHub Repository](${REPO_URL})
`,

  '/about': `# About ScholarLens Analytics

Canonical URL: ${SITE_URL}/about

ScholarLens Analytics transforms public Google Scholar profiles and university faculty rosters into structured SCImago Q1–Q4 journal analytics, global 3D collaboration maps, institutional registries, and downloadable PDF dossiers.

## Core Capabilities

- **SCImago Q1–Q4 Quartile Analytics**: Automatic Q1, Q2, Q3, Q4, Conference, and Other venue breakdowns plus year-over-year quartile composition charts.
- **Citation-Range & Portfolio Filtering**: Filter publications by citation count range, quartile, venue, university, co-author, and country.
- **3D Global Collaboration Globe**: Interactive orthographic 3D globe and flat world map built with D3-Geo and World Atlas topology.
- **Department & Faculty Aggregation**: Unified department dashboards with deduplicated co-authored publications and faculty reordering.
- **Institutional & Co-Author Registry**: Searchable directories of collaborators, universities, nations, and journals.
- **PDF Dossier & PNG Exports**: Downloadable PDF research dossiers and high-resolution PNG chart exports.

## Data Sources

- Google Scholar public profiles
- SCImago Journal Rank (SJR) index
- OpenAlex author disambiguation
- Crossref metadata
- Optional ORCID OAuth verification

## Brand Disambiguation

ScholarLens Analytics (\`scholarlens-analytics.vercel.app\`) is distinct from the 2017 semantic NLP paper named "ScholarLens" and from browser extensions such as "GScholarLENS".

## Links

- [Home](${SITE_URL}/)
- [FAQ & Guide](${SITE_URL}/faq)
- [Contact & Support](${SITE_URL}/contact)
- [Privacy & Security](${SITE_URL}/privacy)
- [llms.txt](${SITE_URL}/llms.txt)
`,

  '/faq': `# FAQ & User Guide — ScholarLens Analytics

Canonical URL: ${SITE_URL}/faq

## Quick Start

1. Copy a public Google Scholar profile URL (\`https://scholar.google.com/citations?user=USER_ID\`) or User ID.
2. Paste it into the search bar at ${SITE_URL}/ and click Search.
3. Switch between Executive Overview, Bibliometric Analytics, Global Collaboration Network (3D globe & flat map), Publication Portfolio, and Institutional & Co-Author Registry.
4. Export a PDF bibliometric dossier or PNG charts.

## Frequently Asked Questions

**What is ScholarLens Analytics?**
A free web platform for analyzing public Google Scholar profiles and university departments with SCImago Q1–Q4 journal breakdowns, citation-range filtering, a 3D collaboration globe, co-author/university/country/journal registries, and PDF reports.

**How are Q1–Q4 quartiles determined?**
Venues are matched against the embedded SCImago Journal Rank (SJR) index to classify journals into Q1, Q2, Q3, and Q4, separating conferences and other/non-indexed venues.

**Can it analyze an entire university department?**
Yes. Department Analytics aggregates multiple faculty Google Scholar profiles and deduplicates shared co-authored publications.

**Does it require an account?**
No account is required to analyze public Google Scholar profiles. Optional Google, email OTP, or ORCID sign-in unlocks profile claiming and department management.

## Links

- [Home](${SITE_URL}/)
- [About](${SITE_URL}/about)
- [Contact](${SITE_URL}/contact)
- [Privacy](${SITE_URL}/privacy)
- [llms.txt](${SITE_URL}/llms.txt)
`,

  '/contact': `# Contact & Support — ScholarLens Analytics

Canonical URL: ${SITE_URL}/contact

## Support Channels

- **Bug Reports & Feature Requests**: Open an issue on GitHub at ${REPO_URL}/issues.
- **Department Onboarding**: Create a verified department dashboard inside ${SITE_URL}/ or start an issue at ${REPO_URL} for assistance.

## Resources

- [Home](${SITE_URL}/)
- [About](${SITE_URL}/about)
- [FAQ & User Guide](${SITE_URL}/faq)
- [Privacy & Security](${SITE_URL}/privacy)
- [llms.txt](${SITE_URL}/llms.txt)
`,

  '/privacy': `# Privacy & Security Policy — ScholarLens Analytics

Canonical URL: ${SITE_URL}/privacy
Last Updated: 2026-12-29

- **Public Scholarly Data**: Analyzes publicly available Google Scholar metadata enriched with SCImago SJR quartiles, OpenAlex, and Crossref. Snapshots may be cached temporarily for responsiveness.
- **Optional Authentication**: Basic profile lookup does not require sign-in. Optional Google, email OTP, or ORCID OAuth sign-in stores only minimal identity fields with strict owner-only Firestore rules.
- **1-to-1 Bindings**: ORCID iD links and Google Scholar claims enforce 1-to-1 ownership invariants to prevent impersonation.
- **Security Controls**: HTTPS with HSTS, cryptographically signed session/OTP tokens, and strict Firestore field validation rules.
- **Data Sharing & Deletion**: Personal data is never sold. Signed-in users can delete their account via the application's account management endpoint.

## Links

- [Home](${SITE_URL}/)
- [About](${SITE_URL}/about)
- [FAQ](${SITE_URL}/faq)
- [Contact](${SITE_URL}/contact)
- [llms.txt](${SITE_URL}/llms.txt)
`,
};

function buildNotFoundMarkdown(requestedPath) {
  const safePath = String(requestedPath || '/').replace(/[\r\n<>]/g, '').slice(0, 200);
  return `# 404 Not Found — ScholarLens Analytics

The requested path \`${safePath}\` does not exist on ScholarLens Analytics.

## Where to Go Instead

- [Homepage (Google Scholar Analytics App)](${SITE_URL}/)
- [About ScholarLens Analytics](${SITE_URL}/about)
- [FAQ & User Guide](${SITE_URL}/faq)
- [Contact & Support](${SITE_URL}/contact)
- [Privacy & Security](${SITE_URL}/privacy)
- [AI Agent Summary (llms.txt)](${SITE_URL}/llms.txt)
- [Full AI Documentation (llms-full.txt)](${SITE_URL}/llms-full.txt)
- [XML Sitemap](${SITE_URL}/sitemap.xml)
`;
}

export default function handler(req, res) {
  const url = new URL(req.url || '/', SITE_URL);
  const mode = (url.searchParams.get('mode') || 'markdown').toLowerCase();
  const rawPath = url.searchParams.get('path') || '/';
  const normalizedPath =
    rawPath === '/' ? '/' : rawPath.replace(/\/+$/, '') || '/';

  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Vary', 'Accept');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (mode === 'notfound') {
    res.statusCode = 404;
    res.end(buildNotFoundMarkdown(rawPath));
    return;
  }

  const body = PAGES[normalizedPath];
  if (!body) {
    res.statusCode = 404;
    res.end(buildNotFoundMarkdown(rawPath));
    return;
  }

  res.statusCode = 200;
  res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=3600');
  res.end(body);
}
