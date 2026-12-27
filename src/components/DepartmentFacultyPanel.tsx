import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Users,
  Plus,
  Trash2,
  ExternalLink,
  ArrowUp,
  ArrowDown,
  AlertCircle,
  RotateCcw,
  Check,
} from 'lucide-react';
import { DepartmentDashboardPayload } from '../utils/departmentAnalytics';
import { parseStrictGoogleScholarProfileInput } from '../utils/scholarAnalytics';
import { getAuthorizedHeaders } from '../utils/authHeaders';
import { ScholarProfileAvatar } from './ScholarProfileAvatar';

interface FacultyRowDraft {
  id: string;
  scholarInput: string;
  designation: string;
}

function createBlankRow(): FacultyRowDraft {
  return {
    id: `inline_row_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    scholarInput: '',
    designation: '',
  };
}

interface DepartmentFacultyPanelProps {
  dashboard: DepartmentDashboardPayload;
  onDepartmentUpdated: (payload: DepartmentDashboardPayload) => void;
  onDepartmentDeleted: () => void;
  onInspectFacultyProfile: (name: string, scholarUserId: string) => void;
  onRequireSignIn?: () => void;
}

function normalizeRoleComparison(val: string): string {
  return String(val || '')
    .toLowerCase()
    .replace(/\s*&\s*/g, ' and ')
    .replace(/\bdept\.?\s+of\b/g, 'department of')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanAffiliationSpacing(val: string): string {
  return String(val || '')
    .replace(/,\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatFacultyRoleSubtitle(
  designation?: string,
  affiliation?: string,
  fallbackId?: string
): string {
  const desig = String(designation || '').trim();
  const aff = cleanAffiliationSpacing(affiliation || '');
  if (!desig && !aff) return fallbackId || '';
  if (!desig) return aff;
  if (!aff) return desig;

  const normDesig = normalizeRoleComparison(desig);
  const normAff = normalizeRoleComparison(aff);

  if (!normAff || normAff === normDesig) {
    return desig;
  }

  // Affiliation already begins with the exact same designation (e.g. "Associate Professor, EEE, ...")
  if (normAff.startsWith(`${normDesig} `)) {
    return aff;
  }

  // Handle parenthetical qualifiers on designation (e.g. "Lecturer (On Leave)" vs "Lecturer, University...")
  const baseDesig = desig.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  const normBaseDesig = normalizeRoleComparison(baseDesig);
  if (normBaseDesig && normBaseDesig !== normDesig) {
    if (normAff === normBaseDesig) return desig;
    if (normAff.startsWith(`${normBaseDesig} `)) {
      const escapedBase = baseDesig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const stripped = aff
        .replace(new RegExp(`^${escapedBase}(?:\\s+(?:of|at|in)\\b)?[\\s,;:|\\u2013\\u2014-]*`, 'i'), '')
        .trim();
      return stripped ? `${desig} · ${stripped}` : desig;
    }
  }

  return `${desig} · ${aff}`;
}

export const DepartmentFacultyPanel: React.FC<DepartmentFacultyPanelProps> = ({
  dashboard,
  onDepartmentUpdated,
  onDepartmentDeleted,
  onInspectFacultyProfile,
  onRequireSignIn,
}) => {
  const { department, facultyAnalytics, isOwner } = dashboard;

  const [facultyRows, setFacultyRows] = useState<FacultyRowDraft[]>([
    createBlankRow(),
  ]);
  const [isAdding, setIsAdding] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [confirmDeleteDept, setConfirmDeleteDept] = useState(false);
  const [isDeletingDept, setIsDeletingDept] = useState(false);
  const [optimisticOrderIds, setOptimisticOrderIds] = useState<string[] | null>(null);
  const reorderSeqRef = useRef(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOptimisticOrderIds(null);
  }, [department.departmentId, facultyAnalytics.length]);

  const displayedFaculty = useMemo(() => {
    if (!optimisticOrderIds || optimisticOrderIds.length === 0) {
      return facultyAnalytics;
    }
    const orderIndex = new Map(optimisticOrderIds.map((id, idx) => [id, idx]));
    return [...facultyAnalytics].sort((a, b) => {
      const idxA = orderIndex.get(a.scholarUserId) ?? Number.MAX_SAFE_INTEGER;
      const idxB = orderIndex.get(b.scholarUserId) ?? Number.MAX_SAFE_INTEGER;
      return idxA - idxB;
    });
  }, [facultyAnalytics, optimisticOrderIds]);

  const handleAddBlankRow = () => {
    setFacultyRows((prev) => [...prev, createBlankRow()]);
  };

  const handleUpdateRow = (
    rowId: string,
    field: 'scholarInput' | 'designation',
    value: string
  ) => {
    setFacultyRows((prev) =>
      prev.map((r) => (r.id === rowId ? { ...r, [field]: value } : r))
    );
    if (error) setError(null);
  };

  const handleRemoveDraftRow = (rowId: string) => {
    setFacultyRows((prev) => {
      if (prev.length <= 1) return [createBlankRow()];
      return prev.filter((r) => r.id !== rowId);
    });
  };

  const handleAddFaculty = async (e: React.FormEvent) => {
    e.preventDefault();
    const members: Array<{ scholarInput: string; designation: string }> = [];
    const seenIds = new Set<string>();

    for (const row of facultyRows) {
      const raw = row.scholarInput.trim();
      if (!raw) continue;
      const parsed = parseStrictGoogleScholarProfileInput(raw);
      if (!parsed.valid || !parsed.userId) {
        setError(
          parsed.error ||
            `Enter a valid Google Scholar profile link or User ID: "${raw}"`
        );
        return;
      }
      if (seenIds.has(parsed.userId)) continue;
      seenIds.add(parsed.userId);
      members.push({
        scholarInput: parsed.userId,
        designation: row.designation.trim(),
      });
    }

    if (members.length === 0) {
      setError('Enter at least one Google Scholar profile link or User ID.');
      return;
    }

    setError(null);
    setIsAdding(true);
    try {
      const headers = await getAuthorizedHeaders(true);
      const resp = await fetch(
        `/api/departments/${encodeURIComponent(department.departmentId)}/faculty/batch`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ members }),
        }
      );
      const data = await resp.json();
      if (resp.status === 401) {
        onRequireSignIn?.();
        throw new Error(data.error || 'Please sign in first.');
      }
      if (!resp.ok || !data.department) {
        throw new Error(data.error || 'Could not add faculty members.');
      }
      setFacultyRows([createBlankRow()]);
      onDepartmentUpdated(data as DepartmentDashboardPayload);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to add faculty members.'
      );
    } finally {
      setIsAdding(false);
    }
  };

  const handleRemoveFaculty = async (scholarUserId: string) => {
    setError(null);
    setRemovingId(scholarUserId);
    try {
      const headers = await getAuthorizedHeaders(false);
      const resp = await fetch(
        `/api/departments/${encodeURIComponent(
          department.departmentId
        )}/faculty/${encodeURIComponent(scholarUserId)}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
          headers,
        }
      );
      const data = await resp.json();
      if (resp.status === 401) {
        onRequireSignIn?.();
        throw new Error(data.error || 'Please sign in first.');
      }
      if (!resp.ok || !data.department) {
        throw new Error(data.error || 'Could not remove faculty member.');
      }
      setConfirmRemoveId(null);
      onDepartmentUpdated(data as DepartmentDashboardPayload);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to remove faculty member.'
      );
    } finally {
      setRemovingId(null);
    }
  };

  const handleDeleteDepartment = async () => {
    setError(null);
    setIsDeletingDept(true);
    try {
      const headers = await getAuthorizedHeaders(false);
      const resp = await fetch(
        `/api/departments/${encodeURIComponent(department.departmentId)}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
          headers,
        }
      );
      const data = await resp.json();
      if (resp.status === 401) {
        onRequireSignIn?.();
        throw new Error(data.error || 'Please sign in first.');
      }
      if (!resp.ok) {
        throw new Error(data.error || 'Could not delete department.');
      }
      setConfirmDeleteDept(false);
      onDepartmentDeleted();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to delete department.'
      );
    } finally {
      setIsDeletingDept(false);
    }
  };

  const handleMoveFaculty = async (
    scholarUserId: string,
    direction: 'up' | 'down'
  ) => {
    const currentOrder = displayedFaculty.map((f) => f.scholarUserId);
    const currentIndex = currentOrder.indexOf(scholarUserId);
    if (currentIndex === -1) return;
    const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
    if (targetIndex < 0 || targetIndex >= currentOrder.length) return;

    const nextOrder = [...currentOrder];
    const [moved] = nextOrder.splice(currentIndex, 1);
    nextOrder.splice(targetIndex, 0, moved);

    setError(null);
    setOptimisticOrderIds(nextOrder);
    const seq = ++reorderSeqRef.current;

    try {
      const headers = await getAuthorizedHeaders(true);
      const resp = await fetch(
        `/api/departments/${encodeURIComponent(department.departmentId)}/faculty/order`,
        {
          method: 'PATCH',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ orderedScholarUserIds: nextOrder }),
        }
      );
      const data = await resp.json();
      if (resp.status === 401) {
        if (seq === reorderSeqRef.current) {
          setOptimisticOrderIds(null);
        }
        onRequireSignIn?.();
        throw new Error(data.error || 'Please sign in to reorder faculty.');
      }
      if (!resp.ok || !data.department) {
        throw new Error(data.error || 'Could not save faculty sequence.');
      }
      if (seq === reorderSeqRef.current) {
        setOptimisticOrderIds(null);
        onDepartmentUpdated(data as DepartmentDashboardPayload);
      }
    } catch (err) {
      if (seq === reorderSeqRef.current) {
        setOptimisticOrderIds(null);
        setError(
          err instanceof Error ? err.message : 'Unable to reorder faculty sequence.'
        );
      }
    }
  };

  const hasAnyInput = facultyRows.some((r) => Boolean(r.scholarInput.trim()));

  return (
    <section
      aria-label="Department Faculty Roster"
      data-testid="department-faculty-panel"
      className="surface-card rounded-2xl overflow-hidden flex flex-col"
    >
      {/* Fixed Top Section: Header + Owner Controls */}
      <div className="px-5 sm:px-6 pt-5 sm:pt-6 shrink-0 space-y-4">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-[#E7E5DD]">
          <div className="flex items-center gap-2.5 flex-wrap">
            <Users className="w-4 h-4 text-[#1E3A8A] shrink-0" />
            <h2 className="font-editorial text-base font-semibold text-[#0B1120]">
              Faculty Members ({facultyAnalytics.length})
            </h2>
          </div>

          {isOwner && (
            <div className="flex flex-wrap items-center gap-2">
              {!confirmDeleteDept ? (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteDept(true)}
                  data-testid="delete-department-trigger-btn"
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-[#BE123C] bg-[#FFF1F2] hover:bg-[#FFE4E6] border border-[#FECDD3] rounded-lg transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Department</span>
                </button>
              ) : (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={isDeletingDept}
                    onClick={() => void handleDeleteDepartment()}
                    data-testid="confirm-delete-department-btn"
                    className="px-2.5 py-1.5 text-xs font-semibold text-white bg-[#BE123C] hover:bg-[#9F1239] rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    {isDeletingDept ? 'Deleting...' : 'Confirm Delete'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteDept(false)}
                    className="px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-[#F3F1EB] rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Owner Repeatable Add Faculty Rows with '+' button */}
        {isOwner && (
          <form
            onSubmit={handleAddFaculty}
            className="bg-[#F9F8F4] border border-[#E7E5DD] rounded-xl p-3.5 space-y-2.5"
          >
            <div className="space-y-2">
              {facultyRows.map((row, index) => {
                const isLast = index === facultyRows.length - 1;
                return (
                  <div
                    key={row.id}
                    data-testid={`inline-faculty-row-${index}`}
                    className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
                  >
                    <input
                      type="text"
                      value={row.scholarInput}
                      onChange={(e) =>
                        handleUpdateRow(row.id, 'scholarInput', e.target.value)
                      }
                      data-testid={
                        index === 0
                          ? 'inline-add-faculty-input'
                          : `inline-add-faculty-input-${index}`
                      }
                      placeholder="Google Scholar Profile URL or ID"
                      className="flex-1 px-3 py-2 text-xs font-mono text-[#0B1120] bg-white border border-[#E7E5DD] rounded-lg focus:outline-none focus:border-[#1E3A8A] focus:ring-2 focus:ring-[#1E3A8A]/15"
                    />
                    <input
                      type="text"
                      value={row.designation}
                      onChange={(e) =>
                        handleUpdateRow(row.id, 'designation', e.target.value)
                      }
                      data-testid={
                        index === 0
                          ? 'inline-add-faculty-designation'
                          : `inline-add-faculty-designation-${index}`
                      }
                      placeholder="Designation (Optional)"
                      className="sm:w-44 px-3 py-2 text-xs text-[#0B1120] bg-white border border-[#E7E5DD] rounded-lg focus:outline-none focus:border-[#1E3A8A] focus:ring-2 focus:ring-[#1E3A8A]/15"
                    />
                    <div className="flex items-center gap-1 shrink-0">
                      {isLast && (
                        <button
                          type="button"
                          onClick={handleAddBlankRow}
                          data-testid="inline-add-faculty-row-btn"
                          aria-label="Add another faculty input row"
                          title="Add another faculty member row"
                          className="w-8 h-8 inline-flex items-center justify-center text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8] rounded-lg transition-colors cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                      )}
                      {facultyRows.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveDraftRow(row.id)}
                          data-testid={`inline-remove-faculty-row-${index}`}
                          aria-label={`Remove row ${index + 1}`}
                          className="w-8 h-8 inline-flex items-center justify-center text-slate-400 hover:text-[#BE123C] hover:bg-[#FFF1F2] rounded-lg transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-end">
              <button
                type="submit"
                disabled={isAdding || !hasAnyInput}
                data-testid="inline-add-faculty-btn"
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0B1120] hover:bg-[#1E3A8A] rounded-lg transition-colors shrink-0 cursor-pointer disabled:opacity-50"
              >
                {isAdding ? (
                  <>
                    <RotateCcw className="w-3.5 h-3.5 animate-spin" />
                    <span>Updating Dashboard...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Add Faculty &amp; Update Dashboard</span>
                  </>
                )}
              </button>
            </div>
          </form>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 text-xs text-[#BE123C] bg-[#FFF1F2] border border-[#FECDD3] rounded-lg px-3 py-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Scrollable Faculty Table with Fixed Column Headers */}
      {facultyAnalytics.length === 0 ? (
        <div className="px-5 sm:px-6 py-8 text-center text-xs text-slate-500">
          No faculty members have been added yet.
        </div>
      ) : (
        <div className="overflow-auto max-h-[480px] sm:max-h-[540px] px-5 sm:px-6 pb-5 sm:pb-6 mt-1">
          <table className="w-full text-left border-separate border-spacing-0">
            <thead>
              <tr className="text-xs font-semibold text-slate-500">
                <th className="sticky top-0 z-10 bg-white pt-3 pb-2.5 pr-3 border-b border-[#E7E5DD]">
                  Faculty Member
                </th>
                <th className="sticky top-0 z-10 bg-white pt-3 pb-2.5 px-3 text-right border-b border-[#E7E5DD] whitespace-nowrap">
                  Publications
                </th>
                <th className="sticky top-0 z-10 bg-white pt-3 pb-2.5 px-3 text-right border-b border-[#E7E5DD] whitespace-nowrap">
                  Citations
                </th>
                <th className="sticky top-0 z-10 bg-white pt-3 pb-2.5 px-3 text-right border-b border-[#E7E5DD] whitespace-nowrap">
                  h-index
                </th>
                <th className="sticky top-0 z-10 bg-white pt-3 pb-2.5 px-3 text-right border-b border-[#E7E5DD] whitespace-nowrap">
                  i10-index
                </th>
                <th className="sticky top-0 z-10 bg-white pt-3 pb-2.5 pl-3 text-right border-b border-[#E7E5DD] whitespace-nowrap">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {displayedFaculty.map((fac, rowIndex) => (
                <tr
                  key={fac.scholarUserId}
                  data-testid={`faculty-row-${fac.scholarUserId}`}
                  className="hover:bg-[#F9F8F4] transition-colors [&>td]:border-b [&>td]:border-[#EBE9E1] last:[&>td]:border-b-0"
                >
                  <td className="py-3 pr-3">
                    <div className="flex items-center gap-3 min-w-[200px]">
                      <ScholarProfileAvatar
                        scholarUserId={fac.scholarUserId}
                        name={fac.name}
                        avatarUrl={fac.avatarUrl}
                        compact
                        className="w-9 h-9"
                      />
                      <div className="min-w-0">
                        <button
                          type="button"
                          onClick={() =>
                            onInspectFacultyProfile(fac.name, fac.scholarUserId)
                          }
                          className="text-xs font-bold text-[#0B1120] hover:text-[#1E3A8A] hover:underline text-left block truncate cursor-pointer transition-colors"
                        >
                          {fac.name}
                        </button>
                        <div className="text-[11px] text-slate-500 truncate max-w-[300px]">
                          {formatFacultyRoleSubtitle(
                            fac.designation,
                            fac.affiliation,
                            fac.scholarUserId
                          )}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right text-xs font-mono font-semibold text-[#0B1120] tabular-nums">
                    {fac.publicationCount}
                  </td>
                  <td className="py-3 px-3 text-right text-xs font-mono font-semibold text-[#0B1120] tabular-nums">
                    {fac.totalCitations.toLocaleString()}
                  </td>
                  <td className="py-3 px-3 text-right text-xs font-mono font-semibold text-[#0B1120] tabular-nums">
                    {fac.hIndex}
                  </td>
                  <td className="py-3 px-3 text-right text-xs font-mono font-semibold text-[#0B1120] tabular-nums">
                    {fac.i10Index}
                  </td>
                  <td className="py-3 pl-3 text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onInspectFacultyProfile(fac.name, fac.scholarUserId)
                        }
                        className="px-2.5 py-1 text-[11px] font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8]/70 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                      >
                        View Profile
                      </button>
                      {fac.scholarUrl && (
                        <a
                          href={fac.scholarUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open ${fac.name} on Google Scholar`}
                          className="p-1.5 text-slate-400 hover:text-[#0B1120] rounded-md hover:bg-[#F3F1EB] transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      {isOwner && (
                        <>
                          {displayedFaculty.length > 1 && (
                            <div className="inline-flex items-center rounded-md border border-[#E7E5DD] bg-[#F9F8F4] p-0.5">
                              <button
                                type="button"
                                disabled={rowIndex === 0}
                                onClick={() =>
                                  void handleMoveFaculty(fac.scholarUserId, 'up')
                                }
                                data-testid={`move-faculty-up-${fac.scholarUserId}`}
                                aria-label={`Move ${fac.name} up`}
                                title="Move up"
                                className="p-1 text-slate-600 hover:text-[#1E3A8A] hover:bg-white rounded transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-600"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={rowIndex === displayedFaculty.length - 1}
                                onClick={() =>
                                  void handleMoveFaculty(fac.scholarUserId, 'down')
                                }
                                data-testid={`move-faculty-down-${fac.scholarUserId}`}
                                aria-label={`Move ${fac.name} down`}
                                title="Move down"
                                className="p-1 text-slate-600 hover:text-[#1E3A8A] hover:bg-white rounded transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-600"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                          {confirmRemoveId === fac.scholarUserId ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={removingId === fac.scholarUserId}
                                onClick={() =>
                                  void handleRemoveFaculty(fac.scholarUserId)
                                }
                                data-testid={`confirm-remove-faculty-${fac.scholarUserId}`}
                                className="px-2 py-1 text-[11px] font-semibold text-white bg-[#BE123C] hover:bg-[#9F1239] rounded-md cursor-pointer disabled:opacity-50"
                              >
                                {removingId === fac.scholarUserId
                                  ? '...'
                                  : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRemoveId(null)}
                                className="px-1.5 py-1 text-[11px] text-slate-600 hover:bg-[#F3F1EB] rounded-md cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveId(fac.scholarUserId)}
                              data-testid={`remove-faculty-${fac.scholarUserId}`}
                              aria-label={`Remove ${fac.name} from department`}
                              className="p-1.5 text-slate-400 hover:text-[#BE123C] rounded-md hover:bg-[#FFF1F2] transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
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
