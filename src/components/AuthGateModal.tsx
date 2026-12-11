import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  AlertCircle,
  Mail,
  KeyRound,
  CheckCircle2,
  RotateCcw,
  Link2,
  Copy,
  Check,
} from 'lucide-react';
import {
  AUTHORIZED_BRIDGE_ORIGIN,
  signInWithGoogleAccount,
  signInWithGoogleIdToken,
  updateCustomUserProfile,
} from '../firebase';
import type { User } from 'firebase/auth';
import type { StoredUserProfileData } from '../firebase';
import { parseStrictGoogleScholarProfileInput } from '../utils/scholarAnalytics';

export interface AuthenticatedResearcher {
  uid: string;
  name: string;
  emailOrId: string;
  photoURL?: string;
  scholarUrl?: string;
  scholarUserId?: string;
  orcidId?: string;
  verified?: boolean;
  provider: 'google' | 'orcid' | 'email';
}

interface AuthGateModalProps {
  isOpen: boolean;
  pendingActionLabel: string | null;
  defaultScholarUrl?: string;
  externalError?: string | null;
  onClose: () => void;
  onAuthenticated: (user: AuthenticatedResearcher) => void;
}

export const AuthGateModal: React.FC<AuthGateModalProps> = ({
  isOpen,
  defaultScholarUrl,
  externalError,
  onClose,
  onAuthenticated,
}) => {
  const [authMethod, setAuthMethod] = useState<'google' | 'email' | 'orcid'>('google');
  const [scholarInput, setScholarInput] = useState(defaultScholarUrl || '');
  const [orcidConfigured, setOrcidConfigured] = useState(false);

  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [isOrcidOAuthLoading, setIsOrcidOAuthLoading] = useState(false);

  // Email OTP state
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [emailStep, setEmailStep] = useState<'enter_email' | 'enter_code'>('enter_email');
  const [isSendingCode, setIsSendingCode] = useState(false);
  const [isVerifyingCode, setIsVerifyingCode] = useState(false);
  const [receivedCodeHint, setReceivedCodeHint] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  const [error, setError] = useState<string | null>(null);
  const [unauthorizedHostname, setUnauthorizedHostname] = useState<string | null>(null);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const scholarInputRef = useRef<HTMLInputElement | null>(null);
  const authCompletedRef = useRef(false);
  const pendingGoogleScholarRef = useRef<{
    trimmed: string;
    scholarUserId: string;
    scholarUrl: string;
  } | null>(null);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (!isOpen) return;
    authCompletedRef.current = false;
    pendingGoogleScholarRef.current = null;
    setError(externalError || null);
    setUnauthorizedHostname(null);
    setCopiedDomain(false);
    setSuccessMessage(null);
    setIsGoogleLoading(false);
    setIsOrcidOAuthLoading(false);
    setAuthMethod('google');
    setEmailStep('enter_email');
    setCode('');
    setReceivedCodeHint(null);
    setScholarInput(defaultScholarUrl || '');

    let cancelled = false;
    void fetch('/api/auth/orcid/url?probe=1', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data.configured === 'boolean') {
          setOrcidConfigured(data.configured);
        }
      })
      .catch(() => {
        if (!cancelled) setOrcidConfigured(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, externalError, defaultScholarUrl]);

  useEffect(() => {
    if (emailStep === 'enter_code') {
      setTimeout(() => {
        codeInputRef.current?.focus();
      }, 150);
    }
  }, [emailStep]);

  useEffect(() => {
    const handleAuthMessage = async (event: MessageEvent) => {
      const allowedOrigins = [
        AUTHORIZED_BRIDGE_ORIGIN,
        'https://scholarlens-analytics.vercel.app',
        'https://scholarlens-analytics.firebaseapp.com',
        window.location.origin,
      ];
      const isAllowed =
        allowedOrigins.includes(event.origin) ||
        event.origin.endsWith('.run.app') ||
        event.origin.includes('localhost') ||
        event.origin.includes('orcid.org');

      if (!isAllowed) return;
      const data = event.data;
      if (!data) return;

      if (data.type === 'GOOGLE_BRIDGE_AUTH_SUCCESS' && typeof data.idToken === 'string' && data.idToken) {
        const pendingScholar = pendingGoogleScholarRef.current;
        if (!pendingScholar || authCompletedRef.current) return;
        setError(null);
        setUnauthorizedHostname(null);
        setIsGoogleLoading(true);
        try {
          const { user, profile } = await signInWithGoogleIdToken(data.idToken);
          await finalizeGoogleFirebaseUser(user, profile, pendingScholar);
        } catch (err: unknown) {
          setError(
            err instanceof Error
              ? err.message
              : 'Could not complete Google sign-in.'
          );
        } finally {
          setIsGoogleLoading(false);
        }
        return;
      }

      if (data.type === 'GOOGLE_BRIDGE_AUTH_ERROR') {
        setIsGoogleLoading(false);
        setError(data.error || 'Google sign-in was cancelled.');
        return;
      }

      if (data.type === 'ORCID_AUTH_SUCCESS') {
        if (event.origin !== window.location.origin) return;
        setIsOrcidOAuthLoading(false);
        setError(null);

        try {
          let authenticatedUser: AuthenticatedResearcher | null =
            data.user && typeof data.user === 'object' && data.user.uid
              ? (data.user as AuthenticatedResearcher)
              : null;

          if (!authenticatedUser) {
            const sessionResp = await fetch('/api/auth/session', {
              credentials: 'same-origin',
            });
            const sessionData = await sessionResp.json();
            if (sessionResp.ok && sessionData.authenticated && sessionData.user) {
              authenticatedUser = sessionData.user as AuthenticatedResearcher;
            }
          }

          if (!authenticatedUser) {
            setError('Could not retrieve verified ORCID session.');
            return;
          }

          if (!authCompletedRef.current) {
            authCompletedRef.current = true;
            onAuthenticated(authenticatedUser);
          }
        } catch (err: unknown) {
          setError(err instanceof Error ? err.message : 'Could not complete ORCID sign-in.');
        }
      } else if (data.type === 'ORCID_AUTH_ERROR') {
        if (event.origin !== window.location.origin) return;
        setIsOrcidOAuthLoading(false);
        setError(data.error || 'ORCID authentication was cancelled.');
      }
    };

    window.addEventListener('message', handleAuthMessage);
    return () => window.removeEventListener('message', handleAuthMessage);
  }, [onAuthenticated]);

  if (!isOpen) return null;

  const validateRequiredScholarInput = (): {
    ok: boolean;
    trimmed: string;
    scholarUserId?: string;
    scholarUrl?: string;
    error?: string;
  } => {
    const trimmed = scholarInput.trim();
    if (!trimmed) {
      return {
        ok: false,
        trimmed: '',
        error: 'Google Scholar Profile Link or ID is required to sign in.',
      };
    }
    const parsed = parseStrictGoogleScholarProfileInput(trimmed);
    if (!parsed.valid || !parsed.userId) {
      return {
        ok: false,
        trimmed,
        error:
          parsed.error ||
          'Enter a valid Google Scholar profile link (e.g. https://scholar.google.com/citations?user=...) or ID.',
      };
    }
    return {
      ok: true,
      trimmed,
      scholarUserId: parsed.userId,
      scholarUrl: `https://scholar.google.com/citations?user=${encodeURIComponent(
        parsed.userId
      )}&hl=en`,
    };
  };

  const finalizeGoogleFirebaseUser = async (
    user: User,
    profile: StoredUserProfileData,
    scholarInfo: {
      trimmed: string;
      scholarUserId: string;
      scholarUrl: string;
    }
  ) => {
    const firebaseIdToken = await user.getIdToken();
    const resolvedName =
      profile.displayName || user.displayName || user.email || 'Researcher';
    const resolvedPhoto = profile.photoURL || user.photoURL || '';

    try {
      await updateCustomUserProfile(
        user.uid,
        resolvedName,
        resolvedPhoto,
        scholarInfo.scholarUrl
      );
    } catch {
      // Best-effort Firestore profile sync; session fallback preserves Scholar ID
    }

    let sessionUser: AuthenticatedResearcher = {
      uid: user.uid,
      name: resolvedName,
      emailOrId: user.email || user.uid,
      photoURL: resolvedPhoto,
      scholarUrl: scholarInfo.scholarUrl,
      scholarUserId: scholarInfo.scholarUserId,
      verified: Boolean(user.emailVerified),
      provider: 'google',
    };

    const resp = await fetch('/api/auth/google-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idToken: firebaseIdToken,
        scholarInput: scholarInfo.trimmed,
      }),
    });
    if (resp.ok) {
      const data = await resp.json();
      if (data?.user) {
        sessionUser = {
          ...(data.user as AuthenticatedResearcher),
          scholarUrl:
            (data.user as AuthenticatedResearcher).scholarUrl ||
            scholarInfo.scholarUrl,
          scholarUserId:
            (data.user as AuthenticatedResearcher).scholarUserId ||
            scholarInfo.scholarUserId,
        };
      }
    }

    if (!authCompletedRef.current) {
      authCompletedRef.current = true;
      onAuthenticated(sessionUser);
    }
  };

  const launchGoogleBridgePopup = (scholarInfo: {
    trimmed: string;
    scholarUserId: string;
    scholarUrl: string;
  }): boolean => {
    pendingGoogleScholarRef.current = scholarInfo;
    const width = 520;
    const height = 640;
    const left = window.screenX + Math.max(0, (window.outerWidth - width) / 2);
    const top = window.screenY + Math.max(0, (window.outerHeight - height) / 2);
    const bridgeUrl = `${AUTHORIZED_BRIDGE_ORIGIN}/?googleAuthBridge=1&openerOrigin=${encodeURIComponent(
      window.location.origin
    )}`;
    const popup = window.open(
      bridgeUrl,
      'scholarlens_google_auth_bridge',
      `width=${width},height=${height},left=${left},top=${top}`
    );
    if (!popup || popup.closed) {
      return false;
    }

    setIsGoogleLoading(true);
    const pollClosed = window.setInterval(() => {
      if (!popup.closed) return;
      window.clearInterval(pollClosed);
      window.setTimeout(() => {
        if (!authCompletedRef.current) {
          setIsGoogleLoading(false);
          setUnauthorizedHostname(window.location.hostname);
        }
      }, 350);
    }, 400);
    return true;
  };

  const handleContinueWithGoogle = async () => {
    authCompletedRef.current = false;
    setError(null);
    setUnauthorizedHostname(null);
    setSuccessMessage(null);

    const scholarCheck = validateRequiredScholarInput();
    if (!scholarCheck.ok || !scholarCheck.scholarUserId || !scholarCheck.scholarUrl) {
      setError(
        scholarCheck.error || 'Google Scholar Profile Link or ID is required.'
      );
      scholarInputRef.current?.focus();
      return;
    }

    const scholarInfo = {
      trimmed: scholarCheck.trimmed,
      scholarUserId: scholarCheck.scholarUserId,
      scholarUrl: scholarCheck.scholarUrl,
    };
    pendingGoogleScholarRef.current = scholarInfo;

    setIsGoogleLoading(true);
    let openedBridge = false;
    try {
      const { user, profile } = await signInWithGoogleAccount();
      await finalizeGoogleFirebaseUser(user, profile, scholarInfo);
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-blocked' || code === 'auth/cancelled-popup-request') {
        setError('Google popup was blocked by your browser. Allow popups or sign in with Email Code.');
      } else if (code === 'auth/unauthorized-domain') {
        if (window.location.origin !== AUTHORIZED_BRIDGE_ORIGIN) {
          openedBridge = launchGoogleBridgePopup(scholarInfo);
        }
        if (!openedBridge) {
          setUnauthorizedHostname(window.location.hostname);
        }
      } else if (code === 'auth/popup-closed-by-user') {
        setError('Google sign-in was cancelled.');
      } else {
        setError(err instanceof Error ? err.message : 'Google sign-in failed. Try Email Code instead.');
      }
    } finally {
      if (!openedBridge) {
        setIsGoogleLoading(false);
      }
    }
  };

  const handleContinueWithOrcid = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    authCompletedRef.current = false;
    setError(null);
    setSuccessMessage(null);

    const trimmedScholar = scholarInput.trim();
    const parsedScholar = parseStrictGoogleScholarProfileInput(trimmedScholar);
    if (!parsedScholar.valid || !parsedScholar.userId) {
      setError(
        parsedScholar.error ||
          'Enter your Google Scholar profile link or Scholar ID before continuing to ORCID.'
      );
      return;
    }

    setIsOrcidOAuthLoading(true);
    try {
      const encodedScholar = encodeURIComponent(trimmedScholar);
      const resp = await fetch(`/api/auth/orcid/url?mode=popup&scholarInput=${encodedScholar}`, {
        credentials: 'same-origin',
      });
      const data = await resp.json();
      if (!resp.ok || !data.configured || !data.url) {
        throw new Error(data.error || data.configError || 'ORCID OAuth is unavailable.');
      }

      const width = 560;
      const height = 700;
      const left = window.screenX + (window.outerWidth - width) / 2;
      const top = window.screenY + (window.outerHeight - height) / 2;
      const popup = window.open(
        data.url,
        'orcid_oauth_popup',
        `width=${width},height=${height},left=${left},top=${top},noopener=no`
      );

      if (!popup || popup.closed) {
        window.location.assign(`/auth/orcid/authorize?mode=redirect&scholarInput=${encodedScholar}`);
        return;
      }

      const checkClosed = setInterval(async () => {
        if (!popup.closed) return;
        clearInterval(checkClosed);
        await new Promise((r) => setTimeout(r, 250));
        if (authCompletedRef.current) {
          setIsOrcidOAuthLoading(false);
          return;
        }
        try {
          const sessionResp = await fetch('/api/auth/session', {
            credentials: 'same-origin',
          });
          const sessionData = await sessionResp.json();
          if (sessionResp.ok && sessionData.authenticated && sessionData.user && !authCompletedRef.current) {
            authCompletedRef.current = true;
            onAuthenticated(sessionData.user as AuthenticatedResearcher);
          }
        } catch {
          // Ignore probe error
        } finally {
          setIsOrcidOAuthLoading(false);
        }
      }, 450);
    } catch (err: unknown) {
      setIsOrcidOAuthLoading(false);
      setError(err instanceof Error ? err.message : 'Could not connect to ORCID service.');
    }
  };

  const handleSendVerificationCode = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const scholarCheck = validateRequiredScholarInput();
    if (!scholarCheck.ok) {
      setError(
        scholarCheck.error || 'Google Scholar Profile Link or ID is required.'
      );
      scholarInputRef.current?.focus();
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }

    setError(null);
    setSuccessMessage(null);
    setIsSendingCode(true);

    try {
      const res = await fetch('/api/auth/send-verification-code', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to send verification code.');
      }

      setEmailStep('enter_code');
      setResendCooldown(45);
      setSuccessMessage(`A 6-digit verification code was sent to ${cleanEmail}`);
      if (data.code) {
        setReceivedCodeHint(data.code);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not send verification code.');
    } finally {
      setIsSendingCode(false);
    }
  };

  const handleVerifyCode = async (e?: React.FormEvent, codeOverride?: string) => {
    if (e) e.preventDefault();
    const scholarCheck = validateRequiredScholarInput();
    if (!scholarCheck.ok) {
      setError(
        scholarCheck.error || 'Google Scholar Profile Link or ID is required.'
      );
      scholarInputRef.current?.focus();
      return;
    }

    const cleanCode = (codeOverride ?? code).trim().replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      setError('Please enter the complete 6-digit verification code.');
      return;
    }

    setError(null);
    setIsVerifyingCode(true);

    try {
      const res = await fetch('/api/auth/verify-code', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          code: cleanCode,
          scholarInput: scholarCheck.trimmed,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success || !data.user) {
        throw new Error(data.error || 'Invalid or expired verification code.');
      }

      if (!authCompletedRef.current) {
        authCompletedRef.current = true;
        onAuthenticated(data.user);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setIsVerifyingCode(false);
    }
  };

  const isLoading = isGoogleLoading || isOrcidOAuthLoading;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1120]/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="bg-white border border-[#DCE3EE] rounded-2xl max-w-sm w-full p-6 shadow-2xl space-y-4">
        <div className="flex items-center justify-between pb-3.5 border-b border-[#EAEFF6]">
          <h3 id="auth-modal-title" className="font-editorial text-lg font-semibold text-[#0B1120]">
            Sign In
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-slate-400 hover:text-[#0B1120] p-1 rounded-lg hover:bg-[#F5F7FA] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Required Google Scholar Link / ID */}
        <div>
          <label
            htmlFor="auth-scholar-input"
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Google Scholar Profile Link or ID <span className="text-[#BE123C]">*</span>
          </label>
          <div className="relative">
            <Link2 className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={scholarInputRef}
              id="auth-scholar-input"
              data-testid="auth-scholar-input"
              type="text"
              required
              value={scholarInput}
              onChange={(e) => {
                setScholarInput(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Google Scholar URL or User ID (e.g. 3nI1dHsAAAAJ)"
              className="w-full pl-9 pr-3 py-2 text-xs text-[#0B1120] bg-white border border-[#DCE3EE] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15 focus:border-[#1E3A8A] transition-colors"
            />
          </div>
        </div>

        {/* Method Tabs */}
        <div className="grid grid-cols-2 gap-1 p-1 bg-[#F1F5F9] rounded-xl">
          <button
            type="button"
            onClick={() => {
              setAuthMethod('google');
              setError(null);
            }}
            data-testid="auth-tab-google"
            className={`py-1.5 px-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
              authMethod === 'google'
                ? 'bg-white text-[#0B1120] shadow-xs'
                : 'text-slate-600 hover:text-[#0B1120]'
            }`}
          >
            Google
          </button>
          <button
            type="button"
            onClick={() => {
              setAuthMethod('email');
              setError(null);
            }}
            data-testid="auth-tab-email"
            className={`py-1.5 px-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
              authMethod === 'email'
                ? 'bg-white text-[#0B1120] shadow-xs'
                : 'text-slate-600 hover:text-[#0B1120]'
            }`}
          >
            Email Code
          </button>
        </div>

        {/* GOOGLE SIGN IN */}
        {authMethod === 'google' && (
          <div className="space-y-3">
            <button
              type="button"
              disabled={isLoading}
              onClick={handleContinueWithGoogle}
              data-testid="continue-with-google-btn"
              className="w-full flex items-center justify-center gap-2.5 py-2.5 px-4 bg-white hover:bg-[#FAFBFD] active:bg-[#F1F5F9] border border-[#DCE3EE] rounded-xl shadow-2xs transition-colors cursor-pointer disabled:opacity-50"
            >
              {isGoogleLoading ? (
                <>
                  <RotateCcw className="w-4 h-4 animate-spin text-[#1E3A8A]" />
                  <span className="text-xs font-semibold text-[#0B1120]">
                    Signing in with Google...
                  </span>
                </>
              ) : (
                <>
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-8.97z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.3 0 6.08-1.09 8.11-2.96l-3.88-3.05c-1.1.74-2.51 1.18-4.23 1.18-3.26 0-6.02-2.2-7-5.16H1.01v3.14C3.05 21.2 7.21 24 12 24z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5 14.01c-.25-.74-.39-1.54-.39-2.36s.14-1.62.39-2.36V6.15H1.01C.37 7.43 0 8.87 0 11.65s.37 4.22 1.01 5.5l3.99-3.14z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.79 0 3.41.62 4.68 1.83l3.51-3.51C18.07 1.19 15.3 0 12 0 7.21 0 3.05 2.8 1.01 6.85l3.99 3.14C5.98 6.95 8.74 4.75 12 4.75z"
                    />
                  </svg>
                  <span className="text-xs font-semibold text-[#0B1120]">
                    Continue with Google
                  </span>
                </>
              )}
            </button>

            {orcidConfigured && (
              <button
                type="button"
                disabled={isLoading}
                onClick={() => {
                  setAuthMethod('orcid');
                  setError(null);
                }}
                className="w-full py-2 px-3 text-xs font-medium text-slate-600 hover:text-[#0B1120] bg-[#FAFBFD] hover:bg-[#F1F5F9] border border-[#E2E7F0] rounded-xl transition-colors cursor-pointer"
              >
                Continue with ORCID
              </button>
            )}
          </div>
        )}

        {/* EMAIL VERIFICATION CODE */}
        {authMethod === 'email' && (
          <div className="space-y-3">
            {emailStep === 'enter_email' ? (
              <form onSubmit={handleSendVerificationCode} className="space-y-3">
                <div>
                  <label htmlFor="researcher-email-input" className="block text-xs font-semibold text-slate-700 mb-1">
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="researcher-email-input"
                      data-testid="email-auth-input"
                      type="email"
                      required
                      autoFocus
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (error) setError(null);
                      }}
                      placeholder="researcher@university.edu"
                      className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-[#DCE3EE] rounded-lg text-[#0B1120] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15 focus:border-[#1E3A8A]"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isSendingCode || !email.trim()}
                  data-testid="send-verification-code-btn"
                  className="w-full py-2.5 px-3 text-xs font-semibold text-white bg-[#0B1120] hover:bg-[#1E3A8A] rounded-xl transition-colors flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  {isSendingCode ? <span>Sending Code...</span> : <span>Send Verification Code</span>}
                </button>
              </form>
            ) : (
              <form onSubmit={handleVerifyCode} className="space-y-3">
                <div>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <label htmlFor="verification-code-input" className="font-semibold text-slate-700">
                      Verification Code
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setEmailStep('enter_email');
                        setCode('');
                        setError(null);
                      }}
                      className="text-[#1E3A8A] hover:underline text-[11px] font-medium cursor-pointer"
                    >
                      Change email
                    </button>
                  </div>
                  <div className="relative">
                    <KeyRound className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={codeInputRef}
                      id="verification-code-input"
                      data-testid="email-otp-input"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={code}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, '').slice(0, 6);
                        setCode(val);
                        if (error) setError(null);
                        if (val.length === 6) {
                          setTimeout(() => void handleVerifyCode(undefined, val), 50);
                        }
                      }}
                      placeholder="••••••"
                      className="w-full pl-9 pr-3 py-2 text-center text-base font-mono font-bold tracking-widest bg-white border border-[#DCE3EE] rounded-lg text-[#0B1120] placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-[#1E3A8A]/15 focus:border-[#1E3A8A]"
                    />
                  </div>
                  {receivedCodeHint && (
                    <div className="mt-2 p-2.5 bg-[#EFF4FF] border border-[#C7D8F8] rounded-lg flex items-center justify-between text-[11px] text-[#0B1120]">
                      <span>Code: <strong className="font-mono text-[#1E3A8A]">{receivedCodeHint}</strong></span>
                      <button
                        type="button"
                        onClick={() => {
                          setCode(receivedCodeHint);
                          if (error) setError(null);
                          if (receivedCodeHint.length === 6) {
                            void handleVerifyCode(undefined, receivedCodeHint);
                          }
                        }}
                        className="text-[#1E3A8A] font-semibold hover:underline cursor-pointer"
                      >
                        Auto-fill
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={isVerifyingCode || code.length !== 6}
                  data-testid="verify-code-submit-btn"
                  className="w-full py-2.5 px-3 text-xs font-semibold text-white bg-[#0B1120] hover:bg-[#1E3A8A] rounded-xl transition-colors flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  {isVerifyingCode ? <span>Verifying...</span> : <span>Verify &amp; Sign In</span>}
                </button>
              </form>
            )}
          </div>
        )}

        {/* OPTIONAL ORCID OAUTH (only when configured on server) */}
        {authMethod === 'orcid' && orcidConfigured && (
          <form onSubmit={handleContinueWithOrcid} className="space-y-3">
            <button
              type="submit"
              disabled={isLoading}
              data-testid="continue-with-orcid-btn"
              className="w-full flex items-center justify-center gap-2.5 py-2.5 px-4 bg-white hover:bg-[#FAFBFD] border border-[#DCE3EE] rounded-xl transition-colors cursor-pointer disabled:opacity-50"
            >
              {isOrcidOAuthLoading ? (
                <>
                  <RotateCcw className="w-4 h-4 animate-spin text-[#1E3A8A]" />
                  <span className="text-xs font-semibold text-[#1E3A8A]">
                    Verifying with ORCID...
                  </span>
                </>
              ) : (
                <>
                  <span className="w-4 h-4 rounded-full bg-[#A6CE39] text-[#283800] flex items-center justify-center font-black text-[9px] leading-none shrink-0">
                    iD
                  </span>
                  <span className="text-xs font-semibold text-[#1E3A8A]">
                    Continue with ORCID
                  </span>
                </>
              )}
            </button>
          </form>
        )}

        {successMessage && !error && (
          <div className="flex items-center gap-2 text-xs text-[#0F766E] bg-[#F0FDFA] border border-[#CCFBF1] rounded-lg px-3 py-2">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[#0F766E]" />
            <span>{successMessage}</span>
          </div>
        )}

        {unauthorizedHostname && !error && (
          <div className="space-y-2 text-xs text-slate-700 bg-[#F8FAFC] border border-[#DCE3EE] rounded-lg px-3 py-2.5">
            <p className="font-semibold text-[#0B1120]">
              Authorize this preview domain in Firebase
            </p>
            <p className="text-[11px] leading-relaxed text-slate-600">
              Add this hostname under Firebase Console &rarr; Authentication &rarr; Settings &rarr; Authorized domains for <span className="font-mono font-medium text-[#0B1120]">scholarlens-analytics</span>:
            </p>
            <div className="flex items-center gap-1.5">
              <code className="flex-1 truncate px-2 py-1 text-[10px] font-mono bg-white border border-[#DCE3EE] rounded text-[#0B1120]">
                {unauthorizedHostname}
              </code>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(unauthorizedHostname);
                  setCopiedDomain(true);
                  window.setTimeout(() => setCopiedDomain(false), 1800);
                }}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#0B1120] bg-white hover:bg-[#F1F5F9] border border-[#DCE3EE] rounded transition-colors cursor-pointer shrink-0"
              >
                {copiedDomain ? (
                  <>
                    <Check className="w-3 h-3 text-[#0F766E]" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
            <div className="flex items-center justify-between pt-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setUnauthorizedHostname(null);
                  setAuthMethod('email');
                }}
                className="text-[#1E3A8A] font-semibold hover:underline cursor-pointer"
              >
                Use Email Code now
              </button>
              <button
                type="button"
                onClick={() => {
                  setUnauthorizedHostname(null);
                  void handleContinueWithGoogle();
                }}
                className="text-slate-600 hover:text-[#0B1120] font-medium cursor-pointer"
              >
                Try again
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 text-xs text-[#BE123C] bg-[#FFF1F2] border border-[#FECDD3] rounded-lg px-3 py-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#BE123C]" />
            <span className="flex-1">{error}</span>
          </div>
        )}
      </div>
    </div>
  );
};
