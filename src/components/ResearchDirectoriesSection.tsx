import React, { useState } from 'react';
import { Users, Building2, Globe2, BookOpen } from 'lucide-react';
import {
  CoAuthorSummary,
  UniversityCollaboration,
  CountryCollaboration,
  JournalSummary,
  ResearcherProfile,
} from '../utils/scholarAnalytics';
import type { DepartmentFacultyAnalytics } from '../utils/departmentAnalytics';

interface ResearchDirectoriesSectionProps {
  profile: ResearcherProfile;
  coAuthors: CoAuthorSummary[];
  universities: UniversityCollaboration[];
  countries: CountryCollaboration[];
  journals: JournalSummary[];
  isDepartment?: boolean;
  facultyAnalytics?: DepartmentFacultyAnalytics[];
  onFilterByCoAuthor: (name: string) => void;
  onFilterByUniversity: (universityId: string) => void;
  onFilterByCountry: (country: string) => void;
  onFilterByVenue: (venue: string) => void;
  onInspectUniversityOnGlobe: (universityId: string) => void;
  onSelectResearcher?: (name: string, scholarUserId?: string) => void;
}

type DirectoryTab = 'coauthors' | 'universities' | 'countries' | 'journals';

export const ResearchDirectoriesSection: React.FC<
  ResearchDirectoriesSectionProps
> = ({
  profile,
  coAuthors,
  universities,
  countries,
  journals,
  isDepartment = false,
  facultyAnalytics,
  onFilterByCoAuthor,
  onFilterByUniversity,
  onFilterByCountry,
  onFilterByVenue,
  onInspectUniversityOnGlobe,
  onSelectResearcher,
}) => {
  const [activeTab, setActiveTab] = useState<DirectoryTab>('coauthors');
  const [directorySearch, setDirectorySearch] = useState<string>('');

  const q = directorySearch.trim().toLowerCase();

  const facultyByScholarId = React.useMemo(() => {
    const map = new Map<string, DepartmentFacultyAnalytics>();
    for (const f of facultyAnalytics || []) {
      if (f.scholarUserId) {
        map.set(f.scholarUserId.trim().toLowerCase(), f);
      }
    }
    return map;
  }, [facultyAnalytics]);

  const resolveCurrentAffiliation = (ca: CoAuthorSummary) => {
    const fac = ca.scholarUserId
      ? facultyByScholarId.get(ca.scholarUserId.trim().toLowerCase())
      : undefined;
    if (fac) {
      // Prefer the department's university if the faculty member's primary role segment
      // (before '|', e.g. "Senior Lecturer, Dept. of EEE, ULAB | M.Sc. BUET") names the home university.
      const primaryAffilSeg = String(fac.affiliation || '')
        .split('|')[0]
        .toLowerCase();
      const homeUniClean = String(profile.homeUniversity || '')
        .replace(/\s*\([^)]+\)\s*/g, '')
        .trim();
      const homeAcronymMatch = String(profile.homeUniversity || '').match(
        /\(([A-Za-z]{2,8})\)/
      );
      const homeAcronym = homeAcronymMatch?.[1]?.toLowerCase() || '';
      const computedAcronym = homeUniClean
        .split(/\s+/)
        .filter((w) => w && !['of', 'the', 'and', 'in', 'for', 'at'].includes(w.toLowerCase()))
        .map((w) => w[0]?.toLowerCase() || '')
        .join('');
      const primaryMentionsHome =
        Boolean(homeUniClean && primaryAffilSeg.includes(homeUniClean.toLowerCase())) ||
        Boolean(homeAcronym && new RegExp(`\\b${homeAcronym}\\b`, 'i').test(primaryAffilSeg)) ||
        Boolean(
          computedAcronym.length >= 3 &&
            new RegExp(`\\b${computedAcronym}\\b`, 'i').test(primaryAffilSeg)
        );
      if (primaryMentionsHome && homeUniClean) {
        return {
          universityName: profile.homeUniversity,
          country: profile.homeCountry || fac.homeCountry || ca.country,
        };
      }
      if (fac.homeUniversity && !/unlisted/i.test(fac.homeUniversity)) {
        return {
          universityName: fac.homeUniversity,
          country: fac.homeCountry || ca.country,
        };
      }
    }
    return {
      universityName: ca.universityName,
      country: ca.country,
    };
  };

  const enrichedCoAuthors = React.useMemo(
    () =>
      coAuthors.map((ca) => {
        const cur = resolveCurrentAffiliation(ca);
        return {
          ...ca,
          displayUniversity:
            cur.universityName && !/unlisted/i.test(cur.universityName)
              ? cur.universityName
              : '—',
          displayCountry:
            cur.country && !/unlisted/i.test(cur.country) ? cur.country : '—',
        };
      }),
    [coAuthors, facultyByScholarId, profile.homeUniversity, profile.homeCountry]
  );

  const partnerUniversities = isDepartment
    ? universities.filter((u) => !u.isHomeInstitution)
    : universities;

  const filteredCoAuthors = enrichedCoAuthors.filter(
    (ca) =>
      !q ||
      ca.name.toLowerCase().includes(q) ||
      ca.displayUniversity.toLowerCase().includes(q) ||
      ca.displayCountry.toLowerCase().includes(q)
  );

  const filteredUniversities = partnerUniversities.filter(
    (u) =>
      !q ||
      u.universityName.toLowerCase().includes(q) ||
      u.country.toLowerCase().includes(q) ||
      u.city.toLowerCase().includes(q)
  );

  const filteredCountries = countries.filter(
    (c) =>
      !q ||
      c.country.toLowerCase().includes(q) ||
      c.continent.toLowerCase().includes(q) ||
      c.universities.some((u) => u.toLowerCase().includes(q))
  );

  const filteredJournals = journals.filter(
    (j) =>
      !q ||
      j.venue.toLowerCase().includes(q) ||
      j.quartile.toLowerCase().includes(q)
  );

  return (
    <section
      id="directories"
      aria-labelledby="directories-heading"
      className="scroll-mt-20 surface-card rounded-2xl overflow-hidden flex flex-col lg:flex-1 lg:min-h-0"
    >
      <div className="px-5 sm:px-6 py-4 border-b border-[#E7E5DD] flex flex-wrap items-center justify-between gap-4 shrink-0 bg-[#F9F8F4] z-10">
        <div className="flex flex-wrap items-center gap-1.5">
          <h2 id="directories-heading" className="sr-only">
            {isDepartment
              ? 'Institutional & Author Registry'
              : 'Institutional & Co-Author Registry'}
          </h2>
          <button
            type="button"
            onClick={() => setActiveTab('coauthors')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'coauthors'
                ? 'bg-[#0B1120] text-white shadow-xs'
                : 'bg-white border border-[#E7E5DD] text-slate-600 hover:text-[#0B1120] hover:bg-[#F3F1EB]'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>
              {isDepartment ? 'Authors' : 'Co-Authors'} ({coAuthors.length})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('universities')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'universities'
                ? 'bg-[#0B1120] text-white shadow-xs'
                : 'bg-white border border-[#E7E5DD] text-slate-600 hover:text-[#0B1120] hover:bg-[#F3F1EB]'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>Partner Institutions ({partnerUniversities.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('countries')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'countries'
                ? 'bg-[#0B1120] text-white shadow-xs'
                : 'bg-white border border-[#E7E5DD] text-slate-600 hover:text-[#0B1120] hover:bg-[#F3F1EB]'
            }`}
          >
            <Globe2 className="w-3.5 h-3.5" />
            <span>Collaborating Nations ({countries.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('journals')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'journals'
                ? 'bg-[#0B1120] text-white shadow-xs'
                : 'bg-white border border-[#E7E5DD] text-slate-600 hover:text-[#0B1120] hover:bg-[#F3F1EB]'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Publication Venues ({journals.length})</span>
          </button>
        </div>

        <div className="w-full sm:w-64">
          <label htmlFor="directory-search-input" className="sr-only">
            Filter directory
          </label>
          <input
            id="directory-search-input"
            type="text"
            value={directorySearch}
            onChange={(e) => setDirectorySearch(e.target.value)}
            placeholder="Filter directory..."
            className="w-full px-3 py-1.5 text-xs bg-white border border-[#E7E5DD] rounded-lg text-[#0B1120] placeholder:text-slate-400 focus:outline-none focus:border-[#1E3A8A] focus:ring-2 focus:ring-[#1E3A8A]/15 transition-colors"
          />
        </div>
      </div>

      {/* Tab 1: Co-Authors */}
      {activeTab === 'coauthors' && (
        <div className="overflow-x-auto overflow-y-auto flex-1 min-h-0">
          <table className="w-full min-w-[680px] lg:min-w-0 lg:table-fixed text-left border-collapse">
            <thead className="sticky top-0 z-20 bg-[#F9F8F4] border-b border-[#E7E5DD]">
              <tr className="bg-[#F9F8F4] text-[11px] font-semibold text-slate-500">
                <th className="py-3 pl-5 pr-3 whitespace-nowrap bg-[#F9F8F4] lg:w-[26%]">
                  {isDepartment ? 'Author' : 'Co-Author'}
                </th>
                <th className="py-3 px-3 whitespace-nowrap bg-[#F9F8F4] lg:w-[32%]">University</th>
                <th className="py-3 px-3 whitespace-nowrap bg-[#F9F8F4] lg:w-[14%]">Country</th>
                <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[8%]">Papers</th>
                <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[10%]">Citations</th>
                <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[10%]">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EBE9E1] text-xs">
              {filteredCoAuthors.map((ca) => {
                const highlightDeptAuthor =
                  isDepartment && Boolean(ca.isDepartmentFaculty);
                const displayUniversity = ca.displayUniversity;
                const displayCountry = ca.displayCountry;
                return (
                <tr
                  key={`${ca.scholarUserId || ca.name}::${ca.name}`}
                  className="hover:bg-[#F9F8F4] transition-colors"
                >
                  <td className="py-3 pl-5 pr-3 font-semibold text-[#0B1120]">
                    <button
                      type="button"
                      onClick={() =>
                        onSelectResearcher?.(ca.name, ca.scholarUserId)
                      }
                      title={`View ${ca.name} in ScholarLens`}
                      className="flex items-center gap-2.5 text-left group cursor-pointer focus:outline-none w-full min-w-0"
                    >
                      <img
                        src={
                          (ca.avatarUrl && ca.avatarUrl.trim()) ||
                          `/api/scholar/avatar?v=5&name=${encodeURIComponent(
                            ca.name
                          )}&uni=${encodeURIComponent(ca.universityName || '')}${
                            ca.orcid ? `&orcid=${encodeURIComponent(ca.orcid)}` : ''
                          }${
                            ca.scholarUserId
                              ? `&userId=${encodeURIComponent(ca.scholarUserId)}`
                              : ''
                          }`
                        }
                        alt={ca.name}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          const target = e.currentTarget;
                          const fallbackWithId = `/api/scholar/avatar?v=5&name=${encodeURIComponent(
                            ca.name
                          )}&uni=${encodeURIComponent(ca.universityName || '')}${
                            ca.orcid ? `&orcid=${encodeURIComponent(ca.orcid)}` : ''
                          }${
                            ca.scholarUserId
                              ? `&userId=${encodeURIComponent(ca.scholarUserId)}`
                              : ''
                          }`;
                          if (
                            ca.scholarUserId &&
                            !target.src.includes('/api/scholar/avatar')
                          ) {
                            target.src = fallbackWithId;
                          } else if (
                            ca.scholarUserId &&
                            !target.dataset.avatarRetried
                          ) {
                            target.dataset.avatarRetried = '1';
                            target.src = `${fallbackWithId}&r=1`;
                          }
                        }}
                        className="w-7 h-7 rounded-full object-cover bg-[#F3F1EB] shrink-0 border border-[#E7E5DD] group-hover:ring-2 group-hover:ring-[#1E3A8A]/35 transition-all"
                      />
                      <span
                        className={`truncate group-hover:text-[#1E3A8A] group-hover:underline transition-colors ${
                          highlightDeptAuthor ? 'text-[#C2410C]' : 'text-[#0B1120]'
                        }`}
                      >
                        {ca.name}
                      </span>
                    </button>
                  </td>
                  <td
                    className="py-3 px-3 truncate text-slate-700"
                    title={displayUniversity}
                  >
                    {displayUniversity}
                  </td>
                  <td className="py-3 px-3 text-slate-600 truncate" title={displayCountry}>{displayCountry}</td>
                  <td className="py-3 px-3 text-right font-mono font-semibold text-[#0B1120] tabular-nums">
                    {ca.paperCount}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-[#0B1120] tabular-nums">
                    {ca.totalCitations.toLocaleString()}
                  </td>
                  <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onFilterByCoAuthor(ca.name)}
                      className="px-2.5 py-1 text-xs font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8]/70 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Filter
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 2: Universities */}
      {activeTab === 'universities' && (
        <div className="overflow-x-auto overflow-y-auto flex-1 min-h-0">
          <table className="w-full min-w-[700px] lg:min-w-0 lg:table-fixed text-left border-collapse">
            <thead className="sticky top-0 z-20 bg-[#F9F8F4] border-b border-[#E7E5DD]">
              <tr className="bg-[#F9F8F4] text-[11px] font-semibold text-slate-500">
                <th className="py-3 pl-5 pr-3 whitespace-nowrap bg-[#F9F8F4] lg:w-[28%]">University</th>
                <th className="py-3 px-3 whitespace-nowrap bg-[#F9F8F4] lg:w-[14%]">Country</th>
                <th className="py-3 px-3 whitespace-nowrap bg-[#F9F8F4] lg:w-[27%]">
                  {isDepartment ? 'Authors' : 'Co-Authors'}
                </th>
                <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[7%]">Papers</th>
                <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[6%]">Q1</th>
                <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[9%]">Citations</th>
                <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[9%]">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EBE9E1] text-xs">
              {filteredUniversities.map((u) => {
                const coAuthorNames = u.coAuthors.map((a) => a.name).join(', ');
                return (
                <tr
                  key={u.universityId}
                  className="hover:bg-[#F9F8F4] transition-colors"
                >
                  <td className="py-3 pl-5 pr-3 font-semibold text-[#0B1120] truncate" title={u.universityName}>
                    {u.universityName}
                  </td>
                  <td className="py-3 px-3 text-slate-700 truncate" title={u.country}>{u.country}</td>
                  <td className="py-3 px-3 text-slate-600 truncate" title={coAuthorNames}>
                    {coAuthorNames}
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-semibold text-[#0B1120] tabular-nums">
                    {u.paperCount}
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-semibold text-[#1E40AF] tabular-nums">
                    {u.q1PaperCount}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-[#0B1120] tabular-nums">
                    {u.totalCitations.toLocaleString()}
                  </td>
                  <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onFilterByUniversity(u.universityId)}
                      className="px-2.5 py-1 text-xs font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8]/70 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Filter
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 3: Countries */}
      {activeTab === 'countries' && (
        <div className="overflow-x-auto overflow-y-auto flex-1 min-h-0">
          <table className="w-full min-w-[700px] lg:min-w-0 lg:table-fixed text-left border-collapse">
            <thead className="sticky top-0 z-20 bg-[#F9F8F4] border-b border-[#E7E5DD]">
              <tr className="bg-[#F9F8F4] text-[11px] font-semibold text-slate-500">
                <th className="py-3 pl-5 pr-3 whitespace-nowrap bg-[#F9F8F4] lg:w-[17%]">Country</th>
                <th className="py-3 px-3 whitespace-nowrap bg-[#F9F8F4] lg:w-[39%]">Universities</th>
                <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[10%]">
                  {isDepartment ? 'Authors' : 'Co-Authors'}
                </th>
                <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[8%]">Papers</th>
                <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[7%]">Share</th>
                <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[10%]">Citations</th>
                <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[9%]">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EBE9E1] text-xs">
              {filteredCountries.map((c) => {
                const uniList = c.universities.join(' · ');
                return (
                <tr
                  key={c.country}
                  className="hover:bg-[#F9F8F4] transition-colors"
                >
                  <td className="py-3 pl-5 pr-3 font-semibold text-[#0B1120] truncate" title={c.country}>
                    {c.country}
                  </td>
                  <td className="py-3 px-3 text-slate-700 truncate" title={uniList}>
                    {uniList}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-slate-700 tabular-nums">
                    {c.coAuthorCount}
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-semibold text-[#0B1120] tabular-nums">
                    {c.paperCount}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-slate-600 tabular-nums">
                    {c.percentageOfTotalPapers}%
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-[#0B1120] tabular-nums">
                    {c.totalCitations.toLocaleString()}
                  </td>
                  <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onFilterByCountry(c.country)}
                      className="px-2.5 py-1 text-xs font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8]/70 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Filter
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 4: Journals & Venues */}
      {activeTab === 'journals' && (
        <div className="overflow-x-auto overflow-y-auto flex-1 min-h-0">
          <table className="w-full min-w-[660px] lg:min-w-0 lg:table-fixed text-left border-collapse">
            <thead className="sticky top-0 z-20 bg-[#F9F8F4] border-b border-[#E7E5DD]">
              <tr className="bg-[#F9F8F4] text-[11px] font-semibold text-slate-500">
                <th className="py-3 pl-5 pr-3 whitespace-nowrap bg-[#F9F8F4] lg:w-[44%]">Journal / Conference Venue</th>
                <th className="py-3 px-3 whitespace-nowrap bg-[#F9F8F4] lg:w-[13%]">Type</th>
                <th className="py-3 px-3 whitespace-nowrap bg-[#F9F8F4] lg:w-[10%]">Quartile</th>
                <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[10%]">Papers</th>
                <th className="py-3 px-3 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[13%]">Total Citations</th>
                <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap bg-[#F9F8F4] lg:w-[10%]">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EBE9E1] text-xs">
              {filteredJournals.map((j) => (
                <tr
                  key={j.venue}
                  className="hover:bg-[#F9F8F4] transition-colors"
                >
                  <td className="py-3 pl-5 pr-3 font-semibold text-[#0B1120] truncate" title={j.venue}>
                    {j.venue}
                  </td>
                  <td className="py-3 px-3 text-slate-600 truncate">{j.type}</td>
                  <td className="py-3 px-3 font-mono font-bold">
                    <span
                      className={
                        j.quartile === 'Q1'
                          ? 'text-[#1E40AF]'
                          : j.quartile === 'Q2'
                          ? 'text-[#0F766E]'
                          : j.quartile === 'Q3'
                          ? 'text-[#C27803]'
                          : j.quartile === 'Q4'
                          ? 'text-[#BE123C]'
                          : 'text-[#64748B]'
                      }
                    >
                      {j.quartile}
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-semibold text-[#0B1120] tabular-nums">
                    {j.paperCount}
                  </td>
                  <td className="py-3 px-3 text-right font-mono text-[#0B1120] tabular-nums">
                    {j.totalCitations.toLocaleString()}
                  </td>
                  <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onFilterByVenue(j.venue)}
                      className="px-2.5 py-1 text-xs font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8]/70 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Filter
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
