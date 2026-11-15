import { addDays, endOfMonth, startOfMonth, startOfWeek, storeToday } from '../lib/format';
import { Input, Select } from './ui';

export interface Range {
  from: string;
  to: string;
}

export const PRESETS = {
  today: 'Today',
  yesterday: 'Yesterday',
  week: 'This week',
  last7: 'Last 7 days',
  month: 'This month',
  lastMonth: 'Last month',
  last30: 'Last 30 days',
  year: 'This year',
  custom: 'Custom',
} as const;
export type Preset = keyof typeof PRESETS;

export function presetRange(p: Preset, current?: Range): Range {
  const t = storeToday();
  switch (p) {
    case 'today': return { from: t, to: t };
    case 'yesterday': return { from: addDays(t, -1), to: addDays(t, -1) };
    case 'week': return { from: startOfWeek(t), to: t };
    case 'last7': return { from: addDays(t, -6), to: t };
    case 'month': return { from: startOfMonth(t), to: t };
    case 'lastMonth': {
      const prev = addDays(startOfMonth(t), -1);
      return { from: startOfMonth(prev), to: endOfMonth(prev) };
    }
    case 'last30': return { from: addDays(t, -29), to: t };
    case 'year': return { from: `${t.slice(0, 4)}-01-01`, to: t };
    default: return current ?? { from: t, to: t };
  }
}

export function DateRangePicker({ preset, range, onChange }: { preset: Preset; range: Range; onChange: (p: Preset, r: Range) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Select aria-label="Date range" value={preset} onChange={(e) => onChange(e.target.value as Preset, presetRange(e.target.value as Preset, range))} className="w-44">
        {Object.entries(PRESETS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </Select>
      <Input type="date" aria-label="From" value={range.from} max={range.to} onChange={(e) => e.target.value && onChange('custom', { ...range, from: e.target.value })} className="w-40" />
      <Input type="date" aria-label="To" value={range.to} min={range.from} onChange={(e) => e.target.value && onChange('custom', { ...range, to: e.target.value })} className="w-40" />
    </div>
  );
}
