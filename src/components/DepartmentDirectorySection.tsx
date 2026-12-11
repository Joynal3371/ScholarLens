import React, { useState, useEffect, useCallback } from 'react';
import {
  Building2,
  Search,
  Plus,
  Users,
  MapPin,
  ExternalLink,
  ArrowRight,
  AlertCircle,
} from 'lucide-react';
import { DepartmentSummary } from '../utils/departmentAnalytics';
import { ScholarProfileAvatar } from './ScholarProfileAvatar';

interface DepartmentDirectorySectionProps {
  onSelectDepartment: (departmentId: string) => void;
  onCreateDepartment: () => void;
}

export const DepartmentDirectorySection: React.FC<DepartmentDirectorySectionProps> = ({
  onSelectDepartment,
  onCreateDepartment,
}) => {
  const [query, setQuery] = useState('');
  const [departments, setDepartments] = useState<DepartmentSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDepartments = useCallback(async (searchTerm: string) => {
    setIsLoading(true);
    setError(null);
    try {
      const params = searchTerm.trim()
        ? `?q=${encodeURIComponent(searchTerm.trim())}`
        : '';
      const resp = await fetch(`/api/departments${params}`, {
        credentials: 'same-origin',
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Could not load departments.');
      }
      setDepartments(Array.isArray(data.departments) ? data.departments : []);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load departments.'
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadDepartments(query);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query, loadDepartments]);

  return (
    <section
      aria-label="University Departments"
      data-testid="department-directory-section"
      className="space-y-4"
    >
      {/* Search & Create Controls */}
      <div className="surface-card rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#0B1120] text-white flex items-center justify-center shrink-0">
            <Building2 className="w-4.5 h-4.5" />
          </div>
          <div>
            <h1 className="font-editorial text-xl sm:text-2xl font-semibold text-[#0B1120] tracking-tight">
              University Departments
            </h1>
            <div className="text-xs text-slate-500 font-medium tabular-nums">
              {departments.length}{' '}
              {departments.length === 1 ? 'Department' : 'Departments'}
            </div>
          </div>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="department-directory-search-input"
            aria-label="Search departments by name, university, city, country, or faculty member"
            placeholder="Search by department, university, city, country, or faculty member..."
            className="w-full pl-10 pr-4 py-2.5 text-xs sm:text-sm bg-[#FAFBFD] border border-[#DCE3EE] rounded-xl text-[#0B1120] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15 focus:border-[#1E3A8A] transition-colors"
          />
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 text-xs text-[#BE123C] bg-[#FFF1F2] border border-[#FECDD3] rounded-xl px-3 py-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Department Grid */}
      {isLoading && departments.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="surface-card rounded-2xl p-5 sm:p-6 space-y-4 animate-pulse"
            >
              <div className="h-4 bg-slate-200 rounded w-3/4" />
              <div className="h-3 bg-slate-100 rounded w-1/2" />
              <div className="h-8 bg-slate-100 rounded w-full" />
            </div>
          ))}
        </div>
      ) : departments.length === 0 ? (
        <div className="surface-card rounded-2xl p-10 text-center space-y-3">
          <Building2 className="w-8 h-8 text-slate-400 mx-auto" />
          <div className="text-sm font-semibold text-[#0B1120]">
            {query.trim()
              ? 'No matching departments found'
              : 'No departments have been created yet'}
          </div>
          <div>
            <button
              type="button"
              onClick={onCreateDepartment}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0B1120] hover:bg-[#1E3A8A] rounded-xl transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create Department</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {departments.map((dept) => {
            const facultyList = dept.faculty || [];
            const previewFaculty = facultyList.slice(0, 5);
            const locationParts = [dept.city, dept.country].filter(Boolean);
            return (
              <article
                key={dept.departmentId}
                data-testid={`department-card-${dept.departmentId}`}
                className="surface-card-interactive rounded-2xl p-5 sm:p-6 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2.5 min-w-0">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-[#F5F7FA] border border-[#E2E7F0] flex items-center justify-center overflow-hidden shrink-0">
                      {dept.logoUrl ? (
                        <img
                          src={dept.logoUrl}
                          alt={`${dept.departmentName} logo`}
                          className="w-full h-full object-contain p-1"
                        />
                      ) : (
                        <Building2 className="w-5 h-5 text-[#1E3A8A]" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => onSelectDepartment(dept.departmentId)}
                        className="font-editorial text-left text-base sm:text-[17px] font-semibold text-[#0B1120] hover:text-[#1E3A8A] transition-colors leading-snug cursor-pointer"
                      >
                        {dept.departmentName}
                      </button>
                      <div className="text-xs font-semibold text-slate-600 mt-0.5">
                        {dept.universityName}
                      </div>
                    </div>
                  </div>

                  {locationParts.length > 0 && (
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                      <MapPin className="w-3 h-3 shrink-0" />
                      <span className="truncate">{locationParts.join(', ')}</span>
                    </div>
                  )}

                  {/* Faculty Avatars & Count */}
                  <div className="pt-1 flex items-center justify-between gap-2">
                    <div className="flex items-center -space-x-2">
                      {previewFaculty.map((fac) => (
                        <div
                          key={fac.scholarUserId}
                          title={fac.name}
                          className="ring-2 ring-white rounded-full"
                        >
                          <ScholarProfileAvatar
                            scholarUserId={fac.scholarUserId}
                            name={fac.name}
                            avatarUrl={fac.avatarUrl}
                            compact
                            className="w-7 h-7"
                          />
                        </div>
                      ))}
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs font-mono font-semibold text-slate-700 tabular-nums">
                      <Users className="w-3.5 h-3.5 text-slate-400" />
                      <span>
                        {dept.facultyCount || facultyList.length}{' '}
                        {(dept.facultyCount || facultyList.length) === 1
                          ? 'Faculty Member'
                          : 'Faculty Members'}
                      </span>
                    </span>
                  </div>
                </div>

                <div className="pt-3.5 border-t border-[#EAEFF6] flex items-center justify-between gap-2">
                  {dept.website ? (
                    <a
                      href={dept.website}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-[#1E3A8A] truncate transition-colors"
                    >
                      <span>Official Website</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  ) : (
                    <span className="text-[11px] text-slate-400 font-mono truncate">
                      Updated {new Date(dept.updatedAt).toLocaleDateString()}
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => onSelectDepartment(dept.departmentId)}
                    data-testid={`open-department-btn-${dept.departmentId}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8] rounded-lg transition-colors shrink-0 cursor-pointer"
                  >
                    <span>View Dashboard</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {departments.length > 0 && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={onCreateDepartment}
            data-testid="open-create-department-btn"
            className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-[#0B1120] hover:bg-[#1E3A8A] rounded-xl transition-colors shadow-xs cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Department</span>
          </button>
        </div>
      )}
    </section>
  );
};
