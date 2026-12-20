// Sconto sull'abbonamento per l'Atleta del mese (Francesca, 29/11/2026): chi vince il mese
// indicato paga il mese DOPO con questo sconto in €. Per ora solo una volta: chi vince
// novembre 2026 paga dicembre 20 € in meno (es. TRIO 50 € -> 30 €). A pari merito, lo
// sconto vale per tutti i vincitori. Nella suddivisione lo sconto si divide tra coach e
// palestra in proporzione alle loro % (si calcola tutto sul prezzo scontato).
// Chiave = mese vinto "YYYY-MM".
const SCONTI_ATLETA_MESE: Record<string, number> = {
  "2026-11": 20,
};

export type Sconto = { importo: number; motivo: string };

const MESI = [
  "gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno",
  "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre",
];

// Sconti validi nel mese (anno, mese) di pagamento, per atleta.
export async function scontiDelMese(db: D1Database, anno: number, mese: number): Promise<Map<number, Sconto>> {
  const vinto = mese === 1 ? { anno: anno - 1, mese: 12 } : { anno, mese: mese - 1 };
  const importo = SCONTI_ATLETA_MESE[`${vinto.anno}-${String(vinto.mese).padStart(2, "0")}`];
  const sconti = new Map<number, Sconto>();
  if (!importo) return sconti;
  const { results } = await db
    .prepare(`SELECT user_id AS userId FROM atleta_del_mese WHERE anno = ? AND mese = ?`)
    .bind(vinto.anno, vinto.mese)
    .all<{ userId: number }>();
  for (const r of results) {
    sconti.set(r.userId, { importo, motivo: `Atleta del mese di ${MESI[vinto.mese - 1]}` });
  }
  return sconti;
}

// Premio a sorpresa per l'Atleta del mese (anno, mese vinto), da mostrare nel post del Feed
// e nella notifica al vincitore. null = quel mese nessun premio.
export function premioAtletaMese(anno: number, mese: number): string | null {
  const importo = SCONTI_ATLETA_MESE[`${anno}-${String(mese).padStart(2, "0")}`];
  if (!importo) return null;
  const dopo = MESI[mese % 12];
  return `${importo} € di sconto sull'abbonamento di ${dopo}`;
}

// Prezzo da pagare dopo lo sconto (mai sotto zero).
export function prezzoScontato(prezzo: number, sconto: Sconto | undefined): number {
  return sconto ? Math.max(0, prezzo - sconto.importo) : prezzo;
}
