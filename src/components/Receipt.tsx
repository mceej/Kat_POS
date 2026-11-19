import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { Settings } from '../lib/auth';
import { dateTime, money, receiptNo } from '../lib/format';
import { PAYMENT_LABELS, type Refund, type Sale } from '../lib/types';

function Line({ left, right, bold }: { left: string; right: string; bold?: boolean }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontWeight: bold ? 700 : 400 }}>
      <span>{left}</span>
      <span style={{ whiteSpace: 'nowrap' }}>{right}</span>
    </div>
  );
}

const rule = <div style={{ borderTop: '1px dashed #000', margin: '6px 0' }} />;

export function ReceiptView({ sale, settings, reprint }: { sale: Sale; settings: Settings; reprint?: boolean }) {
  return (
    <div style={{ fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: settings.receipt_width === '58mm' ? 10 : 12, lineHeight: 1.35, color: '#000' }}>
      <div style={{ textAlign: 'center' }}>
        <div style={{ fontSize: '1.3em', fontWeight: 700 }}>{settings.store_name}</div>
        {settings.store_address && <div>{settings.store_address}</div>}
        {settings.store_phone && <div>{settings.store_phone}</div>}
        {reprint && <div style={{ fontWeight: 700, marginTop: 4 }}>*** REPRINT ***</div>}
        {sale.status === 'voided' && <div style={{ fontWeight: 700, marginTop: 4 }}>*** VOIDED ***</div>}
      </div>
      {rule}
      <Line left={`Receipt #${receiptNo(sale.receipt_no)}`} right="" />
      <div>{dateTime(sale.created_at)}</div>
      {sale.cashier_name && <div>Cashier: {sale.cashier_name}</div>}
      {rule}
      {(sale.items ?? []).map((i) => (
        <div key={i.id} style={{ marginBottom: 3 }}>
          <div>{i.product_name}</div>
          <Line left={`  ${i.quantity} x ${money(i.unit_price)}`} right={money(i.line_total)} />
        </div>
      ))}
      {rule}
      <Line left="Subtotal" right={money(sale.subtotal)} />
      {Number(sale.discount) > 0 && (
        <Line left={sale.discount_type === 'percent' ? `Discount (${Number(sale.discount_value)}%)` : 'Discount'} right={`-${money(sale.discount)}`} />
      )}
      <Line left="TOTAL" right={money(sale.total)} bold />
      {rule}
      <Line left={`Paid by ${PAYMENT_LABELS[sale.payment_method]}`} right={sale.cash_received != null ? money(sale.cash_received) : money(sale.total)} />
      {sale.payment_reference && <div>Ref: {sale.payment_reference}</div>}
      {sale.change_given != null && <Line left="Change" right={money(sale.change_given)} bold />}
      {settings.receipt_footer && (
        <>
          {rule}
          <div style={{ textAlign: 'center' }}>{settings.receipt_footer}</div>
        </>
      )}
    </div>
  );
}

export function RefundSlipView({ refund, settings }: { refund: Refund; settings: Settings }) {
  return (
    <div style={{ fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: settings.receipt_width === '58mm' ? 10 : 12, lineHeight: 1.35, color: '#000' }}>
      <div style={{ textAlign: 'center' }}>
        <div style={{ fontSize: '1.3em', fontWeight: 700 }}>{settings.store_name}</div>
        <div style={{ fontWeight: 700, marginTop: 4 }}>REFUND</div>
      </div>
      {rule}
      <div>Refund #{receiptNo(refund.refund_no)}</div>
      <div>For receipt #{receiptNo(refund.receipt_no ?? 0)}</div>
      <div>{dateTime(refund.created_at)}</div>
      {refund.created_by_name && <div>By: {refund.created_by_name}</div>}
      {rule}
      {(refund.items ?? []).map((i) => (
        <Line key={i.id} left={`${i.quantity} x ${i.product_name}`} right={money(i.amount)} />
      ))}
      {rule}
      <Line left={`Refunded (${PAYMENT_LABELS[refund.payment_method]})`} right={money(refund.total)} bold />
      <div>Reason: {refund.reason}</div>
    </div>
  );
}

/** Renders a receipt into the print area, opens the print dialog, then clears it. */
export function printReceipt(node: ReactNode, width: '58mm' | '80mm' | 'A4') {
  const host = document.getElementById('print-area');
  if (!host) return;
  const style = document.createElement('style');
  style.textContent = width === 'A4'
    ? '@page { size: A4; margin: 15mm; } #print-area { width: auto; }'
    : `@page { size: ${width} auto; margin: 3mm; } #print-area { width: ${width === '58mm' ? '52mm' : '72mm'}; }`;
  document.head.appendChild(style);
  const root = createRoot(host);
  flushSync(() => root.render(node));
  const cleanup = () => {
    root.unmount();
    style.remove();
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  window.print();
}
