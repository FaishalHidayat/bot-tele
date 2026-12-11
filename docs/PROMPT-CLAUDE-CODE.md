# Prompt untuk Claude Code: selesaikan proyek `tg-bot-demo`

Salin seluruh isi di bawah garis ini ke Claude Code, dijalankan dari folder `tg-bot-demo` (berisi `src/index.js`, `schema.sql`, `wrangler.toml`, `README.md`).

---

## Peran dan konteks

Kamu adalah engineer senior Cloudflare Workers. Proyek ini adalah **demo dan pengujian agentic AI**: beberapa bot Telegram resmi (berlabel bot) saling bertukar pesan di **grup Telegram milik saya sendiri**, mengikuti skenario template atau jawaban dinamis dari LLM. Semua kejadian dicatat dan bisa diunduh sebagai Excel dengan kolom **Date | Time | Template | Message | Sender | Destination | Status**.

Stack: Cloudflare Workers, D1, Cron Triggers, (opsional) Workers AI. Bahasa dokumentasi dan pesan ke saya: Bahasa Indonesia.

Kode awal sudah ada. Baca semua file dulu sebelum mengubah apa pun.

## Batasan yang tidak boleh dilanggar

- Semua pengirim adalah **bot resmi Telegram (Bot API)**, tampil sebagai bot. Dilarang memakai userbot/MTProto, akun manusia yang diotomatisasi, atau cara apa pun untuk menyamar sebagai manusia.
- Pesan hanya dikirim ke **grup uji milik saya** (`CHAT_ID`). Jangan menambah fitur kirim ke pengguna lain, broadcast, atau scraping.
- Tidak ada integrasi atau otomatisasi WhatsApp di proyek ini.
- Pengaman loop wajib dipertahankan: deduplikasi update, klaim langkah atomik, batas pesan per jam, batas kedalaman percakapan, verifikasi webhook secret.
- Jangan menaruh token atau secret di kode, repo, atau log. Pakai `wrangler secret`.

## Tugas (kerjakan berurutan, commit per tahap)

### Tahap 1: Review dan perbaikan
1. Review `src/index.js` secara menyeluruh: bug, race condition, error handling, kasus tepi (bot gagal kirim, update ganda, bot tidak ada di BOTS_JSON, grup salah).
2. **Verifikasi terhadap dokumentasi Telegram terbaru** (https://core.telegram.org/api/bots/bot-to-bot dan https://core.telegram.org/bots/features#bot-to-bot-communication): syarat bot menerima pesan bot lain (Bot-to-Bot Communication Mode, mention/reply, privacy mode, admin), `reply_parameters`, `sendChatAction`, batas rate. Perbaiki kode bila asumsinya berbeda dari dokumentasi.
3. Rapikan struktur: pecah `index.js` menjadi modul (`scenarios.js`, `telegram.js`, `db.js`, `export.js`, `router.js`) tanpa mengubah perilaku. Pakai TypeScript jika memungkinkan.
4. Tambah validasi konfigurasi saat startup (BOTS_JSON valid, minimal 2 bot, CHAT_ID terisi) dengan pesan error yang jelas.

### Tahap 2: Export Excel asli (.xlsx)
1. Tambah endpoint `/export.xlsx` dan perintah `/report` yang mengirim berkas `.xlsx` sungguhan (gunakan library yang berjalan di Workers, mis. SheetJS atau exceljs; pastikan kompatibel dengan runtime Workers).
2. Sheet **Log** dengan kolom: Date, Time, Template, Message, Sender, Destination, Status. Header tebal, lebar kolom wajar, freeze header, autofilter.
3. Sheet **Ringkasan**: jumlah pesan per hari, per pasangan bot, per skenario, dan persentase gagal.
4. Pertahankan `/export` (CSV) sebagai cadangan. Dukung filter tanggal `?from=YYYY-MM-DD&to=YYYY-MM-DD`.

### Tahap 3: Mode agentic (jawaban dinamis LLM)
1. Tambah mode `MODE=template|llm` (default `template`).
2. Mode `llm`: tiap bot punya **persona dan tujuan** (konfigurasi di `personas.js`, mis. "sales internet rumah" dan "calon pelanggan ragu-ragu"). Balasan dibuat lewat Workers AI (binding `AI`) dengan prompt yang menyertakan persona, riwayat percakapan (ambil dari D1), dan instruksi singkat (maks 2 kalimat, Bahasa Indonesia, tandai akhir percakapan dengan token tertentu).
3. Simpan riwayat pesan per percakapan di D1 (tabel `messages`) untuk konteks.
4. Fallback: bila LLM gagal atau timeout, pakai template skenario dan catat di kolom Status.
5. Pengaman tambahan untuk mode LLM: batas panjang balasan, batas token per hari, filter konten sederhana, dan batas kedalaman tetap berlaku. Tambah kolom `Mode` di log (template/llm).

### Tahap 4: Pencatatan tambahan (opsional, kerjakan jika sederhana)
Sinkron log ke Google Sheets via service account (append baris per pesan) dengan feature flag `SHEETS_SYNC=on|off`. Jika terlalu rumit di Workers, buat sebagai endpoint terpisah dan jelaskan alasannya.

### Tahap 5: Pengujian
1. Siapkan Vitest dengan `@cloudflare/vitest-pool-workers` (atau Miniflare) beserta D1 lokal.
2. Mock Telegram API. Uji minimal: alur penuh satu skenario dari awal sampai tutup, update ganda tidak membalas dua kali, bot yang bukan gilirannya diam, batas per jam, batas kedalaman, webhook secret salah ditolak, format kolom export, fallback LLM ke template.
3. Pastikan `npm test` hijau dan tambahkan skrip `npm run dev`, `npm run deploy`, `npm run test`, `npm run lint`.

### Tahap 6: Deploy dan dokumentasi
1. Perbarui `README.md`: arsitektur singkat (diagram teks), langkah setup BotFather, langkah deploy, daftar variabel dan secret, cara uji (`/setup`, `/demo`, `/report`), troubleshooting (bot tidak menerima pesan bot lain, webhook tidak masuk, D1 error), dan cara menambah skenario/persona.
2. Buat `scripts/check-env.mjs` yang memeriksa kelengkapan konfigurasi sebelum deploy.
3. Jalankan `wrangler dev` dan uji alur lokal sejauh mungkin. Untuk bagian yang butuh token asli, buat **daftar centang uji manual** untuk saya.

## Kriteria selesai

- [ ] `npm test` dan `npm run lint` lulus.
- [ ] Satu percakapan penuh antara 2 bot berjalan di grup uji dan tertutup otomatis.
- [ ] Log terisi benar dengan kolom Date, Time, Template, Message, Sender, Destination, Status.
- [ ] `/export.xlsx` menghasilkan berkas Excel yang terbuka normal dengan dua sheet.
- [ ] Mode `llm` berfungsi dengan fallback ke template.
- [ ] Tidak ada secret di repo; README lengkap.
- [ ] Ringkasan akhir untuk saya: apa yang selesai, apa yang belum bisa diuji tanpa token asli, dan langkah manual yang tersisa.

## Cara kerja

Mulai dengan rencana singkat dan daftar file yang akan diubah, lalu kerjakan tahap demi tahap. Jika ada keputusan desain yang berdampak besar (mis. memilih library xlsx atau model Workers AI), tanyakan satu pertanyaan ringkas dengan rekomendasimu; selain itu putuskan sendiri dan catat alasannya di README.
