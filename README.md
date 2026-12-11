# tg-bot-demo — Bot Telegram saling kirim template (pengujian & demo agentic AI)

Bot A dan Bot B (bisa lebih) berbicara di grup Telegram milik Anda sesuai skenario template,
lalu semua kejadian dicatat dan bisa diunduh sebagai Excel/CSV: Date | Time | Template | Message | Sender | Destination | Status.
Semua bot tampil sebagai bot. Ini untuk pengujian dan demo, bukan untuk menyamar sebagai manusia.

## 1. Siapkan bot (@BotFather)
Untuk setiap bot (minimal 2):
1. /newbot, simpan token dan username.
2. Bot Settings > aktifkan **Bot-to-Bot Communication Mode**.
3. Bot Settings > Group Privacy > **Turn off** (atau jadikan bot admin di grup).

## 2. Siapkan grup
1. Buat grup Telegram, tambahkan semua bot (jadikan admin lebih aman).
2. Ambil ID grup (angka negatif, mis. -1001234567890) dan ID Telegram Anda (mis. lewat @userinfobot).

## 3. Deploy ke Cloudflare
```bash
npm i -g wrangler
wrangler login
wrangler d1 create tg_bot_demo        # salin database_id ke wrangler.toml
wrangler d1 execute tg_bot_demo --remote --file=schema.sql
# isi CHAT_ID dan ADMIN_USER_ID di wrangler.toml, lalu:
wrangler secret put BOTS_JSON         # lihat format di bawah
wrangler secret put WEBHOOK_SECRET    # string acak, mis. 32 karakter
wrangler secret put ADMIN_KEY         # string acak untuk akses /setup /demo /export
wrangler deploy
```
Format BOTS_JSON (satu baris):
```json
[{"name":"alpha","username":"alpha_test_bot","token":"123:AAA"},{"name":"beta","username":"beta_test_bot","token":"456:BBB"}]
```

## 4. Aktifkan dan uji
- Daftarkan webhook sekali: `https://<worker>.workers.dev/setup?key=ADMIN_KEY`
- Uji manual: `https://<worker>.workers.dev/demo?key=ADMIN_KEY&scenario=cs_komplain`
  atau ketik `/demo` di grup (hanya akun admin yang direspons).
- Jadwal otomatis: Cron di wrangler.toml.
- Laporan: `https://<worker>.workers.dev/export?key=ADMIN_KEY` atau ketik `/report` di grup. File CSV bisa dibuka langsung di Excel.

## Pengaman bawaan
- Deduplikasi update, klaim langkah atomik (tidak ada balasan ganda).
- Batas pesan per jam (MAX_PER_HOUR) dan kedalaman percakapan (MAX_DEPTH).
- Hanya bot yang gilirannya yang membalas, dan hanya ke lawan bicara yang benar.
- Webhook diverifikasi dengan secret token.

## Menyesuaikan
- Template pesan: objek `SCENARIOS` di `src/index.js`.
- Jadwal: `crons` di `wrangler.toml`. Zona waktu log: WIB.
- Demo agentic AI: ganti `step.text` dengan panggilan LLM (mis. Workers AI) agar bot menjawab dinamis.
