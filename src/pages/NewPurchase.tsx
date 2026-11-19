import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { ArrowLeft, PackagePlus, Plus, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, Card, Field, Input, PageHeader, Select, Table, Td, Th, cx } from '../components/ui';
import { useAuth } from '../lib/auth';
import { toAppError } from '../lib/errors';
import { money, storeToday } from '../lib/format';
import { fromCents, toCents } from '../lib/money';
import { supabase } from '../lib/supabase';
import type { Purchase, StockRow } from '../lib/types';
import { useStock } from './Inventory';
import { useCategories } from './Products';
import { SupplierDialog, useSuppliers } from './Suppliers';

interface NewProduct {
  name: string;
  sku: string;
  barcode: string;
  category_id: string;
  price: string;
}

interface Line {
  key: string;
  productId: string | null; // an existing product…
  newProduct: NewProduct | null; // …or one created by this purchase
  packs: string;
  packSize: string;
  costMode: 'each' | 'total'; // the cost typed is per pack, or for the whole line
  cost: string;
  updatePrice: boolean;
  newPrice: string;
}

interface Draft {
  id: string; // reused on every retry, so a purchase is saved once
  supplierId: string;
  supplierRef: string;
  date: string;
  notes: string;
  lines: Line[];
}

const DRAFT_KEY = 'kat-pos-purchase-draft';
const blankDraft = (): Draft => ({ id: crypto.randomUUID(), supplierId: '', supplierRef: '', date: storeToday(), notes: '', lines: [] });

function loadDraft(): Draft {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return { ...blankDraft(), ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return blankDraft();
}

const whole = (v: string) => (/^\d+$/.test(v.trim()) ? parseInt(v, 10) : NaN);
const amount = (v: string) => (v.trim() !== '' && /^\d*\.?\d*$/.test(v.trim()) ? Number(v) : NaN);

/** Everything worked out for one line; cents are whole numbers. */
function compute(l: Line, product: StockRow | undefined, markup: number) {
  const packs = whole(l.packs);
  const size = whole(l.packSize || '1');
  const units = packs * size;
  const cost = amount(l.cost);
  const lineCents = Number.isFinite(cost) && packs > 0 ? (l.costMode === 'each' ? Math.round(toCents(cost) * packs) : toCents(cost)) : NaN;
  const unitCost = units > 0 && Number.isFinite(lineCents) ? fromCents(lineCents) / units : NaN;
  const currentPrice = product ? Number(product.price) : amount(l.newProduct?.price ?? '');
  const price = l.updatePrice && !l.newProduct ? amount(l.newPrice) : currentPrice;
  const margin = Number.isFinite(price) && price > 0 && Number.isFinite(unitCost) ? ((price - unitCost) / price) * 100 : NaN;
  // A suggested selling price: cost plus the usual markup, rounded up to the next 50 centavos.
  const suggested = Number.isFinite(unitCost) ? Math.ceil(unitCost * (1 + markup / 100) * 2) / 2 : NaN;
  const problems: string[] = [];
  if (!(packs > 0)) problems.push('Enter a quantity.');
  if (!(size > 0)) problems.push('Pack size must be 1 or more.');
  if (!Number.isFinite(lineCents)) problems.push('Enter what was paid (0 if free).');
  if (l.newProduct) {
    if (!l.newProduct.name.trim()) problems.push('Name the new product.');
    if (!Number.isFinite(amount(l.newProduct.price))) problems.push('Give it a selling price.');
    if (l.newProduct.sku.trim() && /\s/.test(l.newProduct.sku.trim())) problems.push('The SKU cannot contain spaces.');
  }
  if (l.updatePrice && !l.newProduct && !Number.isFinite(amount(l.newPrice))) problems.push('Enter the new selling price.');
  return { packs, size, units, lineCents, unitCost, price, margin, suggested, problems };
}

export default function NewPurchase() {
  const { settings } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const stock = useStock();
  const categories = useCategories();
  const suppliers = useSuppliers();
  const [draft, setDraftState] = useState<Draft>(loadDraft);
  const [find, setFind] = useState('');
  const [addingSupplier, setAddingSupplier] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showProblems, setShowProblems] = useState(false);
  const findRef = useRef<HTMLInputElement>(null);
  const markup = Number(settings.default_markup_percent) || 0;

  const setDraft = (fn: (d: Draft) => Draft) =>
    setDraftState((d) => {
      const next = fn(d);
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify(next));
      } catch {
        /* the draft still works in memory */
      }
      return next;
    });
  const setLine = (key: string, patch: Partial<Line>) => setDraft((d) => ({ ...d, lines: d.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));
  const setNew = (key: string, patch: Partial<NewProduct>) =>
    setDraft((d) => ({ ...d, lines: d.lines.map((l) => (l.key === key && l.newProduct ? { ...l, newProduct: { ...l.newProduct, ...patch } } : l)) }));

  const byId = useMemo(() => new Map((stock.data ?? []).map((p) => [p.product_id, p])), [stock.data]);
  const matches = useMemo(() => {
    const q = find.trim().toLowerCase();
    if (!q) return [];
    return (stock.data ?? [])
      .filter((p) => !draft.lines.some((l) => l.productId === p.product_id) && (p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.barcode ?? '').toLowerCase() === q))
      .sort((a, b) => Number(b.is_active) - Number(a.is_active))
      .slice(0, 8);
  }, [find, stock.data, draft.lines]);

  const blankLine = (): Omit<Line, 'productId' | 'newProduct'> => ({ key: crypto.randomUUID(), packs: '', packSize: '1', costMode: 'each', cost: '', updatePrice: false, newPrice: '' });
  function addExisting(p: StockRow) {
    setDraft((d) => ({ ...d, lines: [...d.lines, { ...blankLine(), productId: p.product_id, newProduct: null }] }));
    setFind('');
  }
  function addNew() {
    setDraft((d) => ({ ...d, lines: [...d.lines, { ...blankLine(), productId: null, newProduct: { name: find.trim(), sku: '', barcode: '', category_id: '', price: '' } }] }));
    setFind('');
  }

  const computed = draft.lines.map((l) => ({ line: l, product: l.productId ? byId.get(l.productId) : undefined, c: compute(l, l.productId ? byId.get(l.productId) : undefined, markup) }));
  const totalCents = computed.reduce((s, x) => s + (Number.isFinite(x.c.lineCents) ? x.c.lineCents : 0), 0);
  const totalUnits = computed.reduce((s, x) => s + (Number.isFinite(x.c.units) ? x.c.units : 0), 0);
  const invalid = computed.some((x) => x.c.problems.length > 0 || (x.line.productId && !x.product));
  const dateBad = !draft.date || draft.date > storeToday();

  async function save() {
    setShowProblems(true);
    if (invalid || dateBad || draft.lines.length === 0) return;
    setBusy(true);
    setError(null);
    const payload = {
      id: draft.id,
      supplier_id: draft.supplierId || null,
      supplier_ref: draft.supplierRef.trim() || null,
      purchase_date: draft.date,
      notes: draft.notes.trim(),
      items: computed.map(({ line, c }) => ({
        ...(line.newProduct
          ? { new_product: { name: line.newProduct.name.trim(), sku: line.newProduct.sku.trim() || null, barcode: line.newProduct.barcode.trim() || null, category_id: line.newProduct.category_id || null, price: amount(line.newProduct.price) } }
          : { product_id: line.productId }),
        packs: c.packs,
        pack_size: c.size,
        line_cost: fromCents(c.lineCents),
        new_price: line.updatePrice && !line.newProduct ? amount(line.newPrice) : null,
      })),
    };
    // Retrying with the same id is safe: the database saves a purchase only once.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { data, error: err } = await supabase.rpc('record_purchase', { p_purchase: payload });
      if (!err) {
        try {
          localStorage.removeItem(DRAFT_KEY);
        } catch {
          /* ignore */
        }
        void qc.invalidateQueries({ queryKey: ['catalog'] });
        void qc.invalidateQueries({ queryKey: ['products'] });
        void qc.invalidateQueries({ queryKey: ['purchases'] });
        navigate(`/purchases/${(data as Purchase).id}?saved=1`);
        return;
      }
      const e = toAppError(err);
      if (e.network && attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt * 1500));
        continue;
      }
      setBusy(false);
      setError(e.network ? 'The connection dropped, so we could not confirm the purchase. Press Save again: it will not be recorded twice.' : e.message);
      return;
    }
  }

  function discard() {
    setDraft(() => blankDraft());
    setShowProblems(false);
    setError(null);
  }

  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/purchases" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ArrowLeft className="size-4" /> Purchases</Link>
      <PageHeader title="New purchase" description="Record stock you bought. Saving adds it to stock and updates what each product costs." />

      <Card className="mb-4 grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Supplier (optional)">
          <div className="flex gap-2">
            <Select value={draft.supplierId} onChange={(e) => setDraft((d) => ({ ...d, supplierId: e.target.value }))} className="min-w-0 flex-1" aria-label="Supplier">
              <option value="">No supplier</option>
              {suppliers.data?.filter((s) => s.is_active || s.id === draft.supplierId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <Button onClick={() => setAddingSupplier(true)} aria-label="Add a supplier" title="Add a supplier"><Plus className="size-4" /></Button>
          </div>
        </Field>
        <Field label="Invoice or receipt no. (optional)"><Input value={draft.supplierRef} maxLength={100} onChange={(e) => setDraft((d) => ({ ...d, supplierRef: e.target.value }))} /></Field>
        <Field label="Date bought" error={showProblems && dateBad ? 'Choose a date that is not in the future.' : null}>
          <Input type="date" value={draft.date} max={storeToday()} onChange={(e) => setDraft((d) => ({ ...d, date: e.target.value }))} />
        </Field>
        <Field label="Notes (optional)"><Input value={draft.notes} maxLength={500} onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))} /></Field>
      </Card>

      <Card className="mb-4">
        <div className="flex flex-wrap items-start gap-2 border-b border-slate-200 p-4">
          <div className="relative min-w-60 flex-1">
            <Input ref={findRef} placeholder="Add a product: type its name, SKU or scan its barcode" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find a product to add"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (matches[0]) addExisting(matches[0]); } }} />
            {matches.length > 0 && (
              <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg bg-white shadow-lg ring-1 ring-slate-200">
                {matches.map((p) => (
                  <li key={p.product_id}>
                    <button className="flex w-full justify-between gap-3 px-3 py-2.5 text-left text-sm hover:bg-slate-50" onClick={() => addExisting(p)}>
                      <span>{p.name} <span className="text-slate-500">{p.sku}</span>{!p.is_active && <span className="ml-1 text-amber-700">(inactive)</span>}</span>
                      <span className="whitespace-nowrap text-slate-500">{p.quantity} in stock</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <Button icon={<PackagePlus className="size-4" />} onClick={addNew}>New product</Button>
        </div>

        {draft.lines.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-slate-500">Add the products you bought. For something you have never sold before, press “New product”.</p>
        ) : (
          <Table>
            <thead className="bg-slate-50"><tr><Th>Product</Th><Th>Quantity</Th><Th>What you paid</Th><Th right>Each costs</Th><Th>Selling price</Th><Th /></tr></thead>
            <tbody className="divide-y divide-slate-100 align-top">
              {computed.map(({ line: l, product: p, c }) => (
                <tr key={l.key}>
                  <Td className="min-w-56">
                    {l.newProduct ? (
                      <div className="space-y-2">
                        <Badge tone="blue">New product</Badge>
                        <Input value={l.newProduct.name} placeholder="Product name" maxLength={120} onChange={(e) => setNew(l.key, { name: e.target.value })} aria-label="New product name" />
                        <Select value={l.newProduct.category_id} onChange={(e) => setNew(l.key, { category_id: e.target.value })} aria-label="Category">
                          <option value="">No category</option>
                          {categories.data?.filter((x) => x.is_active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </Select>
                        <div className="flex gap-2">
                          <Input value={l.newProduct.sku} placeholder="SKU (auto)" maxLength={64} onChange={(e) => setNew(l.key, { sku: e.target.value })} className="w-28" aria-label="SKU" />
                          <Input value={l.newProduct.barcode} placeholder="Barcode" maxLength={64} onChange={(e) => setNew(l.key, { barcode: e.target.value })} className="w-36" aria-label="Barcode" />
                        </div>
                      </div>
                    ) : p ? (
                      <>
                        <p className="font-medium">{p.name}</p>
                        <p className="text-xs text-slate-500">{p.sku} · {p.quantity} in stock{p.avg_cost != null ? ` · costs ${money(p.avg_cost)}` : ''}</p>
                      </>
                    ) : <p className="text-red-600">This product no longer exists. Remove the line.</p>}
                  </Td>
                  <Td className="min-w-44">
                    <div className="flex items-center gap-1.5">
                      <Input value={l.packs} inputMode="numeric" onChange={(e) => setLine(l.key, { packs: e.target.value.replace(/\D/g, '') })} className="w-20 text-right" aria-label="Number of packs" />
                      <span className="text-sm text-slate-500">×</span>
                      <Input value={l.packSize} inputMode="numeric" onChange={(e) => setLine(l.key, { packSize: e.target.value.replace(/\D/g, '') })} className="w-16 text-right" aria-label="Pieces per pack" />
                    </div>
                    <p className="mt-1 text-xs text-slate-500">{c.size > 1 ? `packs × pieces = ${Number.isFinite(c.units) ? c.units : '…'} pieces` : 'pieces × 1 (type a pack size if you bought boxes)'}</p>
                  </Td>
                  <Td className="min-w-48">
                    <div className="flex gap-1.5">
                      <Input value={l.cost} inputMode="decimal" placeholder="0.00" onChange={(e) => setLine(l.key, { cost: e.target.value.replace(/[^\d.]/g, '') })} className="w-24 text-right" aria-label="Cost" />
                      <Select value={l.costMode} onChange={(e) => setLine(l.key, { costMode: e.target.value as Line['costMode'] })} className="w-32" aria-label="Cost is per">
                        <option value="each">{c.size > 1 ? 'per pack' : 'each'}</option>
                        <option value="total">in total</option>
                      </Select>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">Line total {Number.isFinite(c.lineCents) ? money(fromCents(c.lineCents)) : '—'}</p>
                  </Td>
                  <Td right className="whitespace-nowrap">{Number.isFinite(c.unitCost) ? money(c.unitCost) : '—'}</Td>
                  <Td className="min-w-52">
                    {l.newProduct ? (
                      <Input value={l.newProduct.price} inputMode="decimal" placeholder={Number.isFinite(c.suggested) ? `Suggested ${c.suggested.toFixed(2)}` : 'Selling price'} onChange={(e) => setNew(l.key, { price: e.target.value.replace(/[^\d.]/g, '') })} className="w-40" aria-label="Selling price" />
                    ) : p ? (
                      <>
                        <p className="text-sm">{money(p.price)}</p>
                        <label className="mt-1 flex items-center gap-2 text-xs text-slate-600">
                          <input type="checkbox" className="size-4 rounded" checked={l.updatePrice}
                            onChange={(e) => setLine(l.key, { updatePrice: e.target.checked, newPrice: l.newPrice || (Number.isFinite(c.suggested) ? c.suggested.toFixed(2) : '') })} />
                          Change selling price
                        </label>
                        {l.updatePrice && <Input value={l.newPrice} inputMode="decimal" onChange={(e) => setLine(l.key, { newPrice: e.target.value.replace(/[^\d.]/g, '') })} className="mt-1 w-32" aria-label="New selling price" />}
                      </>
                    ) : null}
                    {Number.isFinite(c.margin) && (
                      <p className={cx('mt-1 text-xs font-medium', c.margin < 0 ? 'text-red-600' : c.margin < 10 ? 'text-amber-700' : 'text-emerald-700')}>
                        {c.margin < 0 ? `Sells below cost (${c.margin.toFixed(0)}%)` : `Margin ${c.margin.toFixed(0)}%`}
                        {Number.isFinite(c.suggested) && !l.newProduct && !l.updatePrice && c.margin < markup / 2 ? ` · suggested ${money(c.suggested)}` : ''}
                      </p>
                    )}
                    {showProblems && c.problems.length > 0 && <p className="mt-1 text-xs text-red-600">{c.problems.join(' ')}</p>}
                  </Td>
                  <Td>
                    <button onClick={() => setDraft((d) => ({ ...d, lines: d.lines.filter((x) => x.key !== l.key) }))} className="rounded p-2 text-slate-400 hover:text-red-600" aria-label="Remove this line"><Trash2 className="size-4" /></button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" onClick={discard} disabled={busy}>Start over</Button>
        <div className="flex flex-wrap items-center gap-4">
          <p className="text-sm text-slate-600">{totalUnits} pieces · Total <strong className="text-lg tabular-nums text-slate-900">{money(fromCents(totalCents))}</strong></p>
          <Button variant="primary" size="lg" loading={busy} disabled={draft.lines.length === 0} onClick={() => void save()}>Save purchase</Button>
        </div>
      </div>
      {showProblems && invalid && <p className="mt-2 text-right text-sm text-red-600">Some lines need attention (shown in red).</p>}

      {addingSupplier && <SupplierDialog supplier={null} onClose={() => setAddingSupplier(false)} onSaved={(s) => { setAddingSupplier(false); setDraft((d) => ({ ...d, supplierId: s.id })); }} />}
    </div>
  );
}
