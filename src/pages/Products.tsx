import { useMemo, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Plus, Tags, Trash2, Upload } from 'lucide-react';
import { Alert, Badge, Button, Card, Dialog, EmptyState, Field, Input, PageHeader, Select, Spinner, Table, Td, Textarea, Th } from '../components/ui';
import { useAuth } from '../lib/auth';
import { errorMessage, toAppError } from '../lib/errors';
import { money } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { Category, Product, StockRow } from '../lib/types';

export function useCategories() {
  return useQuery({
    queryKey: ['categories', 'all'],
    queryFn: async () => {
      const { data, error } = await supabase.from('categories').select('*').order('sort_order').order('name');
      if (error) throw error;
      return data as Category[];
    },
  });
}

export default function Products() {
  const { profile } = useAuth();
  const qc = useQueryClient();
  const categories = useCategories();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [showInactive, setShowInactive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const [removing, setRemoving] = useState<Removable | null>(null);

  const products = useQuery({
    queryKey: ['products', 'list'],
    queryFn: async () => {
      const { data, error } = await supabase.from('stock_report').select('*').eq('branch_id', profile!.branch_id).order('name');
      if (error) throw error;
      return data as StockRow[];
    },
  });

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (products.data ?? []).filter((p) =>
      (showInactive || p.is_active) &&
      (category === 'all' || p.category_id === category || (category === 'none' && !p.category_id)) &&
      (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.barcode ?? '').toLowerCase().includes(q)));
  }, [products.data, search, category, showInactive]);

  async function openEdit(productId: string) {
    const { data, error } = await supabase.from('products').select('*').eq('id', productId).single();
    if (error) alert(errorMessage(error));
    else setEditing(data as Product);
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Products" description="Deactivate a product to stop selling it; its sales history is kept."
        actions={<>
          <Link to="/products/categories"><Button icon={<Tags className="size-4" />}>Categories</Button></Link>
          <Link to="/products/import"><Button icon={<Upload className="size-4" />}>Import CSV</Button></Link>
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add product</Button>
        </>} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input placeholder="Search name, SKU or barcode" value={search} onChange={(e) => setSearch(e.target.value)} className="w-64" aria-label="Search products" />
        <Select value={category} onChange={(e) => setCategory(e.target.value)} className="w-48" aria-label="Category">
          <option value="all">All categories</option>
          <option value="none">No category</option>
          {categories.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="size-5 rounded" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive
        </label>
      </div>
      {products.error && <Alert>{toAppError(products.error).message}</Alert>}
      {notice && <div className="mb-4"><Alert tone="green">{notice}</Alert></div>}
      <Card>
        {products.isPending ? <Spinner /> : rows.length === 0 ? (
          <EmptyState title="No products yet">Add products one by one, or import a spreadsheet saved as CSV.</EmptyState>
        ) : (
          <Table>
            <thead className="bg-slate-50"><tr><Th>Name</Th><Th>SKU</Th><Th>Category</Th><Th right>Price</Th><Th right>Cost</Th><Th right>Stock</Th><Th>Status</Th><Th /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((p) => (
                <tr key={p.product_id} className="cursor-pointer hover:bg-slate-50" onClick={() => void openEdit(p.product_id)}>
                  <Td className="font-medium">{p.name}</Td>
                  <Td className="text-slate-600">{p.sku}</Td>
                  <Td className="text-slate-600">{p.category_name ?? '—'}</Td>
                  <Td right>{money(p.price)}</Td>
                  <Td right className="text-slate-600">{p.avg_cost == null ? '—' : money(p.avg_cost)}</Td>
                  <Td right><span className={p.is_low ? 'font-medium text-amber-700' : ''}>{p.quantity}</span></Td>
                  <Td>{p.is_active ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                  <Td className="w-12 py-1 text-right">
                    <button
                      onClick={(e) => { e.stopPropagation(); setRemoving({ id: p.product_id, name: p.name, quantity: p.quantity, is_active: p.is_active }); }}
                      className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      aria-label={`Remove ${p.name}`}
                      title="Remove"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {editing && (
        <ProductDialog product={editing === 'new' ? null : editing} categories={categories.data ?? []} onClose={() => setEditing(null)}
          cost={editing === 'new' ? null : products.data?.find((r) => r.product_id === editing.id)?.avg_cost ?? null}
          onRemove={(p) => {
            const row = products.data?.find((r) => r.product_id === p.id);
            setEditing(null);
            setRemoving({ id: p.id, name: p.name, quantity: row?.quantity ?? 0, is_active: p.is_active });
          }}
          onSaved={() => { setEditing(null); void qc.invalidateQueries({ queryKey: ['products'] }); void qc.invalidateQueries({ queryKey: ['catalog'] }); }} />
      )}
      {removing && (
        <RemoveProductDialog product={removing} onClose={() => setRemoving(null)}
          onDone={(text) => { setRemoving(null); setNotice(text); void qc.invalidateQueries({ queryKey: ['products'] }); void qc.invalidateQueries({ queryKey: ['catalog'] }); }} />
      )}
    </div>
  );
}

function ProductDialog({ product, cost, categories, onClose, onSaved, onRemove }: { product: Product | null; cost: number | null; categories: Category[]; onClose: () => void; onSaved: () => void; onRemove: (p: Product) => void }) {
  const { settings } = useAuth();
  const [form, setForm] = useState({
    name: product?.name ?? '',
    sku: product?.sku ?? '',
    barcode: product?.barcode ?? '',
    description: product?.description ?? '',
    category_id: product?.category_id ?? '',
    price: product ? String(product.price) : '',
    low_stock_level: String(product?.low_stock_level ?? settings.default_low_stock_level),
    is_active: product?.is_active ?? true,
    cost: cost == null ? '' : String(Number(cost)),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const price = Number(form.price);
  const low = Number(form.low_stock_level);
  const problems = {
    name: !form.name.trim() ? 'Enter a name.' : null,
    sku: !/^\S{1,64}$/.test(form.sku.trim()) ? 'Enter a SKU without spaces.' : null,
    barcode: form.barcode.trim() && !/^\S{1,64}$/.test(form.barcode.trim()) ? 'A barcode cannot contain spaces.' : null,
    price: form.price === '' || !Number.isFinite(price) || price < 0 ? 'Enter a price of zero or more.' : null,
    low: !Number.isInteger(low) || low < 0 ? 'Enter a whole number.' : null,
    cost: form.cost.trim() !== '' && !(Number(form.cost) >= 0) ? 'Enter a cost of zero or more, or leave it empty.' : null,
  };
  const valid = Object.values(problems).every((p) => !p);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    const row = {
      name: form.name.trim(),
      sku: form.sku.trim(),
      barcode: form.barcode.trim() || null,
      description: form.description.trim(),
      category_id: form.category_id || null,
      price: Math.round(price * 100) / 100,
      low_stock_level: low,
      is_active: form.is_active,
    };
    const res = product
      ? await supabase.from('products').update(row).eq('id', product.id).select('id').single()
      : await supabase.from('products').insert(row).select('id').single();
    if (res.error) {
      setBusy(false);
      return setError(toAppError(res.error).message);
    }
    // A cost typed here is a starting cost; purchases keep it up to date afterwards.
    const newCost = form.cost.trim();
    if (newCost !== '' && Number(newCost) !== (cost == null ? null : Number(cost))) {
      const { error: costErr } = await supabase.rpc('set_product_cost', { p_product_id: res.data.id, p_cost: Number(newCost) });
      if (costErr) {
        setBusy(false);
        return setError(`The product was saved, but its cost was not: ${toAppError(costErr).message}`);
      }
    }
    setBusy(false);
    onSaved();
  }

  return (
    <Dialog open onClose={onClose} title={product ? 'Edit product' : 'Add product'} footer={
      <>
        {product && <Button variant="ghost" className="mr-auto text-red-600 hover:bg-red-50" icon={<Trash2 className="size-4" />} onClick={() => onRemove(product)}>Remove product</Button>}
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" form="product-form" loading={busy} disabled={!valid}>Save</Button>
      </>
    }>
      <form id="product-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2" error={form.name && problems.name}><Input value={form.name} onChange={set('name')} maxLength={120} autoFocus /></Field>
        <Field label="SKU (product code)" error={form.sku && problems.sku}><Input value={form.sku} onChange={set('sku')} maxLength={64} /></Field>
        <Field label="Barcode (optional)" error={problems.barcode}><Input value={form.barcode} onChange={set('barcode')} maxLength={64} /></Field>
        <Field label="Price" error={form.price && problems.price}><Input inputMode="decimal" value={form.price} onChange={set('price')} /></Field>
        <Field label="Category">
          <Select value={form.category_id} onChange={set('category_id')}>
            <option value="">No category</option>
            {categories.filter((c) => c.is_active || c.id === form.category_id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Cost price (what you pay)" error={problems.cost}
          hint={form.cost.trim() !== '' && Number(form.cost) >= 0 && price > 0 ? `Margin ${(((price - Number(form.cost)) / price) * 100).toFixed(0)}%. Purchases update this automatically.` : 'Set automatically by Purchases. Type one here for products you have not bought through Purchases yet.'}>
          <Input inputMode="decimal" value={form.cost} onChange={set('cost')} placeholder="Not known yet" />
        </Field>
        <Field label="Low-stock alert at" hint="Show an alert when stock reaches this number." error={problems.low}><Input inputMode="numeric" value={form.low_stock_level} onChange={set('low_stock_level')} /></Field>
        <Field label="Status">
          <Select value={form.is_active ? 'active' : 'inactive'} onChange={(e) => setForm({ ...form, is_active: e.target.value === 'active' })}>
            <option value="active">Active (for sale)</option>
            <option value="inactive">Inactive (not for sale)</option>
          </Select>
        </Field>
        <Field label="Description (optional)" className="sm:col-span-2"><Textarea rows={2} value={form.description} onChange={set('description')} maxLength={1000} /></Field>
        {!product && <p className="text-sm text-slate-500 sm:col-span-2">New products start with 0 in stock. Add stock under Inventory → Stock in.</p>}
        {error && <div className="sm:col-span-2"><Alert>{error}</Alert></div>}
      </form>
    </Dialog>
  );
}

interface Removable {
  id: string;
  name: string;
  quantity: number;
  is_active: boolean;
}

/** Deletes a product that was never sold; otherwise offers to deactivate it. */
function RemoveProductDialog({ product, onClose, onDone }: { product: Removable; onClose: () => void; onDone: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // How many sales and purchases mention this product. The database checks again when deleting.
  const usage = useQuery({
    queryKey: ['products', 'usage', product.id],
    queryFn: async () => {
      const [s, p] = await Promise.all([
        supabase.from('sale_items').select('id', { count: 'exact', head: true }).eq('product_id', product.id),
        supabase.from('purchase_items').select('id', { count: 'exact', head: true }).eq('product_id', product.id),
      ]);
      if (s.error) throw s.error;
      if (p.error) throw p.error;
      return { sold: s.count ?? 0, bought: p.count ?? 0 };
    },
  });
  const sold = { ...usage, data: usage.data?.sold };
  const bought = usage.data?.bought ?? 0;

  async function remove() {
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.rpc('delete_product', { p_id: product.id });
    setBusy(false);
    if (err) setError(toAppError(err).message);
    else onDone(`${product.name} was deleted.`);
  }

  async function deactivate() {
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.from('products').update({ is_active: false }).eq('id', product.id);
    setBusy(false);
    if (err) setError(toAppError(err).message);
    else onDone(`${product.name} is now inactive. It no longer shows on the till; tick “Show inactive” to find it again.`);
  }

  const wasSold = (sold.data ?? 0) > 0 || bought > 0;

  return (
    <Dialog open onClose={onClose} title={`Remove ${product.name}?`} footer={
      sold.isPending ? undefined : wasSold ? (
        <>
          <Button variant="ghost" onClick={onClose}>{product.is_active ? 'Cancel' : 'Close'}</Button>
          {product.is_active && <Button variant="primary" loading={busy} onClick={() => void deactivate()}>Deactivate instead</Button>}
        </>
      ) : (
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="danger" loading={busy} icon={<Trash2 className="size-4" />} onClick={() => void remove()}>Delete permanently</Button>
        </>
      )
    }>
      <div className="space-y-3 text-sm text-slate-700">
        {sold.isPending ? <p>Checking this product’s sales…</p> : sold.error ? <Alert>{toAppError(sold.error).message}</Alert> : wasSold ? (
          <>
            <p><strong>{product.name}</strong> {(sold.data ?? 0) > 0 ? <>has been sold {sold.data === 1 ? 'once' : `${sold.data} times`}, so it cannot be deleted: old receipts, refunds and reports still need it.</> : <>appears on {bought === 1 ? 'a purchase' : `${bought} purchases`}, so it cannot be deleted: the purchase records still need it.</>}</p>
            {product.is_active
              ? <p>Deactivate it instead. It disappears from the till and the product list, its sales history is kept, and you can make it active again any time.</p>
              : <p>It is already inactive, so it is hidden from the till.</p>}
          </>
        ) : (
          <>
            <p><strong>{product.name}</strong> has never been sold, so it can be deleted completely.</p>
            {product.quantity > 0 && <Alert tone="amber">Its {product.quantity} in stock and its stock history will be removed too.</Alert>}
            <p>This cannot be undone. It is recorded in the audit log.</p>
          </>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  );
}
