import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowLeft, Download } from 'lucide-react';
import { Alert, Button, Card, PageHeader, Table, Td, Th } from '../components/ui';
import { parseCsv } from '../lib/csv';
import { toAppError } from '../lib/errors';
import { money } from '../lib/format';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';

interface Row {
  line: number;
  name: string;
  sku: string;
  barcode: string | null;
  category: string;
  price: number;
  stock: number;
  low_stock_level: number;
  description: string;
  cost: number | null;
  errors: string[];
}

const TEMPLATE = 'name,sku,barcode,category,price,cost,stock,low_stock_level,description\nCola 330ml,COLA-330,4801234567890,Drinks,45.00,36.50,24,6,\nWhite bread,BREAD-01,,Bakery,55.00,,10,3,Sliced loaf\n';

export default function ImportProducts() {
  const qc = useQueryClient();
  const { settings } = useAuth();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: 'green' | 'red' | 'amber'; text: string } | null>(null);

  async function onFile(file: File) {
    setResult(null);
    setFileError(null);
    if (file.size > 5_000_000) return setFileError('The file is larger than 5 MB.');
    const table = parseCsv(await file.text());
    if (table.length < 2) return setFileError('The file has no product rows.');
    const header = table[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
    const col = (name: string) => header.indexOf(name);
    if (col('name') < 0 || col('sku') < 0 || col('price') < 0) return setFileError('The first row must contain at least the columns name, sku and price.');
    if (table.length > 5001) return setFileError('Import up to 5,000 products at a time.');

    const [{ data: existing }, { data: cats }] = await Promise.all([
      supabase.from('products').select('sku, barcode'),
      supabase.from('categories').select('name'),
    ]);
    const takenSku = new Set((existing ?? []).map((p) => p.sku.toLowerCase()));
    const takenBarcode = new Set((existing ?? []).map((p) => p.barcode).filter(Boolean));
    const knownCats = new Set((cats ?? []).map((c) => c.name.toLowerCase()));
    const seenSku = new Set<string>();
    const seenBarcode = new Set<string>();
    const get = (r: string[], name: string) => (col(name) >= 0 ? (r[col(name)] ?? '').trim() : '');

    const parsed = table.slice(1).map((r, i): Row => {
      const errors: string[] = [];
      const name = get(r, 'name');
      const sku = get(r, 'sku');
      const barcode = get(r, 'barcode') || null;
      const priceText = get(r, 'price').replace(/[^\d.-]/g, '');
      const price = Number(priceText);
      const stockText = get(r, 'stock');
      const stock = stockText === '' ? 0 : Number(stockText);
      const costText = get(r, 'cost').replace(/[^\d.-]/g, '');
      const cost = costText === '' ? null : Number(costText);
      const lowText = get(r, 'low_stock_level');
      const low = lowText === '' ? Number(settings.default_low_stock_level) : Number(lowText);
      if (!name) errors.push('name is empty');
      if (name.length > 120) errors.push('name is too long');
      if (!/^\S{1,64}$/.test(sku)) errors.push('SKU is empty or has spaces');
      else if (takenSku.has(sku.toLowerCase())) errors.push('SKU already exists');
      else if (seenSku.has(sku.toLowerCase())) errors.push('SKU appears twice in the file');
      if (barcode && !/^\S{1,64}$/.test(barcode)) errors.push('barcode has spaces');
      else if (barcode && takenBarcode.has(barcode)) errors.push('barcode already exists');
      else if (barcode && seenBarcode.has(barcode)) errors.push('barcode appears twice in the file');
      if (priceText === '' || !Number.isFinite(price) || price < 0) errors.push('price is not a valid amount');
      if (!Number.isInteger(stock) || stock < 0) errors.push('stock must be a whole number');
      if (!Number.isInteger(low) || low < 0) errors.push('low_stock_level must be a whole number');
      if (cost !== null && (!Number.isFinite(cost) || cost < 0)) errors.push('cost is not a valid amount');
      seenSku.add(sku.toLowerCase());
      if (barcode) seenBarcode.add(barcode);
      return { line: i + 2, name, sku, barcode, category: get(r, 'category'), price: Math.round(price * 100) / 100, cost: cost === null ? null : Math.round(cost * 10000) / 10000, stock, low_stock_level: low, description: get(r, 'description').slice(0, 1000), errors };
    });
    setRows(parsed);
    const newCats = new Set(parsed.map((p) => p.category).filter((c) => c && !knownCats.has(c.toLowerCase())));
    if (newCats.size) setResult({ tone: 'amber', text: `New categories will be created: ${[...newCats].join(', ')}.` });
  }

  const bad = rows?.filter((r) => r.errors.length) ?? [];

  async function save() {
    if (!rows || bad.length) return;
    setBusy(true);
    setResult(null);
    try {
      // 1. Categories that do not exist yet.
      const { data: cats, error: catErr } = await supabase.from('categories').select('id, name, sort_order');
      if (catErr) throw catErr;
      const byName = new Map((cats ?? []).map((c) => [c.name.toLowerCase(), c.id as string]));
      const missing = [...new Set(rows.map((r) => r.category).filter((c) => c && !byName.has(c.toLowerCase())))];
      if (missing.length) {
        let order = Math.max(0, ...(cats ?? []).map((c) => c.sort_order));
        const { data: created, error } = await supabase.from('categories').insert(missing.map((name) => ({ name, sort_order: (order += 10) }))).select('id, name');
        if (error) throw error;
        for (const c of created ?? []) byName.set(c.name.toLowerCase(), c.id);
      }
      // 2. All products in one statement: all are saved or none are.
      const { data: inserted, error } = await supabase
        .from('products')
        .insert(rows.map((r) => ({ name: r.name, sku: r.sku, barcode: r.barcode, category_id: r.category ? byName.get(r.category.toLowerCase()) ?? null : null, price: r.price, low_stock_level: r.low_stock_level, description: r.description })))
        .select('id, sku');
      if (error) throw error;
      // 3. Opening stock and costs. Stock with a cost is recorded as one purchase,
      //    so the cost is set too; stock without a cost is a plain stock-in.
      const idBySku = new Map((inserted ?? []).map((p) => [p.sku.toLowerCase(), p.id as string]));
      const idOf = (r: Row) => idBySku.get(r.sku.toLowerCase());
      const notes: string[] = [];
      const failed: string[] = [];
      const bought = rows.filter((r) => r.stock > 0 && r.cost !== null);
      if (bought.length) {
        const { error: e1 } = await supabase.rpc('record_purchase', { p_purchase: {
          id: crypto.randomUUID(), notes: 'Opening stock (CSV import)',
          items: bought.map((r) => ({ product_id: idOf(r), packs: r.stock, line_cost: Math.round(r.stock * (r.cost ?? 0) * 100) / 100 })),
        } });
        if (e1) failed.push(`opening stock with costs (${toAppError(e1).message})`);
        else notes.push(`opening stock and cost for ${bought.length}`);
      }
      const plain = rows.filter((r) => r.stock > 0 && r.cost === null);
      if (plain.length) {
        const { error: e2 } = await supabase.rpc('adjust_stock', { p_adjust: { batch_id: crypto.randomUUID(), type: 'receive', reason: 'Opening stock (CSV import)', items: plain.map((r) => ({ product_id: idOf(r), quantity: r.stock })) } });
        if (e2) failed.push(`opening stock (${toAppError(e2).message})`);
        else notes.push(`opening stock without a cost for ${plain.length}`);
      }
      const costOnly = rows.filter((r) => r.stock === 0 && r.cost !== null);
      for (const r of costOnly) {
        const { error: e3 } = await supabase.rpc('set_product_cost', { p_product_id: idOf(r), p_cost: r.cost });
        if (e3) { failed.push(`the cost of ${r.name}`); }
      }
      if (costOnly.length && !failed.some((f) => f.startsWith('the cost'))) notes.push(`cost for ${costOnly.length} more`);
      const stockNote = (notes.length ? ` Added ${notes.join(', ')}.` : '') + (failed.length ? ` The products were saved, but these were not: ${failed.join('; ')}. Add them under Purchases or the product's cost price.` : '');
      setResult({ tone: failed.length ? 'amber' : 'green', text: `Imported ${inserted?.length ?? 0} products.${stockNote}` });
      setRows(null);
      void qc.invalidateQueries();
    } catch (e) {
      setResult({ tone: 'red', text: `Nothing was imported: ${toAppError(e).message}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/products" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ArrowLeft className="size-4" /> Products</Link>
      <PageHeader title="Import products" description="Upload a CSV file (in Excel: File → Save As → CSV). Every row is checked before anything is saved." />
      <Card className="mb-4 space-y-3 p-4">
        <p className="text-sm text-slate-600">Columns: <code>name</code>, <code>sku</code>, <code>price</code> (required) and <code>barcode</code>, <code>category</code>, <code>cost</code> (what you pay each), <code>stock</code>, <code>low_stock_level</code>, <code>description</code> (optional).</p>
        <div className="flex flex-wrap gap-2">
          <Button icon={<Download className="size-4" />} onClick={() => {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv' }));
            a.download = 'products-template.csv';
            a.click();
          }}>Download template</Button>
          <label className="inline-flex min-h-11 cursor-pointer items-center rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700">
            Choose CSV file
            <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = ''; }} />
          </label>
        </div>
        {fileError && <Alert>{fileError}</Alert>}
        {result && <Alert tone={result.tone}>{result.text}</Alert>}
      </Card>

      {rows && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
            <p className="text-sm">{rows.length} rows · {bad.length ? <span className="font-medium text-red-700">{bad.length} with problems: fix the file and choose it again</span> : <span className="font-medium text-emerald-700">all rows are valid</span>}</p>
            <Button variant="primary" disabled={bad.length > 0} loading={busy} onClick={() => void save()}>Import {rows.length} products</Button>
          </div>
          <Table>
            <thead className="bg-slate-50"><tr><Th>Row</Th><Th>Name</Th><Th>SKU</Th><Th>Category</Th><Th right>Price</Th><Th right>Cost</Th><Th right>Stock</Th><Th>Problems</Th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {[...bad, ...rows.filter((r) => !r.errors.length)].slice(0, 500).map((r) => (
                <tr key={r.line} className={r.errors.length ? 'bg-red-50' : ''}>
                  <Td>{r.line}</Td><Td>{r.name}</Td><Td>{r.sku}</Td><Td>{r.category || '—'}</Td>
                  <Td right>{Number.isFinite(r.price) ? money(r.price) : '—'}</Td><Td right>{r.cost === null ? '—' : Number.isFinite(r.cost) ? money(r.cost) : '?'}</Td><Td right>{r.stock}</Td>
                  <Td className="text-red-700">{r.errors.join('; ')}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
    </div>
  );
}
