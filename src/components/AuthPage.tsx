import React, { useEffect, useRef, useState } from 'react';
import {
  Lock,
  Mail,
  AlertCircle,
  Loader2,
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  Info,
  QrCode,
  ShieldCheck,
  Clock,
  Users,
  BookOpen,
  ClipboardCheck,
  Eye,
  EyeOff,
  Phone,
  User as UserIcon,
  MailCheck,
  Send,
} from 'lucide-react';
import { useAuth } from '../contexts/authState';
import { usePreferences } from '../contexts/preferencesState';
import type { TranslationKey } from '../i18n/translations';
import { validateEgyptianMobilePhone, validateStrongPassword } from '../utils/phoneValidation';
import { BrandMark } from './BrandMark';
import { DisplayControls } from './DisplayControls';
import centerHeroImg from '../assets/center-hero.jpg';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type AuthFeedback = { key: TranslationKey; vars?: Record<string, string | number> } | { raw: string } | null;

export const AuthPage: React.FC = () => {
  const {
    signIn,
    signUpWithPassword,
    resendVerificationEmail,
    signInWithGoogle,
    requestPasswordReset,
    clearAuthFeedback,
    authNotice,
    authInitialView = 'sign_in',
    isLocalDemoMode = false,
    loading,
    error: authError,
  } = useAuth();
  const { t, language } = usePreferences();

  const [view, setView] = useState<'sign_in' | 'sign_up' | 'verify_email' | 'forgot_password'>(
    () => authInitialView
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<AuthFeedback>(null);
  const [submitting, setSubmitting] = useState(false);

  const [signUpRole, setSignUpRole] = useState<'student' | 'parent'>('student');
  const [signUpFullName, setSignUpFullName] = useState('');
  const [signUpPhone, setSignUpPhone] = useState('');
  const [signUpPassword, setSignUpPassword] = useState('');
  const [signUpConfirmPassword, setSignUpConfirmPassword] = useState('');
  const [showSignUpPassword, setShowSignUpPassword] = useState(false);
  const [signUpSubmitting, setSignUpSubmitting] = useState(false);
  const [signUpError, setSignUpError] = useState<AuthFeedback>(null);

  const [pendingVerificationEmail, setPendingVerificationEmail] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendingVerification, setResendingVerification] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState<AuthFeedback>(null);
  const [verifyError, setVerifyError] = useState<AuthFeedback>(null);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);

  const [resetSuccessMessage, setResetSuccessMessage] = useState<AuthFeedback>(null);
  const [resetError, setResetError] = useState<AuthFeedback>(null);
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const resetInFlightRef = useRef(false);
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const resetEmailInputRef = useRef<HTMLInputElement | null>(null);
  const signUpFullNameRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [resendCooldown]);

  const localizeAuthError = (rawError: string | null): string | null => {
    if (!rawError || language !== 'ar') return rawError;
    const normalized = rawError.trim().toLowerCase();
    if (normalized === 'invalid login credentials') {
      return t('errInvalidCredentials');
    }
    if (
      normalized.includes('pglite') ||
      normalized.includes('password reset is not supported in local') ||
      normalized.includes('local demo bridge')
    ) {
      return t('errLocalDemoResetUnavailable');
    }
    if (normalized === 'failed to authenticate') {
      return t('errFailedAuth');
    }
    if (normalized.includes('failed to fetch') || normalized.includes('networkerror')) {
      return t('errNetworkFetch');
    }
    return rawError;
  };

  const resolveFeedback = (feedback: AuthFeedback): string | null => {
    if (!feedback) return null;
    if ('key' in feedback) return t(feedback.key, feedback.vars);
    return localizeAuthError(feedback.raw);
  };

  const focusAuthCard = () => {
    const target =
      view === 'forgot_password'
        ? resetEmailInputRef.current
        : view === 'sign_up'
          ? signUpFullNameRef.current
          : emailInputRef.current;
    if (target) {
      target.focus();
      target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }
  };

  const handleOpenForgotPassword = () => {
    setLocalError(null);
    setResetError(null);
    setResetSuccessMessage(null);
    clearAuthFeedback?.();
    setView('forgot_password');
  };

  const handleBackToSignIn = () => {
    setResetError(null);
    setResetSuccessMessage(null);
    setSignUpError(null);
    setVerifyError(null);
    setVerifyNotice(null);
    setLocalError(null);
    clearAuthFeedback?.();
    setView('sign_in');
  };

  const handleSwitchToSignUp = () => {
    setLocalError(null);
    setSignUpError(null);
    setResetError(null);
    setResetSuccessMessage(null);
    clearAuthFeedback?.();
    setView('sign_up');
  };

  const handleSignUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (signUpSubmitting || loading) return;

    setSignUpError(null);

    const trimmedName = signUpFullName.trim();
    if (trimmedName.length < 2) {
      setSignUpError({ key: 'errEnterFullName' });
      return;
    }

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail) {
      setSignUpError({ key: 'errEnterEmail' });
      return;
    }
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setSignUpError({ key: 'errInvalidEmail' });
      return;
    }

    const phoneValidation = validateEgyptianMobilePhone(signUpPhone, { required: true });
    if (!phoneValidation.valid) {
      setSignUpError({ key: phoneValidation.errorKey ?? 'errInvalidEgyptianPhone' });
      return;
    }

    const pwStrength = validateStrongPassword(signUpPassword);
    if (!pwStrength.valid) {
      setSignUpError({ key: 'errStrongPasswordRequired' });
      return;
    }
    if (signUpPassword !== signUpConfirmPassword) {
      setSignUpError({ key: 'errPasswordMismatch' });
      return;
    }

    if (!signUpWithPassword) {
      setSignUpError({ key: 'resetServiceUnavailable' });
      return;
    }

    setSignUpSubmitting(true);
    try {
      const res = await signUpWithPassword({
        fullName: trimmedName,
        email: trimmedEmail,
        password: signUpPassword,
        phone: signUpPhone.trim(),
        role: signUpRole,
      });

      if (!res.success) {
        setSignUpError(res.error ? { raw: res.error } : { key: 'errFailedAuth' });
        return;
      }

      if (res.needsEmailVerification) {
        setPendingVerificationEmail(trimmedEmail);
        setVerifyError(null);
        setVerifyNotice(null);
        setResendCooldown(60);
        setSignUpPassword('');
        setSignUpConfirmPassword('');
        setView('verify_email');
      }
    } finally {
      setSignUpSubmitting(false);
    }
  };

  const handleResendVerification = async (targetEmail: string) => {
    if (resendingVerification || resendCooldown > 0) return;
    if (!resendVerificationEmail) {
      setVerifyError({ key: 'resetServiceUnavailable' });
      return;
    }
    setVerifyError(null);
    setVerifyNotice(null);
    setResendingVerification(true);
    try {
      const res = await resendVerificationEmail(targetEmail);
      if (!res.success) {
        setVerifyError(res.error ? { raw: res.error } : { key: 'resetGenericError' });
        return;
      }
      setVerifyNotice({ key: 'verificationEmailResentSuccess', vars: { email: targetEmail } });
      setResendCooldown(60);
    } finally {
      setResendingVerification(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (googleSubmitting || submitting || signUpSubmitting || loading) return;
    if (!signInWithGoogle) return;
    setLocalError(null);
    setSignUpError(null);
    setGoogleSubmitting(true);
    try {
      const res = await signInWithGoogle();
      if (!res.success && res.error) {
        if (view === 'sign_up') {
          setSignUpError({ raw: res.error });
        } else {
          setLocalError({ raw: res.error });
        }
      }
    } finally {
      setGoogleSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setLocalError({ key: 'errEnterEmail' });
      return;
    }
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setLocalError({ key: 'errInvalidEmail' });
      return;
    }
    if (!password) {
      setLocalError({ key: 'errEnterPassword' });
      return;
    }

    setSubmitting(true);
    const result = await signIn(trimmedEmail, password);
    setSubmitting(false);

    if (!result.success) {
      setLocalError(result.error ? { raw: result.error } : { key: 'errFailedAuth' });
    }
  };

  const handleRequestResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (resetSubmitting || resetInFlightRef.current || loading) {
      return;
    }

    setResetError(null);
    setResetSuccessMessage(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setResetError({ key: 'errEnterEmail' });
      return;
    }
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setResetError({ key: 'errInvalidEmail' });
      return;
    }

    if (!requestPasswordReset) {
      setResetError({ key: 'resetServiceUnavailable' });
      return;
    }

    resetInFlightRef.current = true;
    setResetSubmitting(true);
    try {
      const result = await requestPasswordReset(trimmedEmail);
      if (result.success) {
        setResetSuccessMessage({ key: 'resetGenericSuccess' });
      } else {
        setResetError(result.error ? { raw: result.error } : { key: 'resetGenericError' });
      }
    } finally {
      resetInFlightRef.current = false;
      setResetSubmitting(false);
    }
  };

  const activeError = resolveFeedback(localError) || localizeAuthError(authError);
  const isUnconfirmedEmailError = Boolean(
    activeError && /email not confirmed|confirm your email/i.test(activeError)
  );
  const localizedResetError = resolveFeedback(resetError);
  const localizedResetSuccessMessage = resolveFeedback(resetSuccessMessage);
  const localizedSignUpError = resolveFeedback(signUpError);
  const localizedVerifyError = resolveFeedback(verifyError);
  const localizedVerifyNotice = resolveFeedback(verifyNotice);
  const liveSignUpPhoneStatus = validateEgyptianMobilePhone(signUpPhone, { required: false });
  const liveSignUpPwStrength = validateStrongPassword(signUpPassword);

  const workflowCards = [
    {
      icon: Users,
      title: t('workflowCardAdminTitle'),
      desc: t('workflowCardAdminDesc'),
      accent: 'bg-[#D8E8DC] text-[#174E50] dark:bg-teal-950/70 dark:text-teal-300',
    },
    {
      icon: QrCode,
      title: t('workflowCardQrTitle'),
      desc: t('workflowCardQrDesc'),
      accent: 'bg-[#E6E1F5] text-[#4C3682] dark:bg-slate-800 dark:text-teal-300',
    },
    {
      icon: BookOpen,
      title: t('workflowCardTeacherTitle'),
      desc: t('workflowCardTeacherDesc'),
      accent: 'bg-[#F2EBDD] text-[#8F5212] dark:bg-amber-950/50 dark:text-amber-300',
    },
    {
      icon: ClipboardCheck,
      title: t('workflowCardFamilyTitle'),
      desc: t('workflowCardFamilyDesc'),
      accent: 'bg-[#DCF2F7] text-[#174E50] dark:bg-cyan-950/50 dark:text-cyan-300',
    },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F7F2] text-[#26334A] dark:bg-[#0B121B] dark:text-slate-100 font-sans">
      {/* Crisp Top Navigation Bar matching editorial reference layout */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#0E1621]/95 border-b border-[#E6E8E2] dark:border-slate-800 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <BrandMark className="w-8 h-8 shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-lg sm:text-xl font-extrabold tracking-tight text-[#17213B] dark:text-white truncate">
                  {t('brandName')}
                </span>
                <span className="hidden sm:inline-block text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#D8E8DC]/70 text-[#174E50] dark:bg-teal-950/80 dark:text-teal-300">
                  {t('brandTagline')}
                </span>
              </div>
            </div>
          </div>

          <nav
            aria-label="Primary"
            className="hidden lg:flex items-center gap-7 text-xs font-bold text-[#475569] dark:text-slate-300"
          >
            <a
              href="#overview"
              className="text-[#174E50] dark:text-teal-300 hover:opacity-80 transition"
            >
              {t('navOverview')}
            </a>
            <a
              href="#portals"
              className="hover:text-[#174E50] dark:hover:text-teal-300 transition"
            >
              {t('navPortals')}
            </a>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <DisplayControls variant="navbar" />
            <button
              type="button"
              onClick={focusAuthCard}
              className="hidden sm:inline-flex items-center justify-center rounded-full bg-[#174E50] hover:bg-[#123E40] dark:bg-[#147477] dark:hover:bg-[#106063] text-white px-4 py-1.5 text-xs font-bold transition shadow-xs cursor-pointer"
            >
              {t('navSignInAction')}
            </button>
          </div>
        </div>
      </header>

      {/* Full-Bleed Darkened Real Center Photography Hero + Immediate Auth Card */}
      <section id="overview" className="scroll-mt-16 relative isolate overflow-hidden bg-[#0E171D]">
        <img
          src={centerHeroImg}
          alt=""
          aria-hidden="true"
          className="absolute inset-0 h-full w-full object-cover object-top brightness-[0.82]"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-b from-[#091217]/90 via-[#0C171E]/80 to-[#081016]/90 dark:from-[#050A0E]/95 dark:via-[#081016]/85 dark:to-[#050A0E]/95"
        />

        <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-8 py-10 lg:py-12 lg:min-h-[746px] grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
          {/* Editorial Center Value Side */}
          <div className="lg:col-span-7 space-y-6 lg:pt-10">
            <div className="edu-page-enter edu-float-slow inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-white/25 bg-black/35 backdrop-blur-sm text-xs font-semibold text-teal-100">
              <span className="w-2 h-2 rounded-full bg-teal-400 shrink-0" />
              <span>{t('heroKicker')}</span>
            </div>

            <h1 className="edu-page-enter edu-stagger-1 text-3xl sm:text-4xl lg:text-[46px] font-extrabold text-white leading-[1.22] tracking-tight max-w-2xl">
              {t('heroTitle')}
            </h1>

            <p className="edu-page-enter edu-stagger-2 text-sm sm:text-base text-slate-200/95 max-w-xl leading-relaxed">
              {t('heroSubtitle')}
            </p>

            {/* Reference-inspired dual pill CTAs */}
            <div className="edu-page-enter edu-stagger-3 flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={focusAuthCard}
                className="rounded-full bg-[#0F766E] hover:bg-[#0D635C] text-white px-6 py-2.5 text-xs sm:text-sm font-bold shadow-sm transition cursor-pointer"
              >
                {t('heroPrimaryCta')}
              </button>
              <a
                href="#portals"
                className="rounded-full border border-white/60 bg-black/30 hover:bg-white/10 text-white px-6 py-2.5 text-xs sm:text-sm font-bold backdrop-blur-sm transition"
              >
                {t('heroSecondaryCta')}
              </a>
            </div>

            {/* Quiet operational highlights strip */}
            <div className="edu-page-enter edu-stagger-3 pt-4 border-t border-white/15 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs text-slate-100 max-w-2xl">
              <div className="flex items-center gap-2.5 rounded-xl bg-black/30 border border-white/15 px-3 py-2 backdrop-blur-sm">
                <span className="w-7 h-7 rounded-lg bg-white/10 border border-white/15 flex items-center justify-center shrink-0 text-teal-300">
                  <QrCode className="w-3.5 h-3.5" />
                </span>
                <span className="font-medium">{t('heroHighlightQr')}</span>
              </div>
              <div className="flex items-center gap-2.5 rounded-xl bg-black/30 border border-white/15 px-3 py-2 backdrop-blur-sm">
                <span className="w-7 h-7 rounded-lg bg-white/10 border border-white/15 flex items-center justify-center shrink-0 text-teal-300">
                  <ShieldCheck className="w-3.5 h-3.5" />
                </span>
                <span className="font-medium">{t('heroHighlightRoles')}</span>
              </div>
              <div className="flex items-center gap-2.5 rounded-xl bg-black/30 border border-white/15 px-3 py-2 backdrop-blur-sm">
                <span className="w-7 h-7 rounded-lg bg-white/10 border border-white/15 flex items-center justify-center shrink-0 text-teal-300">
                  <Clock className="w-3.5 h-3.5" />
                </span>
                <span className="font-medium">{t('heroHighlightSync')}</span>
              </div>
            </div>
          </div>

          {/* Grounded Tactile Auth Card — fixed desktop height eliminates 1px hero/bg shift */}
          <div className="lg:col-span-5 w-full">
            <div className="edu-page-enter edu-stagger-1 bg-white dark:bg-[#131E2B] text-[#26334A] dark:text-slate-100 border border-[#E6E8E2] dark:border-slate-700/80 rounded-2xl p-6 sm:p-7 shadow-2xl lg:h-[650px] lg:overflow-y-auto flex flex-col">
              {view === 'forgot_password' ? (
                <div key="forgot_password" className="edu-view-enter flex-1 flex flex-col">
                  <div className="mb-6">
                    <h2 className="text-2xl font-extrabold text-[#17213B] dark:text-white tracking-tight">
                      {t('resetTitle')}
                    </h2>
                    <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1.5 leading-relaxed">
                      {t('resetSubtitle')}
                    </p>
                  </div>

                  {isLocalDemoMode && (
                    <div
                      data-testid="demo-reset-notice"
                      className="mb-5 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 dark:bg-amber-950/50 dark:border-amber-700/50 dark:text-amber-200 text-xs flex items-start gap-2.5"
                    >
                      <Info className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                      <span className="leading-relaxed">{t('demoResetNotice')}</span>
                    </div>
                  )}

                  {localizedResetError && (
                    <div
                      role="alert"
                      className="mb-5 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 dark:bg-rose-950/50 dark:border-rose-700/50 dark:text-rose-200 text-xs flex items-start gap-2.5"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                      <span className="leading-relaxed">{localizedResetError}</span>
                    </div>
                  )}

                  {localizedResetSuccessMessage && (
                    <div
                      role="status"
                      data-testid="reset-request-sent-banner"
                      className="mb-5 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 dark:bg-emerald-950/50 dark:border-emerald-700/50 dark:text-emerald-200 text-xs flex items-start gap-2.5"
                    >
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400 mt-0.5" />
                      <span className="leading-relaxed">{localizedResetSuccessMessage}</span>
                    </div>
                  )}

                  <form onSubmit={handleRequestResetSubmit} noValidate className="space-y-4">
                    <div>
                      <label
                        className="block text-xs font-bold text-[#26334A] dark:text-slate-200 mb-1.5"
                        htmlFor="resetEmailInput"
                      >
                        {t('emailLabel')}
                      </label>
                      <div dir="ltr" className="relative">
                        <Mail className="w-4 h-4 absolute left-3.5 top-3.5 text-[#7B8794] dark:text-slate-400 pointer-events-none" />
                        <input
                          ref={resetEmailInputRef}
                          id="resetEmailInput"
                          type="email"
                          dir="ltr"
                          autoComplete="email"
                          required
                          placeholder={t('emailPlaceholder')}
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          disabled={resetSubmitting || loading}
                          className="w-full pl-10 pr-4 py-3 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-700 text-[#17213B] dark:text-white placeholder-[#9AA39C] dark:placeholder-slate-500 text-xs text-left focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400 focus:ring-1 focus:ring-[#174E50] dark:focus:ring-teal-400 transition"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      data-testid="send-reset-link-button"
                      disabled={resetSubmitting || loading}
                      className="w-full mt-2 py-3.5 px-4 rounded-xl bg-[#174E50] hover:bg-[#123E40] dark:bg-[#147477] dark:hover:bg-[#106063] text-white font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {resetSubmitting ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>{t('sendingResetLink')}</span>
                        </>
                      ) : (
                        <>
                          <span>{resetError ? t('retrySendResetLink') : t('sendResetLink')}</span>
                          <ArrowRight className="w-4 h-4 rtl:rotate-180" />
                        </>
                      )}
                    </button>
                  </form>

                  <div className="mt-auto pt-5 border-t border-[#E6E8E2] dark:border-slate-800">
                    <button
                      type="button"
                      onClick={handleBackToSignIn}
                      disabled={resetSubmitting}
                      className="w-full py-2 text-xs font-semibold text-[#64748B] hover:text-[#174E50] dark:text-slate-300 dark:hover:text-teal-300 flex items-center justify-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 rtl:rotate-180" />
                      <span>{t('backToSignIn')}</span>
                    </button>
                  </div>
                </div>
              ) : view === 'verify_email' ? (
                <div key="verify_email" data-testid="verify-email-screen" className="edu-view-enter space-y-5 flex-1 flex flex-col">
                  <div className="text-center space-y-3">
                    <div className="w-14 h-14 rounded-2xl bg-[#D8E8DC]/70 dark:bg-teal-950/70 border border-[#A8BDA6]/40 dark:border-teal-800 text-[#174E50] dark:text-teal-300 flex items-center justify-center mx-auto">
                      <MailCheck className="w-7 h-7" />
                    </div>
                    <h2 className="text-xl font-extrabold text-[#17213B] dark:text-white tracking-tight">
                      {t('verifyEmailTitle')}
                    </h2>
                    <p className="text-xs text-[#475569] dark:text-slate-300 leading-relaxed">
                      {t('verifyEmailBody', { email: pendingVerificationEmail || email })}
                    </p>
                    <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                      {t('verifyEmailSpamHint')}
                    </p>
                  </div>

                  {localizedVerifyError && (
                    <div
                      role="alert"
                      className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 dark:bg-rose-950/50 dark:border-rose-700/50 dark:text-rose-200 text-xs flex items-start gap-2.5"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                      <span className="leading-relaxed">{localizedVerifyError}</span>
                    </div>
                  )}

                  {localizedVerifyNotice && (
                    <div
                      role="status"
                      data-testid="verify-email-resent-banner"
                      className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 dark:bg-emerald-950/50 dark:border-emerald-700/50 dark:text-emerald-200 text-xs flex items-start gap-2.5"
                    >
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400 mt-0.5" />
                      <span className="leading-relaxed">{localizedVerifyNotice}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    data-testid="resend-verification-btn"
                    disabled={resendingVerification || resendCooldown > 0}
                    onClick={() => void handleResendVerification(pendingVerificationEmail || email)}
                    className="w-full py-3 px-4 rounded-xl bg-[#174E50] hover:bg-[#123E40] dark:bg-[#147477] dark:hover:bg-[#106063] text-white font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    {resendingVerification ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>{t('resendingVerificationBtn')}</span>
                      </>
                    ) : resendCooldown > 0 ? (
                      <>
                        <Send className="w-3.5 h-3.5" />
                        <span>{t('resendVerificationCooldown', { seconds: resendCooldown })}</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-3.5 h-3.5" />
                        <span>{t('resendVerificationBtn')}</span>
                      </>
                    )}
                  </button>

                  <div className="pt-4 border-t border-[#E6E8E2] dark:border-slate-800">
                    <button
                      type="button"
                      data-testid="verify-back-to-signin-btn"
                      onClick={handleBackToSignIn}
                      className="w-full py-2 text-xs font-semibold text-[#64748B] hover:text-[#174E50] dark:text-slate-300 dark:hover:text-teal-300 flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 rtl:rotate-180" />
                      <span>{t('backToSignIn')}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div
                    role="tablist"
                    aria-label={t('authTabSignIn')}
                    className="relative grid grid-cols-2 p-1 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 mb-4 shrink-0"
                  >
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute top-1 bottom-1 start-1 w-[calc(50%-0.25rem)] rounded-lg bg-white dark:bg-[#131E2B] shadow-xs transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                        view === 'sign_up' ? 'translate-x-full rtl:-translate-x-full' : 'translate-x-0'
                      }`}
                    />
                    <button
                      type="button"
                      role="tab"
                      aria-selected={view === 'sign_in'}
                      data-testid="auth-tab-signin"
                      onClick={handleBackToSignIn}
                      className={`relative z-10 py-2 px-3 rounded-lg text-xs font-bold transition-colors duration-200 cursor-pointer ${
                        view === 'sign_in'
                          ? 'text-[#174E50] dark:text-teal-300'
                          : 'text-[#64748B] dark:text-slate-400 hover:text-[#17213B] dark:hover:text-white'
                      }`}
                    >
                      {t('authTabSignIn')}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={view === 'sign_up'}
                      data-testid="auth-tab-signup"
                      onClick={handleSwitchToSignUp}
                      className={`relative z-10 py-2 px-3 rounded-lg text-xs font-bold transition-colors duration-200 cursor-pointer ${
                        view === 'sign_up'
                          ? 'text-[#174E50] dark:text-teal-300'
                          : 'text-[#64748B] dark:text-slate-400 hover:text-[#17213B] dark:hover:text-white'
                      }`}
                    >
                      {t('authTabSignUp')}
                    </button>
                  </div>

                  {view === 'sign_up' ? (
                    <div key="sign_up" className="edu-view-enter flex-1 flex flex-col">
                      <div className="mb-4">
                        <h2 className="text-2xl font-extrabold text-[#17213B] dark:text-white tracking-tight">
                          {t('signUpTitle')}
                        </h2>
                        <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
                          {t('signUpSubtitle')}
                        </p>
                      </div>

                      {localizedSignUpError && (
                        <div
                          role="alert"
                          data-testid="signup-error-alert"
                          className="mb-3 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 dark:bg-rose-950/50 dark:border-rose-700/50 dark:text-rose-200 text-xs flex items-start gap-2.5"
                        >
                          <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                          <span className="leading-relaxed">{localizedSignUpError}</span>
                        </div>
                      )}

                      <form
                        onSubmit={(e) => void handleSignUpSubmit(e)}
                        noValidate
                        data-testid="signup-form"
                        className="space-y-3"
                      >
                        <div>
                          <span className="block text-xs font-bold text-[#26334A] dark:text-slate-200 mb-1.5">
                            {t('signUpRoleLabel')}
                          </span>
                          <div role="radiogroup" className="grid grid-cols-2 gap-2">
                            {(['student', 'parent'] as const).map((rKey) => {
                              const active = signUpRole === rKey;
                              return (
                                <button
                                  key={rKey}
                                  type="button"
                                  role="radio"
                                  aria-checked={active}
                                  data-testid={`signup-role-${rKey}`}
                                  onClick={() => setSignUpRole(rKey)}
                                  disabled={signUpSubmitting || loading}
                                  className={`py-2 px-3 rounded-xl border text-xs font-bold transition cursor-pointer ${
                                    active
                                      ? 'bg-[#D8E8DC]/70 dark:bg-teal-950/70 border-[#174E50] dark:border-teal-400 text-[#174E50] dark:text-teal-200'
                                      : 'bg-[#F8F7F2] dark:bg-[#0D1520] border-[#E6E8E2] dark:border-slate-700 text-[#64748B] dark:text-slate-300'
                                  }`}
                                >
                                  {rKey === 'student' ? t('signUpRoleStudent') : t('signUpRoleParent')}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div>
                          <label
                            className="block text-xs font-bold text-[#26334A] dark:text-slate-200 mb-1"
                            htmlFor="signUpFullNameInput"
                          >
                            {t('signUpFullNameLabel')}
                          </label>
                          <div className="relative">
                            <UserIcon className="w-4 h-4 absolute start-3.5 top-3 text-[#7B8794] dark:text-slate-400 pointer-events-none" />
                            <input
                              ref={signUpFullNameRef}
                              id="signUpFullNameInput"
                              data-testid="signup-fullname-input"
                              type="text"
                              required
                              placeholder={t('signUpFullNamePlaceholder')}
                              value={signUpFullName}
                              onChange={(e) => setSignUpFullName(e.target.value)}
                              disabled={signUpSubmitting || loading}
                              className="w-full ps-10 pe-4 py-2.5 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-700 text-[#17213B] dark:text-white placeholder-[#9AA39C] dark:placeholder-slate-500 text-xs focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label
                              className="block text-xs font-bold text-[#26334A] dark:text-slate-200 mb-1"
                              htmlFor="signUpEmailInput"
                            >
                              {t('emailLabel')}
                            </label>
                            <div dir="ltr" className="relative">
                              <Mail className="w-4 h-4 absolute left-3.5 top-3 text-[#7B8794] dark:text-slate-400 pointer-events-none" />
                              <input
                                id="signUpEmailInput"
                                data-testid="signup-email-input"
                                type="email"
                                dir="ltr"
                                autoComplete="email"
                                required
                                placeholder={t('emailPlaceholder')}
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                disabled={signUpSubmitting || loading}
                                className="w-full pl-10 pr-3 py-2.5 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-700 text-[#17213B] dark:text-white placeholder-[#9AA39C] dark:placeholder-slate-500 text-xs text-left focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                              />
                            </div>
                          </div>

                          <div>
                            <label
                              className="block text-xs font-bold text-[#26334A] dark:text-slate-200 mb-1"
                              htmlFor="signUpPhoneInput"
                            >
                              {t('signUpPhoneLabel')}
                            </label>
                            <div dir="ltr" className="relative">
                              <Phone className="w-4 h-4 absolute left-3.5 top-3 text-[#7B8794] dark:text-slate-400 pointer-events-none" />
                              <input
                                id="signUpPhoneInput"
                                data-testid="signup-phone-input"
                                type="tel"
                                dir="ltr"
                                required
                                placeholder={t('signUpPhonePlaceholder')}
                                value={signUpPhone}
                                onChange={(e) => setSignUpPhone(e.target.value)}
                                disabled={signUpSubmitting || loading}
                                className={`w-full pl-10 pr-3 py-2.5 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border text-[#17213B] dark:text-white placeholder-[#9AA39C] dark:placeholder-slate-500 text-xs text-left focus:outline-none ${
                                  signUpPhone.trim() && !liveSignUpPhoneStatus.valid
                                    ? 'border-rose-400 focus:border-rose-500'
                                    : 'border-[#E6E8E2] dark:border-slate-700 focus:border-[#174E50] dark:focus:border-teal-400'
                                }`}
                              />
                            </div>
                            {signUpPhone.trim() && (
                              <p
                                data-testid="signup-phone-carrier"
                                className={`mt-1 text-[11px] font-semibold ${
                                  liveSignUpPhoneStatus.valid
                                    ? 'text-emerald-700 dark:text-emerald-300'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {liveSignUpPhoneStatus.valid && liveSignUpPhoneStatus.carrier
                                  ? t('egyptianCarrierBadge', { carrier: liveSignUpPhoneStatus.carrier })
                                  : t('errInvalidEgyptianPhone')}
                              </p>
                            )}
                          </div>
                        </div>

                        <div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label
                                className="block text-xs font-bold text-[#26334A] dark:text-slate-200 mb-1"
                                htmlFor="signUpPasswordInput"
                              >
                                {t('passwordLabel')}
                              </label>
                              <div className="relative">
                                <Lock className="w-4 h-4 absolute start-3.5 top-3 text-[#7B8794] dark:text-slate-400 pointer-events-none" />
                                <input
                                  id="signUpPasswordInput"
                                  data-testid="signup-password-input"
                                  type={showSignUpPassword ? 'text' : 'password'}
                                  autoComplete="new-password"
                                  required
                                  placeholder="••••••••••••"
                                  value={signUpPassword}
                                  onChange={(e) => setSignUpPassword(e.target.value)}
                                  disabled={signUpSubmitting || loading}
                                  className="w-full ps-10 pe-10 py-2.5 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-700 text-[#17213B] dark:text-white placeholder-[#9AA39C] dark:placeholder-slate-500 text-xs focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                                />
                                <button
                                  type="button"
                                  aria-label={showSignUpPassword ? t('hidePassword') : t('showPassword')}
                                  onClick={() => setShowSignUpPassword((prev) => !prev)}
                                  className="absolute end-2 top-1/2 -translate-y-1/2 p-1 text-[#64748B] hover:text-[#17213B] dark:text-slate-400 cursor-pointer"
                                >
                                  {showSignUpPassword ? (
                                    <EyeOff className="w-4 h-4" />
                                  ) : (
                                    <Eye className="w-4 h-4" />
                                  )}
                                </button>
                              </div>
                            </div>

                            <div>
                              <label
                                className="block text-xs font-bold text-[#26334A] dark:text-slate-200 mb-1"
                                htmlFor="signUpConfirmPasswordInput"
                              >
                                {t('confirmNewPasswordLabel')}
                              </label>
                              <input
                                id="signUpConfirmPasswordInput"
                                data-testid="signup-confirm-password-input"
                                type={showSignUpPassword ? 'text' : 'password'}
                                autoComplete="new-password"
                                required
                                placeholder="••••••••••••"
                                value={signUpConfirmPassword}
                                onChange={(e) => setSignUpConfirmPassword(e.target.value)}
                                disabled={signUpSubmitting || loading}
                                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-700 text-[#17213B] dark:text-white placeholder-[#9AA39C] dark:placeholder-slate-500 text-xs focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                              />
                            </div>
                          </div>
                          <div className="mt-1.5 flex flex-wrap gap-1.5 text-[10px]">
                            {[
                              { ok: liveSignUpPwStrength.hasMinLength, label: t('passwordReqMinLength') },
                              { ok: liveSignUpPwStrength.hasLetter, label: t('passwordReqLetter') },
                              { ok: liveSignUpPwStrength.hasNumber, label: t('passwordReqNumber') },
                            ].map((req) => (
                              <span
                                key={req.label}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-semibold ${
                                  req.ok
                                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                                    : 'bg-slate-100 text-[#64748B] dark:bg-slate-800 dark:text-slate-400'
                                }`}
                              >
                                <CheckCircle2 className="w-2.5 h-2.5" />
                                <span>{req.label}</span>
                              </span>
                            ))}
                          </div>
                        </div>

                        <button
                          type="submit"
                          data-testid="signup-submit-btn"
                          disabled={signUpSubmitting || loading}
                          className="w-full mt-1 py-3 px-4 rounded-xl bg-[#174E50] hover:bg-[#123E40] dark:bg-[#147477] dark:hover:bg-[#106063] text-white font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                        >
                          {signUpSubmitting ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>{t('signingUpButton')}</span>
                            </>
                          ) : (
                            <>
                              <span>{t('signUpSubmitBtn')}</span>
                              <ArrowRight className="w-4 h-4 rtl:rotate-180" />
                            </>
                          )}
                        </button>
                      </form>

                      {signInWithGoogle && (
                        <div className="mt-3.5 space-y-2.5">
                          <div className="flex items-center gap-3">
                            <div className="border-t border-[#E6E8E2] dark:border-slate-800 flex-1" />
                            <span className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400 shrink-0">
                              {t('orContinueWithDivider')}
                            </span>
                            <div className="border-t border-[#E6E8E2] dark:border-slate-800 flex-1" />
                          </div>
                          <button
                            type="button"
                            data-testid="google-oauth-btn"
                            disabled={googleSubmitting || signUpSubmitting || loading}
                            onClick={() => void handleGoogleSignIn()}
                            className="w-full py-2.5 px-4 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] hover:bg-[#F8F7F2] dark:hover:bg-slate-800 text-[#17213B] dark:text-white font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
                          >
                            {googleSubmitting ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Mail className="w-4 h-4 text-[#174E50] dark:text-teal-300" />
                            )}
                            <span>{t('continueWithGoogleBtn')}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div key="sign_in" className="edu-view-enter flex-1 flex flex-col">
                      <div className="mb-6">
                        <h2 className="text-2xl font-extrabold text-[#17213B] dark:text-white tracking-tight">
                          {t('signInWelcomeTitle')}
                        </h2>
                        <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1.5">
                          {t('signInWelcomeSubtitle')}
                        </p>
                      </div>

                      {authNotice && (
                        <div
                          role="status"
                          data-testid="auth-notice-banner"
                          className="mb-5 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 dark:bg-emerald-950/50 dark:border-emerald-700/50 dark:text-emerald-200 text-xs flex items-start gap-2.5"
                        >
                          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400 mt-0.5" />
                          <span className="leading-relaxed">{authNotice}</span>
                        </div>
                      )}

                      {activeError && (
                        <div
                          role="alert"
                          className="mb-5 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 dark:bg-rose-950/50 dark:border-rose-700/50 dark:text-rose-200 text-xs space-y-2"
                        >
                          <div className="flex items-start gap-2.5">
                            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                            <span className="leading-relaxed">{activeError}</span>
                          </div>
                          {isUnconfirmedEmailError && email.trim() && resendVerificationEmail && (
                            <button
                              type="button"
                              data-testid="inline-resend-verification-btn"
                              onClick={() => {
                                const trimmed = email.trim().toLowerCase();
                                setPendingVerificationEmail(trimmed);
                                setView('verify_email');
                                void handleResendVerification(trimmed);
                              }}
                              className="ms-6 inline-flex items-center gap-1.5 text-[11px] font-bold text-[#174E50] dark:text-teal-300 underline cursor-pointer"
                            >
                              <Send className="w-3 h-3" />
                              <span>{t('unconfirmedEmailResendAction')}</span>
                            </button>
                          )}
                        </div>
                      )}

                      <form onSubmit={handleSubmit} noValidate className="space-y-4">
                        <div>
                          <label
                            className="block text-xs font-bold text-[#26334A] dark:text-slate-200 mb-1.5"
                            htmlFor="emailInput"
                          >
                            {t('emailLabel')}
                          </label>
                          <div dir="ltr" className="relative">
                            <Mail className="w-4 h-4 absolute left-3.5 top-3.5 text-[#7B8794] dark:text-slate-400 pointer-events-none" />
                            <input
                              ref={emailInputRef}
                              id="emailInput"
                              type="email"
                              dir="ltr"
                              autoComplete="email"
                              required
                              placeholder={t('emailPlaceholder')}
                              value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              disabled={submitting || loading}
                              className="w-full pl-10 pr-4 py-3 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-700 text-[#17213B] dark:text-white placeholder-[#9AA39C] dark:placeholder-slate-500 text-xs text-left focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400 focus:ring-1 focus:ring-[#174E50] dark:focus:ring-teal-400 transition"
                            />
                          </div>
                        </div>

                        <div>
                          <div className="flex items-center justify-between mb-1.5">
                            <label
                              className="block text-xs font-bold text-[#26334A] dark:text-slate-200"
                              htmlFor="passwordInput"
                            >
                              {t('passwordLabel')}
                            </label>
                            <button
                              type="button"
                              onClick={handleOpenForgotPassword}
                              disabled={submitting || loading}
                              className="text-[11px] font-bold text-[#174E50] hover:underline dark:text-teal-300 transition disabled:opacity-50 cursor-pointer"
                            >
                              {t('forgotPasswordLink')}
                            </button>
                          </div>
                          <div className="relative">
                            <Lock className="w-4 h-4 absolute start-3.5 top-3.5 text-[#7B8794] dark:text-slate-400 pointer-events-none" />
                            <input
                              id="passwordInput"
                              type={showPassword ? 'text' : 'password'}
                              autoComplete="current-password"
                              required
                              placeholder="••••••••••••"
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              disabled={submitting || loading}
                              className="w-full ps-10 pe-11 py-3 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-700 text-[#17213B] dark:text-white placeholder-[#9AA39C] dark:placeholder-slate-500 text-xs focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400 focus:ring-1 focus:ring-[#174E50] dark:focus:ring-teal-400 transition"
                            />
                            <button
                              type="button"
                              data-testid="toggle-password-visibility"
                              aria-label={showPassword ? t('hidePassword') : t('showPassword')}
                              aria-pressed={showPassword}
                              onClick={() => setShowPassword((prev) => !prev)}
                              disabled={submitting || loading}
                              className="absolute end-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[#64748B] hover:text-[#17213B] dark:text-slate-400 dark:hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#174E50] dark:focus-visible:ring-teal-400 transition disabled:opacity-50 cursor-pointer"
                            >
                              {showPassword ? (
                                <EyeOff className="w-4 h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={submitting || loading}
                          className="w-full mt-2 py-3.5 px-4 rounded-xl bg-[#174E50] hover:bg-[#123E40] dark:bg-[#147477] dark:hover:bg-[#106063] text-white font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                        >
                          {submitting ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>{t('signingInButton')}</span>
                            </>
                          ) : (
                            <>
                              <span>{t('signInButton')}</span>
                              <ArrowRight className="w-4 h-4 rtl:rotate-180" />
                            </>
                          )}
                        </button>
                      </form>

                      {signInWithGoogle && (
                        <div className="mt-4 space-y-3">
                          <div className="flex items-center gap-3">
                            <div className="border-t border-[#E6E8E2] dark:border-slate-800 flex-1" />
                            <span className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400 shrink-0">
                              {t('orContinueWithDivider')}
                            </span>
                            <div className="border-t border-[#E6E8E2] dark:border-slate-800 flex-1" />
                          </div>
                          <button
                            type="button"
                            data-testid="google-oauth-btn"
                            disabled={googleSubmitting || submitting || loading}
                            onClick={() => void handleGoogleSignIn()}
                            className="w-full py-2.5 px-4 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] hover:bg-[#F8F7F2] dark:hover:bg-slate-800 text-[#17213B] dark:text-white font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
                          >
                            {googleSubmitting ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Mail className="w-4 h-4 text-[#174E50] dark:text-teal-300" />
                            )}
                            <span>{t('continueWithGoogleBtn')}</span>
                          </button>
                        </div>
                      )}

                      <div className="mt-auto pt-5 border-t border-[#E6E8E2] dark:border-slate-800 text-center text-[11px] text-[#64748B] dark:text-slate-400 leading-relaxed">
                        <span>{t('signInFooterNote')}</span>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Center Workflows Strip */}
      <section
        id="portals"
        className="scroll-mt-20 flex-1 bg-[#F8F7F2] dark:bg-[#0B121B] py-12 px-4 sm:px-8 border-t border-[#E6E8E2] dark:border-slate-800/80"
      >
        <div className="max-w-7xl mx-auto space-y-8">
          <div className="max-w-2xl space-y-2">
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#174E50] dark:text-teal-300">
              {t('workflowsSectionKicker')}
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-[#17213B] dark:text-white tracking-tight">
              {t('workflowsSectionTitle')}
            </h2>
            <p className="text-xs sm:text-sm text-[#64748B] dark:text-slate-400 leading-relaxed">
              {t('workflowsSectionDesc')}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {workflowCards.map((card) => {
              const Icon = card.icon;
              return (
                <article
                  key={card.title}
                  className="edu-card-hover bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 rounded-2xl p-5 space-y-3 shadow-xs"
                >
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${card.accent}`}>
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="text-sm font-extrabold text-[#17213B] dark:text-white">
                    {card.title}
                  </h3>
                  <p className="text-xs text-[#64748B] dark:text-slate-400 leading-relaxed">
                    {card.desc}
                  </p>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* Grounded Footer */}
      <footer className="border-t border-[#E6E8E2] dark:border-slate-800 bg-white dark:bg-[#0E1621] py-5 px-4 text-center text-xs text-[#64748B] dark:text-slate-400">
        {t('loginFooterText')}
      </footer>
    </div>
  );
};

export default AuthPage;
