# tg-bot-demo: bot Telegram saling berkirim pesan (demo & pengujian agentic AI)

Dua bot Telegram resmi (atau lebih) bercakap di **grup Telegram milik Anda sendiri**, mengikuti
skenario template (`MODE=template`) atau jawaban dinamis dari LLM (`MODE=llm`, Workers AI).
Semua kejadian dicatat di D1 dan bisa diunduh sebagai Excel/CSV dengan kolom
**Date | Time | Template | Message | Sender | Destination | Status** (+ **Mode**).

Semua pengirim adalah bot resmi lewat Bot API dan tampil sebagai bot. Proyek ini untuk pengujian dan
demo, bukan untuk menyamar sebagai manusia, broadcast, atau mengirim pesan ke pengguna lain.

Stack: Cloudflare Workers (TypeScript), D1, Cron Triggers, Workers AI (opsional), Google Sheets (opsional).

---

## 1. Arsitektur

```
                 (1) Cron / /demo / GET /demo
                              │
                              ▼
┌──────────────────── Cloudflare Worker ────────────────────┐
│ router.ts ─ /webhook/<bot>  /setup /demo /export(.xlsx)    │
│     │                                                       │
│     ├─ conversation.ts ─ klaim langkah atomik, giliran,     │
│     │      │              batas per jam & kedalaman          │
│     │      ├─ scenarios.ts (MODE=template)                   │
│     │      └─ llm.ts + personas.ts (MODE=llm) ──► Workers AI │
│     │                     └─ fallback ke template            │
│     ├─ db.ts ──► D1: conversations, log, messages,          │
│     │                seen_updates, ai_usage                  │
│     ├─ export.ts + xlsx.ts ─ CSV / XLSX (Log + Ringkasan)   │
│     └─ sheets.ts ─ (SHEETS_SYNC=on) ──► Google Sheets        │
└───────────┬──────────────────────────────────▲─────────────┘
            │ sendMessage (Bot API)            │ webhook (secret token)
            ▼                                  │
     ┌──────────── Grup Telegram uji (CHAT_ID) ──────────────┐
     │  bot alpha: "@beta_bot Halo ... #c12"                  │
     │  bot beta (reply): "@alpha_bot Tertarik ... #c12"      │
     └────────────────────────────────────────────────────────┘
```

Alur satu percakapan:
1. Cron atau `/demo` memilih skenario dan pasangan bot acak (A = pembuka, B = penjawab), membuat baris
   `conversations` dengan langkah pertama sudah **diklaim**, lalu bot A mengirim pesan.
2. Telegram mengantarkan pesan bot A ke bot lain di grup (Bot-to-Bot Communication) lewat webhook.
3. Bot yang gilirannya mengklaim langkah berikutnya secara atomik di D1, lalu membalas (reply + mention).
4. Berulang sampai template habis, LLM menulis `[SELESAI]`, atau `MAX_DEPTH` tercapai; status menjadi `done`.

Setiap pesan membawa tag `#c<id>` untuk mengaitkannya ke percakapan.

## 2. Struktur file

| File | Isi |
|---|---|
| `src/index.ts` | Entry point: merakit router dengan mode, laporan, dan Sheets |
| `src/router.ts` | HTTP routes, webhook, perintah grup (`/demo`, `/report`, `/help`), Cron, `/setup` |
| `src/conversation.ts` | Mulai percakapan, balas pesan bot, pengaman loop |
| `src/scenarios.ts` | Template skenario |
| `src/personas.ts` | Persona & tujuan per peran untuk mode llm |
| `src/llm.ts` | Prompt, panggilan Workers AI, sanitasi, filter konten, fallback |
| `src/telegram.ts` | Klien Bot API (retry 429, redaksi token) |
| `src/db.ts` | Semua query D1 |
| `src/export.ts`, `src/xlsx.ts` | CSV, ringkasan, penulis .xlsx |
| `src/sheets.ts` | Sinkron Google Sheets (service account) |
| `src/config.ts` | Tipe `Env` dan validasi konfigurasi |
| `migrations/` | Migrasi D1 (pengganti `schema.sql`) |
| `scripts/check-env.mjs` | Pemeriksa konfigurasi sebelum deploy |
| `test/` | Uji Vitest di runtime Workers |

## 3. Siapkan 2 bot di @BotFather

Lakukan untuk **setiap** bot (mulai dengan 2 bot, mis. `alpha` dan `beta`):
1. `/newbot`, simpan **token** dan **username** (selalu berakhiran `bot`).
2. **Bot-to-Bot Communication**: `/mybots` → pilih bot → *Bot Settings* → aktifkan mode komunikasi antar bot.
   `/setup` juga mencoba mengaktifkannya lewat API (`setMySettings`, `can_communicate_with_bots`).
3. **Privacy mode off**: *Bot Settings* → *Group Privacy* → **Turn off**. Diaktifkan juga oleh `/setup`
   (`can_read_all_group_messages`). Alternatif: jadikan bot admin grup.

> Catatan verifikasi: halaman core.telegram.org tidak bisa diakses dari lingkungan pembuatan proyek ini, jadi
> asumsi API diverifikasi terhadap spesifikasi Bot API **10.5 (22 Nov 2026)** versi mesin (mirror GitHub).
> Kode dibuat aman untuk kedua kemungkinan: setiap pesan bot sekaligus **me-mention** dan **me-reply**
> lawan bicaranya, sehingga tetap terkirim walau Telegram mensyaratkan salah satunya. Bila `setMySettings`
> ditolak (respons `/setup` menunjukkan `bot_to_bot_settings.ok: false`), aktifkan langkah 2-3 manual.

## 4. Siapkan grup

1. Buat grup Telegram, tambahkan kedua bot (menjadikan keduanya admin paling aman).
2. Ambil **ID grup** (angka negatif, mis. `-1001234567890`), misalnya dengan menambahkan sementara bot
   seperti @RawDataBot atau dari log `getUpdates`, lalu keluarkan lagi bot itu.
3. Ambil **ID Telegram Anda** (mis. lewat @userinfobot) untuk `ADMIN_USER_ID`.

## 5. Deploy ke Cloudflare

```bash
npm install
```
```bash
npx wrangler login
```
```bash
npx wrangler d1 create tg_bot_demo
```
Salin `database_id` ke `wrangler.toml`.

Isi secret (nilai diketik saat diminta, tidak tersimpan di repo):
```bash
npx wrangler secret put BOTS_JSON
```
```bash
npx wrangler secret put WEBHOOK_SECRET
```
```bash
npx wrangler secret put ADMIN_KEY
```
```bash
npx wrangler secret put CHAT_ID
```
```bash
npx wrangler secret put ADMIN_USER_ID
```
`CHAT_ID` dan `ADMIN_USER_ID` bukan rahasia, tetapi disimpan sebagai secret agar tidak ikut ter-commit ke repo publik.

Format `BOTS_JSON` (satu baris):
```json
[{"name":"alpha","token":"123456:AAA..."},{"name":"beta","token":"654321:BBB..."}]
```
`name` dipakai di URL webhook (`/webhook/alpha`) dan di log. `username` (tanpa `@`) opsional: bila tidak
diisi, Worker mencarinya sendiri lewat `getMe`. Bot dikenali dari ID-nya (angka sebelum `:` di token).

Deploy (menjalankan `check-env`, migrasi D1 remote, lalu `wrangler deploy`):
```bash
npm run deploy
```

Daftarkan webhook sekali setelah deploy:
```bash
curl -H "Authorization: Bearer $ADMIN_KEY" https://tg-bot-demo.<akun>.workers.dev/setup
```

## 6. Variabel & secret

| Nama | Jenis | Wajib | Default | Keterangan |
|---|---|---|---|---|
| `BOTS_JSON` | secret | ya | | Daftar bot (min. 2) |
| `WEBHOOK_SECRET` | secret | ya | | 16-256 karakter `A-Z a-z 0-9 _ -`, dikirim Telegram di header `X-Telegram-Bot-Api-Secret-Token` |
| `ADMIN_KEY` | secret | ya | | Min. 16 karakter, untuk `/setup`, `/demo`, `/export*`, `/sheets/init` |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | secret | jika Sheets on | | JSON kunci service account |
| `CHAT_ID` | secret (atau var) | ya | | ID grup uji (negatif) |
| `ADMIN_USER_ID` | secret (atau var) | ya | | ID Telegram admin untuk perintah grup |
| `MAX_PER_HOUR` | var | | `20` | Batas percobaan kirim per jam (semua bot) |
| `MAX_DEPTH` | var | | `6` | Maks. jumlah pesan per percakapan |
| `MODE` | var | | `template` | `template` atau `llm` |
| `AI_MODEL` | var | | `@cf/meta/llama-3.1-8b-instruct` | Model Workers AI |
| `LLM_TIMEOUT_MS` | var | | `8000` | Timeout LLM, lalu fallback |
| `MAX_AI_TOKENS_PER_DAY` | var | | `20000` | Kuota token harian (WIB); habis berarti fallback |
| `MAX_REPLY_CHARS` | var | | `280` | Panjang maks. balasan LLM |
| `SHEETS_SYNC` | var | | `off` | `on` untuk sinkron ke Google Sheets |
| `SHEET_ID`, `SHEET_TAB` | var | jika Sheets on | `Log` | Spreadsheet tujuan |
| `TYPING_DELAY_MS` | var | | `1200,3000` | Jeda "mengetik" min,maks (≤ 4500) |

Konfigurasi divalidasi saat request pertama. Bila salah, Worker membalas 500; detail masalah hanya
ditampilkan bila request membawa `ADMIN_KEY` yang benar, mis. `curl -H "Authorization: Bearer ..." .../`.

## 7. Cara uji

ADMIN_KEY bisa dikirim lewat header `Authorization: Bearer <ADMIN_KEY>` (disarankan, tidak tercatat di
log URL) atau `?key=<ADMIN_KEY>`.

| Aksi | Cara |
|---|---|
| Cek hidup | `GET /` → `{"ok":true,"bots":2,"mode":"template"}` |
| Daftarkan webhook & cek bot | `GET /setup` → status webhook, bot-to-bot, privacy, keanggotaan grup per bot |
| Cari ID grup yang benar | `GET /chats` → grup lain yang pernah mengirim update ke bot (hanya dicatat, tidak dibalas) |
| Mulai percakapan | `GET /demo?scenario=cs_komplain` atau ketik `/demo cs_komplain` di grup (admin saja) |
| Laporan Excel | `GET /export.xlsx?from=2026-12-01&to=2026-12-31` atau ketik `/report` di grup |
| Laporan CSV | `GET /export` atau `/report csv 2026-12-01 2026-12-31` |
| Bantuan | ketik `/help` di grup (menampilkan juga status jadwal otomatis) |
| Hentikan percakapan berjalan | ketik `/stop` di grup |
| Jeda / lanjutkan jadwal otomatis | ketik `/pause` atau `/resume` di grup (`/demo` manual tetap bisa saat dijeda) |
| Jadwal otomatis | `crons` di `wrangler.toml` (default tiap 2 jam) |

Excel berisi sheet **Log** (header tebal, lebar kolom, freeze header, autofilter) dan sheet **Ringkasan**
(total, per hari, per pasangan bot, per skenario, per mode, persentase gagal, jumlah fallback LLM).

Status di log: `sent`, `sent (fallback template: <alasan>)`, atau `failed: <pesan error Telegram>`.
Status percakapan di D1: `active`, `done`, `failed`, `rate_limited`, `stalled`, `stopped`.

### Menghentikan bot
- `/stop` (admin, di grup): semua percakapan yang sedang berjalan langsung ditandai `stopped`; balasan
  berikutnya tidak akan dikirim karena setiap langkah harus diklaim dari percakapan berstatus `active`.
- `/pause` (admin, di grup): Cron tetap berjalan untuk pemeliharaan, tetapi tidak memulai percakapan baru.
  Status jeda disimpan di D1 (tabel `settings`), jadi tetap berlaku setelah deploy ulang. `/resume` membatalkannya.
- Darurat: keluarkan bot dari grup, atau hapus jadwal di dashboard Cloudflare
  (Workers & Pages → tg-bot-demo → Settings → Trigger Events).

## 8. Mode agentic (`MODE=llm`)

1. Ubah `MODE = "llm"` di `wrangler.toml` lalu `npm run deploy`. Binding `[ai]` sudah ada.
2. Setiap peran (A/B) per skenario punya persona dan tujuan di `src/personas.ts`, mis. *sales internet rumah*
   vs *calon pelanggan ragu-ragu*. Bot yang mendapat peran A/B diacak per percakapan.
3. Prompt berisi persona, tujuan, riwayat percakapan dari tabel `messages`, dan aturan: maks. 2 kalimat,
   Bahasa Indonesia, tanpa tautan/kontak, tidak mengaku manusia, akhiri dengan `[SELESAI]`.
4. **Fallback ke template** bila: binding AI tidak ada, error, timeout, kuota token harian habis, balasan
   kosong, atau tertahan filter konten. Alasannya masuk kolom Status. Bila percakapan sudah melewati panjang
   template, fallback memakai kalimat penutup dan percakapan ditutup.
5. Pengaman: `MAX_REPLY_CHARS`, `MAX_AI_TOKENS_PER_DAY` (tabel `ai_usage`), filter konten, `MAX_DEPTH`,
   `MAX_PER_HOUR`. Mode dikunci per percakapan, jadi mengganti `MODE` tidak mengacaukan percakapan yang sedang berjalan.

## 9. Sinkron Google Sheets (opsional)

1. Buat service account di Google Cloud, aktifkan **Google Sheets API**, unduh kunci JSON.
2. Bagikan spreadsheet ke `client_email` service account sebagai **Editor**.
3. `npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON` (tempel isi JSON).
4. Di `wrangler.toml`: `SHEETS_SYNC = "on"`, `SHEET_ID = "<id dari URL>"`, `SHEET_TAB = "Log"` (tab harus ada).
5. Deploy, lalu uji koneksi sekaligus tulis header:
   `curl -X POST -H "Authorization: Bearer $ADMIN_KEY" https://<worker>/sheets/init`

Setiap baris log ditambahkan ke sheet. Kegagalan sinkron hanya dicatat di log Worker dan tidak menghentikan
percakapan; D1 tetap sumber data utama, sehingga `/export.xlsx` selalu lengkap.

## 10. Pengaman bawaan

- Deduplikasi update per bot (`seen_updates`, dibersihkan otomatis setelah 3 hari).
- Klaim langkah atomik (`UPDATE ... WHERE step = ? AND status = 'active'`): tidak ada balasan ganda,
  termasuk saat dua update datang bersamaan.
- Hanya bot yang gilirannya yang membalas, hanya ke lawan bicara yang benar; bot asing dan grup lain diabaikan.
- Batas pesan per jam dicek sebelum **setiap** pesan; batas kedalaman berlaku di semua mode.
- Percakapan yang macet > 15 menit ditandai `stalled` oleh Cron.
- Webhook diverifikasi dengan secret token (perbandingan waktu-konstan).
- Token tidak pernah ditulis ke log/laporan (redaksi otomatis pada pesan error).
- Pesan hanya dikirim ke `CHAT_ID`.

## 11. Menambah skenario atau persona

1. Tambahkan entri di `SCENARIOS` (`src/scenarios.ts`). Langkah harus bergantian `A`, `B`, `A`, ... dimulai `A`.
2. Tambahkan persona `A` dan `B` dengan kunci yang sama di `PERSONAS` (`src/personas.ts`).
3. `npm test` (ada uji yang memastikan setiap skenario bergantian A/B dan punya persona), lalu `npm run deploy`.

Menambah bot ketiga: cukup tambah objek di `BOTS_JSON`, `wrangler secret put BOTS_JSON`, lalu `/setup` lagi.

## 12. Troubleshooting

**Bot tidak membalas pesan bot lain**
- Buka `/setup`: `bot_to_bot_settings.ok` harus `true` dan `privacy_mode_off` `true`. Bila tidak, aktifkan
  manual di @BotFather (langkah 3), lalu jalankan `/setup` lagi.
- `chat_member_status` harus `member` atau `administrator`. Jika `left` atau `chat not found`, bot belum ada di
  grup atau `CHAT_ID` salah. Tambahkan bot ke grup, kirim pesan apa saja di grup, lalu buka `/chats`: ID grup
  yang terlihat bot muncul di sana. Grup biasa yang di-upgrade menjadi supergroup (mis. saat bot dijadikan admin)
  mendapat ID baru berawalan `-100`; perbarui secret `CHAT_ID` dengan ID tersebut.
- Pastikan `username` di `BOTS_JSON` sama persis dengan username bot (`username_matches: true`).
- Cek status percakapan di D1: `npx wrangler d1 execute tg_bot_demo --remote --command "SELECT * FROM conversations ORDER BY id DESC LIMIT 5"`.
  `rate_limited` berarti `MAX_PER_HOUR` tercapai.

**Webhook tidak masuk**
- `https://api.telegram.org/bot<TOKEN>/getWebhookInfo` (buka sendiri, jangan dibagikan): lihat `url`,
  `last_error_message`, `pending_update_count`.
- `403` di log Worker berarti `WEBHOOK_SECRET` berubah setelah `/setup`; jalankan `/setup` lagi.
- `500 Konfigurasi tidak valid`: buka `/` dengan ADMIN_KEY untuk melihat daftar masalah.
- Lihat log langsung: `npx wrangler tail`.

**D1 error**
- `no such table` / `no such column`: jalankan `npm run db:migrate:remote`.
- `database_id` salah: cocokkan dengan `npx wrangler d1 list`.

**Mode llm selalu fallback**
- Lihat alasan di kolom Status. `kuota token harian habis` berarti naikkan `MAX_AI_TOKENS_PER_DAY`;
  `timeout` berarti naikkan `LLM_TIMEOUT_MS`; `binding AI tidak ada` berarti periksa `[ai]` di `wrangler.toml`.

## 13. Pengembangan lokal

```bash
cp .dev.vars.example .dev.vars
```
```bash
npm run check-env -- --local
```
```bash
npm test
```
```bash
npm run lint
```

`npm run dev` menjalankan `wrangler dev` dengan `wrangler.toml`. Karena binding AI di Workers selalu
berjalan remote, perintah ini butuh `wrangler login` dan subdomain workers.dev. Untuk menjalankan
**sepenuhnya lokal** (tanpa AI, mode template):

```bash
npx wrangler d1 migrations apply tg_bot_demo_test --local -c wrangler.test.toml
```
```bash
npx wrangler dev -c wrangler.test.toml
```

Uji otomatis berjalan di runtime Workers (`@cloudflare/vitest-plugin`) dengan D1 lokal; Telegram dan
Workers AI di-mock. Harness uji meniru Telegram: setiap pesan bot diantar ke webhook bot lain.

## 14. Keputusan desain

- **TypeScript + modul**: tipe untuk `Env`, update Telegram, dan baris D1; perilaku awal dipertahankan.
- **XLSX dengan penulis sendiri + fflate**: `exceljs` bergantung pada stream Node (rawan di Workers) dan SheetJS
  versi npm (Community) tidak mendukung header tebal. Penulis OOXML kecil (`src/xlsx.ts`, ±200 baris) cukup
  untuk header tebal, lebar kolom, freeze, autofilter, format persen, dan dua sheet. Diuji terbuka normal di
  openpyxl dan LibreOffice.
- **Model `@cf/meta/llama-3.1-8b-instruct`**: murah dan cepat, cukup untuk balasan 2 kalimat; ganti via `AI_MODEL`.
- **Migrasi D1** menggantikan `schema.sql`, supaya perubahan skema (kolom `mode`, tabel `messages`) bisa
  diterapkan ke database yang sudah ada. `0001_init.sql` identik dengan `schema.sql` lama dan aman dijalankan ulang.
- **Langkah pertama diklaim sebelum dikirim** dan status `done` ditulis sebelum pesan terakhir dikirim, untuk
  menutup race condition ketika balasan bot lawan datang lebih cepat dari UPDATE D1.
- **`@cloudflare/vitest-plugin`**: pengganti resmi `@cloudflare/vitest-pool-workers` (sudah deprecated).
- **Sinkron Sheets langsung di Worker** (bukan endpoint terpisah): JWT RS256 bisa ditandatangani dengan WebCrypto,
  jadi tidak perlu library Google.

## 15. Daftar centang uji manual (butuh token asli)

- [ ] Dua bot dibuat; Bot-to-Bot Communication aktif; privacy off; keduanya di grup uji.
- [ ] `npm run check-env` lulus (database_id, CHAT_ID, ADMIN_USER_ID, 3 secret).
- [ ] `npm run deploy` sukses; `GET /` → `bots: 2`.
- [ ] `GET /setup`: untuk kedua bot `webhook.ok`, `bot_to_bot_settings.ok`, `username_matches`, `privacy_mode_off` = `true`, `chat_member_status` = `member`/`administrator`.
- [ ] Ketik `/help` di grup → hanya satu bot menjawab.
- [ ] Ketik `/demo cs_komplain` → 5 pesan bergantian, masing-masing reply ke pesan sebelumnya, lalu berhenti sendiri.
- [ ] Ketik `/demo` dari akun lain (bukan admin) → tidak ada respons.
- [ ] `GET /export.xlsx` → terbuka normal di Excel, dua sheet, kolom Date | Time | Template | Message | Sender | Destination | Status | Mode.
- [ ] Ketik `/report` → berkas .xlsx terkirim ke grup.
- [ ] Ubah `MODE = "llm"`, deploy, `/demo penawaran_paket` → balasan dinamis berbahasa Indonesia, Mode = `llm`, percakapan tertutup.
- [ ] Uji fallback: set `LLM_TIMEOUT_MS = "500"` sementara → Status `sent (fallback template: timeout)`.
- [ ] Tunggu satu jadwal Cron → satu percakapan baru otomatis.
- [ ] (Opsional) Sheets: `POST /sheets/init` → `{"ok":true}`; baris baru muncul setiap pesan.
- [ ] Kembalikan `MODE`/`LLM_TIMEOUT_MS` ke nilai yang diinginkan.
