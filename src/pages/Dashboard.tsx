import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Alert, Card, EmptyState, PageHeader, Stat } from '../components/ui';
import { useAuth } from '../lib/auth';
import { toAppError } from '../lib/errors';
import { addDays, dateOnly, money, storeToday, timeOnly } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { Sale, StockRow } from '../lib/types';

interface SalesRow {
  period_start: string;
  net: number;
  transactions: number;
  average_sale: number;
}

export default function Dashboard() {
  const { profile } = useAuth();
  const today = storeToday();

  const week = useQuery({
    queryKey: ['dashboard', 'sales', today],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('report_sales', { p_from: addDays(today, -6), p_to: today, p_period: 'day' });
      if (error) throw error;
      return data as SalesRow[];
    },
    refetchInterval: 60_000,
  });

  const low = useQuery({
    queryKey: ['dashboard', 'low-stock'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('stock_report').select('*').eq('branch_id', profile!.branch_id).eq('is_active', true).eq('is_low', true).order('quantity').limit(8);
      if (error) throw error;
      return data as StockRow[];
    },
  });

  const lowCount = useQuery({
    queryKey: ['dashboard', 'low-count'],
    queryFn: async () => {
      const { count, error } = await supabase
        .from('stock_report').select('product_id', { count: 'exact', head: true }).eq('branch_id', profile!.branch_id).eq('is_active', true).eq('is_low', true);
      if (error) throw error;
      return count ?? 0;
    },
  });

  const recent = useQuery({
    queryKey: ['sales', 'recent'],
    queryFn: async () => {
      const { data, error } = await supabase.from('sales').select('id, receipt_no, total, status, created_at, payment_method').order('created_at', { ascending: false }).limit(6);
      if (error) throw error;
      return data as Sale[];
    },
    refetchInterval: 60_000,
  });

  const profit = useQuery({
    queryKey: ['dashboard', 'profit', today],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('report_profit', { p_from: today, p_to: today, p_period: 'day' });
      if (error) throw error;
      return (data as Array<{ gross_profit: number; margin_percent: number | null; sales_without_cost: number }>)[0];
    },
    refetchInterval: 60_000,
  });

  const t = week.data?.[week.data.length - 1];
  const chart = (week.data ?? []).map((r) => ({ day: dateOnly(r.period_start).replace(/,? \d{4}$/, ''), net: Number(r.net) }));

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Dashboard" description={`Today, ${dateOnly(today)}`} />
      {week.error && <Alert>{toAppError(week.error).message}</Alert>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Net sales today" value={t ? money(t.net) : '—'} />
        <Stat label="Sales today" value={t ? t.transactions : '—'} />
        <Stat label="Average sale" value={t ? money(t.average_sale) : '—'} />
        <Stat label="Gross profit today" value={profit.data ? money(profit.data.gross_profit) : '—'}
          hint={profit.data?.margin_percent != null ? `Margin ${Number(profit.data.margin_percent).toFixed(1)}%${Number(profit.data.sales_without_cost) ? ' · some items have no cost' : ''}` : Number(profit.data?.sales_without_cost) ? 'Items sold have no cost yet' : undefined} />
        <Stat label="Low-stock items" value={lowCount.data ?? '—'} hint={<Link to="/inventory?low=1" className="text-brand-700 hover:underline">View stock</Link>} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="p-4 lg:col-span-2">
          <h2 className="mb-3 font-semibold">Net sales, last 7 days</h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ left: 8, right: 8 }}>
                <CartesianGrid vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="day" tickLine={false} axisLine={false} fontSize={12} />
                <YAxis tickLine={false} axisLine={false} fontSize={12} width={70} tickFormatter={(v: number) => money(v).replace(/\.00$/, '')} />
                <Tooltip formatter={(v) => [money(Number(v)), 'Net sales']} cursor={{ fill: '#f1f5f9' }} />
                <Bar dataKey="net" fill="#1d4ed8" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card>
          <h2 className="border-b border-slate-200 px-4 py-3 font-semibold">Low stock</h2>
          {low.data?.length === 0 && <EmptyState title="Nothing is running low" />}
          <ul className="divide-y divide-slate-100">
            {low.data?.map((p) => (
              <li key={p.product_id} className="flex justify-between px-4 py-2.5 text-sm">
                <span className="truncate">{p.name}</span>
                <span className={p.quantity === 0 ? 'font-medium text-red-600' : 'font-medium text-amber-700'}>{p.quantity} left</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card className="mt-4">
        <h2 className="border-b border-slate-200 px-4 py-3 font-semibold">Latest sales</h2>
        {recent.data?.length === 0 && <EmptyState title="No sales yet" />}
        <ul className="divide-y divide-slate-100">
          {recent.data?.map((s) => (
            <li key={s.id}>
              <Link to={`/sales/${s.id}`} className="flex justify-between px-4 py-2.5 text-sm hover:bg-slate-50">
                <span>#{String(s.receipt_no).padStart(6, '0')} · {timeOnly(s.created_at)}{s.status === 'voided' && <span className="ml-2 text-red-600">Voided</span>}</span>
                <span className="tabular-nums">{money(s.total)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
