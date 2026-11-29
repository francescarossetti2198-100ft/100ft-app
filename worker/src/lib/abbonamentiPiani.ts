// I piani di abbonamento 100FT — chiave, nome, prezzo (in €).
// ⚠️ Tenere in sync con frontend/src/abbonamenti.js.
export type PianoKey = "full" | "trio" | "solo" | "fitnessdream";

export const PIANI: { key: PianoKey; nome: string; prezzo: number }[] = [
  { key: "full", nome: "FULL", prezzo: 60 },
  { key: "trio", nome: "TRIO", prezzo: 50 },
  { key: "solo", nome: "SOLO", prezzo: 30 },
  { key: "fitnessdream", nome: "FITNESSDREAM", prezzo: 30 },
];

// PROMO (nov 2026): lo assegna solo la coach, con un prezzo diverso per ogni atleta
// (tabella abbonamenti_promo, congelato in pagamenti.prezzo) — quindi niente prezzo fisso
// qui e non è tra i piani che l'atleta può scegliere.
export const PIANO_PROMO = { key: "promo", nome: "PROMO" } as const;

// Piani non più offerti ma che possono ancora comparire in dati storici (pagamenti,
// scelte, suddivisioni). Servono a mostrarne nome/prezzo senza offrirli nella scelta.
const PIANI_STORICI: { key: string; nome: string; prezzo: number }[] = [
  { key: "mix", nome: "MIX", prezzo: 50 },
];

const BY_KEY = new Map(PIANI.map((p) => [p.key, p]));
// include anche gli storici: per leggere nome/prezzo di un piano vecchio già salvato.
const BY_KEY_TUTTI = new Map<string, { nome: string; prezzo: number | null }>([
  ...PIANI.map((p) => [p.key, p] as const),
  ...PIANI_STORICI.map((p) => [p.key, p] as const),
  [PIANO_PROMO.key, { nome: PIANO_PROMO.nome, prezzo: null }],
]);

// Un piano "valido" è uno di quelli ANCORA offerti — usato per validare la scelta di un atleta.
export function pianoValido(key: string): key is PianoKey {
  return BY_KEY.has(key as PianoKey);
}

// Piani che può assegnare la coach: quelli offerti + PROMO.
export function pianoValidoCoach(key: string): boolean {
  return pianoValido(key) || key === PIANO_PROMO.key;
}

// Chiavi dei piani con una % di suddivisione da impostare (offerti + PROMO).
export const CHIAVI_SUDDIVISIONE: string[] = [...PIANI.map((p) => p.key), PIANO_PROMO.key];

// Prezzo fisso del piano; null per PROMO (il prezzo è dell'atleta, vedi prezzoDelMese).
export function prezzoPiano(key: string | null | undefined): number | null {
  return key ? (BY_KEY_TUTTI.get(key)?.prezzo ?? null) : null;
}

export function nomePiano(key: string | null | undefined): string | null {
  return key ? (BY_KEY_TUTTI.get(key)?.nome ?? null) : null;
}

// Prezzo pieno di un mese per un atleta: quello congelato nel pagamento se c'è, altrimenti
// per PROMO il prezzo PROMO attuale dell'atleta, per gli altri piani il prezzo fisso.
export function prezzoDelMese(
  piano: string | null | undefined,
  prezzoCongelato: number | null | undefined,
  prezzoPromo: number | null | undefined
): number | null {
  if (!piano) return null;
  if (piano === PIANO_PROMO.key) return prezzoCongelato ?? prezzoPromo ?? null;
  return prezzoPiano(piano);
}
