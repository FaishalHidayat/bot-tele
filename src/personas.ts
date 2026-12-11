// Persona & tujuan tiap peran untuk mode llm, per skenario.
// Peran A = bot pembuka, B = bot penjawab (sama dengan scenarios.ts).
// Bot mana yang mendapat peran A/B dipilih acak saat percakapan dimulai,
// sehingga dengan 2 bot keduanya bergantian memerankan kedua persona.
import type { Role } from './scenarios';

export interface Persona {
  /** Label singkat peran, mis. "sales internet rumah". */
  role: string;
  /** Karakter/gaya bicara. */
  persona: string;
  /** Tujuan yang ingin dicapai dalam percakapan. */
  goal: string;
}

export const PERSONAS: Record<string, Record<Role, Persona>> = {
  penawaran_paket: {
    A: {
      role: 'sales internet rumah',
      persona: 'ramah, ringkas, tidak memaksa',
      goal: 'menawarkan paket internet 50 Mbps Rp250.000/bulan dengan gratis pemasangan dan mengajak lanjut ke pendaftaran',
    },
    B: {
      role: 'calon pelanggan ragu-ragu',
      persona: 'sopan tetapi skeptis, banyak bertanya soal harga dan kestabilan',
      goal: 'mencari tahu detail paket lalu memutuskan apakah tertarik atau ingin mempertimbangkan dulu',
    },
  },
  cs_komplain: {
    A: {
      role: 'pelanggan yang pesanannya terlambat',
      persona: 'sedikit kesal tetapi tetap sopan',
      goal: 'mendapat kepastian kapan pesanan TEST-1024 tiba',
    },
    B: {
      role: 'customer service toko online',
      persona: 'empatik, profesional, solutif',
      goal: 'meminta nomor pesanan, memberi status pengiriman, dan memastikan pelanggan puas',
    },
  },
  followup_demo: {
    A: {
      role: 'account executive perusahaan software',
      persona: 'proaktif dan teknis seperlunya',
      goal: 'menindaklanjuti demo produk dan menjadwalkan sesi teknis',
    },
    B: {
      role: 'manajer IT calon klien',
      persona: 'kritis dan fokus pada integrasi',
      goal: 'memastikan produk bisa diintegrasikan dengan CRM sebelum lanjut',
    },
  },
};

const GENERIC: Record<Role, Persona> = {
  A: { role: 'bot pembuka percakapan', persona: 'ramah dan ringkas', goal: 'memulai dan mengarahkan percakapan sesuai topik' },
  B: { role: 'bot penjawab', persona: 'sopan dan membantu', goal: 'menanggapi lawan bicara dengan relevan' },
};

export function personaFor(scenario: string, role: Role): Persona {
  return PERSONAS[scenario]?.[role] ?? GENERIC[role];
}
