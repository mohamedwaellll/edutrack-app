import React, { useMemo } from 'react';
import { Bell, CalendarClock, Clock, MapPin, RefreshCw, AlertCircle, UserCheck } from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import type { TranslationKey } from '../i18n/translations';
import { getNextUpcomingSession, type ClassSessionRecord } from '../services/scheduleService';
import { formatTimeRange12Hour } from '../services/portalPayloadValidation';

const DAY_KEY_MAP: Record<number, TranslationKey> = {
  0: 'daySunday',
  1: 'dayMonday',
  2: 'dayTuesday',
  3: 'dayWednesday',
  4: 'dayThursday',
  5: 'dayFriday',
  6: 'daySaturday',
};

interface WeeklyScheduleViewProps {
  sessions: ClassSessionRecord[];
  loading: boolean;
  error: string | null;
  onRetry?: () => void;
  title?: string;
  hideTeacherName?: boolean;
  testIdPrefix?: string;
}

export const WeeklyScheduleView: React.FC<WeeklyScheduleViewProps> = ({
  sessions,
  loading,
  error,
  onRetry,
  title,
  hideTeacherName = false,
  testIdPrefix = 'weekly-schedule',
}) => {
  const { language, t } = usePreferences();

  const nextUpcoming = useMemo(() => getNextUpcomingSession(sessions), [sessions]);

  const sessionsByDay = useMemo(() => {
    const groups = new Map<number, ClassSessionRecord[]>();
    for (const session of sessions) {
      const list = groups.get(session.day_of_week) ?? [];
      list.push(session);
      groups.set(session.day_of_week, list);
    }
    return [0, 1, 2, 3, 4, 5, 6]
      .filter((day) => groups.has(day))
      .map((day) => ({
        day,
        dayLabel: t(DAY_KEY_MAP[day] ?? 'daySunday'),
        items: (groups.get(day) ?? []).slice().sort((a, b) => a.start_time.localeCompare(b.start_time)),
      }));
  }, [sessions, t]);

  const renderDaysUntilBadge = (daysUntil: number) => {
    if (daysUntil === 0) return t('sessionTodayLabel');
    if (daysUntil === 1) return t('sessionTomorrowLabel');
    return t('sessionInDaysLabel', { days: daysUntil });
  };

  return (
    <section
      data-testid={`${testIdPrefix}-section`}
      className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 rounded-2xl p-6 shadow-xs space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#D8E8DC]/70 dark:bg-teal-950/70 text-[#174E50] dark:text-teal-300 flex items-center justify-center shrink-0">
            <CalendarClock className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-[#17213B] dark:text-white">
              {title || t('weeklyScheduleHeading')}
            </h3>
          </div>
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            disabled={loading}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 hover:bg-[#F8F7F2] dark:hover:bg-slate-800 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{t('refreshScheduleBtn')}</span>
          </button>
        )}
      </div>

      {loading && (
        <div className="py-6 text-center text-xs text-[#64748B] dark:text-slate-400">
          {t('loadingScheduleNotice')}
        </div>
      )}

      {!loading && error && (
        <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">{t('unableLoadSchedule')}</p>
            <p className="mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {!loading && !error && nextUpcoming && (
        <div
          data-testid="next-session-reminder"
          className="p-4 rounded-xl bg-[#D8E8DC]/55 dark:bg-teal-950/45 border border-[#A8BDA6]/60 dark:border-teal-800/60 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-3">
            <div className="w-8 h-8 rounded-lg bg-[#174E50] dark:bg-teal-600 text-white flex items-center justify-center shrink-0">
              <Bell className="w-4 h-4" />
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wide text-[#174E50] dark:text-teal-300">
                {t('nextSessionReminderLabel')}
              </p>
              <p className="text-sm font-bold text-[#17213B] dark:text-white mt-0.5">
                {nextUpcoming.session.group_name}
                {nextUpcoming.session.subject ? ` — ${nextUpcoming.session.subject}` : ''}
              </p>
              <p className="text-xs text-[#26334A] dark:text-slate-300 mt-0.5">
                {t(DAY_KEY_MAP[nextUpcoming.session.day_of_week] ?? 'daySunday')} ·{' '}
                <span dir="ltr" className="font-mono font-semibold">
                  {formatTimeRange12Hour(nextUpcoming.session.start_time, nextUpcoming.session.end_time, language)}
                </span>{' '}
                · {nextUpcoming.session.room_name}
              </p>
            </div>
          </div>
          <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-bold bg-white dark:bg-slate-900 text-[#174E50] dark:text-teal-300 border border-[#A8BDA6]/50 dark:border-teal-800">
            {renderDaysUntilBadge(nextUpcoming.daysUntil)}
          </span>
        </div>
      )}

      {!loading && !error && sessionsByDay.length === 0 && (
        <p className="py-5 text-center text-xs text-[#64748B] dark:text-slate-400">
          {t('noScheduleSessions')}
        </p>
      )}

      {!loading && !error && sessionsByDay.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {sessionsByDay.map(({ day, dayLabel, items }) => (
            <div
              key={day}
              className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520]/80 p-4 space-y-2.5"
            >
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#174E50] dark:text-teal-300">
                  {dayLabel}
                </h4>
                <span className="text-[11px] font-semibold text-[#64748B] dark:text-slate-400">
                  {items.length}
                </span>
              </div>
              <div className="space-y-2">
                {items.map((session) => (
                  <div
                    key={session.id}
                    data-testid={`${testIdPrefix}-session-${session.id}`}
                    className="rounded-xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#17213B] dark:text-white">
                        {session.group_name}
                        {session.subject ? ` · ${session.subject}` : ''}
                      </span>
                      <span
                        dir="ltr"
                        className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold px-2 py-0.5 rounded-md bg-[#F8F7F2] dark:bg-slate-800 text-[#174E50] dark:text-teal-300"
                      >
                        <Clock className="w-3 h-3" />
                        {formatTimeRange12Hour(session.start_time, session.end_time, language)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#64748B] dark:text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3 h-3" />
                        {session.room_name}
                        {session.floor_or_location ? ` (${session.floor_or_location})` : ''}
                      </span>
                      {!hideTeacherName && session.teacher_name && (
                        <span className="inline-flex items-center gap-1">
                          <UserCheck className="w-3 h-3" />
                          {session.teacher_name}
                        </span>
                      )}
                    </div>
                    {session.notes && (
                      <p className="text-[11px] text-[#64748B] dark:text-slate-400 italic">
                        {session.notes}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
