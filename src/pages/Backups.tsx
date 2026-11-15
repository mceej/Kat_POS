import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DatabaseBackup, Download, RotateCcw } from 'lucide-react';
import { Alert, Badge, Button, Card, ConfirmByTyping, Dialog, EmptyState, Field, Input, PageHeader, Spinner, Table, Td, Th, useToast } from '../components/ui';
import { useAuth } from '../lib/auth';
import { errorMessage } from '../lib/errors';
import { dateTime } from '../lib/format';
import { callFunction, supabase } from '../lib/supabase';

interface BackupEntry { name: string; at: string }
interface RunEntry { id: number; name: string; status: string; conclusion: string | null; created_at: string; html_url: string }

function ago(iso: string | undefined): number {
  return iso ? (Date.now() - Date.parse(iso)) / 3_600_000 : Infinity;
}

export default function Backups() {
  const { settings } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [restoring, setRestoring] = useState<BackupEntry | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ['backups'],
    queryFn: () => callFunction<{ backups: BackupEntry[]; runs: RunEntry[] }>('backups', { action: 'list' }),
    refetchInterval: (q) => (q.state.data?.runs.some((r) => r.status !== 'completed') ? 10_000 : false),
  });

  const last = settings.last_backup;
  const hours = ago(last?.at);

  async function runNow() {
    setBusy('run');
    try {
      await callFunction('backups', { action: 'run' });
      toast.show('Backup started. It takes a few minutes.');
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['backups'] }), 4000);
    } catch (e) {
      toast.show(errorMessage(e), 'red');
    } finally {
      setBusy(null);
    }
  }

  async function download(b: BackupEntry) {
    setBusy(b.name);
    try {
      const { data, error } = await supabase.functions.invoke('backups', { body: { action: 'download', name: b.name } });
      if (error) throw error;
      const blob = data instanceof Blob ? data : new Blob([data as BlobPart]);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `kat-pos-backup-${b.name}.tar.gz`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      toast.show(errorMessage(e), 'red');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Backup & Restore" description="A copy of the whole database is made every night and kept for 30 days."
        actions={<Button variant="primary" icon={<DatabaseBackup className="size-4" />} loading={busy === 'run'} onClick={() => void runNow()}>Back up now</Button>} />

      <div className="mb-4">
        {!last ? <Alert tone="amber">No backup has been recorded yet. Press “Back up now”, or check the backup setup in the README.</Alert>
          : hours > 48 ? <Alert>The last backup was {dateTime(last.at)}, more than two days ago. Check the backup job on GitHub.</Alert>
          : <Alert tone="green">Last backup: {dateTime(last.at)}.</Alert>}
      </div>
      <p className="mb-4 text-sm text-slate-600">Once a month, download a backup and keep it somewhere else too, for example Google Drive.</p>

      {list.error && <div className="mb-4"><Alert>Could not reach the backup store: {errorMessage(list.error)}</Alert></div>}

      {list.data && list.data.runs.length > 0 && (
        <Card className="mb-4">
          <h2 className="border-b border-slate-200 px-4 py-3 font-semibold">Recent backup and restore jobs</h2>
          <ul className="divide-y divide-slate-100 text-sm">
            {list.data.runs.slice(0, 5).map((r) => (
              <li key={r.id} className="flex justify-between px-4 py-2.5">
                <span>{r.name} · {dateTime(r.created_at)}</span>
                {r.status !== 'completed' ? <Badge tone="blue">Running…</Badge> : r.conclusion === 'success' ? <Badge tone="green">Done</Badge> : <Badge tone="red">Failed</Badge>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        {list.isPending ? <Spinner /> : !list.data?.backups.length ? <EmptyState title="No backups yet" /> : (
          <Table>
            <thead className="bg-slate-50"><tr><Th>Backup</Th><Th /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.backups.map((b) => (
                <tr key={b.name}>
                  <Td className="font-medium">{dateTime(b.at)}</Td>
                  <Td className="whitespace-nowrap text-right">
                    <Button size="sm" variant="ghost" icon={<Download className="size-4" />} loading={busy === b.name} onClick={() => void download(b)}>Download</Button>
                    <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => setRestoring(b)}>Restore</Button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {restoring && <RestoreDialog backup={restoring} onClose={() => setRestoring(null)} onStarted={() => { setRestoring(null); toast.show('Restore started. Ask everyone to stop selling for a few minutes.'); void qc.invalidateQueries({ queryKey: ['backups'] }); }} />}
      {toast.node}
    </div>
  );
}

function RestoreDialog({ backup, onClose, onStarted }: { backup: BackupEntry; onClose: () => void; onStarted: () => void }) {
  const [word, setWord] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const after = useQuery({
    queryKey: ['backups', 'after', backup.at],
    queryFn: async () => {
      const { count, error: err } = await supabase.from('sales').select('id', { count: 'exact', head: true }).gt('created_at', backup.at);
      if (err) throw err;
      return count ?? 0;
    },
  });

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await callFunction('backups', { action: 'restore', name: backup.name, confirm: word, password });
      onStarted();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title="Restore this backup?" footer={
      <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} disabled={word !== 'RESTORE' || !password} onClick={() => void submit()}>Restore</Button></>
    }>
      <div className="space-y-4 text-sm">
        <p>Products, stock, sales, refunds and settings go back to how they were at <strong>{dateTime(backup.at)}</strong>.</p>
        <Alert tone="amber">
          {after.data === undefined ? 'Counting the sales that would be removed…' : after.data === 0 ? 'No sales have been made since this backup.' : <><strong>{after.data} sales</strong> made after this backup will be removed.</>}
        </Alert>
        <p className="text-slate-600">A fresh backup is taken first, so this restore can itself be undone. Users and the audit log are not changed. Nobody should sell for the few minutes it takes; afterwards everyone reopens the app.</p>
        <p className="text-slate-600">For a single wrong edit, the audit log under Settings usually shows the old value, which is quicker to put back by hand.</p>
        <ConfirmByTyping word="RESTORE" value={word} onChange={setWord} />
        <Field label="Your password"><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></Field>
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}
