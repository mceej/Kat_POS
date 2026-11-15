import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import { Alert, Badge, Button, Card, EmptyState, Input, PageHeader, Spinner } from '../components/ui';
import { toAppError } from '../lib/errors';
import { supabase } from '../lib/supabase';
import type { Category } from '../lib/types';
import { useCategories } from './Products';

export default function Categories() {
  const qc = useQueryClient();
  const categories = useCategories();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => void qc.invalidateQueries({ queryKey: ['categories'] });

  async function run(p: PromiseLike<{ error: unknown }>) {
    setBusy(true);
    setError(null);
    const { error: err } = await p;
    setBusy(false);
    if (err) setError(toAppError(err).message);
    else refresh();
    return !err;
  }

  async function add() {
    const n = name.trim();
    if (!n) return;
    const next = Math.max(0, ...(categories.data ?? []).map((c) => c.sort_order)) + 10;
    if (await run(supabase.from('categories').insert({ name: n, sort_order: next }))) setName('');
  }

  async function move(c: Category, dir: -1 | 1) {
    const list = categories.data ?? [];
    const i = list.findIndex((x) => x.id === c.id);
    const other = list[i + dir];
    if (!other) return;
    await run(supabase.from('categories').update({ sort_order: other.sort_order }).eq('id', c.id));
    await run(supabase.from('categories').update({ sort_order: c.sort_order === other.sort_order ? c.sort_order - dir : c.sort_order }).eq('id', other.id));
  }

  async function rename(c: Category) {
    const n = window.prompt('New name', c.name)?.trim();
    if (n && n !== c.name) await run(supabase.from('categories').update({ name: n }).eq('id', c.id));
  }

  return (
    <div className="mx-auto max-w-2xl">
      <Link to="/products" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"><ArrowLeft className="size-4" /> Products</Link>
      <PageHeader title="Categories" description="Categories group products on the POS screen. The order here is the order on the till." />
      <form className="mb-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <Input placeholder="New category name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="New category name" />
        <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>Add</Button>
      </form>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      <Card>
        {categories.isPending ? <Spinner /> : categories.data?.length === 0 ? <EmptyState title="No categories yet" /> : (
          <ul className="divide-y divide-slate-100">
            {categories.data?.map((c, i) => (
              <li key={c.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                <span className="flex-1 font-medium">{c.name} {!c.is_active && <Badge>Hidden</Badge>}</span>
                <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => void move(c, -1)} aria-label={`Move ${c.name} up`}>↑</Button>
                <Button size="sm" variant="ghost" disabled={i === (categories.data?.length ?? 0) - 1} onClick={() => void move(c, 1)} aria-label={`Move ${c.name} down`}>↓</Button>
                <Button size="sm" onClick={() => void rename(c)}>Rename</Button>
                <Button size="sm" onClick={() => void run(supabase.from('categories').update({ is_active: !c.is_active }).eq('id', c.id))}>{c.is_active ? 'Hide' : 'Show'}</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
