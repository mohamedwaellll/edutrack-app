import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Building2,
  CalendarClock,
  Clock,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { usePreferences } from '../contexts/preferencesState';
import {
  MAX_CAPACITY_LIMIT,
  ROOM_BOARD_TYPES,
  formatBoardTypeLabel,
  type RoomBoardType,
} from '../constants/academicCatalog';
import type { TranslationKey } from '../i18n/translations';
import {
  extractScheduleConflictCode,
  scheduleService,
  type ClassSessionRecord,
  type RoomRecord,
} from '../services/scheduleService';
import type { GroupClass } from '../types/database';
import { formatTime12Hour, formatTimeRange12Hour } from '../services/portalPayloadValidation';

const DAY_KEYS: { value: number; key: TranslationKey }[] = [
  { value: 0, key: 'daySunday' },
  { value: 1, key: 'dayMonday' },
  { value: 2, key: 'dayTuesday' },
  { value: 3, key: 'dayWednesday' },
  { value: 4, key: 'dayThursday' },
  { value: 5, key: 'dayFriday' },
  { value: 6, key: 'daySaturday' },
];

function addMinutesClamped(timeHHMM: string, mins: number): string {
  const [hStr, mStr] = timeHHMM.slice(0, 5).split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return timeHHMM;
  const clamped = Math.min(23 * 60 + 59, Math.max(0, h * 60 + m + mins));
  const nh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const nm = String(clamped % 60).padStart(2, '0');
  return `${nh}:${nm}`;
}

interface AdminSchedulesPanelProps {
  classesList: GroupClass[];
  mutationsDisabled?: boolean;
  onDataChanged?: () => void;
}

export const AdminSchedulesPanel: React.FC<AdminSchedulesPanelProps> = ({
  classesList,
  mutationsDisabled = false,
  onDataChanged,
}) => {
  const { language, t } = usePreferences();

  const [rooms, setRooms] = useState<RoomRecord[]>([]);
  const [sessions, setSessions] = useState<ClassSessionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [extendSession, setExtendSession] = useState<ClassSessionRecord | null>(null);
  const [extendEndTime, setExtendEndTime] = useState('');
  const [extendReason, setExtendReason] = useState('');
  const [extendError, setExtendError] = useState<string | null>(null);
  const [extendSubmitting, setExtendSubmitting] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  // Room form modal state
  const [roomModalOpen, setRoomModalOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<RoomRecord | null>(null);
  const [roomName, setRoomName] = useState('');
  const [roomCapacity, setRoomCapacity] = useState('30');
  const [roomLocation, setRoomLocation] = useState('');
  const [roomActive, setRoomActive] = useState(true);
  const [roomHasAc, setRoomHasAc] = useState(false);
  const [roomBoardType, setRoomBoardType] = useState<RoomBoardType>('whiteboard');
  const [roomSubmitting, setRoomSubmitting] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);

  // Session form modal state
  const [sessionModalOpen, setSessionModalOpen] = useState(false);
  const [editingSession, setEditingSession] = useState<ClassSessionRecord | null>(null);
  const [sessionGroupId, setSessionGroupId] = useState('');
  const [sessionRoomId, setSessionRoomId] = useState('');
  const [sessionDay, setSessionDay] = useState<number>(0);
  const [sessionStart, setSessionStart] = useState('16:00');
  const [sessionEnd, setSessionEnd] = useState('18:00');
  const [sessionNotes, setSessionNotes] = useState('');
  const [sessionSubmitting, setSessionSubmitting] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const mapScheduleError = useCallback(
    (rawError: string | null | undefined, code?: string) => {
      const resolved = code ?? extractScheduleConflictCode(rawError);
      switch (resolved) {
        case 'ROOM_CONFLICT':
          return t('conflictRoomOverlap');
        case 'GROUP_CONFLICT':
          return t('conflictGroupOverlap');
        case 'TEACHER_CONFLICT':
          return t('conflictTeacherOverlap');
        case 'INACTIVE_ROOM':
          return t('conflictInactiveRoom');
        case 'ROOM_IN_USE':
          return t('conflictRoomInUse');
        case 'CANNOT_DELETE_LAST_SESSION':
          return t('conflictCannotDeleteLastSession');
        case 'EXTEND_TIME_MUST_BE_LATER':
          return t('extendSessionErrMustBeLater');
        default:
          return rawError || t('unableLoadSchedule');
      }
    },
    [t]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const [roomsRes, sessionsRes] = await Promise.all([
      scheduleService.listRooms(),
      scheduleService.listClassSessions(),
    ]);
    if (roomsRes.error || sessionsRes.error) {
      setLoadError(roomsRes.error || sessionsRes.error || t('unableLoadSchedule'));
    } else {
      setRooms(roomsRes.data ?? []);
      setSessions(sessionsRes.data ?? []);
    }
    setLoading(false);
  }, [t]);

  useEffect(() => {
    let active = true;
    Promise.all([scheduleService.listRooms(), scheduleService.listClassSessions()]).then(
      ([roomsRes, sessionsRes]) => {
        if (!active) return;
        if (roomsRes.error || sessionsRes.error) {
          setLoadError(roomsRes.error || sessionsRes.error || t('unableLoadSchedule'));
        } else {
          setRooms(roomsRes.data ?? []);
          setSessions(sessionsRes.data ?? []);
        }
        setLoading(false);
      }
    );
    return () => {
      active = false;
    };
  }, [t]);

  const openAddRoom = () => {
    setEditingRoom(null);
    setRoomName('');
    setRoomCapacity('30');
    setRoomLocation('');
    setRoomActive(true);
    setRoomHasAc(false);
    setRoomBoardType('whiteboard');
    setRoomError(null);
    setRoomModalOpen(true);
  };

  const openEditRoom = (room: RoomRecord) => {
    setEditingRoom(room);
    setRoomName(room.name);
    setRoomCapacity(String(room.capacity));
    setRoomLocation(room.floor_or_location || '');
    setRoomActive(room.is_active);
    setRoomHasAc(Boolean(room.has_ac));
    setRoomBoardType(room.board_type ?? 'whiteboard');
    setRoomError(null);
    setRoomModalOpen(true);
  };

  const handleSaveRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (roomSubmitting || mutationsDisabled) return;

    const cleanName = roomName.trim();
    if (!cleanName) {
      setRoomError(t('errRoomNameRequired'));
      return;
    }

    const parsedCap = Number(roomCapacity.trim());
    if (!roomCapacity.trim() || !Number.isInteger(parsedCap) || parsedCap <= 0) {
      setRoomError(t('errClassCapacityInvalid'));
      return;
    }

    if (parsedCap > MAX_CAPACITY_LIMIT) {
      setRoomError(
        t('errCapacityMaxExceeded', {
          capacity: parsedCap,
          max: MAX_CAPACITY_LIMIT,
        })
      );
      return;
    }

    setRoomSubmitting(true);
    setRoomError(null);

    const res = await scheduleService.upsertRoom({
      id: editingRoom?.id ?? null,
      name: cleanName,
      capacity: parsedCap,
      floor_or_location: roomLocation || null,
      is_active: roomActive,
      has_ac: roomHasAc,
      board_type: roomBoardType,
    });

    setRoomSubmitting(false);
    if (res.error || !res.data) {
      setRoomError(mapScheduleError(res.error, res.code));
      return;
    }

    setRoomModalOpen(false);
    setActionMessage(res.data.name);
    await loadData();
    onDataChanged?.();
  };

  const handleDeleteRoom = async (room: RoomRecord) => {
    if (mutationsDisabled) return;
    setLoadError(null);
    const res = await scheduleService.deleteRoom(room.id);
    if (res.error) {
      setLoadError(mapScheduleError(res.error, res.code));
      return;
    }
    await loadData();
    onDataChanged?.();
  };

  const openAddSession = () => {
    setEditingSession(null);
    setSessionGroupId(classesList[0]?.id ?? '');
    const activeRoom = rooms.find((r) => r.is_active) ?? rooms[0];
    setSessionRoomId(activeRoom?.id ?? '');
    setSessionDay(0);
    setSessionStart('16:00');
    setSessionEnd('18:00');
    setSessionNotes('');
    setSessionError(null);
    setSessionModalOpen(true);
  };

  const openEditSession = (session: ClassSessionRecord) => {
    setEditingSession(session);
    setSessionGroupId(session.group_id);
    setSessionRoomId(session.room_id);
    setSessionDay(session.day_of_week);
    setSessionStart(session.start_time);
    setSessionEnd(session.end_time);
    setSessionNotes(session.notes || '');
    setSessionError(null);
    setSessionModalOpen(true);
  };

  const handleSaveSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sessionSubmitting || mutationsDisabled) return;
    setSessionSubmitting(true);
    setSessionError(null);

    const res = await scheduleService.upsertClassSession({
      id: editingSession?.id ?? null,
      group_id: sessionGroupId,
      room_id: sessionRoomId,
      day_of_week: sessionDay,
      start_time: sessionStart,
      end_time: sessionEnd,
      notes: sessionNotes || null,
    });

    setSessionSubmitting(false);
    if (res.error) {
      setSessionError(mapScheduleError(res.error, res.code));
      return;
    }

    setSessionModalOpen(false);
    await loadData();
    onDataChanged?.();
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (mutationsDisabled) return;
    const res = await scheduleService.deleteClassSession(sessionId);
    if (res.error) {
      setLoadError(mapScheduleError(res.error, res.code));
      return;
    }
    await loadData();
    onDataChanged?.();
  };

  const getDayLabel = (day: number) => {
    const match = DAY_KEYS.find((d) => d.value === day);
    return t(match?.key ?? 'daySunday');
  };

  return (
    <div data-testid="admin-schedules-panel" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[#17213B] dark:text-white">{t('schedulesTabLabel')}</h2>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">{t('weeklyScheduleHeading')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] text-[#26334A] dark:text-slate-200 hover:bg-[#F8F7F2] dark:hover:bg-slate-800 transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{t('retry')}</span>
          </button>
          <button
            type="button"
            data-testid="add-room-btn"
            onClick={openAddRoom}
            disabled={mutationsDisabled}
            className="inline-flex items-center gap-1.5 text-xs font-bold px-3.5 py-2 rounded-xl border border-[#174E50]/30 dark:border-teal-700 text-[#174E50] dark:text-teal-300 bg-white dark:bg-[#131E2B] hover:bg-[#D8E8DC]/40 dark:hover:bg-teal-950/50 transition cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('addRoomBtn')}</span>
          </button>
          <button
            type="button"
            data-testid="add-session-btn"
            onClick={openAddSession}
            disabled={mutationsDisabled || rooms.length === 0 || classesList.length === 0}
            className="inline-flex items-center gap-1.5 text-xs font-bold px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white transition shadow-xs cursor-pointer disabled:opacity-50"
          >
            <CalendarClock className="w-3.5 h-3.5" />
            <span>{t('addSessionBtn')}</span>
          </button>
        </div>
      </div>

      {actionMessage && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-semibold">
          {actionMessage}
        </div>
      )}

      {loadError && (
        <div
          data-testid="schedule-panel-error"
          className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      )}

      {/* Center Rooms Grid */}
      <section className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex items-center gap-2">
          <Building2 className="w-4 h-4 text-[#174E50] dark:text-teal-300" />
          <h3 className="text-sm font-bold text-[#17213B] dark:text-white">{t('roomsSectionTitle')}</h3>
        </div>

        {rooms.length === 0 && !loading ? (
          <p className="text-xs text-[#64748B] dark:text-slate-400 py-3">{t('noRoomsTitle')}</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {rooms.map((room) => (
              <div
                key={room.id}
                data-testid={`room-card-${room.id}`}
                className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-3.5 flex items-start justify-between gap-2"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-[#17213B] dark:text-white">{room.name}</span>
                    {!room.is_active && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                        {t('roomInactiveBadge')}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#64748B] dark:text-slate-400">
                    {t('roomCapacityLabel')}: {room.capacity}
                    {room.floor_or_location ? ` · ${room.floor_or_location}` : ''}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span
                      className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                        room.has_ac
                          ? 'bg-sky-50 border-sky-200 text-sky-700 dark:bg-sky-950/50 dark:border-sky-800 dark:text-sky-300'
                          : 'bg-slate-100 border-slate-200 text-slate-600 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {room.has_ac ? t('roomAcYes') : t('roomAcNo')}
                    </span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 dark:bg-indigo-950/50 dark:border-indigo-800 dark:text-indigo-300">
                      {formatBoardTypeLabel(room.board_type, language)}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={t('editActionBtn')}
                    onClick={() => openEditRoom(room)}
                    className="p-1.5 rounded-lg text-[#64748B] hover:text-[#174E50] hover:bg-white dark:hover:bg-slate-800 transition cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t('deleteActionBtn')}
                    onClick={() => void handleDeleteRoom(room)}
                    className="p-1.5 rounded-lg text-[#64748B] hover:text-rose-600 hover:bg-white dark:hover:bg-slate-800 transition cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Weekly Timetable Sessions List */}
      <section className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex items-center gap-2">
          <Clock className="w-4 h-4 text-[#174E50] dark:text-teal-300" />
          <h3 className="text-sm font-bold text-[#17213B] dark:text-white">{t('weeklyScheduleHeading')}</h3>
        </div>

        {sessions.length === 0 && !loading ? (
          <p className="text-xs text-[#64748B] dark:text-slate-400 py-4 text-center">{t('noScheduleSessions')}</p>
        ) : (
          <div className="space-y-2.5">
            {sessions.map((session) => (
              <div
                key={session.id}
                data-testid={`admin-session-row-${session.id}`}
                className="rounded-xl border border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/50 dark:bg-[#0D1520] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#D8E8DC] dark:bg-teal-950/70 text-[#174E50] dark:text-teal-300">
                      {getDayLabel(session.day_of_week)}
                    </span>
                    <span dir="ltr" className="text-xs font-mono font-bold text-[#17213B] dark:text-white">
                      {formatTimeRange12Hour(session.start_time, session.end_time, language)}
                    </span>
                    <span className="text-sm font-bold text-[#17213B] dark:text-white">
                      {session.group_name}
                    </span>
                  </div>
                  <p className="text-xs text-[#64748B] dark:text-slate-400">
                    {session.room_name}
                    {session.teacher_name ? ` · ${session.teacher_name}` : ''}
                    {session.notes ? ` · ${session.notes}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`extend-session-btn-${session.id}`}
                    aria-label={t('extendSessionBtn')}
                    title={t('extendSessionBtn')}
                    onClick={() => {
                      setExtendSession(session);
                      setExtendEndTime(addMinutesClamped(session.end_time, 10));
                      setExtendReason('');
                      setExtendError(null);
                    }}
                    className="p-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 text-[#174E50] dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/40 transition cursor-pointer"
                  >
                    <Clock className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t('editActionBtn')}
                    onClick={() => openEditSession(session)}
                    className="p-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 transition cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t('deleteActionBtn')}
                    onClick={() => void handleDeleteSession(session.id)}
                    className="p-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Extend Session End Time & Notify Parents Modal */}
      {extendSession && (
        <div
          data-testid="extend-session-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!extendEndTime || extendEndTime.slice(0, 5) <= extendSession.end_time.slice(0, 5)) {
                setExtendError(t('extendSessionErrMustBeLater'));
                return;
              }
              setExtendSubmitting(true);
              setExtendError(null);
              const res = await scheduleService.extendClassSessionAndNotify(
                extendSession.id,
                extendEndTime,
                extendReason
              );
              setExtendSubmitting(false);
              if (res.error || !res.data) {
                setExtendError(mapScheduleError(res.error, res.code));
                return;
              }
              setExtendSession(null);
              setActionMessage(
                t('extendSessionSuccessToast')
                  .replace('{time}', formatTime12Hour(res.data.new_end_time, language))
                  .replace('{count}', String(res.data.notified_parents))
              );
              onDataChanged?.();
              await loadData();
            }}
            className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#17213B] dark:text-white flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#174E50] dark:text-teal-300" />
                <span>{t('extendSessionModalTitle')}</span>
              </h3>
              <button
                type="button"
                onClick={() => setExtendSession(null)}
                className="p-1 rounded-lg text-[#64748B] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-[#64748B] dark:text-slate-300">
              <span className="font-bold text-[#17213B] dark:text-white">{extendSession.group_name}</span>{' '}
              <span dir="ltr" className="font-mono">
                ({formatTimeRange12Hour(extendSession.start_time, extendSession.end_time, language)})
              </span>
            </div>

            {extendError && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {extendError}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              {[10, 15, 30].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  dir="ltr"
                  onClick={() => setExtendEndTime(addMinutesClamped(extendSession.end_time, mins))}
                  className="px-3 py-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-[#F8F7F2] dark:bg-[#0D1520] text-xs font-bold text-[#174E50] dark:text-teal-300 hover:border-[#174E50] cursor-pointer"
                >
                  +{mins}
                  {t('extendMinutesSuffix')}
                </button>
              ))}
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="block text-[11px] font-bold text-[#475569] dark:text-slate-300">
                  {t('extendSessionNewEndTimeLabel')}
                </label>
                {extendEndTime && (
                  <span dir="ltr" className="font-mono text-[11px] font-bold text-[#174E50] dark:text-teal-300">
                    {formatTime12Hour(extendEndTime, language)}
                  </span>
                )}
              </div>
              <input
                type="time"
                required
                data-testid="extend-session-end-input"
                value={extendEndTime}
                onChange={(e) => setExtendEndTime(e.target.value)}
                className="w-full rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] px-3 py-2 text-xs text-[#17213B] dark:text-white"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-[#475569] dark:text-slate-300 mb-1">
                {t('extendSessionReasonLabel')}
              </label>
              <input
                type="text"
                data-testid="extend-session-reason-input"
                value={extendReason}
                onChange={(e) => setExtendReason(e.target.value)}
                placeholder={t('extendSessionReasonPlaceholder')}
                className="w-full rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] px-3 py-2 text-xs text-[#17213B] dark:text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setExtendSession(null)}
                className="px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-xs font-semibold text-[#64748B] cursor-pointer"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                disabled={extendSubmitting}
                data-testid="extend-session-submit-btn"
                className="px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#133F41] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {t('extendSessionNotifyBtn')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Room Modal */}
      {roomModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#17213B] dark:text-white">
                {editingRoom ? t('editRoomTitle') : t('addRoomBtn')}
              </h3>
              <button
                type="button"
                onClick={() => setRoomModalOpen(false)}
                className="p-1.5 rounded-lg text-[#64748B] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {roomError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {roomError}
              </div>
            )}
            <form onSubmit={(e) => void handleSaveRoom(e)} className="space-y-3 text-xs" noValidate>
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="roomNameInput">
                  {t('roomNameLabel')}
                </label>
                <input
                  id="roomNameInput"
                  type="text"
                  required
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="roomCapacityInput">
                  {t('roomCapacityLabel')}
                </label>
                <input
                  id="roomCapacityInput"
                  type="number"
                  min={1}
                  max={MAX_CAPACITY_LIMIT}
                  step={1}
                  required
                  value={roomCapacity}
                  onChange={(e) => setRoomCapacity(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                />
                <p
                  data-testid="room-capacity-max-hint"
                  className={`mt-1 text-[10px] font-medium ${
                    Number(roomCapacity) > MAX_CAPACITY_LIMIT
                      ? 'text-rose-600 dark:text-rose-400 font-semibold'
                      : 'text-[#64748B] dark:text-slate-400'
                  }`}
                >
                  {t('roomCustomMaxHint', { max: MAX_CAPACITY_LIMIT })}
                </p>
              </div>
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="roomLocationInput">
                  {t('roomLocationLabel')}
                </label>
                <input
                  id="roomLocationInput"
                  type="text"
                  value={roomLocation}
                  onChange={(e) => setRoomLocation(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="roomBoardTypeSelect">
                  {t('roomBoardTypeLabel')}
                </label>
                <select
                  id="roomBoardTypeSelect"
                  data-testid="room-board-type-select"
                  value={roomBoardType}
                  onChange={(e) => setRoomBoardType(e.target.value as RoomBoardType)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                >
                  {ROOM_BOARD_TYPES.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt[language]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    data-testid="room-has-ac-checkbox"
                    checked={roomHasAc}
                    onChange={(e) => setRoomHasAc(e.target.checked)}
                  />
                  <span className="font-semibold text-[#26334A] dark:text-slate-200">{t('roomHasAcLabel')}</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={roomActive}
                    onChange={(e) => setRoomActive(e.target.checked)}
                  />
                  <span className="font-semibold text-[#26334A] dark:text-slate-200">{t('roomActiveLabel')}</span>
                </label>
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRoomModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  data-testid="save-room-submit"
                  disabled={roomSubmitting}
                  className="px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {t('saveRoomBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Class Session Modal */}
      {sessionModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#17213B] dark:text-white">
                {editingSession ? t('editSessionTitle') : t('addSessionBtn')}
              </h3>
              <button
                type="button"
                onClick={() => setSessionModalOpen(false)}
                className="p-1.5 rounded-lg text-[#64748B] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {sessionError && (
              <div
                data-testid="schedule-conflict-alert"
                className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{sessionError}</span>
              </div>
            )}
            <form onSubmit={(e) => void handleSaveSession(e)} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="sessionGroupSelect">
                  {t('sessionGroupLabel')}
                </label>
                <select
                  id="sessionGroupSelect"
                  required
                  value={sessionGroupId}
                  onChange={(e) => setSessionGroupId(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                >
                  {classesList.map((grp) => (
                    <option key={grp.id} value={grp.id}>
                      {grp.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="sessionRoomSelect">
                  {t('sessionRoomLabel')}
                </label>
                <select
                  id="sessionRoomSelect"
                  required
                  value={sessionRoomId}
                  onChange={(e) => setSessionRoomId(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                >
                  {rooms.map((rm) => (
                    <option key={rm.id} value={rm.id}>
                      {rm.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="sessionDaySelect">
                  {t('sessionDayLabel')}
                </label>
                <select
                  id="sessionDaySelect"
                  value={sessionDay}
                  onChange={(e) => setSessionDay(Number(e.target.value))}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                >
                  {DAY_KEYS.map((dayOpt) => (
                    <option key={dayOpt.value} value={dayOpt.value}>
                      {t(dayOpt.key)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between gap-1 mb-1">
                    <label className="block font-semibold text-[#64748B] dark:text-slate-300" htmlFor="sessionStartInput">
                      {t('sessionStartTimeLabel')}
                    </label>
                    {sessionStart && (
                      <span dir="ltr" className="font-mono text-[10px] font-bold text-[#174E50] dark:text-teal-300">
                        {formatTime12Hour(sessionStart, language)}
                      </span>
                    )}
                  </div>
                  <input
                    id="sessionStartInput"
                    type="time"
                    required
                    value={sessionStart}
                    onChange={(e) => setSessionStart(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between gap-1 mb-1">
                    <label className="block font-semibold text-[#64748B] dark:text-slate-300" htmlFor="sessionEndInput">
                      {t('sessionEndTimeLabel')}
                    </label>
                    {sessionEnd && (
                      <span dir="ltr" className="font-mono text-[10px] font-bold text-[#174E50] dark:text-teal-300">
                        {formatTime12Hour(sessionEnd, language)}
                      </span>
                    )}
                  </div>
                  <input
                    id="sessionEndInput"
                    type="time"
                    required
                    value={sessionEnd}
                    onChange={(e) => setSessionEnd(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-[#64748B] dark:text-slate-300 mb-1" htmlFor="sessionNotesInput">
                  {t('sessionNotesLabel')}
                </label>
                <input
                  id="sessionNotesInput"
                  type="text"
                  value={sessionNotes}
                  onChange={(e) => setSessionNotes(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSessionModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 font-semibold text-[#64748B] dark:text-slate-300 cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  data-testid="save-session-submit"
                  disabled={sessionSubmitting}
                  className="px-4 py-2 rounded-xl bg-[#174E50] hover:bg-[#123d3f] text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {t('saveSessionBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
