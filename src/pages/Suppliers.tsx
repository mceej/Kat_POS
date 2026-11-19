import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowLeft, Plus } from 'lucide-react';
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Spinner, Table, Td, Textarea, Th } from '../components/ui';
import { toAppError } from '../lib/errors';
import { supabase } from '../lib/supabase';
import type { Supplier } from '../lib/types';

export function useSuppliers() {
  return useQuery({
    queryKey: ['suppliers'],
    queryFn: async () => {
      const { data, error } = await supabase.from('suppliers').select('*').order('is_active', { ascending: false }).order('name');
      if (error) throw error;
      return data as Supplier[];
    },
  });
}

export default function Suppliers() {
  const suppliers = useSuppliers();
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);

  return (
    <div className="mx-auto max-w-4xl">
      <Link to="/purchases" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ArrowLeft className="size-4" /> Purchases</Link>
      <PageHeader title="Suppliers" description="Who you buy from. Pick them when recording a purchase."
        actions={<Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add supplier</Button>} />
      {suppliers.error && <Alert>{toAppError(suppliers.error).message}</Alert>}
      <Card>
        {suppliers.isPending ? <Spinner /> : suppliers.data?.length === 0 ? <EmptyState title="No suppliers yet">Add the shops and distributors you buy from.</EmptyState> : (
          <Table>
            <thead className="bg-slate-50"><tr><Th>Name</Th><Th>Phone</Th><Th>Notes</Th><Th>Status</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {suppliers.data?.map((s) => (
                <tr key={s.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setEditing(s)}>
                  <Td className="font-medium">{s.name}</Td>
                  <Td className="text-slate-600">{s.phone || '—'}</Td>
                  <Td className="max-w-xs truncate text-slate-600">{s.notes || '—'}</Td>
                  <Td>{s.is_active ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {editing && <SupplierDialog supplier={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => setEditing(null)} />}
    </div>
  );
}

/** Add or edit a supplier. Also used from the New purchase page. */
export function SupplierDialog({ supplier, onClose, onSaved }: { supplier: Supplier | null; onClose: () => void; onSaved: (s: Supplier) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(supplier?.name ?? '');
  const [phone, setPhone] = useState(supplier?.phone ?? '');
  const [notes, setNotes] = useState(supplier?.notes ?? '');
  const [active, setActive] = useState(supplier?.is_active ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    const row = { name: name.trim(), phone: phone.trim(), notes: notes.trim(), is_active: active };
    const res = supplier
      ? await supabase.from('suppliers').update(row).eq('id', supplier.id).select().single()
      : await supabase.from('suppliers').insert(row).select().single();
    setBusy(false);
    if (res.error) {
      setError(res.error.code === '23505' ? 'A supplier with that name already exists.' : toAppError(res.error).message);
      return;
    }
    void qc.invalidateQueries({ queryKey: ['suppliers'] });
    onSaved(res.data as Supplier);
  }

  return (
    <Dialog open onClose={onClose} title={supplier ? 'Edit supplier' : 'Add supplier'} footer={
      <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void save()}>Save</Button></>
    }>
      <div className="space-y-4">
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus /></Field>
        <Field label="Phone (optional)"><Input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} inputMode="tel" /></Field>
        <Field label="Notes (optional)" hint="For example delivery days or the sales agent's name."><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></Field>
        {supplier && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-5 rounded" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active (shown when recording purchases)
          </label>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}
