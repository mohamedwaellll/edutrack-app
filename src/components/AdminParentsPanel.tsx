import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Mail,
  Pencil,
  RefreshCw,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import { adminService, type AdminParentAccount } from '../services/adminService';
import { validateEgyptianMobilePhone } from '../utils/phoneValidation';
import type { Student } from '../types/database';

interface AdminParentsPanelProps {
  studentsList: Student[];
  mutationsDisabled?: boolean;
  onGoToLinking?: () => void;
}

export const AdminParentsPanel: React.FC<AdminParentsPanelProps> = ({
  studentsList,
  mutationsDisabled = false,
  onGoToLinking,
}) => {
  const { t } = usePreferences();

  const [parents, setParents] = useState<AdminParentAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // Invite Parent modal
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePhone, setInvitePhone] = useState('');
  const [selectedChildIds, setSelectedChildIds] = useState<string[]>([]);
  const [inviteSubmitting, setInviteSubmitting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteDemoNotice, setInviteDemoNotice] = useState<string | null>(null);
  const [inviteExistingNotice, setInviteExistingNotice] = useState<string | null>(null);

  // Edit parent profile modal
  const [editingParent, setEditingParent] = useState<AdminParentAccount | null>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const loadParents = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await adminService.getParentAccounts();
    if (res.error) {
      setError(res.error);
    } else {
      setParents(res.data ?? []);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    let active = true;
    adminService.getParentAccounts().then((res) => {
      if (!active) return;
      if (res.error) {
        setError(res.error);
      } else {
        setParents(res.data ?? []);
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const toggleChildId = (id: string) => {
    setSelectedChildIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const openInviteModal = () => {
    setInviteName('');
    setInviteEmail('');
    setInvitePhone('');
    setSelectedChildIds([]);
    setInviteError(null);
    setInviteDemoNotice(null);
    setInviteExistingNotice(null);
    setInviteOpen(true);
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inviteSubmitting || mutationsDisabled) return;
    const phoneCheck = validateEgyptianMobilePhone(invitePhone, { required: false });
    if (!phoneCheck.valid) {
      setInviteError(t(phoneCheck.errorKey ?? 'errInvalidEgyptianPhone'));
      return;
    }
    setInviteSubmitting(true);
    setInviteError(null);
    setInviteDemoNotice(null);
    setInviteExistingNotice(null);

    const redirectTo =
      typeof window !== 'undefined' ? `${window.location.origin}/reset-password` : undefined;

    const res = await adminService.invitePortalUser({
      role: 'parent',
      email: inviteEmail,
      fullName: inviteName,
      phone: invitePhone || null,
      studentIds: selectedChildIds,
      redirectTo,
    });

    setInviteSubmitting(false);
    if (res.error) {
      setInviteError(res.error);
      return;
    }

    const payload = res.data;
    if (!payload) {
      setInviteError('Unexpected response from invitation service.');
      return;
    }

    if (payload.code === 'DEMO_MODE_UNSUPPORTED') {
      setInviteDemoNotice(payload.message || t('demoInviteUnsupportedNotice', { name: inviteName }));
      return;
    }

    if (payload.code === 'EXISTING_ACCOUNT') {
      setInviteExistingNotice(
        t('errExistingAccountForTeacher', {
          email: payload.email || inviteEmail,
          role: payload.existingRole || 'account',
        })
      );
      return;
    }

    if (!payload.ok) {
      setInviteError(payload.message || 'Failed to invite parent account.');
      return;
    }

    setInviteOpen(false);
    setBannerSuccess(t('portalInviteSuccessMsg', { email: payload.email || inviteEmail }));
    await loadParents();
  };

  const openEditModal = (parent: AdminParentAccount) => {
    setEditingParent(parent);
    setEditName(parent.full_name);
    setEditPhone(parent.phone || '');
    setEditError(null);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingParent || editSubmitting || mutationsDisabled) return;
    const phoneCheck = validateEgyptianMobilePhone(editPhone, { required: false });
    if (!phoneCheck.valid) {
      setEditError(t(phoneCheck.errorKey ?? 'errInvalidEgyptianPhone'));
      return;
    }
    setEditSubmitting(true);
    setEditError(null);

    const res = await adminService.updateUserProfile({
      userId: editingParent.id,
      full_name: editName,
      phone: editPhone || null,
    });

    setEditSubmitting(false);
    if (res.error) {
      setEditError(res.error);
      return;
    }

    setEditingParent(null);
    await loadParents();
  };

  return (
    <div data-testid="admin-parents-panel" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#17213B] dark:text-white">{t('parentAccountsHeading')}</h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadParents()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] text-[#26334A] dark:text-slate-200 hover:bg-[#F8F7F2] dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{t('retry')}</span>
          </button>
          <button
            type="button"
            data-testid="invite-parent-open-btn"
            onClick={openInviteModal}
            disabled={mutationsDisabled}
            className="inline-flex items-center gap-1.5 text-xs font-bold px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white transition shadow-xs cursor-pointer disabled:opacity-50"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>{t('inviteParentAccountBtn')}</span>
          </button>
        </div>
      </div>

      {bannerSuccess && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{bannerSuccess}</span>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-3">
        {loading ? (
          <p className="text-xs text-[#64748B] dark:text-slate-400 py-4 text-center">{t('loadingPlaceholder')}</p>
        ) : parents.length === 0 ? (
          <p className="text-xs text-[#64748B] dark:text-slate-400 py-6 text-center">{t('noParentAccountsYet')}</p>
        ) : (
          <div className="space-y-3">
            {parents.map((parent) => (
              <div
                key={parent.id}
                data-testid={`parent-account-row-${parent.id}`}
                className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-4 flex flex-wrap items-start justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-[#17213B] dark:text-white">{parent.full_name}</span>
                    <span className="text-xs text-[#64748B] dark:text-slate-400 flex items-center gap-1">
                      <Mail className="w-3 h-3" />
                      {parent.email}
                    </span>
                    {parent.phone && (
                      <span dir="ltr" className="text-xs font-mono text-[#64748B] dark:text-slate-400">
                        {parent.phone}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400 flex items-center gap-1">
                      <Users className="w-3 h-3" />
                      {t('linkedChildrenLabel')}:
                    </span>
                    {parent.children.length === 0 ? (
                      <span className="text-[11px] text-[#64748B] dark:text-slate-400">—</span>
                    ) : (
                      parent.children.map((child) => (
                        <span
                          key={child.student_id}
                          className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white dark:bg-slate-800 border border-[#E6E8E2] dark:border-slate-700 text-[#17213B] dark:text-slate-200"
                        >
                          {child.full_name} ({child.student_code})
                        </span>
                      ))
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid={`edit-parent-btn-${parent.id}`}
                  onClick={() => openEditModal(parent)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>{t('editActionBtn')}</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Invite Parent Modal */}
      {inviteOpen && (
        <div
          data-testid="invite-parent-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#17213B] dark:text-white">{t('inviteParentModalTitle')}</h3>
              <button
                type="button"
                onClick={() => setInviteOpen(false)}
                className="p-1.5 rounded-lg text-[#64748B] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {inviteDemoNotice && (
              <div
                data-testid="invite-parent-demo-notice"
                className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs space-y-2"
              >
                <p>{inviteDemoNotice}</p>
                {onGoToLinking && (
                  <button
                    type="button"
                    onClick={() => {
                      setInviteOpen(false);
                      onGoToLinking();
                    }}
                    className="underline font-bold cursor-pointer"
                  >
                    {t('reviewManualLinkBtn')}
                  </button>
                )}
              </div>
            )}

            {inviteExistingNotice && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs space-y-2">
                <p>{inviteExistingNotice}</p>
                {onGoToLinking && (
                  <button
                    type="button"
                    onClick={() => {
                      setInviteOpen(false);
                      onGoToLinking();
                    }}
                    className="underline font-bold cursor-pointer"
                  >
                    {t('reviewManualLinkBtn')}
                  </button>
                )}
              </div>
            )}

            {inviteError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {inviteError}
              </div>
            )}

            <form onSubmit={(e) => void handleInviteSubmit(e)} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="inviteParentNameInput">
                  {t('parentFullNameLabel')}
                </label>
                <input
                  id="inviteParentNameInput"
                  type="text"
                  required
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="inviteParentEmailInput">
                  {t('parentEmailLabel')}
                </label>
                <input
                  id="inviteParentEmailInput"
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="inviteParentPhoneInput">
                  {t('parentPhoneOptionalLabel')}
                </label>
                <input
                  id="inviteParentPhoneInput"
                  type="tel"
                  value={invitePhone}
                  onChange={(e) => setInvitePhone(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                />
              </div>

              {studentsList.length > 0 && (
                <div>
                  <p className="font-semibold text-[#64748B] dark:text-slate-300 mb-1.5">
                    {t('selectChildrenToLinkLabel')}
                  </p>
                  <div className="max-h-36 overflow-y-auto space-y-1.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 p-2.5 bg-[#F8F7F2]/60 dark:bg-[#0D1520]">
                    {studentsList.map((st) => (
                      <label key={st.id} className="flex items-center gap-2 cursor-pointer text-xs">
                        <input
                          type="checkbox"
                          checked={selectedChildIds.includes(st.id)}
                          onChange={() => toggleChildId(st.id)}
                        />
                        <span className="text-[#17213B] dark:text-slate-200">
                          {st.full_name} ({st.student_code})
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setInviteOpen(false)}
                  className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  data-testid="invite-parent-submit-btn"
                  disabled={inviteSubmitting}
                  className="px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {inviteSubmitting ? t('sendingInviteActionBtn') : t('sendInviteActionBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Parent Profile Modal */}
      {editingParent && (
        <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#17213B] dark:text-white">{t('editProfileModalTitle')}</h3>
              <button
                type="button"
                onClick={() => setEditingParent(null)}
                className="p-1.5 rounded-lg text-[#64748B] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {editError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {editError}
              </div>
            )}
            <form onSubmit={(e) => void handleEditSubmit(e)} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="editParentNameInput">
                  {t('parentFullNameLabel')}
                </label>
                <input
                  id="editParentNameInput"
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="editParentPhoneInput">
                  {t('parentPhoneOptionalLabel')}
                </label>
                <input
                  id="editParentPhoneInput"
                  type="tel"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingParent(null)}
                  className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  data-testid="edit-parent-submit-btn"
                  disabled={editSubmitting}
                  className="px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {t('saveClassChangesBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
