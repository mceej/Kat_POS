import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { DateRangePicker, presetRange, type Preset } from '../components/DateRange';
import { Alert, Badge, Button, Card, EmptyState, Input, PageHeader, Spinner, Table, Td, Th } from '../components/ui';
import { useAuth } from '../lib/auth';
import { toAppError } from '../lib/errors';
import { dateTime, money, receiptNo } from '../lib/format';
import { supabase } from '../lib/supabase';
import { PAYMENT_LABELS, type Sale } from '../lib/types';

const PAGE = 50;

export default function Sales() {
  const { profile } = useAuth();
  const [preset, setPreset] = useState<Preset>('today');
  const [range, setRange] = useState(presetRange('today'));
  const [receipt, setReceipt] = useState('');
  const [page, setPage] = useState(0);
  const isCashier = profile?.role === 'cashier';

  const sales = useQuery({
    queryKey: ['sales', 'list', range, receipt, page],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase
        .from('sales')
        .select('id, receipt_no, business_date, created_at, total, refunded_total, status, payment_method, cashier:profiles!sales_cashier_id_fkey(full_name)', { count: 'exact' })
        .order('created_at', { ascending: false })
        .range(page * PAGE, page * PAGE + PAGE - 1);
      const n = parseInt(receipt.replace(/\D/g, ''), 10);
      if (receipt.trim() && Number.isFinite(n)) q = q.eq('receipt_no', n);
      else q = q.gte('business_date', range.from).lte('business_date', range.to);
      const { data, error, count } = await q;
      if (error) throw error;
      return { rows: data as unknown as Array<Sale & { cashier: { full_name: string } | null }>, count: count ?? 0 };
    },
  });

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Sales" description={isCashier ? 'Your sales. A manager can void or refund a sale.' : 'All sales. Open a sale to reprint, void or refund it.'} />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <DateRangePicker preset={preset} range={range} onChange={(p, r) => { setPreset(p); setRange(r); setPage(0); }} />
        <Input placeholder="Receipt number" inputMode="numeric" value={receipt} onChange={(e) => { setReceipt(e.target.value); setPage(0); }} className="w-44" aria-label="Find by receipt number" />
      </div>
      {sales.error && <Alert>{toAppError(sales.error).message}</Alert>}
      <Card>
        {sales.isPending ? <Spinner /> : sales.data?.rows.length === 0 ? <EmptyState title="No sales in this period" /> : (
          <Table>
            <thead className="bg-slate-50"><tr><Th>Receipt</Th><Th>Time</Th><Th>Cashier</Th><Th>Payment</Th><Th right>Total</Th><Th>Status</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {sales.data?.rows.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <Td><Link to={`/sales/${s.id}`} className="font-medium text-brand-700 hover:underline">#{receiptNo(s.receipt_no)}</Link></Td>
                  <Td className="whitespace-nowrap">{dateTime(s.created_at)}</Td>
                  <Td>{s.cashier?.full_name}</Td>
                  <Td>{PAYMENT_LABELS[s.payment_method]}</Td>
                  <Td right>{money(s.total)}</Td>
                  <Td>
                    {s.status === 'voided' ? <Badge tone="red">Voided</Badge>
                      : Number(s.refunded_total) >= Number(s.total) && Number(s.total) > 0 ? <Badge tone="amber">Refunded</Badge>
                      : Number(s.refunded_total) > 0 ? <Badge tone="amber">Part refunded</Badge>
                      : <Badge tone="green">Completed</Badge>}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {(sales.data?.count ?? 0) > PAGE && (
        <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
          <span>{page * PAGE + 1}–{Math.min((page + 1) * PAGE, sales.data!.count)} of {sales.data!.count}</span>
          <div className="flex gap-2">
            <Button size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button>
            <Button size="sm" disabled={(page + 1) * PAGE >= sales.data!.count} onClick={() => setPage((p) => p + 1)}>Next</Button>
          </div>
        </div>
      )}
    </div>
  );
}
