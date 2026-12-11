// Template skenario. from: 'A' = bot pembuka, 'B' = bot penjawab.
// Langkah harus bergantian A, B, A, ... (diperiksa oleh uji).
// Tambah skenario baru di sini, lalu tambahkan persona-nya di personas.ts untuk mode llm.

export type Role = 'A' | 'B';

export interface Step {
  from: Role;
  text: string;
}

export interface Scenario {
  title: string;
  steps: Step[];
}

export const SCENARIOS: Record<string, Scenario> = {
  penawaran_paket: {
    title: 'Penawaran paket internet rumah',
    steps: [
      { from: 'A', text: 'Halo, ini simulasi telesales. Kami punya paket internet rumah baru. Apakah Anda berminat?' },
      { from: 'B', text: 'Tertarik. Bisa dikirim detail kecepatan dan harganya?' },
      { from: 'A', text: 'Paket 50 Mbps, Rp250.000 per bulan, gratis pemasangan. Mau dilanjutkan?' },
      { from: 'B', text: 'Terima kasih, saya pertimbangkan dulu. Simulasi selesai.' },
    ],
  },
  cs_komplain: {
    title: 'Komplain pesanan ke customer service',
    steps: [
      { from: 'A', text: 'Halo Customer Service, pesanan saya belum sampai sejak 3 hari lalu.' },
      { from: 'B', text: 'Mohon maaf atas ketidaknyamanannya. Boleh sebutkan nomor pesanannya?' },
      { from: 'A', text: 'Nomor pesanan TEST-1024.' },
      { from: 'B', text: 'Pesanan TEST-1024 sedang dalam pengiriman, estimasi tiba besok. Ada lagi yang bisa dibantu?' },
      { from: 'A', text: 'Cukup, terima kasih. Simulasi selesai.' },
    ],
  },
  followup_demo: {
    title: 'Follow-up demo produk',
    steps: [
      { from: 'A', text: 'Selamat siang, kami follow-up demo produk kemarin. Ada pertanyaan tambahan?' },
      { from: 'B', text: 'Ada. Apakah bisa diintegrasikan dengan sistem CRM kami?' },
      { from: 'A', text: 'Bisa, lewat API dan webhook. Kami jadwalkan sesi teknis minggu depan?' },
      { from: 'B', text: 'Baik, tolong kirim opsi jadwalnya. Simulasi selesai.' },
    ],
  },
};

/** Kalimat penutup bila mode llm melewati panjang template dan LLM gagal. */
export const FALLBACK_CLOSING = 'Terima kasih atas waktunya. Simulasi selesai.';

export function scenarioNames(): string[] {
  return Object.keys(SCENARIOS);
}

/** Peran pengirim untuk langkah ke-`step` (0-based). Template menentukan; di luar template bergantian A/B. */
export function roleForStep(scenario: Scenario, step: number): Role {
  return scenario.steps[step]?.from ?? (step % 2 === 0 ? 'A' : 'B');
}
