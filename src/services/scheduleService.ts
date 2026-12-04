import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { MAX_CAPACITY_LIMIT, type RoomBoardType } from '../constants/academicCatalog';
import type { ServiceResult } from './adminService';

export interface RoomRecord {
  id: string;
  name: string;
  capacity: number;
  floor_or_location: string | null;
  is_active: boolean;
  has_ac?: boolean;
  board_type?: RoomBoardType;
  session_count?: number;
  group_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface ClassSessionRecord {
  id: string;
  group_id: string;
  group_name: string;
  grade_level: string;
  subject: string | null;
  teacher_id?: string | null;
  teacher_name: string | null;
  room_id: string;
  room_name: string;
  room_capacity?: number;
  floor_or_location: string | null;
  day_of_week: number; // 0 = Sunday ... 6 = Saturday
  start_time: string; // HH:mm
  end_time: string; // HH:mm
  notes: string | null;
  created_at?: string;
  updated_at?: string;
}

export type ScheduleConflictCode =
  | 'ROOM_CONFLICT'
  | 'GROUP_CONFLICT'
  | 'TEACHER_CONFLICT'
  | 'INACTIVE_ROOM'
  | 'ROOM_IN_USE'
  | 'CANNOT_DELETE_LAST_SESSION'
  | 'GROUP_SCHEDULE_REQUIRED'
  | 'ROOM_REQUIRED'
  | 'SESSION_TIME_INVALID';

export interface NextUpcomingSession {
  session: ClassSessionRecord;
  isToday: boolean;
  daysUntil: number;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getErrMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message;
  }
  return fallback;
}

export function extractScheduleConflictCode(message: string | null | undefined): ScheduleConflictCode | undefined {
  if (!message) return undefined;
  if (message.includes('ROOM_CONFLICT')) return 'ROOM_CONFLICT';
  if (message.includes('GROUP_CONFLICT')) return 'GROUP_CONFLICT';
  if (message.includes('TEACHER_CONFLICT')) return 'TEACHER_CONFLICT';
  if (message.includes('INACTIVE_ROOM')) return 'INACTIVE_ROOM';
  if (message.includes('ROOM_IN_USE')) return 'ROOM_IN_USE';
  if (message.includes('CANNOT_DELETE_LAST_SESSION')) return 'CANNOT_DELETE_LAST_SESSION';
  if (message.includes('GROUP_SCHEDULE_REQUIRED')) return 'GROUP_SCHEDULE_REQUIRED';
  if (message.includes('ROOM_REQUIRED')) return 'ROOM_REQUIRED';
  if (message.includes('SESSION_TIME_INVALID')) return 'SESSION_TIME_INVALID';
  return undefined;
}

function normalizeSessionsArray(raw: unknown): ClassSessionRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((row) => ({
      id: String(row.id ?? ''),
      group_id: String(row.group_id ?? ''),
      group_name: String(row.group_name ?? ''),
      grade_level: String(row.grade_level ?? ''),
      subject: typeof row.subject === 'string' ? row.subject : null,
      teacher_id: typeof row.teacher_id === 'string' ? row.teacher_id : null,
      teacher_name: typeof row.teacher_name === 'string' ? row.teacher_name : null,
      room_id: String(row.room_id ?? ''),
      room_name: String(row.room_name ?? ''),
      room_capacity: typeof row.room_capacity === 'number' ? row.room_capacity : undefined,
      floor_or_location: typeof row.floor_or_location === 'string' ? row.floor_or_location : null,
      day_of_week: Number(row.day_of_week ?? 0),
      start_time: String(row.start_time ?? '').slice(0, 5),
      end_time: String(row.end_time ?? '').slice(0, 5),
      notes: typeof row.notes === 'string' ? row.notes : null,
      created_at: typeof row.created_at === 'string' ? row.created_at : undefined,
      updated_at: typeof row.updated_at === 'string' ? row.updated_at : undefined,
    }));
}

function getCairoDayAndTime(now: Date): { dayOfWeek: number; timeHHMM: string } {
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const weekdayPart = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  const hourPart = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minutePart = parts.find((p) => p.type === 'minute')?.value ?? '00';
  const normalizedHour = hourPart === '24' ? '00' : hourPart;

  return {
    dayOfWeek: weekdayMap[weekdayPart] ?? 0,
    timeHHMM: `${normalizedHour}:${minutePart}`,
  };
}

/**
 * Finds the next upcoming session in Africa/Cairo time from a weekly schedule list.
 */
export function getNextUpcomingSession(
  sessions: ClassSessionRecord[],
  now: Date = new Date()
): NextUpcomingSession | null {
  if (!sessions || sessions.length === 0) return null;

  const { dayOfWeek: currentDay, timeHHMM: currentTime } = getCairoDayAndTime(now);
  let best: NextUpcomingSession | null = null;

  for (const session of sessions) {
    if (session.day_of_week < 0 || session.day_of_week > 6) continue;
    let daysUntil = (session.day_of_week - currentDay + 7) % 7;
    if (daysUntil === 0 && session.end_time <= currentTime) {
      daysUntil = 7;
    }

    if (
      !best ||
      daysUntil < best.daysUntil ||
      (daysUntil === best.daysUntil && session.start_time < best.session.start_time)
    ) {
      best = {
        session,
        isToday: daysUntil === 0,
        daysUntil,
      };
    }
  }

  return best;
}

/**
 * Computes total weekly session hours from HH:mm session intervals, rounded to 1 decimal place.
 */
export function computeWeeklyHours(
  sessions: Array<{ start_time: string; end_time: string }>
): number {
  let totalMinutes = 0;
  for (const sess of sessions) {
    const [sh, sm] = sess.start_time.split(':').map(Number);
    const [eh, em] = sess.end_time.split(':').map(Number);
    if (
      !Number.isFinite(sh) ||
      !Number.isFinite(sm) ||
      !Number.isFinite(eh) ||
      !Number.isFinite(em)
    ) {
      continue;
    }
    const startMins = sh * 60 + sm;
    const endMins = eh * 60 + em;
    if (endMins > startMins) {
      totalMinutes += endMins - startMins;
    }
  }
  return Math.round((totalMinutes / 60) * 10) / 10;
}

export const scheduleService = {
  async listRooms(): Promise<ServiceResult<RoomRecord[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_list_rooms');
      if (error) {
        return {
          data: null,
          error: error.message,
          code: extractScheduleConflictCode(error.message) || error.code,
        };
      }
      const rows = Array.isArray(data) ? (data as RoomRecord[]) : [];
      return { data: rows, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load rooms.') };
    }
  },

  async upsertRoom(input: {
    id?: string | null;
    name: string;
    capacity: number;
    floor_or_location?: string | null;
    is_active?: boolean;
    has_ac?: boolean;
    board_type?: RoomBoardType;
  }): Promise<ServiceResult<RoomRecord>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    const cleanName = input.name.trim();
    if (!cleanName) {
      return { data: null, error: 'Room name is required.' };
    }
    if (!Number.isInteger(input.capacity) || input.capacity <= 0 || input.capacity > MAX_CAPACITY_LIMIT) {
      return {
        data: null,
        error: `Room capacity must be a whole number between 1 and ${MAX_CAPACITY_LIMIT}.`,
      };
    }

    try {
      const { data, error } = await supabase.rpc('admin_upsert_room', {
        p_id: input.id && UUID_REGEX.test(input.id) ? input.id : null,
        p_name: cleanName,
        p_capacity: input.capacity,
        p_floor_or_location: input.floor_or_location?.trim() || null,
        p_is_active: input.is_active ?? true,
        p_has_ac: input.has_ac ?? false,
        p_board_type: input.board_type ?? 'whiteboard',
      });

      if (error) {
        return {
          data: null,
          error: error.message,
          code: extractScheduleConflictCode(error.message) || error.code,
        };
      }
      return { data: data as RoomRecord, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to save room.') };
    }
  },

  async deleteRoom(roomId: string): Promise<ServiceResult<{ deleted: boolean; id: string }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    if (!roomId || !UUID_REGEX.test(roomId)) {
      return { data: null, error: 'Valid room UUID is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('admin_delete_room', {
        p_room_id: roomId,
      });
      if (error) {
        return {
          data: null,
          error: error.message,
          code: extractScheduleConflictCode(error.message) ?? error.code,
        };
      }
      return { data: data as { deleted: boolean; id: string }, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to delete room.') };
    }
  },

  async listClassSessions(): Promise<ServiceResult<ClassSessionRecord[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_list_class_sessions');
      if (error) {
        return {
          data: null,
          error: error.message,
          code: extractScheduleConflictCode(error.message) || error.code,
        };
      }
      return { data: normalizeSessionsArray(data), error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load weekly class schedule.') };
    }
  },

  async upsertClassSession(input: {
    id?: string | null;
    group_id: string;
    room_id: string;
    day_of_week: number;
    start_time: string;
    end_time: string;
    notes?: string | null;
  }): Promise<ServiceResult<{ id: string }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    if (!UUID_REGEX.test(input.group_id) || !UUID_REGEX.test(input.room_id)) {
      return { data: null, error: 'Valid group and room selections are required.' };
    }
    if (!Number.isInteger(input.day_of_week) || input.day_of_week < 0 || input.day_of_week > 6) {
      return { data: null, error: 'Invalid day of week selected.' };
    }
    if (!input.start_time || !input.end_time || input.end_time <= input.start_time) {
      return { data: null, error: 'End time must be strictly after start time.' };
    }

    try {
      const { data, error } = await supabase.rpc('admin_upsert_class_session', {
        p_id: input.id && UUID_REGEX.test(input.id) ? input.id : null,
        p_group_id: input.group_id,
        p_room_id: input.room_id,
        p_day_of_week: input.day_of_week,
        p_start_time: input.start_time,
        p_end_time: input.end_time,
        p_notes: input.notes?.trim() || null,
      });

      if (error) {
        return {
          data: null,
          error: error.message,
          code: extractScheduleConflictCode(error.message) ?? error.code,
        };
      }
      return { data: data as { id: string }, error: null };
    } catch (err: unknown) {
      const msg = getErrMessage(err, 'Failed to save class session.');
      return { data: null, error: msg, code: extractScheduleConflictCode(msg) };
    }
  },

  async deleteClassSession(sessionId: string): Promise<ServiceResult<{ deleted: boolean; id: string }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    if (!sessionId || !UUID_REGEX.test(sessionId)) {
      return { data: null, error: 'Valid session UUID is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('admin_delete_class_session', {
        p_session_id: sessionId,
      });
      if (error) {
        return {
          data: null,
          error: error.message,
          code: extractScheduleConflictCode(error.message) || error.code,
        };
      }
      return { data: data as { deleted: boolean; id: string }, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to delete class session.') };
    }
  },

  async getTeacherWeeklySchedule(): Promise<ServiceResult<ClassSessionRecord[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    try {
      const { data, error } = await supabase.rpc('get_teacher_weekly_schedule');
      if (error) {
        return {
          data: null,
          error: error.message,
          code: extractScheduleConflictCode(error.message) || error.code,
        };
      }
      return { data: normalizeSessionsArray(data), error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load teacher weekly schedule.') };
    }
  },

  async getStudentWeeklySchedule(): Promise<ServiceResult<ClassSessionRecord[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    try {
      const { data, error } = await supabase.rpc('get_student_weekly_schedule');
      if (error) {
        return {
          data: null,
          error: error.message,
          code: extractScheduleConflictCode(error.message) || error.code,
        };
      }
      return { data: normalizeSessionsArray(data), error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load student weekly schedule.') };
    }
  },

  async getParentChildWeeklySchedule(studentId: string): Promise<ServiceResult<ClassSessionRecord[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    if (!studentId || !UUID_REGEX.test(studentId)) {
      return { data: null, error: 'Valid student UUID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_parent_child_weekly_schedule', {
        p_student_id: studentId,
      });
      if (error) {
        return {
          data: null,
          error: error.message,
          code: extractScheduleConflictCode(error.message) || error.code,
        };
      }
      return { data: normalizeSessionsArray(data), error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load child weekly schedule.') };
    }
  },

  async extendClassSessionAndNotify(
    sessionId: string,
    newEndTime: string,
    reason?: string
  ): Promise<
    ServiceResult<{
      session_id: string;
      old_end_time: string;
      new_end_time: string;
      notified_parents: number;
    }>
  > {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    if (!sessionId || !UUID_REGEX.test(sessionId)) {
      return { data: null, error: 'Valid session UUID is required.' };
    }
    if (!newEndTime.trim()) {
      return { data: null, error: 'New end time is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('admin_extend_class_session_and_notify', {
        p_session_id: sessionId,
        p_new_end_time: newEndTime.trim(),
        p_reason: reason?.trim() || null,
      });
      if (error) {
        return {
          data: null,
          error: error.message,
          code: extractScheduleConflictCode(error.message) || error.code,
        };
      }
      return {
        data: data as {
          session_id: string;
          old_end_time: string;
          new_end_time: string;
          notified_parents: number;
        },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to extend session end time.') };
    }
  },
};
