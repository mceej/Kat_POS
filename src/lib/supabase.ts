import { createClient } from '@supabase/supabase-js';

const env = import.meta.env;
const url = (env.VITE_SUPABASE_URL ?? env.V_SUPABASE_URL) as string | undefined;
const key = (env.VITE_SUPABASE_KEY ?? env.V_SUPABASE_KEY) as string | undefined;

export const configMissing = !url || !key;

export const supabase = createClient(url ?? 'http://localhost', key ?? 'missing', {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

export const STAFF_EMAIL_DOMAIN =
  ((env.VITE_STAFF_EMAIL_DOMAIN ?? env.V_STAFF_EMAIL_DOMAIN) as string | undefined) ?? 'staff.katpos.local';

/** Staff type a username; Supabase needs an email, so add the made-up domain. */
export function usernameToEmail(input: string): string {
  const v = input.trim().toLowerCase();
  return v.includes('@') ? v : `${v}@${STAFF_EMAIL_DOMAIN}`;
}

/** Call one of the server functions (admin-users, backups) as the signed-in user. */
export async function callFunction<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let message = error.message;
    const ctx = (error as { context?: Response }).context;
    if (ctx && typeof ctx.json === 'function') {
      try {
        const j = await ctx.json();
        if (j?.error) message = j.error;
      } catch {
        /* keep the generic message */
      }
    }
    throw new Error(message);
  }
  return data as T;
}
