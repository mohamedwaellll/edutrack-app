import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}

function isAllowedRedirectUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.pathname.replace(/\/+$/, '') !== '/reset-password') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ ok: false, code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const supabaseServiceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

  if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey) {
    return jsonResponse(
      { ok: false, code: 'SERVER_MISCONFIGURED', message: 'Server authentication configuration is missing.' },
      500
    );
  }

  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse({ ok: false, code: 'UNAUTHORIZED', message: 'Authentication required.' }, 401);
  }

  let body: { teacherId?: string; redirectTo?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ ok: false, code: 'INVALID_BODY', message: 'Invalid JSON request body.' }, 400);
  }

  const teacherId = typeof body.teacherId === 'string' ? body.teacherId.trim() : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(teacherId)) {
    return jsonResponse({ ok: false, code: 'INVALID_TEACHER_ID', message: 'Valid teacherId is required.' }, 400);
  }

  const callerClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const adminClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Verify caller session and admin role via public.profiles
  const { data: userData, error: userErr } = await callerClient.auth.getUser();
  if (userErr || !userData?.user?.id) {
    return jsonResponse({ ok: false, code: 'UNAUTHORIZED', message: 'Invalid or expired user session.' }, 401);
  }

  const { data: callerProfile, error: callerProfileErr } = await adminClient
    .from('profiles')
    .select('role')
    .eq('id', userData.user.id)
    .maybeSingle();

  if (callerProfileErr || !callerProfile || callerProfile.role !== 'admin') {
    return jsonResponse(
      { ok: false, code: 'FORBIDDEN', message: 'Access denied: Administrator privileges required.' },
      403
    );
  }

  // 2. Read saved teacher record from public.teachers (derive email strictly from DB)
  const { data: teacher, error: teacherErr } = await adminClient
    .from('teachers')
    .select('id, full_name, email, user_id')
    .eq('id', teacherId)
    .maybeSingle();

  if (teacherErr || !teacher) {
    return jsonResponse({ ok: false, code: 'TEACHER_NOT_FOUND', message: 'Teacher record not found.' }, 404);
  }

  const teacherEmail = String(teacher.email || '').trim().toLowerCase();
  if (!teacherEmail) {
    return jsonResponse({ ok: false, code: 'INVALID_EMAIL', message: 'Teacher record has no valid email.' }, 400);
  }

  if (teacher.user_id) {
    return jsonResponse({
      ok: true,
      code: 'ALREADY_LINKED',
      teacherId: teacher.id,
      userId: teacher.user_id,
      email: teacherEmail,
    });
  }

  const redirectTo = isAllowedRedirectUrl(body.redirectTo) ?? 'http://localhost:3000/reset-password';

  // 3. Check if email already belongs to an existing account in profiles / auth.users
  const { data: existingProfile } = await adminClient
    .from('profiles')
    .select('id, email, role')
    .ilike('email', teacherEmail)
    .maybeSingle();

  let targetUserId: string | null = null;
  let resumeFromPreviousAttempt = false;

  if (existingProfile?.id) {
    const { data: existingAuthData } = await adminClient.auth.admin.getUserById(existingProfile.id);
    const invitedForTeacherId = existingAuthData?.user?.user_metadata?.invited_for_teacher_id;
    const neverSignedIn = !existingAuthData?.user?.last_sign_in_at;

    if (invitedForTeacherId === teacher.id && existingProfile.role === 'teacher' && neverSignedIn) {
      // Safe retry of an interrupted invite+link flow for THIS exact teacher record
      targetUserId = existingProfile.id;
      resumeFromPreviousAttempt = true;
    } else {
      return jsonResponse({
        ok: false,
        code: 'EXISTING_ACCOUNT',
        step: 'existing_account',
        teacherId: teacher.id,
        email: teacherEmail,
        existingRole: existingProfile.role,
        message: 'An account with this email already exists. Use manual account linking to review and link it.',
      });
    }
  }

  // 4. Send invitation via Supabase Auth Admin if not resuming an already-invited user
  if (!resumeFromPreviousAttempt) {
    const { data: inviteData, error: inviteErr } = await adminClient.auth.admin.inviteUserByEmail(teacherEmail, {
      redirectTo,
      data: {
        full_name: teacher.full_name,
        invited_for_teacher_id: teacher.id,
      },
    });

    if (inviteErr || !inviteData?.user?.id) {
      const msg = inviteErr?.message || 'Failed to send invitation email.';
      const looksExisting = /already.*registered|already.*exists|email_exists/i.test(msg);
      if (looksExisting) {
        return jsonResponse({
          ok: false,
          code: 'EXISTING_ACCOUNT',
          step: 'existing_account',
          teacherId: teacher.id,
          email: teacherEmail,
          existingRole: null,
          message: 'An account with this email already exists. Use manual account linking to review and link it.',
        });
      }
      return jsonResponse({
        ok: false,
        code: 'INVITE_FAILED',
        step: 'invite',
        teacherId: teacher.id,
        message: msg,
      });
    }

    targetUserId = inviteData.user.id;
  }

  if (!targetUserId) {
    return jsonResponse({
      ok: false,
      code: 'INVITE_FAILED',
      step: 'invite',
      teacherId: teacher.id,
      message: 'Auth user identifier was not returned after invitation.',
    });
  }

  // 5. Provision public.profiles with role = 'teacher' on server
  const { error: profileUpsertErr } = await adminClient
    .from('profiles')
    .upsert(
      {
        id: targetUserId,
        email: teacherEmail,
        full_name: teacher.full_name,
        role: 'teacher',
      },
      { onConflict: 'id' }
    );

  if (profileUpsertErr) {
    return jsonResponse({
      ok: false,
      code: 'PROFILE_FAILED',
      step: 'profile',
      teacherId: teacher.id,
      userId: targetUserId,
      message: profileUpsertErr.message || 'Failed to provision teacher profile.',
    });
  }

  // 6. Link Auth user UUID to teacher record using existing atomic RPC
  const { error: linkErr } = await callerClient.rpc('link_teacher_account', {
    p_teacher_id: teacher.id,
    p_user_id: targetUserId,
  });

  if (linkErr) {
    return jsonResponse({
      ok: false,
      code: 'LINK_FAILED',
      step: 'link',
      teacherId: teacher.id,
      userId: targetUserId,
      message: linkErr.message || 'Failed to link invited account to teacher record.',
    });
  }

  return jsonResponse({
    ok: true,
    code: 'INVITED_AND_LINKED',
    teacherId: teacher.id,
    userId: targetUserId,
    email: teacherEmail,
    resumed: resumeFromPreviousAttempt,
  });
});
