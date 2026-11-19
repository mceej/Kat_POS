import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { ArrowLeft, Ban, Printer, Undo2 } from 'lucide-react';
import { printReceipt, ReceiptView, RefundSlipView } from '../components/Receipt';
import { Alert, Badge, Button, Card, Dialog, Field, Input, PageHeader, Spinner, Table, Td, Textarea, Th } from '../components/ui';
import { useAuth } from '../lib/auth';
import { toAppError } from '../lib/errors';
import { dateTime, money, receiptNo, storeToday } from '../lib/format';
import { fromCents, toCents } from '../lib/money';
import { supabase } from '../lib/supabase';
import { PAYMENT_LABELS, type Refund, type Sale, type SaleItem } from '../lib/types';

type FullSale = Omit<Sale, 'items'> & {
  items: Array<SaleItem & { cost: { unit_cost: number } | null }>;
  cashier: { full_name: string } | null;
  voider: { full_name: string } | null;
  refunds: Array<Refund & { items: Array<{ id: string; sale_item_id: string; quantity: number; amount: number; back_to_stock: boolean }>; by: { full_name: string } | null }>;
};

export default function SaleDetail() {
  const { id } = useParams();
  const { can, settings } = useAuth();
  const qc = useQueryClient();
  const [voidOpen, setVoidOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const sale = useQuery({
    queryKey: ['sales', 'detail', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('sales')
        .select('*, items:sale_items(*, cost:sale_item_costs(unit_cost)), cashier:profiles!sales_cashier_id_fkey(full_name), voider:profiles!sales_voided_by_fkey(full_name), refunds(*, items:refund_items(*), by:profiles!refunds_created_by_fkey(full_name))')
        .eq('id', id!)
        .maybeSingle();
      if (error) throw error;
      if (data) {
        (data as FullSale).items.sort((a, b) => a.line_no - b.line_no);
        (data as FullSale).refunds.sort((a, b) => a.refund_no - b.refund_no);
      }
      return data as FullSale | null;
    },
  });

  if (sale.isPending) return <Spinner />;
  if (sale.error) return <Alert>{toAppError(sale.error).message}</Alert>;
  const s = sale.data;
  if (!s) return <Alert>Sale not found, or you do not have access to it.</Alert>;

  const manager = can('admin', 'manager');
  const refundable = s.items.some((i) => i.refunded_quantity < i.quantity);
  const canVoid = manager && s.status === 'completed' && Number(s.refunded_total) === 0 && s.business_date === storeToday();
  const canRefund = manager && s.status === 'completed' && refundable;
  const asReceipt: Sale = { ...s, cashier_name: s.cashier?.full_name };
  const itemName = (sid: string) => s.items.find((i) => i.id === sid)?.product_name ?? '';

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['sales'] });
    void qc.invalidateQueries({ queryKey: ['catalog'] });
  };

  return (
    <div className="mx-auto max-w-4xl">
      <Link to="/sales" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ArrowLeft className="size-4" /> Sales</Link>
      <PageHeader
        title={`Receipt #${receiptNo(s.receipt_no)}`}
        description={`${dateTime(s.created_at)} · ${s.cashier?.full_name ?? ''}`}
        actions={
          <>
            <Button icon={<Printer className="size-4" />} onClick={() => printReceipt(<ReceiptView sale={asReceipt} settings={settings} reprint />, settings.receipt_width)}>Reprint</Button>
            {canRefund && <Button icon={<Undo2 className="size-4" />} onClick={() => setRefundOpen(true)}>Refund</Button>}
            {canVoid && <Button variant="danger" icon={<Ban className="size-4" />} onClick={() => setVoidOpen(true)}>Void sale</Button>}
          </>
        }
      />
      {message && <div className="mb-4"><Alert tone="green">{message}</Alert></div>}
      {s.status === 'voided' && (
        <div className="mb-4"><Alert tone="amber">Voided {dateTime(s.voided_at)} by {s.voider?.full_name}. Reason: {s.void_reason}</Alert></div>
      )}

      <Card>
        <Table>
          <thead className="bg-slate-50"><tr><Th>Item</Th><Th right>Price</Th><Th right>Qty</Th><Th right>Total</Th><Th right>Refunded</Th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {s.items.map((i) => (
              <tr key={i.id}>
                <Td><div className="font-medium">{i.product_name}</div><div className="text-xs text-slate-500">{i.sku}</div></Td>
                <Td right>{money(i.unit_price)}</Td>
                <Td right>{i.quantity}</Td>
                <Td right>{money(i.line_total)}</Td>
                <Td right>{i.refunded_quantity > 0 ? `${i.refunded_quantity} · ${money(i.refunded_amount)}` : '—'}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <dl className="space-y-1 border-t border-slate-200 px-4 py-3 text-sm">
          <div className="flex justify-between"><dt className="text-slate-600">Subtotal</dt><dd className="tabular-nums">{money(s.subtotal)}</dd></div>
          {Number(s.discount) > 0 && <div className="flex justify-between"><dt className="text-slate-600">Discount{s.discount_type === 'percent' ? ` (${Number(s.discount_value)}%)` : ''}</dt><dd className="tabular-nums">−{money(s.discount)}</dd></div>}
          <div className="flex justify-between text-base font-semibold"><dt>Total</dt><dd className="tabular-nums">{money(s.total)}</dd></div>
          <div className="flex justify-between"><dt className="text-slate-600">Paid by</dt><dd>{PAYMENT_LABELS[s.payment_method]}{s.payment_reference ? ` · ${s.payment_reference}` : ''}</dd></div>
          {s.cash_received != null && <div className="flex justify-between"><dt className="text-slate-600">Cash received / change</dt><dd className="tabular-nums">{money(s.cash_received)} / {money(s.change_given)}</dd></div>}
          {manager && s.items.some((i) => i.cost) && (() => {
            const costed = s.items.filter((i) => i.cost);
            const cost = costed.reduce((sum, i) => sum + i.quantity * Number(i.cost!.unit_cost), 0);
            const net = costed.reduce((sum, i) => sum + Number(i.net_total), 0);
            return (
              <div className="flex justify-between text-emerald-800">
                <dt>Profit on this sale{costed.length < s.items.length ? ' (items with a cost)' : ''}, before refunds</dt>
                <dd className="tabular-nums">{money(net - cost)} (cost {money(cost)})</dd>
              </div>
            );
          })()}
          {Number(s.refunded_total) > 0 && <div className="flex justify-between text-amber-800"><dt>Refunded</dt><dd className="tabular-nums">{money(s.refunded_total)}</dd></div>}
        </dl>
      </Card>

      {s.refunds.length > 0 && (
        <Card className="mt-4">
          <h2 className="border-b border-slate-200 px-4 py-3 font-semibold">Refunds</h2>
          <ul className="divide-y divide-slate-100">
            {s.refunds.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <div>
                  <p className="font-medium">Refund #{receiptNo(r.refund_no)} · {money(r.total)}</p>
                  <p className="text-slate-500">{dateTime(r.created_at)} · {r.by?.full_name} · {r.reason}</p>
                  <p className="text-slate-500">{r.items.map((i) => `${i.quantity} × ${itemName(i.sale_item_id)}${i.back_to_stock ? '' : ' (not restocked)'}`).join(', ')}</p>
                </div>
                <Button size="sm" icon={<Printer className="size-4" />} onClick={() => printReceipt(
                  <RefundSlipView settings={settings} refund={{ ...r, receipt_no: s.receipt_no, created_by_name: r.by?.full_name, items: r.items.map((i) => ({ ...i, product_name: itemName(i.sale_item_id) })) }} />,
                  settings.receipt_width)}>Print slip</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <VoidDialog open={voidOpen} onClose={() => setVoidOpen(false)} sale={s} onDone={() => { setVoidOpen(false); setMessage('The sale was voided and its stock returned.'); refresh(); }} />
      {refundOpen && <RefundDialog sale={s} onClose={() => setRefundOpen(false)} onDone={(r) => {
        setRefundOpen(false);
        setMessage(`Refund #${receiptNo(r.refund_no)} saved: ${money(r.total)} to give back by ${PAYMENT_LABELS[r.payment_method]}.`);
        refresh();
        printReceipt(<RefundSlipView refund={r} settings={settings} />, settings.receipt_width);
      }} />}
    </div>
  );
}

function VoidDialog({ open, onClose, sale, onDone }: { open: boolean; onClose: () => void; sale: Sale; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.rpc('void_sale', { p_sale_id: sale.id, p_reason: reason });
    setBusy(false);
    if (err) setError(toAppError(err).message);
    else onDone();
  }
  return (
    <Dialog open={open} onClose={onClose} title={`Void receipt #${receiptNo(sale.receipt_no)}?`} footer={
      <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={submit}>Void sale</Button></>
    }>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">The whole sale of {money(sale.total)} is cancelled and all items go back into stock. This is recorded with your name.</p>
        <Field label="Reason"><Textarea rows={2} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}

function RefundDialog({ sale, onClose, onDone }: { sale: FullSale; onClose: () => void; onDone: (r: Refund) => void }) {
  const [qty, setQty] = useState<Record<string, number>>({});
  const [restock, setRestock] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refundId = useMemo(() => crypto.randomUUID(), []);

  const remaining = (i: SaleItem) => i.quantity - i.refunded_quantity;
  // Same rule as the database: the last units take whatever is left.
  const estimate = sale.items.reduce((sum, i) => {
    const q = qty[i.id] ?? 0;
    if (!q) return sum;
    if (q === remaining(i)) return sum + toCents(i.net_total) - toCents(i.refunded_amount);
    return sum + Math.round((toCents(i.net_total) * q) / i.quantity);
  }, 0);
  const chosen = Object.values(qty).some((q) => q > 0);

  async function submit() {
    setBusy(true);
    setError(null);
    const items = sale.items.filter((i) => (qty[i.id] ?? 0) > 0).map((i) => ({ sale_item_id: i.id, quantity: qty[i.id], back_to_stock: restock[i.id] ?? true }));
    const { data, error: err } = await supabase.rpc('refund_sale', { p_refund: { id: refundId, sale_id: sale.id, reason, items } });
    setBusy(false);
    if (err) setError(toAppError(err).message);
    else onDone(data as Refund);
  }

  return (
    <Dialog open onClose={onClose} wide title={`Refund from receipt #${receiptNo(sale.receipt_no)}`} footer={
      <><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!chosen || reason.trim().length < 3} onClick={submit}>Refund {money(fromCents(estimate))}</Button></>
    }>
      <div className="space-y-4">
        <Table>
          <thead><tr><Th>Item</Th><Th right>Can refund</Th><Th right>Refund qty</Th><Th>Back on shelf?</Th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {sale.items.map((i) => (
              <tr key={i.id}>
                <Td>{i.product_name}</Td>
                <Td right>{remaining(i)}</Td>
                <Td right>
                  <Input type="number" min={0} max={remaining(i)} disabled={remaining(i) === 0} value={qty[i.id] ?? 0} className="ml-auto w-20 text-right"
                    aria-label={`Refund quantity for ${i.product_name}`}
                    onChange={(e) => setQty({ ...qty, [i.id]: Math.max(0, Math.min(remaining(i), parseInt(e.target.value || '0', 10) || 0)) })} />
                </Td>
                <Td>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" className="size-5 rounded" checked={restock[i.id] ?? true} disabled={remaining(i) === 0} onChange={(e) => setRestock({ ...restock, [i.id]: e.target.checked })} />
                    {(restock[i.id] ?? true) ? 'Yes' : 'No, damaged'}
                  </label>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <Field label="Reason"><Textarea rows={2} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></Field>
        <p className="text-sm text-slate-600">Give the customer <strong>{money(fromCents(estimate))}</strong> back by {PAYMENT_LABELS[sale.payment_method]}, the way they paid. <Badge>Recorded with your name</Badge></p>
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}
