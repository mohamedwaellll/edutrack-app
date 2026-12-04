import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FileText,
  Mail,
  Megaphone,
  Paperclip,
  Pin,
  RefreshCw,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import {
  communicationService,
  formatCommunicationFileSize,
  type AnnouncementItem,
  type AnnouncementScope,
  type DirectContactItem,
  type DirectThreadMessagesPayload,
  type DirectThreadSummary,
} from '../services/communicationService';
import { formatCairoDateTime } from '../services/portalPayloadValidation';

interface CommunicationCenterPanelProps {
  role: 'admin' | 'teacher' | 'student' | 'parent';
  userId: string | null;
  groups?: Array<{ id: string; name: string }>;
  disabled?: boolean;
}

export const CommunicationCenterPanel: React.FC<CommunicationCenterPanelProps> = ({
  role,
  userId,
  groups = [],
  disabled = false,
}) => {
  const { language, t } = usePreferences();
  const [subTab, setSubTab] = useState<'announcements' | 'messages'>('announcements');

  // Announcements state
  const [annLoading, setAnnLoading] = useState(Boolean(userId));
  const [annError, setAnnError] = useState<string | null>(null);
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>([]);
  const [annScope, setAnnScope] = useState<AnnouncementScope>(role === 'teacher' ? 'group' : 'all');
  const [annGroupId, setAnnGroupId] = useState<string>(groups[0]?.id ?? '');
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annPinned, setAnnPinned] = useState(false);
  const [annFile, setAnnFile] = useState<File | null>(null);
  const [annPublishing, setAnnPublishing] = useState(false);
  const annFileInputRef = useRef<HTMLInputElement | null>(null);

  // Direct Messages state
  const [dmLoading, setDmLoading] = useState(Boolean(userId));
  const [dmError, setDmError] = useState<string | null>(null);
  const [contacts, setContacts] = useState<DirectContactItem[]>([]);
  const [threads, setThreads] = useState<DirectThreadSummary[]>([]);
  const [selectedPartnerId, setSelectedPartnerId] = useState<string>('');
  const [activeThread, setActiveThread] = useState<DirectThreadMessagesPayload | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [dmBody, setDmBody] = useState('');
  const [dmFile, setDmFile] = useState<File | null>(null);
  const [dmSending, setDmSending] = useState(false);
  const dmFileInputRef = useRef<HTMLInputElement | null>(null);

  const reloadAnnouncements = useCallback(async () => {
    if (!userId) return;
    setAnnLoading(true);
    setAnnError(null);
    const res = await communicationService.getAnnouncements(30);
    setAnnLoading(false);
    if (res.error || !res.data) {
      setAnnError(res.error || 'Unable to load announcements.');
      return;
    }
    setAnnouncements(res.data);
  }, [userId]);

  const reloadMessagesMeta = useCallback(async () => {
    if (!userId) return;
    setDmLoading(true);
    setDmError(null);
    const [cRes, tRes] = await Promise.all([
      communicationService.getDirectContacts(),
      communicationService.getDirectThreads(),
    ]);
    setDmLoading(false);
    if (cRes.error || !cRes.data) {
      setDmError(cRes.error || 'Unable to load contacts.');
    } else {
      setContacts(cRes.data);
    }
    if (tRes.error || !tRes.data) {
      setDmError((prev) => prev || tRes.error || 'Unable to load threads.');
    } else {
      setThreads(tRes.data);
    }
  }, [userId]);

  const loadThreadMessages = useCallback(async (partnerId: string) => {
    if (!partnerId) {
      setActiveThread(null);
      return;
    }
    setThreadLoading(true);
    setDmError(null);
    const res = await communicationService.getDirectThreadMessages(partnerId, 60);
    setThreadLoading(false);
    if (res.error || !res.data) {
      setDmError(res.error || 'Unable to load conversation.');
      return;
    }
    setActiveThread(res.data);
    // Clear unread count locally for this partner
    setThreads((prev) =>
      prev.map((th) => (th.partner_user_id === partnerId ? { ...th, unread_count: 0 } : th))
    );
  }, []);

  useEffect(() => {
    if (!userId) return;
    let active = true;

    communicationService
      .getAnnouncements(30)
      .then((res) => {
        if (!active) return;
        setAnnLoading(false);
        if (res.error || !res.data) {
          setAnnError(res.error || null);
          return;
        }
        setAnnError(null);
        setAnnouncements(res.data);
      })
      .catch(() => {
        if (active) setAnnLoading(false);
      });

    Promise.all([
      communicationService.getDirectContacts(),
      communicationService.getDirectThreads(),
    ])
      .then(([cRes, tRes]) => {
        if (!active) return;
        setDmLoading(false);
        if (!cRes.error && cRes.data) setContacts(cRes.data);
        if (!tRes.error && tRes.data) setThreads(tRes.data);
      })
      .catch(() => {
        if (active) setDmLoading(false);
      });

    return () => {
      active = false;
    };
  }, [userId]);

  if (!userId) return null;

  const canPublishAnnouncements = role === 'admin' || role === 'teacher';
  const effectiveGroupId = annGroupId || groups[0]?.id || '';
  const totalUnreadDm = threads.reduce((acc, item) => acc + item.unread_count, 0);

  const scopeLabel = (item: AnnouncementItem): string => {
    if (item.scope === 'group') return item.group_name || t('announcementScopeGroup');
    if (item.scope === 'teachers') return t('announcementScopeTeachers');
    if (item.scope === 'students') return t('announcementScopeStudents');
    if (item.scope === 'parents') return t('announcementScopeParents');
    return t('announcementScopeAll');
  };

  const handlePublishAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canPublishAnnouncements || annPublishing || disabled) return;

    setAnnPublishing(true);
    setAnnError(null);
    const res = await communicationService.createAnnouncement({
      userId,
      scope: role === 'teacher' ? 'group' : annScope,
      groupId: (role === 'teacher' || annScope === 'group') ? effectiveGroupId : null,
      title: annTitle,
      body: annBody,
      isPinned: annPinned,
      file: annFile,
    });
    setAnnPublishing(false);

    if (res.error || !res.data) {
      setAnnError(res.error || 'Failed to publish announcement.');
      return;
    }

    setAnnTitle('');
    setAnnBody('');
    setAnnPinned(false);
    setAnnFile(null);
    if (annFileInputRef.current) annFileInputRef.current.value = '';
    await reloadAnnouncements();
  };

  const handleDeleteAnnouncement = async (id: string) => {
    if (disabled) return;
    setAnnError(null);
    const res = await communicationService.deleteAnnouncement(id);
    if (res.error) {
      setAnnError(res.error);
      return;
    }
    setAnnouncements((prev) => prev.filter((item) => item.id !== id));
  };

  const handleOpenAnnouncementAtt = async (id: string) => {
    setAnnError(null);
    const res = await communicationService.openAnnouncementAttachment(id);
    if (res.error || !res.data) {
      setAnnError(res.error || 'Unable to open attachment.');
      return;
    }
    window.open(res.data.signedUrl, '_blank', 'noopener,noreferrer');
  };

  const handleSelectPartner = async (partnerId: string) => {
    setSelectedPartnerId(partnerId);
    await loadThreadMessages(partnerId);
  };

  const handleSendDirectMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPartnerId || dmSending || disabled) return;

    setDmSending(true);
    setDmError(null);
    const res = await communicationService.sendDirectMessage({
      userId,
      recipientUserId: selectedPartnerId,
      body: dmBody,
      file: dmFile,
    });
    setDmSending(false);

    if (res.error || !res.data) {
      setDmError(res.error || 'Failed to send message.');
      return;
    }

    setDmBody('');
    setDmFile(null);
    if (dmFileInputRef.current) dmFileInputRef.current.value = '';
    await Promise.all([loadThreadMessages(selectedPartnerId), reloadMessagesMeta()]);
  };

  const handleOpenDmAtt = async (messageId: string) => {
    setDmError(null);
    const res = await communicationService.openDirectMessageAttachment(messageId);
    if (res.error || !res.data) {
      setDmError(res.error || 'Unable to open attachment.');
      return;
    }
    window.open(res.data.signedUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <section
      data-testid="communication-center-section"
      className="rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-6 shadow-xs space-y-5"
    >
      {/* Header & Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-[#D8E8DC] dark:bg-teal-950/70 text-[#174E50] dark:text-teal-300 flex items-center justify-center shrink-0">
            <Megaphone className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-[#17213B] dark:text-white">
              {t('communicationCenterHeading')}
            </h2>
            <p className="text-xs text-[#64748B] dark:text-slate-400">
              {t('communicationCenterSubtitle')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="comm-tab-announcements"
            onClick={() => setSubTab('announcements')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              subTab === 'announcements'
                ? 'bg-[#174E50] text-white'
                : 'border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200'
            }`}
          >
            <Megaphone className="w-3.5 h-3.5" />
            <span>{t('commSubTabAnnouncements')}</span>
          </button>

          <button
            type="button"
            data-testid="comm-tab-messages"
            onClick={() => setSubTab('messages')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              subTab === 'messages'
                ? 'bg-[#174E50] text-white'
                : 'border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200'
            }`}
          >
            <Mail className="w-3.5 h-3.5" />
            <span>
              {t('commSubTabMessages')}
              {totalUnreadDm > 0 ? ` (${totalUnreadDm})` : ''}
            </span>
          </button>
        </div>
      </div>

      {/* ANNOUNCEMENTS TAB */}
      {subTab === 'announcements' && (
        <div className="space-y-5">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void reloadAnnouncements()}
              disabled={annLoading}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${annLoading ? 'animate-spin' : ''}`} />
              <span>{t('reloadAnnouncementsBtn')}</span>
            </button>
          </div>

          {annError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
              {annError}
            </div>
          )}

          {canPublishAnnouncements && (
            <form
              data-testid="announcement-publish-form"
              onSubmit={(e) => void handlePublishAnnouncement(e)}
              className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/70 dark:bg-[#0D1520] p-4 space-y-3 text-xs"
            >
              <h3 className="font-bold text-[#17213B] dark:text-white">
                {t('publishAnnouncementHeading')}
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {role === 'admin' && (
                  <label className="space-y-1 block">
                    <span className="font-semibold text-[#64748B] dark:text-slate-300">
                      {t('announcementScopeLabel')}
                    </span>
                    <select
                      data-testid="announcement-scope-select"
                      value={annScope}
                      onChange={(e) => setAnnScope(e.target.value as AnnouncementScope)}
                      className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B]"
                    >
                      <option value="all">{t('announcementScopeAll')}</option>
                      <option value="teachers">{t('announcementScopeTeachers')}</option>
                      <option value="students">{t('announcementScopeStudents')}</option>
                      <option value="parents">{t('announcementScopeParents')}</option>
                      {groups.length > 0 && <option value="group">{t('announcementScopeGroup')}</option>}
                    </select>
                  </label>
                )}

                {(role === 'teacher' || annScope === 'group') && groups.length > 0 && (
                  <label className="space-y-1 block">
                    <span className="font-semibold text-[#64748B] dark:text-slate-300">
                      {t('colClass')}
                    </span>
                    <select
                      data-testid="announcement-group-select"
                      value={effectiveGroupId}
                      onChange={(e) => setAnnGroupId(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B]"
                    >
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {t('announcementScopeGroup')}: {g.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <label className="space-y-1 block">
                <span className="font-semibold text-[#64748B] dark:text-slate-300">
                  {t('announcementTitleLabel')}
                </span>
                <input
                  data-testid="announcement-title-input"
                  type="text"
                  required
                  minLength={2}
                  maxLength={160}
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                  placeholder={t('announcementTitlePlaceholder')}
                  className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B]"
                />
              </label>

              <label className="space-y-1 block">
                <span className="font-semibold text-[#64748B] dark:text-slate-300">
                  {t('announcementBodyLabel')}
                </span>
                <textarea
                  data-testid="announcement-body-input"
                  rows={2}
                  required
                  minLength={2}
                  maxLength={2000}
                  value={annBody}
                  onChange={(e) => setAnnBody(e.target.value)}
                  placeholder={t('announcementBodyPlaceholder')}
                  className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B]"
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 font-semibold text-[#26334A] dark:text-slate-200 cursor-pointer">
                    <input
                      data-testid="announcement-pin-checkbox"
                      type="checkbox"
                      checked={annPinned}
                      onChange={(e) => setAnnPinned(e.target.checked)}
                    />
                    <span>{t('announcementPinLabel')}</span>
                  </label>

                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] font-semibold cursor-pointer">
                    <Paperclip className="w-3.5 h-3.5" />
                    <span>{annFile ? annFile.name : t('commChooseAttachmentLabel')}</span>
                    <input
                      ref={annFileInputRef}
                      data-testid="announcement-attachment-input"
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                      onChange={(e) => setAnnFile(e.target.files?.[0] ?? null)}
                      className="sr-only"
                    />
                  </label>

                  {annFile && (
                    <button
                      type="button"
                      onClick={() => {
                        setAnnFile(null);
                        if (annFileInputRef.current) annFileInputRef.current.value = '';
                      }}
                      className="text-rose-600 hover:underline font-semibold cursor-pointer"
                    >
                      {t('commClearAttachmentBtn')}
                    </button>
                  )}
                </div>

                <button
                  type="submit"
                  data-testid="publish-announcement-btn"
                  disabled={annPublishing || disabled}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  <Megaphone className="w-3.5 h-3.5" />
                  <span>{annPublishing ? t('publishingAnnouncementBtn') : t('publishAnnouncementBtn')}</span>
                </button>
              </div>
            </form>
          )}

          {announcements.length === 0 ? (
            <p className="text-xs text-center text-[#64748B] dark:text-slate-400 py-4">
              {t('noAnnouncementsYet')}
            </p>
          ) : (
            <div data-testid="announcements-list" className="space-y-3">
              {announcements.map((item) => (
                <article
                  key={item.id}
                  data-testid={`announcement-card-${item.id}`}
                  className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-4 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {item.is_pinned && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold text-[10px]">
                          <Pin className="w-3 h-3" />
                          <span>{t('announcementPinnedBadge')}</span>
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded-full bg-[#D8E8DC] dark:bg-teal-950/60 text-[#174E50] dark:text-teal-200 font-bold text-[10px]">
                        {scopeLabel(item)}
                      </span>
                      <h4 className="font-extrabold text-sm text-[#17213B] dark:text-white">
                        {item.title}
                      </h4>
                    </div>

                    <div className="flex items-center gap-2 text-[11px] text-[#64748B] dark:text-slate-400">
                      <span>{item.author_name}</span>
                      <span>&bull;</span>
                      <span>{formatCairoDateTime(item.created_at, language)}</span>
                      {item.can_delete && (
                        <button
                          type="button"
                          data-testid={`delete-announcement-btn-${item.id}`}
                          disabled={disabled}
                          onClick={() => void handleDeleteAnnouncement(item.id)}
                          className="inline-flex items-center gap-1 text-rose-600 hover:underline font-bold cursor-pointer ms-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{t('deleteAnnouncementBtn')}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-[#26334A] dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                    {item.body}
                  </p>

                  {item.has_attachment && item.attachment_file_name && (
                    <div className="pt-1">
                      <button
                        type="button"
                        data-testid={`open-announcement-att-${item.id}`}
                        onClick={() => void handleOpenAnnouncementAtt(item.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 text-[#174E50] dark:text-teal-300 font-bold hover:border-[#174E50] cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>
                          {t('openCommAttachmentBtn')}: {item.attachment_file_name}
                          {item.attachment_file_size_bytes
                            ? ` (${formatCommunicationFileSize(item.attachment_file_size_bytes)})`
                            : ''}
                        </span>
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* DIRECT MESSAGES TAB */}
      {subTab === 'messages' && (
        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex-1 min-w-[220px] space-y-1 block">
              <span className="font-semibold text-[#64748B] dark:text-slate-300">
                {t('dmSelectContactLabel')}
              </span>
              <select
                data-testid="dm-contact-select"
                value={selectedPartnerId}
                onChange={(e) => void handleSelectPartner(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520]"
              >
                <option value="">{t('dmChooseContactPlaceholder')}</option>
                {contacts.map((c) => (
                  <option key={c.user_id} value={c.user_id}>
                    {c.full_name} — {c.subtitle}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => void reloadMessagesMeta()}
              disabled={dmLoading}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 cursor-pointer self-end"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${dmLoading ? 'animate-spin' : ''}`} />
              <span>{t('reloadMessagesBtn')}</span>
            </button>
          </div>

          {dmError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-semibold">
              {dmError}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Threads list */}
            <div className="lg:col-span-4 space-y-2">
              <h3 className="font-bold text-[#17213B] dark:text-white">{t('dmThreadsTitle')}</h3>
              {threads.length === 0 ? (
                <p className="text-[#64748B] dark:text-slate-400 py-4">{t('dmNoThreadsYet')}</p>
              ) : (
                <div className="space-y-1.5 max-h-80 overflow-y-auto">
                  {threads.map((th) => (
                    <button
                      key={th.thread_id}
                      type="button"
                      data-testid={`dm-thread-btn-${th.partner_user_id}`}
                      onClick={() => void handleSelectPartner(th.partner_user_id)}
                      className={`w-full text-start p-3 rounded-xl border transition cursor-pointer ${
                        selectedPartnerId === th.partner_user_id
                          ? 'bg-[#D8E8DC]/60 dark:bg-teal-950/50 border-[#174E50] dark:border-teal-500'
                          : 'bg-[#F8F7F2]/60 dark:bg-[#0D1520] border-[#E6E8E2] dark:border-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[#17213B] dark:text-white">
                          {th.partner_name}
                        </span>
                        {th.unread_count > 0 && (
                          <span className="px-1.5 py-0.5 rounded-full bg-[#174E50] text-white text-[10px] font-bold">
                            {th.unread_count}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[#64748B] dark:text-slate-400 truncate mt-0.5">
                        {th.last_message_preview}
                      </p>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Active Conversation */}
            <div className="lg:col-span-8 rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/50 dark:bg-[#0D1520] p-4 flex flex-col justify-between min-h-[260px] space-y-3">
              {!selectedPartnerId ? (
                <p className="text-center text-[#64748B] dark:text-slate-400 my-auto">
                  {t('dmSelectPromptText')}
                </p>
              ) : threadLoading && !activeThread ? (
                <p className="text-center text-[#64748B] dark:text-slate-400 my-auto">
                  {t('loadingPlaceholder')}
                </p>
              ) : (
                <>
                  <div data-testid="dm-messages-list" className="space-y-2.5 max-h-72 overflow-y-auto">
                    {!activeThread || activeThread.messages.length === 0 ? (
                      <p className="text-center text-[#64748B] dark:text-slate-400 py-8">
                        {t('dmNoMessagesYet')}
                      </p>
                    ) : (
                      activeThread.messages.map((msg) => (
                        <div
                          key={msg.id}
                          data-testid={`dm-msg-${msg.id}`}
                          className={`rounded-xl p-3 max-w-[85%] space-y-1.5 ${
                            msg.is_mine
                              ? 'ms-auto bg-[#174E50] text-white'
                              : 'me-auto bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 text-[#17213B] dark:text-slate-100'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-3 text-[10px] opacity-80">
                            <span className="font-bold">{msg.sender_name}</span>
                            <span>{formatCairoDateTime(msg.created_at, language)}</span>
                          </div>
                          {msg.body && <p className="whitespace-pre-wrap">{msg.body}</p>}
                          {msg.has_attachment && msg.attachment_file_name && (
                            <button
                              type="button"
                              data-testid={`open-dm-att-${msg.id}`}
                              onClick={() => void handleOpenDmAtt(msg.id)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                                msg.is_mine
                                  ? 'bg-white/20 hover:bg-white/30 text-white'
                                  : 'bg-[#F8F7F2] dark:bg-slate-800 text-[#174E50] dark:text-teal-300'
                              }`}
                            >
                              <FileText className="w-3 h-3" />
                              <span>{msg.attachment_file_name}</span>
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>

                  {activeThread && !activeThread.can_reply ? (
                    <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-center font-semibold">
                      {t('dmReadOnlyArchiveNotice')}
                    </div>
                  ) : (
                    <form
                      data-testid="dm-compose-form"
                      onSubmit={(e) => void handleSendDirectMessage(e)}
                      className="space-y-2 pt-2 border-t border-[#E6E8E2] dark:border-slate-800"
                    >
                      {dmFile && (
                        <div className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700">
                          <span className="truncate font-semibold">{dmFile.name}</span>
                          <button
                            type="button"
                            onClick={() => {
                              setDmFile(null);
                              if (dmFileInputRef.current) dmFileInputRef.current.value = '';
                            }}
                            className="text-rose-600 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        <label className="p-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] text-[#64748B] hover:text-[#174E50] cursor-pointer">
                          <Paperclip className="w-4 h-4" />
                          <input
                            ref={dmFileInputRef}
                            data-testid="dm-attachment-input"
                            type="file"
                            accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                            onChange={(e) => setDmFile(e.target.files?.[0] ?? null)}
                            className="sr-only"
                          />
                        </label>

                        <input
                          data-testid="dm-message-input"
                          type="text"
                          maxLength={1500}
                          value={dmBody}
                          onChange={(e) => setDmBody(e.target.value)}
                          placeholder={t('dmMessagePlaceholder')}
                          className="flex-1 px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B]"
                        />

                        <button
                          type="submit"
                          data-testid="dm-send-btn"
                          disabled={dmSending || disabled || (!dmBody.trim() && !dmFile)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white font-bold cursor-pointer disabled:opacity-50"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>{dmSending ? t('dmSendingBtn') : t('dmSendBtn')}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
