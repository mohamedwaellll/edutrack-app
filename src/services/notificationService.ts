import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import type { ServiceResult } from './adminService';
import { canUseLiveRealtime } from './groupChatService';
import { parseRpcPayload } from './portalPayloadValidation';

export type NotificationCategory =
  | 'attendance_present'
  | 'attendance_late'
  | 'attendance_absent'
  | 'grade_posted'
  | 'assignment_new'
  | 'assignment_due_soon'
  | 'exam_scheduled'
  | 'bonus_points'
  | 'direct_message'
  | 'announcement'
  | 'group_request';

export interface NotificationItem {
  id: string;
  category: NotificationCategory;
  title_en: string;
  title_ar: string;
  body_en: string;
  body_ar: string;
  related_student_id: string | null;
  related_entity_id: string | null;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

export interface NotificationsFeedResult {
  unread_count: number;
  notifications: NotificationItem[];
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VALID_CATEGORIES = new Set<NotificationCategory>([
  'attendance_present',
  'attendance_late',
  'attendance_absent',
  'grade_posted',
  'assignment_new',
  'assignment_due_soon',
  'exam_scheduled',
  'bonus_points',
  'direct_message',
  'announcement',
  'group_request',
]);

function getErrMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message;
  }
  return fallback;
}

function normalizeNotificationItem(raw: unknown): NotificationItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.id !== 'string' ||
    typeof r.category !== 'string' ||
    !VALID_CATEGORIES.has(r.category as NotificationCategory) ||
    typeof r.title_en !== 'string' ||
    typeof r.title_ar !== 'string' ||
    typeof r.body_en !== 'string' ||
    typeof r.body_ar !== 'string' ||
    typeof r.created_at !== 'string'
  ) {
    return null;
  }

  return {
    id: r.id,
    category: r.category as NotificationCategory,
    title_en: r.title_en,
    title_ar: r.title_ar,
    body_en: r.body_en,
    body_ar: r.body_ar,
    related_student_id: typeof r.related_student_id === 'string' ? r.related_student_id : null,
    related_entity_id: typeof r.related_entity_id === 'string' ? r.related_entity_id : null,
    is_read: Boolean(r.is_read),
    read_at: typeof r.read_at === 'string' ? r.read_at : null,
    created_at: r.created_at,
  };
}

export const notificationService = {
  async getMyNotifications(limit = 30): Promise<ServiceResult<NotificationsFeedResult>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }

    try {
      const { data, error } = await supabase.rpc('get_my_notifications', {
        p_limit: limit,
      });
      if (error) {
        return { data: null, error: error.message || 'Unable to load notifications.', code: error.code };
      }

      const payload = parseRpcPayload(data);
      if (!payload || !Array.isArray(payload.notifications)) {
        return { data: null, error: 'Unexpected notifications payload from database.' };
      }

      const items: NotificationItem[] = [];
      for (const rawItem of payload.notifications) {
        const parsed = normalizeNotificationItem(rawItem);
        if (parsed) items.push(parsed);
      }

      return {
        data: {
          unread_count: typeof payload.unread_count === 'number' ? payload.unread_count : 0,
          notifications: items,
        },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Unable to load notifications.') };
    }
  },

  async markNotificationRead(
    notificationId: string
  ): Promise<ServiceResult<{ id: string; is_read: boolean; unread_count: number }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    const cleanId = (notificationId || '').trim();
    if (!UUID_REGEX.test(cleanId)) {
      return { data: null, error: 'Invalid notification identifier.' };
    }

    try {
      const { data, error } = await supabase.rpc('mark_notification_read', {
        p_notification_id: cleanId,
      });
      if (error) {
        return { data: null, error: error.message || 'Failed to mark notification as read.', code: error.code };
      }
      const payload = parseRpcPayload(data);
      if (!payload || typeof payload.id !== 'string') {
        return { data: null, error: 'Unexpected response from mark_notification_read.' };
      }
      return {
        data: {
          id: payload.id,
          is_read: Boolean(payload.is_read),
          unread_count: typeof payload.unread_count === 'number' ? payload.unread_count : 0,
        },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to mark notification as read.') };
    }
  },

  async markAllNotificationsRead(): Promise<ServiceResult<{ updated_count: number; unread_count: number }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }

    try {
      const { data, error } = await supabase.rpc('mark_all_notifications_read');
      if (error) {
        return { data: null, error: error.message || 'Failed to mark notifications as read.', code: error.code };
      }
      const payload = parseRpcPayload(data);
      return {
        data: {
          updated_count: typeof payload?.updated_count === 'number' ? payload.updated_count : 0,
          unread_count: typeof payload?.unread_count === 'number' ? payload.unread_count : 0,
        },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to mark notifications as read.') };
    }
  },

  async publishExamScheduleNotification(input: {
    groupId: string;
    examTitle: string;
    examDateIso: string;
    details?: string | null;
  }): Promise<ServiceResult<{ group_id: string; notified_count: number }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(input.groupId.trim())) {
      return { data: null, error: 'Valid class group ID is required.' };
    }
    const cleanTitle = input.examTitle.trim();
    if (cleanTitle.length < 2 || cleanTitle.length > 160) {
      return { data: null, error: 'Exam title must be between 2 and 160 characters.' };
    }
    const parsedDate = new Date(input.examDateIso);
    if (Number.isNaN(parsedDate.getTime())) {
      return { data: null, error: 'Valid exam date and time are required.' };
    }

    try {
      const { data, error } = await supabase.rpc('publish_exam_schedule_notification', {
        p_group_id: input.groupId.trim(),
        p_exam_title: cleanTitle,
        p_exam_date: parsedDate.toISOString(),
        p_details: input.details?.trim() || null,
      });
      if (error) {
        return { data: null, error: error.message || 'Failed to publish exam alert.', code: error.code };
      }
      const payload = parseRpcPayload(data);
      return {
        data: {
          group_id: String(payload?.group_id ?? input.groupId),
          notified_count: typeof payload?.notified_count === 'number' ? payload.notified_count : 0,
        },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to publish exam alert.') };
    }
  },

  subscribeToNotificationMarkers(userId: string, onChange: () => void): () => void {
    if (!canUseLiveRealtime() || !UUID_REGEX.test(userId)) {
      return () => {};
    }

    const channel = supabase
      .channel(`notification-markers:${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'notification_markers',
          filter: `user_id=eq.${userId}`,
        },
        () => {
          onChange();
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  },
};
