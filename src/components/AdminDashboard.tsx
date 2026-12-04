import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Sparkles,
  Circle,
  Users,
  GraduationCap,
  BookOpen,
  CheckCircle2,
  Search,
  Plus,
  ChevronRight,
  Database,
  RefreshCw,
  LogOut,
  AlertCircle,
  Loader2,
  CheckCircle,
  X,
  QrCode,
  Edit2,
  Download,
  Pencil,
  Trash2,
  UserPlus,
  Clock,
  Eye,
  Snowflake,
  Upload,
  Archive,
  RotateCcw,
} from 'lucide-react';
import { AdminBulkImportModal } from './AdminBulkImportModal';
import type { BulkImportEntityKind } from '../services/bulkImportParser';
import { AttendanceQRScanner } from './AttendanceQRScanner';
import { AccountLinkingPanel } from './AccountLinkingPanel';
import { AdminSchedulesPanel } from './AdminSchedulesPanel';
import { AdminParentsPanel } from './AdminParentsPanel';
import { AdminAnalyticsPanel } from './AdminAnalyticsPanel';
import { AdminGroupRequestsPanel } from './AdminGroupRequestsPanel';
import { ChangePasswordButton } from './ChangePasswordModal';
import { CommunicationCenterPanel } from './CommunicationCenterPanel';
import { NotificationCenter } from './NotificationCenter';
import { BrandMark } from './BrandMark';
import { DisplayControls } from './DisplayControls';
import { validateEgyptianMobilePhone } from '../utils/phoneValidation';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { adminService } from '../services/adminService';
import {
  accountLinkingService,
  type ParentStudentLink,
} from '../services/accountLinkingService';
import { groupRequestsService } from '../services/groupRequestsService';
import {
  formatScheduleText12Hour,
  formatTime12Hour,
  formatTimeRange12Hour,
} from '../services/portalPayloadValidation';
import {
  computeWeeklyHours,
  extractScheduleConflictCode,
  scheduleService,
  type ClassSessionRecord,
  type RoomRecord,
} from '../services/scheduleService';
import {
  ACADEMIC_STAGES,
  ACADEMIC_SUBJECTS,
  MAX_CAPACITY_LIMIT,
  STUDENT_STATUS_REASON_CATEGORIES,
  formatBoardTypeLabel,
  formatGradeLabel,
  formatStatusReasonCategoryLabel,
  formatSubjectLabel,
  getGradesForStage,
  getNumericGradeLevel,
  type AcademicStageId,
  type StudentStatusReasonCategory,
} from '../constants/academicCatalog';
import { downloadAttendanceCsv } from '../services/attendanceExport';
import {
  attendanceService,
  AttendanceRosterItem,
  getCairoDateString,
} from '../services/attendanceService';
import {
  AttendanceRecord,
  AttendanceStatus,
  RecentActivity,
  WeeklyAttendancePoint,
  GroupClass,
  Teacher,
  Student,
  StudentEnrolledGroupItem,
} from '../types/database';
import { getPasswordResetRedirectUrl, useAuth } from '../contexts/authState';
import { usePreferences } from '../contexts/preferencesState';
import {
  translateAttendanceMethod,
  translateAttendanceStatus,
  translateFallbackLabel,
  translateOverviewChange,
  translateRole,
  translateStudentStatus,
  type TranslationKey,
} from '../i18n/translations';

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg) return msg;
  }
  return fallback;
}

type AdminTab =
  | 'overview'
  | 'students'
  | 'classes'
  | 'teachers'
  | 'schedules'
  | 'requests'
  | 'parents'
  | 'attendance'
  | 'analytics'
  | 'communication'
  | 'linking'
  | 'settings';
const STUDENTS_PER_PAGE = 25;

const SCHEDULE_DAY_KEYS: Record<number, TranslationKey> = {
  0: 'daySunday',
  1: 'dayMonday',
  2: 'dayTuesday',
  3: 'dayWednesday',
  4: 'dayThursday',
  5: 'dayFriday',
  6: 'daySaturday',
};

interface AdminDashboardProps {
  onSwitchToTeacher?: () => void;
  onOpenStudentCards?: () => void;
  adminName?: string;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  onSwitchToTeacher,
  onOpenStudentCards,
  adminName,
}) => {
  const { user, profile, signOut, isRevalidating } = useAuth();
  const { language, isDark, t } = usePreferences();
  const isSessionRevalidating = Boolean(isRevalidating);
  const displayName = adminName || profile?.full_name || user?.email?.split('@')[0] || t('adminDefaultName');
  const displayInitials = displayName
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [attendanceToastStatus, setAttendanceToastStatus] = useState<AttendanceStatus | null>(null);

  const [stats, setStats] = useState({
    totalStudents: { value: '0', change: 'Loading...' },
    teachers: { value: '0', change: 'Loading...' },
    activeClasses: { value: '0', change: 'Loading...' },
    attendanceToday: { value: '0.0%', change: 'Loading...' },
  });
  const [weeklyAttendance, setWeeklyAttendance] = useState<WeeklyAttendancePoint[]>([]);
  const [recentActivities, setRecentActivities] = useState<RecentActivity[]>([]);
  const [studentAttendance, setStudentAttendance] = useState<AttendanceRecord[]>([]);

  const [classesList, setClassesList] = useState<GroupClass[]>([]);
  const [teachersList, setTeachersList] = useState<Teacher[]>([]);
  const [studentsList, setStudentsList] = useState<Student[]>([]);
  const [parentLinksList, setParentLinksList] = useState<ParentStudentLink[]>([]);
  const [roomsList, setRoomsList] = useState<RoomRecord[]>([]);
  const [classSessionsList, setClassSessionsList] = useState<ClassSessionRecord[]>([]);
  const [classSessionsLoaded, setClassSessionsLoaded] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [studentPage, setStudentPage] = useState(1);

  const [hoveredGroupId, setHoveredGroupId] = useState<string | null>(null);
  const [viewingGroupStudents, setViewingGroupStudents] = useState<GroupClass | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<GroupClass | null>(null);
  const [deleteGroupSubmitting, setDeleteGroupSubmitting] = useState(false);
  const [deleteGroupError, setDeleteGroupError] = useState<string | null>(null);
  const [showArchivedGroups, setShowArchivedGroups] = useState(false);
  const [archivingGroupId, setArchivingGroupId] = useState<string | null>(null);
  const [groupActionError, setGroupActionError] = useState<string | null>(null);

  const [showAddStudentModal, setShowAddStudentModal] = useState(false);
  const [showAddClassModal, setShowAddClassModal] = useState(false);
  const [bulkImportKind, setBulkImportKind] = useState<BulkImportEntityKind | null>(null);
  const [modalSubmitting, setModalSubmitting] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [newStudentName, setNewStudentName] = useState('');
  const [newStudentCode, setNewStudentCode] = useState('');
  const [newStudentGroupId, setNewStudentGroupId] = useState('');
  const [newStudentParentName, setNewStudentParentName] = useState('');
  const [newStudentParentPhone, setNewStudentParentPhone] = useState('');

  const [newClassName, setNewClassName] = useState('');
  const [newClassStage, setNewClassStage] = useState<AcademicStageId | ''>('');
  const [newClassGrade, setNewClassGrade] = useState('Secondary 1');
  const [newClassSubject, setNewClassSubject] = useState('Science');
  const [newClassRoomId, setNewClassRoomId] = useState('');
  const [newClassRoom, setNewClassRoom] = useState('Room 204');
  const [newClassCapacity, setNewClassCapacity] = useState(30);
  const [newClassTeacherId, setNewClassTeacherId] = useState('');
  const [newClassSessions, setNewClassSessions] = useState<
    Array<{ day_of_week: number; start_time: string; end_time: string; room_id: string }>
  >([{ day_of_week: 1, start_time: '16:00', end_time: '18:00', room_id: '' }]);

  const [showAddTeacherModal, setShowAddTeacherModal] = useState(false);
  const [teacherSubmitting, setTeacherSubmitting] = useState(false);
  const [teacherError, setTeacherError] = useState<string | null>(null);
  const [newTeacherName, setNewTeacherName] = useState('');
  const [newTeacherSubject, setNewTeacherSubject] = useState('');
  const [newTeacherEmail, setNewTeacherEmail] = useState('');
  const [newTeacherPhone, setNewTeacherPhone] = useState('');
  const [inviteTeacherOnCreate, setInviteTeacherOnCreate] = useState(false);
  const [pendingCreatedTeacher, setPendingCreatedTeacher] = useState<Teacher | null>(null);
  const [teacherInviteRetryable, setTeacherInviteRetryable] = useState(false);
  const [existingAccountPrompt, setExistingAccountPrompt] = useState<{
    email: string;
    existingRole: string | null;
  } | null>(null);

  const [editingGroupForTeacher, setEditingGroupForTeacher] = useState<GroupClass | null>(null);
  const [selectedTeacherForGroup, setSelectedTeacherForGroup] = useState('');
  const [assignSubmitting, setAssignSubmitting] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [editStudentName, setEditStudentName] = useState('');
  const [editStudentStage, setEditStudentStage] = useState<AcademicStageId | ''>('');
  const [editStudentGrade, setEditStudentGrade] = useState('');
  const [editStudentGroupId, setEditStudentGroupId] = useState('');
  const [editStudentGroupIds, setEditStudentGroupIds] = useState<string[]>([]);
  const [editStudentParentName, setEditStudentParentName] = useState('');
  const [editStudentParentPhone, setEditStudentParentPhone] = useState('');
  const [editStudentSubmitting, setEditStudentSubmitting] = useState(false);
  const [editStudentError, setEditStudentError] = useState<string | null>(null);
  const [newStudentExtraGroupIds, setNewStudentExtraGroupIds] = useState<string[]>([]);
  const [enrollmentsByStudentId, setEnrollmentsByStudentId] = useState<Record<string, StudentEnrolledGroupItem[]>>({});
  const [pendingRequestsCount, setPendingRequestsCount] = useState(0);

  const [deletingStudent, setDeletingStudent] = useState<Student | null>(null);
  const [deleteStudentSubmitting, setDeleteStudentSubmitting] = useState(false);
  const [deleteStudentError, setDeleteStudentError] = useState<string | null>(null);

  const [invitingStudent, setInvitingStudent] = useState<Student | null>(null);
  const [inviteStudentEmail, setInviteStudentEmail] = useState('');
  const [inviteStudentSubmitting, setInviteStudentSubmitting] = useState(false);
  const [inviteStudentError, setInviteStudentError] = useState<string | null>(null);
  const [inviteStudentDemoNotice, setInviteStudentDemoNotice] = useState<string | null>(null);

  const [editingTeacher, setEditingTeacher] = useState<Teacher | null>(null);
  const [editTeacherName, setEditTeacherName] = useState('');
  const [editTeacherSubject, setEditTeacherSubject] = useState('');
  const [editTeacherEmail, setEditTeacherEmail] = useState('');
  const [editTeacherPhone, setEditTeacherPhone] = useState('');
  const [editTeacherSubmitting, setEditTeacherSubmitting] = useState(false);
  const [editTeacherError, setEditTeacherError] = useState<string | null>(null);

  const [deletingTeacher, setDeletingTeacher] = useState<Teacher | null>(null);
  const [deleteTeacherSubmitting, setDeleteTeacherSubmitting] = useState(false);
  const [deleteTeacherError, setDeleteTeacherError] = useState<string | null>(null);

  const [editingClass, setEditingClass] = useState<GroupClass | null>(null);
  const [editClassName, setEditClassName] = useState('');
  const [editClassStage, setEditClassStage] = useState<AcademicStageId | ''>('');
  const [editClassGrade, setEditClassGrade] = useState('');
  const [editClassSubject, setEditClassSubject] = useState('');
  const [editClassRoomId, setEditClassRoomId] = useState('');
  const [editClassRoom, setEditClassRoom] = useState('');
  const [editClassCapacity, setEditClassCapacity] = useState('30');
  const [editClassSchedule, setEditClassSchedule] = useState('');
  const [editClassSubmitting, setEditClassSubmitting] = useState(false);
  const [editClassError, setEditClassError] = useState<string | null>(null);

  const isStudentSubmittingRef = useRef(false);
  const isTeacherSubmittingRef = useRef(false);
  const isGroupAssignSubmittingRef = useRef(false);
  const [pendingStatusChange, setPendingStatusChange] = useState<{
    studentId: string;
    studentName: string;
    expectedStatus: Student['status'] | null;
    nextStatus: Student['status'];
    reasonCategory: StudentStatusReasonCategory | '';
    reason: string;
  } | null>(null);
  const [statusUpdatingStudentId, setStatusUpdatingStudentId] = useState<string | null>(null);
  const [studentStatusError, setStudentStatusError] = useState<string | null>(null);
  const isStatusUpdatingRef = useRef(false);
  const statusMutationSeqRef = useRef(0);
  const isEditClassSubmittingRef = useRef(false);

  const [teachersLoadError, setTeachersLoadError] = useState<string | null>(null);
  const [classesLoadError, setClassesLoadError] = useState<string | null>(null);
  const [teachersLoading, setTeachersLoading] = useState(false);

  const [selectedAttendanceGroupId, setSelectedAttendanceGroupId] = useState('');
  const [selectedAttendanceDate, setSelectedAttendanceDate] = useState(() => getCairoDateString());
  const [rosterList, setRosterList] = useState<AttendanceRosterItem[]>([]);
  const [rosterLoading, setRosterLoading] = useState(false);
  const [rosterError, setRosterError] = useState<string | null>(null);
  const [savingStudentId, setSavingStudentId] = useState<string | null>(null);
  const [attendanceSubTab, setAttendanceSubTab] = useState<'roster' | 'scanner'>('roster');

  const mountedRef = useRef(true);
  const dataReqIdRef = useRef(0);
  const rosterReqIdRef = useRef(0);

  const loadAttendanceRoster = useCallback(async (groupId: string, date: string) => {
    const reqId = ++rosterReqIdRef.current;
    if (!groupId) {
      setRosterList([]);
      return;
    }
    setRosterLoading(true);
    setRosterError(null);
    try {
      const res = await attendanceService.getGroupRosterAttendance(groupId, date);
      if (!mountedRef.current || reqId !== rosterReqIdRef.current) return;
      if (res.error) {
        setRosterError(res.error);
      } else {
        setRosterList(res.data || []);
      }
    } catch (err: unknown) {
      if (!mountedRef.current || reqId !== rosterReqIdRef.current) return;
      setRosterError(getErrorMessage(err, 'Failed to load attendance roster'));
    } finally {
      if (mountedRef.current && reqId === rosterReqIdRef.current) {
        setRosterLoading(false);
      }
    }
  }, []);

  const handleUpdateStatus = async (studentId: string, status: AttendanceStatus) => {
    if (isSessionRevalidating) {
      setRosterError(t('errRevalidatingAttendance'));
      return;
    }
    if (savingStudentId) return;
    setSavingStudentId(studentId);
    setRosterError(null);

    try {
      const res = await attendanceService.saveStudentAttendance({
        student_id: studentId,
        group_id: selectedAttendanceGroupId,
        date: selectedAttendanceDate,
        status,
      });

      if (res.error) {
        setRosterError(
          res.error.includes('NO_GROUP_SCHEDULE') ? t('adminNoGroupScheduleBody') : res.error
        );
      } else {
        setSuccessToast(null);
        setAttendanceToastStatus(status);
        setRosterList((prev) =>
          prev.map((item) =>
            item.student_id === studentId &&
            item.group_id === selectedAttendanceGroupId &&
            item.date === selectedAttendanceDate
              ? {
                  ...item,
                  status,
                  attendance_id: res.data?.id || item.attendance_id,
                  check_in_time: res.data?.check_in_time || null,
                }
              : item
          )
        );
        adminService.getDashboardOverview().then((overviewRes) => {
          if (overviewRes.data) {
            setStats(overviewRes.data.stats);
            setWeeklyAttendance(overviewRes.data.weeklyAttendance);
            setStudentAttendance(overviewRes.data.studentAttendance);
          }
        });
      }
    } catch (err: unknown) {
      setRosterError(getErrorMessage(err, t('errSaveAttendanceFailed')));
    } finally {
      setSavingStudentId(null);
    }
  };

  const reloadTeachers = useCallback(async () => {
    setTeachersLoading(true);
    try {
      const res = await adminService.getTeachers();
      if (res.error) {
        setTeachersLoadError(res.error);
        return false;
      }
      if (res.data) {
        setTeachersList(res.data);
        setTeachersLoadError(null);
        return true;
      }
      setTeachersLoadError('Failed to load teachers directory');
      return false;
    } catch (err: unknown) {
      setTeachersLoadError(getErrorMessage(err, 'Failed to load teachers directory'));
      return false;
    } finally {
      setTeachersLoading(false);
    }
  }, []);

  const refreshRoomsAndSessions = useCallback(() => {
    Promise.all([
      scheduleService.listRooms().catch(() => ({ data: null })),
      scheduleService.listClassSessions().catch(() => ({ data: null })),
    ]).then(([roomsRes, sessionsRes]) => {
      if (!mountedRef.current) return;
      if (Array.isArray(roomsRes?.data)) setRoomsList(roomsRes.data);
      if (Array.isArray(sessionsRes?.data)) {
        setClassSessionsList(sessionsRes.data);
        setClassSessionsLoaded(true);
      }
    });
  }, []);

  const refreshEnrollmentsAndRequests = useCallback(() => {
    Promise.all([
      groupRequestsService.adminListStudentEnrollments().catch(() => ({ data: null })),
      groupRequestsService.adminListGroupRequests('pending').catch(() => ({ data: null })),
    ]).then(([enrRes, reqRes]) => {
      if (!mountedRef.current) return;
      if (Array.isArray(enrRes?.data)) {
        const nextMap: Record<string, StudentEnrolledGroupItem[]> = {};
        for (const entry of enrRes.data) {
          nextMap[entry.student_id] = Array.isArray(entry.groups) ? entry.groups : [];
        }
        setEnrollmentsByStudentId(nextMap);
      }
      if (Array.isArray(reqRes?.data)) {
        setPendingRequestsCount(reqRes.data.length);
      }
    });
  }, []);

  const refreshParentLinks = useCallback(() => {
    accountLinkingService
      .getParentStudentLinks()
      .catch(() => ({ data: null }))
      .then((res) => {
        if (!mountedRef.current) return;
        if (Array.isArray(res?.data)) {
          setParentLinksList(res.data);
        }
      });
  }, []);

  const fetchDashboardSettled = useCallback(async (includeStudents = true) => {
    const [overviewSettled, classesSettled, teachersSettled, studentsSettled] = await Promise.all([
      adminService
        .getDashboardOverview()
        .then((res) => ({ ok: !res.error && !!res.data, data: res.data, error: res.error }))
        .catch((err: unknown) => ({
          ok: false,
          data: null,
          error: getErrorMessage(err, 'Failed to load dashboard overview'),
        })),

      adminService
        .getClasses()
        .then((res) => ({ ok: !res.error && !!res.data, data: res.data, error: res.error }))
        .catch((err: unknown) => ({
          ok: false,
          data: null,
          error: getErrorMessage(err, 'Failed to load classes and groups'),
        })),

      adminService
        .getTeachers()
        .then((res) => ({ ok: !res.error && !!res.data, data: res.data, error: res.error }))
        .catch((err: unknown) => ({
          ok: false,
          data: null,
          error: getErrorMessage(err, 'Failed to load teachers directory'),
        })),

      includeStudents
        ? adminService
            .getStudents()
            .then((res) => ({ ok: !res.error && !!res.data, data: res.data, error: res.error }))
            .catch((err: unknown) => ({
              ok: false,
              data: null,
              error: getErrorMessage(err, 'Failed to load students directory'),
            }))
        : null,
    ]);

    return { overviewSettled, classesSettled, teachersSettled, studentsSettled };
  }, []);

  const applyDashboardSettled = useCallback(
    ({
      overviewSettled,
      classesSettled,
      teachersSettled,
      studentsSettled,
    }: Awaited<ReturnType<typeof fetchDashboardSettled>>) => {
      const errors: string[] = [];

      if (overviewSettled.ok && overviewSettled.data) {
        setStats(overviewSettled.data.stats);
        setWeeklyAttendance(overviewSettled.data.weeklyAttendance);
        setRecentActivities(overviewSettled.data.recentActivities);
        setStudentAttendance(overviewSettled.data.studentAttendance);
      } else if (overviewSettled.error) {
        errors.push(`Overview: ${overviewSettled.error}`);
      }

      if (classesSettled.ok && classesSettled.data) {
        setClassesLoadError(null);
        setClassesList(classesSettled.data);
        if (classesSettled.data.length > 0) {
          const activeIds = new Set(
            classesSettled.data.filter((c) => !c.is_archived).map((c) => c.id)
          );
          const firstClassId =
            classesSettled.data.find((c) => !c.is_archived)?.id ?? '';
          setNewStudentGroupId((prev) =>
            prev && activeIds.has(prev) ? prev : firstClassId
          );
          setSelectedAttendanceGroupId((prev) =>
            prev && activeIds.has(prev) ? prev : firstClassId
          );
        }
      } else {
        const clsErr = classesSettled.error || 'Failed to load classes';
        setClassesLoadError(clsErr);
        errors.push(`Classes: ${clsErr}`);
      }

      if (teachersSettled.ok && teachersSettled.data) {
        setTeachersLoadError(null);
        setTeachersList(teachersSettled.data);
      } else {
        const tchErr = teachersSettled.error || 'Failed to load teachers';
        setTeachersLoadError(tchErr);
        errors.push(`Teachers: ${tchErr}`);
      }

      if (studentsSettled?.ok && studentsSettled.data) {
        setStudentsList(studentsSettled.data);
      } else if (studentsSettled?.error) {
        errors.push(`Students: ${studentsSettled.error}`);
      }

      setLoading(false);

      if (errors.length > 0) {
        setErrorMessage(errors.join(' | '));
        return false;
      } else {
        setErrorMessage(null);
        return true;
      }
    },
    []
  );

  const loadData = useCallback(async (mode: 'full' | 'after-enrollment' = 'full') => {
    const reqId = ++dataReqIdRef.current;
    if (mode === 'full') setLoading(true);
    setErrorMessage(null);
    refreshRoomsAndSessions();
    refreshEnrollmentsAndRequests();
    refreshParentLinks();
    const settled = await fetchDashboardSettled(mode === 'full');
    if (!mountedRef.current || reqId !== dataReqIdRef.current) {
      return true;
    }
    return applyDashboardSettled(settled);
  }, [fetchDashboardSettled, applyDashboardSettled, refreshRoomsAndSessions, refreshEnrollmentsAndRequests, refreshParentLinks]);

  useEffect(() => {
    if (activeTab !== 'attendance' || !selectedAttendanceGroupId || !selectedAttendanceDate) {
      return;
    }

    let cancelled = false;
    const reqId = ++rosterReqIdRef.current;
    const promise = attendanceService.getGroupRosterAttendance(
      selectedAttendanceGroupId,
      selectedAttendanceDate
    );

    Promise.resolve().then(() => {
      if (!cancelled && mountedRef.current && reqId === rosterReqIdRef.current) {
        setRosterLoading(true);
        setRosterError(null);
      }
    });

    promise
      .then((res) => {
        if (cancelled || !mountedRef.current || reqId !== rosterReqIdRef.current) return;
        if (res.error) {
          setRosterError(res.error);
        } else {
          setRosterList(res.data || []);
        }
      })
      .catch((err: unknown) => {
        if (cancelled || !mountedRef.current || reqId !== rosterReqIdRef.current) return;
        setRosterError(getErrorMessage(err, 'Failed to load attendance roster'));
      })
      .finally(() => {
        if (!cancelled && mountedRef.current && reqId === rosterReqIdRef.current) {
          setRosterLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, selectedAttendanceGroupId, selectedAttendanceDate]);

  useEffect(() => {
    mountedRef.current = true;
    const dataReq = dataReqIdRef;
    const rosterReq = rosterReqIdRef;
    const statusMutationSeq = statusMutationSeqRef;
    const reqId = ++dataReq.current;

    refreshRoomsAndSessions();
    refreshEnrollmentsAndRequests();
    refreshParentLinks();
    fetchDashboardSettled().then((settled) => {
      if (!mountedRef.current || reqId !== dataReq.current) return;
      applyDashboardSettled(settled);
    });

    return () => {
      mountedRef.current = false;
      dataReq.current++;
      rosterReq.current++;
      statusMutationSeq.current++;
    };
  }, [fetchDashboardSettled, applyDashboardSettled, refreshRoomsAndSessions, refreshEnrollmentsAndRequests, refreshParentLinks]);

  const handleCreateStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isStudentSubmittingRef.current) return;
    if (isSessionRevalidating) {
      setModalError(t('errRevalidatingBeforeSave'));
      return;
    }
    setModalError(null);

    const trimmedName = newStudentName.trim();
    if (!trimmedName) {
      setModalError(t('errStudentNameRequired'));
      return;
    }

    if (!newStudentGroupId) {
      setModalError(t('errStudentGroupRequired'));
      return;
    }

    const selectedGroup = classesList.find((c) => c.id === newStudentGroupId);
    const gradeLevel = selectedGroup?.grade_level || 'Grade 8';

    const parentPhoneCheck = validateEgyptianMobilePhone(newStudentParentPhone, { required: false });
    if (!parentPhoneCheck.valid) {
      setModalError(t(parentPhoneCheck.errorKey ?? 'errInvalidEgyptianPhone'));
      return;
    }

    isStudentSubmittingRef.current = true;
    setModalSubmitting(true);
    const result = await adminService
      .addStudent({
        full_name: trimmedName,
        student_code: newStudentCode.trim() || undefined,
        group_id: newStudentGroupId,
        grade_level: gradeLevel,
        parent_name: newStudentParentName.trim() || null,
        parent_phone: newStudentParentPhone.trim() || null,
        status: 'active',
      })
      .catch((err: unknown) => ({ data: null, error: getErrorMessage(err, t('errSaveStudentFailed')) }));
    isStudentSubmittingRef.current = false;
    if (!mountedRef.current) return;
    setModalSubmitting(false);

    if (result.error || !result.data) {
      setModalError(result.error || t('errSaveStudentFailed'));
      return;
    }

    const savedStudent = result.data;
    const extraSameGradeIds = newStudentExtraGroupIds.filter((gid) => {
      if (!gid || gid === newStudentGroupId) return false;
      const extraGrp = classesList.find((c) => c.id === gid);
      if (!extraGrp) return false;
      const g1 = getNumericGradeLevel(gradeLevel);
      const g2 = getNumericGradeLevel(extraGrp.grade_level);
      return g1 === null || g2 === null || g1 === g2;
    });
    if (extraSameGradeIds.length > 0) {
      const multiRes = await groupRequestsService.adminSetStudentGroups(savedStudent.id, [
        newStudentGroupId,
        ...extraSameGradeIds,
      ]);
      if (multiRes.error) {
        setModalError(multiRes.error);
        return;
      }
    }

    setStudentsList((previous) => [savedStudent, ...previous.filter((student) => student.id !== savedStudent.id)]);
    setSearchQuery('');
    setStudentPage(1);
    setShowAddStudentModal(false);
    setNewStudentName('');
    setNewStudentCode('');
    setNewStudentParentName('');
    setNewStudentParentPhone('');
    setNewStudentExtraGroupIds([]);

    setSuccessToast(
      t('toastStudentEnrolled', {
        name: savedStudent.full_name,
        group: selectedGroup?.name || 'group',
      })
    );
    setTimeout(() => setSuccessToast(null), 5000);

    // Refresh counts and activity without replacing the confirmed student list.
    void loadData('after-enrollment');
  };

  const openAddClassModal = () => {
    setModalError(null);
    const activeRooms = roomsList.filter((r) => r.is_active);
    const defaultRoom = activeRooms[0] ?? null;
    setNewClassStage('');
    setNewClassGrade('Secondary 1');
    setNewClassSubject('Science');
    setNewClassRoomId(defaultRoom?.id ?? '');
    setNewClassRoom(defaultRoom?.name ?? 'Room 204');
    setNewClassCapacity(defaultRoom?.capacity ?? 30);
    setNewClassTeacherId('');
    setNewClassSessions([
      {
        day_of_week: 1,
        start_time: '16:00',
        end_time: '18:00',
        room_id: defaultRoom?.id ?? '',
      },
    ]);
    setShowAddClassModal(true);
  };

  const handleAddDraftSessionRow = () => {
    setNewClassSessions((prev) => {
      const usedDays = new Set(prev.map((s) => s.day_of_week));
      const preferredOrder = [4, 0, 2, 3, 6, 5, 1];
      const nextDay =
        preferredOrder.find((d) => !usedDays.has(d)) ??
        (((prev[prev.length - 1]?.day_of_week ?? 0) + 3) % 7);
      const last = prev[prev.length - 1];
      return [
        ...prev,
        {
          day_of_week: nextDay,
          start_time: last?.start_time || '16:00',
          end_time: last?.end_time || '18:00',
          room_id: last?.room_id || newClassRoomId || '',
        },
      ];
    });
  };

  const handleCreateClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSessionRevalidating) {
      setModalError(t('errRevalidatingBeforeSave'));
      return;
    }
    setModalError(null);

    const trimmedName = newClassName.trim();
    if (!trimmedName) {
      setModalError(t('errClassNameRequired'));
      return;
    }

    const selectedRoom = roomsList.find((r) => r.id === newClassRoomId);
    const parsedCapacity = Number(newClassCapacity);
    if (parsedCapacity <= 0 || !Number.isInteger(parsedCapacity)) {
      setModalError(t('errClassCapacityInvalid'));
      return;
    }
    if (selectedRoom && parsedCapacity > selectedRoom.capacity) {
      setModalError(
        t('roomCapacityExceededError', {
          capacity: parsedCapacity,
          roomCapacity: selectedRoom.capacity,
        })
      );
      return;
    }
    if (parsedCapacity > MAX_CAPACITY_LIMIT) {
      setModalError(
        t('errCapacityMaxExceeded', {
          capacity: parsedCapacity,
          max: MAX_CAPACITY_LIMIT,
        })
      );
      return;
    }

    if (!Array.isArray(newClassSessions) || newClassSessions.length === 0) {
      setModalError(t('errGroupScheduleRequired'));
      return;
    }

    const activeRooms = roomsList.filter((r) => r.is_active);
    for (let i = 0; i < newClassSessions.length; i += 1) {
      const sess = newClassSessions[i];
      if (!sess.start_time || !sess.end_time || sess.end_time <= sess.start_time) {
        setModalError(t('errSessionTimeInvalid'));
        return;
      }
      if (activeRooms.length > 0 && !(sess.room_id || newClassRoomId)) {
        setModalError(t('errSessionRoomRequired'));
        return;
      }
      for (let j = i + 1; j < newClassSessions.length; j += 1) {
        const other = newClassSessions[j];
        if (
          sess.day_of_week === other.day_of_week &&
          sess.start_time < other.end_time &&
          sess.end_time > other.start_time
        ) {
          setModalError(t('errSessionSelfOverlap'));
          return;
        }
      }
    }

    setModalSubmitting(true);
    const result = await adminService.addClass({
      name: trimmedName,
      grade_level: newClassGrade,
      subject: newClassSubject,
      room: selectedRoom?.name || newClassRoom,
      capacity: parsedCapacity,
      teacher_id: newClassTeacherId || null,
      ...(newClassRoomId ? { room_id: newClassRoomId } : {}),
      sessions: newClassSessions.map((sess) => ({
        day_of_week: sess.day_of_week,
        start_time: sess.start_time,
        end_time: sess.end_time,
        room_id: sess.room_id || newClassRoomId || null,
      })),
    });
    setModalSubmitting(false);

    if (result.error) {
      const errCode = result.code ?? extractScheduleConflictCode(result.error);
      if (errCode === 'GROUP_SCHEDULE_REQUIRED') {
        setModalError(t('errGroupScheduleRequired'));
      } else if (errCode === 'SESSION_TIME_INVALID') {
        setModalError(t('errSessionTimeInvalid'));
      } else if (errCode === 'ROOM_REQUIRED') {
        setModalError(t('errSessionRoomRequired'));
      } else if (errCode === 'ROOM_CONFLICT') {
        setModalError(t('conflictRoomOverlap'));
      } else if (errCode === 'TEACHER_CONFLICT') {
        setModalError(t('conflictTeacherOverlap'));
      } else if (errCode === 'GROUP_CONFLICT') {
        setModalError(t('conflictGroupOverlap'));
      } else if (errCode === 'INACTIVE_ROOM') {
        setModalError(t('conflictInactiveRoom'));
      } else {
        setModalError(result.error);
      }
      return;
    }

    setShowAddClassModal(false);
    setNewClassName('');
    setNewClassTeacherId('');
    setSuccessToast(t('toastClassCreated', { name: result.data?.name || '' }));
    setTimeout(() => setSuccessToast(null), 5000);

    await loadData();
  };

  const openEditClassModal = (cls: GroupClass) => {
    const matchedRoom =
      roomsList.find((r) => cls.room_id && r.id === cls.room_id) ??
      roomsList.find((r) => cls.room && r.name.toLowerCase() === cls.room.trim().toLowerCase());
    setEditingClass(cls);
    setEditClassName(cls.name || '');
    setEditClassStage('');
    setEditClassGrade(cls.grade_level || '');
    setEditClassSubject(cls.subject || '');
    setEditClassRoomId(cls.room_id || matchedRoom?.id || '');
    setEditClassRoom(matchedRoom?.name || cls.room || '');
    setEditClassCapacity(String(cls.capacity ?? 30));
    setEditClassSchedule(cls.schedule || '');
    setEditClassError(null);
    isEditClassSubmittingRef.current = false;
    setEditClassSubmitting(false);
  };

  const handleUpdateClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSessionRevalidating) {
      setEditClassError(t('errRevalidatingBeforeSave'));
      return;
    }
    if (!editingClass) return;
    if (isEditClassSubmittingRef.current) return;

    const trimmedName = editClassName.trim();
    if (!trimmedName) {
      setEditClassError(t('errClassNameRequired'));
      return;
    }

    const trimmedGrade = editClassGrade.trim();
    if (!trimmedGrade) {
      setEditClassError(t('errClassGradeRequired'));
      return;
    }

    const parsedCapacity = Number(editClassCapacity.trim());
    if (!editClassCapacity.trim() || !Number.isInteger(parsedCapacity) || parsedCapacity <= 0) {
      setEditClassError(t('errClassCapacityInvalid'));
      return;
    }

    const selectedRoom = roomsList.find((r) => r.id === editClassRoomId);
    if (selectedRoom && parsedCapacity > selectedRoom.capacity) {
      setEditClassError(
        t('roomCapacityExceededError', {
          capacity: parsedCapacity,
          roomCapacity: selectedRoom.capacity,
        })
      );
      return;
    }
    if (parsedCapacity > MAX_CAPACITY_LIMIT) {
      setEditClassError(
        t('errCapacityMaxExceeded', {
          capacity: parsedCapacity,
          max: MAX_CAPACITY_LIMIT,
        })
      );
      return;
    }

    isEditClassSubmittingRef.current = true;
    setEditClassSubmitting(true);
    setEditClassError(null);

    let result;
    try {
      result = await adminService.updateClass({
        id: editingClass.id,
        name: trimmedName,
        grade_level: trimmedGrade,
        subject: editClassSubject,
        room: selectedRoom?.name || editClassRoom,
        capacity: parsedCapacity,
        schedule: editClassSchedule,
        ...(editClassRoomId ? { room_id: editClassRoomId } : {}),
      });
    } catch (err: unknown) {
      result = { data: null, error: getErrorMessage(err, 'Failed to update class group') };
    }

    if (result.error || !result.data) {
      setEditClassError(result.error || 'Failed to update class group');
      setEditClassSubmitting(false);
      isEditClassSubmittingRef.current = false;
      return;
    }

    const confirmedGroup = result.data;
    setClassesList((prev) => prev.map((c) => (c.id === confirmedGroup.id ? confirmedGroup : c)));
    setEditingClass(null);
    setEditClassSubmitting(false);
    isEditClassSubmittingRef.current = false;

    setSuccessToast(t('toastClassUpdated', { name: confirmedGroup.name }));
    setTimeout(() => setSuccessToast(null), 5000);

    await loadData();
  };

  const handleDeleteGroupConfirm = async () => {
    if (!deletingGroup || deleteGroupSubmitting || isSessionRevalidating) return;
    setDeleteGroupSubmitting(true);
    setDeleteGroupError(null);

    const groupName = deletingGroup.name;
    const res = await adminService.deleteGroup(deletingGroup.id);
    setDeleteGroupSubmitting(false);
    if (res.error) {
      setDeleteGroupError(res.error);
      return;
    }

    setDeletingGroup(null);
    setSuccessToast(t('toastGroupDeleted', { name: groupName }));
    setTimeout(() => setSuccessToast(null), 5000);
    await loadData();
  };

  const handleArchiveGroup = async (cls: GroupClass, fromDeleteModal = false) => {
    if (archivingGroupId || isSessionRevalidating) return;
    setArchivingGroupId(cls.id);
    setGroupActionError(null);
    if (fromDeleteModal) {
      setDeleteGroupError(null);
    }

    const res = await adminService.archiveGroup(cls.id);
    setArchivingGroupId(null);
    if (res.error) {
      if (fromDeleteModal) {
        setDeleteGroupError(res.error);
      } else {
        setGroupActionError(res.error);
      }
      return;
    }

    if (fromDeleteModal) {
      setDeletingGroup(null);
    }
    const nextActive = classesList.find((c) => c.id !== cls.id && !c.is_archived);
    if (selectedAttendanceGroupId === cls.id) {
      setSelectedAttendanceGroupId(nextActive?.id ?? '');
    }
    if (newStudentGroupId === cls.id) {
      setNewStudentGroupId(nextActive?.id ?? '');
    }
    setSuccessToast(t('toastGroupArchived', { name: cls.name }));
    setTimeout(() => setSuccessToast(null), 5000);
    await loadData();
  };

  const handleUnarchiveGroup = async (cls: GroupClass) => {
    if (archivingGroupId || isSessionRevalidating) return;
    setArchivingGroupId(cls.id);
    setGroupActionError(null);
    const res = await adminService.unarchiveGroup(cls.id);
    setArchivingGroupId(null);
    if (res.error) {
      const msg = res.error;
      const friendlyMsg = msg.includes('ROOM_CONFLICT')
        ? t('unarchiveErrRoomConflict', { name: cls.name })
        : msg.includes('TEACHER_CONFLICT')
          ? t('unarchiveErrTeacherConflict', { name: cls.name })
          : msg.includes('INACTIVE_ROOM')
            ? t('unarchiveErrInactiveRoom', { name: cls.name })
            : msg;
      setGroupActionError(friendlyMsg);
      return;
    }

    setSuccessToast(t('toastGroupRestored', { name: cls.name }));
    setTimeout(() => setSuccessToast(null), 5000);
    await loadData();
  };

  const closeAddTeacherModal = () => {
    if (teacherSubmitting) return;
    const hadPendingTeacher = Boolean(pendingCreatedTeacher);
    setShowAddTeacherModal(false);
    setTeacherError(null);
    setPendingCreatedTeacher(null);
    setTeacherInviteRetryable(false);
    setExistingAccountPrompt(null);
    setInviteTeacherOnCreate(false);
    setNewTeacherName('');
    setNewTeacherSubject('');
    setNewTeacherEmail('');
    setNewTeacherPhone('');
    if (hadPendingTeacher) {
      void loadData();
    }
  };

  const runTeacherInviteStep = async (teacherRecord: Teacher) => {
    const inviteRes = await adminService.inviteTeacherAccount(
      teacherRecord.id,
      getPasswordResetRedirectUrl()
    );

    if (inviteRes.error || !inviteRes.data) {
      setTeacherInviteRetryable(true);
      setTeacherError(
        t('errTeacherSavedInviteFailed', {
          step: t('inviteStepInvite'),
          reason: inviteRes.error || 'Invitation request failed.',
        })
      );
      return;
    }

    const inviteOutcome = inviteRes.data;
    if (inviteOutcome.ok) {
      setShowAddTeacherModal(false);
      setPendingCreatedTeacher(null);
      setTeacherInviteRetryable(false);
      setExistingAccountPrompt(null);
      setInviteTeacherOnCreate(false);
      setNewTeacherName('');
      setNewTeacherSubject('');
      setNewTeacherEmail('');
      setNewTeacherPhone('');
      try {
        await loadData();
      } catch {
        // toast still shown below
      }
      setSuccessToast(t('toastTeacherInvitedAndLinked', { name: teacherRecord.full_name }));
      setTimeout(() => setSuccessToast(null), 5000);
      return;
    }

    if (inviteOutcome.code === 'DEMO_MODE_UNSUPPORTED') {
      setShowAddTeacherModal(false);
      setPendingCreatedTeacher(null);
      setTeacherInviteRetryable(false);
      setExistingAccountPrompt(null);
      setInviteTeacherOnCreate(false);
      setNewTeacherName('');
      setNewTeacherSubject('');
      setNewTeacherEmail('');
      setNewTeacherPhone('');
      try {
        await loadData();
      } catch {
        // toast still shown below
      }
      setSuccessToast(t('demoInviteUnsupportedNotice', { name: teacherRecord.full_name }));
      setTimeout(() => setSuccessToast(null), 7000);
      return;
    }

    if (inviteOutcome.code === 'EXISTING_ACCOUNT') {
      setTeacherInviteRetryable(false);
      setExistingAccountPrompt({
        email: inviteOutcome.email || teacherRecord.email,
        existingRole: inviteOutcome.existingRole ?? null,
      });
      setTeacherError(
        t('errExistingAccountForTeacher', {
          email: inviteOutcome.email || teacherRecord.email,
          role: inviteOutcome.existingRole
            ? translateRole(language, inviteOutcome.existingRole)
            : '—',
        })
      );
      return;
    }

    const stepLabel =
      inviteOutcome.step === 'profile'
        ? t('inviteStepProfile')
        : inviteOutcome.step === 'link'
          ? t('inviteStepLink')
          : t('inviteStepInvite');
    setTeacherInviteRetryable(true);
    setTeacherError(
      t('errTeacherSavedInviteFailed', {
        step: stepLabel,
        reason: inviteOutcome.message || 'Operation failed.',
      })
    );
  };

  const handleCreateTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSessionRevalidating) {
      setTeacherError(t('errRevalidatingBeforeSave'));
      return;
    }
    if (isTeacherSubmittingRef.current) return;
    isTeacherSubmittingRef.current = true;
    setTeacherError(null);
    setTeacherInviteRetryable(false);
    setExistingAccountPrompt(null);

    if (pendingCreatedTeacher && inviteTeacherOnCreate) {
      setTeacherSubmitting(true);
      try {
        await runTeacherInviteStep(pendingCreatedTeacher);
      } finally {
        setTeacherSubmitting(false);
        isTeacherSubmittingRef.current = false;
      }
      return;
    }

    const trimmedName = newTeacherName.trim();
    if (!trimmedName || trimmedName.length < 2) {
      setTeacherError(t('errTeacherNameMin'));
      isTeacherSubmittingRef.current = false;
      return;
    }

    const trimmedSubject = newTeacherSubject.trim();
    if (!trimmedSubject) {
      setTeacherError(t('errTeacherSubjectRequired'));
      isTeacherSubmittingRef.current = false;
      return;
    }

    const trimmedEmail = newTeacherEmail.trim().toLowerCase();
    const emailRegex = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
    if (!trimmedEmail || !emailRegex.test(trimmedEmail)) {
      setTeacherError(t('errTeacherEmailInvalid'));
      isTeacherSubmittingRef.current = false;
      return;
    }

    const teacherPhoneCheck = validateEgyptianMobilePhone(newTeacherPhone, { required: false });
    if (!teacherPhoneCheck.valid) {
      setTeacherError(t(teacherPhoneCheck.errorKey ?? 'errInvalidEgyptianPhone'));
      isTeacherSubmittingRef.current = false;
      return;
    }

    setTeacherSubmitting(true);
    let result;
    try {
      result = await adminService.createTeacher({
        full_name: trimmedName,
        subject: trimmedSubject,
        email: trimmedEmail,
        phone: newTeacherPhone.trim() || undefined,
      });
    } catch (err: unknown) {
      result = { data: null, error: getErrorMessage(err, 'Failed to create teacher') };
    }

    if (result.error || !result.data) {
      setTeacherError(result.error || t('errSaveTeacherFailed'));
      setTeacherSubmitting(false);
      isTeacherSubmittingRef.current = false;
      return;
    }

    if (inviteTeacherOnCreate) {
      setPendingCreatedTeacher(result.data);
      try {
        await runTeacherInviteStep(result.data);
      } finally {
        setTeacherSubmitting(false);
        isTeacherSubmittingRef.current = false;
      }
      return;
    }

    setShowAddTeacherModal(false);
    const createdName = result.data.full_name;
    setNewTeacherName('');
    setNewTeacherSubject('');
    setNewTeacherEmail('');
    setNewTeacherPhone('');
    setInviteTeacherOnCreate(false);
    setPendingCreatedTeacher(null);
    setTeacherSubmitting(false);
    isTeacherSubmittingRef.current = false;

    try {
      const refreshed = await loadData();
      if (refreshed === false) {
        setSuccessToast(t('toastTeacherSavedRefreshFailed', { name: createdName }));
      } else {
        setSuccessToast(t('toastTeacherAdded', { name: createdName }));
      }
      setTimeout(() => setSuccessToast(null), 5000);
    } catch {
      setSuccessToast(t('toastTeacherSavedRefreshFailed', { name: createdName }));
      setTimeout(() => setSuccessToast(null), 5000);
    }
  };

  const handleRetryTeacherInvite = async () => {
    if (!pendingCreatedTeacher || isTeacherSubmittingRef.current) return;
    isTeacherSubmittingRef.current = true;
    setTeacherSubmitting(true);
    setTeacherError(null);
    try {
      await runTeacherInviteStep(pendingCreatedTeacher);
    } finally {
      setTeacherSubmitting(false);
      isTeacherSubmittingRef.current = false;
    }
  };

  const handleReviewManualLinking = () => {
    closeAddTeacherModal();
    setActiveTab('linking');
  };

  const handleUpdateGroupTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSessionRevalidating) {
      setAssignError(t('errRevalidatingBeforeSave'));
      return;
    }
    if (!editingGroupForTeacher) return;
    if (isGroupAssignSubmittingRef.current) return;
    isGroupAssignSubmittingRef.current = true;
    setAssignError(null);

    setAssignSubmitting(true);
    let result;
    try {
      result = await adminService.updateGroupTeacher(
        editingGroupForTeacher.id,
        selectedTeacherForGroup || null
      );
    } catch (err: unknown) {
      result = { data: null, error: getErrorMessage(err, 'Failed to update group teacher') };
    }

    if (result.error || !result.data) {
      setAssignError(result.error || t('errUpdateGroupInstructor'));
      setAssignSubmitting(false);
      isGroupAssignSubmittingRef.current = false;
      return;
    }

    const assignedName = result.data.teacher_name || translateFallbackLabel(language, 'Unassigned');
    const groupName = editingGroupForTeacher.name;
    setEditingGroupForTeacher(null);
    setAssignSubmitting(false);
    isGroupAssignSubmittingRef.current = false;

    try {
      const refreshed = await loadData();
      if (refreshed === false) {
        setSuccessToast(t('toastGroupUpdatedRefreshFailed', { group: groupName }));
      } else {
        setSuccessToast(t('toastGroupInstructorSet', { group: groupName, teacher: assignedName }));
      }
      setTimeout(() => setSuccessToast(null), 5000);
    } catch {
      setSuccessToast(t('toastGroupUpdatedRefreshFailed', { group: groupName }));
      setTimeout(() => setSuccessToast(null), 5000);
    }
  };

  const handleRequestStatusChange = (student: Student, nextStatus: Student['status']) => {
    if (isSessionRevalidating || isStatusUpdatingRef.current || nextStatus === student.status) {
      return;
    }
    setStudentStatusError(null);
    setPendingStatusChange({
      studentId: student.id,
      studentName: student.full_name,
      expectedStatus: student.status ?? null,
      nextStatus,
      reasonCategory:
        nextStatus === 'suspended' ? student.status_reason_category || '' : '',
      reason: nextStatus === 'suspended' ? student.status_reason || '' : '',
    });
  };

  const handleConfirmStatusChange = async () => {
    if (!pendingStatusChange || isSessionRevalidating || isStatusUpdatingRef.current) {
      return;
    }
    isStatusUpdatingRef.current = true;
    const reqSeq = ++statusMutationSeqRef.current;
    const target = pendingStatusChange;
    setStatusUpdatingStudentId(target.studentId);
    setStudentStatusError(null);

    const hasSuspensionReason =
      target.nextStatus === 'suspended' &&
      (Boolean(target.reasonCategory) || Boolean(target.reason.trim()));

    try {
      const res = hasSuspensionReason
        ? await adminService.updateStudentStatus(
            target.studentId,
            target.nextStatus,
            target.expectedStatus,
            {
              reasonCategory: target.reasonCategory || null,
              reason: target.reason.trim() || null,
            }
          )
        : await adminService.updateStudentStatus(
            target.studentId,
            target.nextStatus,
            target.expectedStatus
          );
      if (!mountedRef.current || reqSeq !== statusMutationSeqRef.current) {
        return;
      }

      if (res.error || !res.data) {
        const isConflict = res.code === '40001' || /conflict/i.test(res.error || '');
        if (isConflict) {
          setPendingStatusChange(null);
          setStudentStatusError(t('errStudentStatusConflict'));
          await loadData();
        } else {
          setStudentStatusError(res.error || t('errStudentStatusUpdateFailed'));
        }
        return;
      }

      const confirmed = res.data;
      setStudentsList((prev) =>
        prev.map((s) =>
          s.id === confirmed.id
            ? {
                ...s,
                status: confirmed.status,
                status_reason_category:
                  confirmed.status === 'active'
                    ? null
                    : confirmed.status_reason_category ?? (hasSuspensionReason ? target.reasonCategory || null : null),
                status_reason:
                  confirmed.status === 'active'
                    ? null
                    : confirmed.status_reason ?? (hasSuspensionReason ? target.reason.trim() || null : null),
              }
            : s
        )
      );
      setPendingStatusChange(null);
      setSuccessToast(
        t('toastStudentStatusUpdated', {
          name: target.studentName,
          status: translateStudentStatus(language, confirmed.status),
        })
      );
      setTimeout(() => setSuccessToast(null), 5000);
    } catch (err: unknown) {
      if (!mountedRef.current || reqSeq !== statusMutationSeqRef.current) {
        return;
      }
      setStudentStatusError(getErrorMessage(err, t('errStudentStatusUpdateFailed')));
    } finally {
      isStatusUpdatingRef.current = false;
      if (mountedRef.current) {
        setStatusUpdatingStudentId(null);
      }
    }
  };

  const getStudentEnrolledGroups = useCallback(
    (st: Student): StudentEnrolledGroupItem[] => {
      const mapped = enrollmentsByStudentId[st.id];
      if (Array.isArray(mapped) && mapped.length > 0) return mapped;
      if (Array.isArray(st.enrolled_groups) && st.enrolled_groups.length > 0) {
        return st.enrolled_groups;
      }
      if (st.group_id) {
        return [
          {
            id: st.group_id,
            name: st.class_name || '',
            grade_level: st.grade_level,
            subject: null,
          },
        ];
      }
      return [];
    },
    [enrollmentsByStudentId]
  );

  const isStudentInGroup = useCallback(
    (st: Student, groupId: string): boolean => {
      if (st.group_id === groupId) return true;
      return getStudentEnrolledGroups(st).some((g) => g.id === groupId);
    },
    [getStudentEnrolledGroups]
  );

  const getStudentDisplayParentName = (st: Student): string => {
    const linkedNames = Array.from(
      new Set(
        parentLinksList
          .filter((link) => link.student_id === st.id)
          .map((link) => link.parent_name?.trim())
          .filter((name): name is string => Boolean(name))
      )
    );
    if (linkedNames.length > 0) {
      return linkedNames.join(', ');
    }
    return st.parent_name?.trim() || '';
  };

  const getStudentDisplayParentPhone = (st: Student): string => {
    if (st.parent_phone?.trim()) return st.parent_phone.trim();
    const linkedPhone = parentLinksList
      .filter((link) => link.student_id === st.id)
      .map((link) => link.parent_phone?.trim())
      .find((phone): phone is string => Boolean(phone));
    return linkedPhone || '';
  };

  const handleEditStudentOpen = (st: Student) => {
    const currentGroups = getStudentEnrolledGroups(st);
    const currentGroupIds = currentGroups.map((g) => g.id);
    if (st.group_id && !currentGroupIds.includes(st.group_id)) {
      currentGroupIds.unshift(st.group_id);
    }
    setEditingStudent(st);
    setEditStudentName(st.full_name);
    setEditStudentStage('');
    setEditStudentGrade(st.grade_level);
    setEditStudentGroupId(st.group_id || currentGroupIds[0] || '');
    setEditStudentGroupIds(currentGroupIds);
    setEditStudentParentName(getStudentDisplayParentName(st));
    setEditStudentParentPhone(getStudentDisplayParentPhone(st));
    setEditStudentError(null);
  };

  const handleEditStudentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStudent || editStudentSubmitting || isSessionRevalidating) return;
    setEditStudentError(null);

    const orderedGroupIds = editStudentGroupId
      ? [editStudentGroupId, ...editStudentGroupIds.filter((gid) => gid !== editStudentGroupId)]
      : [...editStudentGroupIds];

    const targetGradeNum = getNumericGradeLevel(editStudentGrade);
    if (targetGradeNum !== null) {
      for (const gid of orderedGroupIds) {
        const grp = classesList.find((c) => c.id === gid);
        const grpGradeNum = getNumericGradeLevel(grp?.grade_level);
        if (grp && grpGradeNum !== null && grpGradeNum !== targetGradeNum) {
          setEditStudentError(t('gradeMismatchErrorMsg'));
          return;
        }
      }
    }

    const editPhoneCheck = validateEgyptianMobilePhone(editStudentParentPhone, { required: false });
    if (!editPhoneCheck.valid) {
      setEditStudentError(t(editPhoneCheck.errorKey ?? 'errInvalidEgyptianPhone'));
      return;
    }

    setEditStudentSubmitting(true);

    const prevGroupIds = getStudentEnrolledGroups(editingStudent).map((g) => g.id);
    const groupsChanged =
      prevGroupIds.length !== orderedGroupIds.length ||
      prevGroupIds.some((gid, idx) => gid !== orderedGroupIds[idx]);

    const res = await adminService.updateStudent({
      studentId: editingStudent.id,
      full_name: editStudentName,
      grade_level: editStudentGrade,
      group_id: editStudentGroupId || orderedGroupIds[0] || null,
      parent_name: editStudentParentName || null,
      parent_phone: editStudentParentPhone || null,
    });

    if (res.error) {
      setEditStudentSubmitting(false);
      setEditStudentError(res.error);
      return;
    }

    if (groupsChanged) {
      const multiRes = await groupRequestsService.adminSetStudentGroups(
        editingStudent.id,
        orderedGroupIds
      );
      if (multiRes.error) {
        setEditStudentSubmitting(false);
        setEditStudentError(multiRes.error);
        return;
      }
    }

    setEditStudentSubmitting(false);
    setEditingStudent(null);
    await loadData();
  };

  const handleDeleteStudentConfirm = async () => {
    if (!deletingStudent || deleteStudentSubmitting || isSessionRevalidating) return;
    setDeleteStudentSubmitting(true);
    setDeleteStudentError(null);

    const res = await adminService.deleteStudent(deletingStudent.id);
    setDeleteStudentSubmitting(false);
    if (res.error) {
      setDeleteStudentError(res.error);
      return;
    }
    setDeletingStudent(null);
    await loadData();
  };

  const handleInviteStudentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invitingStudent || inviteStudentSubmitting || isSessionRevalidating) return;
    setInviteStudentSubmitting(true);
    setInviteStudentError(null);
    setInviteStudentDemoNotice(null);

    const res = await adminService.invitePortalUser({
      role: 'student',
      email: inviteStudentEmail,
      fullName: invitingStudent.full_name,
      studentId: invitingStudent.id,
      redirectTo: getPasswordResetRedirectUrl(),
    });

    setInviteStudentSubmitting(false);
    if (res.error) {
      setInviteStudentError(res.error);
      return;
    }
    const payload = res.data;
    if (!payload) {
      setInviteStudentError('Unexpected invitation response.');
      return;
    }
    if (payload.code === 'DEMO_MODE_UNSUPPORTED') {
      setInviteStudentDemoNotice(payload.message || t('demoInviteUnsupportedNotice', { name: invitingStudent.full_name }));
      return;
    }
    if (!payload.ok) {
      setInviteStudentError(payload.message || 'Failed to invite student.');
      return;
    }

    setInvitingStudent(null);
    setSuccessToast(t('portalInviteSuccessMsg', { email: payload.email || inviteStudentEmail }));
    setTimeout(() => setSuccessToast(null), 5000);
    await loadData();
  };

  const handleEditTeacherOpen = (tch: Teacher) => {
    setEditingTeacher(tch);
    setEditTeacherName(tch.full_name);
    setEditTeacherSubject(tch.subject);
    setEditTeacherEmail(tch.email);
    setEditTeacherPhone(tch.phone || '');
    setEditTeacherError(null);
  };

  const handleEditTeacherSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTeacher || editTeacherSubmitting || isSessionRevalidating) return;
    const phoneCheck = validateEgyptianMobilePhone(editTeacherPhone, { required: false });
    if (!phoneCheck.valid) {
      setEditTeacherError(t(phoneCheck.errorKey ?? 'errInvalidEgyptianPhone'));
      return;
    }
    setEditTeacherSubmitting(true);
    setEditTeacherError(null);

    const res = await adminService.updateTeacher({
      teacherId: editingTeacher.id,
      full_name: editTeacherName,
      subject: editTeacherSubject,
      email: editTeacherEmail,
      phone: editTeacherPhone || null,
    });

    setEditTeacherSubmitting(false);
    if (res.error) {
      setEditTeacherError(res.error);
      return;
    }
    setEditingTeacher(null);
    await loadData();
  };

  const handleDeleteTeacherConfirm = async () => {
    if (!deletingTeacher || deleteTeacherSubmitting || isSessionRevalidating) return;
    setDeleteTeacherSubmitting(true);
    setDeleteTeacherError(null);

    const res = await adminService.deleteTeacher(deletingTeacher.id);
    setDeleteTeacherSubmitting(false);
    if (res.error) {
      const rawErr = res.error;
      setDeleteTeacherError(
        rawErr.includes('TEACHER_HAS_ACADEMIC_RECORDS')
          ? t('errTeacherHasAcademicRecords')
          : rawErr
      );
      return;
    }
    setDeletingTeacher(null);
    await loadData();
  };

  const navItems: { id: AdminTab; label: string; icon: string }[] = [
    { id: 'overview', label: t('navAdminOverview'), icon: 'sparkle' },
    { id: 'students', label: t('navAdminStudents'), icon: 'circle' },
    { id: 'classes', label: t('navAdminClasses'), icon: 'circle' },
    { id: 'teachers', label: t('navAdminTeachers'), icon: 'circle' },
    { id: 'schedules', label: t('schedulesTabLabel'), icon: 'circle' },
    { id: 'requests', label: t('adminNavGroupRequests'), icon: 'circle' },
    { id: 'parents', label: t('parentsTabLabel'), icon: 'circle' },
    { id: 'attendance', label: t('navAdminAttendance'), icon: 'circle' },
    { id: 'analytics', label: t('analyticsTabLabel'), icon: 'circle' },
    { id: 'communication', label: t('communicationTabLabel'), icon: 'circle' },
    { id: 'linking', label: t('navAdminLinking'), icon: 'circle' },
    { id: 'settings', label: t('navAdminSettings'), icon: 'circle' },
  ];

  const filteredStudents = studentsList.filter((s) => {
    const q = searchQuery.trim().toLowerCase();
    return (
      s.full_name.toLowerCase().includes(q) ||
      s.student_code.toLowerCase().includes(q) ||
      getStudentDisplayParentName(s).toLowerCase().includes(q) ||
      (s.class_name && s.class_name.toLowerCase().includes(q)) ||
      getStudentEnrolledGroups(s).some((g) => g.name.toLowerCase().includes(q))
    );
  });
  const totalStudentPages = Math.max(1, Math.ceil(filteredStudents.length / STUDENTS_PER_PAGE));
  const visibleStudentPage = Math.min(studentPage, totalStudentPages);
  const studentPageStart = (visibleStudentPage - 1) * STUDENTS_PER_PAGE;
  const visibleStudents = filteredStudents.slice(studentPageStart, studentPageStart + STUDENTS_PER_PAGE);

  const inputBaseClass =
    'w-full px-4 py-2.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400';

  const exportGroup = classesList.find((group) => group.id === selectedAttendanceGroupId);
  const canExportRoster =
    Boolean(exportGroup) &&
    Boolean(selectedAttendanceDate) &&
    !rosterLoading &&
    !rosterError &&
    !savingStudentId &&
    !isSessionRevalidating &&
    rosterList.length > 0 &&
    rosterList.every(
      (item) => item.group_id === selectedAttendanceGroupId && item.date === selectedAttendanceDate
    );

  const activeClassesList = classesList.filter((cls) => !cls.is_archived);
  const archivedClassesCount = classesList.length - activeClassesList.length;
  const visibleClassesList = showArchivedGroups ? classesList : activeClassesList;

  const selectedAttendanceGroupSessions = classSessionsList.filter(
    (s) => s.group_id === selectedAttendanceGroupId
  );
  const selectedAttendanceGroupHasNoSchedule =
    classSessionsLoaded &&
    Boolean(selectedAttendanceGroupId) &&
    selectedAttendanceGroupSessions.length === 0;

  return (
    <div className="min-h-screen bg-[#F8F7F2] dark:bg-[#0B121B] text-[#26334A] dark:text-slate-100 flex font-sans selection:bg-[#D8E8DC] dark:selection:bg-teal-900">
      {/* 1. SIDEBAR */}
      <aside className="w-64 border-e border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2] dark:bg-[#0E1621] p-6 flex-col justify-between hidden md:flex md:sticky md:top-0 md:h-screen md:overflow-y-auto shrink-0">
        <div>
          <div className="flex items-center gap-2.5 mb-10 text-[#174E50] dark:text-teal-300">
            <BrandMark className="w-6 h-6 shrink-0" />
            <span className="text-xl font-extrabold tracking-tight text-[#17213B] dark:text-white">
              {t('brandName')}
            </span>
          </div>

          <nav className="space-y-1.5">
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  data-testid={`admin-nav-${item.id}`}
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-full text-sm font-medium transition-all cursor-pointer ${
                    isActive
                      ? 'bg-[#D8E8DC] dark:bg-teal-950/80 text-[#174E50] dark:text-teal-200 font-semibold shadow-xs'
                      : 'text-[#7B8794] dark:text-slate-400 hover:text-[#26334A] dark:hover:text-white hover:bg-white/60 dark:hover:bg-slate-800/60'
                  }`}
                >
                  {item.icon === 'sparkle' ? (
                    <Sparkles className={`w-3.5 h-3.5 ${isActive ? 'fill-current' : 'text-current'}`} />
                  ) : (
                    <Circle
                      className={`w-2 h-2 ${
                        isActive ? 'fill-current' : 'text-[#A8BDA6] dark:text-slate-600'
                      }`}
                    />
                  )}
                  <span className="flex-1 text-start">{item.label}</span>
                  {item.id === 'requests' && pendingRequestsCount > 0 && (
                    <span
                      data-testid="admin-requests-pending-badge"
                      className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"
                    >
                      {pendingRequestsCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-4">
          {onSwitchToTeacher && (
            <button
              onClick={onSwitchToTeacher}
              className="w-full flex items-center justify-between p-3 rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 text-xs font-semibold text-[#174E50] dark:text-teal-300 hover:bg-[#D8E8DC]/40 dark:hover:bg-slate-800 transition cursor-pointer"
            >
              <span>{t('navGradesFeedback')}</span>
              <ChevronRight className="w-4 h-4 rtl:rotate-180" />
            </button>
          )}

          {onOpenStudentCards && (
            <button
              onClick={onOpenStudentCards}
              className="w-full flex items-center justify-between p-3 rounded-2xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 text-xs font-semibold text-indigo-700 dark:text-teal-200 hover:bg-indigo-50/50 dark:hover:bg-slate-800 transition cursor-pointer"
            >
              <div className="flex items-center gap-2">
                <QrCode className="w-4 h-4 text-indigo-600 dark:text-teal-300" />
                <span>{t('navStudentIdCards')}</span>
              </div>
              <ChevronRight className="w-4 h-4 rtl:rotate-180" />
            </button>
          )}

          <div className="p-4 rounded-3xl bg-[#D8E8DC]/50 dark:bg-teal-950/40 border border-[#A8BDA6]/30 dark:border-teal-800/40">
            <h4 className="text-sm font-semibold text-[#17213B] dark:text-white">
              {t('adminBrandSubtitle')}
            </h4>
            <p className="text-xs text-[#7B8794] dark:text-slate-400 mt-1">
              {t('adminAuthModeSubtitle')}
            </p>
          </div>
        </div>
      </aside>

      {/* 2. MAIN WORKSPACE */}
      <main className="flex-1 w-full p-4 sm:p-6 md:p-10 max-w-7xl mx-auto overflow-y-auto min-w-0">
        {/* Top Header Bar */}
        <header className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6 md:mb-8">
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-[#17213B] dark:text-white tracking-tight">
              {t('adminHeaderTitle')}
            </h1>
            <p className="text-[#7B8794] dark:text-slate-400 text-sm mt-1">
              {t('adminHeaderSubtitle')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            <NotificationCenter
              userId={user?.id ?? null}
              disabled={isSessionRevalidating}
              onNotificationClick={(item) => {
                if (item.category === 'group_request') {
                  setActiveTab('requests');
                } else if (item.category === 'direct_message' || item.category === 'announcement') {
                  setActiveTab('communication');
                } else if (
                  item.category === 'attendance_present' ||
                  item.category === 'attendance_late' ||
                  item.category === 'attendance_absent'
                ) {
                  setActiveTab('attendance');
                } else {
                  setActiveTab('overview');
                }
              }}
            />
            <DisplayControls variant="surface" />

            <div className="px-3.5 py-1.5 rounded-full text-xs font-medium flex items-center gap-1.5 border bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/60">
              <Database className="w-3.5 h-3.5" />
              <span>{t('supabaseLivePill')}</span>
            </div>

            <button
              onClick={() => void loadData()}
              disabled={loading}
              title={t('refreshTooltip')}
              className="p-2.5 rounded-full bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 text-[#7B8794] dark:text-slate-300 hover:text-[#174E50] dark:hover:text-teal-300 transition shadow-xs disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <div className="flex items-center gap-2.5 ps-2 pe-3 py-1.5 bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-full shadow-xs">
              <div className="w-8 h-8 rounded-full bg-[#A8BDA6] dark:bg-teal-900 text-[#174E50] dark:text-teal-100 font-bold text-xs flex items-center justify-center">
                {displayInitials}
              </div>
              <div className="text-start text-xs hidden sm:block">
                <p className="font-bold text-[#17213B] dark:text-white max-w-[120px] truncate">
                  {displayName}
                </p>
                <p className="text-[#7B8794] dark:text-slate-400 text-[10px]">
                  {t('adminRoleLabel')}
                </p>
              </div>
              <ChangePasswordButton disabled={isSessionRevalidating} />
              <button
                onClick={() => signOut()}
                title={t('signOut')}
                className="ms-1 p-1.5 rounded-full text-[#7B8794] dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </header>

        {/* Mobile Section Switcher (< md) */}
        <div className="md:hidden mb-5">
          <select
            aria-label={t('adminHeaderTitle')}
            value={activeTab}
            onChange={(e) => {
              const val = e.target.value;
              if (val === '__teacher__') {
                onSwitchToTeacher?.();
              } else if (val === '__cards__') {
                onOpenStudentCards?.();
              } else {
                setActiveTab(val as AdminTab);
              }
            }}
            className="w-full px-4 py-2.5 rounded-2xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] text-xs font-bold text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
          >
            {navItems.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
            {onSwitchToTeacher && <option value="__teacher__">{t('navGradesFeedback')}</option>}
            {onOpenStudentCards && <option value="__cards__">{t('navStudentIdCards')}</option>}
          </select>
        </div>

        {/* Session Revalidation Notice */}
        {isSessionRevalidating && (
          <div
            data-testid="session-revalidating-banner"
            className="mb-6 p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-700/50 text-amber-900 dark:text-amber-200 text-xs flex items-center gap-2.5 shadow-xs"
          >
            <Loader2 className="w-4 h-4 text-amber-600 dark:text-amber-400 animate-spin shrink-0" />
            <span className="font-semibold">{t('adminRevalidatingNotice')}</span>
          </div>
        )}

        {/* Success Toast */}
        {(attendanceToastStatus || successToast) && (
          <div className="mb-6 p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-700/50 text-emerald-800 dark:text-emerald-200 text-xs flex items-center justify-between shadow-xs animate-in fade-in duration-300">
            <div className="flex items-center gap-2.5">
              <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="font-semibold">
                {attendanceToastStatus
                  ? t('errAttendanceSavedToast', {
                      status: translateAttendanceStatus(language, attendanceToastStatus),
                    })
                  : successToast}
              </span>
            </div>
            <button
              onClick={() => {
                setSuccessToast(null);
                setAttendanceToastStatus(null);
              }}
              className="text-emerald-700 dark:text-emerald-300 hover:text-emerald-900 dark:hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Error Alert */}
        {errorMessage && (
          <div className="mb-6 p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-700/50 text-rose-800 dark:text-rose-200 text-xs flex items-center justify-between shadow-xs">
            <div className="flex items-center gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span>{errorMessage}</span>
            </div>
            <button
              onClick={() => void loadData()}
              className="px-3 py-1 bg-rose-100 dark:bg-rose-900/60 hover:bg-rose-200 dark:hover:bg-rose-800 text-rose-800 dark:text-rose-100 rounded-lg font-semibold transition cursor-pointer"
            >
              {t('retry')}
            </button>
          </div>
        )}

        <div key={activeTab} className="edu-tab-enter">
        {/* TAB 1: OVERVIEW */}
        {activeTab === 'overview' && (
          <div className="space-y-6">
            {/* 4 Stat Cards Row */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              <div className="edu-kpi-card edu-tab-enter edu-stagger-1 bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs">
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-9 h-9 rounded-xl bg-[#D8E8DC] dark:bg-teal-950/70 flex items-center justify-center text-[#174E50] dark:text-teal-300">
                    <Users className="w-5 h-5" />
                  </div>
                  <span className="text-xs font-semibold text-[#7B8794] dark:text-slate-400">
                    {t('statTotalStudents')}
                  </span>
                </div>
                <div className="text-3xl font-extrabold text-[#17213B] dark:text-white tracking-tight">
                  {stats.totalStudents.value}
                </div>
                <p className="text-xs text-[#7B8794] dark:text-slate-400 mt-1 font-medium">
                  {translateOverviewChange(language, stats.totalStudents.change)}
                </p>
              </div>

              <div className="edu-kpi-card edu-tab-enter edu-stagger-2 bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs">
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-9 h-9 rounded-xl bg-[#E6E1F5] dark:bg-violet-950/60 flex items-center justify-center text-[#553B8F] dark:text-violet-300">
                    <GraduationCap className="w-5 h-5" />
                  </div>
                  <span className="text-xs font-semibold text-[#7B8794] dark:text-slate-400">
                    {t('statTeachers')}
                  </span>
                </div>
                <div className="text-3xl font-extrabold text-[#17213B] dark:text-white tracking-tight">
                  {stats.teachers.value}
                </div>
                <p className="text-xs text-[#7B8794] dark:text-slate-400 mt-1 font-medium">
                  {translateOverviewChange(language, stats.teachers.change)}
                </p>
              </div>

              <div className="edu-kpi-card edu-tab-enter edu-stagger-3 bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs">
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-9 h-9 rounded-xl bg-[#DCF2F7] dark:bg-cyan-950/60 flex items-center justify-center text-[#174E50] dark:text-cyan-300">
                    <BookOpen className="w-5 h-5" />
                  </div>
                  <span className="text-xs font-semibold text-[#7B8794] dark:text-slate-400">
                    {t('statActiveClasses')}
                  </span>
                </div>
                <div className="text-3xl font-extrabold text-[#17213B] dark:text-white tracking-tight">
                  {stats.activeClasses.value}
                </div>
                <p className="text-xs text-[#7B8794] dark:text-slate-400 mt-1 font-medium">
                  {translateOverviewChange(language, stats.activeClasses.change)}
                </p>
              </div>

              <div className="edu-kpi-card edu-tab-enter edu-stagger-4 bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs">
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-9 h-9 rounded-xl bg-[#F2EBDD] dark:bg-amber-950/60 flex items-center justify-center text-[#A65E14] dark:text-amber-300">
                    <CheckCircle2 className="w-5 h-5" />
                  </div>
                  <span className="text-xs font-semibold text-[#7B8794] dark:text-slate-400">
                    {t('statAttendanceToday')}
                  </span>
                </div>
                <div className="text-3xl font-extrabold text-[#17213B] dark:text-white tracking-tight">
                  {stats.attendanceToday.value}
                </div>
                <p className="text-xs text-[#7B8794] dark:text-slate-400 mt-1 font-medium">
                  {translateOverviewChange(language, stats.attendanceToday.change)}
                </p>
              </div>
            </div>

            {/* Chart + Recent Activity */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs">
                <div className="mb-4">
                  <h3 className="text-base font-bold text-[#17213B] dark:text-white">
                    {t('overviewChartTitle')}
                  </h3>
                  <p className="text-xs text-[#7B8794] dark:text-slate-400 mt-0.5">
                    {t('overviewChartSubtitle')}
                  </p>
                </div>

                <div className="h-64 w-full pt-4" dir="ltr">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={weeklyAttendance} margin={{ top: 10, right: 20, left: -20, bottom: 0 }}>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke={isDark ? '#1E293B' : '#E6E8E2'}
                      />
                      <XAxis
                        dataKey="day"
                        tickLine={false}
                        axisLine={{ stroke: isDark ? '#334155' : '#E6E8E2' }}
                        tick={{ fill: isDark ? '#94A3B8' : '#7B8794', fontSize: 11 }}
                      />
                      <YAxis
                        domain={[0, 'auto']}
                        allowDecimals={false}
                        tickLine={false}
                        axisLine={false}
                        tick={{ fill: isDark ? '#94A3B8' : '#7B8794', fontSize: 11 }}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: isDark ? '#0F172A' : '#FFFFFF',
                          borderRadius: '12px',
                          border: isDark ? '1px solid #334155' : '1px solid #E6E8E2',
                          boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                          fontSize: '12px',
                          color: isDark ? '#F8FAFC' : '#26334A',
                        }}
                        formatter={(val) => [
                          `${val ?? 0} ${t('chartAttendeesSuffix')}`,
                          t('chartPresentPlusLate'),
                        ]}
                      />
                      <Line
                        type="monotone"
                        dataKey="rate"
                        stroke={isDark ? '#2DD4BF' : '#174E50'}
                        strokeWidth={2.5}
                        dot={{
                          fill: isDark ? '#2DD4BF' : '#174E50',
                          r: 4,
                          strokeWidth: 2,
                          stroke: isDark ? '#131E2B' : '#FFFFFF',
                        }}
                        activeDot={{ r: 6, fill: isDark ? '#2DD4BF' : '#174E50' }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="lg:col-span-5 bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs flex flex-col justify-between">
                <div>
                  <h3 className="text-base font-bold text-[#17213B] dark:text-white mb-5">
                    {t('recentActivityTitle')}
                  </h3>
                  {recentActivities.length === 0 ? (
                    <div className="py-8 text-center text-xs text-[#7B8794] dark:text-slate-400">
                      {t('recentActivityEmpty')}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {recentActivities.map((act) => (
                        <div key={act.id} className="flex items-start justify-between gap-3 text-xs">
                          <div className="flex items-start gap-3">
                            <div className="w-2 h-2 rounded-full bg-[#174E50] dark:bg-teal-400 mt-1.5 shrink-0" />
                            <div>
                              <p className="font-semibold text-[#17213B] dark:text-white">{act.title}</p>
                              <p className="text-[#7B8794] dark:text-slate-400 text-[11px] mt-0.5">
                                {act.description}
                              </p>
                            </div>
                          </div>
                          <span className="text-[#9AA39C] dark:text-slate-500 text-[11px] shrink-0">
                            {act.timestamp}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-4 border-t border-[#E6E8E2] dark:border-slate-800 mt-4 flex items-center justify-between">
                  <span className="text-xs text-[#7B8794] dark:text-slate-400">
                    {t('databaseLiveFeed')}
                  </span>
                  <button
                    onClick={() => setActiveTab('students')}
                    className="text-xs text-[#174E50] dark:text-teal-300 font-semibold hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    {t('viewAllStudents')} <ChevronRight className="w-3.5 h-3.5 rtl:rotate-180" />
                  </button>
                </div>
              </div>
            </div>

            {/* Bottom Section: Student Attendance Table */}
            <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs">
              <div className="flex items-center justify-between mb-5">
                <h3 className="text-base font-bold text-[#17213B] dark:text-white">
                  {t('studentAttendanceTitle')}
                </h3>
                <button
                  onClick={() => setActiveTab('attendance')}
                  className="px-4 py-2 rounded-full border border-[#E6E8E2] dark:border-slate-700 text-xs font-semibold text-[#174E50] dark:text-teal-300 hover:bg-[#D8E8DC]/40 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  {t('viewLog')}
                </button>
              </div>

              {studentAttendance.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#7B8794] dark:text-slate-400">
                  {t('noAttendanceToday')}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-start text-xs">
                    <thead>
                      <tr className="bg-[#D8E8DC]/30 dark:bg-slate-800/70 text-[#7B8794] dark:text-slate-300 font-semibold uppercase tracking-wider rounded-xl">
                        <th className="py-3 px-4 rounded-s-xl">{t('colStudent')}</th>
                        <th className="py-3 px-4">{t('colClass')}</th>
                        <th className="py-3 px-4">{t('colStatus')}</th>
                        <th className="py-3 px-4 rounded-e-xl">{t('colCheckIn')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E6E8E2]/60 dark:divide-slate-800">
                      {studentAttendance.map((item) => (
                        <tr key={item.id} className="hover:bg-[#F8F7F2]/60 dark:hover:bg-slate-800/40 transition">
                          <td className="py-3.5 px-4 font-semibold text-[#17213B] dark:text-white">
                            {item.student_name}
                          </td>
                          <td className="py-3.5 px-4 text-[#7B8794] dark:text-slate-300">
                            {item.class_name}
                          </td>
                          <td className="py-3.5 px-4">
                            <span
                              className={`inline-block px-3 py-1 rounded-full text-[11px] font-semibold ${
                                item.status === 'Present'
                                  ? 'bg-[#D8E8DC] text-[#174E50] dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : item.status === 'Late'
                                  ? 'bg-[#FCE8D3] text-[#A65E14] dark:bg-amber-950/60 dark:text-amber-300'
                                  : 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                              }`}
                            >
                              {translateAttendanceStatus(language, item.status)}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-[#7B8794] dark:text-slate-400 font-mono text-[11px]">
                            {item.check_in_time ? formatTime12Hour(item.check_in_time, language) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: STUDENTS */}
        {activeTab === 'students' && (
          <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-xl font-bold text-[#17213B] dark:text-white">
                  {t('enrolledStudentsTitle')}
                </h3>
                <p className="text-xs text-[#7B8794] dark:text-slate-400">
                  {t('enrolledStudentsSubtitle')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  data-testid="open-bulk-import-students-btn"
                  onClick={() => setBulkImportKind('students')}
                  className="px-4 py-2.5 bg-white dark:bg-[#0D1520] border border-[#174E50]/30 dark:border-teal-700 text-[#174E50] dark:text-teal-300 rounded-full text-xs font-semibold hover:bg-[#D8E8DC]/40 transition flex items-center gap-1.5 shadow-xs cursor-pointer"
                >
                  <Upload className="w-4 h-4" /> {t('bulkImportBtn')}
                </button>
                <button
                  onClick={() => {
                    setModalError(null);
                    setShowAddStudentModal(true);
                  }}
                  className="px-4 py-2.5 bg-[#174E50] dark:bg-[#147477] text-white rounded-full text-xs font-semibold hover:bg-[#174E50]/90 dark:hover:bg-[#106063] transition flex items-center gap-1.5 shadow-xs cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> {t('addStudentBtn')}
                </button>
              </div>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 absolute start-3.5 top-3 text-[#7B8794] dark:text-slate-400" />
              <input
                type="text"
                placeholder={t('searchStudentsPlaceholder')}
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setStudentPage(1);
                }}
                className="w-full ps-10 pe-4 py-2.5 rounded-full border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white text-xs focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
              />
            </div>

            {studentStatusError && (
              <div
                role="alert"
                className="rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs font-medium text-rose-700 dark:text-rose-300"
              >
                {studentStatusError}
              </div>
            )}

            {loading ? (
              <div className="py-12 flex flex-col items-center justify-center gap-3 text-xs text-[#7B8794] dark:text-slate-400">
                <Loader2 className="w-6 h-6 animate-spin text-[#174E50] dark:text-teal-400" />
                <span>{t('loadingStudents')}</span>
              </div>
            ) : filteredStudents.length === 0 ? (
              <div className="py-12 text-center border-2 border-dashed border-[#E6E8E2] dark:border-slate-800 rounded-2xl p-8 space-y-2">
                <Users className="w-8 h-8 text-[#A8BDA6] dark:text-slate-500 mx-auto" />
                <p className="text-sm font-semibold text-[#17213B] dark:text-white">
                  {t('noStudentsFound')}
                </p>
                <p className="text-xs text-[#7B8794] dark:text-slate-400">
                  {studentsList.length === 0 ? t('noStudentsDbEmpty') : t('noStudentsMatchSearch')}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-start text-xs">
                  <thead>
                    <tr className="bg-[#D8E8DC]/30 dark:bg-slate-800/70 text-[#7B8794] dark:text-slate-300 font-semibold uppercase tracking-wider rounded-xl">
                      <th className="py-3 px-4 rounded-s-xl">{t('colName')}</th>
                      <th className="py-3 px-4">{t('colCode')}</th>
                      <th className="py-3 px-4">{t('colClassGroup')}</th>
                      <th className="py-3 px-4">{t('colGrade')}</th>
                      <th className="py-3 px-4">{t('colParentName')}</th>
                      <th className="py-3 px-4">{t('colContact')}</th>
                      <th className="py-3 px-4">{t('colStatus')}</th>
                      <th className="py-3 px-4 rounded-e-xl">{t('editActionBtn')} / {t('deleteActionBtn')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6E8E2] dark:divide-slate-800">
                    {visibleStudents.map((st) => (
                      <tr key={st.id} className="hover:bg-[#F8F7F2]/60 dark:hover:bg-slate-800/40 transition">
                        <td className="py-3.5 px-4 font-bold text-[#17213B] dark:text-white">
                          {st.full_name}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-[#7B8794] dark:text-slate-300">
                          {st.student_code}
                        </td>
                        <td className="py-3.5 px-4 text-[#174E50] dark:text-teal-300 font-semibold" data-testid={`student-groups-cell-${st.id}`}>
                          {(() => {
                            const enrolledGroups = getStudentEnrolledGroups(st);
                            if (enrolledGroups.length === 0) {
                              return <span>{st.class_name || t('unassigned')}</span>;
                            }
                            if (enrolledGroups.length === 1) {
                              return <span>{enrolledGroups[0].name || st.class_name || t('unassigned')}</span>;
                            }
                            return (
                              <div className="space-y-1">
                                <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#D8E8DC] dark:bg-teal-950 text-[#174E50] dark:text-teal-200">
                                  {t('enrolledGroupsCountLabel', { count: enrolledGroups.length })}
                                </span>
                                <div className="flex flex-wrap gap-1">
                                  {enrolledGroups.map((g) => (
                                    <span
                                      key={g.id}
                                      className="inline-block px-2 py-0.5 rounded-md bg-teal-50/70 dark:bg-teal-950/50 border border-teal-200/70 dark:border-teal-800 text-[11px] font-semibold"
                                    >
                                      {g.name}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            );
                          })()}
                        </td>
                        <td className="py-3.5 px-4 text-[#7B8794] dark:text-slate-300">
                          {st.grade_level}
                        </td>
                        <td
                          data-testid={`student-parent-name-${st.id}`}
                          className="py-3.5 px-4 text-[#7B8794] dark:text-slate-300"
                        >
                          {getStudentDisplayParentName(st) || '—'}
                        </td>
                        <td className="py-3.5 px-4 text-[#7B8794] dark:text-slate-300">
                          {getStudentDisplayParentPhone(st) || '—'}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="flex flex-col gap-1.5">
                            <div className="flex items-center gap-2">
                              <span
                                className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                                  st.status === 'active'
                                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                    : st.status === 'suspended'
                                    ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                    : 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                                }`}
                              >
                                {st.status ? translateStudentStatus(language, st.status) : '—'}
                              </span>
                              <select
                                aria-label={t('studentStatusSelectAria', { name: st.full_name })}
                                value={
                                  pendingStatusChange?.studentId === st.id
                                    ? pendingStatusChange.nextStatus
                                    : st.status ?? ''
                                }
                                disabled={isSessionRevalidating || Boolean(statusUpdatingStudentId)}
                                onChange={(e) => {
                                  const next = e.target.value as Student['status'];
                                  if (next === st.status) {
                                    if (pendingStatusChange?.studentId === st.id) {
                                      setPendingStatusChange(null);
                                    }
                                    return;
                                  }
                                  handleRequestStatusChange(st, next);
                                }}
                                className="rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] px-2 py-1 text-[11px] font-medium text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400 disabled:opacity-50"
                              >
                                {!st.status && <option value="" disabled>—</option>}
                                <option value="active">{translateStudentStatus(language, 'active')}</option>
                                <option value="suspended">{translateStudentStatus(language, 'suspended')}</option>
                                <option value="graduated">{translateStudentStatus(language, 'graduated')}</option>
                              </select>
                            </div>
                            {st.status === 'suspended' &&
                              (st.status_reason_category || st.status_reason) &&
                              pendingStatusChange?.studentId !== st.id && (
                                <div
                                  data-testid={`student-status-reason-${st.id}`}
                                  className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 px-2 py-1 text-[10px] text-rose-800 dark:text-rose-200 leading-snug"
                                >
                                  <span className="font-semibold">{t('suspensionReasonBadgePrefix')} </span>
                                  {st.status_reason_category
                                    ? formatStatusReasonCategoryLabel(st.status_reason_category, language)
                                    : ''}
                                  {st.status_reason_category && st.status_reason ? ' — ' : ''}
                                  {st.status_reason || ''}
                                </div>
                              )}
                            {pendingStatusChange?.studentId === st.id && (
                              <div className="flex flex-col gap-1.5 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-[#F8F7F2] dark:bg-slate-800/70 px-2.5 py-2 text-[11px]">
                                <span className="text-[#17213B] dark:text-slate-200 font-medium">
                                  {t('confirmStatusChangePrompt', {
                                    name: st.full_name,
                                    status: translateStudentStatus(language, pendingStatusChange.nextStatus),
                                  })}
                                </span>
                                {pendingStatusChange.nextStatus === 'suspended' && (
                                  <div className="space-y-1.5">
                                    <select
                                      aria-label={t('statusReasonCategoryLabel')}
                                      data-testid="student-status-reason-category"
                                      value={pendingStatusChange.reasonCategory}
                                      onChange={(e) =>
                                        setPendingStatusChange((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                reasonCategory: e.target.value as StudentStatusReasonCategory | '',
                                              }
                                            : null
                                        )
                                      }
                                      disabled={statusUpdatingStudentId === st.id}
                                      className="w-full rounded-lg border border-[#E6E8E2] dark:border-slate-600 bg-white dark:bg-[#0D1520] px-2 py-1 text-[11px] text-[#17213B] dark:text-white"
                                    >
                                      <option value="">{t('statusReasonCategoryPlaceholder')}</option>
                                      {STUDENT_STATUS_REASON_CATEGORIES.map((cat) => (
                                        <option key={cat.value} value={cat.value}>
                                          {cat[language]}
                                        </option>
                                      ))}
                                    </select>
                                    <input
                                      type="text"
                                      aria-label={t('statusReasonDetailsLabel')}
                                      data-testid="student-status-reason-input"
                                      maxLength={300}
                                      placeholder={t('statusReasonPlaceholder')}
                                      value={pendingStatusChange.reason}
                                      onChange={(e) =>
                                        setPendingStatusChange((prev) =>
                                          prev ? { ...prev, reason: e.target.value } : null
                                        )
                                      }
                                      disabled={statusUpdatingStudentId === st.id}
                                      className="w-full rounded-lg border border-[#E6E8E2] dark:border-slate-600 bg-white dark:bg-[#0D1520] px-2 py-1 text-[11px] text-[#17213B] dark:text-white"
                                    />
                                  </div>
                                )}
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={isSessionRevalidating || statusUpdatingStudentId === st.id}
                                    onClick={handleConfirmStatusChange}
                                    className="px-2.5 py-1 rounded-lg bg-[#174E50] dark:bg-[#147477] text-white font-semibold hover:bg-[#174E50]/90 disabled:opacity-50 cursor-pointer"
                                  >
                                    {statusUpdatingStudentId === st.id
                                      ? t('savingStatusBtn')
                                      : t('confirmStatusBtn')}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={statusUpdatingStudentId === st.id}
                                    onClick={() => setPendingStatusChange(null)}
                                    className="px-2 py-1 rounded-lg border border-[#E6E8E2] dark:border-slate-600 text-[#7B8794] dark:text-slate-300 font-semibold hover:bg-white dark:hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
                                  >
                                    {t('cancelStatusBtn')}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              data-testid={`edit-student-btn-${st.id}`}
                              aria-label={t('editActionBtn')}
                              disabled={isSessionRevalidating}
                              onClick={() => handleEditStudentOpen(st)}
                              className="p-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              data-testid={`delete-student-btn-${st.id}`}
                              aria-label={t('deleteActionBtn')}
                              disabled={isSessionRevalidating}
                              onClick={() => {
                                setDeleteStudentError(null);
                                setDeletingStudent(st);
                              }}
                              className="p-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                            {!st.user_id && (
                              <button
                                type="button"
                                data-testid={`invite-student-btn-${st.id}`}
                                disabled={isSessionRevalidating}
                                onClick={() => {
                                  setInviteStudentEmail('');
                                  setInviteStudentError(null);
                                  setInviteStudentDemoNotice(null);
                                  setInvitingStudent(st);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#174E50]/30 dark:border-teal-700 text-[11px] font-semibold text-[#174E50] dark:text-teal-300 hover:bg-[#D8E8DC]/40 dark:hover:bg-teal-950/40 cursor-pointer disabled:opacity-50"
                              >
                                <UserPlus className="w-3 h-3" />
                                <span>{t('inviteStudentLoginBtn')}</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!loading && totalStudentPages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <span role="status" className="text-[#7B8794] dark:text-slate-300">
                  {t('studentPageSummary', { page: visibleStudentPage, total: totalStudentPages })}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={visibleStudentPage <= 1}
                    onClick={() => setStudentPage(visibleStudentPage - 1)}
                    className="rounded-xl border border-[#E6E8E2] px-3 py-2 font-semibold text-[#174E50] disabled:opacity-50 dark:border-slate-700 dark:text-teal-300"
                  >
                    {t('previousStudentPage')}
                  </button>
                  <button
                    type="button"
                    disabled={visibleStudentPage >= totalStudentPages}
                    onClick={() => setStudentPage(visibleStudentPage + 1)}
                    className="rounded-xl border border-[#E6E8E2] px-3 py-2 font-semibold text-[#174E50] disabled:opacity-50 dark:border-slate-700 dark:text-teal-300"
                  >
                    {t('nextStudentPage')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: CLASSES & GROUPS */}
        {activeTab === 'classes' && (
          <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-xl font-bold text-[#17213B] dark:text-white">
                  {t('classesTitle')}
                </h3>
                <p className="text-xs text-[#7B8794] dark:text-slate-400">{t('classesSubtitle')}</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {(archivedClassesCount > 0 || showArchivedGroups) && (
                  <button
                    type="button"
                    data-testid="toggle-archived-groups-btn"
                    onClick={() => setShowArchivedGroups((prev) => !prev)}
                    className={`px-3.5 py-2.5 rounded-full text-xs font-semibold border transition flex items-center gap-1.5 cursor-pointer ${
                      showArchivedGroups
                        ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200'
                        : 'bg-white dark:bg-[#0D1520] border-[#E6E8E2] dark:border-slate-700 text-[#64748B] dark:text-slate-300 hover:bg-[#F8F7F2]'
                    }`}
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>
                      {showArchivedGroups
                        ? t('hideArchivedGroupsToggle')
                        : t('showArchivedGroupsToggle', { count: archivedClassesCount })}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="open-bulk-import-classes-btn"
                  onClick={() => setBulkImportKind('groups')}
                  className="px-4 py-2.5 bg-white dark:bg-[#0D1520] border border-[#174E50]/30 dark:border-teal-700 text-[#174E50] dark:text-teal-300 rounded-full text-xs font-semibold hover:bg-[#D8E8DC]/40 transition flex items-center gap-1.5 shadow-xs cursor-pointer"
                >
                  <Upload className="w-4 h-4" /> {t('bulkImportBtn')}
                </button>
                <button
                  onClick={openAddClassModal}
                  className="px-4 py-2.5 bg-[#174E50] dark:bg-[#147477] text-white rounded-full text-xs font-semibold hover:bg-[#174E50]/90 dark:hover:bg-[#106063] transition flex items-center gap-1.5 shadow-xs cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> {t('createClassGroupBtn')}
                </button>
              </div>
            </div>

            {groupActionError && (
              <div
                role="alert"
                data-testid="classes-action-error"
                className="p-3.5 rounded-2xl border border-rose-200 dark:border-rose-700/50 bg-rose-50/80 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 text-xs font-semibold flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{groupActionError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setGroupActionError(null)}
                  className="p-1 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-900/50 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {loading ? (
              <div className="py-12 flex flex-col items-center justify-center gap-3 text-xs text-[#7B8794] dark:text-slate-400">
                <Loader2 className="w-6 h-6 animate-spin text-[#174E50] dark:text-teal-400" />
                <span>{t('loadingClasses')}</span>
              </div>
            ) : classesLoadError && classesList.length === 0 ? (
              <div className="py-8 px-6 text-center border-2 border-rose-200 dark:border-rose-700/50 bg-rose-50/50 dark:bg-rose-950/40 rounded-2xl space-y-3">
                <AlertCircle className="w-8 h-8 text-rose-600 dark:text-rose-400 mx-auto" />
                <p className="text-sm font-semibold text-rose-900 dark:text-white">
                  {t('failedLoadClasses')}
                </p>
                <p className="text-xs text-rose-700 dark:text-rose-200">{classesLoadError}</p>
                <button
                  type="button"
                  onClick={() => void loadData()}
                  className="px-4 py-2 rounded-full bg-rose-700 text-white text-xs font-semibold hover:bg-rose-800 transition cursor-pointer"
                >
                  {t('retryLoadingClasses')}
                </button>
              </div>
            ) : (
              <>
                {classesLoadError && classesList.length > 0 && (
                  <div className="p-4 rounded-2xl border border-rose-200 dark:border-rose-700/50 bg-rose-50/70 dark:bg-rose-950/40 text-rose-900 dark:text-rose-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs font-bold text-rose-900 dark:text-white">
                          {t('classesRefreshFailed')}
                        </p>
                        <p className="text-xs text-rose-700 dark:text-rose-200">
                          {classesLoadError} {t('staleRecordsSuffix')}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadData()}
                      className="px-3 py-1.5 rounded-full bg-rose-700 text-white text-xs font-semibold hover:bg-rose-800 transition shrink-0 cursor-pointer"
                    >
                      {t('retryLoadingClasses')}
                    </button>
                  </div>
                )}

                {visibleClassesList.length === 0 ? (
                  <div className="py-12 text-center border-2 border-dashed border-[#E6E8E2] dark:border-slate-800 rounded-2xl p-8 space-y-2">
                    <BookOpen className="w-8 h-8 text-[#A8BDA6] dark:text-slate-500 mx-auto" />
                    <p className="text-sm font-semibold text-[#17213B] dark:text-white">
                      {t('noClassGroupsFound')}
                    </p>
                    <p className="text-xs text-[#7B8794] dark:text-slate-400">
                      {t('noClassGroupsHint')}
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    {visibleClassesList.map((cls) => {
                      const matchedRoom =
                        roomsList.find((r) => cls.room_id && r.id === cls.room_id) ??
                        roomsList.find(
                          (r) => cls.room && r.name.toLowerCase() === cls.room.trim().toLowerCase()
                        );
                      const groupSessions = classSessionsList.filter((s) => s.group_id === cls.id);
                      const weeklyHours = computeWeeklyHours(groupSessions);
                      const groupStudents = studentsList.filter((s) => isStudentInGroup(s, cls.id));
                      const percentage =
                        cls.capacity > 0 ? Math.round((cls.enrolled_count / cls.capacity) * 100) : 0;

                      return (
                        <div
                          key={cls.id}
                          data-testid={`group-card-${cls.id}`}
                          className={`edu-card-hover p-5 rounded-2xl border transition flex flex-col justify-between gap-3 ${
                            cls.is_archived
                              ? 'border-amber-200 dark:border-amber-800/60 bg-amber-50/40 dark:bg-amber-950/20'
                              : 'border-[#E6E8E2] dark:border-slate-800 bg-[#F8F7F2]/40 dark:bg-[#0D1520] hover:border-[#174E50] dark:hover:border-teal-500'
                          }`}
                        >
                          <div className="space-y-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="space-y-1 min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="inline-block px-3 py-1 rounded-full text-xs font-bold bg-[#D8E8DC] dark:bg-teal-950/70 text-[#174E50] dark:text-teal-200">
                                    {cls.name}
                                  </span>
                                  {cls.is_archived && (
                                    <span
                                      data-testid={`group-archived-badge-${cls.id}`}
                                      className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800"
                                    >
                                      {t('archivedBadge')}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] font-medium text-[#64748B] dark:text-slate-400">
                                  {formatGradeLabel(cls.grade_level, language)}
                                </p>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {!cls.is_archived ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => openEditClassModal(cls)}
                                      aria-label={`${t('editClassBtn')} ${cls.name}`}
                                      className="px-2.5 py-1 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] font-semibold text-[#174E50] dark:text-teal-300 hover:bg-[#D8E8DC]/50 dark:hover:bg-slate-700 transition shrink-0 cursor-pointer flex items-center gap-1"
                                    >
                                      <Edit2 className="w-3 h-3" />
                                      <span>{t('editClassBtn')}</span>
                                    </button>
                                    <button
                                      type="button"
                                      data-testid={`archive-group-btn-${cls.id}`}
                                      title={t('archiveGroupBtn')}
                                      aria-label={`${t('archiveGroupBtn')} ${cls.name}`}
                                      disabled={isSessionRevalidating || archivingGroupId === cls.id}
                                      onClick={() => void handleArchiveGroup(cls)}
                                      className="p-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-slate-800 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 transition shrink-0 cursor-pointer disabled:opacity-50"
                                    >
                                      <Archive className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    data-testid={`unarchive-group-btn-${cls.id}`}
                                    aria-label={`${t('unarchiveGroupBtn')} ${cls.name}`}
                                    disabled={isSessionRevalidating || archivingGroupId === cls.id}
                                    onClick={() => void handleUnarchiveGroup(cls)}
                                    className="px-2.5 py-1 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-800 text-[11px] font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 transition shrink-0 cursor-pointer flex items-center gap-1 disabled:opacity-50"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    <span>{t('unarchiveGroupBtn')}</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  data-testid={`delete-group-btn-${cls.id}`}
                                  aria-label={`${t('deleteGroupBtn')} ${cls.name}`}
                                  disabled={isSessionRevalidating}
                                  onClick={() => {
                                    setDeleteGroupError(null);
                                    setDeletingGroup(cls);
                                  }}
                                  className="p-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-slate-800 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition shrink-0 cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            <div>
                              <h4 className="text-sm font-bold text-[#17213B] dark:text-white">
                                {formatSubjectLabel(cls.subject || 'General', language)}
                              </h4>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-white dark:bg-slate-800 border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200">
                                  {matchedRoom?.name || translateFallbackLabel(language, cls.room || 'Room 204')}
                                  {matchedRoom ? ` (${matchedRoom.capacity})` : ''}
                                </span>
                                {matchedRoom && (
                                  <>
                                    <span
                                      className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                                        matchedRoom.has_ac
                                          ? 'bg-sky-50 border-sky-200 text-sky-700 dark:bg-sky-950/50 dark:border-sky-800 dark:text-sky-300'
                                          : 'bg-slate-100 border-slate-200 text-slate-600 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300'
                                      }`}
                                    >
                                      {matchedRoom.has_ac && <Snowflake className="w-2.5 h-2.5" />}
                                      <span>{matchedRoom.has_ac ? t('roomAcYes') : t('roomAcNo')}</span>
                                    </span>
                                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700 dark:bg-indigo-950/50 dark:border-indigo-800 dark:text-indigo-300">
                                      {formatBoardTypeLabel(matchedRoom.board_type, language)}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>

                            {/* Outside Weekly Schedule & Hours Strip */}
                            <div
                              data-testid={`group-outside-schedule-${cls.id}`}
                              className="rounded-xl bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-800 p-2.5 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="font-semibold text-[#64748B] dark:text-slate-400 flex items-center gap-1">
                                  <Clock className="w-3 h-3 text-[#174E50] dark:text-teal-400" />
                                  <span>{t('weeklyScheduleLabel')}</span>
                                </span>
                                {weeklyHours > 0 && (
                                  <span
                                    data-testid={`group-weekly-hours-${cls.id}`}
                                    className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-[10px] font-bold text-[#174E50] dark:text-teal-300"
                                  >
                                    {t('weeklyHoursBadge', { hours: weeklyHours })}
                                  </span>
                                )}
                              </div>
                              {groupSessions.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {groupSessions.map((sess) => (
                                    <span
                                      key={sess.id}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-700 text-[10px] font-medium text-[#17213B] dark:text-slate-200"
                                    >
                                      <span className="font-semibold">
                                        {t(SCHEDULE_DAY_KEYS[sess.day_of_week] ?? 'daySunday')}
                                      </span>
                                      <span dir="ltr" className="font-mono text-[#64748B] dark:text-slate-400">
                                        {formatTimeRange12Hour(sess.start_time, sess.end_time, language)}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <p className="text-[11px] text-[#7B8794] dark:text-slate-400">
                                  {cls.schedule ? formatScheduleText12Hour(cls.schedule, language) : t('noWeeklyScheduleYet')}
                                </p>
                              )}
                            </div>

                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs text-[#7B8794] dark:text-slate-400 truncate">
                                {t('instructorPrefix')}{' '}
                                <span className="font-semibold text-[#17213B] dark:text-white">
                                  {translateFallbackLabel(language, cls.teacher_name || 'Unassigned')}
                                </span>
                              </p>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingGroupForTeacher(cls);
                                  setSelectedTeacherForGroup(cls.teacher_id || '');
                                  setAssignError(null);
                                  isGroupAssignSubmittingRef.current = false;
                                  setAssignSubmitting(false);
                                }}
                                className="px-2.5 py-1 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] font-semibold text-[#174E50] dark:text-teal-300 hover:bg-[#D8E8DC]/50 dark:hover:bg-slate-700 transition shrink-0 cursor-pointer"
                              >
                                {t('assignOrChangeBtn')}
                              </button>
                            </div>
                          </div>

                          {/* Interactive Student Count (Hover to preview names, Click for full modal) */}
                          <div
                            className="relative pt-3 border-t border-[#E6E8E2] dark:border-slate-800"
                            onMouseLeave={() =>
                              setHoveredGroupId((prev) => (prev === cls.id ? null : prev))
                            }
                          >
                            <div className="flex items-center justify-between gap-2 mb-1.5">
                              <button
                                type="button"
                                data-testid={`group-students-trigger-${cls.id}`}
                                onMouseEnter={() => setHoveredGroupId(cls.id)}
                                onFocus={() => setHoveredGroupId(cls.id)}
                                onBlur={() =>
                                  setHoveredGroupId((prev) => (prev === cls.id ? null : prev))
                                }
                                onClick={() => setViewingGroupStudents(cls)}
                                title={t('hoverToPreviewStudents')}
                                className="flex-1 flex items-center justify-between text-xs text-[#7B8794] dark:text-slate-400 hover:text-[#174E50] dark:hover:text-teal-300 transition cursor-pointer text-start"
                              >
                                <span className="underline decoration-dotted underline-offset-2">
                                  {t('enrolledStudentsCountLabel')}
                                </span>
                                <span className="font-bold text-[#17213B] dark:text-white">
                                  {cls.enrolled_count} / {cls.capacity}
                                </span>
                              </button>
                              <button
                                type="button"
                                data-testid={`view-group-students-btn-${cls.id}`}
                                aria-label={`${t('viewStudentsBtn')} ${cls.name}`}
                                onClick={() => setViewingGroupStudents(cls)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-slate-800 text-[10px] font-semibold text-[#174E50] dark:text-teal-300 hover:bg-[#D8E8DC]/50 cursor-pointer shrink-0"
                              >
                                <Eye className="w-3 h-3" />
                                <span>{t('viewStudentsBtn')}</span>
                              </button>
                            </div>

                            {hoveredGroupId === cls.id && (
                              <div
                                role="tooltip"
                                data-testid={`group-students-hover-${cls.id}`}
                                className="absolute z-30 start-0 end-0 bottom-full mb-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] p-3 shadow-xl text-xs space-y-1.5"
                              >
                                <div className="flex items-center justify-between font-bold text-[#17213B] dark:text-white border-b border-[#E6E8E2] dark:border-slate-800 pb-1">
                                  <span>{t('studentsInGroupTitle', { group: cls.name })}</span>
                                  <span className="text-[10px] text-[#174E50] dark:text-teal-300">
                                    {t('groupStudentsCountBadge', { count: groupStudents.length })}
                                  </span>
                                </div>
                                {groupStudents.length === 0 ? (
                                  <p className="text-[11px] text-[#7B8794] dark:text-slate-400">
                                    {t('noStudentsInGroupMsg')}
                                  </p>
                                ) : (
                                  <ul className="max-h-36 overflow-y-auto space-y-1">
                                    {groupStudents.map((st) => (
                                      <li
                                        key={st.id}
                                        className="flex items-center justify-between gap-2 text-[11px] text-[#26334A] dark:text-slate-200"
                                      >
                                        <span className="truncate font-medium">{st.full_name}</span>
                                        <span className="font-mono text-[10px] text-[#7B8794] dark:text-slate-400 shrink-0">
                                          {st.student_code}
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            )}

                            <div className="w-full bg-[#E6E8E2] dark:bg-slate-800 h-2 rounded-full overflow-hidden">
                              <div
                                className="bg-[#174E50] dark:bg-teal-400 h-full rounded-full transition-all"
                                style={{ width: `${Math.min(percentage, 100)}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB 4: TEACHERS */}
        {activeTab === 'teachers' && (
          <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div>
                <h3 className="text-xl font-bold text-[#17213B] dark:text-white">
                  {t('teachersTabTitle')}
                </h3>
                <p className="text-xs text-[#7B8794] dark:text-slate-400">{t('teachersTabSubtitle')}</p>
              </div>
              <button
                onClick={() => {
                  setTeacherError(null);
                  setShowAddTeacherModal(true);
                }}
                className="px-4 py-2.5 bg-[#174E50] dark:bg-[#147477] text-white rounded-full text-xs font-semibold hover:bg-[#174E50]/90 dark:hover:bg-[#106063] transition flex items-center gap-1.5 shadow-xs shrink-0 self-start sm:self-auto cursor-pointer"
              >
                <Plus className="w-4 h-4" /> {t('addTeacherBtn')}
              </button>
            </div>

            {loading ? (
              <div className="py-12 flex justify-center text-xs text-[#7B8794] dark:text-slate-400">
                <Loader2 className="w-6 h-6 animate-spin text-[#174E50] dark:text-teal-400" />
              </div>
            ) : teachersLoadError && teachersList.length === 0 ? (
              <div className="py-8 px-6 text-center border-2 border-rose-200 dark:border-rose-700/50 bg-rose-50/50 dark:bg-rose-950/40 rounded-2xl space-y-3">
                <AlertCircle className="w-8 h-8 text-rose-600 dark:text-rose-400 mx-auto" />
                <p className="text-sm font-semibold text-rose-900 dark:text-white">
                  {t('failedLoadTeachers')}
                </p>
                <p className="text-xs text-rose-700 dark:text-rose-200">{teachersLoadError}</p>
                <button
                  type="button"
                  onClick={reloadTeachers}
                  disabled={teachersLoading}
                  className="px-4 py-2 rounded-full bg-rose-700 text-white text-xs font-semibold hover:bg-rose-800 transition flex items-center gap-1.5 mx-auto cursor-pointer"
                >
                  {teachersLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{t('retryLoadingTeachers')}</span>
                </button>
              </div>
            ) : (
              <>
                {teachersLoadError && teachersList.length > 0 && (
                  <div className="p-4 rounded-2xl border border-rose-200 dark:border-rose-700/50 bg-rose-50/70 dark:bg-rose-950/40 text-rose-900 dark:text-rose-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs font-bold text-rose-900 dark:text-white">
                          {t('facultyRefreshFailed')}
                        </p>
                        <p className="text-xs text-rose-700 dark:text-rose-200">
                          {teachersLoadError} {t('staleRecordsSuffix')}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={reloadTeachers}
                      disabled={teachersLoading}
                      className="px-3 py-1.5 rounded-full bg-rose-700 text-white text-xs font-semibold hover:bg-rose-800 transition flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      {teachersLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{t('retryLoadingTeachers')}</span>
                    </button>
                  </div>
                )}

                {teachersList.length === 0 ? (
                  <div className="py-12 text-center text-xs text-[#7B8794] dark:text-slate-400 border-2 border-dashed border-[#E6E8E2] dark:border-slate-800 rounded-2xl">
                    {t('noTeachersDb')}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                    {teachersList.map((tch) => (
                      <div
                        key={tch.id}
                        className="p-5 rounded-2xl border border-[#E6E8E2] dark:border-slate-800 bg-white dark:bg-[#0D1520] flex flex-col justify-between gap-4 hover:border-[#174E50] dark:hover:border-teal-500 transition shadow-xs"
                      >
                        <div className="flex items-start gap-4">
                          <div className="w-12 h-12 rounded-full bg-[#E6E1F5] dark:bg-violet-950/60 text-[#553B8F] dark:text-violet-300 font-bold flex items-center justify-center text-sm shrink-0">
                            {tch.avatar_initials || 'TR'}
                          </div>
                          <div className="min-w-0 flex-1">
                            <h4 className="text-sm font-bold text-[#17213B] dark:text-white truncate">
                              {tch.full_name}
                            </h4>
                            <p className="text-xs text-[#174E50] dark:text-teal-300 font-semibold truncate">
                              {tch.subject}
                            </p>
                            <p className="text-[11px] text-[#7B8794] dark:text-slate-400 mt-0.5 truncate">
                              {tch.email}
                            </p>
                            {tch.phone && (
                              <p className="text-[10px] text-[#7B8794] dark:text-slate-500 font-mono mt-0.5">
                                {tch.phone}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              data-testid={`edit-teacher-btn-${tch.id}`}
                              aria-label={t('editActionBtn')}
                              disabled={isSessionRevalidating}
                              onClick={() => handleEditTeacherOpen(tch)}
                              className="p-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 text-[#26334A] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              data-testid={`delete-teacher-btn-${tch.id}`}
                              aria-label={t('deleteActionBtn')}
                              disabled={isSessionRevalidating}
                              onClick={() => {
                                setDeleteTeacherError(null);
                                setDeletingTeacher(tch);
                              }}
                              className="p-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="pt-3 border-t border-[#E6E8E2] dark:border-slate-800">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-[#7B8794] dark:text-slate-400 block mb-1.5">
                            {t('assignedClassesHeading')}
                          </span>
                          {tch.assigned_classes && tch.assigned_classes.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {tch.assigned_classes.map((className, idx) => (
                                <span
                                  key={idx}
                                  className="px-2.5 py-0.5 rounded-full bg-[#D8E8DC] dark:bg-teal-950/70 text-[#174E50] dark:text-teal-200 text-[11px] font-semibold"
                                >
                                  {className}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-[11px] text-[#7B8794] dark:text-slate-500 italic">
                              {t('unassignedNoGroups')}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB 5: ATTENDANCE */}
        {activeTab === 'attendance' && (
          <div className="space-y-6">
            <div className="bg-white dark:bg-[#131E2B] rounded-2xl p-2.5 border border-[#E6E8E2] dark:border-slate-800 shadow-xs flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setAttendanceSubTab('roster')}
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                    attendanceSubTab === 'roster'
                      ? 'bg-[#174E50] dark:bg-[#147477] text-white shadow-xs'
                      : 'bg-[#F8F7F2] dark:bg-[#0D1520] text-[#7B8794] dark:text-slate-400 hover:text-[#17213B] dark:hover:text-white'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  {t('manualRosterTab')}
                </button>
                <button
                  onClick={() => setAttendanceSubTab('scanner')}
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                    attendanceSubTab === 'scanner'
                      ? 'bg-[#174E50] dark:bg-[#147477] text-white shadow-xs'
                      : 'bg-[#F8F7F2] dark:bg-[#0D1520] text-[#7B8794] dark:text-slate-400 hover:text-[#17213B] dark:hover:text-white'
                  }`}
                >
                  <QrCode className="w-3.5 h-3.5" />
                  {t('qrScannerTab')}
                </button>
              </div>

              {onOpenStudentCards && (
                <button
                  onClick={onOpenStudentCards}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-50 dark:bg-teal-950/60 border border-indigo-200 dark:border-teal-800 text-indigo-700 dark:text-teal-200 hover:bg-indigo-100 dark:hover:bg-teal-900/60 text-xs font-bold transition cursor-pointer"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  {t('printStudentCardsBtn')}
                </button>
              )}
            </div>

            {selectedAttendanceGroupHasNoSchedule && (
              <div
                data-testid="admin-attendance-no-schedule-banner"
                className="rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-700/60 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-amber-900 dark:text-amber-100"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">{t('adminNoGroupScheduleTitle')}</p>
                    <p className="text-[11px] opacity-90 mt-0.5">{t('adminNoGroupScheduleBody')}</p>
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="admin-attendance-go-to-schedules-btn"
                  onClick={() => setActiveTab('schedules')}
                  className="px-3.5 py-2 rounded-xl bg-amber-700 hover:bg-amber-800 text-white font-bold text-xs shrink-0 transition cursor-pointer"
                >
                  {t('goToSchedulesToAddSessionBtn')}
                </button>
              </div>
            )}

            {attendanceSubTab === 'scanner' ? (
              <AttendanceQRScanner
                classesList={activeClassesList}
                selectedGroupId={selectedAttendanceGroupId}
                onSelectGroupId={(id) => setSelectedAttendanceGroupId(id)}
                mutationsDisabled={isSessionRevalidating || selectedAttendanceGroupHasNoSchedule}
                onAttendanceRecorded={() => {
                  if (selectedAttendanceGroupId && selectedAttendanceDate) {
                    loadAttendanceRoster(selectedAttendanceGroupId, selectedAttendanceDate);
                  }
                  adminService.getDashboardOverview().then((overviewRes) => {
                    if (overviewRes.data) {
                      setStats(overviewRes.data.stats);
                      setWeeklyAttendance(overviewRes.data.weeklyAttendance);
                      setStudentAttendance(overviewRes.data.studentAttendance);
                    }
                  });
                }}
              />
            ) : (
              <>
                <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div>
                      <h3 className="text-xl font-bold text-[#17213B] dark:text-white">
                        {t('manualAttendanceTitle')}
                      </h3>
                      <p className="text-xs text-[#7B8794] dark:text-slate-400">
                        {t('manualAttendanceSubtitle')}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!canExportRoster}
                        onClick={() => {
                          if (canExportRoster && exportGroup) {
                            downloadAttendanceCsv(
                              rosterList,
                              exportGroup.name,
                              selectedAttendanceDate,
                              language
                            );
                          }
                        }}
                        className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-xs font-semibold text-[#17213B] dark:text-slate-200 hover:bg-[#F8F7F2] dark:hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        {t('exportAttendanceCsv')}
                      </button>
                      <button
                        onClick={() =>
                          loadAttendanceRoster(selectedAttendanceGroupId, selectedAttendanceDate)
                        }
                        disabled={rosterLoading || !selectedAttendanceGroupId}
                        className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-xs font-semibold text-[#17213B] dark:text-slate-200 hover:bg-[#F8F7F2] dark:hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${rosterLoading ? 'animate-spin' : ''}`} />
                        {t('refresh')}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-2">
                    <div>
                      <label className="block text-xs font-bold text-[#17213B] dark:text-slate-200 mb-1.5">
                        {t('selectClassGroupLabel')}
                      </label>
                      <select
                        value={selectedAttendanceGroupId}
                        onChange={(e) => setSelectedAttendanceGroupId(e.target.value)}
                        className="w-full h-[42px] px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-xs font-medium text-[#17213B] dark:text-white bg-white dark:bg-[#0D1520] focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400 truncate"
                      >
                        {activeClassesList.length === 0 ? (
                          <option value="">{t('noClassesFoundOption')}</option>
                        ) : (
                          activeClassesList.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} ({c.grade_level})
                            </option>
                          ))
                        )}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-[#17213B] dark:text-slate-200 mb-1.5">
                        {t('dateCairoLabel')}
                      </label>
                      <input
                        type="date"
                        value={selectedAttendanceDate}
                        onChange={(e) => setSelectedAttendanceDate(e.target.value)}
                        className="w-full h-[42px] px-3.5 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-xs font-medium text-[#17213B] dark:text-white bg-white dark:bg-[#0D1520] focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                      />
                    </div>

                    <div className="sm:col-span-2 lg:col-span-1 flex flex-col justify-end">
                      <div className="bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 rounded-xl p-2.5 flex items-center justify-around text-center text-xs">
                        <div>
                          <div className="font-bold text-[#174E50] dark:text-emerald-400">
                            {rosterList.filter((r) => r.status === 'Present').length}
                          </div>
                          <div className="text-[10px] text-[#7B8794] dark:text-slate-400">
                            {t('statusPresent')}
                          </div>
                        </div>
                        <div className="h-6 w-px bg-[#E6E8E2] dark:bg-slate-800" />
                        <div>
                          <div className="font-bold text-[#A65E14] dark:text-amber-400">
                            {rosterList.filter((r) => r.status === 'Late').length}
                          </div>
                          <div className="text-[10px] text-[#7B8794] dark:text-slate-400">
                            {t('statusLate')}
                          </div>
                        </div>
                        <div className="h-6 w-px bg-[#E6E8E2] dark:bg-slate-800" />
                        <div>
                          <div className="font-bold text-rose-600 dark:text-rose-400">
                            {rosterList.filter((r) => r.status === 'Absent').length}
                          </div>
                          <div className="text-[10px] text-[#7B8794] dark:text-slate-400">
                            {t('statusAbsent')}
                          </div>
                        </div>
                        <div className="h-6 w-px bg-[#E6E8E2] dark:bg-slate-800" />
                        <div>
                          <div className="font-bold text-purple-600 dark:text-purple-400">
                            {rosterList.filter((r) => r.status === 'Excused').length}
                          </div>
                          <div className="text-[10px] text-[#7B8794] dark:text-slate-400">
                            {t('statusExcused')}
                          </div>
                        </div>
                        <div className="h-6 w-px bg-[#E6E8E2] dark:bg-slate-800" />
                        <div>
                          <div className="font-bold text-slate-500 dark:text-slate-400">
                            {rosterList.filter((r) => r.status === 'Not marked').length}
                          </div>
                          <div className="text-[10px] text-[#7B8794] dark:text-slate-400">
                            {t('statusUnmarked')}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {rosterError && (
                    <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-700/50 text-rose-800 dark:text-rose-200 text-xs flex items-center justify-between">
                      <span>{rosterError}</span>
                      <button
                        onClick={() =>
                          loadAttendanceRoster(selectedAttendanceGroupId, selectedAttendanceDate)
                        }
                        className="underline font-bold ms-2 text-rose-900 dark:text-rose-100 cursor-pointer"
                      >
                        {t('retry')}
                      </button>
                    </div>
                  )}
                </div>

                {/* Roster Table Card */}
                <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-base font-bold text-[#17213B] dark:text-white">
                        {t('studentRosterFor', {
                          name:
                            classesList.find((c) => c.id === selectedAttendanceGroupId)?.name ||
                            t('selectedClassFallback'),
                        })}
                      </h4>
                      <p className="text-xs text-[#7B8794] dark:text-slate-400">
                        {t('rosterInstruction')}
                      </p>
                    </div>
                  </div>

                  {classesList.length === 0 ? (
                    <div className="py-12 text-center text-xs text-[#7B8794] dark:text-slate-400 border-2 border-dashed border-[#E6E8E2] dark:border-slate-800 rounded-2xl">
                      {t('noClassesForAttendance')}
                    </div>
                  ) : rosterLoading ? (
                    <div className="py-16 text-center text-xs text-[#7B8794] dark:text-slate-400 flex flex-col items-center justify-center gap-3">
                      <Loader2 className="w-6 h-6 animate-spin text-[#174E50] dark:text-teal-400" />
                      <span>{t('loadingRoster')}</span>
                    </div>
                  ) : rosterList.length === 0 ? (
                    <div className="py-12 text-center text-xs text-[#7B8794] dark:text-slate-400 border-2 border-dashed border-[#E6E8E2] dark:border-slate-800 rounded-2xl">
                      {t('noStudentsInGroup')}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-start text-xs">
                        <thead>
                          <tr className="bg-[#D8E8DC]/30 dark:bg-slate-800/70 text-[#7B8794] dark:text-slate-300 font-semibold uppercase tracking-wider">
                            <th className="py-3 px-4">{t('colStudentUpper')}</th>
                            <th className="py-3 px-4">{t('colCodeUpper')}</th>
                            <th className="py-3 px-4">{t('colCurrentStatus')}</th>
                            <th className="py-3 px-4">{t('colCheckInTime')}</th>
                            <th className="py-3 px-4 text-end">{t('colMarkAttendance')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E6E8E2] dark:divide-slate-800">
                          {rosterList.map((item) => {
                            const isSavingThis = savingStudentId === item.student_id;
                            return (
                              <tr
                                key={item.student_id}
                                className="hover:bg-[#F8F7F2] dark:hover:bg-slate-800/40 transition-colors"
                              >
                                <td className="py-3 px-4 font-bold text-[#17213B] dark:text-white whitespace-nowrap">
                                  <span>{item.student_name}</span>
                                  {item.is_makeup && (
                                    <span
                                      data-testid={`admin-attendance-makeup-badge-${item.student_id}`}
                                      className="ms-2 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800"
                                    >
                                      {t('attendanceMakeupBadge')}
                                    </span>
                                  )}
                                </td>
                                <td className="py-3 px-4 font-mono text-[#7B8794] dark:text-slate-300 whitespace-nowrap">
                                  {item.student_code}
                                </td>
                                <td className="py-3 px-4 whitespace-nowrap">
                                  <span
                                    className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                                      item.status === 'Present'
                                        ? 'bg-[#D8E8DC] text-[#174E50] dark:bg-emerald-950/60 dark:text-emerald-300'
                                        : item.status === 'Late'
                                        ? 'bg-[#FCE8D3] text-[#A65E14] dark:bg-amber-950/60 dark:text-amber-300'
                                        : item.status === 'Absent'
                                        ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                                        : item.status === 'Excused'
                                        ? 'bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300'
                                        : 'bg-slate-100 text-slate-600 border border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
                                    }`}
                                  >
                                    {translateAttendanceStatus(language, item.status)}
                                  </span>
                                </td>
                                <td className="py-3 px-4 font-mono text-xs text-[#7B8794] dark:text-slate-400 whitespace-nowrap">
                                  {item.check_in_time ? formatTime12Hour(item.check_in_time, language) : '—'}
                                </td>
                                <td className="py-3 px-4 text-end">
                                  <div className="inline-flex items-center gap-1.5 justify-end">
                                    {(['Present', 'Late', 'Absent', 'Excused'] as AttendanceStatus[]).map((st) => {
                                      const isActive = item.status === st;
                                      return (
                                          <button
                                            key={st}
                                            onClick={() => handleUpdateStatus(item.student_id, st)}
                                            disabled={
                                              Boolean(savingStudentId) ||
                                              isSessionRevalidating ||
                                              selectedAttendanceGroupHasNoSchedule
                                            }
                                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all disabled:opacity-50 cursor-pointer ${
                                            isActive
                                              ? st === 'Present'
                                                ? 'bg-[#174E50] dark:bg-emerald-600 text-white shadow-xs'
                                                : st === 'Late'
                                                ? 'bg-[#A65E14] dark:bg-amber-600 text-white shadow-xs'
                                                : st === 'Absent'
                                                ? 'bg-rose-600 text-white shadow-xs'
                                                : 'bg-purple-700 text-white shadow-xs'
                                              : 'bg-[#F8F7F2] dark:bg-[#0D1520] text-[#7B8794] dark:text-slate-300 hover:text-[#17213B] dark:hover:text-white hover:bg-[#E6E8E2] dark:hover:bg-slate-800 border border-[#E6E8E2] dark:border-slate-700'
                                          }`}
                                        >
                                          {isSavingThis && isActive ? (
                                            <Loader2 className="w-3 h-3 animate-spin inline" />
                                          ) : (
                                            translateAttendanceStatus(language, st)
                                          )}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Synchronized Logs Card */}
                <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-base font-bold text-[#17213B] dark:text-white">
                        {t('recentSyncLogsTitle')}
                      </h4>
                      <p className="text-xs text-[#7B8794] dark:text-slate-400">
                        {t('recentSyncLogsSubtitle')}
                      </p>
                    </div>
                  </div>

                  {studentAttendance.length === 0 ? (
                    <div className="py-8 text-center text-xs text-[#7B8794] dark:text-slate-400 border-2 border-dashed border-[#E6E8E2] dark:border-slate-800 rounded-2xl">
                      {t('noAttendanceLogsDb')}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-start text-xs">
                        <thead>
                          <tr className="bg-[#D8E8DC]/30 dark:bg-slate-800/70 text-[#7B8794] dark:text-slate-300 font-semibold uppercase tracking-wider">
                            <th className="py-2.5 px-4">{t('colStudentUpper')}</th>
                            <th className="py-2.5 px-4">{t('colClass')}</th>
                            <th className="py-2.5 px-4">{t('colStatus')}</th>
                            <th className="py-2.5 px-4">{t('colDateUpper')}</th>
                            <th className="py-2.5 px-4">{t('colTimeUpper')}</th>
                            <th className="py-2.5 px-4">{t('colMethodUpper')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E6E8E2] dark:divide-slate-800">
                          {studentAttendance.map((item) => (
                            <tr key={item.id} className="hover:bg-[#F8F7F2] dark:hover:bg-slate-800/40">
                              <td className="py-2.5 px-4 font-bold text-[#17213B] dark:text-white">
                                {item.student_name}
                              </td>
                              <td className="py-2.5 px-4 text-[#7B8794] dark:text-slate-300">
                                {item.class_name}
                              </td>
                              <td className="py-2.5 px-4">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                    item.status === 'Present'
                                      ? 'bg-[#D8E8DC] text-[#174E50] dark:bg-emerald-950/60 dark:text-emerald-300'
                                      : item.status === 'Late'
                                      ? 'bg-[#FCE8D3] text-[#A65E14] dark:bg-amber-950/60 dark:text-amber-300'
                                      : item.status === 'Absent'
                                      ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                                      : 'bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300'
                                  }`}
                                >
                                  {translateAttendanceStatus(language, item.status)}
                                </span>
                              </td>
                              <td className="py-2.5 px-4 font-mono text-[11px]">{item.date}</td>
                              <td className="py-2.5 px-4 font-mono text-[11px]">
                                {item.check_in_time && item.check_in_time !== '-'
                                  ? formatTime12Hour(item.check_in_time, language)
                                  : item.check_in_time || '—'}
                              </td>
                              <td className="py-2.5 px-4 font-mono text-[11px] text-[#7B8794] dark:text-slate-400">
                                {translateAttendanceMethod(language, item.method)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 4B: ROOMS & WEEKLY SCHEDULES */}
        {activeTab === 'schedules' && (
          <AdminSchedulesPanel
            classesList={activeClassesList}
            mutationsDisabled={isSessionRevalidating}
            onDataChanged={refreshRoomsAndSessions}
          />
        )}

        {/* TAB 4C: PARENTS & ACCOUNTS */}
        {activeTab === 'parents' && (
          <AdminParentsPanel
            studentsList={studentsList}
            mutationsDisabled={isSessionRevalidating}
            onGoToLinking={() => setActiveTab('linking')}
          />
        )}

        {/* TAB 4D: ANALYTICS, EXPORTS & GAMIFICATION */}
        {activeTab === 'analytics' && (
          <AdminAnalyticsPanel
            classesList={classesList}
            mutationsDisabled={isSessionRevalidating}
          />
        )}

        {activeTab === 'requests' && (
          <AdminGroupRequestsPanel
            onReviewed={async () => {
              await loadData();
            }}
            onToast={(msg, isError) => {
              if (isError) {
                setErrorMessage(msg);
              } else {
                setSuccessToast(msg);
                setTimeout(() => setSuccessToast(null), 5000);
              }
            }}
          />
        )}

        {/* TAB 4E: COMMUNICATION & ANNOUNCEMENTS */}
        {activeTab === 'communication' && (
          <CommunicationCenterPanel
            role="admin"
            userId={user?.id ?? null}
            groups={classesList}
            disabled={isSessionRevalidating}
          />
        )}

        {/* TAB 5B: ACCOUNT LINKING */}
        {activeTab === 'linking' && (
          <AccountLinkingPanel
            onTeachersSynced={setTeachersList}
            onStudentsSynced={setStudentsList}
            onParentLinksSynced={setParentLinksList}
            classesList={classesList}
            mutationsDisabled={isSessionRevalidating}
          />
        )}

        {/* TAB 6: SETTINGS & DB INFO */}
        {activeTab === 'settings' && (
          <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 border border-[#E6E8E2] dark:border-slate-800 shadow-xs space-y-6">
            <div>
              <h3 className="text-xl font-bold text-[#17213B] dark:text-white">
                {t('settingsTitle')}
              </h3>
              <p className="text-xs text-[#7B8794] dark:text-slate-400">{t('settingsSubtitle')}</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-5 rounded-2xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 space-y-2">
                <h4 className="font-bold text-[#174E50] dark:text-teal-300">
                  {t('authSessionCardTitle')}
                </h4>
                <p>
                  <strong>{t('settingsEmail')}</strong> {user?.email}
                </p>
                <p>
                  <strong>{t('settingsUserId')}</strong>{' '}
                  <span className="font-mono text-[11px]">{user?.id}</span>
                </p>
                <p>
                  <strong>{t('settingsVerifiedRole')}</strong>{' '}
                  <span className="font-bold text-emerald-700 dark:text-emerald-300">
                    {translateRole(language, profile?.role || 'admin')}
                  </span>
                </p>
                <p>
                  <strong>{t('settingsRlsPolicy')}</strong> {t('settingsRlsDetail')}{' '}
                  <code className="font-mono bg-white dark:bg-slate-800 px-1.5 py-0.5 rounded text-[11px]">
                    public.is_admin()
                  </code>
                </p>
              </div>

              <div className="p-5 rounded-2xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 space-y-2">
                <h4 className="font-bold text-[#553B8F] dark:text-violet-300">
                  {t('dbStatusCardTitle')}
                </h4>
                <p>{t('dbStatusGroups', { count: classesList.length })}</p>
                <p>{t('dbStatusStudents', { count: studentsList.length })}</p>
                <p>{t('dbStatusTeachers', { count: teachersList.length })}</p>
                <p>{t('dbStatusAttendance', { count: studentAttendance.length })}</p>
              </div>

              <div className="p-5 rounded-2xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 space-y-3 md:col-span-2">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <h4 className="font-bold text-[#17213B] dark:text-white">
                      {t('accountSecuritySectionTitle')}
                    </h4>
                    <p className="text-[11px] text-[#64748B] dark:text-slate-400 mt-0.5">
                      {t('accountSecuritySectionDesc')}
                    </p>
                  </div>
                  <ChangePasswordButton
                    variant="pill"
                    testId="settings-change-password-btn"
                    disabled={isSessionRevalidating}
                  />
                </div>
              </div>
            </div>
          </div>
        )}
        </div>
      </main>

      {/* MODAL: ADD STUDENT */}
      {showAddStudentModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 sm:p-8 max-w-md w-full shadow-2xl border border-[#E6E8E2] dark:border-slate-700">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-[#17213B] dark:text-white">
                {t('enrollNewStudentTitle')}
              </h3>
              <button
                onClick={() => setShowAddStudentModal(false)}
                disabled={modalSubmitting}
                className="text-[#7B8794] hover:text-[#17213B] dark:text-slate-400 dark:hover:text-white p-1 rounded-full cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalError && (
              <div className="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-700/50 text-rose-800 dark:text-rose-200 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{modalError}</span>
              </div>
            )}

            <form onSubmit={handleCreateStudent} className="space-y-4 text-xs">
              <div>
                <label className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold" htmlFor="studentName">
                  {t('fullNameRequiredLabel')} <span className="text-rose-500">*</span>
                </label>
                <input
                  id="studentName"
                  type="text"
                  required
                  placeholder={t('studentNamePlaceholder')}
                  value={newStudentName}
                  onChange={(e) => setNewStudentName(e.target.value)}
                  disabled={modalSubmitting}
                  className={inputBaseClass}
                />
              </div>

              <div>
                <label
                  className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                  htmlFor="studentGroupSelect"
                >
                  {t('assignedGroupLabel')} <span className="text-rose-500">*</span>
                </label>
                {classesList.length === 0 ? (
                  <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 p-2.5 rounded-xl border border-amber-200 dark:border-amber-700/50">
                    {t('noGroupsForStudentWarn')}
                  </p>
                ) : (
                  <select
                    id="studentGroupSelect"
                    value={newStudentGroupId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setNewStudentGroupId(nextId);
                      setNewStudentExtraGroupIds((prev) => prev.filter((gid) => gid !== nextId));
                    }}
                    disabled={modalSubmitting}
                    className={inputBaseClass}
                  >
                    {activeClassesList.map((cls) => (
                      <option key={cls.id} value={cls.id}>
                        {cls.name} ({cls.grade_level})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {(() => {
                const primaryGrp = activeClassesList.find((c) => c.id === newStudentGroupId);
                const primaryGradeNum = getNumericGradeLevel(primaryGrp?.grade_level);
                const sameGradeExtras = activeClassesList.filter((c) => {
                  if (c.id === newStudentGroupId) return false;
                  const gNum = getNumericGradeLevel(c.grade_level);
                  return primaryGradeNum === null || gNum === null || gNum === primaryGradeNum;
                });
                if (sameGradeExtras.length === 0) return null;
                return (
                  <div data-testid="add-student-extra-groups" className="space-y-1.5">
                    <span className="block text-[#7B8794] dark:text-slate-300 font-semibold">
                      {t('studentGroupsMultiHint')}
                    </span>
                    <div className="max-h-28 overflow-y-auto space-y-1 rounded-xl border border-[#E6E8E2] dark:border-slate-700 p-2 bg-[#F8F7F2]/50 dark:bg-[#0D1520]">
                      {sameGradeExtras.map((extra) => {
                        const checked = newStudentExtraGroupIds.includes(extra.id);
                        return (
                          <label
                            key={extra.id}
                            className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <span className="flex items-center gap-2 text-[#17213B] dark:text-slate-200 font-medium">
                              <input
                                type="checkbox"
                                data-testid={`add-student-extra-group-${extra.id}`}
                                checked={checked}
                                disabled={modalSubmitting}
                                onChange={(e) => {
                                  const nextChecked = e.target.checked;
                                  setNewStudentExtraGroupIds((prev) =>
                                    nextChecked
                                      ? Array.from(new Set([...prev, extra.id]))
                                      : prev.filter((id) => id !== extra.id)
                                  );
                                }}
                                className="rounded border-slate-300 text-[#174E50] focus:ring-[#174E50]"
                              />
                              <span>{extra.name}</span>
                            </span>
                            <span className="text-[10px] text-[#7B8794] dark:text-slate-400">
                              {extra.subject ? formatSubjectLabel(extra.subject, language) : extra.grade_level}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              <div>
                <label
                  className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                  htmlFor="studentCodeInput"
                >
                  {t('studentCodeLabel')}{' '}
                  <span className="text-[10px] text-[#7B8794] dark:text-slate-400">
                    {t('studentCodeHint')}
                  </span>
                </label>
                <input
                  id="studentCodeInput"
                  type="text"
                  placeholder={t('studentCodePlaceholder')}
                  value={newStudentCode}
                  onChange={(e) => setNewStudentCode(e.target.value)}
                  disabled={modalSubmitting}
                  className={`${inputBaseClass} font-mono`}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                    htmlFor="parentNameInput"
                  >
                    {t('parentNameLabel')}
                  </label>
                  <input
                    id="parentNameInput"
                    type="text"
                    placeholder={t('parentNamePlaceholder')}
                    value={newStudentParentName}
                    onChange={(e) => setNewStudentParentName(e.target.value)}
                    disabled={modalSubmitting}
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                  />
                </div>
                <div>
                  <label
                    className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                    htmlFor="parentPhoneInput"
                  >
                    {t('parentPhoneLabel')}
                  </label>
                  <input
                    id="parentPhoneInput"
                    type="tel"
                    placeholder={t('parentPhonePlaceholder')}
                    value={newStudentParentPhone}
                    onChange={(e) => setNewStudentParentPhone(e.target.value)}
                    disabled={modalSubmitting}
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E6E8E2] dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowAddStudentModal(false)}
                  disabled={modalSubmitting}
                  className="px-4 py-2 rounded-full border border-[#E6E8E2] dark:border-slate-700 text-[#7B8794] dark:text-slate-300 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={modalSubmitting || classesList.length === 0 || isSessionRevalidating}
                  className="px-5 py-2 rounded-full bg-[#174E50] dark:bg-[#147477] text-white font-semibold hover:bg-[#174E50]/90 dark:hover:bg-[#106063] transition flex items-center gap-1.5 shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  {modalSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('savingToSupabase')}</span>
                    </>
                  ) : (
                    <span>{t('saveStudentBtn')}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ADD CLASS */}
      {showAddClassModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 sm:p-8 max-w-xl w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-[#E6E8E2] dark:border-slate-700">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-[#17213B] dark:text-white">
                {t('createClassModalTitle')}
              </h3>
              <button
                onClick={() => setShowAddClassModal(false)}
                className="text-[#7B8794] hover:text-[#17213B] dark:text-slate-400 dark:hover:text-white p-1 rounded-full cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalError && (
              <div className="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-700/50 text-rose-800 dark:text-rose-200 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{modalError}</span>
              </div>
            )}

            <form onSubmit={handleCreateClass} className="space-y-4 text-xs" noValidate>
              <div>
                <label className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold" htmlFor="classNameInput">
                  {t('classGroupNameLabel')} <span className="text-rose-500">*</span>
                </label>
                <input
                  id="classNameInput"
                  type="text"
                  required
                  placeholder={t('classGroupNamePlaceholder')}
                  value={newClassName}
                  onChange={(e) => setNewClassName(e.target.value)}
                  disabled={modalSubmitting}
                  className={inputBaseClass}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                    htmlFor="addClassStageSelect"
                  >
                    {t('stageLabel')}
                  </label>
                  <select
                    id="addClassStageSelect"
                    value={newClassStage}
                    onChange={(e) => {
                      const nextStage = e.target.value as AcademicStageId | '';
                      setNewClassStage(nextStage);
                      const stageGrades = getGradesForStage(nextStage);
                      if (stageGrades.length > 0 && !stageGrades.some((g) => g.value === newClassGrade)) {
                        setNewClassGrade(stageGrades[0].value);
                      }
                    }}
                    disabled={modalSubmitting}
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                  >
                    <option value="">{t('allStagesOption')}</option>
                    {ACADEMIC_STAGES.map((stOpt) => (
                      <option key={stOpt.id} value={stOpt.id}>
                        {stOpt[language]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                    htmlFor="gradeLevelInput"
                  >
                    {t('gradeLevelLabel')}
                  </label>
                  <select
                    id="gradeLevelInput"
                    value={newClassGrade}
                    onChange={(e) => {
                      if (e.target.value) setNewClassGrade(e.target.value);
                    }}
                    disabled={modalSubmitting}
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                  >
                    {newClassGrade &&
                      !getGradesForStage(newClassStage).some((g) => g.value === newClassGrade) && (
                        <option value={newClassGrade}>{formatGradeLabel(newClassGrade, language)}</option>
                      )}
                    {getGradesForStage(newClassStage).map((gOpt) => (
                      <option key={gOpt.value} value={gOpt.value}>
                        {gOpt[language]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                    htmlFor="subjectInput"
                  >
                    {t('subjectLabel')}
                  </label>
                  <select
                    id="subjectInput"
                    value={newClassSubject}
                    onChange={(e) => {
                      if (e.target.value) setNewClassSubject(e.target.value);
                    }}
                    disabled={modalSubmitting}
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                  >
                    {newClassSubject &&
                      !ACADEMIC_SUBJECTS.some((s) => s.value === newClassSubject) && (
                        <option value={newClassSubject}>{newClassSubject}</option>
                      )}
                    {ACADEMIC_SUBJECTS.map((subj) => (
                      <option key={subj.value} value={subj.value}>
                        {subj[language]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold" htmlFor="roomInput">
                    {t('roomLabel')}
                  </label>
                  {roomsList.filter((r) => r.is_active).length > 0 ? (
                    <select
                      id="roomInput"
                      data-testid="add-class-room-select"
                      value={newClassRoomId}
                      onChange={(e) => {
                        const prevDefaultRoomId = newClassRoomId;
                        const roomId = e.target.value;
                        setNewClassRoomId(roomId);
                        const chosen = roomsList.find((r) => r.id === roomId);
                        if (chosen) {
                          setNewClassRoom(chosen.name);
                          setNewClassCapacity(chosen.capacity);
                        }
                        setNewClassSessions((prev) =>
                          prev.map((sess) =>
                            !sess.room_id || sess.room_id === prevDefaultRoomId
                              ? { ...sess, room_id: roomId }
                              : sess
                          )
                        );
                      }}
                      disabled={modalSubmitting}
                      className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                    >
                      <option value="">{t('selectRoomPlaceholder')}</option>
                      {roomsList
                        .filter((r) => r.is_active)
                        .map((rm) => (
                          <option key={rm.id} value={rm.id}>
                            {rm.name} — {rm.capacity} · {rm.has_ac ? t('roomAcYes') : t('roomAcNo')} ·{' '}
                            {formatBoardTypeLabel(rm.board_type, language)}
                          </option>
                        ))}
                    </select>
                  ) : (
                    <input
                      id="roomInput"
                      type="text"
                      placeholder={t('roomPlaceholder')}
                      value={newClassRoom}
                      onChange={(e) => setNewClassRoom(e.target.value)}
                      disabled={modalSubmitting}
                      className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                    />
                  )}
                </div>
                <div>
                  <label
                    className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                    htmlFor="capacityInput"
                  >
                    {t('capacityLabel')}
                  </label>
                  {(() => {
                    const selectedAddRoom = roomsList.find((r) => r.id === newClassRoomId);
                    const effectiveMax = selectedAddRoom
                      ? Math.min(selectedAddRoom.capacity, MAX_CAPACITY_LIMIT)
                      : MAX_CAPACITY_LIMIT;
                    const overLimit = Number(newClassCapacity) > effectiveMax;
                    return (
                      <>
                        <input
                          id="capacityInput"
                          type="number"
                          min={1}
                          max={effectiveMax}
                          step={1}
                          value={newClassCapacity}
                          onChange={(e) => setNewClassCapacity(Number(e.target.value))}
                          disabled={modalSubmitting}
                          className="w-full px-3 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white focus:outline-none focus:border-[#174E50] dark:focus:border-teal-400"
                        />
                        <p
                          data-testid="add-class-capacity-max-hint"
                          className={`mt-1 text-[10px] font-medium ${
                            overLimit
                              ? 'text-rose-600 dark:text-rose-400 font-semibold'
                              : 'text-[#7B8794] dark:text-slate-400'
                          }`}
                        >
                          {selectedAddRoom
                            ? t('selectedRoomMaxCapacityHint', {
                                room: selectedAddRoom.name,
                                max: effectiveMax,
                              })
                            : t('unlinkedRoomMaxCapacityHint', { max: effectiveMax })}
                        </p>
                      </>
                    );
                  })()}
                </div>
              </div>
              {roomsList.filter((r) => r.is_active).length === 0 && (
                <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-900 dark:text-amber-200">
                  <span>{t('noRoomsConfiguredHint')}</span>
                  <button
                    type="button"
                    data-testid="go-to-rooms-btn"
                    onClick={() => {
                      setShowAddClassModal(false);
                      setModalError(null);
                      setActiveTab('schedules');
                    }}
                    className="font-bold text-[#174E50] dark:text-teal-300 underline hover:opacity-80 cursor-pointer"
                  >
                    {t('goToRoomsTabBtn')}
                  </button>
                </div>
              )}
              {(() => {
                const chosenRoom = roomsList.find((r) => r.id === newClassRoomId);
                if (!chosenRoom) return null;
                return (
                  <div
                    data-testid="add-class-room-specs"
                    className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 px-3 py-2 flex flex-wrap items-center gap-2 text-[11px] text-[#26334A] dark:text-slate-200"
                  >
                    <span className="font-semibold">
                      {t('roomMaxCapacityHint', { capacity: chosenRoom.capacity })}
                    </span>
                    <span>•</span>
                    <span>{chosenRoom.has_ac ? t('roomAcYes') : t('roomAcNo')}</span>
                    <span>•</span>
                    <span>{formatBoardTypeLabel(chosenRoom.board_type, language)}</span>
                  </div>
                );
              })()}

              <div>
                <label
                  className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                  htmlFor="classTeacherSelect"
                >
                  {t('assignInstructorLabel')}{' '}
                  <span className="text-[10px] text-[#7B8794] dark:text-slate-400 font-normal">
                    {t('optionalLabel')}
                  </span>
                </label>
                {teachersLoadError && (
                  <div className="mb-2 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-700/50 text-amber-900 dark:text-amber-200 text-xs flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span className="text-[11px]">
                        {t('facultyUnavailableGroupWarn', { error: teachersLoadError })}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={reloadTeachers}
                      disabled={teachersLoading}
                      className="px-2.5 py-1 rounded-full bg-amber-700 text-white text-[10px] font-semibold hover:bg-amber-800 transition flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      {teachersLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>{t('retry')}</span>
                    </button>
                  </div>
                )}
                <select
                  id="classTeacherSelect"
                  value={newClassTeacherId}
                  onChange={(e) => setNewClassTeacherId(e.target.value)}
                  disabled={modalSubmitting || (!!teachersLoadError && teachersList.length === 0)}
                  className={`${inputBaseClass} font-medium disabled:bg-slate-100 dark:disabled:bg-slate-900 disabled:text-slate-500`}
                >
                  <option value="">{t('unassigned')}</option>
                  {teachersList.map((tch) => (
                    <option key={tch.id} value={tch.id}>
                      {tch.full_name} ({tch.subject})
                    </option>
                  ))}
                </select>
              </div>

              {/* Mandatory Weekly Schedule Builder (1 or more weekly sessions) */}
              <div
                data-testid="create-group-schedule-builder"
                className="rounded-2xl border border-[#E6E8E2] dark:border-slate-700 bg-[#F8F7F2]/60 dark:bg-[#0D1520] p-3.5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <label className="block text-[#17213B] dark:text-white font-bold text-xs">
                      {t('weeklyScheduleRequiredLabel')} <span className="text-rose-500">*</span>
                    </label>
                    <p className="text-[11px] text-[#7B8794] dark:text-slate-400 mt-0.5">
                      {t('weeklyScheduleBuilderHint')}
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="create-group-add-session-btn"
                    onClick={handleAddDraftSessionRow}
                    disabled={modalSubmitting}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#D8E8DC] dark:bg-teal-950/70 text-[#174E50] dark:text-teal-200 font-bold text-[11px] hover:opacity-90 transition disabled:opacity-50 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('addAnotherSessionBtn')}</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {newClassSessions.map((sess, idx) => (
                    <div
                      key={idx}
                      data-testid={`create-group-session-row-${idx}`}
                      className="rounded-xl border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#131E2B] p-2.5 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#174E50] dark:text-teal-300">
                          <Clock className="w-3 h-3" />
                          {t('sessionRowLabel', { num: idx + 1 })}
                        </span>
                        {newClassSessions.length > 1 && (
                          <button
                            type="button"
                            data-testid={`create-group-session-remove-${idx}`}
                            onClick={() =>
                              setNewClassSessions((prev) => prev.filter((_, rowIdx) => rowIdx !== idx))
                            }
                            disabled={modalSubmitting}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>{t('removeSessionBtn')}</span>
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <div>
                          <label
                            htmlFor={`create-session-day-${idx}`}
                            className="block text-[10px] font-semibold text-[#7B8794] dark:text-slate-400 mb-0.5"
                          >
                            {t('sessionDayLabel')}
                          </label>
                          <select
                            id={`create-session-day-${idx}`}
                            data-testid={`create-group-session-day-${idx}`}
                            value={sess.day_of_week}
                            onChange={(e) => {
                              const nextDay = Number(e.target.value);
                              setNewClassSessions((prev) =>
                                prev.map((row, rowIdx) =>
                                  rowIdx === idx ? { ...row, day_of_week: nextDay } : row
                                )
                              );
                            }}
                            disabled={modalSubmitting}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white text-xs"
                          >
                            {Object.entries(SCHEDULE_DAY_KEYS).map(([dayNum, key]) => (
                              <option key={dayNum} value={dayNum}>
                                {t(key)}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <div className="flex items-center justify-between gap-1 mb-0.5">
                            <label
                              htmlFor={`create-session-start-${idx}`}
                              className="block text-[10px] font-semibold text-[#7B8794] dark:text-slate-400"
                            >
                              {t('sessionStartLabel')}
                            </label>
                            {sess.start_time && (
                              <span dir="ltr" className="font-mono text-[10px] font-bold text-[#174E50] dark:text-teal-300">
                                {formatTime12Hour(sess.start_time, language)}
                              </span>
                            )}
                          </div>
                          <input
                            id={`create-session-start-${idx}`}
                            data-testid={`create-group-session-start-${idx}`}
                            type="time"
                            value={sess.start_time}
                            onChange={(e) => {
                              const val = e.target.value;
                              setNewClassSessions((prev) =>
                                prev.map((row, rowIdx) =>
                                  rowIdx === idx ? { ...row, start_time: val } : row
                                )
                              );
                            }}
                            disabled={modalSubmitting}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white text-xs"
                          />
                        </div>

                        <div>
                          <div className="flex items-center justify-between gap-1 mb-0.5">
                            <label
                              htmlFor={`create-session-end-${idx}`}
                              className="block text-[10px] font-semibold text-[#7B8794] dark:text-slate-400"
                            >
                              {t('sessionEndLabel')}
                            </label>
                            {sess.end_time && (
                              <span dir="ltr" className="font-mono text-[10px] font-bold text-[#174E50] dark:text-teal-300">
                                {formatTime12Hour(sess.end_time, language)}
                              </span>
                            )}
                          </div>
                          <input
                            id={`create-session-end-${idx}`}
                            data-testid={`create-group-session-end-${idx}`}
                            type="time"
                            value={sess.end_time}
                            onChange={(e) => {
                              const val = e.target.value;
                              setNewClassSessions((prev) =>
                                prev.map((row, rowIdx) =>
                                  rowIdx === idx ? { ...row, end_time: val } : row
                                )
                              );
                            }}
                            disabled={modalSubmitting}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white text-xs"
                          />
                        </div>
                      </div>

                      {roomsList.filter((r) => r.is_active).length > 0 && (
                        <div>
                          <label
                            htmlFor={`create-session-room-${idx}`}
                            className="block text-[10px] font-semibold text-[#7B8794] dark:text-slate-400 mb-0.5"
                          >
                            {t('sessionRoomLabel')}
                          </label>
                          <select
                            id={`create-session-room-${idx}`}
                            data-testid={`create-group-session-room-${idx}`}
                            value={sess.room_id}
                            onChange={(e) => {
                              const val = e.target.value;
                              setNewClassSessions((prev) =>
                                prev.map((row, rowIdx) =>
                                  rowIdx === idx ? { ...row, room_id: val } : row
                                )
                              );
                            }}
                            disabled={modalSubmitting}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-[#E6E8E2] dark:border-slate-700 bg-white dark:bg-[#0D1520] text-[#17213B] dark:text-white text-xs"
                          >
                            <option value="">{t('selectRoomPlaceholder')}</option>
                            {roomsList
                              .filter((r) => r.is_active)
                              .map((rm) => (
                                <option key={rm.id} value={rm.id}>
                                  {rm.name} ({rm.capacity})
                                </option>
                              ))}
                          </select>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E6E8E2] dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowAddClassModal(false)}
                  disabled={modalSubmitting}
                  className="px-4 py-2 rounded-full border border-[#E6E8E2] dark:border-slate-700 text-[#7B8794] dark:text-slate-300 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={modalSubmitting || isSessionRevalidating}
                  className="px-5 py-2 rounded-full bg-[#174E50] dark:bg-[#147477] text-white font-semibold hover:bg-[#174E50]/90 dark:hover:bg-[#106063] transition flex items-center gap-1.5 shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  {modalSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('savingToSupabase')}</span>
                    </>
                  ) : (
                    <span>{t('saveGroupBtn')}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EDIT CLASS */}
      {editingClass && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 sm:p-8 max-w-md w-full shadow-2xl border border-[#E6E8E2] dark:border-slate-700">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-[#17213B] dark:text-white">
                {t('editClassModalTitle')}
              </h3>
              <button
                type="button"
                onClick={() => {
                  if (!editClassSubmitting) {
                    setEditingClass(null);
                    setEditClassError(null);
                  }
                }}
                disabled={editClassSubmitting}
                className="text-[#7B8794] hover:text-[#17213B] dark:text-slate-400 dark:hover:text-white p-1 rounded-full cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {editClassError && (
              <div className="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-700/50 text-rose-800 dark:text-rose-200 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{editClassError}</span>
              </div>
            )}

            <form onSubmit={handleUpdateClass} className="space-y-4 text-xs" noValidate>
              <div>
                <label className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold" htmlFor="editClassNameInput">
                  {t('classGroupNameLabel')} <span className="text-rose-500">*</span>
                </label>
                <input
                  id="editClassNameInput"
                  type="text"
                  required
                  placeholder={t('classGroupNamePlaceholder')}
                  value={editClassName}
                  onChange={(e) => setEditClassName(e.target.value)}
                  disabled={editClassSubmitting}
                  className={inputBaseClass}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                    htmlFor="editClassStageSelect"
                  >
                    {t('stageLabel')}
                  </label>
                  <select
                    id="editClassStageSelect"
                    value={editClassStage}
                    onChange={(e) => {
                      const nextStage = e.target.value as AcademicStageId | '';
                      setEditClassStage(nextStage);
                      const stageGrades = getGradesForStage(nextStage);
                      if (stageGrades.length > 0 && !stageGrades.some((g) => g.value === editClassGrade)) {
                        setEditClassGrade(stageGrades[0].value);
                      }
                    }}
                    disabled={editClassSubmitting}
                    className={inputBaseClass}
                  >
                    <option value="">{t('allStagesOption')}</option>
                    {ACADEMIC_STAGES.map((stOpt) => (
                      <option key={stOpt.id} value={stOpt.id}>
                        {stOpt[language]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                    htmlFor="editGradeLevelInput"
                  >
                    {t('gradeLevelLabel')} <span className="text-rose-500">*</span>
                  </label>
                  <select
                    id="editGradeLevelInput"
                    value={editClassGrade}
                    onChange={(e) => setEditClassGrade(e.target.value)}
                    disabled={editClassSubmitting}
                    className={inputBaseClass}
                  >
                    {editClassGrade &&
                      !getGradesForStage(editClassStage).some((g) => g.value === editClassGrade) && (
                        <option value={editClassGrade}>{editClassGrade}</option>
                      )}
                    {getGradesForStage(editClassStage).map((gOpt) => (
                      <option key={gOpt.value} value={gOpt.value}>
                        {gOpt[language]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                    htmlFor="editSubjectInput"
                  >
                    {t('subjectLabel')}
                  </label>
                  <select
                    id="editSubjectInput"
                    value={editClassSubject}
                    onChange={(e) => setEditClassSubject(e.target.value)}
                    disabled={editClassSubmitting}
                    className={inputBaseClass}
                  >
                    {editClassSubject &&
                      !ACADEMIC_SUBJECTS.some((s) => s.value === editClassSubject) && (
                        <option value={editClassSubject}>{editClassSubject}</option>
                      )}
                    {ACADEMIC_SUBJECTS.map((subj) => (
                      <option key={subj.value} value={subj.value}>
                        {subj[language]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold" htmlFor="editRoomInput">
                    {t('roomLabel')}
                  </label>
                  {roomsList.filter((r) => r.is_active || r.id === editClassRoomId).length > 0 ? (
                    <select
                      id="editRoomInput"
                      data-testid="edit-class-room-select"
                      value={editClassRoomId || `__legacy:${editClassRoom}`}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val.startsWith('__legacy:')) {
                          setEditClassRoomId('');
                          setEditClassRoom(val.slice('__legacy:'.length));
                          return;
                        }
                        setEditClassRoomId(val);
                        const chosen = roomsList.find((r) => r.id === val);
                        if (chosen) {
                          setEditClassRoom(chosen.name);
                          const currentCap = Number(editClassCapacity);
                          if (!Number.isFinite(currentCap) || currentCap > chosen.capacity) {
                            setEditClassCapacity(String(chosen.capacity));
                          }
                        }
                      }}
                      disabled={editClassSubmitting}
                      className={inputBaseClass}
                    >
                      {!editClassRoomId && editClassRoom && (
                        <option value={`__legacy:${editClassRoom}`}>{editClassRoom}</option>
                      )}
                      {roomsList
                        .filter((r) => r.is_active || r.id === editClassRoomId)
                        .map((rm) => (
                          <option key={rm.id} value={rm.id}>
                            {rm.name} — {rm.capacity} · {rm.has_ac ? t('roomAcYes') : t('roomAcNo')} ·{' '}
                            {formatBoardTypeLabel(rm.board_type, language)}
                          </option>
                        ))}
                    </select>
                  ) : (
                    <input
                      id="editRoomInput"
                      type="text"
                      placeholder={t('roomPlaceholder')}
                      value={editClassRoom}
                      onChange={(e) => setEditClassRoom(e.target.value)}
                      disabled={editClassSubmitting}
                      className={inputBaseClass}
                    />
                  )}
                </div>
                <div>
                  <label
                    className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                    htmlFor="editCapacityInput"
                  >
                    {t('capacityLabel')} <span className="text-rose-500">*</span>
                  </label>
                  {(() => {
                    const selectedEditRoom = roomsList.find((r) => r.id === editClassRoomId);
                    const effectiveMax = selectedEditRoom
                      ? Math.min(selectedEditRoom.capacity, MAX_CAPACITY_LIMIT)
                      : MAX_CAPACITY_LIMIT;
                    const overLimit = Number(editClassCapacity) > effectiveMax;
                    return (
                      <>
                        <input
                          id="editCapacityInput"
                          type="number"
                          min={1}
                          max={effectiveMax}
                          step={1}
                          required
                          value={editClassCapacity}
                          onChange={(e) => setEditClassCapacity(e.target.value)}
                          disabled={editClassSubmitting}
                          className={inputBaseClass}
                        />
                        <p
                          data-testid="edit-class-capacity-max-hint"
                          className={`mt-1 text-[10px] font-medium ${
                            overLimit
                              ? 'text-rose-600 dark:text-rose-400 font-semibold'
                              : 'text-[#7B8794] dark:text-slate-400'
                          }`}
                        >
                          {selectedEditRoom
                            ? t('selectedRoomMaxCapacityHint', {
                                room: selectedEditRoom.name,
                                max: effectiveMax,
                              })
                            : t('unlinkedRoomMaxCapacityHint', { max: effectiveMax })}
                        </p>
                      </>
                    );
                  })()}
                </div>
              </div>
              {roomsList.filter((r) => r.is_active || r.id === editClassRoomId).length === 0 && (
                <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-900 dark:text-amber-200">
                  <span>{t('noRoomsConfiguredHint')}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingClass(null);
                      setEditClassError(null);
                      setActiveTab('schedules');
                    }}
                    className="font-bold text-[#174E50] dark:text-teal-300 underline hover:opacity-80 cursor-pointer"
                  >
                    {t('goToRoomsTabBtn')}
                  </button>
                </div>
              )}
              {(() => {
                const chosenRoom = roomsList.find((r) => r.id === editClassRoomId);
                if (!chosenRoom) return null;
                return (
                  <div className="rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 px-3 py-2 flex flex-wrap items-center gap-2 text-[11px] text-[#26334A] dark:text-slate-200">
                    <span className="font-semibold">
                      {t('roomMaxCapacityHint', { capacity: chosenRoom.capacity })}
                    </span>
                    <span>•</span>
                    <span>{chosenRoom.has_ac ? t('roomAcYes') : t('roomAcNo')}</span>
                    <span>•</span>
                    <span>{formatBoardTypeLabel(chosenRoom.board_type, language)}</span>
                  </div>
                );
              })()}

              <div>
                <label className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold" htmlFor="editScheduleInput">
                  {t('scheduleLabel')}
                </label>
                <input
                  id="editScheduleInput"
                  type="text"
                  placeholder={t('schedulePlaceholder')}
                  value={editClassSchedule}
                  onChange={(e) => setEditClassSchedule(e.target.value)}
                  disabled={editClassSubmitting}
                  className={inputBaseClass}
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E6E8E2] dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setEditingClass(null);
                    setEditClassError(null);
                  }}
                  disabled={editClassSubmitting}
                  className="px-4 py-2 rounded-full border border-[#E6E8E2] dark:border-slate-700 text-[#7B8794] dark:text-slate-300 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={editClassSubmitting || isSessionRevalidating}
                  className="px-5 py-2 rounded-full bg-[#174E50] dark:bg-[#147477] text-white font-semibold hover:bg-[#174E50]/90 dark:hover:bg-[#106063] transition flex items-center gap-1.5 shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  {editClassSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('savingToSupabase')}</span>
                    </>
                  ) : (
                    <span>{t('saveClassChangesBtn')}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ADD TEACHER */}
      {showAddTeacherModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 sm:p-8 max-w-md w-full shadow-2xl border border-[#E6E8E2] dark:border-slate-700">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-[#17213B] dark:text-white">
                {t('addTeacherModalTitle')}
              </h3>
              <button
                type="button"
                onClick={closeAddTeacherModal}
                disabled={teacherSubmitting}
                className="text-[#7B8794] hover:text-[#17213B] dark:text-slate-400 dark:hover:text-white p-1 rounded-full cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {teacherError && (
              <div
                role="alert"
                data-testid="add-teacher-error-alert"
                className="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-700/50 text-rose-800 dark:text-rose-200 text-xs space-y-2"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{teacherError}</span>
                </div>
                {teacherInviteRetryable && pendingCreatedTeacher && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      data-testid="retry-teacher-invite-btn"
                      disabled={teacherSubmitting}
                      onClick={() => void handleRetryTeacherInvite()}
                      className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold disabled:opacity-50 cursor-pointer"
                    >
                      {t('retryInviteLinkBtn')}
                    </button>
                  </div>
                )}
                {existingAccountPrompt && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      data-testid="review-manual-link-btn"
                      onClick={handleReviewManualLinking}
                      className="px-3 py-1 rounded-lg bg-[#174E50] hover:bg-[#123E40] dark:bg-teal-600 dark:hover:bg-teal-700 text-white font-semibold cursor-pointer"
                    >
                      {t('reviewManualLinkBtn')}
                    </button>
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleCreateTeacher} className="space-y-4 text-xs">
              <div>
                <label className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold" htmlFor="teacherNameInput">
                  {t('fullNameRequiredLabel')} <span className="text-rose-500">*</span>
                </label>
                <input
                  id="teacherNameInput"
                  type="text"
                  required
                  placeholder={t('teacherNamePlaceholder')}
                  value={newTeacherName}
                  onChange={(e) => setNewTeacherName(e.target.value)}
                  disabled={teacherSubmitting}
                  className={inputBaseClass}
                />
              </div>

              <div>
                <label
                  className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                  htmlFor="teacherSubjectInput"
                >
                  {t('subjectSpecLabel')} <span className="text-rose-500">*</span>
                </label>
                <select
                  id="teacherSubjectInput"
                  required
                  value={newTeacherSubject}
                  onChange={(e) => setNewTeacherSubject(e.target.value)}
                  disabled={teacherSubmitting}
                  className={inputBaseClass}
                >
                  <option value="">{t('selectSubjectPlaceholder')}</option>
                  {newTeacherSubject &&
                    !ACADEMIC_SUBJECTS.some((s) => s.value === newTeacherSubject) && (
                      <option value={newTeacherSubject}>{newTeacherSubject}</option>
                    )}
                  {ACADEMIC_SUBJECTS.map((subj) => (
                    <option key={subj.value} value={subj.value}>
                      {subj[language]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                  htmlFor="teacherEmailInput"
                >
                  {t('emailAddressRequiredLabel')} <span className="text-rose-500">*</span>
                </label>
                <input
                  id="teacherEmailInput"
                  type="email"
                  required
                  placeholder={t('teacherEmailPlaceholder')}
                  value={newTeacherEmail}
                  onChange={(e) => setNewTeacherEmail(e.target.value)}
                  disabled={teacherSubmitting}
                  className={inputBaseClass}
                />
              </div>

              <div>
                <label
                  className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                  htmlFor="teacherPhoneInput"
                >
                  {t('phoneNumberLabel')}{' '}
                  <span className="text-[10px] text-[#7B8794] dark:text-slate-400 font-normal">
                    {t('optionalLabel')}
                  </span>
                </label>
                <input
                  id="teacherPhoneInput"
                  type="tel"
                  placeholder={t('teacherPhonePlaceholder')}
                  value={newTeacherPhone}
                  onChange={(e) => setNewTeacherPhone(e.target.value)}
                  disabled={teacherSubmitting || Boolean(pendingCreatedTeacher)}
                  className={inputBaseClass}
                />
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#F8F7F2] dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  data-testid="add-teacher-invite-checkbox"
                  checked={inviteTeacherOnCreate}
                  disabled={teacherSubmitting || Boolean(pendingCreatedTeacher)}
                  onChange={(e) => setInviteTeacherOnCreate(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#174E50] focus:ring-[#174E50]"
                />
                <div className="space-y-0.5">
                  <span className="block font-semibold text-[#17213B] dark:text-white">
                    {t('createLoginAndInviteLabel')}
                  </span>
                  <span className="block text-[11px] text-[#7B8794] dark:text-slate-400 leading-relaxed">
                    {t('createLoginAndInviteHint')}
                  </span>
                </div>
              </label>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E6E8E2] dark:border-slate-800">
                <button
                  type="button"
                  onClick={closeAddTeacherModal}
                  disabled={teacherSubmitting}
                  className="px-4 py-2 rounded-full border border-[#E6E8E2] dark:border-slate-700 text-[#7B8794] dark:text-slate-300 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={teacherSubmitting || isSessionRevalidating}
                  className="px-5 py-2 rounded-full bg-[#174E50] dark:bg-[#147477] text-white font-semibold hover:bg-[#174E50]/90 dark:hover:bg-[#106063] transition flex items-center gap-1.5 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {teacherSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('savingTeacherBtn')}</span>
                    </>
                  ) : (
                    <span>{t('saveTeacherBtn')}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ASSIGN / CHANGE TEACHER */}
      {editingGroupForTeacher && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#131E2B] rounded-3xl p-6 sm:p-8 max-w-md w-full shadow-2xl border border-[#E6E8E2] dark:border-slate-700">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-lg font-bold text-[#17213B] dark:text-white">
                  {t('assignGroupInstructorTitle')}
                </h3>
                <p className="text-xs text-[#7B8794] dark:text-slate-400">
                  {t('classGroupColon')}{' '}
                  <span className="font-semibold text-[#174E50] dark:text-teal-300">
                    {editingGroupForTeacher.name}
                  </span>
                </p>
              </div>
              <button
                onClick={() => setEditingGroupForTeacher(null)}
                className="text-[#7B8794] hover:text-[#17213B] dark:text-slate-400 dark:hover:text-white p-1 rounded-full cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mb-3 p-3 rounded-xl bg-slate-50 dark:bg-[#0D1520] border border-[#E6E8E2] dark:border-slate-800 text-xs flex items-center justify-between">
              <span className="text-[#7B8794] dark:text-slate-400">{t('currentAssignedInstructor')}</span>
              <span className="font-semibold text-[#17213B] dark:text-white">
                {editingGroupForTeacher.teacher_name
                  ? translateFallbackLabel(language, editingGroupForTeacher.teacher_name)
                  : editingGroupForTeacher.teacher_id
                  ? t('assignedInstructorFallback')
                  : t('unassigned')}
              </span>
            </div>

            {teachersLoadError && (
              <div className="mb-4 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-700/50 text-amber-900 dark:text-amber-200 text-xs flex flex-col gap-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-amber-900 dark:text-amber-100">
                      {t('facultyDirectoryUnavailableTitle')}
                    </p>
                    <p className="text-[11px] text-amber-700 dark:text-amber-300">{teachersLoadError}</p>
                  </div>
                </div>
                <div className="flex items-center justify-between pt-1 border-t border-amber-200/60 dark:border-amber-700/40">
                  <span className="text-[11px] text-amber-800 dark:text-amber-300">
                    {t('assignmentLockedHint')}
                  </span>
                  <button
                    type="button"
                    onClick={reloadTeachers}
                    disabled={teachersLoading}
                    className="px-3 py-1 rounded-full bg-amber-700 text-white text-[11px] font-semibold hover:bg-amber-800 transition flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    {teachersLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>{t('retryDirectoryBtn')}</span>
                  </button>
                </div>
              </div>
            )}

            {assignError && (
              <div className="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-700/50 text-rose-800 dark:text-rose-200 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{assignError}</span>
              </div>
            )}

            <form onSubmit={handleUpdateGroupTeacher} className="space-y-4 text-xs">
              <div>
                <label
                  className="block text-[#7B8794] dark:text-slate-300 mb-1 font-semibold"
                  htmlFor="assignTeacherSelect"
                >
                  {t('assignedTeacherSelectLabel')}
                </label>
                <select
                  id="assignTeacherSelect"
                  value={selectedTeacherForGroup}
                  onChange={(e) => setSelectedTeacherForGroup(e.target.value)}
                  disabled={assignSubmitting || !!teachersLoadError || teachersLoading}
                  className={`${inputBaseClass} font-medium disabled:bg-slate-100 dark:disabled:bg-slate-900 disabled:text-slate-500 disabled:cursor-not-allowed`}
                >
                  {editingGroupForTeacher.teacher_id &&
                    !teachersList.some((tRow) => tRow.id === editingGroupForTeacher.teacher_id) && (
                      <option value={editingGroupForTeacher.teacher_id}>
                        {editingGroupForTeacher.teacher_name || t('assignedInstructorFallback')}{' '}
                        {t('currentOptionSuffix')}
                      </option>
                    )}
                  <option value="">{t('unassignedNoInstructorOption')}</option>
                  {teachersList.map((tch) => (
                    <option key={tch.id} value={tch.id}>
                      {tch.full_name} ({tch.subject})
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-[#7B8794] dark:text-slate-400 mt-1.5">
                  {t('unassignHelpNote')}
                </p>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#E6E8E2] dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingGroupForTeacher(null)}
                  disabled={assignSubmitting}
                  className="px-4 py-2 rounded-full border border-[#E6E8E2] dark:border-slate-700 text-[#7B8794] dark:text-slate-300 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={assignSubmitting || !!teachersLoadError || teachersLoading || isSessionRevalidating}
                  className="px-5 py-2 rounded-full bg-[#174E50] dark:bg-[#147477] text-white font-semibold hover:bg-[#174E50]/90 dark:hover:bg-[#106063] transition flex items-center gap-1.5 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {assignSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{t('updatingAssignmentBtn')}</span>
                    </>
                  ) : (
                    <span>{t('saveAssignmentBtn')}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT STUDENT MODAL */}
      {editingStudent && (
        <div
          data-testid="edit-student-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#17213B] dark:text-white">
                {t('editStudentModalTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                className="p-1.5 rounded-lg text-[#7B8794] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {editStudentError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {editStudentError}
              </div>
            )}
            <form onSubmit={(e) => void handleEditStudentSubmit(e)} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[#7B8794] dark:text-slate-300 mb-1" htmlFor="editStudentNameInput">
                  {t('fullNameRequiredLabel')}
                </label>
                <input
                  id="editStudentNameInput"
                  type="text"
                  required
                  value={editStudentName}
                  onChange={(e) => setEditStudentName(e.target.value)}
                  className={inputBaseClass}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#7B8794] dark:text-slate-300 mb-1" htmlFor="editStudentStageSelect">
                    {t('stageLabel')}
                  </label>
                  <select
                    id="editStudentStageSelect"
                    value={editStudentStage}
                    onChange={(e) => {
                      const nextStage = e.target.value as AcademicStageId | '';
                      setEditStudentStage(nextStage);
                      const stageGrades = getGradesForStage(nextStage);
                      if (stageGrades.length > 0 && !stageGrades.some((g) => g.value === editStudentGrade)) {
                        setEditStudentGrade(stageGrades[0].value);
                      }
                    }}
                    className={inputBaseClass}
                  >
                    <option value="">{t('allStagesOption')}</option>
                    {ACADEMIC_STAGES.map((stOpt) => (
                      <option key={stOpt.id} value={stOpt.id}>
                        {stOpt[language]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-[#7B8794] dark:text-slate-300 mb-1" htmlFor="editStudentGradeInput">
                    {t('colGrade')}
                  </label>
                  <select
                    id="editStudentGradeInput"
                    required
                    value={editStudentGrade}
                    onChange={(e) => setEditStudentGrade(e.target.value)}
                    className={inputBaseClass}
                  >
                    {editStudentGrade &&
                      !getGradesForStage(editStudentStage).some((g) => g.value === editStudentGrade) && (
                        <option value={editStudentGrade}>{editStudentGrade}</option>
                      )}
                    {getGradesForStage(editStudentStage).map((gOpt) => (
                      <option key={gOpt.value} value={gOpt.value}>
                        {gOpt[language]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-[#7B8794] dark:text-slate-300 mb-1" htmlFor="editStudentGroupSelect">
                  {t('colClassGroup')}
                </label>
                <select
                  id="editStudentGroupSelect"
                  value={editStudentGroupId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setEditStudentGroupId(nextId);
                    if (nextId) {
                      setEditStudentGroupIds((prev) =>
                        prev.includes(nextId) ? prev : [nextId, ...prev]
                      );
                    }
                  }}
                  className={inputBaseClass}
                >
                  <option value="">{t('unassigned')}</option>
                  {activeClassesList.map((grp) => (
                    <option key={grp.id} value={grp.id}>
                      {grp.name}
                    </option>
                  ))}
                </select>
              </div>
              {activeClassesList.length > 0 && (
                <div data-testid="edit-student-groups-checkboxes" className="space-y-1.5">
                  <span className="block font-semibold text-[#7B8794] dark:text-slate-300">
                    {t('studentAllEnrolledGroupsLabel')}
                  </span>
                  <div className="max-h-36 overflow-y-auto space-y-1 rounded-xl border border-[#E6E8E2] dark:border-slate-700 p-2 bg-[#F8F7F2]/50 dark:bg-[#0D1520]">
                    {activeClassesList.map((grp) => {
                      const targetGradeNum = getNumericGradeLevel(editStudentGrade);
                      const grpGradeNum = getNumericGradeLevel(grp.grade_level);
                      const isGradeMismatch =
                        targetGradeNum !== null &&
                        grpGradeNum !== null &&
                        targetGradeNum !== grpGradeNum;
                      const isChecked =
                        grp.id === editStudentGroupId || editStudentGroupIds.includes(grp.id);
                      return (
                        <label
                          key={grp.id}
                          className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg transition ${
                            isGradeMismatch
                              ? 'opacity-50 cursor-not-allowed'
                              : 'hover:bg-white dark:hover:bg-slate-800 cursor-pointer'
                          }`}
                        >
                          <span className="flex items-center gap-2 text-[#17213B] dark:text-slate-200 font-medium">
                            <input
                              type="checkbox"
                              data-testid={`edit-student-group-checkbox-${grp.id}`}
                              checked={isChecked}
                              disabled={editStudentSubmitting || isGradeMismatch}
                              onChange={(e) => {
                                const nextChecked = e.target.checked;
                                if (nextChecked) {
                                  setEditStudentGroupIds((prev) =>
                                    Array.from(new Set([...prev, grp.id]))
                                  );
                                  if (!editStudentGroupId) {
                                    setEditStudentGroupId(grp.id);
                                  }
                                } else {
                                  setEditStudentGroupIds((prev) => {
                                    const filtered = prev.filter((id) => id !== grp.id);
                                    if (editStudentGroupId === grp.id) {
                                      setEditStudentGroupId(filtered[0] || '');
                                    }
                                    return filtered;
                                  });
                                }
                              }}
                              className="rounded border-slate-300 text-[#174E50] focus:ring-[#174E50]"
                            />
                            <span>{grp.name}</span>
                            {grp.id === editStudentGroupId && (
                              <span className="px-1.5 py-0.5 rounded bg-[#D8E8DC] dark:bg-teal-950 text-[#174E50] dark:text-teal-200 text-[10px] font-bold">
                                {t('studentPrimaryGroupLabel')}
                              </span>
                            )}
                          </span>
                          <span
                            data-testid={`edit-student-group-grade-badge-${grp.id}`}
                            className={`text-[10px] font-semibold ${
                              isGradeMismatch
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-[#7B8794] dark:text-slate-400'
                            }`}
                          >
                            {isGradeMismatch
                              ? `${formatGradeLabel(grp.grade_level, language)} — ${t('gradeMismatchBadge')}`
                              : grp.subject
                                ? formatSubjectLabel(grp.subject, language)
                                : formatGradeLabel(grp.grade_level, language)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              <div>
                <label className="block font-semibold text-[#7B8794] dark:text-slate-300 mb-1" htmlFor="editStudentParentNameInput">
                  {t('colParentName')}
                </label>
                <input
                  id="editStudentParentNameInput"
                  type="text"
                  value={editStudentParentName}
                  onChange={(e) => setEditStudentParentName(e.target.value)}
                  className={inputBaseClass}
                />
              </div>
              <div>
                <label className="block font-semibold text-[#7B8794] dark:text-slate-300 mb-1" htmlFor="editStudentParentPhoneInput">
                  {t('colContact')}
                </label>
                <input
                  id="editStudentParentPhoneInput"
                  type="tel"
                  value={editStudentParentPhone}
                  onChange={(e) => setEditStudentParentPhone(e.target.value)}
                  className={inputBaseClass}
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-[#E6E8E2] dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingStudent(null)}
                  className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 font-semibold text-[#7B8794] dark:text-slate-300 cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  data-testid="edit-student-submit-btn"
                  disabled={editStudentSubmitting}
                  className="px-4 py-2 rounded-xl bg-[#174E50] text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {t('saveClassChangesBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DELETE STUDENT CONFIRMATION MODAL */}
      {deletingStudent && (
        <div
          data-testid="delete-student-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-[#17213B] dark:text-white">
              {t('deleteStudentConfirmTitle')}
            </h3>
            <p className="text-xs text-[#64748B] dark:text-slate-300">
              {t('deleteStudentConfirmDesc', {
                name: deletingStudent.full_name,
                code: deletingStudent.student_code,
              })}
            </p>
            {deleteStudentError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {deleteStudentError}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeletingStudent(null)}
                className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-xs font-semibold text-[#7B8794] dark:text-slate-300 cursor-pointer"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                data-testid="confirm-delete-student-btn"
                disabled={deleteStudentSubmitting}
                onClick={() => void handleDeleteStudentConfirm()}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {t('confirmDeleteActionBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* INVITE STUDENT LOGIN MODAL */}
      {invitingStudent && (
        <div
          data-testid="invite-student-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#17213B] dark:text-white">
                {t('inviteStudentModalTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setInvitingStudent(null)}
                className="p-1.5 rounded-lg text-[#7B8794] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs font-semibold text-[#17213B] dark:text-slate-200">
              {invitingStudent.full_name} ({invitingStudent.student_code})
            </p>
            {inviteStudentDemoNotice && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs">
                {inviteStudentDemoNotice}
              </div>
            )}
            {inviteStudentError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {inviteStudentError}
              </div>
            )}
            <form onSubmit={(e) => void handleInviteStudentSubmit(e)} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[#7B8794] dark:text-slate-300 mb-1" htmlFor="inviteStudentEmailInput">
                  {t('studentEmailInputLabel')}
                </label>
                <input
                  id="inviteStudentEmailInput"
                  type="email"
                  required
                  value={inviteStudentEmail}
                  onChange={(e) => setInviteStudentEmail(e.target.value)}
                  className={inputBaseClass}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setInvitingStudent(null)}
                  className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 font-semibold text-[#7B8794] dark:text-slate-300 cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  data-testid="invite-student-submit-btn"
                  disabled={inviteStudentSubmitting}
                  className="px-4 py-2 rounded-xl bg-[#174E50] text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {inviteStudentSubmitting ? t('sendingInviteActionBtn') : t('sendInviteActionBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT TEACHER MODAL */}
      {editingTeacher && (
        <div
          data-testid="edit-teacher-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#17213B] dark:text-white">
                {t('editTeacherModalTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setEditingTeacher(null)}
                className="p-1.5 rounded-lg text-[#7B8794] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {editTeacherError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {editTeacherError}
              </div>
            )}
            <form onSubmit={(e) => void handleEditTeacherSubmit(e)} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-[#7B8794] dark:text-slate-300 mb-1" htmlFor="editTeacherNameInput">
                  {t('fullNameRequiredLabel')}
                </label>
                <input
                  id="editTeacherNameInput"
                  type="text"
                  required
                  value={editTeacherName}
                  onChange={(e) => setEditTeacherName(e.target.value)}
                  className={inputBaseClass}
                />
              </div>
              <div>
                <label className="block font-semibold text-[#7B8794] dark:text-slate-300 mb-1" htmlFor="editTeacherSubjectInput">
                  {t('subjectSpecLabel')}
                </label>
                <select
                  id="editTeacherSubjectInput"
                  required
                  value={editTeacherSubject}
                  onChange={(e) => setEditTeacherSubject(e.target.value)}
                  className={inputBaseClass}
                >
                  {editTeacherSubject &&
                    !ACADEMIC_SUBJECTS.some((s) => s.value === editTeacherSubject) && (
                      <option value={editTeacherSubject}>{editTeacherSubject}</option>
                    )}
                  {ACADEMIC_SUBJECTS.map((subj) => (
                    <option key={subj.value} value={subj.value}>
                      {subj[language]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[#7B8794] dark:text-slate-300 mb-1" htmlFor="editTeacherEmailInput">
                  {t('emailAddressRequiredLabel')}
                </label>
                <input
                  id="editTeacherEmailInput"
                  type="email"
                  required
                  value={editTeacherEmail}
                  onChange={(e) => setEditTeacherEmail(e.target.value)}
                  className={inputBaseClass}
                />
              </div>
              <div>
                <label className="block font-semibold text-[#7B8794] dark:text-slate-300 mb-1" htmlFor="editTeacherPhoneInput">
                  {t('phoneNumberLabel')}
                </label>
                <input
                  id="editTeacherPhoneInput"
                  type="tel"
                  value={editTeacherPhone}
                  onChange={(e) => setEditTeacherPhone(e.target.value)}
                  className={inputBaseClass}
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-[#E6E8E2] dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingTeacher(null)}
                  className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 font-semibold text-[#7B8794] dark:text-slate-300 cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  data-testid="edit-teacher-submit-btn"
                  disabled={editTeacherSubmitting}
                  className="px-4 py-2 rounded-xl bg-[#174E50] text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {t('saveClassChangesBtn')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DELETE TEACHER CONFIRMATION MODAL */}
      {deletingTeacher && (
        <div
          data-testid="delete-teacher-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-[#17213B] dark:text-white">
              {t('deleteTeacherConfirmTitle')}
            </h3>
            <p className="text-xs text-[#64748B] dark:text-slate-300">
              {t('deleteTeacherConfirmDesc', { name: deletingTeacher.full_name })}
            </p>
            {deleteTeacherError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {deleteTeacherError}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeletingTeacher(null)}
                className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-xs font-semibold text-[#7B8794] dark:text-slate-300 cursor-pointer"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                data-testid="confirm-delete-teacher-btn"
                disabled={deleteTeacherSubmitting}
                onClick={() => void handleDeleteTeacherConfirm()}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {t('confirmDeleteActionBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* GROUP STUDENTS DETAILS MODAL */}
      {viewingGroupStudents && (
        <div
          data-testid="group-students-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-2xl p-6 shadow-xl space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#17213B] dark:text-white">
                  {t('groupStudentsModalTitle')} — {viewingGroupStudents.name}
                </h3>
                <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                  {formatGradeLabel(viewingGroupStudents.grade_level, language)} ·{' '}
                  {formatSubjectLabel(viewingGroupStudents.subject || 'General', language)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingGroupStudents(null)}
                className="p-1.5 rounded-lg text-[#7B8794] hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(() => {
              const modalStudents = studentsList.filter((s) => isStudentInGroup(s, viewingGroupStudents.id));
              const modalSessions = classSessionsList.filter((s) => s.group_id === viewingGroupStudents.id);
              const modalHours = computeWeeklyHours(modalSessions);
              return (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="px-2.5 py-1 rounded-full bg-[#D8E8DC] dark:bg-teal-950/60 text-[#174E50] dark:text-teal-200 font-bold">
                      {modalStudents.length} / {viewingGroupStudents.capacity}
                    </span>
                    {modalHours > 0 && (
                      <span className="px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-[#174E50] dark:text-teal-300 font-semibold">
                        {t('weeklyHoursBadge', { hours: modalHours })}
                      </span>
                    )}
                  </div>

                  {modalStudents.length === 0 ? (
                    <div className="py-10 text-center text-xs text-[#7B8794] dark:text-slate-400 border-2 border-dashed border-[#E6E8E2] dark:border-slate-800 rounded-xl">
                      {t('noStudentsInGroupMsg')}
                    </div>
                  ) : (
                    <div className="overflow-y-auto overflow-x-auto flex-1">
                      <table className="w-full text-start text-xs">
                        <thead>
                          <tr className="bg-[#F8F7F2] dark:bg-slate-800/70 text-[#7B8794] dark:text-slate-300 font-semibold">
                            <th className="py-2.5 px-3">{t('colName')}</th>
                            <th className="py-2.5 px-3">{t('colCode')}</th>
                            <th className="py-2.5 px-3">{t('colGrade')}</th>
                            <th className="py-2.5 px-3">{t('colStatus')}</th>
                            <th className="py-2.5 px-3">{t('colParentName')}</th>
                            <th className="py-2.5 px-3">{t('colContact')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E6E8E2] dark:divide-slate-800">
                          {modalStudents.map((st) => (
                            <tr key={st.id} data-testid={`group-modal-student-${st.id}`}>
                              <td className="py-2.5 px-3 font-bold text-[#17213B] dark:text-white">
                                {st.full_name}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-[#7B8794] dark:text-slate-300">
                                {st.student_code}
                              </td>
                              <td className="py-2.5 px-3 text-[#7B8794] dark:text-slate-300">
                                {st.grade_level}
                              </td>
                              <td className="py-2.5 px-3">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                    st.status === 'active'
                                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                      : st.status === 'suspended'
                                      ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                      : 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                                  }`}
                                >
                                  {translateStudentStatus(language, st.status)}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-[#7B8794] dark:text-slate-300">
                                {getStudentDisplayParentName(st) || '—'}
                              </td>
                              <td className="py-2.5 px-3 text-[#7B8794] dark:text-slate-300 font-mono">
                                {getStudentDisplayParentPhone(st) || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* DELETE GROUP CONFIRMATION MODAL */}
      {deletingGroup && (
        <div
          data-testid="delete-group-modal"
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white dark:bg-[#131E2B] border border-[#E6E8E2] dark:border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-[#17213B] dark:text-white">
              {t('deleteGroupConfirmTitle')}
            </h3>
            <p className="text-xs text-[#64748B] dark:text-slate-300 leading-relaxed">
              {t('deleteGroupConfirmDesc', { name: deletingGroup.name })}
            </p>
            {!deletingGroup.is_archived && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs leading-relaxed">
                {t('deleteGroupGradesWarning')}
              </div>
            )}
            {deleteGroupError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
                {deleteGroupError}
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeletingGroup(null)}
                className="px-4 py-2 rounded-xl border border-[#E6E8E2] dark:border-slate-700 text-xs font-semibold text-[#7B8794] dark:text-slate-300 cursor-pointer"
              >
                {t('cancel')}
              </button>
              {!deletingGroup.is_archived && (
                <button
                  type="button"
                  data-testid="archive-instead-delete-group-btn"
                  disabled={deleteGroupSubmitting || archivingGroupId === deletingGroup.id}
                  onClick={() => void handleArchiveGroup(deletingGroup, true)}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>{t('archiveInsteadBtn')}</span>
                </button>
              )}
              <button
                type="button"
                data-testid="confirm-delete-group-btn"
                disabled={deleteGroupSubmitting}
                onClick={() => void handleDeleteGroupConfirm()}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {t('confirmDeleteActionBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
      {bulkImportKind && (
        <AdminBulkImportModal
          initialKind={bulkImportKind}
          existingStudents={studentsList}
          existingGroups={classesList}
          teachers={teachersList}
          rooms={roomsList}
          onClose={() => setBulkImportKind(null)}
          onImported={async () => {
            await loadData();
          }}
        />
      )}
    </div>
  );
};

export default AdminDashboard;
