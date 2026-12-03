import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import type { ServiceResult } from './adminService';
import type { StudentEnrolledGroupItem } from '../types/database';

export type GroupRequestType = 'permanent_transfer' | 'temporary_makeup';
export type GroupRequestStatus = 'pending' | 'approved' | 'rejected';

export interface StudentEnrollmentMapEntry {
  student_id: string;
  groups: StudentEnrolledGroupItem[];
}

export interface TransferGroupOption {
  id: string;
  name: string;
  grade_level: string;
  subject: string | null;
  room: string | null;
  capacity: number;
  enrolled_count: number;
  schedule: string | null;
  is_enrolled: boolean;
}

export interface StudentGroupRequestRecord {
  id: string;
  student_id: string;
  student_name?: string;
  student_code?: string;
  grade_level?: string;
  request_type: GroupRequestType;
  from_group_id: string | null;
  from_group_name: string | null;
  to_group_id: string;
  to_group_name: string;
  to_group_enrolled_count?: number;
  to_group_capacity?: number;
  session_date: string | null;
  reason: string;
  status: GroupRequestStatus;
  admin_response_note: string | null;
  reviewed_at: string | null;
  created_at: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getErrMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message;
  }
  return fallback;
}

export const groupRequestsService = {
  async adminListStudentEnrollments(): Promise<ServiceResult<StudentEnrollmentMapEntry[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_list_student_enrollments');
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      return {
        data: Array.isArray(data) ? (data as StudentEnrollmentMapEntry[]) : [],
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load student enrollments.') };
    }
  },

  async adminSetStudentGroups(
    studentId: string,
    groupIds: string[]
  ): Promise<ServiceResult<{ student_id: string; group_id: string | null; groups: StudentEnrolledGroupItem[] }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    if (!studentId || !UUID_REGEX.test(studentId.trim())) {
      return { data: null, error: 'Valid student UUID is required.' };
    }
    const cleanGroupIds = Array.from(new Set(groupIds.map((id) => id.trim()).filter(Boolean)));
    for (const gid of cleanGroupIds) {
      if (!UUID_REGEX.test(gid)) {
        return { data: null, error: 'Invalid group UUID selected.' };
      }
    }

    try {
      const { data, error } = await supabase.rpc('admin_set_student_groups', {
        p_student_id: studentId.trim(),
        p_group_ids: cleanGroupIds,
      });
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      return {
        data: data as { student_id: string; group_id: string | null; groups: StudentEnrolledGroupItem[] },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to save student group enrollments.') };
    }
  },

  async getStudentAvailableTransferGroups(): Promise<ServiceResult<TransferGroupOption[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_student_available_transfer_groups');
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      return {
        data: Array.isArray(data) ? (data as TransferGroupOption[]) : [],
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load eligible transfer groups.') };
    }
  },

  async submitStudentGroupRequest(input: {
    requestType: GroupRequestType;
    fromGroupId: string | null;
    toGroupId: string;
    reason: string;
    sessionDate?: string | null;
  }): Promise<ServiceResult<StudentGroupRequestRecord>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!input.toGroupId || !UUID_REGEX.test(input.toGroupId.trim())) {
      return { data: null, error: 'Valid target group is required.' };
    }
    const trimmedReason = input.reason.trim();
    if (trimmedReason.length < 3 || trimmedReason.length > 400) {
      return { data: null, error: 'Please explain your reason (3 to 400 characters).' };
    }
    if (input.requestType === 'temporary_makeup' && !input.sessionDate) {
      return { data: null, error: 'Session date is required for temporary makeup requests.' };
    }

    try {
      const { data, error } = await supabase.rpc('submit_student_group_request', {
        p_request_type: input.requestType,
        p_from_group_id: input.fromGroupId && UUID_REGEX.test(input.fromGroupId) ? input.fromGroupId : null,
        p_to_group_id: input.toGroupId.trim(),
        p_reason: trimmedReason,
        p_session_date: input.requestType === 'temporary_makeup' ? input.sessionDate || null : null,
      });
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      return { data: data as StudentGroupRequestRecord, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to submit group request.') };
    }
  },

  async getMyStudentGroupRequests(): Promise<ServiceResult<StudentGroupRequestRecord[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_my_student_group_requests');
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      return {
        data: Array.isArray(data) ? (data as StudentGroupRequestRecord[]) : [],
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load your group requests.') };
    }
  },

  async getParentChildGroupRequests(studentId: string): Promise<ServiceResult<StudentGroupRequestRecord[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!studentId || !UUID_REGEX.test(studentId.trim())) {
      return { data: null, error: 'Valid student UUID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_parent_child_group_requests', {
        p_student_id: studentId.trim(),
      });
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      return {
        data: Array.isArray(data) ? (data as StudentGroupRequestRecord[]) : [],
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load child group requests.') };
    }
  },

  async adminListGroupRequests(
    status: GroupRequestStatus | null = null
  ): Promise<ServiceResult<StudentGroupRequestRecord[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_list_group_requests', {
        p_status: status,
      });
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      return {
        data: Array.isArray(data) ? (data as StudentGroupRequestRecord[]) : [],
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load group requests.') };
    }
  },

  async adminReviewGroupRequest(
    requestId: string,
    decision: 'approved' | 'rejected',
    adminNote?: string | null
  ): Promise<ServiceResult<StudentGroupRequestRecord>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase credentials are not configured in .env' };
    }
    if (!requestId || !UUID_REGEX.test(requestId.trim())) {
      return { data: null, error: 'Valid request UUID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('admin_review_group_request', {
        p_request_id: requestId.trim(),
        p_decision: decision,
        p_admin_note: adminNote?.trim() || null,
      });
      if (error) {
        return { data: null, error: error.message, code: error.code };
      }
      return { data: data as StudentGroupRequestRecord, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to review group request.') };
    }
  },
};
