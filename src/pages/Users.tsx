import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus } from 'lucide-react';
import { Alert, Badge, Button, Card, Dialog, Field, Input, PageHeader, Select, Spinner, Table, Td, Th, useToast } from '../components/ui';
import { useAuth } from '../lib/auth';
import { errorMessage, toAppError } from '../lib/errors';
import { dateOnly } from '../lib/format';
import { callFunction, supabase } from '../lib/supabase';
import { ROLE_LABELS, type Profile, type Role } from '../lib/types';

export default function Users() {
  const { profile: me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<Profile | 'new' | null>(null);
  const [resetting, setResetting] = useState<Profile | null>(null);

  const users = useQuery({
    queryKey: ['users'],
    queryFn: async () => {
      const { data, error } = await supabase.from('profiles').select('*').order('is_active', { ascending: false }).order('full_name');
      if (error) throw error;
      return data as Profile[];
    },
  });

  const done = (text: string) => {
    setEditing(null);
    setResetting(null);
    toast.show(text);
    void qc.invalidateQueries({ queryKey: ['users'] });
  };

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Users" description="One account per person. Deactivate someone the day they leave; their history is kept."
        actions={<Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add user</Button>} />
      {users.error && <Alert>{toAppError(users.error).message}</Alert>}
      <Card>
        {users.isPending ? <Spinner /> : (
          <Table>
            <thead className="bg-slate-50"><tr><Th>Name</Th><Th>Username</Th><Th>Role</Th><Th>Status</Th><Th>Added</Th><Th /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {users.data?.map((u) => (
                <tr key={u.id}>
                  <Td className="font-medium">{u.full_name}{u.id === me?.id && <span className="ml-2 text-xs text-slate-500">(you)</span>}</Td>
                  <Td className="text-slate-600">{u.username}</Td>
                  <Td>{ROLE_LABELS[u.role]}</Td>
                  <Td>{u.is_active ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                  <Td className="text-slate-600">{dateOnly(u.created_at)}</Td>
                  <Td className="whitespace-nowrap text-right">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(u)}>Edit</Button>
                    <Button size="sm" variant="ghost" icon={<KeyRound className="size-4" />} onClick={() => setResetting(u)}>Password</Button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {editing && <UserDialog user={editing === 'new' ? null : editing} isSelf={editing !== 'new' && editing.id === me?.id} onClose={() => setEditing(null)} onDone={done} />}
      {resetting && <PasswordDialog user={resetting} onClose={() => setResetting(null)} onDone={done} />}
      {toast.node}
    </div>
  );
}

function UserDialog({ user, isSelf, onClose, onDone }: { user: Profile | null; isSelf: boolean; onClose: () => void; onDone: (t: string) => void }) {
  const [fullName, setFullName] = useState(user?.full_name ?? '');
  const [username, setUsername] = useState(user?.username ?? '');
  const [role, setRole] = useState<Role>(user?.role ?? 'cashier');
  const [active, setActive] = useState(user?.is_active ?? true);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const usernameOk = /^[a-z0-9._-]{3,32}$/.test(username);
  const valid = fullName.trim().length > 0 && (user || (usernameOk && password.length >= 8));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      if (user) {
        await callFunction('admin-users', { action: 'update', id: user.id, full_name: fullName.trim(), role, is_active: active });
        onDone(`${fullName.trim()} was updated.`);
      } else {
        await callFunction('admin-users', { action: 'create', username, full_name: fullName.trim(), role, password });
        onDone(`${fullName.trim()} can now sign in as “${username}”.`);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={user ? `Edit ${user.full_name}` : 'Add user'} footer={
      <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!valid} onClick={() => void submit()}>Save</Button></>
    }>
      <div className="space-y-4">
        <Field label="Full name"><Input value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={120} autoFocus /></Field>
        {user ? (
          <Field label="Username" hint="Usernames cannot be changed."><Input value={username} disabled /></Field>
        ) : (
          <Field label="Username" hint="3–32 characters: lowercase letters, numbers, dot, dash or underscore." error={username && !usernameOk ? 'That username is not allowed.' : null}>
            <Input value={username} onChange={(e) => setUsername(e.target.value.toLowerCase().trim())} autoCapitalize="none" autoComplete="off" />
          </Field>
        )}
        <Field label="Role" hint={isSelf ? 'You cannot change your own role.' : undefined}>
          <Select value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={isSelf}>
            <option value="cashier">Cashier: sells and sees their own sales</option>
            <option value="manager">Manager: also products, stock, refunds and reports</option>
            <option value="admin">Administrator: everything, including users and backups</option>
          </Select>
        </Field>
        {user && (
          <Field label="Access" hint={isSelf ? 'You cannot deactivate yourself.' : 'Deactivating signs the person out of every device.'}>
            <Select value={active ? 'active' : 'inactive'} onChange={(e) => setActive(e.target.value === 'active')} disabled={isSelf}>
              <option value="active">Active</option>
              <option value="inactive">Inactive (no access)</option>
            </Select>
          </Field>
        )}
        {!user && (
          <Field label="Starting password" hint="At least 8 characters. Give it to the person privately." error={password && password.length < 8 ? 'Too short.' : null}>
            <Input type="text" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </Field>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}

function PasswordDialog({ user, onClose, onDone }: { user: Profile; onClose: () => void; onDone: (t: string) => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await callFunction('admin-users', { action: 'set_password', id: user.id, password });
      onDone(`The password for ${user.full_name} was changed.`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={`New password for ${user.full_name}`} footer={
      <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={password.length < 8} onClick={() => void submit()}>Set password</Button></>
    }>
      <div className="space-y-4">
        <Field label="New password" hint="At least 8 characters."><Input type="text" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus /></Field>
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}
