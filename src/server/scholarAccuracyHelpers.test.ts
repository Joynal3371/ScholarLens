import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseScholarCitationCount,
  foldLatinExtendedAccents,
  normalizeUnicodeTitleKey,
  inferCountryCodeFromEmailDomain,
  areInstitutionNamesEquivalent,
  scoreInstitutionCandidate,
  shouldExcludeNonPaperRecord,
  matchGsTitleToOpenAlexWork,
  detectFirstAuthorFromGsText,
} from './scholarAccuracyHelpers';
import { isSameResearcherNameMatch } from './openAlexDisambiguation';

test('parseScholarCitationCount parses comma-formatted and large Google Scholar citation counts accurately', () => {
  assert.equal(parseScholarCitationCount('0'), 0);
  assert.equal(parseScholarCitationCount('42'), 42);
  assert.equal(parseScholarCitationCount('1,234'), 1234);
  assert.equal(parseScholarCitationCount('264,512'), 264512);
  assert.equal(parseScholarCitationCount('12\u00A0345'), 12345);
  assert.equal(parseScholarCitationCount(''), 0);
  assert.equal(parseScholarCitationCount(undefined), 0);
});

test('inferCountryCodeFromEmailDomain extracts ISO country codes from global academic ccTLDs without false positives', () => {
  assert.equal(inferCountryCodeFromEmailDomain('seu.edu.bd'), 'BD');
  assert.equal(inferCountryCodeFromEmailDomain('ox.ac.uk'), 'GB');
  assert.equal(inferCountryCodeFromEmailDomain('uow.edu.au'), 'AU');
  assert.equal(inferCountryCodeFromEmailDomain('aau.dk'), 'DK');
  assert.equal(inferCountryCodeFromEmailDomain('ethz.ch'), 'CH');
  assert.equal(inferCountryCodeFromEmailDomain('tsinghua.edu.cn'), 'CN');
  assert.equal(inferCountryCodeFromEmailDomain('u-tokyo.ac.jp'), 'JP');
  assert.equal(inferCountryCodeFromEmailDomain('utoronto.ca'), 'CA');
  assert.equal(inferCountryCodeFromEmailDomain('mit.edu'), undefined);
  assert.equal(inferCountryCodeFromEmailDomain('scholar.google.com'), undefined);
  assert.equal(inferCountryCodeFromEmailDomain('startup.ai'), undefined);
  assert.equal(inferCountryCodeFromEmailDomain('example.io'), undefined);
});

test('areInstitutionNamesEquivalent handles spacing variants while rejecting different institutions with extra qualifiers', () => {
  assert.equal(
    areInstitutionNamesEquivalent('South East University', 'Southeast University'),
    true
  );
  assert.equal(
    areInstitutionNamesEquivalent('East-West University', 'East West University'),
    true
  );
  assert.equal(
    areInstitutionNamesEquivalent(
      'South East University',
      'South East European University'
    ),
    false
  );
  assert.equal(
    areInstitutionNamesEquivalent(
      'George Mason University',
      'Independent University, Bangladesh'
    ),
    false
  );
});

test('scoreInstitutionCandidate selects Southeast University (BD) over South East European University (MK) and China homonym', () => {
  const bdScore = scoreInstitutionCandidate({
    queryName: 'South East University',
    candidateName: 'Southeast University',
    candidateCountryCode: 'BD',
    countryHint: 'BD',
  });
  const mkScore = scoreInstitutionCandidate({
    queryName: 'South East University',
    candidateName: 'South East European University',
    candidateCountryCode: 'MK',
    countryHint: 'BD',
  });
  const cnScore = scoreInstitutionCandidate({
    queryName: 'South East University',
    candidateName: 'Southeast University',
    candidateCountryCode: 'CN',
    countryHint: 'BD',
  });

  assert.ok(bdScore.score > mkScore.score + 100);
  assert.ok(bdScore.score > cnScore.score + 100);
  assert.equal(bdScore.exactMatch, true);
  assert.equal(bdScore.countryMatches, true);
  assert.equal(mkScore.extraDistTokens >= 1, true);
});

test('shouldExcludeNonPaperRecord preserves legitimate real papers while filtering datasets, preprints, and garbage', () => {
  // Real papers that previously failed
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: '20 Years of Deep Learning in Medical Imaging',
      venue: 'Nature',
      citations: 150,
      year: 2024,
    }),
    false
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Deep Learning',
      venue: 'Nature, 2015',
      citations: 95000,
      year: 2015,
    }),
    false
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Word2Vec',
      venue: 'NeurIPS',
      citations: 50000,
      year: 2013,
    }),
    false
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Novel Microgrid Controller Design',
      venue: 'Universidad de Zaragoza Proceedings',
      citations: 12,
      year: 2023,
    }),
    false
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Brand New Peer Reviewed Study on Solar Grids',
      venue: '',
      citations: 0,
      year: 2026,
    }),
    false
  );

  // Genuine non-papers that must still be excluded
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Replication Data for Solar Grid Simulation',
      venue: 'Harvard Dataverse',
      citations: 0,
      year: 2023,
    }),
    true
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Preprint on Transformer Scaling',
      venue: 'arXiv preprint arXiv:2401.00001',
      citations: 5,
      year: 2024,
    }),
    true
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Unverified Broken Fragment',
      venue: '',
      citations: 0,
      year: 0,
    }),
    true
  );

  // Direct Google Scholar papers must NOT be dropped due to OpenAlex repository/preprint/report tags
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Generative adversarial nets',
      venue: 'Advances in neural information processing systems',
      workType: 'preprint',
      sourceType: 'repository',
      citations: 122942,
      year: 2014,
      fromGoogleScholar: true,
    }),
    false
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Neural machine translation by jointly learning to align and translate',
      venue: 'arXiv preprint arXiv:1409.0473',
      citations: 45620,
      year: 2014,
      fromGoogleScholar: true,
    }),
    false
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Learning internal representations by error-propagation',
      venue: 'Parallel Distributed Processing',
      workType: 'report',
      citations: 62808,
      year: 1986,
      fromGoogleScholar: true,
    }),
    false
  );
  // Datasets and patents must still be excluded even when fromGoogleScholar is true
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Dataset of Wind Turbine Vibrations',
      venue: 'Zenodo',
      citations: 2,
      year: 2024,
      fromGoogleScholar: true,
    }),
    true
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Method for optical signal encoding',
      venue: 'US Patent 10,123,456',
      citations: 14,
      year: 2021,
      fromGoogleScholar: true,
    }),
    true
  );
});

test('matchGsTitleToOpenAlexWork avoids false 24-character prefix collisions on distinct review papers', () => {
  const oaWorks = [
    {
      id: 'W1',
      title: 'A comprehensive review of deep learning for medical image segmentation',
    },
    {
      id: 'W2',
      title: 'A comprehensive review of photovoltaic inverter topologies for microgrids',
    },
  ];

  const matched = matchGsTitleToOpenAlexWork(
    'A comprehensive review of photovoltaic inverter topologies for microgrids',
    oaWorks
  );
  assert.equal(matched?.id, 'W2');

  const noMatch = matchGsTitleToOpenAlexWork(
    'A comprehensive review of quantum error correction codes in superconducting qubits',
    oaWorks
  );
  assert.equal(noMatch, null);

  // Distinct editions with the same short title in different years must not collide
  const sameTitleWorks = [
    { id: 'W-nature-2015', title: 'Deep learning', publication_year: 2015 },
    { id: 'W-book-2016', title: 'Deep learning', publication_year: 2016 },
  ];
  const used = new Set<string>();
  const m2015 = matchGsTitleToOpenAlexWork('Deep learning', sameTitleWorks, 2015, used);
  assert.equal(m2015?.id, 'W-nature-2015');
  used.add(m2015.id);
  const m2016 = matchGsTitleToOpenAlexWork('Deep learning', sameTitleWorks, 2016, used);
  assert.equal(m2016?.id, 'W-book-2016');
  // If 2016 book is not in OA list, 2016 GS entry must NOT steal the 2015 Nature record
  const noSteal = matchGsTitleToOpenAlexWork('Deep learning', [sameTitleWorks[0]], 2016);
  assert.equal(noSteal, null);
});

test('detectFirstAuthorFromGsText accurately recognizes initial-first Google Scholar author strings', () => {
  assert.equal(
    detectFirstAuthorFromGsText(
      'MR Amin, M Rahman, S Islam',
      'Md. Ruhul Amin',
      isSameResearcherNameMatch
    ),
    'First Author'
  );
  assert.equal(
    detectFirstAuthorFromGsText(
      'K He, X Zhang, S Ren, J Sun',
      'Kaiming He',
      isSameResearcherNameMatch
    ),
    'First Author'
  );
  assert.equal(
    detectFirstAuthorFromGsText(
      'A Krizhevsky, I Sutskever, GE Hinton',
      'Geoffrey Hinton',
      isSameResearcherNameMatch
    ),
    'Co-Author'
  );
});

test('shouldExcludeNonPaperRecord preserves peer-reviewed Data in Brief data articles', () => {
  const title =
    'A 25-year Landsat-derived environmental observation dataset for Narayanganj, Bangladesh, 2001–2025';
  assert.equal(
    shouldExcludeNonPaperRecord({
      title,
      venue: 'Data in Brief',
      workType: 'article',
      citations: 0,
      year: 2026,
      fromGoogleScholar: true,
    }),
    false
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title,
      venue: 'Data in Brief',
      workType: 'article',
      citations: 0,
      year: 2026,
      fromGoogleScholar: false,
    }),
    false
  );
});

test('shouldExcludeNonPaperRecord does not falsely match thesis/poster/patent inside words like synthesis or posterior', () => {
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Equivalence in answer set programming',
      venue: 'International Workshop on Logic-Based Program Synthesis and Transformation …',
      citations: 99,
      year: 2001,
      fromGoogleScholar: true,
    }),
    false
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Photosynthetic efficiency study',
      venue: 'Journal of Photosynthesis Research',
      citations: 12,
      year: 2020,
      fromGoogleScholar: true,
    }),
    false
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Bayesian posterior estimation',
      venue: 'Posterior Analysis Symposium',
      citations: 5,
      year: 2021,
      fromGoogleScholar: true,
    }),
    false
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'On Algorithms in Quantum Computing',
      venue: 'PhD Thesis, University of Waterloo, Canada',
      citations: 2,
      year: 2007,
      fromGoogleScholar: true,
    }),
    true
  );
  assert.equal(
    shouldExcludeNonPaperRecord({
      title: 'Neural network accelerator',
      venue: 'US Patent 10,123,456',
      citations: 4,
      year: 2019,
      fromGoogleScholar: true,
    }),
    true
  );
});

test('parseScholarCitationCount, foldLatinExtendedAccents, and normalizeUnicodeTitleKey support global formats and scripts', () => {
  assert.equal(parseScholarCitationCount('1.234'), 1234);
  assert.equal(parseScholarCitationCount('12.345.678'), 12345678);

  assert.equal(foldLatinExtendedAccents('Søren Østergaard'), 'Soren Ostergaard');
  assert.equal(foldLatinExtendedAccents('Łukasz Weiß Đinh Yılmaz'), 'Lukasz Weiss Dinh Yilmaz');

  // Distinct Chinese/Arabic/Cyrillic titles must keep unique Unicode keys rather than collapsing to empty strings
  assert.notEqual(normalizeUnicodeTitleKey('基于深度学习的医学图像分割'), '');
  assert.notEqual(
    normalizeUnicodeTitleKey('基于深度学习的医学图像分割'),
    normalizeUnicodeTitleKey('基于图神经网络的电力系统故障诊断')
  );
  assert.notEqual(
    normalizeUnicodeTitleKey('تحليل الشبكات الكهربائية'),
    normalizeUnicodeTitleKey('تعلم الآلة في الطب')
  );
  assert.notEqual(
    normalizeUnicodeTitleKey('Глубокое обучение в медицине'),
    normalizeUnicodeTitleKey('Квантовые вычисления и алгоритмы')
  );

  const cjkWorks = [
    { id: 'W-zh-1', title: '基于深度学习的医学图像分割综述', publication_year: 2023 },
    { id: 'W-zh-2', title: '基于图神经网络的电力系统故障诊断方法', publication_year: 2023 },
  ];
  assert.equal(
    matchGsTitleToOpenAlexWork('基于图神经网络的电力系统故障诊断方法', cjkWorks, 2023)?.id,
    'W-zh-2'
  );
});

test('scoreInstitutionCandidate prevents Medical Centre or Hospital sub-units from tying with parent university', () => {
  const parentUkm = scoreInstitutionCandidate({
    queryName: 'Universiti Kebangsaan Malaysia',
    candidateName: 'National University of Malaysia',
    candidateAliases: ['UKM', 'Universiti Kebangsaan Malaysia'],
    candidateCountryCode: 'MY',
    countryHint: 'MY',
  });
  const subMedicalCentre = scoreInstitutionCandidate({
    queryName: 'Universiti Kebangsaan Malaysia',
    candidateName: 'University Kebangsaan Malaysia Medical Centre',
    candidateCountryCode: 'MY',
    countryHint: 'MY',
  });

  assert.equal(parentUkm.exactMatch, true);
  assert.equal(subMedicalCentre.exactMatch, false);
  assert.ok(subMedicalCentre.extraDistTokens >= 2);
  assert.ok(parentUkm.score > subMedicalCentre.score + 80);
});



