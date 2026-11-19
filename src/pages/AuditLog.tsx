import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import { DateRangePicker, presetRange, type Preset } from '../components/DateRange';
import { Alert, Button, Card, EmptyState, PageHeader, Select, Spinner, Table, Td, Th } from '../components/ui';
import { toAppError } from '../lib/errors';
import { addDays, dateTime } from '../lib/format';
import { supabase } from '../lib/supabase';

interface Entry {
  id: number;
  created_at: string;
  action: string;
  table_name: string | null;
  record_id: string | null;
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  user: { full_name: string } | null;
}

const ACTIONS: Record<string, string> = {
  insert: 'Created', update: 'Changed', delete: 'Deleted', void_sale: 'Voided a sale', refund_sale: 'Refund',
  stock_receive: 'Stock in', stock_adjust: 'Stock correction', stock_count: 'Stock count',
  delete_product: 'Deleted a product', record_purchase: 'Recorded a purchase', void_purchase: 'Voided a purchase', set_cost: 'Set a cost price', create_user: 'Created a user', set_password: 'Changed a password', backup_restore: 'Restored a backup',
};
const TABLES: Record<string, string> = { products: 'product', categories: 'category', settings: 'setting', profiles: 'user', branches: 'store', suppliers: 'supplier' };
const SKIP = new Set(['updated_at', 'created_at', 'id', 'updated_by']);

function describe(e: Entry): string {
  const name = (e.new_values?.name ?? e.old_values?.name ?? e.new_values?.full_name ?? e.old_values?.full_name ?? '') as string;
  if (e.action === 'update' && e.old_values && e.new_values) {
    const changes = Object.keys(e.new_values)
      .filter((k) => !SKIP.has(k) && JSON.stringify(e.old_values![k]) !== JSON.stringify(e.new_values![k]))
      .map((k) => `${k}: ${JSON.stringify(e.old_values![k])} → ${JSON.stringify(e.new_values![k])}`);
    const what = e.table_name === 'settings' ? e.record_id : name;
    return `${what ? what + ': ' : ''}${changes.join('; ')}`;
  }
  if (e.action === 'insert') return `${TABLES[e.table_name ?? ''] ?? e.table_name} ${name || e.record_id}`;
  const nv = e.new_values ?? {};
  return Object.entries(nv).filter(([k]) => k !== 'items').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');
}

export default function AuditLog() {
  const [preset, setPreset] = useState<Preset>('last7');
  const [range, setRange] = useState(presetRange('last7'));
  const [action, setAction] = useState('');
  const [limit, setLimit] = useState(200);

  const log = useQuery({
    queryKey: ['audit', range, action, limit],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase.from('audit_log').select('*, user:profiles(full_name)')
        .gte('created_at', `${addDays(range.from, -1)}T00:00:00Z`).lt('created_at', `${addDays(range.to, 2)}T00:00:00Z`)
        .order('created_at', { ascending: false }).limit(limit);
      if (action) q = q.eq('action', action);
      const { data, error } = await q;
      if (error) throw error;
      return data as unknown as Entry[];
    },
  });

  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/settings" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ArrowLeft className="size-4" /> Settings</Link>
      <PageHeader title="Audit log" description="Who changed what. Entries cannot be edited or deleted." />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <DateRangePicker preset={preset} range={range} onChange={(p, r) => { setPreset(p); setRange(r); }} />
        <Select value={action} onChange={(e) => setAction(e.target.value)} className="w-52" aria-label="Action">
          <option value="">All actions</option>
          {Object.entries(ACTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </div>
      {log.error && <Alert>{toAppError(log.error).message}</Alert>}
      <Card>
        {log.isPending ? <Spinner /> : log.data?.length === 0 ? <EmptyState title="Nothing recorded in this period" /> : (
          <Table>
            <thead className="bg-slate-50"><tr><Th>When</Th><Th>Who</Th><Th>Action</Th><Th>Details</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {log.data?.map((e) => (
                <tr key={e.id} className="align-top">
                  <Td className="whitespace-nowrap">{dateTime(e.created_at)}</Td>
                  <Td>{e.user?.full_name ?? 'System'}</Td>
                  <Td className="whitespace-nowrap">{ACTIONS[e.action] ?? e.action}{e.table_name && ['insert', 'update', 'delete'].includes(e.action) ? ` ${TABLES[e.table_name] ?? e.table_name}` : ''}</Td>
                  <Td className="max-w-xl break-words text-slate-600">{describe(e)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {log.data && log.data.length >= limit && <div className="mt-3 text-center"><Button onClick={() => setLimit((l) => l + 200)}>Show more</Button></div>}
    </div>
  );
}
