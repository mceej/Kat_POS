// admin-users: create staff accounts, change roles and access, set passwords.
// Administrators only. Needs the service key, which never leaves the server.
import { HttpError, json, requireAdmin, serve, serviceClient } from '../_shared/common.ts';

const STAFF_EMAIL_DOMAIN = Deno.env.get('STAFF_EMAIL_DOMAIN') ?? 'staff.katpos.local';
const ROLES = ['admin', 'manager', 'cashier'];
const FOREVER = '876000h'; // about 100 years: Supabase's way to block sign-in

function text(v: unknown, field: string, max: number): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new HttpError(400, `Enter a valid ${field}.`);
  return v.trim();
}

function password(v: unknown): string {
  if (typeof v !== 'string' || v.length < 8 || v.length > 72) throw new HttpError(400, 'The password must be 8 to 72 characters.');
  return v;
}

function dbError(e: { message?: string; hint?: string } | null): never {
  throw new HttpError(400, e?.message ?? 'The change was refused.');
}

serve(async (req) => {
  const { userId, asUser } = await requireAdmin(req);
  const body = await req.json().catch(() => ({}));

  switch (body.action) {
    case 'create': {
      const username = text(body.username, 'username', 32).toLowerCase();
      if (!/^[a-z0-9._-]{3,32}$/.test(username)) throw new HttpError(400, 'Usernames are 3–32 lowercase letters, numbers, dots, dashes or underscores.');
      const fullName = text(body.full_name, 'name', 120);
      const role = ROLES.includes(body.role) ? body.role : 'cashier';
      const { data: taken } = await serviceClient.from('profiles').select('id').eq('username', username).maybeSingle();
      if (taken) throw new HttpError(409, 'That username is already taken.');

      const { data, error } = await serviceClient.auth.admin.createUser({
        email: `${username}@${STAFF_EMAIL_DOMAIN}`,
        password: password(body.password),
        email_confirm: true,
        user_metadata: { username, full_name: fullName },
      });
      if (error || !data.user) {
        throw new HttpError(400, /already been registered/i.test(error?.message ?? '') ? 'That username is already taken.' : error?.message ?? 'Could not create the account.');
      }
      // The database gave the new account an inactive profile; now set it up as the admin.
      const { error: saveError } = await asUser.rpc('admin_save_profile', { p_id: data.user.id, p_full_name: fullName, p_role: role, p_is_active: true });
      if (saveError) dbError(saveError);
      await serviceClient.from('audit_log').insert({ user_id: userId, action: 'create_user', table_name: 'profiles', record_id: data.user.id, new_values: { username, full_name: fullName, role } });
      return json({ id: data.user.id });
    }

    case 'update': {
      const id = text(body.id, 'user', 64);
      const active = body.is_active === true;
      // The database function enforces "not yourself" and "always one active administrator".
      const { error } = await asUser.rpc('admin_save_profile', { p_id: id, p_full_name: text(body.full_name, 'name', 120), p_role: body.role, p_is_active: active });
      if (error) dbError(error);
      // Block or allow sign-in to match. An inactive profile already has no access to any data.
      const { error: banError } = await serviceClient.auth.admin.updateUserById(id, { ban_duration: active ? 'none' : FOREVER });
      if (banError) throw new HttpError(500, `Saved, but sign-in could not be ${active ? 'allowed' : 'blocked'}: ${banError.message}`);
      return json({ ok: true });
    }

    case 'set_password': {
      const id = text(body.id, 'user', 64);
      const { error } = await serviceClient.auth.admin.updateUserById(id, { password: password(body.password) });
      if (error) throw new HttpError(400, error.message);
      await serviceClient.from('audit_log').insert({ user_id: userId, action: 'set_password', table_name: 'profiles', record_id: id });
      return json({ ok: true });
    }

    default:
      throw new HttpError(400, 'Unknown action.');
  }
});
