import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Camera,
  Check,
  LogOut,
  Trash2,
  AlertCircle,
  User as UserIcon,
  ExternalLink,
  Lock,
  GraduationCap,
} from 'lucide-react';
import { AuthenticatedResearcher } from './AuthGateModal';
import { updateCustomUserProfile, deleteCustomUserAccount } from '../firebase';
import { parseGoogleScholarInput } from '../utils/scholarAnalytics';

interface UserProfileModalProps {
  isOpen: boolean;
  user: AuthenticatedResearcher | null;
  onClose: () => void;
  onUpdateUser: (updated: AuthenticatedResearcher) => void;
  onSignOut: () => void;
  onRemoveAccount: () => void;
}

function resizeImageFileToDataUri(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format.'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = 256;
        let width = img.width;
        let height = img.height;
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
          reject(new Error('Could not initialize image canvas.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        let dataUri = canvas.toDataURL('image/jpeg', 0.86);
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

export const UserProfileModal: React.FC<UserProfileModalProps> = ({
  isOpen,
  user,
  onClose,
  onUpdateUser,
  onSignOut,
  onRemoveAccount,
}) => {
  const [displayName, setDisplayName] = useState('');
  const [photoURL, setPhotoURL] = useState('');
  const [scholarUrl, setScholarUrl] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (user && isOpen) {
      setDisplayName(user.name || '');
      const initialPhoto =
        user.photoURL ||
        (user.scholarUserId || user.name
          ? `/api/scholar/avatar?userId=${encodeURIComponent(
              user.scholarUserId || ''
            )}&name=${encodeURIComponent(user.name || '')}${
              user.orcidId ? `&orcid=${encodeURIComponent(user.orcidId)}` : ''
            }`
          : '');
      setPhotoURL(initialPhoto);
      setScholarUrl(user.scholarUrl || '');
      setError(null);
    }
  }, [user, isOpen]);

  if (!isOpen || !user) return null;

  const handleAttemptClose = () => {
    onClose();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const dataUri = await resizeImageFileToDataUri(file);
      setPhotoURL(dataUri);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to process image.'
      );
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = displayName.trim();
    if (!cleanName) {
      setError('Name is required.');
      return;
    }

    const isScholarLocked = user.provider === 'orcid' && Boolean(user.scholarUserId);
    const cleanScholar = scholarUrl.trim();
    let normalizedScholarUrl = user.scholarUrl || '';
    let parsedScholarId = user.scholarUserId || '';

    if (!isScholarLocked) {
      if (!cleanScholar) {
        setError('Google Scholar profile link or ID is required.');
        return;
      }
      const parsed = parseGoogleScholarInput(cleanScholar);
      if (!parsed.valid || !parsed.userId) {
        setError('Please enter a valid Google Scholar profile link or ID.');
        return;
      }
      parsedScholarId = parsed.userId;
      normalizedScholarUrl = `https://scholar.google.com/citations?user=${encodeURIComponent(
        parsed.userId
      )}&hl=en`;
    }

    setIsSaving(true);
    setError(null);
    try {
      if (user.provider === 'orcid' || user.provider === 'email') {
        const resp = await fetch('/api/auth/profile', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: cleanName,
            photoURL: photoURL.trim(),
            ...(isScholarLocked ? {} : { scholarUrl: normalizedScholarUrl }),
          }),
        });
        const data = await resp.json();
        if (!resp.ok || !data.success || !data.user) {
          throw new Error(data.error || 'Could not save profile settings.');
        }
        onUpdateUser(data.user);
      } else {
        await updateCustomUserProfile(
          user.uid,
          cleanName,
          photoURL.trim(),
          normalizedScholarUrl
        );
        onUpdateUser({
          ...user,
          name: cleanName,
          photoURL: photoURL.trim(),
          scholarUrl: normalizedScholarUrl,
          scholarUserId: parsedScholarId || undefined,
        });
      }
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not save profile settings. Please try again.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleRemoveAccount = async () => {
    setIsRemoving(true);
    setError(null);
    try {
      if (user.provider === 'orcid' || user.provider === 'email') {
        const resp = await fetch('/api/auth/account', {
          method: 'DELETE',
          credentials: 'same-origin',
        });
        if (!resp.ok && resp.status !== 401) {
          throw new Error('Could not remove account from database.');
        }
      } else {
        await deleteCustomUserAccount(user.uid);
      }
      onRemoveAccount();
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not remove account. Please try again.'
      );
    } finally {
      setIsRemoving(false);
    }
  };

  const initials = String(displayName || user?.name || 'R')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0] || '')
    .join('')
    .toUpperCase()
    .slice(0, 2);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1120]/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          handleAttemptClose();
        }
      }}
    >
      <div className="bg-white border border-[#DCE3EE] rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
        <div className="flex items-center justify-between gap-3 border-b border-[#EAEFF6] pb-3.5">
          <h3
            id="profile-modal-title"
            className="font-editorial text-lg font-semibold text-[#0B1120]"
          >
            Profile Settings
          </h3>
          <button
            type="button"
            onClick={handleAttemptClose}
            aria-label="Close profile settings"
            className="text-slate-400 hover:text-[#0B1120] p-1 rounded-lg hover:bg-[#F5F7FA] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-4" noValidate>
          {/* Clickable Profile Picture */}
          <div className="flex flex-col items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Change profile picture"
              aria-label="Change profile picture"
              className="relative group w-20 h-20 rounded-full bg-[#F5F7FA] border-2 border-white ring-1 ring-[#DCE3EE] overflow-hidden flex items-center justify-center font-editorial text-[#1E3A8A] font-semibold text-lg cursor-pointer shadow-xs focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]"
            >
              {photoURL && photoURL.trim() ? (
                <img
                  src={photoURL.trim()}
                  alt={displayName || user.name}
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span>{initials || <UserIcon className="w-7 h-7" />}</span>
              )}
              <div className="absolute inset-0 bg-[#0B1120]/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                <Camera className="w-5 h-5" />
              </div>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              data-testid="change-photo-btn"
              className="inline-flex items-center gap-1.5 px-3 py-1 text-[11px] font-semibold text-[#0B1120] bg-[#F5F7FA] hover:bg-[#EAEFF6] border border-[#DCE3EE] rounded-lg transition-colors cursor-pointer"
            >
              <Camera className="w-3 h-3" />
              <span>Change Photo</span>
            </button>
          </div>

          <div>
            <label
              htmlFor="profile-display-name"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Name
            </label>
            <input
              id="profile-display-name"
              type="text"
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Your Name"
              className="w-full px-3 py-2 text-xs text-[#0B1120] border border-[#DCE3EE] rounded-lg focus:outline-none focus:border-[#1E3A8A] focus:ring-2 focus:ring-[#1E3A8A]/15"
            />
          </div>

          <div>
            <label
              htmlFor="profile-scholar-url"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Google Scholar Profile <span className="text-[#BE123C]">*</span>
            </label>
            {user.provider === 'orcid' ? (
              <div
                id="profile-scholar-url"
                data-testid="locked-scholar-profile"
                className="px-3 py-2.5 bg-[#EFF4FF] border border-[#C7D8F8] rounded-xl flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-[#0B1120]">
                  <GraduationCap className="w-4 h-4 text-[#1E3A8A] shrink-0" />
                  <span>Google Scholar</span>
                </div>
                {user.scholarUrl || user.scholarUserId ? (
                  <a
                    href={
                      user.scholarUrl ||
                      `https://scholar.google.com/citations?user=${user.scholarUserId}`
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-mono font-medium text-[#1E3A8A] hover:underline inline-flex items-center gap-1 max-w-[210px] sm:max-w-[240px] truncate"
                  >
                    <span className="truncate">
                      {(
                        user.scholarUrl ||
                        `https://scholar.google.com/citations?user=${user.scholarUserId}`
                      ).replace(/^https?:\/\//, '')}
                    </span>
                    <ExternalLink className="w-3 h-3 text-[#1E3A8A] shrink-0" />
                  </a>
                ) : (
                  <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                )}
              </div>
            ) : (
              <input
                id="profile-scholar-url"
                type="text"
                value={scholarUrl}
                onChange={(e) => {
                  setScholarUrl(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="https://scholar.google.com/citations?user=..."
                className="w-full px-3 py-2 text-xs font-mono text-[#0B1120] border border-[#DCE3EE] rounded-lg focus:outline-none focus:border-[#1E3A8A] focus:ring-2 focus:ring-[#1E3A8A]/15"
              />
            )}
          </div>

          {/* ORCID Verified Identity */}
          {user.orcidId && (
            <div className="px-3 py-2.5 bg-[#F0FDFA] border border-[#CCFBF1] rounded-xl flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#0F766E]">
                <span className="w-4 h-4 rounded-full bg-[#A6CE39] text-white flex items-center justify-center font-bold text-[9px] shrink-0">
                  iD
                </span>
                <span>ORCID iD</span>
              </div>
              <a
                href={`https://orcid.org/${user.orcidId}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-mono font-medium text-[#0F766E] hover:underline inline-flex items-center gap-1"
              >
                <span>{user.orcidId}</span>
                <ExternalLink className="w-3 h-3 text-[#0F766E]" />
              </a>
            </div>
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

          <div className="pt-3 border-t border-[#EAEFF6] flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onSignOut();
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-700 hover:text-[#0B1120] hover:bg-[#F5F7FA] rounded-lg transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>

              <button
                type="button"
                disabled={isRemoving}
                onClick={handleRemoveAccount}
                className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-[#BE123C] hover:bg-[#FFF1F2] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isRemoving ? 'Removing...' : 'Remove Account'}</span>
              </button>
            </div>

            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0B1120] hover:bg-[#1E3A8A] rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{isSaving ? 'Saving...' : 'Save'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
