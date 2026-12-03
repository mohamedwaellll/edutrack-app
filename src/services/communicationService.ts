import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import type { ServiceResult } from './adminService';
import { formatAttachmentSize } from './assignmentAttachmentService';
import { resolveMaterialMimeType, validateLearningMaterialFile } from './learningMaterialService';
import { parseRpcPayload } from './portalPayloadValidation';

export const COMMUNICATION_ATTACHMENTS_BUCKET = 'communication-attachments';
export const MAX_COMMUNICATION_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB

export type CommunicationMimeType =
  | 'application/pdf'
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp';

export type AnnouncementScope = 'all' | 'teachers' | 'students' | 'parents' | 'group';

export interface AnnouncementItem {
  id: string;
  scope: AnnouncementScope;
  group_id: string | null;
  group_name: string | null;
  author_role: 'admin' | 'teacher';
  author_name: string;
  title: string;
  body: string;
  is_pinned: boolean;
  has_attachment: boolean;
  attachment_file_name: string | null;
  attachment_file_size_bytes: number | null;
  attachment_mime_type: CommunicationMimeType | null;
  can_delete: boolean;
  created_at: string;
}

export interface DirectContactItem {
  user_id: string;
  full_name: string;
  role: 'admin' | 'teacher' | 'student' | 'parent';
  subtitle: string;
}

export interface DirectThreadSummary {
  thread_id: string;
  partner_user_id: string;
  partner_name: string;
  partner_role: 'admin' | 'teacher' | 'student' | 'parent';
  last_message_preview: string;
  last_message_at: string;
  unread_count: number;
  can_reply: boolean;
}

export interface DirectMessageItem {
  id: string;
  thread_id: string;
  sender_role: 'admin' | 'teacher' | 'student' | 'parent';
  sender_name: string;
  body: string | null;
  has_attachment: boolean;
  attachment_file_name: string | null;
  attachment_file_size_bytes: number | null;
  attachment_mime_type: CommunicationMimeType | null;
  is_read: boolean;
  is_mine: boolean;
  created_at: string;
}

export interface DirectThreadMessagesPayload {
  thread_id: string | null;
  partner: {
    user_id: string;
    full_name: string;
    role: 'admin' | 'teacher' | 'student' | 'parent';
  };
  can_reply: boolean;
  messages: DirectMessageItem[];
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getErrMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message;
  }
  return fallback;
}

export function validateCommunicationFile(file: File): {
  valid: boolean;
  mimeType?: CommunicationMimeType;
  errorCode?: 'INVALID_TYPE' | 'EMPTY_FILE' | 'TOO_LARGE';
} {
  return validateLearningMaterialFile(file);
}

export function buildCommunicationAttachmentPath(
  kind: 'announcements' | 'dm',
  userId: string,
  fileName: string
): string {
  const mime = resolveMaterialMimeType({ name: fileName, type: '' } as File);
  const extFromMime =
    mime === 'image/png'
      ? 'png'
      : mime === 'image/jpeg'
        ? 'jpg'
        : mime === 'image/webp'
          ? 'webp'
          : 'pdf';
  const nameLower = fileName.trim().toLowerCase();
  const extMatch = nameLower.match(/\.(pdf|png|jpe?g|webp)$/);
  const ext = extMatch ? extMatch[1] : extFromMime;
  const token =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  return `${kind}/${userId}/${token}.${ext}`;
}

export { formatAttachmentSize as formatCommunicationFileSize };

async function uploadCommunicationFile(
  kind: 'announcements' | 'dm',
  userId: string,
  file: File
): Promise<ServiceResult<{ objectPath: string; fileName: string; sizeBytes: number; mimeType: CommunicationMimeType }>> {
  const check = validateCommunicationFile(file);
  if (!check.valid || !check.mimeType) {
    if (check.errorCode === 'TOO_LARGE') {
      return { data: null, error: 'Attachment exceeds the 10 MB limit.' };
    }
    if (check.errorCode === 'EMPTY_FILE') {
      return { data: null, error: 'Selected attachment file is empty.' };
    }
    return { data: null, error: 'Only PDF, PNG, JPEG, or WEBP attachments are allowed.' };
  }

  const objectPath = buildCommunicationAttachmentPath(kind, userId, file.name);
  const { error: uploadErr } = await supabase.storage
    .from(COMMUNICATION_ATTACHMENTS_BUCKET)
    .upload(objectPath, file, {
      contentType: check.mimeType,
      upsert: false,
    });

  if (uploadErr) {
    return { data: null, error: uploadErr.message || 'Failed to upload attachment.' };
  }

  return {
    data: {
      objectPath,
      fileName: file.name.trim(),
      sizeBytes: file.size,
      mimeType: check.mimeType,
    },
    error: null,
  };
}

async function signCommunicationAttachment(
  rpcName: 'authorize_announcement_attachment_download' | 'authorize_direct_message_attachment_download',
  params: Record<string, string>
): Promise<ServiceResult<{ signedUrl: string; fileName: string }>> {
  try {
    const { data, error } = await supabase.rpc(rpcName, params);
    if (error) {
      return { data: null, error: error.message || 'Access denied to attachment.' };
    }
    const payload = parseRpcPayload(data);
    const att = payload?.attachment as Record<string, unknown> | undefined;
    if (
      !att ||
      typeof att.bucket_id !== 'string' ||
      typeof att.object_path !== 'string' ||
      typeof att.file_name !== 'string'
    ) {
      return { data: null, error: 'Invalid attachment download payload.' };
    }

    const { data: signedData, error: signErr } = await supabase.storage
      .from(att.bucket_id)
      .createSignedUrl(att.object_path, 60);

    if (signErr || !signedData?.signedUrl) {
      return { data: null, error: signErr?.message || 'Unable to generate download link.' };
    }

    return {
      data: {
        signedUrl: signedData.signedUrl,
        fileName: att.file_name,
      },
      error: null,
    };
  } catch (err: unknown) {
    return { data: null, error: getErrMessage(err, 'Unable to open attachment.') };
  }
}

export const communicationService = {
  async getAnnouncements(limit = 30): Promise<ServiceResult<AnnouncementItem[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_my_announcements', { p_limit: limit });
      if (error) {
        return { data: null, error: error.message || 'Unable to load announcements.' };
      }
      return { data: Array.isArray(data) ? (data as AnnouncementItem[]) : [], error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Unable to load announcements.') };
    }
  },

  async createAnnouncement(input: {
    userId: string;
    scope: AnnouncementScope;
    groupId?: string | null;
    title: string;
    body: string;
    isPinned?: boolean;
    file?: File | null;
  }): Promise<ServiceResult<AnnouncementItem>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(input.userId.trim())) {
      return { data: null, error: 'Valid user session is required.' };
    }
    const cleanGroupId =
      input.scope === 'group' && input.groupId && input.groupId.trim() ? input.groupId.trim() : null;
    if (input.scope === 'group' && (!cleanGroupId || !UUID_REGEX.test(cleanGroupId))) {
      return { data: null, error: 'Valid class group ID is required for group announcements.' };
    }

    let uploaded: { objectPath: string; fileName: string; sizeBytes: number; mimeType: CommunicationMimeType } | null = null;
    if (input.file) {
      const up = await uploadCommunicationFile('announcements', input.userId.trim(), input.file);
      if (up.error || !up.data) {
        return { data: null, error: up.error || 'Attachment upload failed.' };
      }
      uploaded = up.data;
    }

    try {
      const { data, error } = await supabase.rpc('create_announcement', {
        p_scope: input.scope,
        p_group_id: cleanGroupId,
        p_title: input.title.trim(),
        p_body: input.body.trim(),
        p_is_pinned: Boolean(input.isPinned),
        p_attachment_path: uploaded ? uploaded.objectPath : null,
        p_attachment_name: uploaded ? uploaded.fileName : null,
        p_attachment_size: uploaded ? uploaded.sizeBytes : null,
        p_attachment_mime_type: uploaded ? uploaded.mimeType : null,
      });

      if (error) {
        if (uploaded) {
          await supabase.storage.from(COMMUNICATION_ATTACHMENTS_BUCKET).remove([uploaded.objectPath]).catch(() => {});
        }
        return { data: null, error: error.message || 'Failed to publish announcement.' };
      }

      const payload = parseRpcPayload(data);
      if (!payload || typeof payload.id !== 'string') {
        return { data: null, error: 'Unexpected announcement payload.' };
      }
      return { data: payload as unknown as AnnouncementItem, error: null };
    } catch (err: unknown) {
      if (uploaded) {
        await supabase.storage.from(COMMUNICATION_ATTACHMENTS_BUCKET).remove([uploaded.objectPath]).catch(() => {});
      }
      return { data: null, error: getErrMessage(err, 'Failed to publish announcement.') };
    }
  },

  async deleteAnnouncement(announcementId: string): Promise<ServiceResult<{ deleted: boolean; id: string }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(announcementId.trim())) {
      return { data: null, error: 'Valid announcement ID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('delete_announcement', {
        p_announcement_id: announcementId.trim(),
      });
      if (error) {
        return { data: null, error: error.message || 'Failed to delete announcement.' };
      }
      const res = data as { deleted: boolean; id: string; bucket_id?: string; object_path?: string };
      if (res?.object_path) {
        await supabase.storage
          .from(res.bucket_id || COMMUNICATION_ATTACHMENTS_BUCKET)
          .remove([res.object_path])
          .catch(() => {});
      }
      return { data: { deleted: Boolean(res?.deleted), id: res?.id ?? announcementId }, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to delete announcement.') };
    }
  },

  async openAnnouncementAttachment(announcementId: string): Promise<ServiceResult<{ signedUrl: string; fileName: string }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(announcementId.trim())) {
      return { data: null, error: 'Valid announcement ID is required.' };
    }
    return signCommunicationAttachment('authorize_announcement_attachment_download', {
      p_announcement_id: announcementId.trim(),
    });
  },

  async getDirectContacts(): Promise<ServiceResult<DirectContactItem[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_direct_message_contacts');
      if (error) {
        return { data: null, error: error.message || 'Unable to load contacts.' };
      }
      return { data: Array.isArray(data) ? (data as DirectContactItem[]) : [], error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Unable to load contacts.') };
    }
  },

  async getDirectThreads(): Promise<ServiceResult<DirectThreadSummary[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_my_direct_threads');
      if (error) {
        return { data: null, error: error.message || 'Unable to load conversations.' };
      }
      return { data: Array.isArray(data) ? (data as DirectThreadSummary[]) : [], error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Unable to load conversations.') };
    }
  },

  async getDirectThreadMessages(
    partnerUserId: string,
    limit = 60
  ): Promise<ServiceResult<DirectThreadMessagesPayload>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(partnerUserId.trim())) {
      return { data: null, error: 'Valid recipient user ID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_direct_thread_messages', {
        p_partner_user_id: partnerUserId.trim(),
        p_limit: limit,
      });
      if (error) {
        return { data: null, error: error.message || 'Unable to load thread messages.' };
      }
      const payload = parseRpcPayload(data);
      if (!payload || !Array.isArray(payload.messages)) {
        return { data: null, error: 'Unexpected thread messages payload.' };
      }
      return { data: payload as unknown as DirectThreadMessagesPayload, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Unable to load thread messages.') };
    }
  },

  async sendDirectMessage(input: {
    userId: string;
    recipientUserId: string;
    body?: string | null;
    file?: File | null;
  }): Promise<ServiceResult<DirectMessageItem>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(input.userId.trim()) || !UUID_REGEX.test(input.recipientUserId.trim())) {
      return { data: null, error: 'Valid sender and recipient IDs are required.' };
    }
    const cleanBody = (input.body || '').trim();
    if (!cleanBody && !input.file) {
      return { data: null, error: 'Please enter a message or attach a file.' };
    }

    let uploaded: { objectPath: string; fileName: string; sizeBytes: number; mimeType: CommunicationMimeType } | null = null;
    if (input.file) {
      const up = await uploadCommunicationFile('dm', input.userId.trim(), input.file);
      if (up.error || !up.data) {
        return { data: null, error: up.error || 'Attachment upload failed.' };
      }
      uploaded = up.data;
    }

    try {
      const { data, error } = await supabase.rpc('send_direct_message', {
        p_recipient_user_id: input.recipientUserId.trim(),
        p_body: cleanBody || null,
        p_attachment_path: uploaded ? uploaded.objectPath : null,
        p_attachment_name: uploaded ? uploaded.fileName : null,
        p_attachment_size: uploaded ? uploaded.sizeBytes : null,
        p_attachment_mime_type: uploaded ? uploaded.mimeType : null,
      });

      if (error) {
        if (uploaded) {
          await supabase.storage.from(COMMUNICATION_ATTACHMENTS_BUCKET).remove([uploaded.objectPath]).catch(() => {});
        }
        return { data: null, error: error.message || 'Failed to send message.' };
      }

      const payload = parseRpcPayload(data);
      if (!payload || typeof payload.id !== 'string') {
        return { data: null, error: 'Unexpected direct message payload.' };
      }
      return { data: payload as unknown as DirectMessageItem, error: null };
    } catch (err: unknown) {
      if (uploaded) {
        await supabase.storage.from(COMMUNICATION_ATTACHMENTS_BUCKET).remove([uploaded.objectPath]).catch(() => {});
      }
      return { data: null, error: getErrMessage(err, 'Failed to send message.') };
    }
  },

  async openDirectMessageAttachment(messageId: string): Promise<ServiceResult<{ signedUrl: string; fileName: string }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(messageId.trim())) {
      return { data: null, error: 'Valid message ID is required.' };
    }
    return signCommunicationAttachment('authorize_direct_message_attachment_download', {
      p_message_id: messageId.trim(),
    });
  },
};
