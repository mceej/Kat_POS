// backups: list, start, download and restore backups. Administrators only.
// The backups themselves are made by GitHub Actions (.github/workflows) and
// stored in a separate private GitHub repository.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders, HttpError, json, requireAdmin, serve, serviceClient } from '../_shared/common.ts';

const TOKEN = Deno.env.get('GITHUB_TOKEN');           // fine-grained token: Contents read on the backup repo, Actions read/write on the code repo
const CODE_REPO = Deno.env.get('GITHUB_CODE_REPO');   // e.g. "owner/kat-pos"
const BACKUP_REPO = Deno.env.get('GITHUB_BACKUP_REPO'); // e.g. "owner/kat-pos-backups"
const BRANCH = Deno.env.get('GITHUB_BRANCH') ?? 'main';
const NAME = /^\d{4}-\d{2}-\d{2}_\d{6}Z$/; // e.g. 2026-11-15_130000Z

async function github(path: string, init: RequestInit = {}): Promise<Response> {
  if (!TOKEN || !CODE_REPO || !BACKUP_REPO) throw new HttpError(500, 'Backups are not set up yet: GITHUB_TOKEN, GITHUB_CODE_REPO and GITHUB_BACKUP_REPO are missing.');
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'kat-pos', ...(init.headers ?? {}) },
  });
  if (!res.ok && res.status !== 404) {
    console.error('GitHub', path, res.status, await res.text());
    throw new HttpError(502, `GitHub refused the request (${res.status}). Check the token and repository names.`);
  }
  return res;
}

function nameToIso(name: string): string {
  // 2026-11-15_130000Z -> 2026-11-15T13:00:00Z
  return `${name.slice(0, 10)}T${name.slice(11, 13)}:${name.slice(13, 15)}:${name.slice(15, 17)}Z`;
}

async function dispatch(workflow: string, inputs: Record<string, string>) {
  await github(`/repos/${CODE_REPO}/actions/workflows/${workflow}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: BRANCH, inputs }) });
}

serve(async (req) => {
  const { userId, email } = await requireAdmin(req);
  const body = await req.json().catch(() => ({}));

  switch (body.action) {
    case 'list': {
      const [contents, runs] = await Promise.all([
        github(`/repos/${BACKUP_REPO}/contents/backups?ref=${BRANCH}`),
        github(`/repos/${CODE_REPO}/actions/runs?per_page=10&event=workflow_dispatch`),
      ]);
      const items = contents.status === 404 ? [] : ((await contents.json()) as Array<{ name: string; type: string }>);
      const backups = items.filter((i) => i.type === 'dir' && NAME.test(i.name)).map((i) => ({ name: i.name, at: nameToIso(i.name) })).sort((a, b) => b.name.localeCompare(a.name));
      const runList = runs.status === 404 ? [] : (((await runs.json()) as { workflow_runs: Array<Record<string, unknown>> }).workflow_runs ?? []);
      return json({
        backups,
        runs: runList.map((r) => ({ id: r.id, name: r.name, status: r.status, conclusion: r.conclusion, created_at: r.created_at, html_url: r.html_url })),
      });
    }

    case 'run': {
      await dispatch('backup.yml', { reason: 'manual', requested_by: userId });
      return json({ ok: true });
    }

    case 'download': {
      if (typeof body.name !== 'string' || !NAME.test(body.name)) throw new HttpError(400, 'Unknown backup.');
      const res = await github(`/repos/${BACKUP_REPO}/contents/backups/${body.name}/full-backup.tar.gz?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw' } });
      if (res.status === 404) throw new HttpError(404, 'That backup file was not found.');
      return new Response(res.body, { headers: { ...corsHeaders, 'Content-Type': 'application/octet-stream' } });
    }

    case 'restore': {
      if (typeof body.name !== 'string' || !NAME.test(body.name)) throw new HttpError(400, 'Unknown backup.');
      if (body.confirm !== 'RESTORE') throw new HttpError(400, 'Type RESTORE to confirm.');
      // Ask for the password again, so an unattended signed-in screen cannot restore.
      const check = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false } });
      const { error } = await check.auth.signInWithPassword({ email, password: String(body.password ?? '') });
      if (error) throw new HttpError(403, 'That password is not correct.');
      await check.auth.signOut({ scope: 'local' }); // ends only this check's session, not the admin's
      await serviceClient.from('audit_log').insert({ user_id: userId, action: 'backup_restore', table_name: 'backups', record_id: body.name, new_values: { status: 'requested' } });
      await dispatch('restore.yml', { backup: body.name, requested_by: userId });
      return json({ ok: true });
    }

    default:
      throw new HttpError(400, 'Unknown action.');
  }
});
