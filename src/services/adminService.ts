import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { MAX_CAPACITY_LIMIT } from '../constants/academicCatalog';
import { getCairoDateString } from './attendanceService';
import { extractScheduleConflictCode } from './scheduleService';
import { validateEgyptianMobilePhone } from '../utils/phoneValidation';
import { 
  GroupClass, 
  Teacher, 
  Student, 
  AttendanceRecord, 
  RecentActivity, 
  WeeklyAttendancePoint,
  CreateStudentInput,
  CreateGroupInput,
  UpdateGroupInput,
  CreateTeacherInput,
  RoomBoardType,
  StudentStatusReasonCategory
} from '../types/database';

export interface GroupDetailsStudentItem {
  id: string;
  full_name: string;
  student_code: string;
  grade_level: string;
  status: Student['status'];
  parent_name: string | null;
  parent_phone: string | null;
  status_reason_category?: StudentStatusReasonCategory | null;
  status_reason?: string | null;
}

export interface GroupWithDetails extends GroupClass {
  room_details?: {
    id: string;
    name: string;
    capacity: number;
    floor_or_location: string | null;
    has_ac: boolean;
    board_type: RoomBoardType;
    is_active: boolean;
  } | null;
  sessions: Array<{
    id: string;
    day_of_week: number;
    start_time: string;
    end_time: string;
    room_id: string;
    room_name: string | null;
    notes: string | null;
  }>;
  weekly_hours: number;
  students: GroupDetailsStudentItem[];
}

export interface ServiceResult<T> {
  data: T | null;
  error: string | null;
  code?: string;
}

export interface InviteTeacherResult {
  ok: boolean;
  code:
    | 'INVITED_AND_LINKED'
    | 'ALREADY_LINKED'
    | 'EXISTING_ACCOUNT'
    | 'INVITE_FAILED'
    | 'PROFILE_FAILED'
    | 'LINK_FAILED'
    | 'DEMO_MODE_UNSUPPORTED'
    | string;
  step?: 'invite' | 'profile' | 'link' | 'existing_account';
  teacherId: string;
  userId?: string;
  email?: string;
  existingRole?: string | null;
  message?: string;
}

export interface ParentChildLinkSummary {
  link_id: string;
  student_id: string;
  full_name: string;
  student_code: string;
  grade_level: string;
  group_id: string | null;
  group_name: string | null;
}

export interface AdminParentAccount {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  role: 'parent';
  created_at: string;
  children: ParentChildLinkSummary[];
}

export interface InvitePortalUserResult {
  ok: boolean;
  code:
    | 'INVITED_AND_LINKED'
    | 'ALREADY_LINKED'
    | 'EXISTING_ACCOUNT'
    | 'INVITE_FAILED'
    | 'PROFILE_FAILED'
    | 'LINK_FAILED'
    | 'DEMO_MODE_UNSUPPORTED'
    | string;
  failedStep?: 'invite' | 'profile' | 'link' | 'existing_account';
  role?: 'student' | 'parent' | 'teacher';
  userId?: string;
  email?: string;
  existingRole?: string | null;
  message?: string;
}

export interface AdminDashboardOverviewData {
  stats: {
    totalStudents: { value: string; change: string };
    teachers: { value: string; change: string };
    activeClasses: { value: string; change: string };
    attendanceToday: { value: string; change: string };
  };
  weeklyAttendance: WeeklyAttendancePoint[];
  recentActivities: RecentActivity[];
  studentAttendance: AttendanceRecord[];
}

interface RawGroupRow {
  id: string;
  name: string;
  grade_level: string;
  teacher_id?: string | null;
  teachers?: { full_name?: string | null } | null;
  subject?: string | null;
  room_id?: string | null;
  room?: string | null;
  capacity?: number | null;
  enrolled_count?: number | null;
  schedule?: string | null;
  is_archived?: boolean | null;
  archived_at?: string | null;
  created_at: string;
  updated_at?: string;
}

interface RawStudentRow {
  id: string;
  user_id?: string | null;
  full_name: string;
  student_code: string;
  group_id: string | null;
  groups?: { name?: string | null } | null;
  grade_level: string;
  qr_code_hash: string;
  parent_name?: string | null;
  parent_phone?: string | null;
  status: Student['status'];
  status_reason_category?: StudentStatusReasonCategory | null;
  status_reason?: string | null;
  status_updated_at?: string | null;
  created_at: string;
}

interface RawTeacherRow {
  id: string;
  user_id?: string | null;
  full_name: string;
  subject: string;
  email: string;
  phone?: string | null;
  room_number?: string | null;
  created_at: string;
}

interface RawAttendanceOverviewRow {
  id: string;
  student_id: string;
  students?: { full_name?: string | null } | null;
  groups?: { name?: string | null } | null;
  status: AttendanceRecord['status'];
  check_in_time?: string | null;
  date: string;
  scan_method?: AttendanceRecord['method'];
}

interface RawActivityRow {
  id: string;
  title: string;
  description: string;
  created_at: string;
  type: RecentActivity['type'];
}

function getServiceErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg) return msg;
  }
  return fallback;
}

async function logActivitySafely(title: string, description: string, type: RecentActivity['type']): Promise<void> {
  try {
    await supabase.from('activity_logs').insert([{ title, description, type }]);
  } catch (err: unknown) {
    console.warn('Activity log write skipped:', getServiceErrorMessage(err, 'Unknown error'));
  }
}

export const adminService = {
  /**
   * Fetches real classes / groups from Supabase.
   * Returns empty array if no records exist; returns explicit error on failure.
   */
  async getClasses(): Promise<ServiceResult<GroupClass[]>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }

    try {
      const { data, error } = await supabase
        .from('groups')
        .select('*, teachers(full_name)')
        .order('name', { ascending: true });

      if (error) {
        return { data: null, error: error.message, code: error.code };
      }

      const formatted: GroupClass[] = ((data || []) as RawGroupRow[]).map((d) => ({
        id: d.id,
        name: d.name,
        grade_level: d.grade_level,
        teacher_id: d.teacher_id,
        teacher_name: d.teachers?.full_name || 'Unassigned',
        subject: d.subject || 'General',
        room_id: d.room_id ?? null,
        room: d.room || 'Room 204',
        capacity: d.capacity ?? 30,
        enrolled_count: d.enrolled_count ?? 0,
        schedule: d.schedule,
        is_archived: Boolean(d.is_archived),
        archived_at: d.archived_at ?? null,
        created_at: d.created_at,
        updated_at: d.updated_at,
      }));

      return { data: formatted, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to fetch classes') };
    }
  },

  /**
   * Fetches real students from Supabase, joined with group name.
   */
  async getStudents(): Promise<ServiceResult<Student[]>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }

    try {
      const { data, error } = await supabase
        .from('students')
        .select('*, groups!students_group_id_fkey(name)')
        .order('created_at', { ascending: false });

      if (error) {
        return { data: null, error: error.message, code: error.code };
      }

      const formatted: Student[] = ((data || []) as RawStudentRow[]).map((s) => ({
        id: s.id,
        user_id: s.user_id,
        full_name: s.full_name,
        student_code: s.student_code,
        group_id: s.group_id,
        class_name: s.groups?.name || 'Unassigned',
        grade_level: s.grade_level,
        qr_code_hash: s.qr_code_hash,
        parent_name: s.parent_name,
        parent_phone: s.parent_phone,
        status: s.status,
        status_reason_category: s.status_reason_category ?? null,
        status_reason: s.status_reason ?? null,
        status_updated_at: s.status_updated_at ?? null,
        created_at: s.created_at,
      }));

      return { data: formatted, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to fetch students') };
    }
  },

  /**
   * Fetches teachers directory from Supabase with their real assigned classes.
   */
  async getTeachers(): Promise<ServiceResult<Teacher[]>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }

    try {
      const [teachersRes, groupsRes] = await Promise.all([
        supabase.from('teachers').select('*').order('full_name', { ascending: true }),
        supabase.from('groups').select('id, name, teacher_id').order('name', { ascending: true }),
      ]);

      if (teachersRes.error) {
        return { data: null, error: teachersRes.error.message, code: teachersRes.error.code };
      }

      if (groupsRes.error) {
        return { data: null, error: groupsRes.error.message, code: groupsRes.error.code };
      }

      const groups = (groupsRes.data || []) as Array<{ id: string; name: string; teacher_id: string | null }>;

      const formatted: Teacher[] = ((teachersRes.data || []) as RawTeacherRow[]).map((t) => {
        const assignedClasses = groups
          .filter((g) => g.teacher_id === t.id)
          .map((g) => g.name);

        return {
          id: t.id,
          user_id: t.user_id,
          full_name: t.full_name,
          subject: t.subject,
          email: t.email,
          phone: t.phone,
          room_number: t.room_number,
          assigned_classes: assignedClasses,
          avatar_initials: t.full_name
            .split(' ')
            .map((n: string) => n[0])
            .join('')
            .slice(0, 2)
            .toUpperCase(),
          created_at: t.created_at,
        };
      });

      return { data: formatted, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to fetch teachers') };
    }
  },

  /**
   * Fetches real live overview metrics from Supabase.
   * - Calculates real Present + Late counts for today and last 7 calendar days in Africa/Cairo.
   * - Surfaces failed queries explicitly instead of displaying false success/zeros.
   */
  async getDashboardOverview(): Promise<ServiceResult<AdminDashboardOverviewData>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }

    try {
      // Calculate 7 calendar days in Africa/Cairo ending with today
      const now = new Date();
      const dates: { dateStr: string; label: string }[] = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
        const dateStr = getCairoDateString(d);
        const [y, m, dayNum] = dateStr.split('-');
        const utcDate = new Date(Date.UTC(Number(y), Number(m) - 1, Number(dayNum)));
        const dayName = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(utcDate);
        dates.push({ dateStr, label: `${dayName} ${Number(dayNum)}` });
      }

      const today = dates[6].dateStr;
      const startDate = dates[0].dateStr;

      const [
        studentsRes,
        teachersRes,
        groupsRes,
        attendanceTodayRes,
        attendanceWeekRes,
        recentAttendanceRes,
        activityRes,
      ] = await Promise.all([
        supabase.from('students').select('*', { count: 'exact', head: true }),
        supabase.from('teachers').select('*', { count: 'exact', head: true }),
        supabase.from('groups').select('*', { count: 'exact', head: true }),
        supabase
          .from('attendance')
          .select('*', { count: 'exact', head: true })
          .eq('date', today)
          .in('status', ['Present', 'Late']),
        supabase
          .from('attendance')
          .select('date, status')
          .gte('date', startDate)
          .lte('date', today)
          .in('status', ['Present', 'Late']),
        supabase
          .from('attendance')
          .select('*, students(full_name), groups(name)')
          .order('date', { ascending: false })
          .limit(6),
        supabase
          .from('activity_logs')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(5),
      ]);

      // Surface failed queries explicitly
      if (studentsRes.error) throw new Error(`Failed to load students: ${studentsRes.error.message}`);
      if (teachersRes.error) throw new Error(`Failed to load teachers: ${teachersRes.error.message}`);
      if (groupsRes.error) throw new Error(`Failed to load groups: ${groupsRes.error.message}`);
      if (attendanceTodayRes.error) throw new Error(`Failed to load today attendance: ${attendanceTodayRes.error.message}`);
      if (attendanceWeekRes.error) throw new Error(`Failed to load weekly attendance: ${attendanceWeekRes.error.message}`);
      if (recentAttendanceRes.error) throw new Error(`Failed to load recent logs: ${recentAttendanceRes.error.message}`);
      if (activityRes.error) throw new Error(`Failed to load activity logs: ${activityRes.error.message}`);

      const studentCount = studentsRes.count ?? 0;
      const teacherCount = teachersRes.count ?? 0;
      const groupCount = groupsRes.count ?? 0;
      const presentTodayCount = attendanceTodayRes.count ?? 0;

      // Group weekly counts by Cairo date
      const countsByDate = new Map<string, number>();
      for (const item of dates) {
        countsByDate.set(item.dateStr, 0);
      }
      for (const row of attendanceWeekRes.data || []) {
        if (countsByDate.has(row.date)) {
          countsByDate.set(row.date, countsByDate.get(row.date)! + 1);
        }
      }

      const weeklyAttendance: WeeklyAttendancePoint[] = dates.map((item) => {
        const count = countsByDate.get(item.dateStr) || 0;
        return {
          day: item.label,
          rate: count,
        };
      });

      const studentAttendance: AttendanceRecord[] = ((recentAttendanceRes.data || []) as RawAttendanceOverviewRow[]).map((item) => ({
        id: item.id,
        student_id: item.student_id,
        student_name: item.students?.full_name || 'Student',
        class_name: item.groups?.name || 'Class',
        status: item.status,
        check_in_time: item.check_in_time ? item.check_in_time.slice(0, 5) : '-',
        date: item.date,
        method: item.scan_method,
      }));

      const recentActivities: RecentActivity[] = ((activityRes.data || []) as RawActivityRow[]).map((act) => ({
        id: act.id,
        title: act.title,
        description: act.description,
        timestamp: new Date(act.created_at).toLocaleTimeString('en-US', {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        }),
        type: act.type,
      }));

      return {
        data: {
          stats: {
            totalStudents: {
              value: studentCount.toLocaleString(),
              change: studentCount > 0 ? 'Active students' : 'No students yet',
            },
            teachers: {
              value: teacherCount.toString(),
              change: teacherCount > 0 ? 'Active staff' : 'No teachers yet',
            },
            activeClasses: {
              value: groupCount.toString(),
              change: groupCount > 0 ? 'Active groups' : 'No groups yet',
            },
            attendanceToday: {
              value: `${presentTodayCount}`,
              change: studentCount > 0
                ? `${presentTodayCount} of ${studentCount} present/late today`
                : `${presentTodayCount} present/late today`,
            },
          },
          weeklyAttendance,
          recentActivities,
          studentAttendance,
        },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to load dashboard overview') };
    }
  },

  /**
   * Adds a new student assigned to a group.
   * Validates required inputs, generates QR hash, handles duplicate student codes,
   * and persists group_id correctly to Supabase.
   */
  async addStudent(input: CreateStudentInput): Promise<ServiceResult<Student>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }

    const trimmedName = (input.full_name || '').trim();
    if (!trimmedName || trimmedName.length < 2) {
      return { data: null, error: 'Student full name is required (minimum 2 characters).' };
    }

    if (!input.group_id) {
      return { data: null, error: 'Please select a valid group for the student.' };
    }

    if (!input.grade_level) {
      return { data: null, error: 'Grade level is required.' };
    }

    const phoneValidation = validateEgyptianMobilePhone(input.parent_phone, { required: false });
    if (!phoneValidation.valid) {
      return {
        data: null,
        error: 'Please enter a valid Egyptian mobile number (010, 011, 012, or 015 — 11 digits).',
      };
    }

    // Generate or format student_code
    const studentCode = (input.student_code || '').trim() || `ET-${Math.floor(1000 + Math.random() * 9000)}`;
    // Use random unique identifier for newly created students, preserving any provided identifier
    const randomHash = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `ET-QR-${Math.random().toString(36).substring(2, 10)}-${Date.now().toString(36)}`;
    const qrCodeHash = input.qr_code_hash?.trim() || randomHash;

    try {
      const payload = {
        full_name: trimmedName,
        student_code: studentCode,
        group_id: input.group_id,
        grade_level: input.grade_level,
        qr_code_hash: qrCodeHash,
        parent_name: input.parent_name?.trim() || null,
        parent_phone: input.parent_phone?.trim() || null,
        status: input.status || 'active',
      };

      const { data, error } = await supabase
        .from('students')
        .insert([payload])
        .select('*, groups!students_group_id_fkey(name)')
        .single();

      if (error) {
        // Handle unique constraint violations
        if (error.code === '23505' || error.message.includes('student_code')) {
          return {
            data: null,
            error: `Student code "${studentCode}" is already in use. Please enter a unique code.`,
            code: 'DUPLICATE_CODE',
          };
        }
        return { data: null, error: error.message, code: error.code };
      }

      // Log activity
      await logActivitySafely('New student enrolled', `${data.full_name} • ${data.grade_level}`, 'student');

      const createdStudent: Student = {
        id: data.id,
        user_id: data.user_id,
        full_name: data.full_name,
        student_code: data.student_code,
        group_id: data.group_id,
        class_name: data.groups?.name || 'Class',
        grade_level: data.grade_level,
        qr_code_hash: data.qr_code_hash,
        parent_name: data.parent_name,
        parent_phone: data.parent_phone,
        status: data.status,
        created_at: data.created_at,
      };

      return { data: createdStudent, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to save student to database') };
    }
  },

  /**
   * Adds a new class group and its mandatory weekly class sessions atomically in Supabase.
   */
  async addClass(input: CreateGroupInput): Promise<ServiceResult<GroupClass>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }

    const trimmedName = (input.name || '').trim();
    if (!trimmedName) {
      return { data: null, error: 'Group/Class name is required.' };
    }

    const trimmedGrade = (input.grade_level || '').trim();
    if (!trimmedGrade) {
      return { data: null, error: 'Grade level is required.' };
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const effectiveCapacity = input.capacity === undefined ? 30 : input.capacity;
    if (!Number.isInteger(effectiveCapacity) || effectiveCapacity <= 0) {
      return { data: null, error: 'Capacity must be a positive whole number.' };
    }
    if (effectiveCapacity > MAX_CAPACITY_LIMIT) {
      return {
        data: null,
        error: `Capacity cannot exceed the maximum limit of ${MAX_CAPACITY_LIMIT} students.`,
      };
    }

    const sessions = Array.isArray(input.sessions) ? input.sessions : [];
    if (sessions.length === 0) {
      return {
        data: null,
        error: 'At least one weekly class session (day, start time, end time) is required.',
        code: 'GROUP_SCHEDULE_REQUIRED',
      };
    }

    const normalizedSessions: Array<{
      day_of_week: number;
      start_time: string;
      end_time: string;
      room_id: string | null;
      notes: string | null;
    }> = [];

    for (const sess of sessions) {
      if (!Number.isInteger(sess.day_of_week) || sess.day_of_week < 0 || sess.day_of_week > 6) {
        return {
          data: null,
          error: 'Each scheduled session requires a valid day of the week.',
          code: 'SESSION_TIME_INVALID',
        };
      }
      const startTime = (sess.start_time || '').trim();
      const endTime = (sess.end_time || '').trim();
      if (!startTime || !endTime || endTime <= startTime) {
        return {
          data: null,
          error: 'Session end time must be strictly after start time.',
          code: 'SESSION_TIME_INVALID',
        };
      }
      const sessRoomId =
        sess.room_id && uuidRegex.test(sess.room_id)
          ? sess.room_id
          : input.room_id && uuidRegex.test(input.room_id)
          ? input.room_id
          : null;
      normalizedSessions.push({
        day_of_week: sess.day_of_week,
        start_time: startTime,
        end_time: endTime,
        room_id: sessRoomId,
        notes: sess.notes?.trim() || null,
      });
    }

    // Prevent same-day overlap inside the draft sessions list before RPC roundtrip
    for (let i = 0; i < normalizedSessions.length; i += 1) {
      for (let j = i + 1; j < normalizedSessions.length; j += 1) {
        const a = normalizedSessions[i];
        const b = normalizedSessions[j];
        if (a.day_of_week === b.day_of_week && a.start_time < b.end_time && a.end_time > b.start_time) {
          return {
            data: null,
            error: 'GROUP_CONFLICT: Two weekly sessions for this group overlap on the same day.',
            code: 'GROUP_CONFLICT',
          };
        }
      }
    }

    try {
      const normalizedRoomId = input.room_id && uuidRegex.test(input.room_id) ? input.room_id : null;
      const { data, error } = await supabase.rpc('admin_create_group_with_sessions', {
        p_name: trimmedName,
        p_grade_level: trimmedGrade,
        p_subject: input.subject?.trim() || 'General',
        p_room_id: normalizedRoomId,
        p_room: input.room?.trim() || 'Room 204',
        p_capacity: effectiveCapacity,
        p_teacher_id: input.teacher_id || null,
        p_sessions: normalizedSessions,
      });

      if (error) {
        return {
          data: null,
          error: error.message,
          code: extractScheduleConflictCode(error.message) || error.code,
        };
      }

      const row = (data ?? {}) as Record<string, unknown>;
      const createdGroup: GroupClass = {
        id: String(row.id ?? ''),
        name: String(row.name ?? trimmedName),
        grade_level: String(row.grade_level ?? trimmedGrade),
        teacher_id: typeof row.teacher_id === 'string' ? row.teacher_id : null,
        teacher_name: typeof row.teacher_name === 'string' ? row.teacher_name : 'Unassigned',
        subject: typeof row.subject === 'string' ? row.subject : input.subject?.trim() || 'General',
        room_id: typeof row.room_id === 'string' ? row.room_id : normalizedRoomId,
        room: typeof row.room === 'string' ? row.room : input.room?.trim() || 'Room 204',
        capacity: typeof row.capacity === 'number' ? row.capacity : effectiveCapacity,
        enrolled_count: typeof row.enrolled_count === 'number' ? row.enrolled_count : 0,
        schedule: typeof row.schedule === 'string' ? row.schedule : null,
        is_archived: typeof row.is_archived === 'boolean' ? row.is_archived : false,
        created_at: typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
        updated_at: typeof row.updated_at === 'string' ? row.updated_at : undefined,
      };

      return { data: createdGroup, error: null };
    } catch (err: unknown) {
      const msg = getServiceErrorMessage(err, 'Failed to save group to database');
      return { data: null, error: msg, code: extractScheduleConflictCode(msg) };
    }
  },

  /**
   * Updates editable metadata for an existing class group in Supabase.
   * Preserves teacher_id, enrolled_count, id, and all historical/membership links.
   */
  async updateClass(input: UpdateGroupInput): Promise<ServiceResult<GroupClass>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!input.id || !uuidRegex.test(input.id)) {
      return { data: null, error: 'A valid group UUID is required.' };
    }

    const trimmedName = (input.name || '').trim();
    if (!trimmedName) {
      return { data: null, error: 'Group/Class name is required.' };
    }

    const trimmedGrade = (input.grade_level || '').trim();
    if (!trimmedGrade) {
      return { data: null, error: 'Grade level is required.' };
    }

    if (!Number.isInteger(input.capacity) || input.capacity <= 0) {
      return { data: null, error: 'Capacity must be a positive whole number.' };
    }
    if (input.capacity > MAX_CAPACITY_LIMIT) {
      return {
        data: null,
        error: `Capacity cannot exceed the maximum limit of ${MAX_CAPACITY_LIMIT} students.`,
      };
    }

    try {
      const payload: Record<string, unknown> = {
        name: trimmedName,
        grade_level: trimmedGrade,
        subject: input.subject?.trim() || 'General',
        room: input.room?.trim() || 'Room 204',
        capacity: input.capacity,
        schedule: input.schedule?.trim() || 'Sun - Thu: 08:00 AM - 02:00 PM',
        updated_at: new Date().toISOString(),
      };
      if (input.room_id !== undefined) {
        payload.room_id = input.room_id && uuidRegex.test(input.room_id) ? input.room_id : null;
      }

      const { data, error } = await supabase
        .from('groups')
        .update(payload)
        .eq('id', input.id)
        .select('*, teachers(full_name)')
        .maybeSingle();

      if (error) {
        return { data: null, error: error.message, code: error.code };
      }

      if (!data) {
        return { data: null, error: 'Class group not found or you lack permission to update it.' };
      }

      await logActivitySafely('Class group updated', `${data.name} • ${data.subject}`, 'schedule');

      const updatedGroup: GroupClass = {
        id: data.id,
        name: data.name,
        grade_level: data.grade_level,
        teacher_id: data.teacher_id,
        teacher_name: data.teachers?.full_name || 'Unassigned',
        subject: data.subject,
        room_id: data.room_id ?? null,
        room: data.room,
        capacity: data.capacity,
        enrolled_count: data.enrolled_count ?? 0,
        schedule: data.schedule,
        created_at: data.created_at,
        updated_at: data.updated_at,
      };

      return { data: updatedGroup, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to update group in database') };
    }
  },

  async deleteGroup(
    groupId: string
  ): Promise<ServiceResult<{ deleted: boolean; id: string; detached_students: number }>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!groupId || !uuidRegex.test(groupId.trim())) {
      return { data: null, error: 'A valid group UUID is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('admin_delete_group', {
        p_group_id: groupId.trim(),
      });
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      await logActivitySafely('Class group deleted', `Group ${groupId.trim()} deleted`, 'schedule');
      return {
        data: data as { deleted: boolean; id: string; detached_students: number },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to delete class group') };
    }
  },

  async archiveGroup(
    groupId: string
  ): Promise<ServiceResult<{ archived: boolean; already_archived?: boolean; id: string; name?: string; detached_students: number }>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!groupId || !uuidRegex.test(groupId.trim())) {
      return { data: null, error: 'A valid group UUID is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('admin_archive_group', {
        p_group_id: groupId.trim(),
      });
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      return {
        data: data as {
          archived: boolean;
          already_archived?: boolean;
          id: string;
          name?: string;
          detached_students: number;
        },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to archive class group') };
    }
  },

  async unarchiveGroup(
    groupId: string
  ): Promise<ServiceResult<{ archived: boolean; id: string; name?: string }>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!groupId || !uuidRegex.test(groupId.trim())) {
      return { data: null, error: 'A valid group UUID is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('admin_unarchive_group', {
        p_group_id: groupId.trim(),
      });
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      return {
        data: data as { archived: boolean; id: string; name?: string },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to restore class group') };
    }
  },

  async getGroupsWithDetails(): Promise<ServiceResult<GroupWithDetails[]>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }
    try {
      const { data, error } = await supabase.rpc('admin_list_groups_with_details');
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      const rows = Array.isArray(data) ? (data as GroupWithDetails[]) : [];
      return { data: rows, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to fetch detailed groups') };
    }
  },

  /**
   * Adds a new teacher record to the faculty directory.
   * Does NOT create an Auth account or grant a user role.
   * Enforces trimmed required values, valid email format, and case-insensitive email uniqueness.
   */
  async createTeacher(input: CreateTeacherInput): Promise<ServiceResult<Teacher>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }

    const trimmedName = (input.full_name || '').trim();
    if (!trimmedName || trimmedName.length < 2) {
      return { data: null, error: 'Teacher full name is required (minimum 2 characters).' };
    }

    const trimmedSubject = (input.subject || '').trim();
    if (!trimmedSubject) {
      return { data: null, error: 'Teaching subject is required.' };
    }

    const trimmedEmail = (input.email || '').trim().toLowerCase();
    const emailRegex = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
    if (!trimmedEmail || !emailRegex.test(trimmedEmail)) {
      return { data: null, error: 'A valid email address is required.' };
    }

    const trimmedPhone = (input.phone || '').trim() || null;
    const phoneValidation = validateEgyptianMobilePhone(trimmedPhone, { required: false });
    if (!phoneValidation.valid) {
      return {
        data: null,
        error: 'Please enter a valid Egyptian mobile number (010, 011, 012, or 015 — 11 digits).',
      };
    }

    try {
      const payload: {
        full_name: string;
        subject: string;
        email: string;
        phone: string | null;
      } = {
        full_name: trimmedName,
        subject: trimmedSubject,
        email: trimmedEmail,
        phone: trimmedPhone,
      };

      const { data, error } = await supabase
        .from('teachers')
        .insert([payload])
        .select('*')
        .single();

      if (error) {
        if (
          error.code === '23505' || 
          error.message.includes('unique') || 
          error.message.includes('idx_teachers_email_lower') ||
          error.message.includes('teachers_email_key')
        ) {
          return {
            data: null,
            error: `A teacher with the email "${trimmedEmail}" already exists. Teacher emails must be unique (case-insensitive).`,
            code: '23505',
          };
        }
        return { data: null, error: error.message, code: error.code };
      }

      await logActivitySafely('Teacher added', `${data.full_name} • ${data.subject} (${data.email})`, 'teacher');

      const createdTeacher: Teacher = {
        id: data.id,
        user_id: data.user_id,
        full_name: data.full_name,
        subject: data.subject,
        email: data.email,
        phone: data.phone,
        assigned_classes: [],
        avatar_initials: data.full_name
          .split(' ')
          .map((n: string) => n[0])
          .join('')
          .slice(0, 2)
          .toUpperCase(),
        created_at: data.created_at,
      };

      return { data: createdTeacher, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to create teacher') };
    }
  },

  /**
   * Calls the server-side `invite-teacher` Edge Function for an already-saved teacher record.
   * Keeps the Service Role key strictly on the server.
   */
  async inviteTeacherAccount(
    teacherId: string,
    redirectTo?: string
  ): Promise<ServiceResult<InviteTeacherResult>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }

    const trimmedId = (teacherId || '').trim();
    if (!trimmedId) {
      return { data: null, error: 'Teacher ID is required.' };
    }

    const isLocalDemoMode =
      (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim() === 'edutrack-local-demo-anon-key';
    if (isLocalDemoMode) {
      return {
        data: {
          ok: false,
          code: 'DEMO_MODE_UNSUPPORTED',
          teacherId: trimmedId,
          message:
            'Sending email invitations requires Supabase Auth. The teacher record was saved; link an existing demo account manually.',
        },
        error: null,
      };
    }

    try {
      const { data, error } = await supabase.functions.invoke('invite-teacher', {
        body: {
          teacherId: trimmedId,
          redirectTo,
        },
      });

      if (error) {
        const context = (error as { context?: unknown }).context;
        if (context && typeof (context as Response).json === 'function') {
          try {
            const errJson = (await (context as Response).json()) as InviteTeacherResult;
            if (errJson && typeof errJson.code === 'string') {
              return { data: errJson, error: null };
            }
          } catch {
            // Fall through to generic invoke error
          }
        }
        return {
          data: null,
          error: error.message || 'Failed to invoke invite-teacher function.',
        };
      }

      if (!data || typeof data !== 'object') {
        return { data: null, error: 'Unexpected response from invite-teacher function.' };
      }

      return { data: data as InviteTeacherResult, error: null };
    } catch (err: unknown) {
      return {
        data: null,
        error: getServiceErrorMessage(err, 'Failed to contact invitation service.'),
      };
    }
  },

  /**
   * Assigns, changes, or unassigns the instructor for an existing group.
   * Passing teacherId = null unassigns the instructor.
   */
  async updateGroupTeacher(groupId: string, teacherId: string | null): Promise<ServiceResult<GroupClass>> {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!groupId || !uuidRegex.test(groupId)) {
      return { data: null, error: 'A valid group UUID is required.' };
    }

    const cleanTeacherId = teacherId && teacherId.trim() ? teacherId.trim() : null;
    if (cleanTeacherId && !uuidRegex.test(cleanTeacherId)) {
      return { data: null, error: 'A valid teacher UUID is required for assignment.' };
    }

    try {
      // If assigning a teacher, verify they exist before update
      if (cleanTeacherId) {
        const { data: teacher, error: teacherErr } = await supabase
          .from('teachers')
          .select('id, full_name')
          .eq('id', cleanTeacherId)
          .maybeSingle();

        if (teacherErr) {
          return { data: null, error: `Error validating teacher: ${teacherErr.message}` };
        }
        if (!teacher) {
          return { data: null, error: 'Selected teacher does not exist or has been deleted.' };
        }
      }

      const { data, error } = await supabase
        .from('groups')
        .update({
          teacher_id: cleanTeacherId,
          updated_at: new Date().toISOString(),
        })
        .eq('id', groupId)
        .select('*, teachers(full_name)')
        .maybeSingle();

      if (error) {
        return { data: null, error: error.message, code: error.code };
      }

      if (!data) {
        return { data: null, error: 'Class group not found or you lack permission to update it.' };
      }

      await logActivitySafely(
        'Class instructor updated',
        `${data.name} assigned to: ${data.teachers?.full_name || 'Unassigned'}`,
        'schedule'
      );

      const updatedGroup: GroupClass = {
        id: data.id,
        name: data.name,
        grade_level: data.grade_level,
        teacher_id: data.teacher_id,
        teacher_name: data.teachers?.full_name || 'Unassigned',
        subject: data.subject,
        room: data.room,
        capacity: data.capacity,
        enrolled_count: data.enrolled_count ?? 0,
        schedule: data.schedule,
        created_at: data.created_at,
        updated_at: data.updated_at,
      };

      return { data: updatedGroup, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to update group instructor') };
    }
  },

  /**
   * Updates a student's enrollment status via narrow admin RPC with atomic expected-status compare.
   */
  async updateStudentStatus(
    studentId: string,
    newStatus: Student['status'],
    expectedStatus: Student['status'] | null,
    options?: {
      reasonCategory?: StudentStatusReasonCategory | null;
      reason?: string | null;
    }
  ): Promise<
    ServiceResult<{
      id: string;
      status: Student['status'];
      status_reason_category?: StudentStatusReasonCategory | null;
      status_reason?: string | null;
    }>
  > {
    if (!isSupabaseConfigured()) {
      return {
        data: null,
        error: 'Supabase credentials are not configured in .env',
      };
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!studentId || !uuidRegex.test(studentId.trim())) {
      return { data: null, error: 'A valid student UUID is required.' };
    }

    const validStatuses: Student['status'][] = ['active', 'suspended', 'graduated'];
    if (!validStatuses.includes(newStatus) || (expectedStatus !== null && !validStatuses.includes(expectedStatus))) {
      return { data: null, error: 'Invalid student enrollment status.' };
    }

    const cleanCategory = options?.reasonCategory || null;
    const cleanReason = options?.reason?.trim() || null;

    try {
      const rpcParams: Record<string, unknown> = {
        p_student_id: studentId.trim(),
        p_new_status: newStatus,
        p_expected_status: expectedStatus,
      };
      if (cleanCategory) {
        rpcParams.p_reason_category = cleanCategory;
      }
      if (cleanReason) {
        rpcParams.p_reason = cleanReason;
      }

      const { data, error } = await supabase.rpc('update_student_enrollment_status', rpcParams);

      if (error) {
        return { data: null, error: error.message, code: error.code };
      }

      if (!data || data.id !== studentId.trim().toLowerCase() || data.status !== newStatus) {
        return { data: null, error: 'Unexpected response from student status update.' };
      }

      await logActivitySafely(
        'Student enrollment status updated',
        `Student ${data.id} set to ${data.status}`,
        'student'
      );

      const responseData: {
        id: string;
        status: Student['status'];
        status_reason_category?: StudentStatusReasonCategory | null;
        status_reason?: string | null;
      } = {
        id: data.id,
        status: data.status,
      };
      if ('status_reason_category' in data) {
        responseData.status_reason_category = data.status_reason_category ?? null;
      }
      if ('status_reason' in data) {
        responseData.status_reason = data.status_reason ?? null;
      }

      return {
        data: responseData,
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to update student enrollment status') };
    }
  },

  async updateStudent(input: {
    studentId: string;
    full_name: string;
    grade_level: string;
    group_id: string | null;
    parent_name?: string | null;
    parent_phone?: string | null;
  }): Promise<ServiceResult<Student>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!input.studentId || !uuidRegex.test(input.studentId.trim())) {
      return { data: null, error: 'A valid student UUID is required.' };
    }
    if (!input.full_name.trim() || input.full_name.trim().length < 2) {
      return { data: null, error: 'Student full name must be at least 2 characters.' };
    }
    if (!input.grade_level.trim()) {
      return { data: null, error: 'Grade level is required.' };
    }
    if (!validateEgyptianMobilePhone(input.parent_phone, { required: false }).valid) {
      return {
        data: null,
        error: 'Please enter a valid Egyptian mobile number (010, 011, 012, or 015 — 11 digits).',
      };
    }

    try {
      const { data, error } = await supabase.rpc('admin_update_student', {
        p_student_id: input.studentId.trim(),
        p_full_name: input.full_name.trim(),
        p_grade_level: input.grade_level.trim(),
        p_group_id: input.group_id && uuidRegex.test(input.group_id) ? input.group_id : null,
        p_parent_name: input.parent_name?.trim() || null,
        p_parent_phone: input.parent_phone?.trim() || null,
      });

      if (error) {
        return { data: null, error: error.message, code: error.code };
      }

      const updated = data as Student;
      await logActivitySafely('Student record updated', `${updated.full_name} updated`, 'student');
      return { data: updated, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to update student record') };
    }
  },

  async deleteStudent(studentId: string): Promise<ServiceResult<{ deleted: boolean; id: string }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!studentId || !uuidRegex.test(studentId.trim())) {
      return { data: null, error: 'A valid student UUID is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('admin_delete_student', {
        p_student_id: studentId.trim(),
      });
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      await logActivitySafely('Student record deleted', `Student ${studentId.trim()} deleted`, 'student');
      return { data: data as { deleted: boolean; id: string }, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to delete student record') };
    }
  },

  async updateTeacher(input: {
    teacherId: string;
    full_name: string;
    subject: string;
    email: string;
    phone?: string | null;
    room_number?: string | null;
  }): Promise<ServiceResult<Teacher>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!input.teacherId || !uuidRegex.test(input.teacherId.trim())) {
      return { data: null, error: 'A valid teacher UUID is required.' };
    }
    if (!input.full_name.trim() || input.full_name.trim().length < 2) {
      return { data: null, error: 'Teacher full name must be at least 2 characters.' };
    }
    if (!input.subject.trim()) {
      return { data: null, error: 'Teacher subject is required.' };
    }
    if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(input.email.trim())) {
      return { data: null, error: 'Please provide a valid email address.' };
    }
    if (!validateEgyptianMobilePhone(input.phone, { required: false }).valid) {
      return {
        data: null,
        error: 'Please enter a valid Egyptian mobile number (010, 011, 012, or 015 — 11 digits).',
      };
    }

    try {
      const { data, error } = await supabase.rpc('admin_update_teacher', {
        p_teacher_id: input.teacherId.trim(),
        p_full_name: input.full_name.trim(),
        p_subject: input.subject.trim(),
        p_email: input.email.trim().toLowerCase(),
        p_phone: input.phone?.trim() || null,
        p_room_number: input.room_number?.trim() || null,
      });

      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      const updated = data as Teacher;
      await logActivitySafely('Teacher record updated', `${updated.full_name} updated`, 'teacher');
      return { data: updated, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to update teacher record') };
    }
  },

  async deleteTeacher(teacherId: string): Promise<ServiceResult<{ deleted: boolean; id: string }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!teacherId || !uuidRegex.test(teacherId.trim())) {
      return { data: null, error: 'A valid teacher UUID is required.' };
    }

    try {
      const { data, error } = await supabase.rpc('admin_delete_teacher', {
        p_teacher_id: teacherId.trim(),
      });
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      await logActivitySafely('Teacher record deleted', `Teacher ${teacherId.trim()} deleted`, 'teacher');
      return { data: data as { deleted: boolean; id: string }, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to delete teacher record') };
    }
  },

  async getParentAccounts(): Promise<ServiceResult<AdminParentAccount[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_list_parent_accounts');
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      const rows = Array.isArray(data) ? (data as AdminParentAccount[]) : [];
      return { data: rows, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to load parent accounts') };
    }
  },

  async updateUserProfile(input: {
    userId: string;
    full_name: string;
    phone?: string | null;
  }): Promise<ServiceResult<{ id: string; email: string; full_name: string; role: string; phone: string | null }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!input.userId || !uuidRegex.test(input.userId.trim())) {
      return { data: null, error: 'A valid user UUID is required.' };
    }
    if (!input.full_name.trim() || input.full_name.trim().length < 2) {
      return { data: null, error: 'Full name must be at least 2 characters.' };
    }
    if (!validateEgyptianMobilePhone(input.phone, { required: false }).valid) {
      return {
        data: null,
        error: 'Please enter a valid Egyptian mobile number (010, 011, 012, or 015 — 11 digits).',
      };
    }

    try {
      const { data, error } = await supabase.rpc('admin_update_user_profile', {
        p_user_id: input.userId.trim(),
        p_full_name: input.full_name.trim(),
        p_phone: input.phone?.trim() || null,
      });
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      return {
        data: data as { id: string; email: string; full_name: string; role: string; phone: string | null },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to update user profile') };
    }
  },

  async invitePortalUser(input: {
    role: 'student' | 'parent' | 'teacher';
    email: string;
    fullName?: string;
    phone?: string | null;
    studentId?: string;
    studentIds?: string[];
    teacherId?: string;
    redirectTo?: string;
  }): Promise<ServiceResult<InvitePortalUserResult>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }

    const email = (input.email || '').trim().toLowerCase();
    if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
      return { data: null, error: 'Please enter a valid email address.' };
    }
    if (!validateEgyptianMobilePhone(input.phone, { required: false }).valid) {
      return {
        data: null,
        error: 'Please enter a valid Egyptian mobile number (010, 011, 012, or 015 — 11 digits).',
      };
    }

    const isLocalDemoMode =
      (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim() === 'edutrack-local-demo-anon-key';
    if (isLocalDemoMode) {
      return {
        data: {
          ok: false,
          code: 'DEMO_MODE_UNSUPPORTED',
          role: input.role,
          email,
          message:
            'Sending email invitations requires real Supabase Auth. In demo mode, use Account Linking with existing demo accounts.',
        },
        error: null,
      };
    }

    try {
      const { data, error } = await supabase.functions.invoke('invite-portal-user', {
        body: {
          role: input.role,
          email,
          fullName: input.fullName?.trim(),
          phone: input.phone?.trim() || null,
          studentId: input.studentId,
          studentIds: input.studentIds,
          teacherId: input.teacherId,
          redirectTo: input.redirectTo,
        },
      });

      if (error) {
        const context = (error as { context?: unknown }).context;
        if (context && typeof (context as Response).json === 'function') {
          try {
            const errJson = (await (context as Response).json()) as InvitePortalUserResult;
            if (errJson && typeof errJson.code === 'string') {
              return { data: errJson, error: null };
            }
          } catch {
            // Fall through to generic error
          }
        }
        return { data: null, error: error.message || 'Failed to invoke invite-portal-user function.' };
      }

      if (!data || typeof data !== 'object') {
        return { data: null, error: 'Unexpected response from invite-portal-user function.' };
      }

      return { data: data as InvitePortalUserResult, error: null };
    } catch (err: unknown) {
      return { data: null, error: getServiceErrorMessage(err, 'Failed to contact portal invitation service.') };
    }
  },
};
