import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import type { ServiceResult } from './adminService';
import type {
  ParsedGroupImportInput,
  ParsedStudentImportInput,
} from './bulkImportParser';
import { parseRpcPayload } from './portalPayloadValidation';

export interface BulkImportRowExecutionResult {
  row_number: number;
  status: 'imported' | 'duplicate' | 'review' | 'error';
  id?: string;
  name?: string | null;
  student_code?: string | null;
  group_count?: number;
  reason?: string | null;
}

export interface BulkImportCommitSummary {
  imported_count: number;
  duplicate_count: number;
  review_count?: number;
  error_count: number;
  idempotent_replay?: boolean;
  results: BulkImportRowExecutionResult[];
}

function getErrMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message;
  }
  return fallback;
}

export const bulkImportService = {
  async importGroups(
    rows: ParsedGroupImportInput[],
    idempotencyKey?: string
  ): Promise<ServiceResult<BulkImportCommitSummary>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (rows.length === 0) {
      return { data: null, error: 'No valid group rows selected for import.' };
    }

    try {
      const rpcParams: Record<string, unknown> = {
        p_rows: rows,
      };
      if (idempotencyKey && idempotencyKey.trim()) {
        rpcParams.p_idempotency_key = idempotencyKey.trim();
      }
      const { data, error } = await supabase.rpc('admin_bulk_import_groups', rpcParams);
      if (error) {
        return { data: null, error: error.message || 'Failed to import groups.', code: error.code };
      }
      const payload = parseRpcPayload(data);
      if (!payload || !Array.isArray(payload.results)) {
        return { data: null, error: 'Unexpected bulk group import response from database.' };
      }
      return { data: payload as unknown as BulkImportCommitSummary, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to import groups.') };
    }
  },

  async importStudents(
    rows: ParsedStudentImportInput[],
    idempotencyKey?: string
  ): Promise<ServiceResult<BulkImportCommitSummary>> {
    if (!isSupabaseConfigured()) {
      return { data: null, error: 'Supabase is not configured.' };
    }
    if (rows.length === 0) {
      return { data: null, error: 'No valid student rows selected for import.' };
    }

    try {
      const rpcParams: Record<string, unknown> = {
        p_rows: rows,
      };
      if (idempotencyKey && idempotencyKey.trim()) {
        rpcParams.p_idempotency_key = idempotencyKey.trim();
      }
      const { data, error } = await supabase.rpc('admin_bulk_import_students', rpcParams);
      if (error) {
        return {
          data: null,
          error: error.message || 'Failed to import students.',
          code: error.code,
        };
      }
      const payload = parseRpcPayload(data);
      if (!payload || !Array.isArray(payload.results)) {
        return { data: null, error: 'Unexpected bulk student import response from database.' };
      }
      return { data: payload as unknown as BulkImportCommitSummary, error: null };
    } catch (err: unknown) {
      return { data: null, error: getErrMessage(err, 'Failed to import students.') };
    }
  },
};
