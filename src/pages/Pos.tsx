import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, CheckCircle2, CreditCard, Minus, Percent, Plus, Printer, Search, ShoppingCart, Smartphone, Trash2, Wallet } from 'lucide-react';
import { Alert, Button, Dialog, Field, Input, cx, useToast } from '../components/ui';
import { printReceipt, ReceiptView } from '../components/Receipt';
import { useOnline } from '../components/Layout';
import { useAuth } from '../lib/auth';
import { toAppError } from '../lib/errors';
import { money } from '../lib/format';
import { cartTotals, discountLimit, fromCents, quickCashAmounts, toCents } from '../lib/money';
import { supabase } from '../lib/supabase';
import { PAYMENT_LABELS, type Category, type DiscountType, type PaymentMethod, type Sale, type StockRow } from '../lib/types';

interface CartState {
  lines: Array<{ productId: string; quantity: number }>;
  discountType: DiscountType;
  discountValue: number;
  saleId: string | null; // set when payment starts; reused on every retry
  uncertainSaleId: string | null; // a sale whose result never arrived
}

const EMPTY_CART: CartState = { lines: [], discountType: 'none', discountValue: 0, saleId: null, uncertainSaleId: null };
const CART_KEY = 'kat-pos-cart';

function loadCart(): CartState {
  try {
    const raw = localStorage.getItem(CART_KEY);
    if (raw) return { ...EMPTY_CART, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return EMPTY_CART;
}

const METHOD_ICONS = { cash: Banknote, card: CreditCard, ewallet: Smartphone, other: Wallet } as const;

export default function Pos() {
  const { profile, settings } = useAuth();
  const qc = useQueryClient();
  const online = useOnline();
  const toast = useToast();
  const searchRef = useRef<HTMLInputElement>(null);

  const [cart, setCartState] = useState<CartState>(loadCart);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string>('all');
  const [payOpen, setPayOpen] = useState(false);
  const [discountOpen, setDiscountOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false); // phones
  const [done, setDone] = useState<Sale | null>(null);

  const setCart = (updater: (c: CartState) => CartState) =>
    setCartState((c) => {
      const next = updater(c);
      try {
        localStorage.setItem(CART_KEY, JSON.stringify(next));
      } catch {
        /* storage full or blocked: the cart still works in memory */
      }
      return next;
    });

  const catalog = useQuery({
    queryKey: ['catalog', profile?.branch_id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('stock_report')
        .select('*')
        .eq('branch_id', profile!.branch_id)
        .eq('is_active', true)
        .order('name');
      if (error) throw error;
      return data as StockRow[];
    },
    refetchInterval: 30_000,
  });

  const categories = useQuery({
    queryKey: ['categories', 'active'],
    queryFn: async () => {
      const { data, error } = await supabase.from('categories').select('*').eq('is_active', true).order('sort_order').order('name');
      if (error) throw error;
      return data as Category[];
    },
  });

  // Live updates: refresh stock and prices when anything changes on another device.
  useEffect(() => {
    const channel = supabase
      .channel('pos-catalog')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'stock' }, () => void qc.invalidateQueries({ queryKey: ['catalog'] }))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, () => void qc.invalidateQueries({ queryKey: ['catalog'] }))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'categories' }, () => void qc.invalidateQueries({ queryKey: ['categories'] }))
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [qc]);

  // If a checkout's answer never arrived, find out whether it was saved before
  // anything else happens, so the customer is never charged twice.
  const uncertain = cart.uncertainSaleId;
  useEffect(() => {
    if (!uncertain || !online) return;
    let cancelled = false;
    const check = async () => {
      const { data, error } = await supabase.from('sales').select('*, items:sale_items(*)').eq('id', uncertain).maybeSingle();
      if (cancelled || error) return; // try again on the next tick
      if (data) {
        const sale = data as Sale;
        sale.items?.sort((a, b) => a.line_no - b.line_no);
        finished({ ...sale, cashier_name: profile?.full_name });
        toast.show('The last sale was saved.');
      } else {
        setCart((c) => ({ ...c, uncertainSaleId: null }));
      }
    };
    void check();
    const t = window.setInterval(check, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uncertain, online]);

  const byId = useMemo(() => new Map((catalog.data ?? []).map((p) => [p.product_id, p])), [catalog.data]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (catalog.data ?? []).filter(
      (p) =>
        (category === 'all' || p.category_id === category) &&
        (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.barcode ?? '').toLowerCase() === q),
    );
  }, [catalog.data, search, category]);

  const lines = cart.lines
    .map((l) => ({ ...l, product: byId.get(l.productId) }))
    .filter((l): l is typeof l & { product: StockRow } => !!l.product);
  const missing = cart.lines.length - lines.length;
  const totals = cartTotals(
    lines.map((l) => ({ productId: l.productId, price: l.product.price, quantity: l.quantity })),
    cart.discountType,
    cart.discountValue,
  );
  const itemCount = lines.reduce((s, l) => s + l.quantity, 0);

  function locked(): boolean {
    if (cart.uncertainSaleId) {
      toast.show('Checking whether the last sale went through…', 'red');
      return true;
    }
    return false;
  }

  function add(p: StockRow, qty = 1) {
    if (locked()) return;
    const inCart = cart.lines.find((l) => l.productId === p.product_id)?.quantity ?? 0;
    if (inCart + qty > p.quantity) {
      toast.show(p.quantity === 0 ? `${p.name} is out of stock.` : `Only ${p.quantity} of ${p.name} in stock.`, 'red');
      return;
    }
    setCart((c) => {
      const exists = c.lines.some((l) => l.productId === p.product_id);
      return {
        ...c,
        saleId: null,
        lines: exists ? c.lines.map((l) => (l.productId === p.product_id ? { ...l, quantity: l.quantity + qty } : l)) : [...c.lines, { productId: p.product_id, quantity: qty }],
      };
    });
  }

  function setQty(productId: string, quantity: number) {
    if (locked()) return;
    const p = byId.get(productId);
    if (p && quantity > p.quantity) {
      toast.show(`Only ${p.quantity} of ${p.name} in stock.`, 'red');
      quantity = p.quantity;
    }
    setCart((c) => ({
      ...c,
      saleId: null,
      lines: quantity <= 0 ? c.lines.filter((l) => l.productId !== productId) : c.lines.map((l) => (l.productId === productId ? { ...l, quantity } : l)),
    }));
  }

  function onSearchSubmit(e: FormEvent) {
    e.preventDefault();
    const q = search.trim().toLowerCase();
    if (!q) return;
    // A barcode scanner types the code and presses Enter.
    const exact = (catalog.data ?? []).find((p) => (p.barcode ?? '').toLowerCase() === q || p.sku.toLowerCase() === q);
    const pick = exact ?? (visible.length === 1 ? visible[0] : undefined);
    if (pick) {
      add(pick);
      setSearch('');
    } else if (visible.length === 0) {
      toast.show('No product matches that code.', 'red');
    }
  }

  function startPayment() {
    setCart((c) => ({ ...c, saleId: c.saleId ?? crypto.randomUUID() }));
    setPayOpen(true);
  }

  function finished(sale: Sale) {
    setPayOpen(false);
    setCartOpen(false);
    setDone(sale);
    setCart(() => EMPTY_CART);
    void qc.invalidateQueries({ queryKey: ['catalog'] });
    void qc.invalidateQueries({ queryKey: ['sales'] });
  }

  function newSale() {
    setDone(null);
    setTimeout(() => searchRef.current?.focus(), 0);
  }

  const cartPanel = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <h2 className="font-semibold">Current sale</h2>
        <span className="text-sm text-slate-500">{itemCount} {itemCount === 1 ? 'item' : 'items'}</span>
      </div>
      <ul className="flex-1 divide-y divide-slate-100 overflow-y-auto">
        {lines.length === 0 && <li className="px-4 py-10 text-center text-sm text-slate-500">Scan or tap a product to add it.</li>}
        {lines.map((l) => (
          <li key={l.productId} className="flex items-center gap-2 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{l.product.name}</p>
              <p className="text-xs text-slate-500 tabular-nums">{money(l.product.price)} each</p>
            </div>
            <div className="flex items-center">
              <button onClick={() => setQty(l.productId, l.quantity - 1)} className="grid size-10 place-items-center rounded-lg text-slate-600 hover:bg-slate-100" aria-label={`One less ${l.product.name}`}>
                <Minus className="size-4" />
              </button>
              <input
                value={l.quantity}
                inputMode="numeric"
                aria-label={`Quantity of ${l.product.name}`}
                onChange={(e) => {
                  const n = parseInt(e.target.value.replace(/\D/g, '') || '0', 10);
                  setQty(l.productId, Math.min(n, 100000));
                }}
                className="w-12 rounded-md border-0 text-center text-sm font-semibold tabular-nums ring-1 ring-slate-200 focus:ring-2 focus:ring-brand-600"
              />
              <button onClick={() => setQty(l.productId, l.quantity + 1)} className="grid size-10 place-items-center rounded-lg text-slate-600 hover:bg-slate-100" aria-label={`One more ${l.product.name}`}>
                <Plus className="size-4" />
              </button>
            </div>
            <p className="w-20 text-right text-sm font-medium tabular-nums">{money(fromCents(toCents(l.product.price) * l.quantity))}</p>
            <button onClick={() => setQty(l.productId, 0)} className="grid size-9 place-items-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label={`Remove ${l.product.name}`}>
              <Trash2 className="size-4" />
            </button>
          </li>
        ))}
      </ul>
      {cart.uncertainSaleId && <div className="px-4 pb-2"><Alert tone="amber">Checking whether the last sale went through…</Alert></div>}
      {missing > 0 && <p className="px-4 pb-2 text-xs text-amber-700">{missing} item(s) were removed because they are no longer for sale.</p>}
      <div className="space-y-1 border-t border-slate-200 px-4 py-3 text-sm">
        <div className="flex justify-between"><span className="text-slate-600">Subtotal</span><span className="tabular-nums">{money(fromCents(totals.subtotal))}</span></div>
        <div className="flex justify-between">
          <span className="text-slate-600">Discount{cart.discountType === 'percent' ? ` (${cart.discountValue}%)` : ''}</span>
          <span className="tabular-nums">{totals.discount ? `−${money(fromCents(totals.discount))}` : money(0)}</span>
        </div>
        <div className="flex justify-between pt-1 text-xl font-semibold"><span>Total</span><span className="tabular-nums">{money(fromCents(totals.total))}</span></div>
      </div>
      <div className="grid grid-cols-2 gap-2 px-4 pb-3">
        <Button icon={<Percent className="size-4" />} onClick={() => setDiscountOpen(true)} disabled={lines.length === 0 || !!cart.uncertainSaleId}>Discount</Button>
        <Button variant="ghost" onClick={() => setCart(() => EMPTY_CART)} disabled={cart.lines.length === 0 || !!cart.uncertainSaleId}>Clear</Button>
      </div>
      <div className="px-4 pb-4">
        <Button variant="primary" size="lg" className="w-full" onClick={startPayment} disabled={lines.length === 0 || !online}>
          {online ? `Charge ${money(fromCents(totals.total))}` : 'Offline: cannot charge'}
        </Button>
      </div>
    </div>
  );

  return (
    <div className="-mx-4 -mt-5 md:-mx-8 md:-mb-8">
      <div className="flex md:h-[calc(100dvh)]">
        {/* Products */}
        <section className="flex min-w-0 flex-1 flex-col px-4 pt-4 md:px-6">
          <form onSubmit={onSearchSubmit} className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-slate-400" aria-hidden />
            <Input
              ref={searchRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search or scan a barcode…"
              className="pl-10 text-lg"
              autoFocus
              aria-label="Search products or scan a barcode"
            />
          </form>
          <div className="mt-3 flex gap-2 overflow-x-auto pb-2" role="tablist" aria-label="Categories">
            {[{ id: 'all', name: 'All' }, ...(categories.data ?? [])].map((c) => (
              <button
                key={c.id}
                role="tab"
                aria-selected={category === c.id}
                onClick={() => setCategory(c.id)}
                className={cx('min-h-10 shrink-0 rounded-full px-4 text-sm font-medium ring-1 ring-inset', category === c.id ? 'bg-slate-900 text-white ring-slate-900' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50')}
              >
                {c.name}
              </button>
            ))}
          </div>
          {catalog.error && <Alert>{toAppError(catalog.error).message}</Alert>}
          <div className="grid flex-1 auto-rows-min grid-cols-2 gap-3 overflow-y-auto pb-28 pt-1 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 md:pb-6">
            {catalog.isPending && <p className="col-span-full py-10 text-center text-sm text-slate-500">Loading products…</p>}
            {!catalog.isPending && visible.length === 0 && <p className="col-span-full py-10 text-center text-sm text-slate-500">No products found.</p>}
            {visible.map((p) => {
              const out = p.quantity <= 0;
              return (
                <button
                  key={p.product_id}
                  onClick={() => add(p)}
                  disabled={out}
                  className="flex min-h-24 flex-col justify-between rounded-xl bg-white p-3 text-left ring-1 ring-slate-200 transition hover:ring-brand-500 active:scale-[0.98] disabled:opacity-50"
                >
                  <span className="line-clamp-2 text-sm font-medium text-slate-900">{p.name}</span>
                  <span className="mt-2 flex items-end justify-between gap-1">
                    <span className="text-base font-semibold tabular-nums">{money(p.price)}</span>
                    <span className={cx('text-xs', out ? 'font-medium text-red-600' : p.is_low ? 'font-medium text-amber-700' : 'text-slate-500')}>
                      {out ? 'Out' : `${p.quantity} left`}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Cart: tablets and computers */}
        <aside className="hidden w-[24rem] shrink-0 border-l border-slate-200 bg-white md:block">{cartPanel}</aside>
      </div>

      {/* Cart bar: phones */}
      <div className="fixed inset-x-0 bottom-16 z-30 px-3 pb-[env(safe-area-inset-bottom)] md:hidden">
        <button onClick={() => setCartOpen(true)} className="flex w-full items-center justify-between rounded-xl bg-slate-900 px-4 py-3.5 text-white shadow-lg">
          <span className="flex items-center gap-2"><ShoppingCart className="size-5" /> {itemCount} {itemCount === 1 ? 'item' : 'items'}</span>
          <span className="text-lg font-semibold tabular-nums">{money(fromCents(totals.total))}</span>
        </button>
      </div>
      <Dialog open={cartOpen} onClose={() => setCartOpen(false)} title="Cart">
        <div className="-mx-5 -my-4">{cartPanel}</div>
      </Dialog>

      <DiscountDialog
        open={discountOpen}
        onClose={() => setDiscountOpen(false)}
        current={{ type: cart.discountType, value: cart.discountValue }}
        subtotalCents={totals.subtotal}
        limitPercent={profile?.role === 'cashier' ? Number(settings.cashier_discount_limit) : null}
        onApply={(type, value) => {
          setCart((c) => ({ ...c, discountType: type, discountValue: value, saleId: null }));
          setDiscountOpen(false);
        }}
      />

      {payOpen && cart.saleId && (
        <PaymentDialog
          saleId={cart.saleId}
          totals={totals}
          cart={cart}
          methods={settings.payment_methods}
          onClose={() => setPayOpen(false)}
          onDone={finished}
          onStale={() => void qc.invalidateQueries({ queryKey: ['catalog'] })}
          onUncertain={() => setCart((c) => ({ ...c, uncertainSaleId: c.saleId }))}
        />
      )}

      <Dialog open={!!done} onClose={newSale} title="Sale complete">
        {done && (
          <div className="space-y-5 text-center">
            <CheckCircle2 className="mx-auto size-12 text-emerald-600" aria-hidden />
            {done.change_given != null ? (
              <div>
                <p className="text-sm text-slate-500">Change due</p>
                <p className="text-4xl font-bold tabular-nums">{money(done.change_given)}</p>
              </div>
            ) : (
              <p className="text-lg">Paid {money(done.total)} by {PAYMENT_LABELS[done.payment_method]}</p>
            )}
            <p className="text-sm text-slate-500">Receipt #{String(done.receipt_no).padStart(6, '0')}</p>
            <div className="grid grid-cols-2 gap-3">
              <Button size="lg" icon={<Printer className="size-5" />} onClick={() => printReceipt(<ReceiptView sale={done} settings={settings} />, settings.receipt_width)}>
                Print receipt
              </Button>
              <Button size="lg" variant="primary" onClick={newSale} autoFocus>New sale</Button>
            </div>
          </div>
        )}
      </Dialog>
      {toast.node}
    </div>
  );
}

function DiscountDialog({
  open, onClose, current, subtotalCents, limitPercent, onApply,
}: {
  open: boolean;
  onClose: () => void;
  current: { type: DiscountType; value: number };
  subtotalCents: number;
  limitPercent: number | null;
  onApply: (type: DiscountType, value: number) => void;
}) {
  const [type, setType] = useState<'percent' | 'amount'>(current.type === 'amount' ? 'amount' : 'percent');
  const [value, setValue] = useState(current.value ? String(current.value) : '');
  useEffect(() => {
    if (open) {
      setType(current.type === 'amount' ? 'amount' : 'percent');
      setValue(current.value ? String(current.value) : '');
    }
  }, [open, current.type, current.value]);

  const n = Number(value || 0);
  const preview = cartTotals([{ productId: 'x', price: fromCents(subtotalCents), quantity: 1 }], type, n);
  let error: string | null = null;
  if (!Number.isFinite(n) || n < 0) error = 'Enter a number of zero or more.';
  else if (type === 'percent' && n > 100) error = 'A percentage cannot be more than 100.';
  else if (limitPercent !== null && preview.discount > discountLimit(subtotalCents, limitPercent))
    error = `Cashiers can discount up to ${limitPercent}%. Ask a manager to make this sale.`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Discount"
      footer={
        <>
          <Button variant="ghost" onClick={() => onApply('none', 0)}>Remove discount</Button>
          <Button variant="primary" disabled={!!error} onClick={() => onApply(n > 0 ? type : 'none', Math.round(n * 100) / 100)}>Apply</Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <Button variant={type === 'percent' ? 'primary' : 'secondary'} onClick={() => setType('percent')}>Percent (%)</Button>
          <Button variant={type === 'amount' ? 'primary' : 'secondary'} onClick={() => setType('amount')}>Amount</Button>
        </div>
        <Field label={type === 'percent' ? 'Discount percent' : 'Discount amount'} error={error} hint={limitPercent !== null ? `Your limit is ${limitPercent}%.` : undefined}>
          <Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d.]/g, ''))} autoFocus />
        </Field>
        <p className="text-sm text-slate-600">
          Discount: <strong className="tabular-nums">{money(fromCents(preview.discount))}</strong> · New total: <strong className="tabular-nums">{money(fromCents(preview.total))}</strong>
        </p>
      </div>
    </Dialog>
  );
}

function PaymentDialog({
  saleId, totals, cart, methods, onClose, onDone, onStale, onUncertain,
}: {
  saleId: string;
  totals: { subtotal: number; discount: number; total: number };
  cart: CartState;
  methods: PaymentMethod[];
  onClose: () => void;
  onDone: (sale: Sale) => void;
  onStale: () => void;
  onUncertain: () => void;
}) {
  const [method, setMethod] = useState<PaymentMethod>(methods.includes('cash') ? 'cash' : methods[0]);
  const [cash, setCash] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cashCents = toCents(cash || 0);
  const changeCents = cashCents - totals.total;
  const canConfirm = method !== 'cash' || (cash !== '' && changeCents >= 0);

  async function confirm() {
    setBusy(true);
    setError(null);
    const payload = {
      id: saleId,
      items: cart.lines.map((l) => ({ product_id: l.productId, quantity: l.quantity })),
      discount_type: cart.discountType,
      discount_value: cart.discountValue,
      payment_method: method,
      payment_reference: method === 'cash' ? null : reference,
      cash_received: method === 'cash' ? fromCents(cashCents) : null,
      expected_total: fromCents(totals.total),
    };
    // Retrying with the same sale id is safe: the database saves it only once.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { data, error: err } = await supabase.rpc('checkout', { p_sale: payload });
      if (!err) {
        setBusy(false);
        onDone(data as Sale);
        return;
      }
      const e = toAppError(err);
      if (e.network && attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt * 1500));
        continue;
      }
      setBusy(false);
      if (e.network) {
        onUncertain();
        setError('The connection dropped, so we could not confirm the sale. Press Confirm again: the sale will not be charged twice.');
      } else {
        if (['PRICE_CHANGED', 'INSUFFICIENT_STOCK', 'PRODUCT_INACTIVE', 'PRODUCT_NOT_FOUND'].includes(e.code ?? '')) onStale();
        setError(e.message);
      }
      return;
    }
  }

  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title={`Charge ${money(fromCents(totals.total))}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Back</Button>
          <Button variant="primary" size="lg" onClick={confirm} loading={busy} disabled={!canConfirm}>Confirm sale</Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {methods.map((m) => {
            const Icon = METHOD_ICONS[m];
            return (
              <button
                key={m}
                onClick={() => setMethod(m)}
                aria-pressed={method === m}
                className={cx('flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl text-sm font-medium ring-1 ring-inset', method === m ? 'bg-brand-50 text-brand-700 ring-2 ring-brand-600' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50')}
              >
                <Icon className="size-5" aria-hidden /> {PAYMENT_LABELS[m]}
              </button>
            );
          })}
        </div>

        {method === 'cash' ? (
          <div className="space-y-3">
            <Field label="Cash received">
              <Input inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value.replace(/[^\d.]/g, ''))} className="text-2xl font-semibold tabular-nums" autoFocus placeholder="0.00" />
            </Field>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {quickCashAmounts(totals.total).map((c) => (
                <Button key={c} onClick={() => setCash(fromCents(c).toFixed(2))}>{c === totals.total ? 'Exact' : money(fromCents(c))}</Button>
              ))}
            </div>
            <div className="rounded-xl bg-slate-50 p-4 text-center">
              <p className="text-sm text-slate-500">Change</p>
              <p className={cx('text-4xl font-bold tabular-nums', changeCents < 0 && cash !== '' ? 'text-red-600' : 'text-slate-900')}>
                {cash === '' ? '—' : changeCents < 0 ? `Short ${money(fromCents(-changeCents))}` : money(fromCents(changeCents))}
              </p>
            </div>
          </div>
        ) : (
          <Field label="Reference number (optional)" hint="Take the payment on the terminal or phone first, then record it here.">
            <Input value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} autoFocus />
          </Field>
        )}

        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}
