import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/authState';
import { usePreferences } from '../contexts/preferencesState';
import { validateStrongPassword } from '../utils/phoneValidation';

interface ChangePasswordModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ChangePasswordModal: React.FC<ChangePasswordModalProps> = ({ isOpen, onClose }) => {
  const { changeOwnPassword } = useAuth();
  const { t } = usePreferences();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (!isOpen) return null;

  const strength = validateStrongPassword(newPassword);

  const handleClose = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowCurrent(false);
    setShowNew(false);
    setError(null);
    setSuccess(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    setError(null);
    setSuccess(null);

    if (!currentPassword) {
      setError(t('errEnterCurrentPassword'));
      return;
    }
    if (!newPassword) {
      setError(t('errEnterNewPassword'));
      return;
    }
    if (newPassword === currentPassword) {
      setError(t('errPasswordSameAsCurrent'));
      return;
    }
    if (!strength.valid) {
      setError(t('errStrongPasswordRequired'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t('errPasswordMismatch'));
      return;
    }
    if (!changeOwnPassword) {
      setError(t('errPasswordHandlerUnavailable'));
      return;
    }

    setSubmitting(true);
    const res = await changeOwnPassword(currentPassword, newPassword);
    setSubmitting(false);

    if (!res.success) {
      setError(res.error || t('errPasswordHandlerUnavailable'));
      return;
    }

    setSuccess(t('changePasswordSuccessMsg'));
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="change-password-modal-title"
      data-testid="change-password-modal"
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3
              id="change-password-modal-title"
              className="text-base font-bold text-[#17213B] dark:text-white flex items-center gap-2"
            >
              <ShieldCheck className="w-4 h-4 text-[#174E50] dark:text-teal-400" />
              <span>{t('changePasswordModalTitle')}</span>
            </h3>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
              {t('changePasswordModalSubtitle')}
            </p>
          </div>
          <button
            type="button"
            aria-label={t('cancel')}
            onClick={handleClose}
            className="p-1.5 rounded-lg text-[#7B8794] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            data-testid="change-password-error"
            className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div
            role="status"
            data-testid="change-password-success"
            className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs flex items-start gap-2"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{success}</span>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-3.5 text-xs">
          <div>
            <label
              htmlFor="currentPasswordInput"
              className="block font-semibold text-[#26334A] dark:text-slate-300 mb-1"
            >
              {t('currentPasswordLabel')}
            </label>
            <div className="relative">
              <Lock className="w-3.5 h-3.5 absolute start-3 top-3 text-[#7B8794] pointer-events-none" />
              <input
                id="currentPasswordInput"
                data-testid="current-password-input"
                type={showCurrent ? 'text' : 'password'}
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                disabled={submitting}
                className="w-full ps-9 pe-10 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-[#F8F7F2] dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50]"
              />
              <button
                type="button"
                aria-label={showCurrent ? t('hidePassword') : t('showPassword')}
                onClick={() => setShowCurrent((prev) => !prev)}
                className="absolute end-2 top-1/2 -translate-y-1/2 p-1 text-[#64748B] hover:text-[#17213B] dark:text-slate-400 cursor-pointer"
              >
                {showCurrent ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="changeNewPasswordInput"
              className="block font-semibold text-[#26334A] dark:text-slate-300 mb-1"
            >
              {t('newPasswordLabel')}
            </label>
            <div className="relative">
              <Lock className="w-3.5 h-3.5 absolute start-3 top-3 text-[#7B8794] pointer-events-none" />
              <input
                id="changeNewPasswordInput"
                data-testid="new-password-input"
                type={showNew ? 'text' : 'password'}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                disabled={submitting}
                className="w-full ps-9 pe-10 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-[#F8F7F2] dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50]"
              />
              <button
                type="button"
                aria-label={showNew ? t('hidePassword') : t('showPassword')}
                onClick={() => setShowNew((prev) => !prev)}
                className="absolute end-2 top-1/2 -translate-y-1/2 p-1 text-[#64748B] hover:text-[#17213B] dark:text-slate-400 cursor-pointer"
              >
                {showNew ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>

            <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-1.5 text-[10px]">
              {[
                { ok: strength.hasMinLength, label: t('passwordReqMinLength') },
                { ok: strength.hasLetter, label: t('passwordReqLetter') },
                { ok: strength.hasNumber, label: t('passwordReqNumber') },
              ].map((req) => (
                <span
                  key={req.label}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-semibold ${
                    req.ok
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                      : 'bg-slate-100 text-[#64748B] dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                  <span>{req.label}</span>
                </span>
              ))}
            </div>
          </div>

          <div>
            <label
              htmlFor="changeConfirmPasswordInput"
              className="block font-semibold text-[#26334A] dark:text-slate-300 mb-1"
            >
              {t('confirmNewPasswordLabel')}
            </label>
            <input
              id="changeConfirmPasswordInput"
              data-testid="confirm-new-password-input"
              type={showNew ? 'text' : 'password'}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              disabled={submitting}
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-[#F8F7F2] dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[#E6E8E2] dark:border-slate-800">
            <button
              type="button"
              onClick={handleClose}
              disabled={submitting}
              className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              data-testid="submit-change-password-btn"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123E40] text-white font-bold transition cursor-pointer disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{t('updatingPassword')}</span>
                </>
              ) : (
                <span>{t('updatePassword')}</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface ChangePasswordButtonProps {
  variant?: 'icon' | 'pill';
  disabled?: boolean;
  testId?: string;
}

export const ChangePasswordButton: React.FC<ChangePasswordButtonProps> = ({
  variant = 'icon',
  disabled = false,
  testId = 'open-change-password-btn',
}) => {
  const { t } = usePreferences();
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      {variant === 'pill' ? (
        <button
          type="button"
          data-testid={testId}
          disabled={disabled}
          onClick={() => setIsOpen(true)}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123E40] text-white text-xs font-bold transition cursor-pointer disabled:opacity-50"
        >
          <KeyRound className="w-3.5 h-3.5" />
          <span>{t('changePasswordBtn')}</span>
        </button>
      ) : (
        <button
          type="button"
          data-testid={testId}
          title={t('changePasswordBtn')}
          aria-label={t('changePasswordBtn')}
          disabled={disabled}
          onClick={() => setIsOpen(true)}
          className="p-2 rounded-full bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 text-[#64748B] dark:text-slate-300 hover:text-[#174E50] dark:hover:text-teal-300 transition shadow-xs disabled:opacity-50 cursor-pointer"
        >
          <KeyRound className="w-3.5 h-3.5" />
        </button>
      )}
      <ChangePasswordModal isOpen={isOpen} onClose={() => setIsOpen(false)} />
    </>
  );
};
