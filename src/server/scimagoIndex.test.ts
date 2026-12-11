import test from 'node:test';
import assert from 'node:assert/strict';
import { scimagoSjrIndex } from './scimagoIndex';
import { shouldExcludeNonPaperRecord } from './scholarAccuracyHelpers';
import { isSameResearcherName } from '../utils/scholarAnalytics';

test('scimagoSjrIndex loads full official SCImago SJR 2025 index and disambiguates homonyms by exact ISSN', () => {
  assert.ok(scimagoSjrIndex.size() > 40000, 'Expected > 40,000 official Scopus ISSNs');

  // MDPI Electronics (Switzerland) ISSN 2079-9292 -> Q2
  const mdpiElectronics = scimagoSjrIndex.lookup({
    venue: 'Electronics',
    issns: ['2079-9292'],
  });
  assert.equal(mdpiElectronics?.quartile, 'Q2');

  // Bosnian Electronics (Banja Luka) ISSN 1450-5843 -> Q4
  const bosnianElectronics = scimagoSjrIndex.lookup({
    venue: 'Electronics',
    issns: ['1450-5843'],
  });
  assert.equal(bosnianElectronics?.quartile, 'Q4');

  // Without ISSN, title-only lookup prefers international peer-reviewed MDPI Electronics
  const titleOnlyElectronics = scimagoSjrIndex.lookup({ venue: 'Electronics' });
  assert.equal(titleOnlyElectronics?.quartile, 'Q2');
});

test('scimagoSjrIndex resolves official SCImago SJR 2025 quartiles, geographic disambiguators, and ISO-4 abbreviations accurately', () => {
  assert.equal(scimagoSjrIndex.lookup({ venue: 'IEEE Access' })?.quartile, 'Q1');
  assert.equal(scimagoSjrIndex.lookup({ venue: 'Scientific Reports' })?.quartile, 'Q1');
  assert.equal(scimagoSjrIndex.lookup({ venue: 'Sustainability' })?.quartile, 'Q1');
  assert.equal(scimagoSjrIndex.lookup({ venue: 'Sensors' })?.quartile, 'Q1');
  assert.equal(scimagoSjrIndex.lookup({ venue: 'PLOS ONE' })?.quartile, 'Q1');
  assert.equal(scimagoSjrIndex.lookup({ venue: 'Materials' })?.quartile, 'Q2');
  assert.equal(scimagoSjrIndex.lookup({ venue: 'International Journal of Electronics' })?.quartile, 'Q3');
  assert.equal(scimagoSjrIndex.lookup({ venue: 'Development' })?.quartile, 'Q1');
  assert.equal(scimagoSjrIndex.lookup({ venue: 'Biomedical Materials' })?.quartile, 'Q2');
  assert.equal(scimagoSjrIndex.lookup({ venue: 'Nat. Commun.' })?.quartile, 'Q1');
  assert.equal(scimagoSjrIndex.lookup({ venue: 'IEEE Trans. Power Electron.' })?.quartile, 'Q1');
  assert.equal(scimagoSjrIndex.lookup({ venue: 'IEEE Transactions on Neural Networks' })?.quartile, 'Q1');

  // Non-Scopus / unindexed journals must strictly return undefined (Unranked)
  assert.equal(
    scimagoSjrIndex.lookup({ venue: 'GUB Journal of Science and Engineering' }),
    undefined
  );
  assert.equal(
    scimagoSjrIndex.lookup({ venue: 'International Journal of Computer Applications' }),
    undefined
  );
});

test('shouldExcludeNonPaperRecord preserves French titles/venues and truncated Google Scholar venues', () => {
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Apprentissage profond dans les reseaux electriques',
      venue: 'Revue des sciences dans le genie electrique',
      citations: 12,
      year: 2022,
      fromGoogleScholar: true,
    }),
    false
  );

  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Deep learning fault detection in wind turbines',
      venue: '2023 IEEE International Conference on Power Electronics, Smart Grid, and ...',
      citations: 8,
      year: 2023,
      fromGoogleScholar: true,
    }),
    false
  );
});

test('isSameResearcherName does not falsely merge distinct co-authors sharing a common prefix initial and surname', () => {
  assert.equal(isSameResearcherName('F Blaabjerg', 'Frede Blaabjerg'), true);
  assert.equal(isSameResearcherName('M. R. Amin', 'Md. Ruhul Amin'), true);
  assert.equal(isSameResearcherName('M. Hasan', 'Md. Arif Hasan'), false);
  assert.equal(isSameResearcherName('M. K. Amin', 'Md. Ruhul Amin'), false);
});
