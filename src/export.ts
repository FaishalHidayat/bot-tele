// Export laporan. Kolom wajib: Date | Time | Template | Message | Sender | Destination | Status (+ Mode).
import type { LogRow } from './db';
import { buildXlsx, colName, type Cell, type SheetSpec } from './xlsx';

export const LOG_HEADER = ['Date', 'Time', 'Template', 'Message', 'Sender', 'Destination', 'Status', 'Mode'] as const;

export function logRowValues(r: LogRow): string[] {
  return [r.date, r.time, r.template, r.message, r.sender, r.destination, r.status, r.mode];
}

export function buildCsv(rows: LogRow[]): string {
  // Cegah formula injection saat dibuka di Excel (sel diawali = + - @).
  const esc = (v: unknown) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const lines = rows.map((r) => logRowValues(r).map(esc).join(','));
  return '\uFEFF' + [LOG_HEADER.join(','), ...lines].join('\r\n'); // BOM agar Excel membaca UTF-8
}

export function isFailed(status: string): boolean {
  return status.startsWith('failed');
}

// ---------------------------------------------------------------
// Ringkasan (sheet kedua)
// ---------------------------------------------------------------
export interface Bucket {
  key: string;
  total: number;
  sent: number;
  failed: number;
  fallback: number;
}

export interface Summary {
  total: Bucket;
  perDay: Bucket[];
  perPair: Bucket[];
  perScenario: Bucket[];
  perMode: Bucket[];
}

function scenarioOf(r: LogRow): string {
  return r.scenario || r.template.split('#')[0] || '(tanpa skenario)';
}

export function buildSummary(rows: LogRow[]): Summary {
  const mk = (key: string): Bucket => ({ key, total: 0, sent: 0, failed: 0, fallback: 0 });
  const total = mk('Semua');
  const maps = { day: new Map<string, Bucket>(), pair: new Map<string, Bucket>(), scen: new Map<string, Bucket>(), mode: new Map<string, Bucket>() };
  const bump = (b: Bucket, r: LogRow) => {
    b.total++;
    if (isFailed(r.status)) b.failed++;
    else b.sent++;
    if (r.status.includes('fallback')) b.fallback++;
  };
  const get = (m: Map<string, Bucket>, k: string) => {
    let b = m.get(k);
    if (!b) m.set(k, (b = mk(k)));
    return b;
  };
  for (const r of rows) {
    bump(total, r);
    bump(get(maps.day, r.date), r);
    // Pasangan tanpa arah: alpha↔beta sama dengan beta↔alpha.
    bump(get(maps.pair, [r.sender, r.destination].sort().join(' ↔ ')), r);
    bump(get(maps.scen, scenarioOf(r)), r);
    bump(get(maps.mode, r.mode || 'template'), r);
  }
  const sorted = (m: Map<string, Bucket>) => [...m.values()].sort((a, b) => a.key.localeCompare(b.key));
  return { total, perDay: sorted(maps.day), perPair: sorted(maps.pair), perScenario: sorted(maps.scen), perMode: sorted(maps.mode) };
}

export const failRate = (b: Bucket) => (b.total ? b.failed / b.total : 0);

export function buildReportXlsx(rows: LogRow[], range: { from?: string; to?: string } = {}): Uint8Array<ArrayBuffer> {
  const logRows: Cell[][] = [LOG_HEADER.map((h) => ({ v: h, s: 'header' as const })), ...rows.map((r) => logRowValues(r))];
  const lastRow = Math.max(rows.length + 1, 1);
  const logSheet: SheetSpec = {
    name: 'Log',
    rows: logRows,
    colWidths: [12, 10, 22, 70, 14, 14, 28, 10],
    freezeRows: 1,
    autoFilter: `A1:${colName(LOG_HEADER.length - 1)}${lastRow}`,
  };

  const s = buildSummary(rows);
  const head = (cols: string[]): Cell[] => cols.map((v) => ({ v, s: 'header' as const }));
  const bucketRow = (b: Bucket): Cell[] => [b.key, b.total, b.sent, b.failed, { v: failRate(b), s: 'percent' }, b.fallback];
  const cols = ['Total', 'Terkirim', 'Gagal', '% Gagal', 'Fallback LLM'];
  const section = (title: string, label: string, buckets: Bucket[]): Cell[][] => [
    [{ v: title, s: 'bold' }],
    head([label, ...cols]),
    ...(buckets.length ? buckets.map(bucketRow) : [['(tidak ada data)']]),
    [],
  ];
  const period = `${range.from ?? 'awal'} s.d. ${range.to ?? 'sekarang'}`;
  const summaryRows: Cell[][] = [
    [{ v: 'Ringkasan laporan bot', s: 'bold' }],
    ['Periode (WIB)', period],
    [],
    head(['Keseluruhan', ...cols]),
    bucketRow(s.total),
    [],
    ...section('Per hari', 'Tanggal', s.perDay),
    ...section('Per pasangan bot', 'Pasangan', s.perPair),
    ...section('Per skenario', 'Skenario', s.perScenario),
    ...section('Per mode', 'Mode', s.perMode),
  ];
  const summarySheet: SheetSpec = { name: 'Ringkasan', rows: summaryRows, colWidths: [28, 10, 10, 10, 10, 14] };
  return buildXlsx([logSheet, summarySheet]);
}
