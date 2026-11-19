import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { ClipboardCheck, History, PackagePlus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Select, Spinner, Table, Td, Th, useToast } from '../components/ui';
import { useAuth } from '../lib/auth';
import { toAppError } from '../lib/errors';
import { money } from '../lib/format';
import { exportRows, type ExportFormat } from '../lib/export';
import { supabase } from '../lib/supabase';
import type { StockRow } from '../lib/types';

type Op = 'adjust' | 'count';
const OP_TEXT: Record<Op, { title: string; qty: string; help: string; button: string }> = {
  adjust: { title: 'Correct stock', qty: 'Change (+ or −)', help: 'Use a minus sign to remove stock, for example −2 for two damaged items.', button: 'Save correction' },
  count: { title: 'Stock count', qty: 'Counted on shelf', help: 'Enter what you counted. The difference is recorded automatically.', button: 'Save count' },
};
const REASONS = ['Damaged', 'Expired', 'Lost or stolen', 'Found', 'Correction', 'Own use'];

export function useStock() {
  const { profile } = useAuth();
  return useQuery({
    queryKey: ['catalog', profile?.branch_id, 'all'],
    queryFn: async () => {
      const { data, error } = await supabase.from('stock_report').select('*').eq('branch_id', profile!.branch_id).order('name');
      if (error) throw error;
      return data as StockRow[];
    },
  });
}

export default function Inventory() {
  const { settings } = useAuth();
  const [params, setParams] = useSearchParams();
  const lowOnly = params.get('low') === '1';
  const stock = useStock();
  const [search, setSearch] = useState('');
  const [op, setOp] = useState<Op | null>(null);
  const toast = useToast();

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (stock.data ?? []).filter((p) => p.is_active && (!lowOnly || p.is_low) && (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.barcode ?? '') === q));
  }, [stock.data, search, lowOnly]);
  const totalValue = rows.reduce((s, r) => s + Number(r.retail_value), 0);
  const costValue = rows.reduce((s, r) => s + Number(r.value_at_cost ?? 0), 0);
  const uncosted = rows.filter((r) => r.avg_cost == null && r.quantity > 0).length;

  async function exportStock(format: ExportFormat) {
    await exportRows(format, {
      title: lowOnly ? 'Low stock' : 'Stock on hand',
      subtitle: settings.store_name,
      filename: `stock-${new Date().toISOString().slice(0, 10)}`,
      rows,
      columns: [
        { header: 'SKU', value: (r) => r.sku },
        { header: 'Product', value: (r) => r.name },
        { header: 'Category', value: (r) => r.category_name ?? '' },
        { header: 'In stock', value: (r) => r.quantity, numeric: false },
        { header: 'Low-stock level', value: (r) => r.low_stock_level },
        { header: 'Price', value: (r) => Number(r.price), numeric: true },
        { header: 'Value at selling price', value: (r) => Number(r.retail_value), numeric: true },
        { header: 'Cost each', value: (r) => (r.avg_cost == null ? null : Number(r.avg_cost)), numeric: true },
        { header: 'Value at cost', value: (r) => (r.value_at_cost == null ? null : Number(r.value_at_cost)), numeric: true },
      ],
      totals: ['', 'Total', '', rows.reduce((s, r) => s + r.quantity, 0), '', '', Math.round(totalValue * 100) / 100, '', Math.round(costValue * 100) / 100],
    });
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Inventory" description={`${rows.length} products · stock worth ${money(totalValue)} at selling price, ${money(costValue)} at cost${uncosted ? ` (${uncosted} without a cost)` : ''}`}
        actions={<>
          <Link to="/inventory/movements"><Button icon={<History className="size-4" />}>History</Button></Link>
          <Button icon={<ClipboardCheck className="size-4" />} onClick={() => setOp('count')}>Count</Button>
          <Button icon={<SlidersHorizontal className="size-4" />} onClick={() => setOp('adjust')}>Correct</Button>
          <Link to="/purchases/new"><Button variant="primary" icon={<PackagePlus className="size-4" />}>New purchase</Button></Link>
        </>} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input placeholder="Search products" value={search} onChange={(e) => setSearch(e.target.value)} className="w-64" aria-label="Search products" />
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="size-5 rounded" checked={lowOnly} onChange={(e) => setParams(e.target.checked ? { low: '1' } : {})} /> Low stock only
        </label>
        <div className="ml-auto flex gap-2">
          {(['csv', 'xlsx', 'pdf'] as const).map((f) => <Button key={f} size="sm" onClick={() => void exportStock(f)}>{f === 'xlsx' ? 'Excel' : f.toUpperCase()}</Button>)}
        </div>
      </div>
      {stock.error && <Alert>{toAppError(stock.error).message}</Alert>}
      <Card>
        {stock.isPending ? <Spinner /> : rows.length === 0 ? <EmptyState title={lowOnly ? 'Nothing is running low' : 'No products'} /> : (
          <Table>
            <thead className="bg-slate-50"><tr><Th>Product</Th><Th>SKU</Th><Th right>In stock</Th><Th right>Alert at</Th><Th right>Cost each</Th><Th right>Value</Th><Th /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={r.product_id}>
                  <Td className="font-medium">{r.name}</Td>
                  <Td className="text-slate-600">{r.sku}</Td>
                  <Td right className="font-semibold">{r.quantity}</Td>
                  <Td right className="text-slate-600">{r.low_stock_level}</Td>
                  <Td right className="text-slate-600">{r.avg_cost == null ? '—' : money(r.avg_cost)}</Td>
                  <Td right>{money(r.retail_value)}</Td>
                  <Td>{r.quantity === 0 ? <Badge tone="red">Out of stock</Badge> : r.is_low ? <Badge tone="amber">Low</Badge> : null}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {op && <StockDialog op={op} products={(stock.data ?? []).filter((p) => p.is_active)} onClose={() => setOp(null)} onDone={(n) => { setOp(null); toast.show(n === 0 ? 'Nothing changed: the counts already matched.' : `Stock updated for ${n} product${n === 1 ? '' : 's'}.`); }} />}
      {toast.node}
    </div>
  );
}

function StockDialog({ op, products, onClose, onDone }: { op: Op; products: StockRow[]; onClose: () => void; onDone: (changed: number) => void }) {
  const qc = useQueryClient();
  const text = OP_TEXT[op];
  const [lines, setLines] = useState<Array<{ product: StockRow; qty: string }>>([]);
  const [find, setFind] = useState('');
  const [reason, setReason] = useState(op === 'adjust' ? '' : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const batchId = useMemo(() => crypto.randomUUID(), []);

  const matches = useMemo(() => {
    const q = find.trim().toLowerCase();
    if (!q) return [];
    return products.filter((p) => !lines.some((l) => l.product.product_id === p.product_id) && (p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.barcode ?? '').toLowerCase() === q)).slice(0, 8);
  }, [find, products, lines]);

  function addLine(p: StockRow) {
    setLines((l) => [...l, { product: p, qty: op === 'count' ? String(p.quantity) : '' }]);
    setFind('');
  }

  const parsed = lines.map((l) => ({ ...l, n: Number(l.qty.replace('−', '-')) }));
  const invalid = parsed.some((l) => l.qty.trim() === '' || !Number.isInteger(l.n) || (op === 'adjust' && (l.n === 0 || l.product.quantity + l.n < 0)) || (op === 'count' && l.n < 0));
  const needsReason = op === 'adjust' && reason.trim().length < 3;

  async function submit() {
    setBusy(true);
    setError(null);
    const { data, error: err } = await supabase.rpc('adjust_stock', {
      p_adjust: { batch_id: batchId, type: op, reason: reason.trim() || null, items: parsed.map((l) => ({ product_id: l.product.product_id, quantity: l.n })) },
    });
    setBusy(false);
    if (err) return setError(toAppError(err).message);
    void qc.invalidateQueries({ queryKey: ['catalog'] });
    void qc.invalidateQueries({ queryKey: ['products'] });
    void qc.invalidateQueries({ queryKey: ['movements'] });
    onDone((data as { changed?: number }).changed ?? lines.length);
  }

  return (
    <Dialog open onClose={onClose} wide title={text.title} footer={
      <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={lines.length === 0 || invalid || needsReason} onClick={() => void submit()}>{text.button}</Button></>
    }>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{text.help}</p>
        <div className="relative">
          <Input placeholder="Find a product by name, SKU or barcode" value={find} onChange={(e) => setFind(e.target.value)} autoFocus aria-label="Find a product"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (matches[0]) addLine(matches[0]); } }} />
          {matches.length > 0 && (
            <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
              {matches.map((p) => (
                <li key={p.product_id}><button className="flex w-full justify-between px-3 py-2.5 text-left text-sm hover:bg-slate-50" onClick={() => addLine(p)}><span>{p.name} <span className="text-slate-500">{p.sku}</span></span><span className="text-slate-500">{p.quantity} in stock</span></button></li>
              ))}
            </ul>
          )}
        </div>
        {lines.length > 0 && (
          <Table>
            <thead><tr><Th>Product</Th><Th right>Now</Th><Th right>{text.qty}</Th><Th right>After</Th><Th /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {parsed.map((l, i) => {
                const after = op === 'adjust' ? l.product.quantity + (Number.isInteger(l.n) ? l.n : 0) : Number.isInteger(l.n) ? l.n : l.product.quantity;
                return (
                  <tr key={l.product.product_id}>
                    <Td>{l.product.name}</Td>
                    <Td right>{l.product.quantity}</Td>
                    <Td right><Input value={l.qty} inputMode={op === 'adjust' ? 'text' : 'numeric'} className="ml-auto w-24 text-right" aria-label={`${text.qty} for ${l.product.name}`} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} /></Td>
                    <Td right className={after < 0 ? 'text-red-600' : ''}>{after}</Td>
                    <Td><button onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} className="rounded p-2 text-slate-400 hover:text-red-600" aria-label={`Remove ${l.product.name}`}><Trash2 className="size-4" /></button></Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        {op === 'adjust' ? (
          <Field label="Reason">
            <Select value={REASONS.includes(reason) ? reason : reason ? 'other' : ''} onChange={(e) => setReason(e.target.value === 'other' ? ' ' : e.target.value)}>
              <option value="">Choose a reason…</option>
              {REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
              <option value="other">Other…</option>
            </Select>
            {!REASONS.includes(reason) && reason !== '' && <Input className="mt-2" placeholder="Describe the reason" value={reason.trimStart()} onChange={(e) => setReason(e.target.value)} maxLength={300} />}
          </Field>
        ) : (
          <Field label="Note (optional)"><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Stock count" /></Field>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}
