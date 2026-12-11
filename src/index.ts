// Demo agentic AI: bot Telegram resmi saling berkirim pesan di grup uji milik sendiri.
// Semua bot berlabel bot (bukan menyamar sebagai manusia). Log di D1, unduh sebagai Excel/CSV.
import { composeTemplate } from './conversation';
import { createApp, csvReport, xlsxReport } from './router';

export default createApp({
  deps: () => ({ compose: composeTemplate }),
  reports: { xlsx: xlsxReport, csv: csvReport },
});
