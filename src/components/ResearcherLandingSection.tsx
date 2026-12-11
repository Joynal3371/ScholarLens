import React from 'react';
import { Search, AlertCircle, ArrowRight } from 'lucide-react';
import { PRESET_PROFILES } from '../utils/scholarPresets';

interface ResearcherLandingSectionProps {
  scholarUrlInput: string;
  onScholarUrlInputChange: (value: string) => void;
  isAnalyzing: boolean;
  urlError: string | null;
  onClearUrlError: () => void;
  onAnalyzeSubmit: (e: React.FormEvent) => void;
  onOpenResearcher: (name: string, scholarUserId: string) => void;
  ownScholarUserId?: string;
  ownScholarName?: string;
}

function CompactLoadingDots({ color = 'bg-white' }: { color?: string }) {
  return (
    <span
      role="status"
      aria-label="Loading profile"
      className="inline-flex items-center gap-0.5 shrink-0 select-none pointer-events-none"
    >
      <span
        className={`w-1 h-1 rounded-full ${color} animate-bounce`}
        style={{ animationDelay: '-0.32s', animationDuration: '0.8s' }}
      />
      <span
        className={`w-1 h-1 rounded-full ${color} animate-bounce`}
        style={{ animationDelay: '-0.16s', animationDuration: '0.8s' }}
      />
      <span
        className={`w-1 h-1 rounded-full ${color} animate-bounce`}
        style={{ animationDuration: '0.8s' }}
      />
    </span>
  );
}

export const ResearcherLandingSection: React.FC<
  ResearcherLandingSectionProps
> = ({
  scholarUrlInput,
  onScholarUrlInputChange,
  isAnalyzing,
  urlError,
  onClearUrlError,
  onAnalyzeSubmit,
  onOpenResearcher,
  ownScholarUserId,
  ownScholarName,
}) => {
  return (
    <section
      aria-label="Researcher Profile Search"
      className="w-full pt-[18vh] sm:pt-[22vh] pb-12 px-4"
    >
      <div className="w-full max-w-[580px] mx-auto">
        <div className="text-center mb-7">
          <h1 className="font-display text-2xl sm:text-[2rem] font-semibold text-[#0B1120] tracking-[-0.03em] leading-[1.2]">
            Researcher Analytics
          </h1>
          <p className="text-sm leading-5 text-slate-500 mt-2">
            Paste a Google Scholar profile URL or User ID.
          </p>
        </div>

        <form onSubmit={onAnalyzeSubmit} noValidate className="space-y-2.5">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-1.5 bg-white border border-[#D4DCE8] hover:border-[#B0BDCE] focus-within:border-[#0B1120] focus-within:ring-4 focus-within:ring-[#0B1120]/[0.06] rounded-2xl p-1.5 shadow-[0_2px_10px_-4px_rgba(11,17,32,0.06),0_12px_32px_-18px_rgba(11,17,32,0.1)] transition-all">
            <div className="relative flex-1">
              <label htmlFor="scholar-url-input-initial" className="sr-only">
                Google Scholar Profile Link or User ID
              </label>
              {isAnalyzing ? (
                <div className="absolute left-10 top-1/2 -translate-y-1/2 flex items-center gap-1.5 pointer-events-none select-none z-10">
                  <span className="text-xs sm:text-sm font-semibold text-[#0B1120]">
                    Loading
                  </span>
                  <CompactLoadingDots color="bg-[#0B1120]" />
                </div>
              ) : null}
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="scholar-url-input-initial"
                type="text"
                autoFocus
                disabled={isAnalyzing}
                value={isAnalyzing ? '' : scholarUrlInput}
                onChange={(e) => {
                  onScholarUrlInputChange(e.target.value);
                  if (urlError) onClearUrlError();
                }}
                placeholder={
                  isAnalyzing
                    ? ''
                    : 'https://scholar.google.com/citations?user=...'
                }
                aria-label="Google Scholar Profile Link or User ID"
                className={`w-full h-10 pl-10 pr-3.5 text-sm leading-5 bg-transparent rounded-xl text-[#0B1120] placeholder:text-slate-400 focus:outline-none disabled:opacity-60 ${
                  isAnalyzing ? 'text-transparent' : ''
                }`}
              />
            </div>

            <button
              type="submit"
              disabled={isAnalyzing}
              className="h-10 px-4 text-sm font-semibold text-white bg-[#0B1120] hover:bg-[#1E293B] rounded-xl transition-colors duration-150 whitespace-nowrap shrink-0 disabled:opacity-75 cursor-pointer flex items-center justify-center gap-1.5"
            >
              {isAnalyzing ? (
                <>
                  <CompactLoadingDots color="bg-white" />
                  <span>Loading</span>
                </>
              ) : (
                <>
                  <span>Analyze</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>

          {urlError && (
            <div
              role="alert"
              className="flex items-center gap-2 text-xs text-[#BE123C] bg-[#FFF1F2] border border-[#FECDD3] rounded-xl px-3.5 py-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-[#BE123C]" />
              <span>{urlError}</span>
            </div>
          )}
        </form>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 text-xs text-slate-400">
          {ownScholarUserId && (
            <>
              <button
                type="button"
                onClick={() =>
                  onOpenResearcher(
                    ownScholarName || ownScholarUserId,
                    ownScholarUserId
                  )
                }
                className="inline-flex items-center gap-1 font-medium text-[#0B1120] hover:text-[#1E3A8A] transition-colors cursor-pointer"
              >
                <span>My profile</span>
                <ArrowRight className="w-3 h-3" />
              </button>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
            </>
          )}

          <span>Examples:</span>
          {PRESET_PROFILES.map((profile, idx) => (
            <React.Fragment key={profile.id}>
              {idx > 0 && (
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
              )}
              <button
                type="button"
                onClick={() =>
                  onOpenResearcher(profile.name, profile.scholarUserId)
                }
                className="text-slate-500 hover:text-[#0B1120] transition-colors cursor-pointer"
              >
                {profile.name}
              </button>
            </React.Fragment>
          ))}
        </div>
      </div>
    </section>
  );
};
