import fs from 'fs';
import path from 'path';
import type { Quartile } from '../utils/scholarAnalytics';

export interface ScimagoJournalRecord {
  title: string;
  issns: string[];
  type: string; // 'journal' | 'book series' | 'trade journal' | 'conference and proceedings'
  quartile: Exclude<Quartile, 'Unranked'>;
  cites2yr: number;
  sjr: number;
  hIndex: number;
}

const COUNTRY_SUFFIX_REGEX =
  /\s*\((?:switzerland|united kingdom|uk|united states|usa|netherlands|the netherlands|germany|france|japan|china|india|singapore|brazil|italy|spain|canada|australia|south korea|korea|poland|russia|russian federation|iran|turkey|malaysia|indonesia|taiwan|sweden|norway|denmark|belgium|austria|czech republic|romania|greece|portugal|mexico|egypt|saudi arabia|pakistan|bangladesh|hong kong|new zealand|ireland|finland|hungary|ukraine|serbia|croatia|bulgaria|slovakia|slovenia|lithuania|estonia|latvia|south africa|nigeria|argentina|chile|colombia|peru|ecuador|cambridge|bristol|london|oxford|basingstoke|bingley|new york|moscow|basel|berlin|tokyo|beijing|paris|amsterdam|banja luka)\)\s*$/i;

// Authoritative canonical expansion for standard ISO-4 / IEEE / Nature / Elsevier abbreviations
const EXACT_ABBREVIATION_EXPANSIONS: Record<string, string> = {
  'nat commun': 'nature communications',
  'nat mach intell': 'nature machine intelligence',
  'nat biomed eng': 'nature biomedical engineering',
  'nat rev neurosci': 'nature reviews neuroscience',
  'nat methods': 'nature methods',
  'nat photonics': 'nature photonics',
  'nat energy': 'nature energy',
  'nat mater': 'nature materials',
  'nat electron': 'nature electronics',
  'sci rep': 'scientific reports',
  'sci adv': 'science advances',
  'proc natl acad sci': 'proceedings of the national academy of sciences of the united states of america',
  'proc natl acad sci u s a': 'proceedings of the national academy of sciences of the united states of america',
  'pnas': 'proceedings of the national academy of sciences of the united states of america',
  'proceedings of the national academy of sciences': 'proceedings of the national academy of sciences of the united states of america',
  'proc ieee': 'proceedings of the ieee',
  'ieee trans pattern anal mach intell': 'ieee transactions on pattern analysis and machine intelligence',
  'ieee trans neural netw': 'ieee transactions on neural networks and learning systems',
  'ieee transactions on neural networks': 'ieee transactions on neural networks and learning systems',
  'ieee trans neural netw learn syst': 'ieee transactions on neural networks and learning systems',
  'ieee trans image process': 'ieee transactions on image processing',
  'ieee trans signal process': 'ieee transactions on signal processing',
  'ieee trans power electron': 'ieee transactions on power electronics',
  'ieee trans ind electron': 'ieee transactions on industrial electronics',
  'ieee trans ind appl': 'ieee transactions on industry applications',
  'ieee trans smart grid': 'ieee transactions on smart grid',
  'ieee trans sustain energy': 'ieee transactions on sustainable energy',
  'ieee trans energy convers': 'ieee transactions on energy conversion',
  'ieee trans power syst': 'ieee transactions on power systems',
  'ieee trans power deliv': 'ieee transactions on power delivery',
  'ieee trans commun': 'ieee transactions on communications',
  'ieee trans wirel commun': 'ieee transactions on wireless communications',
  'ieee trans veh technol': 'ieee transactions on vehicular technology',
  'ieee trans geosci remote sens': 'ieee transactions on geoscience and remote sensing',
  'ieee trans med imaging': 'ieee transactions on medical imaging',
  'ieee trans biomed eng': 'ieee transactions on biomedical engineering',
  'ieee j biomed health inform': 'ieee journal of biomedical and health informatics',
  'ieee j emerg sel top power electron': 'ieee journal of emerging and selected topics in power electronics',
  'ieee internet things j': 'ieee internet of things journal',
  'ieee signal process mag': 'ieee signal processing magazine',
  'ieee signal process lett': 'ieee signal processing letters',
  'ieee commun surv tutor': 'ieee communications surveys and tutorials',
  'ieee commun mag': 'ieee communications magazine',
  'ieee trans audio speech lang process': 'ieee/acm transactions on audio speech and language processing',
  'ieee acm trans audio speech lang process': 'ieee/acm transactions on audio speech and language processing',
  'appl energy': 'applied energy',
  'renew energy': 'renewable energy',
  'renew sustain energy rev': 'renewable and sustainable energy reviews',
  'energy convers manag': 'energy conversion and management',
  'energy convers manag x': 'energy conversion and management x',
  'energy rep': 'energy reports',
  'j energy storage': 'journal of energy storage',
  'j clean prod': 'journal of cleaner production',
  'j hazard mater': 'journal of hazardous materials',
  'chem eng j': 'chemical engineering journal',
  'expert syst appl': 'expert systems with applications',
  'knowl based syst': 'knowledge based systems',
  'pattern recognit': 'pattern recognition',
  'pattern recognit lett': 'pattern recognition letters',
  'comput vis image underst': 'computer vision and image understanding',
  'int j comput vis': 'international journal of computer vision',
  'j mach learn res': 'journal of machine learning research',
  'front plant sci': 'frontiers in plant science',
  'int j pharm': 'international journal of pharmaceutics',
  'int j biol macromol': 'international journal of biological macromolecules',
  'int j hydrogen energy': 'international journal of hydrogen energy',
  'int j electr power energy syst': 'international journal of electrical power and energy systems',
  'sustain energy technol assess': 'sustainable energy technologies and assessments',
  'case stud therm eng': 'case studies in thermal engineering',
  'appl therm eng': 'applied thermal engineering',
  'compos part b eng': 'composites part b engineering',
  'compos sci technol': 'composites science and technology',
  'compos struct': 'composite structures',
  'mater des': 'materials and design',
  'adv mater': 'advanced materials',
  'acs appl mater interfaces': 'acs applied materials and interfaces',
  'bioresour technol': 'bioresource technology',
  'anal chem': 'analytical chemistry',
  'nucleic acids res': 'nucleic acids research',
  'commun acm': 'communications of the acm',
  'artif intell': 'artificial intelligence',
  'neural netw': 'neural networks',
  'neural comput': 'neural computation',
  'multimed tools appl': 'multimedia tools and applications',
  'iet gener transm distrib': 'iet generation transmission and distribution',
  'iet power electron': 'iet power electronics',
  'iet renew power gener': 'iet renewable power generation',
  'j renew sustain energy': 'journal of renewable and sustainable energy',
  'energy explor exploit': 'energy exploration and exploitation',
  'int j electron': 'international journal of electronics',
  'int j electron lett': 'international journal of electronics letters',
  'phys scr': 'physica scripta',
  'stat med': 'statistics in medicine',
  'biomed res int': 'biomed research international',
  'world electr veh j': 'world electric vehicle journal',
  'int j thermofluids': 'international journal of thermofluids',
  'data brief': 'data in brief',
  'results eng': 'results in engineering',
  'remote sens': 'remote sensing',
  'remote sens environ': 'remote sensing of environment',
};

export function normalizeJournalTitleKey(raw: string): string {
  const base = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&amp;/g, ' and ')
    .replace(/&/g, ' and ')
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return base;
}

export function normalizeIssn(raw: string): string {
  const clean = String(raw || '')
    .replace(/[^0-9Xx]/g, '')
    .toUpperCase();
  if (clean.length !== 8) return '';
  return `${clean.slice(0, 4)}-${clean.slice(4)}`;
}

class ScimagoSjrIndex {
  private loaded = false;
  private byIssn = new Map<string, ScimagoJournalRecord>();
  private byExactTitle = new Map<string, ScimagoJournalRecord>();
  private byCleanTitle = new Map<string, ScimagoJournalRecord>();

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;

    const candidatePaths = [
      path.resolve(process.cwd(), 'src/data/scimagoSjrIndex.tsv'),
      path.resolve(process.cwd(), 'data/scimagoSjrIndex.tsv'),
    ];
    let filePath = '';
    for (const p of candidatePaths) {
      if (fs.existsSync(p)) {
        filePath = p;
        break;
      }
    }
    if (!filePath) return;

    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        if (!line || line.startsWith('#')) continue;
        const parts = line.split('\t');
        if (parts.length < 4) continue;
        const title = parts[0].trim();
        const rawIssns = parts[1].trim();
        const type = (parts[2] || 'journal').trim().toLowerCase();
        const q = parts[3].trim().toUpperCase();
        if (q !== 'Q1' && q !== 'Q2' && q !== 'Q3' && q !== 'Q4') continue;
        const cites2yr = Number(parts[4]) || 0;
        const sjr = Number(parts[5]) || 0;
        const hIndex = Number(parts[6]) || 0;

        const issns = rawIssns
          ? rawIssns
              .split(',')
              .map(normalizeIssn)
              .filter(Boolean)
          : [];

        const rec: ScimagoJournalRecord = {
          title,
          issns,
          type,
          quartile: q,
          cites2yr,
          sjr,
          hIndex,
        };

        for (const issn of issns) {
          const prev = this.byIssn.get(issn);
          if (!prev || rec.hIndex > prev.hIndex) {
            this.byIssn.set(issn, rec);
          }
        }

        const exactKey = normalizeJournalTitleKey(title);
        if (exactKey) {
          const prev = this.byExactTitle.get(exactKey);
          if (!prev || rec.hIndex > prev.hIndex) {
            this.byExactTitle.set(exactKey, rec);
          }
        }

        // Also index stripped of country disambiguator (e.g. "Sustainability (Switzerland)" -> "sustainability")
        // and leading "the " so standard citations resolve to the highest-impact journal when homonyms exist.
        const strippedCountry = title.replace(COUNTRY_SUFFIX_REGEX, '').trim();
        const cleanVariants = new Set<string>();
        const k1 = normalizeJournalTitleKey(strippedCountry);
        if (k1) cleanVariants.add(k1);
        if (k1.startsWith('the ')) cleanVariants.add(k1.slice(4));
        if (exactKey.startsWith('the ')) cleanVariants.add(exactKey.slice(4));

        for (const variant of cleanVariants) {
          const prev = this.byCleanTitle.get(variant);
          // Prefer peer-reviewed 'journal' over 'book series' or 'trade journal', then higher hIndex/sjr
          const recScore = (rec.type === 'journal' ? 100000 : 0) + rec.hIndex * 10 + rec.sjr;
          const prevScore = prev
            ? (prev.type === 'journal' ? 100000 : 0) + prev.hIndex * 10 + prev.sjr
            : -1;
          if (!prev || recScore > prevScore) {
            this.byCleanTitle.set(variant, rec);
          }
        }
      }
    } catch {
      // Safe fallback if index file cannot be read
    }
  }

  public lookup(params: {
    venue?: string;
    issns?: (string | null | undefined)[];
  }): ScimagoJournalRecord | undefined {
    this.ensureLoaded();

    // 1. Exact ISSN match (100% unambiguous — eliminates all homonym collisions like MDPI Electronics vs Bosnian Electronics)
    if (Array.isArray(params.issns)) {
      for (const raw of params.issns) {
        if (!raw) continue;
        const norm = normalizeIssn(raw);
        if (norm && this.byIssn.has(norm)) {
          return this.byIssn.get(norm);
        }
      }
    }

    // 2. Exact normalized title match (including standard ISO-4 abbreviation expansion & country-stripped alias)
    const rawVenue = String(params.venue || '').trim();
    if (!rawVenue) return undefined;
    const key = normalizeJournalTitleKey(rawVenue);
    if (!key || key === 'academic venue' || key === 'unranked') return undefined;

    const expanded = EXACT_ABBREVIATION_EXPANSIONS[key] || key;

    // Prefer byCleanTitle when it matches a higher-hIndex international journal (e.g. "Electronics" -> "Electronics (Switzerland)")
    const exactHit = this.byExactTitle.get(expanded);
    const cleanHit =
      this.byCleanTitle.get(expanded) ||
      (expanded.startsWith('the ')
        ? this.byCleanTitle.get(expanded.slice(4))
        : undefined);

    if (exactHit && cleanHit) {
      // If cleanHit is a significantly larger international journal sharing the exact stripped name (e.g. MDPI Electronics h=130 vs Bosnian Electronics h=12), prefer cleanHit
      if (
        cleanHit !== exactHit &&
        cleanHit.type === 'journal' &&
        cleanHit.hIndex >= Math.max(exactHit.hIndex * 2, 40)
      ) {
        return cleanHit;
      }
      return exactHit;
    }

    return exactHit || cleanHit;
  }

  public size(): number {
    this.ensureLoaded();
    return this.byIssn.size;
  }
}

export const scimagoSjrIndex = new ScimagoSjrIndex();
