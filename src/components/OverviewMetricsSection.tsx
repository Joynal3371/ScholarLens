import React, { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { ProfileStatistics, Quartile, PublicationType } from '../utils/scholarAnalytics';

interface OverviewMetricsSectionProps {
  stats: ProfileStatistics;
  universitiesCount: number;
  countriesCount: number;
  isDepartment: boolean;
  onFilterQuartile: (quartile: Quartile) => void;
  onFilterType: (type: PublicationType) => void;
}

interface DistributionTierItem {
  key: string;
  label: string;
  shortLabel: string;
  testId: string;
  percentage: number;
  count: number;
  color: string;
  hoverTextClass: string;
  onClick: () => void;
}

export const OverviewMetricsSection: React.FC<OverviewMetricsSectionProps> = ({
  stats,
  universitiesCount,
  countriesCount,
  isDepartment,
  onFilterQuartile,
  onFilterType,
}) => {
  const [hoveredTier, setHoveredTier] = useState<string | null>(null);

  const indexedJournalTotal =
    stats.portfolioDistribution.Q1.count +
    stats.portfolioDistribution.Q2.count +
    stats.portfolioDistribution.Q3.count +
    stats.portfolioDistribution.Q4.count;

  const tiers: DistributionTierItem[] = [
    {
      key: 'Q1',
      label: 'Q1 Journals',
      shortLabel: 'Q1',
      testId: 'kpi-q1-percentage',
      percentage: stats.portfolioDistribution.Q1.percentage,
      count: stats.portfolioDistribution.Q1.count,
      color: '#1D4ED8',
      hoverTextClass: 'group-hover:text-[#1D4ED8]',
      onClick: () => onFilterQuartile('Q1'),
    },
    {
      key: 'Q2',
      label: 'Q2 Journals',
      shortLabel: 'Q2',
      testId: 'kpi-q2-percentage',
      percentage: stats.portfolioDistribution.Q2.percentage,
      count: stats.portfolioDistribution.Q2.count,
      color: '#0D9488',
      hoverTextClass: 'group-hover:text-[#0F766E]',
      onClick: () => onFilterQuartile('Q2'),
    },
    {
      key: 'Q3',
      label: 'Q3 Journals',
      shortLabel: 'Q3',
      testId: 'kpi-q3-percentage',
      percentage: stats.portfolioDistribution.Q3.percentage,
      count: stats.portfolioDistribution.Q3.count,
      color: '#B45309',
      hoverTextClass: 'group-hover:text-[#B45309]',
      onClick: () => onFilterQuartile('Q3'),
    },
    {
      key: 'Q4',
      label: 'Q4 Journals',
      shortLabel: 'Q4',
      testId: 'kpi-q4-percentage',
      percentage: stats.portfolioDistribution.Q4.percentage,
      count: stats.portfolioDistribution.Q4.count,
      color: '#BE123C',
      hoverTextClass: 'group-hover:text-[#BE123C]',
      onClick: () => onFilterQuartile('Q4'),
    },
    {
      key: 'Conference',
      label: 'Conference',
      shortLabel: 'Conf.',
      testId: 'kpi-conference-percentage',
      percentage: stats.portfolioDistribution.Conference.percentage,
      count: stats.portfolioDistribution.Conference.count,
      color: '#4F46E5',
      hoverTextClass: 'group-hover:text-[#4338CA]',
      onClick: () => onFilterType('Conference'),
    },
    {
      key: 'Others',
      label: 'Others',
      shortLabel: 'Other',
      testId: 'kpi-others-percentage',
      percentage: stats.portfolioDistribution['Non-Indexed'].percentage,
      count: stats.portfolioDistribution['Non-Indexed'].count,
      color: '#94A3B8',
      hoverTextClass: 'group-hover:text-slate-700',
      onClick: () => onFilterQuartile('Unranked'),
    },
  ];

  const activeTierObj = hoveredTier
    ? tiers.find((t) => t.key === hoveredTier) || null
    : null;

  return (
    <div className="space-y-5">
      {/* Row 1: Editorial 4-Column Executive KPI Strip */}
      <section
        aria-label="Core Profile Metrics"
        className="surface-card rounded-2xl overflow-hidden grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 lg:divide-x divide-[#E8EDF5]"
      >
        {/* 1. Verified Publications */}
        <div className="px-6 py-5 sm:py-6 flex flex-col justify-between gap-4 hover:bg-[#FAFBFD] transition-colors duration-150">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-slate-500">
              Verified Publications
            </span>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              {indexedJournalTotal} JCR/SJR
            </span>
          </div>
          <div>
            <div
              data-testid="kpi-total-papers"
              className="font-display text-[2rem] sm:text-[2.2rem] font-semibold text-[#0B1120] tracking-[-0.035em] tabular-nums leading-none"
            >
              {stats.totalPapers.toLocaleString()}
            </div>
            <p className="text-[12px] text-slate-500 mt-2.5 leading-snug">
              {isDepartment
                ? 'Unique deduplicated department works'
                : 'Verified peer-reviewed corpus'}
            </p>
          </div>
        </div>

        {/* 2. Cumulative Citations */}
        <div className="px-6 py-5 sm:py-6 flex flex-col justify-between gap-4 hover:bg-[#FAFBFD] transition-colors duration-150">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-slate-500">
              Cumulative Citations
            </span>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              ~{stats.meanCitationsPerPaper}/paper
            </span>
          </div>
          <div>
            <div
              data-testid="kpi-total-citations"
              className="font-display text-[2rem] sm:text-[2.2rem] font-semibold text-[#0B1120] tracking-[-0.035em] tabular-nums leading-none"
            >
              {stats.totalCitations.toLocaleString()}
            </div>
            <p className="text-[12px] text-slate-500 mt-2.5 tabular-nums leading-snug">
              Mean {stats.meanCitationsPerPaper} citations per publication
            </p>
          </div>
        </div>

        {/* 3. Citation Indices (h-index & i10-index) */}
        <div className="px-6 py-5 sm:py-6 flex flex-col justify-between gap-4 hover:bg-[#FAFBFD] transition-colors duration-150">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-slate-500">
              Citation Indices
            </span>
            <span className="text-[11px] font-mono text-slate-400">
              h · i10
            </span>
          </div>
          <div>
            <div className="flex items-baseline gap-4 leading-none">
              <div className="flex items-baseline gap-1.5">
                <span className="font-display text-[2rem] sm:text-[2.2rem] font-semibold text-[#0B1120] tracking-[-0.035em] tabular-nums">
                  {stats.hIndex}
                </span>
                <span className="text-[11.5px] font-medium text-slate-400">
                  h-index
                </span>
              </div>
              <span
                aria-hidden="true"
                className="h-5 w-px bg-[#E2E8F0] self-center"
              />
              <div className="flex items-baseline gap-1.5">
                <span className="font-display text-[1.45rem] sm:text-[1.55rem] font-semibold text-slate-600 tracking-[-0.025em] tabular-nums">
                  {stats.i10Index}
                </span>
                <span className="text-[11.5px] font-medium text-slate-400">
                  i10
                </span>
              </div>
            </div>
            <p className="text-[12px] text-slate-500 mt-2.5 tabular-nums leading-snug">
              {stats.i10Index.toLocaleString()} papers with 10+ citations
            </p>
          </div>
        </div>

        {/* 4. Institutional Network */}
        <div className="px-6 py-5 sm:py-6 flex flex-col justify-between gap-4 hover:bg-[#FAFBFD] transition-colors duration-150">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-slate-500">
              Institutional Network
            </span>
            <span className="text-[11px] font-mono text-slate-400 tabular-nums">
              {countriesCount} {countriesCount === 1 ? 'nation' : 'nations'}
            </span>
          </div>
          <div>
            <div className="font-display text-[2rem] sm:text-[2.2rem] font-semibold text-[#0B1120] tracking-[-0.035em] tabular-nums leading-none">
              {universitiesCount.toLocaleString()}
            </div>
            <p className="text-[12px] text-slate-500 mt-2.5 tabular-nums leading-snug">
              Collaborating institutions worldwide
            </p>
          </div>
        </div>
      </section>

      {/* Row 2: Single-Elevation Journal Quartile & Indexing Distribution Ledger */}
      <section
        aria-label="Publication Indexing and Quartile Distribution"
        className="surface-card rounded-2xl overflow-hidden"
      >
        {/* Header + Interactive Proportional Composition Bar */}
        <div className="px-6 pt-5 pb-5 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <h2 className="font-display text-[15px] font-semibold text-[#0B1120] tracking-[-0.015em]">
                Journal Quartile &amp; Indexing Distribution
              </h2>
              <span className="text-[12px] text-slate-400 tabular-nums">
                {indexedJournalTotal} ranked journals ·{' '}
                {stats.portfolioDistribution.Conference.count} conference ·{' '}
                {stats.portfolioDistribution['Non-Indexed'].count} others
              </span>
            </div>
            <span className="text-[12px] text-slate-400 tabular-nums transition-opacity duration-150">
              {activeTierObj
                ? `${activeTierObj.label}: ${activeTierObj.percentage}% (${activeTierObj.count} ${
                    activeTierObj.count === 1 ? 'paper' : 'papers'
                  })`
                : 'Select any tier to filter publications'}
            </span>
          </div>

          {/* Interactive Proportional Segmented Composition Track */}
          <div
            aria-label="100% Portfolio Distribution Bar"
            className="h-3.5 w-full rounded-lg bg-[#F1F5F9] p-[2px] flex gap-[2px] overflow-hidden"
          >
            {tiers.map((tier) => {
              if (tier.percentage <= 0) return null;
              const isDimmed = hoveredTier !== null && hoveredTier !== tier.key;
              return (
                <button
                  key={`bar-${tier.key}`}
                  type="button"
                  onClick={tier.onClick}
                  onMouseEnter={() => setHoveredTier(tier.key)}
                  onMouseLeave={() => setHoveredTier(null)}
                  onFocus={() => setHoveredTier(tier.key)}
                  onBlur={() => setHoveredTier(null)}
                  style={{
                    width: `${tier.percentage}%`,
                    backgroundColor: tier.color,
                  }}
                  title={`${tier.label}: ${tier.percentage}% (${tier.count} papers)`}
                  aria-label={`Filter by ${tier.label}: ${tier.percentage}% (${tier.count} papers)`}
                  className={`h-full first:rounded-l-[6px] last:rounded-r-[6px] cursor-pointer transition-opacity duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 ${
                    isDimmed ? 'opacity-25' : 'opacity-100'
                  }`}
                />
              );
            })}
          </div>
        </div>

        {/* Seamless Hairline-Divided 6-Column Interactive Tier Ledger (No Nested Cards) */}
        <div className="border-t border-[#E8EDF5] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 lg:divide-x divide-[#E8EDF5]">
          {tiers.map((tier) => {
            const isHighlighted = hoveredTier === tier.key;
            const isDimmed = hoveredTier !== null && hoveredTier !== tier.key;
            return (
              <button
                key={tier.key}
                type="button"
                onClick={tier.onClick}
                onMouseEnter={() => setHoveredTier(tier.key)}
                onMouseLeave={() => setHoveredTier(null)}
                onFocus={() => setHoveredTier(tier.key)}
                onBlur={() => setHoveredTier(null)}
                className={`relative px-5 py-4 text-left cursor-pointer group transition-colors duration-150 ${
                  isHighlighted ? 'bg-[#F8FAFC]' : 'bg-white hover:bg-[#F8FAFC]'
                }`}
              >
                {/* Crisp Top Hover Accent Line */}
                <span
                  aria-hidden="true"
                  style={{ backgroundColor: tier.color }}
                  className={`pointer-events-none absolute top-0 inset-x-0 h-[2px] origin-left transition-transform duration-200 ${
                    isHighlighted
                      ? 'scale-x-100'
                      : 'scale-x-0 group-hover:scale-x-100'
                  }`}
                />

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      aria-hidden="true"
                      style={{ backgroundColor: tier.color }}
                      className="w-2.5 h-[3px] rounded-full shrink-0"
                    />
                    <span className="text-[12px] font-medium text-slate-600 group-hover:text-[#0B1120] truncate transition-colors">
                      {tier.label}
                    </span>
                  </div>
                  <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity shrink-0" />
                </div>

                <div
                  data-testid={tier.testId}
                  className={`mt-2.5 font-display text-[1.45rem] font-semibold tracking-[-0.025em] tabular-nums leading-none transition-colors ${
                    isDimmed
                      ? 'text-slate-400'
                      : `text-[#0B1120] ${tier.hoverTextClass}`
                  }`}
                >
                  {tier.percentage}%
                </div>

                <div className="mt-1.5 text-[11.5px] font-mono text-slate-400 tabular-nums">
                  {tier.count.toLocaleString()}{' '}
                  {tier.count === 1 ? 'paper' : 'papers'}
                </div>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
};
