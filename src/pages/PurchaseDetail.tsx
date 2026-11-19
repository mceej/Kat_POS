import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { ArrowLeft, Ban, Printer } from 'lucide-react';
import { printReceipt } from '../components/Receipt';
import { Alert, Button, Card, Dialog, Field, PageHeader, Spinner, Table, Td, Textarea, Th } from '../components/ui';
import { useAuth, type Settings } from '../lib/auth';
import { toAppError } from '../lib/errors';
import { dateOnly, dateTime, money, receiptNo } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { Purchase, PurchaseItem } from '../lib/types';

type Full = Purchase & {
  items: PurchaseItem[];
  supplier: { name: string; phone: string } | null;
  creator: { full_name: string } | null;
  voider: { full_name: string } | null;
};

const unitCost = (n: number | string) => {
  const v = Number(n);
  // Up to 4 decimals, but no trailing zeros beyond 2: 12.5 -> 12.50, 33.3333 -> 33.3333
  return v.toFixed(Number.isInteger(v * 100) ? 2 : 4);
};

export default function PurchaseDetail() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { settings } = useAuth();
  const qc = useQueryClient();
  const [voiding, setVoiding] = useState(false);
  const [message, setMessage] = useState<string | null>(params.get('saved') ? 'Purchase saved. The stock and costs have been updated.' : null);

  const q = useQuery({
    queryKey: ['purchases', 'detail', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('purchases')
        .select('*, items:purchase_items(*), supplier:suppliers(name, phone), creator:profiles!purchases_created_by_fkey(full_name), voider:profiles!purchases_voided_by_fkey(full_name)')
        .eq('id', id!)
        .maybeSingle();
      if (error) throw error;
      (data as Full | null)?.items.sort((a, b) => a.line_no - b.line_no);
      return data as Full | null;
    },
  });

  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{toAppError(q.error).message}</Alert>;
  const p = q.data;
  if (!p) return <Alert>Purchase not found.</Alert>;
  const units = p.items.reduce((s, i) => s + i.quantity, 0);

  return (
    <div className="mx-auto max-w-5xl">
      <Link to="/purchases" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ArrowLeft className="size-4" /> Purchases</Link>
      <PageHeader
        title={`Purchase #${receiptNo(p.purchase_no)}`}
        description={`${dateOnly(p.purchase_date)} · ${p.supplier?.name ?? 'No supplier'}${p.supplier_ref ? ` · invoice ${p.supplier_ref}` : ''} · entered by ${p.creator?.full_name ?? ''}`}
        actions={<>
          <Button icon={<Printer className="size-4" />} onClick={() => printReceipt(<PurchasePrint p={p} settings={settings} />, 'A4')}>Print</Button>
          {p.status === 'completed' && <Button variant="danger" icon={<Ban className="size-4" />} onClick={() => setVoiding(true)}>Void purchase</Button>}
        </>}
      />
      {message && <div className="mb-4"><Alert tone="green">{message}</Alert></div>}
      {p.status === 'voided' && <div className="mb-4"><Alert tone="amber">Voided {dateTime(p.voided_at)} by {p.voider?.full_name}. Reason: {p.void_reason}. Its stock was taken back out.</Alert></div>}
      {p.notes && <p className="mb-4 text-sm text-slate-600">Notes: {p.notes}</p>}

      <Card>
        <Table>
          <thead className="bg-slate-50"><tr><Th>Product</Th><Th right>Bought</Th><Th right>Pieces</Th><Th right>Each costs</Th><Th right>Line total</Th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {p.items.map((i) => (
              <tr key={i.id}>
                <Td><div className="font-medium">{i.product_name}</div><div className="text-xs text-slate-500">{i.sku}</div></Td>
                <Td right>{i.pack_size > 1 ? `${i.packs} × ${i.pack_size}` : i.packs}</Td>
                <Td right>{i.quantity}</Td>
                <Td right>{settings.currency_symbol}{unitCost(i.unit_cost)}</Td>
                <Td right>{money(i.line_cost)}</Td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-50 font-semibold">
            <tr><Td>Total</Td><Td /><Td right>{units}</Td><Td /><Td right>{money(p.total_cost)}</Td></tr>
          </tfoot>
        </Table>
      </Card>

      {voiding && <VoidDialog p={p} onClose={() => setVoiding(false)} onDone={() => {
        setVoiding(false);
        setMessage('The purchase was voided and its stock taken back out.');
        void qc.invalidateQueries({ queryKey: ['purchases'] });
        void qc.invalidateQueries({ queryKey: ['catalog'] });
      }} />}
    </div>
  );
}

function VoidDialog({ p, onClose, onDone }: { p: Purchase; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.rpc('void_purchase', { p_id: p.id, p_reason: reason });
    setBusy(false);
    if (err) setError(toAppError(err).message);
    else onDone();
  }
  return (
    <Dialog open onClose={onClose} title={`Void purchase #${receiptNo(p.purchase_no)}?`} footer={
      <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={() => void submit()}>Void purchase</Button></>
    }>
      <div className="space-y-4 text-sm">
        <p>Use this for a purchase entered by mistake. Its stock is taken back out and the products' costs go back to what they were. This is only possible while all of that stock is still on the shelf.</p>
        <Field label="Reason"><Textarea rows={2} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}

function PurchasePrint({ p, settings }: { p: Full; settings: Settings }) {
  const cell = { border: '1px solid #ccc', padding: '4px 6px', fontSize: 11 } as const;
  return (
    <div style={{ fontFamily: 'Arial, sans-serif', color: '#000' }}>
      <h2 style={{ margin: 0 }}>{settings.store_name}: Purchase #{receiptNo(p.purchase_no)}</h2>
      <p style={{ fontSize: 12 }}>
        Date {dateOnly(p.purchase_date)} · Supplier {p.supplier?.name ?? '—'}{p.supplier_ref ? ` · Invoice ${p.supplier_ref}` : ''} · Entered by {p.creator?.full_name}
        {p.status === 'voided' ? ' · VOIDED' : ''}
      </p>
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead><tr>{['Product', 'SKU', 'Bought', 'Pieces', 'Each', 'Line total'].map((h) => <th key={h} style={{ ...cell, textAlign: 'left', background: '#eee' }}>{h}</th>)}</tr></thead>
        <tbody>
          {p.items.map((i) => (
            <tr key={i.id}>
              <td style={cell}>{i.product_name}</td><td style={cell}>{i.sku}</td>
              <td style={cell}>{i.pack_size > 1 ? `${i.packs} × ${i.pack_size}` : i.packs}</td>
              <td style={cell}>{i.quantity}</td><td style={cell}>{unitCost(i.unit_cost)}</td><td style={cell}>{money(i.line_cost)}</td>
            </tr>
          ))}
          <tr><td style={{ ...cell, fontWeight: 700 }} colSpan={5}>Total</td><td style={{ ...cell, fontWeight: 700 }}>{money(p.total_cost)}</td></tr>
        </tbody>
      </table>
      {p.notes && <p style={{ fontSize: 12 }}>Notes: {p.notes}</p>}
    </div>
  );
}
