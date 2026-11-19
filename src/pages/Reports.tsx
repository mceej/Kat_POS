import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { DateRangePicker, presetRange, type Preset, type Range } from '../components/DateRange';
import { Alert, Button, Card, EmptyState, PageHeader, Spinner, Stat, Table, Td, Th, cx } from '../components/ui';
import { useAuth } from '../lib/auth';
import { toAppError } from '../lib/errors';
import { addDays, amount, dateOnly, dateTime, money, receiptNo } from '../lib/format';
import { exportRows, type ExportColumn, type ExportFormat } from '../lib/export';
import { supabase } from '../lib/supabase';
import { PAYMENT_LABELS, type PaymentMethod } from '../lib/types';

type Tab = 'daily' | 'weekly' | 'monthly' | 'profit' | 'products' | 'payments' | 'adjustments' | 'purchases';
const TABS: Record<Tab, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', profit: 'Profit', products: 'Products', payments: 'Payment methods', adjustments: 'Discounts & refunds', purchases: 'Purchases' };
const DEFAULT_PRESET: Record<Tab, Preset> = { daily: 'last7', weekly: 'last30', monthly: 'year', profit: 'month', products: 'month', payments: 'month', adjustments: 'month', purchases: 'month' };

interface SalesRow { period_start: string; gross: number; discounts: number; refunds: number; net: number; transactions: number; items_sold: number; average_sale: number; voided: number }
interface ProductRow { product_id: string; sku: string; name: string; category_name: string | null; is_active: boolean; quantity_sold: number; quantity_refunded: number; gross: number; net: number; cost_of_goods: number | null; gross_profit: number | null; margin_percent: number | null }
interface ProfitRow { period_start: string; net_sales: number; costed_sales: number; cost_of_goods: number; gross_profit: number; margin_percent: number | null; sales_without_cost: number }
interface PurchaseSumRow { supplier_id: string | null; supplier_name: string; purchases: number; units: number; total_cost: number }
interface PaymentRow { payment_method: PaymentMethod; transactions: number; sales: number; refunds: number; net: number }
interface AdjustmentRow { kind: 'discount' | 'void' | 'refund'; occurred_at: string; business_date: string; receipt_no: number; sale_id: string; amount: number; cashier_name: string; done_by_name: string | null; reason: string | null }

const n = (v: unknown) => Number(v ?? 0);
const sum = <T,>(rows: T[], f: (r: T) => unknown) => Math.round(rows.reduce((s, r) => s + n(f(r)), 0) * 100) / 100;

function useReport<T>(fn: string, args: Record<string, unknown>, enabled = true) {
  return useQuery({
    queryKey: ['report', fn, args],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await supabase.rpc(fn, args);
      if (error) throw error;
      return data as T[];
    },
  });
}

function ExportButtons({ onExport }: { onExport: (f: ExportFormat) => void }) {
  return (
    <div className="flex gap-2">
      {(['xlsx', 'csv', 'pdf'] as const).map((f) => <Button key={f} size="sm" onClick={() => onExport(f)}>{f === 'xlsx' ? 'Excel' : f.toUpperCase()}</Button>)}
    </div>
  );
}

export default function Reports() {
  const [tab, setTab] = useState<Tab>('daily');
  const [preset, setPreset] = useState<Preset>(DEFAULT_PRESET.daily);
  const [range, setRange] = useState<Range>(presetRange(DEFAULT_PRESET.daily));

  function switchTab(t: Tab) {
    setTab(t);
    setPreset(DEFAULT_PRESET[t]);
    setRange(presetRange(DEFAULT_PRESET[t]));
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Reports" description={<>Net sales = sales − discounts − refunds. Voided sales are not counted. Stock reports are under <Link className="text-brand-700 hover:underline" to="/inventory">Inventory</Link>.</> } />
      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-200" role="tablist">
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => switchTab(t)}
            className={cx('-mb-px shrink-0 border-b-2 px-4 py-2.5 text-sm font-medium', tab === t ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-600 hover:text-slate-900')}>
            {TABS[t]}
          </button>
        ))}
      </div>
      <div className="mb-4"><DateRangePicker preset={preset} range={range} onChange={(p, r) => { setPreset(p); setRange(r); }} /></div>
      {(tab === 'daily' || tab === 'weekly' || tab === 'monthly') && <SalesReport period={tab === 'daily' ? 'day' : tab === 'weekly' ? 'week' : 'month'} range={range} />}
      {tab === 'products' && <ProductsReport range={range} />}
      {tab === 'payments' && <PaymentsReport range={range} />}
      {tab === 'adjustments' && <AdjustmentsReport range={range} />}
      {tab === 'profit' && <ProfitReport range={range} />}
      {tab === 'purchases' && <PurchasesReport range={range} />}
    </div>
  );
}

function shiftRange(r: Range): Range {
  // The same length of time immediately before the chosen range.
  const days = Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000) + 1;
  return { from: addDays(r.from, -days), to: addDays(r.from, -1) };
}

function change(now: number, before: number): string | undefined {
  if (!before) return undefined;
  const pct = ((now - before) / Math.abs(before)) * 100;
  return `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(1)}% vs previous period`;
}

function SalesReport({ period, range }: { period: 'day' | 'week' | 'month'; range: Range }) {
  const { settings } = useAuth();
  const current = useReport<SalesRow>('report_sales', { p_from: range.from, p_to: range.to, p_period: period });
  const prevRange = shiftRange(range);
  const previous = useReport<SalesRow>('report_sales', { p_from: prevRange.from, p_to: prevRange.to, p_period: 'day' });
  const rows = current.data ?? [];
  const prev = previous.data ?? [];
  const label = (d: string) => (period === 'month' ? new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }) : period === 'week' ? `Week of ${dateOnly(d)}` : dateOnly(d));

  const totals = {
    gross: sum(rows, (r) => r.gross), discounts: sum(rows, (r) => r.discounts), refunds: sum(rows, (r) => r.refunds), net: sum(rows, (r) => r.net),
    transactions: sum(rows, (r) => r.transactions), items: sum(rows, (r) => r.items_sold), voided: sum(rows, (r) => r.voided),
  };
  const prevNet = sum(prev, (r) => r.net);
  const prevTx = sum(prev, (r) => r.transactions);

  const columns: ExportColumn<SalesRow>[] = [
    { header: period === 'day' ? 'Date' : period === 'week' ? 'Week starting' : 'Month', value: (r) => (period === 'month' ? r.period_start.slice(0, 7) : r.period_start) },
    { header: 'Sales', value: (r) => n(r.gross), numeric: true },
    { header: 'Discounts', value: (r) => n(r.discounts), numeric: true },
    { header: 'Refunds', value: (r) => n(r.refunds), numeric: true },
    { header: 'Net sales', value: (r) => n(r.net), numeric: true },
    { header: 'Transactions', value: (r) => n(r.transactions) },
    { header: 'Items sold', value: (r) => n(r.items_sold) },
    { header: 'Average sale', value: (r) => n(r.average_sale), numeric: true },
    { header: 'Voided', value: (r) => n(r.voided) },
  ];

  if (current.isPending) return <Spinner />;
  if (current.error) return <Alert>{toAppError(current.error).message}</Alert>;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Net sales" value={money(totals.net)} hint={change(totals.net, prevNet)} />
        <Stat label="Transactions" value={totals.transactions} hint={change(totals.transactions, prevTx)} />
        <Stat label="Average sale" value={money(totals.transactions ? totals.net / totals.transactions : 0)} />
        <Stat label="Items sold" value={totals.items} hint={`Discounts ${money(totals.discounts)} · Refunds ${money(totals.refunds)}`} />
      </div>
      <Card className="p-4">
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows.map((r) => ({ label: label(r.period_start).replace(/,? \d{4}$/, ''), net: n(r.net) }))}>
              <CartesianGrid vertical={false} stroke="#e2e8f0" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} />
              <YAxis tickLine={false} axisLine={false} fontSize={12} width={70} tickFormatter={(v: number) => money(v).replace(/\.00$/, '')} />
              <Tooltip formatter={(v) => [money(Number(v)), 'Net sales']} cursor={{ fill: '#f1f5f9' }} />
              <Bar dataKey="net" fill="#1d4ed8" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>
      <Card>
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h2 className="font-semibold">{period === 'day' ? 'Daily' : period === 'week' ? 'Weekly' : 'Monthly'} sales</h2>
          <ExportButtons onExport={(f) => void exportRows(f, {
            title: `${period === 'day' ? 'Daily' : period === 'week' ? 'Weekly' : 'Monthly'} sales report`, subtitle: `${settings.store_name} · ${range.from} to ${range.to}`,
            filename: `sales-${period}-${range.from}-${range.to}`, columns, rows,
            totals: ['Total', totals.gross, totals.discounts, totals.refunds, totals.net, totals.transactions, totals.items, totals.transactions ? Math.round((totals.net / totals.transactions) * 100) / 100 : 0, totals.voided],
          })} />
        </div>
        <Table>
          <thead className="bg-slate-50"><tr>{columns.map((c) => <Th key={c.header} right={c.header !== columns[0].header}>{c.header}</Th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.period_start}>
                <Td className="whitespace-nowrap">{label(r.period_start)}</Td>
                <Td right>{amount(r.gross)}</Td><Td right>{amount(r.discounts)}</Td><Td right>{amount(r.refunds)}</Td>
                <Td right className="font-semibold">{amount(r.net)}</Td><Td right>{r.transactions}</Td><Td right>{r.items_sold}</Td>
                <Td right>{amount(r.average_sale)}</Td><Td right>{r.voided}</Td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-50 font-semibold">
            <tr><Td>Total</Td><Td right>{amount(totals.gross)}</Td><Td right>{amount(totals.discounts)}</Td><Td right>{amount(totals.refunds)}</Td><Td right>{amount(totals.net)}</Td><Td right>{totals.transactions}</Td><Td right>{totals.items}</Td><Td right>{amount(totals.transactions ? totals.net / totals.transactions : 0)}</Td><Td right>{totals.voided}</Td></tr>
          </tfoot>
        </Table>
      </Card>
    </div>
  );
}

function ProductsReport({ range }: { range: Range }) {
  const { settings } = useAuth();
  const report = useReport<ProductRow>('report_products', { p_from: range.from, p_to: range.to });
  const [order, setOrder] = useState<'best' | 'least'>('best');
  const rows = useMemo(() => {
    const r = [...(report.data ?? [])];
    r.sort((a, b) => (order === 'best' ? n(b.net) - n(a.net) || n(b.quantity_sold) - n(a.quantity_sold) : n(a.net) - n(b.net) || n(a.quantity_sold) - n(b.quantity_sold)));
    return r;
  }, [report.data, order]);
  const columns: ExportColumn<ProductRow>[] = [
    { header: 'Rank', value: (r) => rows.indexOf(r) + 1 },
    { header: 'Product', value: (r) => r.name },
    { header: 'SKU', value: (r) => r.sku },
    { header: 'Category', value: (r) => r.category_name ?? '' },
    { header: 'Qty sold', value: (r) => n(r.quantity_sold) },
    { header: 'Qty refunded', value: (r) => n(r.quantity_refunded) },
    { header: 'Net sales', value: (r) => n(r.net), numeric: true },
    { header: 'Cost of goods', value: (r) => (r.cost_of_goods == null ? null : n(r.cost_of_goods)), numeric: true },
    { header: 'Gross profit', value: (r) => (r.gross_profit == null ? null : n(r.gross_profit)), numeric: true },
    { header: 'Margin %', value: (r) => (r.margin_percent == null ? null : n(r.margin_percent)) },
  ];
  if (report.isPending) return <Spinner />;
  if (report.error) return <Alert>{toAppError(report.error).message}</Alert>;
  const unsold = rows.filter((r) => n(r.quantity_sold) === 0).length;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
        <div className="flex gap-2">
          <Button size="sm" variant={order === 'best' ? 'primary' : 'secondary'} onClick={() => setOrder('best')}>Best selling</Button>
          <Button size="sm" variant={order === 'least' ? 'primary' : 'secondary'} onClick={() => setOrder('least')}>Least selling</Button>
          {unsold > 0 && <span className="self-center text-sm text-slate-500">{unsold} active product{unsold === 1 ? '' : 's'} sold nothing</span>}
        </div>
        <ExportButtons onExport={(f) => void exportRows(f, {
          title: `Product performance (${order === 'best' ? 'best' : 'least'} selling)`, subtitle: `${settings.store_name} · ${range.from} to ${range.to}`,
          filename: `products-${range.from}-${range.to}`, columns, rows,
          totals: ['', 'Total', '', '', sum(rows, (r) => r.quantity_sold), sum(rows, (r) => r.quantity_refunded), sum(rows, (r) => r.net), sum(rows, (r) => r.cost_of_goods), sum(rows, (r) => r.gross_profit), ''],
        })} />
      </div>
      {rows.length === 0 ? <EmptyState title="No products" /> : (
        <Table>
          <thead className="bg-slate-50"><tr><Th>#</Th><Th>Product</Th><Th>Category</Th><Th right>Qty sold</Th><Th right>Refunded</Th><Th right>Net sales</Th><Th right>Profit</Th><Th right>Margin</Th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r, i) => (
              <tr key={r.product_id}>
                <Td className="text-slate-500">{i + 1}</Td>
                <Td><span className="font-medium">{r.name}</span> <span className="text-xs text-slate-500">{r.sku}</span></Td>
                <Td className="text-slate-600">{r.category_name ?? '—'}</Td>
                <Td right>{r.quantity_sold}</Td><Td right>{r.quantity_refunded || '—'}</Td>
                <Td right className="font-semibold">{amount(r.net)}</Td>
                <Td right>{r.gross_profit == null ? <span className="text-slate-400">no cost</span> : amount(r.gross_profit)}</Td>
                <Td right>{r.margin_percent == null ? '—' : `${n(r.margin_percent).toFixed(1)}%`}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function PaymentsReport({ range }: { range: Range }) {
  const { settings } = useAuth();
  const report = useReport<PaymentRow>('report_payments', { p_from: range.from, p_to: range.to });
  const rows = report.data ?? [];
  const columns: ExportColumn<PaymentRow>[] = [
    { header: 'Payment method', value: (r) => PAYMENT_LABELS[r.payment_method] },
    { header: 'Transactions', value: (r) => n(r.transactions) },
    { header: 'Sales', value: (r) => n(r.sales), numeric: true },
    { header: 'Refunds', value: (r) => n(r.refunds), numeric: true },
    { header: 'Net', value: (r) => n(r.net), numeric: true },
  ];
  if (report.isPending) return <Spinner />;
  if (report.error) return <Alert>{toAppError(report.error).message}</Alert>;
  const totalNet = sum(rows, (r) => r.net);
  return (
    <Card>
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <h2 className="font-semibold">Sales by payment method</h2>
        <ExportButtons onExport={(f) => void exportRows(f, {
          title: 'Sales by payment method', subtitle: `${settings.store_name} · ${range.from} to ${range.to}`, filename: `payments-${range.from}-${range.to}`, columns, rows,
          totals: ['Total', sum(rows, (r) => r.transactions), sum(rows, (r) => r.sales), sum(rows, (r) => r.refunds), totalNet],
        })} />
      </div>
      <Table>
        <thead className="bg-slate-50"><tr><Th>Method</Th><Th right>Transactions</Th><Th right>Sales</Th><Th right>Refunds</Th><Th right>Net</Th><Th right>Share</Th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={r.payment_method}>
              <Td className="font-medium">{PAYMENT_LABELS[r.payment_method]}</Td><Td right>{r.transactions}</Td><Td right>{amount(r.sales)}</Td><Td right>{amount(r.refunds)}</Td>
              <Td right className="font-semibold">{amount(r.net)}</Td><Td right>{totalNet ? `${((n(r.net) / totalNet) * 100).toFixed(1)}%` : '—'}</Td>
            </tr>
          ))}
        </tbody>
        <tfoot className="bg-slate-50 font-semibold"><tr><Td>Total</Td><Td right>{sum(rows, (r) => r.transactions)}</Td><Td right>{amount(sum(rows, (r) => r.sales))}</Td><Td right>{amount(sum(rows, (r) => r.refunds))}</Td><Td right>{amount(totalNet)}</Td><Td /></tr></tfoot>
      </Table>
      <p className="px-4 py-3 text-xs text-slate-500">Cash net is the cash that should be in the drawer from sales in this period, after refunds.</p>
    </Card>
  );
}

function AdjustmentsReport({ range }: { range: Range }) {
  const { settings } = useAuth();
  const report = useReport<AdjustmentRow>('report_adjustments', { p_from: range.from, p_to: range.to });
  const rows = report.data ?? [];
  const KIND = { discount: 'Discount', void: 'Void', refund: 'Refund' } as const;
  const columns: ExportColumn<AdjustmentRow>[] = [
    { header: 'Date', value: (r) => dateTime(r.occurred_at) },
    { header: 'Type', value: (r) => KIND[r.kind] },
    { header: 'Receipt', value: (r) => receiptNo(r.receipt_no) },
    { header: 'Amount', value: (r) => n(r.amount), numeric: true },
    { header: 'Cashier', value: (r) => r.cashier_name },
    { header: 'Done by', value: (r) => r.done_by_name },
    { header: 'Reason', value: (r) => r.reason },
  ];
  if (report.isPending) return <Spinner />;
  if (report.error) return <Alert>{toAppError(report.error).message}</Alert>;
  const t = (k: AdjustmentRow['kind']) => sum(rows.filter((r) => r.kind === k), (r) => r.amount);
  const c = (k: AdjustmentRow['kind']) => rows.filter((r) => r.kind === k).length;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat label="Discounts" value={money(t('discount'))} hint={`${c('discount')} sales`} />
        <Stat label="Refunds" value={money(t('refund'))} hint={`${c('refund')} refunds`} />
        <Stat label="Voided sales" value={money(t('void'))} hint={`${c('void')} voids`} />
      </div>
      <Card>
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h2 className="font-semibold">Every discount, refund and void</h2>
          <ExportButtons onExport={(f) => void exportRows(f, { title: 'Discounts, refunds and voids', subtitle: `${settings.store_name} · ${range.from} to ${range.to}`, filename: `adjustments-${range.from}-${range.to}`, columns, rows })} />
        </div>
        {rows.length === 0 ? <EmptyState title="None in this period" /> : (
          <Table>
            <thead className="bg-slate-50"><tr><Th>Date</Th><Th>Type</Th><Th>Receipt</Th><Th right>Amount</Th><Th>Cashier</Th><Th>Done by</Th><Th>Reason</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r, i) => (
                <tr key={`${r.kind}-${r.sale_id}-${i}`}>
                  <Td className="whitespace-nowrap">{dateTime(r.occurred_at)}</Td><Td>{KIND[r.kind]}</Td>
                  <Td><Link className="text-brand-700 hover:underline" to={`/sales/${r.sale_id}`}>#{receiptNo(r.receipt_no)}</Link></Td>
                  <Td right>{amount(r.amount)}</Td><Td>{r.cashier_name}</Td><Td>{r.done_by_name}</Td><Td className="text-slate-600">{r.reason}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

function ProfitReport({ range }: { range: Range }) {
  const { settings } = useAuth();
  const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;
  const period = days <= 62 ? 'day' : days <= 190 ? 'week' : 'month';
  const report = useReport<ProfitRow>('report_profit', { p_from: range.from, p_to: range.to, p_period: period });
  const rows = report.data ?? [];
  if (report.isPending) return <Spinner />;
  if (report.error) return <Alert>{toAppError(report.error).message}</Alert>;
  const t = {
    net: sum(rows, (r) => r.net_sales), costed: sum(rows, (r) => r.costed_sales), cogs: sum(rows, (r) => r.cost_of_goods),
    profit: sum(rows, (r) => r.gross_profit), uncosted: sum(rows, (r) => r.sales_without_cost),
  };
  const margin = t.costed > 0 ? (t.profit / t.costed) * 100 : null;
  const label = (d: string) => (period === 'month' ? new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }) : period === 'week' ? `Week of ${dateOnly(d)}` : dateOnly(d));
  const columns: ExportColumn<ProfitRow>[] = [
    { header: period === 'day' ? 'Date' : period === 'week' ? 'Week starting' : 'Month', value: (r) => (period === 'month' ? r.period_start.slice(0, 7) : r.period_start) },
    { header: 'Net sales', value: (r) => n(r.net_sales), numeric: true },
    { header: 'Sales with a cost', value: (r) => n(r.costed_sales), numeric: true },
    { header: 'Cost of goods', value: (r) => n(r.cost_of_goods), numeric: true },
    { header: 'Gross profit', value: (r) => n(r.gross_profit), numeric: true },
    { header: 'Margin %', value: (r) => (r.margin_percent == null ? null : n(r.margin_percent)) },
    { header: 'Sales without a cost', value: (r) => n(r.sales_without_cost), numeric: true },
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Gross profit" value={money(t.profit)} hint="Sales minus what the goods cost" />
        <Stat label="Margin" value={margin == null ? '—' : `${margin.toFixed(1)}%`} />
        <Stat label="Cost of goods sold" value={money(t.cogs)} />
        <Stat label="Net sales" value={money(t.net)} hint={t.uncosted ? `${money(t.uncosted)} of it has no cost yet` : 'Every item sold had a cost'} />
      </div>
      {t.uncosted > 0 && (
        <Alert tone="amber">{money(t.uncosted)} of sales were of products with no cost recorded, so they are left out of the profit. Record purchases, or give those products a cost price under Products.</Alert>
      )}
      <Card className="p-4">
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows.map((r) => ({ label: label(r.period_start).replace(/,? \d{4}$/, ''), profit: n(r.gross_profit) }))}>
              <CartesianGrid vertical={false} stroke="#e2e8f0" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} />
              <YAxis tickLine={false} axisLine={false} fontSize={12} width={70} tickFormatter={(v: number) => money(v).replace(/\.00$/, '')} />
              <Tooltip formatter={(v) => [money(Number(v)), 'Gross profit']} cursor={{ fill: '#f1f5f9' }} />
              <Bar dataKey="profit" fill="#047857" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>
      <Card>
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h2 className="font-semibold">Profit by {period}</h2>
          <ExportButtons onExport={(f) => void exportRows(f, {
            title: 'Profit report', subtitle: `${settings.store_name} · ${range.from} to ${range.to}`, filename: `profit-${range.from}-${range.to}`, columns, rows,
            totals: ['Total', t.net, t.costed, t.cogs, t.profit, margin == null ? '' : Math.round(margin * 10) / 10, t.uncosted],
          })} />
        </div>
        <Table>
          <thead className="bg-slate-50"><tr><Th>{columns[0].header}</Th><Th right>Net sales</Th><Th right>Cost of goods</Th><Th right>Gross profit</Th><Th right>Margin</Th><Th right>Without a cost</Th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.period_start}>
                <Td className="whitespace-nowrap">{label(r.period_start)}</Td>
                <Td right>{amount(r.net_sales)}</Td><Td right>{amount(r.cost_of_goods)}</Td>
                <Td right className="font-semibold">{amount(r.gross_profit)}</Td>
                <Td right>{r.margin_percent == null ? '—' : `${n(r.margin_percent).toFixed(1)}%`}</Td>
                <Td right className="text-slate-500">{n(r.sales_without_cost) ? amount(r.sales_without_cost) : '—'}</Td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-50 font-semibold">
            <tr><Td>Total</Td><Td right>{amount(t.net)}</Td><Td right>{amount(t.cogs)}</Td><Td right>{amount(t.profit)}</Td><Td right>{margin == null ? '—' : `${margin.toFixed(1)}%`}</Td><Td right>{t.uncosted ? amount(t.uncosted) : '—'}</Td></tr>
          </tfoot>
        </Table>
      </Card>
    </div>
  );
}

function PurchasesReport({ range }: { range: Range }) {
  const { settings } = useAuth();
  const report = useReport<PurchaseSumRow>('report_purchases', { p_from: range.from, p_to: range.to });
  const rows = report.data ?? [];
  if (report.isPending) return <Spinner />;
  if (report.error) return <Alert>{toAppError(report.error).message}</Alert>;
  const total = sum(rows, (r) => r.total_cost);
  const columns: ExportColumn<PurchaseSumRow>[] = [
    { header: 'Supplier', value: (r) => r.supplier_name },
    { header: 'Purchases', value: (r) => n(r.purchases) },
    { header: 'Pieces bought', value: (r) => n(r.units) },
    { header: 'Total cost', value: (r) => n(r.total_cost), numeric: true },
  ];
  return (
    <Card>
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <h2 className="font-semibold">Spending by supplier</h2>
        <ExportButtons onExport={(f) => void exportRows(f, {
          title: 'Purchases by supplier', subtitle: `${settings.store_name} · ${range.from} to ${range.to}`, filename: `purchases-${range.from}-${range.to}`, columns, rows,
          totals: ['Total', sum(rows, (r) => r.purchases), sum(rows, (r) => r.units), total],
        })} />
      </div>
      {rows.length === 0 ? <EmptyState title="No purchases in this period" /> : (
        <Table>
          <thead className="bg-slate-50"><tr><Th>Supplier</Th><Th right>Purchases</Th><Th right>Pieces bought</Th><Th right>Total cost</Th><Th right>Share</Th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.supplier_id ?? 'none'}>
                <Td className="font-medium">{r.supplier_name}</Td><Td right>{r.purchases}</Td><Td right>{r.units}</Td>
                <Td right className="font-semibold">{amount(r.total_cost)}</Td>
                <Td right>{total ? `${((n(r.total_cost) / total) * 100).toFixed(1)}%` : '—'}</Td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-50 font-semibold"><tr><Td>Total</Td><Td right>{sum(rows, (r) => r.purchases)}</Td><Td right>{sum(rows, (r) => r.units)}</Td><Td right>{amount(total)}</Td><Td /></tr></tfoot>
        </Table>
      )}
      <p className="px-4 py-3 text-xs text-slate-500">Voided purchases are not counted. Open <Link className="text-brand-700 hover:underline" to="/purchases">Purchases</Link> to see each one.</p>
    </Card>
  );
}
