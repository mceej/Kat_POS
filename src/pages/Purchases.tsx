import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Plus, Store } from 'lucide-react';
import { DateRangePicker, presetRange, type Preset } from '../components/DateRange';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Select, Spinner, Table, Td, Th } from '../components/ui';
import { toAppError } from '../lib/errors';
import { dateOnly, money, receiptNo } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { Purchase } from '../lib/types';
import { useSuppliers } from './Suppliers';

type Row = Purchase & { supplier: { name: string } | null; creator: { full_name: string } | null; purchase_items: Array<{ count: number }> };

export default function Purchases() {
  const suppliers = useSuppliers();
  const [preset, setPreset] = useState<Preset>('month');
  const [range, setRange] = useState(presetRange('month'));
  const [supplier, setSupplier] = useState('');

  const list = useQuery({
    queryKey: ['purchases', 'list', range, supplier],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase
        .from('purchases')
        .select('*, supplier:suppliers(name), creator:profiles!purchases_created_by_fkey(full_name), purchase_items(count)')
        .gte('purchase_date', range.from).lte('purchase_date', range.to)
        .order('purchase_date', { ascending: false }).order('purchase_no', { ascending: false })
        .limit(500);
      if (supplier === 'none') q = q.is('supplier_id', null);
      else if (supplier) q = q.eq('supplier_id', supplier);
      const { data, error } = await q;
      if (error) throw error;
      return data as unknown as Row[];
    },
  });

  const rows = list.data ?? [];
  const spent = rows.filter((r) => r.status === 'completed').reduce((s, r) => s + Number(r.total_cost), 0);

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Purchases" description="Stock you bought to sell. Each purchase adds stock and updates what products cost."
        actions={<>
          <Link to="/purchases/suppliers"><Button icon={<Store className="size-4" />}>Suppliers</Button></Link>
          <Link to="/purchases/new"><Button variant="primary" icon={<Plus className="size-4" />}>New purchase</Button></Link>
        </>} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <DateRangePicker preset={preset} range={range} onChange={(p, r) => { setPreset(p); setRange(r); }} />
        <Select value={supplier} onChange={(e) => setSupplier(e.target.value)} className="w-56" aria-label="Supplier">
          <option value="">All suppliers</option>
          <option value="none">No supplier</option>
          {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <p className="ml-auto text-sm text-slate-600">Spent in this period: <strong className="tabular-nums text-slate-900">{money(spent)}</strong></p>
      </div>
      {list.error && <Alert>{toAppError(list.error).message}</Alert>}
      <Card>
        {list.isPending ? <Spinner /> : rows.length === 0 ? (
          <EmptyState title="No purchases in this period">Press “New purchase” when stock arrives.</EmptyState>
        ) : (
          <Table>
            <thead className="bg-slate-50"><tr><Th>Purchase</Th><Th>Date</Th><Th>Supplier</Th><Th>Invoice</Th><Th right>Lines</Th><Th right>Total cost</Th><Th>Status</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <Td><Link to={`/purchases/${p.id}`} className="font-medium text-brand-700 hover:underline">#{receiptNo(p.purchase_no)}</Link></Td>
                  <Td className="whitespace-nowrap">{dateOnly(p.purchase_date)}</Td>
                  <Td>{p.supplier?.name ?? <span className="text-slate-400">—</span>}</Td>
                  <Td className="text-slate-600">{p.supplier_ref ?? '—'}</Td>
                  <Td right>{p.purchase_items?.[0]?.count ?? 0}</Td>
                  <Td right>{money(p.total_cost)}</Td>
                  <Td>{p.status === 'voided' ? <Badge tone="red">Voided</Badge> : <Badge tone="green">Received</Badge>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
