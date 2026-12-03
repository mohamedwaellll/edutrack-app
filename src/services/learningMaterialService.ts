import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import type { ServiceResult } from './adminService';
import { formatAttachmentSize } from './assignmentAttachmentService';

export const LEARNING_MATERIALS_BUCKET = 'learning-materials';
export const MAX_LEARNING_MATERIAL_BYTES = 10 * 1024 * 1024; // 10 MB

export type LearningMaterialMimeType =
  | 'application/pdf'
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp';

export interface LearningMaterialItem {
  id: string;
  group_id: string;
  group_name?: string | null;
  title: string;
  description: string | null;
  file_name: string;
  file_size_bytes: number;
  mime_type: LearningMaterialMimeType;
  created_at: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getErrMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message;
  }
  return fallback;
}

export function resolveMaterialMimeType(file: File): LearningMaterialMimeType | null {
  const mime = (file.type || '').trim().toLowerCase();
  if (
    mime === 'application/pdf' ||
    mime === 'image/png' ||
    mime === 'image/jpeg' ||
    mime === 'image/webp'
  ) {
    return mime;
  }
  const nameLower = file.name.trim().toLowerCase();
  if (nameLower.endsWith('.pdf')) return 'application/pdf';
  if (nameLower.endsWith('.png')) return 'image/png';
  if (nameLower.endsWith('.jpg') || nameLower.endsWith('.jpeg')) return 'image/jpeg';
  if (nameLower.endsWith('.webp')) return 'image/webp';
  return null;
}

export function validateLearningMaterialFile(file: File): {
  valid: boolean;
  mimeType?: LearningMaterialMimeType;
  errorCode?: 'INVALID_TYPE' | 'EMPTY_FILE' | 'TOO_LARGE';
} {
  const mimeType = resolveMaterialMimeType(file);
  const nameLower = file.name.trim().toLowerCase();
  const hasAllowedExt = /\.(pdf|png|jpe?g|webp)$/.test(nameLower);
  if (!mimeType || !hasAllowedExt) {
    return { valid: false, errorCode: 'INVALID_TYPE' };
  }
  if (file.size <= 0) {
    return { valid: false, errorCode: 'EMPTY_FILE' };
  }
  if (file.size > MAX_LEARNING_MATERIAL_BYTES) {
    return { valid: false, errorCode: 'TOO_LARGE' };
  }
  return { valid: true, mimeType };
}

export function buildLearningMaterialPath(groupId: string, fileName: string): string {
  const nameLower = fileName.trim().toLowerCase();
  const extMatch = nameLower.match(/\.(pdf|png|jpe?g|webp)$/);
  const ext = extMatch ? extMatch[1] : 'pdf';
  const token =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  return `${groupId}/${token}.${ext}`;
}

export { formatAttachmentSize as formatMaterialSize };

export const learningMaterialService = {
  async uploadAndCreateMaterial(input: {
    groupId: string;
    title: string;
    description?: string | null;
    file: File;
  }): Promise<ServiceResult<LearningMaterialItem>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    const cleanGroupId = input.groupId.trim();
    if (!UUID_REGEX.test(cleanGroupId)) {
      return { data: null, error: 'Valid class group ID is required.' };
    }
    const check = validateLearningMaterialFile(input.file);
    if (!check.valid || !check.mimeType) {
      if (check.errorCode === 'TOO_LARGE') {
        return { data: null, error: 'File exceeds the 10 MB size limit.' };
      }
      if (check.errorCode === 'EMPTY_FILE') {
        return { data: null, error: 'Selected file is empty.' };
      }
      return { data: null, error: 'Only PDF, PNG, JPEG, or WEBP files are allowed.' };
    }

    const objectPath = buildLearningMaterialPath(cleanGroupId, input.file.name);
    try {
      const { error: uploadErr } = await supabase.storage
        .from(LEARNING_MATERIALS_BUCKET)
        .upload(objectPath, input.file, {
          contentType: check.mimeType,
          upsert: false,
        });

      if (uploadErr) {
        return { data: null, error: uploadErr.message || 'Failed to upload learning material file.' };
      }
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to upload learning material file.') };
    }

    try {
      const { data, error } = await supabase.rpc('create_teacher_learning_material', {
        p_group_id: cleanGroupId,
        p_title: input.title.trim(),
        p_description: input.description?.trim() || null,
        p_object_path: objectPath,
        p_file_name: input.file.name.trim(),
        p_file_size_bytes: input.file.size,
        p_mime_type: check.mimeType,
      });

      if (error) {
        await supabase.storage.from(LEARNING_MATERIALS_BUCKET).remove([objectPath]).catch(() => {});
        return { data: null, error: error.message || 'Failed to save learning material.' };
      }

      return { data: data as LearningMaterialItem, error: null };
    } catch (err: unknown) {
      await supabase.storage.from(LEARNING_MATERIALS_BUCKET).remove([objectPath]).catch(() => {});
      return { data: null, error: getErrMessage(err, 'Failed to save learning material.') };
    }
  },

  async getTeacherMaterials(groupId: string): Promise<ServiceResult<LearningMaterialItem[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(groupId.trim())) {
      return { data: null, error: 'Valid group ID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_teacher_learning_materials', {
        p_group_id: groupId.trim(),
      });
      if (error) {
        return { data: null, error: error.message || 'Failed to load learning materials.' };
      }
      const rows = Array.isArray(data) ? (data as LearningMaterialItem[]) : [];
      return { data: rows, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load learning materials.') };
    }
  },

  async deleteTeacherMaterial(materialId: string): Promise<ServiceResult<{ deleted: boolean; id: string }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(materialId.trim())) {
      return { data: null, error: 'Valid material ID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('delete_teacher_learning_material', {
        p_material_id: materialId.trim(),
      });
      if (error) {
        return { data: null, error: error.message || 'Failed to delete learning material.' };
      }
      const res = data as { deleted: boolean; id: string; bucket_id?: string; object_path?: string };
      if (res?.object_path) {
        await supabase.storage
          .from(res.bucket_id || LEARNING_MATERIALS_BUCKET)
          .remove([res.object_path])
          .catch(() => {});
      }
      return { data: { deleted: Boolean(res?.deleted), id: res?.id ?? materialId }, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to delete learning material.') };
    }
  },

  async getStudentMaterials(): Promise<ServiceResult<LearningMaterialItem[]>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    try {
      const { data, error } = await supabase.rpc('get_student_learning_materials');
      if (error) {
        return { data: null, error: error.message || 'Failed to load learning materials.' };
      }
      const rows = Array.isArray(data) ? (data as LearningMaterialItem[]) : [];
      return { data: rows, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to load learning materials.') };
    }
  },

  async openLearningMaterial(
    materialId: string
  ): Promise<ServiceResult<{ signedUrl: string; fileName: string }>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (!UUID_REGEX.test(materialId.trim())) {
      return { data: null, error: 'Valid material ID is required.' };
    }
    try {
      const { data, error } = await supabase.rpc('authorize_learning_material_download', {
        p_material_id: materialId.trim(),
      });
      if (error) {
        return { data: null, error: error.message || 'Access denied: Unable to open material.' };
      }
      const payload = data as { material?: Record<string, unknown> } | null;
      const mat = payload?.material;
      if (
        !mat ||
        typeof mat.bucket_id !== 'string' ||
        typeof mat.object_path !== 'string' ||
        typeof mat.file_name !== 'string'
      ) {
        return { data: null, error: 'Invalid learning material authorization payload.' };
      }

      const { data: signedData, error: signErr } = await supabase.storage
        .from(mat.bucket_id)
        .createSignedUrl(mat.object_path, 60);

      if (signErr || !signedData?.signedUrl) {
        return { data: null, error: signErr?.message || 'Unable to generate secure download link.' };
      }

      return {
        data: {
          signedUrl: signedData.signedUrl,
          fileName: mat.file_name,
        },
        error: null,
      };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Unable to open learning material.') };
    }
  },
};
