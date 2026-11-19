import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ScrollText } from 'lucide-react';
import { Alert, Button, Card, Field, Input, PageHeader, Select, Textarea } from '../components/ui';
import { useAuth, type Settings as SettingsType } from '../lib/auth';
import { toAppError } from '../lib/errors';
import { supabase } from '../lib/supabase';
import { PAYMENT_LABELS, type PaymentMethod } from '../lib/types';

const ZONES: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone');
  } catch {
    return ['UTC', 'Asia/Manila'];
  }
})();

type Editable = Omit<SettingsType, 'last_backup'>;

export default function Settings() {
  const { settings } = useAuth();
  const qc = useQueryClient();
  const [form, setForm] = useState<Editable>(() => {
    const { last_backup: _ignored, ...rest } = settings;
    void _ignored;
    return rest;
  });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);

  const set = <K extends keyof Editable>(k: K, v: Editable[K]) => setForm((f) => ({ ...f, [k]: v }));
  const toggleMethod = (m: PaymentMethod) =>
    set('payment_methods', form.payment_methods.includes(m) ? form.payment_methods.filter((x) => x !== m) : (['cash', 'card', 'ewallet', 'other'] as PaymentMethod[]).filter((x) => x === m || form.payment_methods.includes(x)));

  async function save() {
    setBusy(true);
    setResult(null);
    const changed = (Object.keys(form) as Array<keyof Editable>).filter((k) => JSON.stringify(form[k]) !== JSON.stringify(settings[k]));
    try {
      for (const key of changed) {
        const { data, error } = await supabase.from('settings').update({ value: form[key] as never }).eq('key', key).select('key');
        if (error) throw error;
        if (!data?.length) throw new Error('You do not have permission to change settings.');
      }
      await qc.invalidateQueries({ queryKey: ['settings'] });
      setResult({ tone: 'green', text: changed.length ? 'Settings saved.' : 'Nothing to save.' });
    } catch (e) {
      setResult({ tone: 'red', text: toAppError(e).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Settings" actions={<Link to="/settings/audit-log"><Button icon={<ScrollText className="size-4" />}>Audit log</Button></Link>} />
      <div className="space-y-4">
        <Card className="space-y-4 p-5">
          <h2 className="font-semibold">Store and receipt</h2>
          <Field label="Store name"><Input value={form.store_name} onChange={(e) => set('store_name', e.target.value)} maxLength={120} /></Field>
          <Field label="Address"><Input value={form.store_address} onChange={(e) => set('store_address', e.target.value)} maxLength={300} /></Field>
          <Field label="Phone"><Input value={form.store_phone} onChange={(e) => set('store_phone', e.target.value)} maxLength={40} /></Field>
          <Field label="Receipt footer"><Textarea rows={2} value={form.receipt_footer} onChange={(e) => set('receipt_footer', e.target.value)} maxLength={300} /></Field>
          <Field label="Receipt paper width">
            <Select value={form.receipt_width} onChange={(e) => set('receipt_width', e.target.value as '58mm' | '80mm')}>
              <option value="80mm">80 mm</option><option value="58mm">58 mm</option>
            </Select>
          </Field>
        </Card>

        <Card className="space-y-4 p-5">
          <h2 className="font-semibold">Money and time</h2>
          <Field label="Currency symbol"><Input value={form.currency_symbol} onChange={(e) => set('currency_symbol', e.target.value)} maxLength={5} className="w-28" /></Field>
          <Field label="Time zone" hint="Decides which day a late-evening sale belongs to in reports.">
            <Select value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
              {ZONES.map((z) => <option key={z} value={z}>{z}</option>)}
            </Select>
          </Field>
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-slate-700">Payment methods offered at the till</legend>
            <div className="flex flex-wrap gap-4">
              {(['cash', 'card', 'ewallet', 'other'] as PaymentMethod[]).map((m) => (
                <label key={m} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="size-5 rounded" checked={form.payment_methods.includes(m)} disabled={form.payment_methods.length === 1 && form.payment_methods.includes(m)} onChange={() => toggleMethod(m)} />
                  {PAYMENT_LABELS[m]}
                </label>
              ))}
            </div>
          </fieldset>
        </Card>

        <Card className="space-y-4 p-5">
          <h2 className="font-semibold">Rules</h2>
          <Field label="Largest discount a cashier may give (%)" hint="Managers and administrators have no limit.">
            <Input inputMode="decimal" value={String(form.cashier_discount_limit)} onChange={(e) => set('cashier_discount_limit', Number(e.target.value.replace(/[^\d.]/g, '')) || 0)} className="w-28" />
          </Field>
          <Field label="Usual markup (%)" hint="Used to suggest selling prices when recording purchases. 25 means cost + 25%.">
            <Input inputMode="decimal" value={String(form.default_markup_percent)} onChange={(e) => set('default_markup_percent', Number(e.target.value.replace(/[^\d.]/g, '')) || 0)} className="w-28" />
          </Field>
          <Field label="Default low-stock level for new products">
            <Input inputMode="numeric" value={String(form.default_low_stock_level)} onChange={(e) => set('default_low_stock_level', parseInt(e.target.value.replace(/\D/g, '') || '0', 10))} className="w-28" />
          </Field>
          <Field label="Sign out after this many minutes without activity">
            <Input inputMode="numeric" value={String(form.idle_timeout_minutes)} onChange={(e) => set('idle_timeout_minutes', parseInt(e.target.value.replace(/\D/g, '') || '0', 10))} className="w-28" />
          </Field>
        </Card>

        {result && <Alert tone={result.tone}>{result.text}</Alert>}
        <div className="flex justify-end"><Button variant="primary" loading={busy} onClick={() => void save()}>Save settings</Button></div>
      </div>
    </div>
  );
}
