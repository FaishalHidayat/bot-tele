// Demo agentic AI: bot Telegram resmi saling berkirim pesan di grup uji milik sendiri.
// Semua bot berlabel bot (bukan menyamar sebagai manusia). Log di D1, unduh sebagai Excel/CSV.
// MODE=template memakai skenario tetap; MODE=llm memakai Workers AI dengan fallback ke template.
import { composeAuto } from './llm';
import { createApp, csvReport, xlsxReport } from './router';
import { sheetsHook, sheetsInit } from './sheets';

export default createApp({
  deps: (env, cfg) => ({
    compose: composeAuto,
    onLog: cfg.sheetsSync ? sheetsHook(env, cfg) : undefined,
  }),
  reports: { xlsx: xlsxReport, csv: csvReport },
  extraRoutes: { '/sheets/init': sheetsInit },
});
