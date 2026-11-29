// I piani di abbonamento 100FT. Il prezzo NON si mostra mai nell'app dell'atleta —
// solo sulla dashboard coach. ⚠️ Tenere in sync con worker/src/lib/abbonamentiPiani.ts
// e con il volantino frontend/public/abbonamenti-info.jpg.
export const PIANI = [
  {
    key: "full",
    nome: "FULL",
    giorni: "Lun · Mar · Mer · Ven",
    prezzo: 60,
    colore: "var(--livello-5)",
  },
  {
    key: "trio",
    nome: "TRIO",
    giorni: "Lun · Mer · Ven",
    prezzo: 50,
    colore: "var(--livello-2)",
  },
  {
    key: "solo",
    nome: "SOLO",
    giorni: "1 giorno a settimana a scelta",
    prezzo: 30,
    colore: "var(--livello-1)",
  },
  {
    key: "fitnessdream",
    nome: "FITNESSDREAM",
    giorni:
      "Lun · Mer · Ven — valido solo per chi ha un abbonamento attivo ai corsi della palestra FitnessDream",
    prezzo: 30,
    colore: "var(--sessione-extra)",
  },
];

// Nota fissa in fondo alla card "Abbonamenti": cosa si fa nei vari giorni.
export const LEGENDA_GIORNI =
  "Lun · Mer · Ven: allenamento funzionale — Mar: core & stretching";

// PROMO (nov 2026): stessi giorni di TRIO, prezzo deciso dalla coach per ogni atleta (quindi
// niente `prezzo` fisso qui). Lo assegna solo la coach: non è tra le scelte dell'atleta.
export const PIANO_PROMO = {
  key: "promo",
  nome: "PROMO",
  giorni: "Lun · Mer · Ven",
  prezzo: null,
  colore: "var(--accent)",
};

// Piani che può assegnare la coach (menu pagamenti, scheda atleta, % suddivisioni).
export const PIANI_COACH = [...PIANI, PIANO_PROMO];

export function pianoByKey(key) {
  return PIANI_COACH.find((p) => p.key === key) ?? null;
}
