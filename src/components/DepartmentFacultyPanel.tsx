import React, { useState } from 'react';
import {
  Users,
  Plus,
  Trash2,
  ExternalLink,
  Edit3,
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
  onOpenEditModal: () => void;
  onInspectFacultyProfile: (name: string, scholarUserId: string) => void;
  onRequireSignIn?: () => void;
}

export const DepartmentFacultyPanel: React.FC<DepartmentFacultyPanelProps> = ({
  dashboard,
  onDepartmentUpdated,
  onDepartmentDeleted,
  onOpenEditModal,
  onInspectFacultyProfile,
  onRequireSignIn,
}) => {
  const { department, facultyAnalytics, metrics, isOwner } = dashboard;

  const [facultyRows, setFacultyRows] = useState<FacultyRowDraft[]>([
    createBlankRow(),
  ]);
  const [isAdding, setIsAdding] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [confirmDeleteDept, setConfirmDeleteDept] = useState(false);
  const [isDeletingDept, setIsDeletingDept] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const hasAnyInput = facultyRows.some((r) => Boolean(r.scholarInput.trim()));

  return (
    <section
      aria-label="Department Faculty Roster"
      data-testid="department-faculty-panel"
      className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
        <div className="flex items-center gap-2.5 flex-wrap">
          <Users className="w-4 h-4 text-blue-600 shrink-0" />
          <h2 className="text-sm font-bold text-slate-900">
            Faculty Members ({facultyAnalytics.length})
          </h2>
          <span className="text-[11px] font-mono text-slate-500 tabular-nums">
            {metrics.deduplicatedPublications.toLocaleString()} unique ·{' '}
            {metrics.combinedPublicationsRaw.toLocaleString()} total publications
          </span>
        </div>

        {isOwner && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenEditModal}
              data-testid="edit-department-btn"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg transition-colors cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Edit Department</span>
            </button>

            {!confirmDeleteDept ? (
              <button
                type="button"
                onClick={() => setConfirmDeleteDept(true)}
                data-testid="delete-department-trigger-btn"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg transition-colors cursor-pointer"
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
                  className="px-2.5 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg cursor-pointer disabled:opacity-50"
                >
                  {isDeletingDept ? 'Deleting...' : 'Confirm Delete'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteDept(false)}
                  className="px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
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
          className="bg-slate-50 border border-slate-200/80 rounded-xl p-3 space-y-2.5"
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
                    className="flex-1 px-3 py-2 text-xs font-mono text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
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
                    className="sm:w-44 px-3 py-2 text-xs text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
                  />
                  <div className="flex items-center gap-1 shrink-0">
                    {isLast && (
                      <button
                        type="button"
                        onClick={handleAddBlankRow}
                        data-testid="inline-add-faculty-row-btn"
                        aria-label="Add another faculty input row"
                        title="Add another faculty member row"
                        className="w-8 h-8 inline-flex items-center justify-center text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg transition-colors cursor-pointer"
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
                        className="w-8 h-8 inline-flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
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
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors shrink-0 cursor-pointer disabled:opacity-50"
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
          className="flex items-center gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Faculty Table */}
      {facultyAnalytics.length === 0 ? (
        <div className="py-6 text-center text-xs text-slate-500">
          No faculty members have been added yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-2.5 pr-3">Faculty Member</th>
                <th className="py-2.5 px-3 text-right">Publications</th>
                <th className="py-2.5 px-3 text-right">Citations</th>
                <th className="py-2.5 px-3 text-right">h-index</th>
                <th className="py-2.5 px-3 text-right">i10-index</th>
                <th className="py-2.5 pl-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {facultyAnalytics.map((fac) => (
                <tr
                  key={fac.scholarUserId}
                  data-testid={`faculty-row-${fac.scholarUserId}`}
                  className="hover:bg-slate-50/70 transition-colors"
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
                          className="text-xs font-bold text-slate-900 hover:text-blue-600 hover:underline text-left block truncate cursor-pointer"
                        >
                          {fac.name}
                        </button>
                        <div className="text-[11px] text-slate-500 truncate max-w-[300px]">
                          {[fac.designation, fac.affiliation]
                            .filter(Boolean)
                            .join(' · ') || fac.scholarUserId}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right text-xs font-mono font-semibold text-slate-900 tabular-nums">
                    {fac.publicationCount}
                  </td>
                  <td className="py-3 px-3 text-right text-xs font-mono font-semibold text-slate-900 tabular-nums">
                    {fac.totalCitations.toLocaleString()}
                  </td>
                  <td className="py-3 px-3 text-right text-xs font-mono font-semibold text-slate-900 tabular-nums">
                    {fac.hIndex}
                  </td>
                  <td className="py-3 px-3 text-right text-xs font-mono font-semibold text-slate-900 tabular-nums">
                    {fac.i10Index}
                  </td>
                  <td className="py-3 pl-3 text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onInspectFacultyProfile(fac.name, fac.scholarUserId)
                        }
                        className="px-2.5 py-1 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md cursor-pointer"
                      >
                        View Profile
                      </button>
                      {fac.scholarUrl && (
                        <a
                          href={fac.scholarUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open ${fac.name} on Google Scholar`}
                          className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md hover:bg-slate-100"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      {isOwner && (
                        <>
                          {confirmRemoveId === fac.scholarUserId ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={removingId === fac.scholarUserId}
                                onClick={() =>
                                  void handleRemoveFaculty(fac.scholarUserId)
                                }
                                data-testid={`confirm-remove-faculty-${fac.scholarUserId}`}
                                className="px-2 py-1 text-[11px] font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md cursor-pointer disabled:opacity-50"
                              >
                                {removingId === fac.scholarUserId
                                  ? '...'
                                  : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRemoveId(null)}
                                className="px-1.5 py-1 text-[11px] text-slate-600 hover:bg-slate-100 rounded-md cursor-pointer"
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
                              className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 transition-colors cursor-pointer"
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
