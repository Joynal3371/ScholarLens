import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Building2,
  Plus,
  Trash2,
  AlertCircle,
  RotateCcw,
  Check,
  Users,
  Upload,
} from 'lucide-react';
import {
  DepartmentDashboardPayload,
  DepartmentSummary,
} from '../utils/departmentAnalytics';
import { parseStrictGoogleScholarProfileInput } from '../utils/scholarAnalytics';
import { getAuthorizedHeaders } from '../utils/authHeaders';

interface FacultyInputRow {
  id: string;
  scholarInput: string;
  designation: string;
}

interface CreateDepartmentModalProps {
  isOpen: boolean;
  existingDepartment?: DepartmentSummary | null;
  onClose: () => void;
  onDepartmentSaved: (payload: DepartmentDashboardPayload) => void;
  onRequireSignIn?: () => void;
}

function createBlankFacultyRow(): FacultyInputRow {
  return {
    id: `row_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    scholarInput: '',
    designation: '',
  };
}

function resizeLogoFileToDataUri(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read logo image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format.'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = 256;
        let width = img.width || maxDim;
        let height = img.height || maxDim;
        if (width > height) {
          if (width > maxDim) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          }
        } else if (height > maxDim) {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Could not process logo image.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        let dataUri = canvas.toDataURL('image/png');
        if (dataUri.length > 140000) {
          dataUri = canvas.toDataURL('image/jpeg', 0.85);
        }
        if (dataUri.length > 140000) {
          dataUri = canvas.toDataURL('image/jpeg', 0.65);
        }
        resolve(dataUri);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export const CreateDepartmentModal: React.FC<CreateDepartmentModalProps> = ({
  isOpen,
  existingDepartment,
  onClose,
  onDepartmentSaved,
  onRequireSignIn,
}) => {
  const isEditMode = Boolean(existingDepartment);

  const [universityName, setUniversityName] = useState('');
  const [departmentName, setDepartmentName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const [website, setWebsite] = useState('');

  const [facultyRows, setFacultyRows] = useState<FacultyInputRow[]>([
    createBlankFacultyRow(),
  ]);
  const [batchMode, setBatchMode] = useState(false);
  const [batchScholarText, setBatchScholarText] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logoFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setBatchMode(false);
    setBatchScholarText('');
    setFacultyRows([createBlankFacultyRow()]);
    if (existingDepartment) {
      setUniversityName(existingDepartment.universityName || '');
      setDepartmentName(existingDepartment.departmentName || '');
      setLogoUrl(existingDepartment.logoUrl || '');
      setCity(existingDepartment.city || '');
      setCountry(existingDepartment.country || '');
      setWebsite(existingDepartment.website || '');
    } else {
      setUniversityName('');
      setDepartmentName('');
      setLogoUrl('');
      setCity('');
      setCountry('');
      setWebsite('');
    }
  }, [isOpen, existingDepartment]);

  if (!isOpen) return null;

  const handleLogoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const dataUri = await resizeLogoFileToDataUri(file);
      setLogoUrl(dataUri);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to process logo file.'
      );
    } finally {
      if (logoFileInputRef.current) {
        logoFileInputRef.current.value = '';
      }
    }
  };

  const handleAddBlankRow = () => {
    setFacultyRows((prev) => [...prev, createBlankFacultyRow()]);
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

  const handleRemoveRow = (rowId: string) => {
    setFacultyRows((prev) => {
      if (prev.length <= 1) return [createBlankFacultyRow()];
      return prev.filter((r) => r.id !== rowId);
    });
  };

  const handleApplyBatchPaste = () => {
    const entries = batchScholarText
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (entries.length === 0) {
      setError('Paste at least one Google Scholar profile link or ID.');
      return;
    }

    const newRows: FacultyInputRow[] = entries.map((raw) => ({
      id: `row_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      scholarInput: raw,
      designation: '',
    }));

    setFacultyRows((prev) => {
      const nonEmptyExisting = prev.filter((r) => r.scholarInput.trim());
      return [...nonEmptyExisting, ...newRows];
    });
    setBatchScholarText('');
    setBatchMode(false);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUni = universityName.trim();
    const cleanDept = departmentName.trim();
    if (cleanUni.length < 2) {
      setError('University name must be at least 2 characters.');
      return;
    }
    if (cleanDept.length < 2) {
      setError('Department name must be at least 2 characters.');
      return;
    }

    const submittedFaculty: Array<{
      scholarInput: string;
      designation: string;
    }> = [];

    if (!isEditMode) {
      const seenUserIds = new Set<string>();
      for (const row of facultyRows) {
        const raw = row.scholarInput.trim();
        if (!raw) continue;
        const parsed = parseStrictGoogleScholarProfileInput(raw);
        if (!parsed.valid || !parsed.userId) {
          setError(
            parsed.error || `Invalid Google Scholar URL or ID: "${raw}"`
          );
          return;
        }
        if (seenUserIds.has(parsed.userId)) continue;
        seenUserIds.add(parsed.userId);
        submittedFaculty.push({
          scholarInput: parsed.userId,
          designation: row.designation.trim(),
        });
      }

      if (submittedFaculty.length === 0) {
        setError('Add at least one faculty member Google Scholar ID or link.');
        return;
      }
    }

    setError(null);
    setIsSubmitting(true);
    try {
      const headers = await getAuthorizedHeaders(true);
      const endpoint = isEditMode
        ? `/api/departments/${encodeURIComponent(existingDepartment!.departmentId)}`
        : '/api/departments';
      const method = isEditMode ? 'PATCH' : 'POST';

      const payload: Record<string, unknown> = {
        universityName: cleanUni,
        departmentName: cleanDept,
        logoUrl: logoUrl.trim(),
        city: city.trim(),
        country: country.trim(),
        website: website.trim(),
      };
      if (!isEditMode) {
        payload.faculty = submittedFaculty;
      }

      const resp = await fetch(endpoint, {
        method,
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(payload),
      });

      const data = await resp.json();
      if (resp.status === 401) {
        onRequireSignIn?.();
        throw new Error(data.error || 'Please sign in first.');
      }
      if (!resp.ok || !data.department) {
        throw new Error(data.error || 'Could not save department profile.');
      }

      onDepartmentSaved(data as DepartmentDashboardPayload);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not save department.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const filledFacultyCount = facultyRows.filter((r) =>
    Boolean(r.scholarInput.trim())
  ).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1120]/60 backdrop-blur-sm p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="department-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) onClose();
      }}
    >
      <div className="bg-white border border-[#DCE3EE] rounded-2xl max-w-2xl w-full p-5 sm:p-6 shadow-2xl space-y-4 my-auto max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3.5 border-b border-[#EAEFF6]">
          <div className="flex items-center gap-2.5">
            <Building2 className="w-4.5 h-4.5 text-[#1E3A8A]" />
            <h3
              id="department-modal-title"
              className="font-editorial text-lg font-semibold text-[#0B1120]"
            >
              {isEditMode
                ? 'Edit Department Profile'
                : 'Create Department Profile'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-slate-400 hover:text-[#0B1120] p-1 rounded-lg hover:bg-[#F5F7FA] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          {/* Department Logo Upload / Preview */}
          <div className="flex items-center gap-3.5 p-3.5 bg-[#FAFBFD] border border-[#E2E7F0] rounded-xl">
            <div className="w-14 h-14 rounded-xl bg-white border border-[#DCE3EE] flex items-center justify-center overflow-hidden shrink-0">
              {logoUrl ? (
                <img
                  src={logoUrl}
                  alt="Department logo preview"
                  data-testid="dept-logo-preview"
                  className="w-full h-full object-contain p-1"
                />
              ) : (
                <Building2 className="w-6 h-6 text-slate-400" />
              )}
            </div>
            <div className="flex-1 min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-[#0B1120]">
                  Department Logo
                </span>
                <input
                  ref={logoFileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleLogoFileChange}
                  data-testid="dept-logo-file-input"
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => logoFileInputRef.current?.click()}
                  data-testid="dept-upload-logo-btn"
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8] rounded-md cursor-pointer transition-colors"
                >
                  <Upload className="w-3 h-3" />
                  <span>{logoUrl ? 'Change Logo' : 'Upload Logo'}</span>
                </button>
                {logoUrl && (
                  <button
                    type="button"
                    onClick={() => setLogoUrl('')}
                    data-testid="dept-remove-logo-btn"
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#BE123C] hover:bg-[#FFF1F2] rounded-md cursor-pointer transition-colors"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Remove</span>
                  </button>
                )}
              </div>
              <input
                type="url"
                value={logoUrl.startsWith('data:') ? '' : logoUrl}
                onChange={(e) => setLogoUrl(e.target.value)}
                data-testid="dept-logo-url-input"
                placeholder="Or enter a logo image URL (https://...)"
                className="w-full px-2.5 py-1.5 text-[11px] text-[#0B1120] bg-white border border-[#DCE3EE] rounded-lg focus:outline-none focus:border-[#1E3A8A] focus:ring-2 focus:ring-[#1E3A8A]/15"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="dept-university-name"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                University Name *
              </label>
              <input
                id="dept-university-name"
                data-testid="dept-university-name-input"
                type="text"
                required
                value={universityName}
                onChange={(e) => {
                  setUniversityName(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="e.g. Massachusetts Institute of Technology"
                className="w-full px-3 py-2 text-xs text-[#0B1120] bg-white border border-[#DCE3EE] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15 focus:border-[#1E3A8A]"
              />
            </div>

            <div>
              <label
                htmlFor="dept-name"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Department Name *
              </label>
              <input
                id="dept-name"
                data-testid="dept-name-input"
                type="text"
                required
                value={departmentName}
                onChange={(e) => {
                  setDepartmentName(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="e.g. Department of Computer Science"
                className="w-full px-3 py-2 text-xs text-[#0B1120] bg-white border border-[#DCE3EE] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15 focus:border-[#1E3A8A]"
              />
            </div>

            <div>
              <label
                htmlFor="dept-website"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Official Website
              </label>
              <input
                id="dept-website"
                type="url"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder="https://department.university.edu"
                className="w-full px-3 py-2 text-xs text-[#0B1120] bg-white border border-[#DCE3EE] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15 focus:border-[#1E3A8A]"
              />
            </div>

            <div>
              <label
                htmlFor="dept-city"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                City
              </label>
              <input
                id="dept-city"
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="City"
                className="w-full px-3 py-2 text-xs text-[#0B1120] bg-white border border-[#DCE3EE] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15 focus:border-[#1E3A8A]"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="dept-country"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Country
              </label>
              <input
                id="dept-country"
                type="text"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                placeholder="Country"
                className="w-full px-3 py-2 text-xs text-[#0B1120] bg-white border border-[#DCE3EE] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15 focus:border-[#1E3A8A]"
              />
            </div>
          </div>

          {!isEditMode && (
            <div className="pt-3 border-t border-[#EAEFF6] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0B1120]">
                  <Users className="w-3.5 h-3.5 text-[#1E3A8A]" />
                  <span>Faculty Members ({filledFacultyCount})</span>
                </span>
                <button
                  type="button"
                  onClick={() => setBatchMode((b) => !b)}
                  className="text-[11px] font-semibold text-[#1E3A8A] hover:underline cursor-pointer"
                >
                  {batchMode ? 'Row Input' : 'Enter Multiple IDs'}
                </button>
              </div>

              {batchMode ? (
                <div className="space-y-2">
                  <textarea
                    rows={3}
                    value={batchScholarText}
                    onChange={(e) => setBatchScholarText(e.target.value)}
                    placeholder="Enter one Google Scholar profile URL or User ID per line..."
                    className="w-full px-3 py-2 text-xs font-mono text-[#0B1120] bg-[#FAFBFD] border border-[#DCE3EE] rounded-lg focus:bg-white focus:outline-none focus:border-[#1E3A8A] focus:ring-2 focus:ring-[#1E3A8A]/15"
                  />
                  <button
                    type="button"
                    onClick={handleApplyBatchPaste}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8] rounded-lg transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add to List</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto pr-0.5">
                  {facultyRows.map((row, index) => {
                    const isLast = index === facultyRows.length - 1;
                    return (
                      <div
                        key={row.id}
                        data-testid={`dept-faculty-row-${index}`}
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
                              ? 'dept-faculty-scholar-input'
                              : `dept-faculty-scholar-input-${index}`
                          }
                          placeholder="Google Scholar Profile URL or ID..."
                          className="flex-1 px-3 py-2 text-xs font-mono text-[#0B1120] bg-[#FAFBFD] border border-[#DCE3EE] rounded-lg focus:bg-white focus:outline-none focus:border-[#1E3A8A] focus:ring-2 focus:ring-[#1E3A8A]/15"
                        />
                        <input
                          type="text"
                          value={row.designation}
                          onChange={(e) =>
                            handleUpdateRow(row.id, 'designation', e.target.value)
                          }
                          data-testid={
                            index === 0
                              ? 'dept-faculty-designation-input'
                              : `dept-faculty-designation-input-${index}`
                          }
                          placeholder="Designation (Optional)"
                          className="sm:w-40 px-3 py-2 text-xs text-[#0B1120] bg-[#FAFBFD] border border-[#DCE3EE] rounded-lg focus:bg-white focus:outline-none focus:border-[#1E3A8A] focus:ring-2 focus:ring-[#1E3A8A]/15"
                        />
                        <div className="flex items-center gap-1 shrink-0">
                          {isLast && (
                            <button
                              type="button"
                              onClick={handleAddBlankRow}
                              data-testid="dept-add-faculty-row-btn"
                              aria-label="Add another faculty member row"
                              title="Add another faculty member row"
                              className="w-8 h-8 inline-flex items-center justify-center text-[#1E3A8A] bg-[#EFF4FF] hover:bg-[#E1ECFF] border border-[#C7D8F8] rounded-lg transition-colors cursor-pointer"
                            >
                              <Plus className="w-4 h-4" />
                            </button>
                          )}
                          {facultyRows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveRow(row.id)}
                              data-testid={`dept-remove-faculty-row-${index}`}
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
              )}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 text-xs text-[#BE123C] bg-[#FFF1F2] border border-[#FECDD3] rounded-lg px-3 py-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="pt-3 border-t border-[#EAEFF6] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 hover:text-[#0B1120] hover:bg-[#F5F7FA] rounded-lg transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              data-testid="submit-department-btn"
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0B1120] hover:bg-[#1E3A8A] rounded-xl transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <RotateCcw className="w-3.5 h-3.5 animate-spin" />
                  <span>{isEditMode ? 'Saving Changes...' : 'Generating Dashboard...'}</span>
                </>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>{isEditMode ? 'Save Changes' : 'Create Department Dashboard'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
