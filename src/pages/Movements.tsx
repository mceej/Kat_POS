import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import { DateRangePicker, presetRange, type Preset } from '../components/DateRange';
import { Alert, Button, Card, EmptyState, PageHeader, Select, Spinner, Table, Td, Th } from '../components/ui';
import { useAuth } from '../lib/auth';
import { toAppError } from '../lib/errors';
import { addDays, dateTime } from '../lib/format';
import { exportRows, type ExportFormat } from '../lib/export';
import { supabase } from '../lib/supabase';
import { useStock } from './Inventory';

const TYPES: Record<string, string> = { sale: 'Sale', void: 'Void', refund: 'Refund', receive: 'Stock in', adjust: 'Correction', count: 'Count' };

interface MovementRow {
  id: number;
  created_at: string;
  type: string;
  change: number;
  quantity_after: number;
  reason: string | null;
  sale_id: string | null;
  product: { name: string; sku: string } | null;
  user: { full_name: string } | null;
}

export default function Movements() {
  const { settings } = useAuth();
  const stock = useStock();
  const [preset, setPreset] = useState<Preset>('last7');
  const [range, setRange] = useState(presetRange('last7'));
  const [product, setProduct] = useState('');
  const [type, setType] = useState('');
  const [limit, setLimit] = useState(200);

  const moves = useQuery({
    queryKey: ['movements', range, product, type, limit],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      // Dates are store dates; widen by a day either side and let the store's day boundaries come from the timestamps.
      let q = supabase
        .from('stock_movements')
        .select('id, created_at, type, change, quantity_after, reason, sale_id, product:products(name, sku), user:profiles(full_name)')
        .gte('created_at', `${addDays(range.from, -1)}T00:00:00Z`)
        .lt('created_at', `${addDays(range.to, 2)}T00:00:00Z`)
        .order('created_at', { ascending: false })
        .limit(limit);
      if (product) q = q.eq('product_id', product);
      if (type) q = q.eq('type', type);
      const { data, error } = await q;
      if (error) throw error;
      const inRange = (iso: string) => {
        const d = new Intl.DateTimeFormat('en-CA', { timeZone: settings.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
        return d >= range.from && d <= range.to;
      };
      return (data as unknown as MovementRow[]).filter((m) => inRange(m.created_at));
    },
  });

  async function exportMoves(format: ExportFormat) {
    await exportRows(format, {
      title: 'Stock movements',
      subtitle: `${settings.store_name} · ${range.from} to ${range.to}`,
      filename: `stock-movements-${range.from}-${range.to}`,
      rows: moves.data ?? [],
      columns: [
        { header: 'Date', value: (m) => dateTime(m.created_at) },
        { header: 'Product', value: (m) => m.product?.name },
        { header: 'SKU', value: (m) => m.product?.sku },
        { header: 'Type', value: (m) => TYPES[m.type] ?? m.type },
        { header: 'Change', value: (m) => m.change },
        { header: 'After', value: (m) => m.quantity_after },
        { header: 'By', value: (m) => m.user?.full_name },
        { header: 'Reason', value: (m) => m.reason },
      ],
    });
  }

  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/inventory" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ArrowLeft className="size-4" /> Inventory</Link>
      <PageHeader title="Stock history" description="Every change to stock: sales, refunds, voids, stock in, corrections and counts." />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <DateRangePicker preset={preset} range={range} onChange={(p, r) => { setPreset(p); setRange(r); }} />
        <Select value={product} onChange={(e) => setProduct(e.target.value)} className="w-56" aria-label="Product">
          <option value="">All products</option>
          {stock.data?.map((p) => <option key={p.product_id} value={p.product_id}>{p.name}</option>)}
        </Select>
        <Select value={type} onChange={(e) => setType(e.target.value)} className="w-40" aria-label="Type">
          <option value="">All types</option>
          {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <div className="ml-auto flex gap-2">
          {(['csv', 'xlsx', 'pdf'] as const).map((f) => <Button key={f} size="sm" onClick={() => void exportMoves(f)}>{f === 'xlsx' ? 'Excel' : f.toUpperCase()}</Button>)}
        </div>
      </div>
      {moves.error && <Alert>{toAppError(moves.error).message}</Alert>}
      <Card>
        {moves.isPending ? <Spinner /> : moves.data?.length === 0 ? <EmptyState title="No stock changes in this period" /> : (
          <Table>
            <thead className="bg-slate-50"><tr><Th>Date</Th><Th>Product</Th><Th>Type</Th><Th right>Change</Th><Th right>After</Th><Th>By</Th><Th>Reason</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {moves.data?.map((m) => (
                <tr key={m.id}>
                  <Td className="whitespace-nowrap">{dateTime(m.created_at)}</Td>
                  <Td>{m.product?.name}</Td>
                  <Td>{m.sale_id ? <Link className="text-brand-700 hover:underline" to={`/sales/${m.sale_id}`}>{TYPES[m.type]}</Link> : TYPES[m.type]}</Td>
                  <Td right className={m.change < 0 ? 'text-red-700' : 'text-emerald-700'}>{m.change > 0 ? `+${m.change}` : m.change}</Td>
                  <Td right>{m.quantity_after}</Td>
                  <Td>{m.user?.full_name}</Td>
                  <Td className="text-slate-600">{m.reason}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {moves.data && moves.data.length >= limit - 5 && <div className="mt-3 text-center"><Button onClick={() => setLimit((l) => l + 200)}>Show more</Button></div>}
    </div>
  );
}
