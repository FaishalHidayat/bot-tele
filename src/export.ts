// Export laporan. Kolom wajib: Date | Time | Template | Message | Sender | Destination | Status (+ Mode).
import type { LogRow } from './db';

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
  return '﻿' + [LOG_HEADER.join(','), ...lines].join('\r\n'); // BOM agar Excel membaca UTF-8
}

export function isFailed(status: string): boolean {
  return status.startsWith('failed');
}
