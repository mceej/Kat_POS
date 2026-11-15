// Shared helpers for the Supabase Edge Functions (Deno).
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

export const corsHeaders = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const url = Deno.env.get('SUPABASE_URL')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

/** Full-access client. Never returned to the browser. */
export const serviceClient = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

/**
 * Checks the caller is a signed-in, active administrator. Returns a client that
 * acts as the caller, so database functions see who they are (for the audit log).
 */
export async function requireAdmin(req: Request): Promise<{ userId: string; email: string; asUser: SupabaseClient }> {
  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) throw new HttpError(401, 'Please sign in again.');
  const asUser = createClient(url, anonKey, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await asUser.auth.getUser(auth.slice(7));
  if (error || !data.user) throw new HttpError(401, 'Please sign in again.');
  const { data: isAdmin, error: roleError } = await asUser.rpc('is_admin');
  if (roleError || isAdmin !== true) throw new HttpError(403, 'Only an administrator can do this.');
  return { userId: data.user.id, email: data.user.email ?? '', asUser };
}

export function serve(handler: (req: Request) => Promise<Response>) {
  Deno.serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    try {
      return await handler(req);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong on the server. Please try again.' }, 500);
    }
  });
}
