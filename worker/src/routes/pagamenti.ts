import { Hono } from "hono";
import type { Env, SessionUser } from "../types";
import { requireCoach } from "../middleware/auth";
import { adessoRoma } from "../lib/oggi";
import { pianoValidoCoach, nomePiano, prezzoDelMese, PIANO_PROMO } from "../lib/abbonamentiPiani";
import { scontiDelMese, prezzoScontato } from "../lib/scontiAbbonamento";
import { pianoDelMese, prezziPromo, prezzoPromo } from "../lib/abbonamenti";

type Variables = { user: SessionUser };
const pagamenti = new Hono<{ Bindings: Env; Variables: Variables }>();

// Mese su cui lavorare: quello indicato (anno + mese) oppure il corrente. Niente mesi futuri:
// si può tornare indietro a correggere, non segnare in anticipo. null = parametri non validi.
function meseRichiesto(annoIn: unknown, meseIn: unknown): { anno: number; mese: number } | null {
  const ora = adessoRoma();
  const corrente = { anno: ora.getUTCFullYear(), mese: ora.getUTCMonth() + 1 };
  if (annoIn == null && meseIn == null) return corrente;
  const anno = Number(annoIn);
  const mese = Number(meseIn);
  if (!Number.isInteger(anno) || !Number.isInteger(mese) || mese < 1 || mese > 12 || anno < 2020) return null;
  if (anno * 100 + mese > corrente.anno * 100 + corrente.mese) return null;
  return { anno, mese };
}

const PREZZO_MAX = 1000;

// Elenco pagamenti di un mese (default: corrente) — la spunta della pagina Abbonamenti.
pagamenti.get("/", requireCoach, async (c) => {
  const m = meseRichiesto(c.req.query("anno"), c.req.query("mese"));
  if (!m) return c.json({ error: "Mese non valido" }, 400);
  const db = c.env.DB;

  const { results: utenti } = await db
    .prepare(
      `SELECT u.id AS userId, p.nome, p.cognome, p.nickname, pg.stato, pg.piano, pg.prezzo
       FROM users u
       JOIN athlete_profile p ON p.user_id = u.id
       LEFT JOIN pagamenti pg ON pg.user_id = u.id AND pg.mese = ? AND pg.anno = ?
       WHERE u.role = 'atleta' AND u.status = 'attivo'
       ORDER BY p.nome`
    )
    .bind(m.mese, m.anno)
    .all<{
      userId: number;
      nome: string;
      cognome: string;
      nickname: string | null;
      stato: string | null;
      piano: string | null;
      prezzo: number | null;
    }>();

  const [sconti, promo] = await Promise.all([scontiDelMese(db, m.anno, m.mese), prezziPromo(db)]);
  const atleti = await Promise.all(
    utenti.map(async (u) => {
      const piano = u.piano ?? (await pianoDelMese(db, u.userId, m.anno, m.mese));
      const sconto = sconti.get(u.userId) ?? null;
      const prezzoPieno = prezzoDelMese(piano, u.prezzo, promo.get(u.userId));
      return {
        userId: u.userId,
        nome: u.nome,
        cognome: u.cognome,
        nickname: u.nickname,
        pagamentoMese: u.stato ?? "non_pagato",
        piano,
        nomePiano: nomePiano(piano),
        // Sconto del mese (es. Atleta del mese): quanto fargli pagare davvero.
        sconto,
        prezzoPieno,
        prezzo: prezzoPieno != null ? prezzoScontato(prezzoPieno, sconto ?? undefined) : null,
      };
    })
  );

  return c.json({ atleti, mese: m.mese, anno: m.anno });
});

// Segna il pagamento di un mese per un atleta (default: corrente; anche mesi passati, per
// correggere) — marcatura manuale della coach, nessun gateway di pagamento collegato (brief,
// sezione 14). Accetta anche `piano` per correggere il piano fatturato quel mese senza
// toccare lo stato. Con `piano: "promo"` serve anche `prezzo` (il prezzo PROMO dell'atleta),
// a meno che l'atleta ne abbia già uno.
pagamenti.post("/", requireCoach, async (c) => {
  const body = await c.req.json<{
    userId?: number;
    stato?: string;
    piano?: string;
    prezzo?: number;
    anno?: number;
    mese?: number;
  }>();
  const { userId, stato, piano } = body;

  if (!userId) return c.json({ error: "Manca userId" }, 400);
  const cambiaStato = stato === "pagato" || stato === "non_pagato";
  const cambiaPiano = typeof piano === "string";
  if (!cambiaStato && !cambiaPiano) {
    return c.json({ error: "Serve `stato` o `piano`" }, 400);
  }
  if (cambiaPiano && !pianoValidoCoach(piano!)) {
    return c.json({ error: "Piano non valido" }, 400);
  }
  if (
    body.prezzo != null &&
    (typeof body.prezzo !== "number" || !Number.isFinite(body.prezzo) || body.prezzo < 0 || body.prezzo > PREZZO_MAX)
  ) {
    return c.json({ error: "Prezzo non valido" }, 400);
  }

  const m = meseRichiesto(body.anno, body.mese);
  if (!m) return c.json({ error: "Mese non valido" }, 400);
  const { anno, mese } = m;
  const db = c.env.DB;
  const ora = adessoRoma();

  if (cambiaPiano) {
    const isPromo = piano === PIANO_PROMO.key;
    let prezzo: number | null = null;
    if (isPromo) {
      prezzo = body.prezzo != null ? Math.round(body.prezzo * 100) / 100 : await prezzoPromo(db, userId);
      if (prezzo == null) return c.json({ error: "Inserisci il prezzo PROMO" }, 400);
      if (body.prezzo != null) {
        await db
          .prepare(
            `INSERT INTO abbonamenti_promo (user_id, prezzo) VALUES (?, ?)
             ON CONFLICT (user_id) DO UPDATE SET prezzo = excluded.prezzo, aggiornato_il = datetime('now')`
          )
          .bind(userId, prezzo)
          .run();
      }
    }

    // PROMO resta da quel mese in poi (non solo come correzione del mese): si scrive anche
    // nel log delle scelte. Lo stesso quando la coach toglie un atleta da PROMO.
    const pianoPrima = await pianoDelMese(db, userId, anno, mese);
    if (isPromo || pianoPrima === PIANO_PROMO.key) {
      await db
        .prepare(
          `INSERT INTO abbonamenti_scelte (user_id, piano, dal_anno, dal_mese) VALUES (?, ?, ?, ?)
           ON CONFLICT (user_id, dal_anno, dal_mese) DO UPDATE SET piano = excluded.piano, creato_il = datetime('now')`
        )
        .bind(userId, piano, anno, mese)
        .run();
      // La scelta della coach vale da quel mese in poi: un cambio già impostato per i mesi
      // dopo (dall'atleta o da prima) la scavalcherebbe, quindi si toglie.
      await db
        .prepare(
          `DELETE FROM abbonamenti_scelte
           WHERE user_id = ? AND (dal_anno > ? OR (dal_anno = ? AND dal_mese > ?))`
        )
        .bind(userId, anno, anno, mese)
        .run();
    }

    await db
      .prepare(
        `INSERT INTO pagamenti (user_id, mese, anno, stato, piano, prezzo) VALUES (?, ?, ?, 'non_pagato', ?, ?)
         ON CONFLICT (user_id, mese, anno) DO UPDATE SET piano = excluded.piano, prezzo = excluded.prezzo`
      )
      .bind(userId, mese, anno, piano, prezzo)
      .run();
  }

  if (cambiaStato) {
    const dataPagamento = stato === "pagato" ? ora.toISOString().slice(0, 10) : null;
    // Congela il piano fatturato: se non è ancora impostato, prendi quello valido questo mese.
    // Per PROMO congela anche il prezzo dell'atleta.
    const pianoFreeze = await pianoDelMese(db, userId, anno, mese);
    const prezzoFreeze = await prezzoPromo(db, userId);
    await db
      .prepare(
        `INSERT INTO pagamenti (user_id, mese, anno, stato, data_pagamento, piano, prezzo)
         VALUES (?, ?, ?, ?, ?, ?, CASE WHEN ? = 'promo' THEN ? END)
         ON CONFLICT (user_id, mese, anno) DO UPDATE SET
           stato = excluded.stato,
           data_pagamento = excluded.data_pagamento,
           piano = COALESCE(pagamenti.piano, excluded.piano),
           prezzo = CASE WHEN COALESCE(pagamenti.piano, excluded.piano) = 'promo'
                         THEN COALESCE(pagamenti.prezzo, ?) END`
      )
      .bind(userId, mese, anno, stato, dataPagamento, pianoFreeze, pianoFreeze, prezzoFreeze, prezzoFreeze)
      .run();
  }

  return c.json({ ok: true });
});

export default pagamenti;
