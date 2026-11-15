// Export the rows shown on screen to CSV, Excel or PDF, entirely in the browser.

export interface ExportColumn<T> {
  header: string;
  value: (row: T) => string | number | null | undefined;
  numeric?: boolean;
}

export interface ExportOptions<T> {
  title: string;
  subtitle?: string; // e.g. the store name and date range
  filename: string; // without extension
  columns: ExportColumn<T>[];
  rows: T[];
  totals?: Array<string | number | null>;
}

export type ExportFormat = 'csv' | 'xlsx' | 'pdf';

/** Text that a spreadsheet could run as a formula is prefixed with a quote. */
function safeText(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

function cell<T>(col: ExportColumn<T>, row: T): string | number {
  const v = col.value(row);
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return v;
  return safeText(v);
}

function download(blob: Blob, filename: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export async function exportRows<T>(format: ExportFormat, opts: ExportOptions<T>): Promise<void> {
  if (format === 'csv') return exportCsv(opts);
  if (format === 'xlsx') return exportXlsx(opts);
  return exportPdf(opts);
}

function exportCsv<T>({ filename, columns, rows, totals }: ExportOptions<T>) {
  const esc = (v: string | number) => {
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => esc(c.header)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => esc(cell(c, r))).join(','));
  if (totals) lines.push(totals.map((t) => esc(t ?? '')).join(','));
  // The byte-order mark makes Excel read the file as UTF-8 (₱ and accents).
  download(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), `${filename}.csv`);
}

async function exportXlsx<T>({ title, subtitle, filename, columns, rows, totals }: ExportOptions<T>) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(title.slice(0, 31));
  ws.addRow([title]).font = { bold: true, size: 14 };
  if (subtitle) ws.addRow([subtitle]);
  ws.addRow([]);
  const header = ws.addRow(columns.map((c) => c.header));
  header.font = { bold: true };
  const headerRow = header.number;
  for (const r of rows) ws.addRow(columns.map((c) => cell(c, r)));
  if (totals) ws.addRow(totals.map((t) => t ?? '')).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: headerRow }];
  columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = Math.min(40, Math.max(10, c.header.length + 2));
    if (c.numeric) col.numFmt = '#,##0.00;[Red]-#,##0.00';
  });
  const buf = await wb.xlsx.writeBuffer();
  download(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${filename}.xlsx`);
}

async function exportPdf<T>({ title, subtitle, filename, columns, rows, totals }: ExportOptions<T>) {
  const { jsPDF } = await import('jspdf');
  const { autoTable } = await import('jspdf-autotable');
  const doc = new jsPDF({ orientation: columns.length > 6 ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  // The built-in PDF fonts have no peso sign, so amounts are shown without a symbol.
  const fmt = (v: string | number) => (typeof v === 'number' ? v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v.replace(/₱/g, 'PHP '));
  doc.setFontSize(14);
  doc.text(title, 40, 40);
  doc.setFontSize(9);
  doc.text(`${subtitle ? subtitle + '  ·  ' : ''}Generated ${new Date().toLocaleString()}`, 40, 56);
  autoTable(doc, {
    startY: 70,
    head: [columns.map((c) => c.header)],
    body: rows.map((r) => columns.map((c) => fmt(cell(c, r)))),
    foot: totals ? [totals.map((t) => (t === null || t === undefined ? '' : fmt(t)))] : undefined,
    styles: { fontSize: 8, cellPadding: 4 },
    headStyles: { fillColor: [30, 64, 175] },
    footStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: 'bold' },
    columnStyles: Object.fromEntries(columns.map((c, i) => [i, c.numeric ? { halign: 'right' } : {}])),
    didDrawPage: () => {
      const page = doc.getNumberOfPages();
      doc.setFontSize(8);
      doc.text(`Page ${page}`, doc.internal.pageSize.getWidth() - 70, doc.internal.pageSize.getHeight() - 20);
    },
  });
  doc.save(`${filename}.pdf`);
}
