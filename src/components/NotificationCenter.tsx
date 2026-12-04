import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Award, Bell, Check, CheckCheck, Clock, Mail, Megaphone, RefreshCw, X } from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import type { TranslationKey } from '../i18n/translations';
import { formatCairoDateTime } from '../services/portalPayloadValidation';
import {
  notificationService,
  type NotificationCategory,
  type NotificationItem,
} from '../services/notificationService';

interface NotificationCenterProps {
  userId: string | null;
  disabled?: boolean;
  onNotificationClick?: (item: NotificationItem) => void;
}

const CATEGORY_LABEL_KEY: Record<NotificationCategory, TranslationKey> = {
  attendance_present: 'notifCatAttendancePresent',
  attendance_late: 'notifCatAttendanceLate',
  attendance_absent: 'notifCatAttendanceAbsent',
  grade_posted: 'notifCatGradePosted',
  assignment_new: 'notifCatAssignmentNew',
  assignment_due_soon: 'notifCatAssignmentDueSoon',
  exam_scheduled: 'notifCatExamScheduled',
  bonus_points: 'notifCatBonusPoints',
  direct_message: 'notifCatDirectMessage',
  announcement: 'notifCatAnnouncement',
  group_request: 'notifCatGroupRequest',
};

const CATEGORY_BADGE_CLASS: Record<NotificationCategory, string> = {
  attendance_present: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
  attendance_late: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
  attendance_absent: 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
  grade_posted: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300',
  assignment_new: 'bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300',
  assignment_due_soon: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
  exam_scheduled: 'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
  bonus_points: 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300',
  direct_message: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
  announcement: 'bg-teal-100 text-teal-800 dark:bg-teal-950/70 dark:text-teal-300',
  group_request: 'bg-cyan-50 text-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300',
};

export const NotificationCenter: React.FC<NotificationCenterProps> = ({
  userId,
  disabled = false,
  onNotificationClick,
}) => {
  const { language, t } = usePreferences();

  const [isOpen, setIsOpen] = useState(false);
  const [filterMode, setFilterMode] = useState<'all' | 'unread'>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const mountedRef = useRef(true);
  const reqIdRef = useRef(0);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const reload = useCallback(async () => {
    if (!userId) {
      setItems([]);
      setUnreadCount(0);
      setError(null);
      return;
    }

    const reqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);

    try {
      const res = await notificationService.getMyNotifications(30);
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setLoading(false);
      if (res.error || !res.data) {
        setError(res.error || t('unableLoadAlertsMsg'));
        return;
      }
      setUnreadCount(res.data.unread_count);
      setItems(res.data.notifications);
    } catch (err: unknown) {
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setLoading(false);
      setError(err instanceof Error ? err.message : t('unableLoadAlertsMsg'));
    }
  }, [userId, t]);

  useEffect(() => {
    mountedRef.current = true;
    const reqRef = reqIdRef;

    if (!userId) {
      return () => {
        mountedRef.current = false;
        reqRef.current++;
      };
    }

    const reqId = ++reqRef.current;
    notificationService
      .getMyNotifications(30)
      .then((res) => {
        if (!mountedRef.current || reqId !== reqRef.current) return;
        if (res.error || !res.data) {
          setError(res.error || null);
          return;
        }
        setError(null);
        setUnreadCount(res.data.unread_count);
        setItems(res.data.notifications);
      })
      .catch(() => {
        // Keep silent if notifications RPC is unavailable in isolated legacy tests
      });

    const unsubscribe = notificationService.subscribeToNotificationMarkers(userId, () => {
      void reload();
    });

    return () => {
      mountedRef.current = false;
      reqRef.current++;
      unsubscribe();
    };
  }, [userId, reload]);

  useEffect(() => {
    if (!isOpen) return;
    const handleDocClick = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleDocClick);
    return () => document.removeEventListener('mousedown', handleDocClick);
  }, [isOpen]);

  const handleMarkOneRead = async (id: string) => {
    if (disabled || markingId || markingAll) return;
    setMarkingId(id);
    const res = await notificationService.markNotificationRead(id);
    if (!mountedRef.current) return;
    setMarkingId(null);
    if (res.error || !res.data) {
      setError(res.error || t('unableLoadAlertsMsg'));
      return;
    }
    const readAtIso = new Date().toISOString();
    setUnreadCount(res.data.unread_count);
    setItems((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, is_read: true, read_at: item.read_at || readAtIso } : item
      )
    );
  };

  const handleMarkAllRead = async () => {
    if (disabled || markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    const res = await notificationService.markAllNotificationsRead();
    if (!mountedRef.current) return;
    setMarkingAll(false);
    if (res.error || !res.data) {
      setError(res.error || t('unableLoadAlertsMsg'));
      return;
    }
    const readAtIso = new Date().toISOString();
    setUnreadCount(0);
    setItems((prev) =>
      prev.map((item) => ({ ...item, is_read: true, read_at: item.read_at || readAtIso }))
    );
  };

  if (!userId) return null;

  const visibleItems = filterMode === 'unread' ? items.filter((i) => !i.is_read) : items;

  return (
    <div ref={panelRef} className="relative">
      <button
        type="button"
        data-testid="notification-bell-btn"
        aria-label={t('notificationsAriaLabel')}
        aria-expanded={isOpen}
        onClick={() => {
          const nextOpen = !isOpen;
          setIsOpen(nextOpen);
          if (nextOpen) {
            void reload();
          }
        }}
        className="relative p-2.5 rounded-full bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 hover:text-[#174E50] dark:hover:text-teal-300 transition shadow-xs cursor-pointer"
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span
            data-testid="notification-unread-badge"
            className="absolute -top-1 -end-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-extrabold flex items-center justify-center shadow-xs"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div
          data-testid="notification-center-panel"
          className="edu-view-enter fixed inset-x-3 top-20 sm:absolute sm:inset-x-auto sm:top-full sm:start-0 sm:mt-2 sm:w-96 sm:max-w-[calc(100vw-2rem)] max-h-[calc(100vh-6rem)] flex flex-col rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 shadow-2xl z-50 overflow-hidden"
        >
          <div className="p-4 border-b border-[#E6E8E2] dark:border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-[#174E50] dark:text-teal-300" />
              <h3 className="text-sm font-bold text-[#17213B] dark:text-white">
                {t('notificationsTitle')}
              </h3>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label={t('reloadAlertsBtn')}
                onClick={() => void reload()}
                disabled={loading}
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#174E50] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                aria-label={t('cancel')}
                onClick={() => setIsOpen(false)}
                className="p-1.5 rounded-lg text-[#64748B] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="px-4 py-2.5 border-b border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="notif-filter-all-btn"
                onClick={() => setFilterMode('all')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                  filterMode === 'all'
                    ? 'bg-[#174E50] text-white'
                    : 'text-[#64748B] dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'
                }`}
              >
                {t('notificationsAllFilter')} ({items.length})
              </button>
              <button
                type="button"
                data-testid="notif-filter-unread-btn"
                onClick={() => setFilterMode('unread')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                  filterMode === 'unread'
                    ? 'bg-[#174E50] text-white'
                    : 'text-[#64748B] dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'
                }`}
              >
                {t('notificationsUnreadFilter')} ({unreadCount})
              </button>
            </div>

            {unreadCount > 0 && (
              <button
                type="button"
                data-testid="mark-all-notifications-read-btn"
                disabled={disabled || markingAll}
                onClick={() => void handleMarkAllRead()}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-[#174E50] dark:text-teal-300 hover:underline cursor-pointer disabled:opacity-50"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>{t('markAllReadBtn')}</span>
              </button>
            )}
          </div>

          <div className="flex-1 min-h-0 max-h-[60vh] sm:max-h-96 overflow-y-auto divide-y divide-[#E6E8E2] dark:divide-slate-800">
            {error && (
              <div className="p-3 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-xs">
                {error}
              </div>
            )}

            {loading && items.length === 0 ? (
              <p className="p-6 text-center text-xs text-[#64748B] dark:text-slate-400">
                {t('loadingPlaceholder')}
              </p>
            ) : visibleItems.length === 0 ? (
              <p className="p-6 text-center text-xs text-[#64748B] dark:text-slate-400">
                {filterMode === 'unread' ? t('noUnreadNotificationsEmpty') : t('noNotificationsEmpty')}
              </p>
            ) : (
              visibleItems.map((item) => {
                const title = language === 'ar' ? item.title_ar : item.title_en;
                const body = language === 'ar' ? item.body_ar : item.body_en;
                const handleActivate = () => {
                  if (!item.is_read && !disabled) {
                    void handleMarkOneRead(item.id);
                  }
                  if (onNotificationClick) {
                    setIsOpen(false);
                    onNotificationClick(item);
                  }
                };
                return (
                  <div
                    key={item.id}
                    data-testid={`notification-item-${item.id}`}
                    onClick={onNotificationClick ? handleActivate : undefined}
                    className={`p-3.5 space-y-1.5 transition ${
                      onNotificationClick ? 'cursor-pointer hover:bg-[#D8E8DC]/40 dark:hover:bg-teal-950/40' : ''
                    } ${
                      item.is_read
                        ? 'bg-white dark:bg-[#131E2B]'
                        : 'bg-[#D8E8DC]/25 dark:bg-teal-950/25'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          CATEGORY_BADGE_CLASS[item.category]
                        }`}
                      >
                        {item.category === 'bonus_points' && <Award className="w-3 h-3" />}
                        {item.category === 'direct_message' && <Mail className="w-3 h-3" />}
                        {item.category === 'announcement' && <Megaphone className="w-3 h-3" />}
                        <span>{t(CATEGORY_LABEL_KEY[item.category])}</span>
                      </span>
                      <span className="inline-flex items-center gap-1 text-[10px] text-[#64748B] dark:text-slate-400">
                        <Clock className="w-3 h-3" />
                        {formatCairoDateTime(item.created_at, language)}
                      </span>
                    </div>

                    <p className="text-xs font-bold text-[#17213B] dark:text-white">{title}</p>
                    <p className="text-xs text-[#64748B] dark:text-slate-300 leading-relaxed">
                      {body}
                    </p>

                    <div className="flex justify-end pt-0.5">
                      {item.is_read ? (
                        <span className="text-[10px] font-semibold text-[#7B8794] dark:text-slate-500">
                          {t('readStatusBadge')}
                        </span>
                      ) : (
                        <button
                          type="button"
                          data-testid={`mark-notification-read-${item.id}`}
                          disabled={disabled || markingId === item.id || markingAll}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleMarkOneRead(item.id);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-[#174E50] dark:text-teal-300 hover:underline cursor-pointer disabled:opacity-50"
                        >
                          <Check className="w-3 h-3" />
                          <span>{t('markAsReadBtn')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
