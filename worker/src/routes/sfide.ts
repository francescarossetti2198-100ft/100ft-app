import { Hono, type Context } from "hono";
import type { Env, SessionUser } from "../types";
import { requireAuth, requireCoach } from "../middleware/auth";
import { awardXp } from "../lib/xp";
import { salvaFoto } from "../lib/storage";
import { inizioSettimana } from "../lib/settimana";
import { snapshotProgressione, segnalaAvanzamento } from "../lib/progressione";
import { stagioneDi, verificaEAssegnaTrofeo, statoTrofei } from "../lib/trofei";
import { verificaTraguardi, verificaBonusMese, criterioValido } from "../lib/traguardi";
import { adessoRoma, mezzanotteRomaUtc } from "../lib/oggi";
import { classificaNascostaPer } from "../lib/suspense";
import { faseVotazione } from "../lib/votazioneSfide";
import { parseFotoPersonalizzazione } from "../lib/fotoPersonalizzazione";
import { tipoCasella, consegnaAugurioTardivo } from "../lib/auguriCalendario";

type Variables = { user: SessionUser };
const sfide = new Hono<{ Bindings: Env; Variables: Variables }>();

const PERIODI = ["settimana", "mese", "totale"] as const;
type Periodo = (typeof PERIODI)[number];

// Classifiche multiple (brief, sezione 10) — Settimana/Mese/Totale per ora; Season e
// Improvement (basata sul miglioramento personale, non sui punti totali) restano da fare.
//
// Ogni riga porta anche `variazione`: di quante posizioni l'atleta si è mosso all'ULTIMO
// cambio di posizione (> 0 salito = freccia verde, < 0 sceso = freccia rossa). Il confronto
// è con la posizione precedente registrata — che si aggiorna a ogni sorpasso di punti — non
// con un periodo passato. La freccia resta finché la posizione non cambia di nuovo. `null`
// per chi è a 0 punti o non ha ancora avuto un cambio. Le posizioni stanno in
// `classifica_posizioni` e questo GET le aggiorna quando cambiano.
sfide.get("/classifica", requireAuth, async (c) => {
  const richiesto = c.req.query("periodo");
  const periodo: Periodo = PERIODI.includes(richiesto as Periodo) ? (richiesto as Periodo) : "mese";

  // Ultima settimana del mese: per gli atleti la classifica è segreta fino all'Atleta del mese
  // (lib/suspense.ts). Niente calcolo, così non si aggiornano nemmeno le frecce.
  const nascosta = classificaNascostaPer(c.var.user.role);
  if (nascosta) return c.json({ classifica: [], periodo, nascosta: true, svelaIl: nascosta.fino });

  const oggi = adessoRoma();

  // Da quando contano i punti per questo periodo ("totale" = da sempre). xp_log.data è UTC:
  // il confine va calcolato sulla mezzanotte di ROMA, altrimenti i punti fatti dopo la
  // mezzanotte italiana del 1° (es. il questionario mensile alle 00:41 del 1° ottobre =
  // 22:41 UTC del 30 settembre) finiscono nel periodo prima. Stesso confine dell'Atleta
  // del mese (lib/atletaMese.ts).
  let minCorr: string | null = null;
  if (periodo === "settimana") {
    const lun = inizioSettimana(oggi);
    minCorr = mezzanotteRomaUtc(lun.getUTCFullYear(), lun.getUTCMonth() + 1, lun.getUTCDate());
  } else if (periodo === "mese") {
    minCorr = mezzanotteRomaUtc(oggi.getUTCFullYear(), oggi.getUTCMonth() + 1);
  }

  const filtro = minCorr ? "AND x.data >= ?" : "";
  const bindPunti = minCorr ? [minCorr] : [];
  const { results: corrente } = await c.env.DB.prepare(
    `SELECT u.id AS userId, p.nome, p.nickname, p.foto_url AS fotoUrl,
            COALESCE(SUM(x.xp_assegnati), 0) AS punti
     FROM users u
     JOIN athlete_profile p ON p.user_id = u.id
     LEFT JOIN xp_log x ON x.user_id = u.id ${filtro}
     WHERE u.role = 'atleta' AND u.status = 'attivo'
     GROUP BY u.id
     ORDER BY punti DESC, p.nome ASC`
  )
    .bind(...bindPunti)
    .all<{ userId: number; nome: string; nickname: string | null; fotoUrl: string | null; punti: number }>();

  // Posizione "sportiva" (1, 2, 2, 4): a parità di punti stessa posizione.
  const posizioni = new Map<number, number>();
  {
    let puntiPrec: number | null = null;
    let posPrec = 0;
    corrente.forEach((r, i) => {
      const pos = r.punti === puntiPrec ? posPrec : i + 1;
      posizioni.set(r.userId, pos);
      puntiPrec = r.punti;
      posPrec = pos;
    });
  }

  // Posizioni registrate all'ultimo giro per questo periodo.
  const { results: salvate } = await c.env.DB.prepare(
    `SELECT user_id AS userId, posizione, posizione_prec AS posizionePrec
     FROM classifica_posizioni WHERE periodo = ?`
  )
    .bind(periodo)
    .all<{ userId: number; posizione: number; posizionePrec: number | null }>();
  const salvatePer = new Map(salvate.map((s) => [s.userId, s]));

  const daAggiornare: { userId: number; posizione: number; posizionePrec: number | null }[] = [];

  const classifica = corrente.map((r) => {
    const posCurr = posizioni.get(r.userId) ?? 0;
    const salvata = salvatePer.get(r.userId);

    let posizionePrec: number | null;
    if (!salvata) {
      // Prima volta in classifica: registra e basta, niente freccia.
      daAggiornare.push({ userId: r.userId, posizione: posCurr, posizionePrec: null });
      posizionePrec = null;
    } else if (salvata.posizione !== posCurr) {
      // Posizione cambiata (un sorpasso): la vecchia diventa la "precedente".
      daAggiornare.push({ userId: r.userId, posizione: posCurr, posizionePrec: salvata.posizione });
      posizionePrec = salvata.posizione;
    } else {
      // Ferma: la freccia resta quella dell'ultimo cambio.
      posizionePrec = salvata.posizionePrec;
    }

    // Niente freccia a 0 punti (a inizio periodo sono tutti pari merito → sarebbe rumore).
    const variazione = r.punti > 0 && posizionePrec != null ? posizionePrec - posCurr : null;
    return { ...r, posizione: posCurr, variazione };
  });

  if (daAggiornare.length) {
    await c.env.DB.batch(
      daAggiornare.map((d) =>
        c.env.DB.prepare(
          `INSERT INTO classifica_posizioni (periodo, user_id, posizione, posizione_prec, aggiornata_il)
           VALUES (?, ?, ?, ?, datetime('now'))
           ON CONFLICT (periodo, user_id) DO UPDATE SET
             posizione = excluded.posizione,
             posizione_prec = excluded.posizione_prec,
             aggiornata_il = excluded.aggiornata_il`
        ).bind(periodo, d.userId, d.posizione, d.posizionePrec)
      )
    );
  }

  return c.json({ classifica, periodo });
});

sfide.get("/", requireAuth, async (c) => {
  // Il coach può creare sfide in anticipo (es. tutta la settimana la domenica prima) —
  // restano bloccate agli atleti finché data_inizio non arriva, stesso principio anti-spoiler
  // già applicato al Programma mensile.
  const isCoach = c.var.user.role === "coach";
  const oggi = adessoRoma().toISOString().slice(0, 10);
  // `?vista=atleta`: la pagina Sfide della coach mostra esattamente quello che vedono gli
  // atleti (stesse sfide, flash segrete glitchate). La dashboard "Gestione sfide" non lo
  // passa e vede tutto in chiaro. Richiesta di Francesca, ott 2026.
  const comeAtleta = !isCoach || c.req.query("vista") === "atleta";
  const io = c.var.user.userId;

  // Aprendo le Sfide l'atleta fa scattare le "traguardo" già maturate.
  if (!isCoach) await verificaTraguardi(c.env.DB, c.var.user.userId);

  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.titolo, s.descrizione, s.tipo, s.criterio, s.punti, s.flash, s.data_inizio, s.data_fine,
            s.foto_richieste AS fotoRichieste, s.votazione_dal, s.votazione_fino, s.risultati_dal,
            s.punti_vincitore AS puntiVincitore, s.missioni, s.missioni_dal, s.missioni_foto, s.missioni_tipo, s.auguri_dal AS auguriDal, s.solo_user_id AS soloUserId,
            (SELECT json_group_array(g.missione) FROM auguri_calendario g WHERE g.sfida_id = s.id AND g.user_id = ?) AS auguriFatti,
            (SELECT COUNT(*) FROM sfide_foto f WHERE f.sfida_id = s.id AND f.user_id = ?) AS fotoCaricate,
            (SELECT json_group_array(json_object('missione', f.missione, 'foto', f.foto_url, 'giorno', f.giorno)) FROM sfide_foto f
              WHERE f.sfida_id = s.id AND f.user_id = ? AND f.missione IS NOT NULL) AS missioniFatte,
            EXISTS(SELECT 1 FROM partecipazioni_sfide p WHERE p.sfida_id = s.id AND p.user_id = ?) AS partecipato,
            (SELECT COUNT(*) FROM partecipazioni_sfide p WHERE p.sfida_id = s.id) AS numeroPartecipanti
     FROM sfide s
     ${!comeAtleta ? "" : `WHERE (s.data_inizio <= ? OR substr(s.data_inizio, 1, 7) IN
       (SELECT printf('%04d-%02d', anno, mese) FROM programma_mensile WHERE pubblicato = 1))
       AND (s.solo_user_id IS NULL OR s.solo_user_id = ?)`}
     ORDER BY s.data_fine DESC`
  )
    // Sfida di prova (solo_user_id): agli atleti la vede solo il suo, la dashboard coach sempre.
    .bind(...(!comeAtleta ? [io, io, io, io] : [io, io, io, io, oggi, io]))
    .all<Record<string, unknown> & {
      flash: number; data_inizio: string; missioni: string | null; missioni_dal: string | null; missioni_foto: string | null; missioni_tipo: string | null; auguriFatti: string; missioniFatte: string;
    }>();

  // Sfide a tappe: missioni come array di testi, e per ogni missione fatta la foto
  // dell'atleta (la card la mostra come miniatura). Finché la sfida non è completata
  // valgono solo le foto di oggi: quelle di un giorno lasciato a metà vanno rifatte.
  // Sfida a calendario (missioni_dal, es. calendario dell'Avvento): ogni casella si sblocca
  // dal suo giorno e resta valida per sempre; agli atleti il testo di quelle ancora chiuse
  // non arriva (null), così resta una sorpresa.
  const conMissioni = results.map(({ missioni, missioni_dal, missioni_foto, missioni_tipo, auguriFatti, missioniFatte, ...s }) => {
    if (!missioni) return s;
    const fatte = JSON.parse(missioniFatte) as { missione: number; foto: string | null; giorno: string | null }[];
    // Caselle "augurio segreto" già scritte: fatte, ma senza foto.
    for (const m of JSON.parse(auguriFatti ?? "[]") as number[]) fatte.push({ missione: m, foto: null, giorno: null });
    const testi = JSON.parse(missioni) as string[];
    if (missioni_dal) {
      const dal = JSON.parse(missioni_dal) as string[];
      return {
        ...s,
        missioni: comeAtleta ? testi.map((t, i) => (dal[i] && dal[i] > oggi ? null : t)) : testi,
        missioniDal: dal,
        missioniFoto: missioni_foto ? (JSON.parse(missioni_foto) as number[]) : null,
        missioniTipo: missioni_tipo ? (JSON.parse(missioni_tipo) as string[]) : null,
        missioniFatte: fatte,
        giornoLasciato: null,
      };
    }
    const valide = s.partecipato ? fatte : fatte.filter((f) => f.giorno === oggi);
    return {
      ...s,
      missioni: testi,
      missioniFatte: valide,
      giornoLasciato: valide.length < fatte.length ? fatte[0].giorno : null,
    };
  });

  // Sfida flash non ancora iniziata (es. Halloween, dal 26/10): l'atleta vede che c'è, ma
  // titolo e descrizione restano segreti fino a data_inizio — tolti qui, non solo nascosti
  // dalla UI, così non si leggono nemmeno dalla risposta. Scelta di Francesca, ott 2026.
  const sfideVisibili = !comeAtleta
    ? conMissioni
    : conMissioni.map((s) =>
        s.flash && s.data_inizio > oggi ? { ...s, titolo: null, descrizione: null, missioni: undefined, nascosta: 1 } : s
      );

  // Sfide con votazione (es. Halloween): la fase attuale, per la card.
  const conFase = sfideVisibili.map((s) => {
    const fase = faseVotazione(s as unknown as Parameters<typeof faseVotazione>[0]);
    return fase ? { ...s, votazione: fase } : s;
  });

  return c.json({ sfide: conFase });
});

// Galleria di una sfida con votazione (lib/votazioneSfide.ts). Agli atleti le foto degli
// altri restano segrete finché non si apre il voto; i conteggi si vedono solo coi risultati.
// La coach vede sempre foto e conteggi, ma i nomi solo coi risultati come tutte.
sfide.get("/:id/votazione", requireAuth, async (c) => {
  const sfidaId = Number(c.req.param("id"));
  const sfida = await c.env.DB.prepare(
    `SELECT id, titolo, punti, punti_vincitore AS puntiVincitore, votazione_dal, votazione_fino, risultati_dal
     FROM sfide WHERE id = ?`
  )
    .bind(sfidaId)
    .first<{
      id: number; titolo: string; punti: number; puntiVincitore: number;
      votazione_dal: string | null; votazione_fino: string | null; risultati_dal: string | null;
    }>();
  const fase = sfida ? faseVotazione(sfida) : null;
  if (!sfida || !fase) return c.json({ error: "Sfida non trovata" }, 404);

  const isCoach = c.var.user.role === "coach";
  const io = c.var.user.userId;
  const vediTutte = isCoach || fase !== "caricamento";
  const vediVoti = isCoach || fase === "risultati";
  // Fino ai risultati le foto sono anonime per tutte (anche la coach, che vota): niente
  // nome né userId, si vota per id della foto e l'ordine (per URL, casuale) non dice chi
  // l'ha caricata prima.
  const anonime = fase !== "risultati";

  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.user_id AS userId, p.foto_url AS foto, a.nome, a.nickname, a.foto_url AS fotoUrl,
            a.foto_personalizzazione AS fotoPersonalizzazione,
            (SELECT COUNT(*) FROM voti_sfide v WHERE v.sfida_id = p.sfida_id AND v.votato_id = p.user_id) AS voti
     FROM partecipazioni_sfide p
     LEFT JOIN athlete_profile a ON a.user_id = p.user_id
     WHERE p.sfida_id = ? ${vediTutte ? "" : "AND p.user_id = ?"}
     ORDER BY p.foto_url`
  )
    .bind(...(vediTutte ? [sfidaId] : [sfidaId, io]))
    .all<{
      id: number; userId: number; foto: string | null; nome: string | null; nickname: string | null;
      fotoUrl: string | null; fotoPersonalizzazione: string | null; voti: number;
    }>();

  const mioVoto = await c.env.DB.prepare(
    `SELECT p.id FROM voti_sfide v
     JOIN partecipazioni_sfide p ON p.sfida_id = v.sfida_id AND p.user_id = v.votato_id
     WHERE v.sfida_id = ? AND v.votante_id = ?`
  )
    .bind(sfidaId, io)
    .first<{ id: number }>();

  const massimo = Math.max(0, ...results.map((r) => r.voti));
  const foto = results.map((r) => ({
    id: r.id,
    foto: r.foto,
    ...(anonime
      ? {}
      : {
          nome: r.nome,
          nickname: r.nickname,
          fotoUrl: r.fotoUrl,
          fotoPersonalizzazione: parseFotoPersonalizzazione(r.fotoPersonalizzazione),
        }),
    mia: r.userId === io,
    voti: vediVoti ? r.voti : null,
    vincitrice: fase === "risultati" && massimo > 0 && r.voti === massimo,
  }));
  // Coi risultati, la più votata in cima.
  if (vediVoti) foto.sort((a, b) => (b.voti ?? 0) - (a.voti ?? 0));

  return c.json({
    fase,
    votazioneDal: sfida.votazione_dal,
    votazioneFino: sfida.votazione_fino,
    risultatiDal: sfida.risultati_dal,
    puntiVincitore: sfida.puntiVincitore,
    puntiTotali: sfida.punti + sfida.puntiVincitore, // della più votata: quelli di tutte + i suoi in più
    totaleFoto: vediTutte ? results.length : null,
    mioVoto: mioVoto?.id ?? null,
    foto,
  });
});

// Calendario (es. Avvento): le foto di TUTTI per una casella, per il carosello che si apre
// toccando il giorno. Agli atleti solo dalle caselle già aperte. Francesca, nov 2026.
sfide.get("/:id/caselle/:n", requireAuth, async (c) => {
  const sfidaId = Number(c.req.param("id"));
  const n = Number(c.req.param("n"));
  const sfida = await c.env.DB.prepare(
    `SELECT missioni, missioni_dal, missioni_foto, missioni_tipo, auguri_dal, auguri_consegnati, solo_user_id FROM sfide WHERE id = ?`
  )
    .bind(sfidaId)
    .first<{
      missioni: string | null; missioni_dal: string | null; missioni_foto: string | null; missioni_tipo: string | null;
      auguri_dal: string | null; auguri_consegnati: number; solo_user_id: number | null;
    }>();
  const isCoach = c.var.user.role === "coach";
  if (!sfida?.missioni || !sfida.missioni_dal || (!isCoach && sfida.solo_user_id != null && sfida.solo_user_id !== c.var.user.userId)) {
    return c.json({ error: "Sfida non trovata" }, 404);
  }
  const missioni = JSON.parse(sfida.missioni) as string[];
  const dal = JSON.parse(sfida.missioni_dal) as string[];
  if (!Number.isInteger(n) || n < 0 || n >= missioni.length) return c.json({ error: "Casella non trovata" }, 404);
  const oggi = adessoRoma().toISOString().slice(0, 10);
  if (!isCoach && dal[n] && dal[n] > oggi) {
    return c.json({ error: `Questa casella si apre il ${dal[n].slice(8, 10)}/${dal[n].slice(5, 7)}` }, 403);
  }

  // Casella "augurio segreto": niente foto. Si vede il proprio augurio, quanti l'hanno
  // scritto e, dopo la consegna, quello ricevuto (mai chi l'ha scritto).
  if (tipoCasella(sfida.missioni_tipo, n) === "augurio") {
    const io = c.var.user.userId;
    const [mio, ricevuto, conta] = await Promise.all([
      c.env.DB.prepare(`SELECT testo FROM auguri_calendario WHERE sfida_id = ? AND missione = ? AND user_id = ?`)
        .bind(sfidaId, n, io)
        .first<{ testo: string }>(),
      c.env.DB.prepare(
        `SELECT g.testo FROM auguri_consegne k JOIN auguri_calendario g ON g.id = k.augurio_id
         WHERE k.sfida_id = ? AND k.missione = ? AND k.destinatario_id = ?`
      )
        .bind(sfidaId, n, io)
        .first<{ testo: string }>(),
      c.env.DB.prepare(`SELECT COUNT(*) AS n FROM auguri_calendario WHERE sfida_id = ? AND missione = ?`)
        .bind(sfidaId, n)
        .first<{ n: number }>(),
    ]);
    return c.json({
      missione: missioni[n],
      dal: dal[n] ?? null,
      tipo: "augurio",
      mioAugurio: mio?.testo ?? null,
      ricevuto: ricevuto?.testo ?? null,
      consegnaDal: sfida.auguri_dal,
      consegnati: !!sfida.auguri_consegnati,
      scritti: conta?.n ?? 0,
      foto: [],
    });
  }

  const { results } = await c.env.DB.prepare(
    `SELECT f.id, f.user_id AS userId, f.foto_url AS foto, f.didascalia,
            -- La coach partecipa al calendario: senza nome nel profilo si vede "Coach".
            CASE WHEN u.role = 'coach' AND COALESCE(a.nome, '') = '' THEN 'Coach' ELSE a.nome END AS nome,
            a.nickname, a.foto_url AS fotoUrl
     FROM sfide_foto f
     JOIN users u ON u.id = f.user_id
     LEFT JOIN athlete_profile a ON a.user_id = f.user_id
     WHERE f.sfida_id = ? AND f.missione = ?
     ORDER BY f.id`
  )
    .bind(sfidaId, n)
    .all<{
      id: number; userId: number; foto: string; didascalia: string | null;
      nome: string | null; nickname: string | null; fotoUrl: string | null;
    }>();

  // Casella senza la propria foto: se ne aveva cancellata una, può ripristinarla.
  const io = c.var.user.userId;
  const cestinata = results.some((r) => r.userId === io) ? null : await ultimaCestinata(c.env.DB, sfidaId, n, io);

  return c.json({
    missione: missioni[n],
    dal: dal[n] ?? null,
    cestinata: cestinata ? { foto: cestinata.foto } : null,
    // 2 = "prima e dopo": l'app unisce due foto affiancate (collage verticale).
    fotoPerCasella: sfida.missioni_foto ? ((JSON.parse(sfida.missioni_foto) as number[])[n] ?? 1) : 1,
    foto: results.map(({ userId, ...r }) => ({ ...r, mia: userId === c.var.user.userId })),
  });
});

// "🗓️ 2 dicembre · Le luci di Natale ✨": titolo del post di una casella del calendario.
const MESI_IT = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
export function testoCasella(dal: string | undefined, missione: string): string {
  const nome = missione.split(" — ")[0].trim();
  return dal ? `🗓️ ${Number(dal.slice(8, 10))} ${MESI_IT[Number(dal.slice(5, 7)) - 1]} · ${nome}` : `🗓️ ${nome}`;
}

// Didascalia della foto di una casella: max 200 caratteri, vuota = nessuna.
function pulisciDidascalia(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().slice(0, 200);
  return t || null;
}

// L'atleta aggiunge o cambia la didascalia della propria foto in una casella del calendario.
sfide.post("/:id/caselle/:n/didascalia", requireAuth, async (c) => {
  const sfidaId = Number(c.req.param("id"));
  const n = Number(c.req.param("n"));
  const body = await c.req.json<{ didascalia?: string }>().catch(() => ({}) as { didascalia?: string });
  const didascalia = pulisciDidascalia(body.didascalia);
  const r = await c.env.DB.prepare(
    `UPDATE sfide_foto SET didascalia = ? WHERE sfida_id = ? AND missione = ? AND user_id = ?`
  )
    .bind(didascalia, sfidaId, n, c.var.user.userId)
    .run();
  if ((r.meta.changes ?? 0) === 0) return c.json({ error: "Non hai ancora una foto in questa casella" }, 404);
  return c.json({ ok: true, didascalia });
});

// Ultima foto che l'utente ha cancellato da una casella del calendario.
function ultimaCestinata(db: D1Database, sfidaId: number, missione: number, userId: number) {
  return db.prepare(
    `SELECT id, foto_url AS foto FROM sfide_foto_cestino WHERE sfida_id = ? AND missione = ? AND user_id = ?
     ORDER BY cancellata_il DESC, id DESC LIMIT 1`
  )
    .bind(sfidaId, missione, userId)
    .first<{ id: number; foto: string }>();
}

// Il post "sfida completata" (da cui nasce il collage personale) porta una foto dell'atleta:
// quando le sue foto cambiano dopo il completamento lo si punta a una che c'è ancora.
async function riallineaCompletamento(db: D1Database, sfida: SfidaRiga, userId: number): Promise<void> {
  const ultima = `(SELECT f.foto_url FROM sfide_foto f WHERE f.sfida_id = ?1 AND f.user_id = ?2 ORDER BY f.id DESC LIMIT 1)`;
  await db.batch([
    db.prepare(`UPDATE partecipazioni_sfide SET foto_url = ${ultima} WHERE sfida_id = ?1 AND user_id = ?2`).bind(sfida.id, userId),
    db.prepare(
      `UPDATE post_feed SET contenuto_url = ${ultima}
       WHERE user_id = ?2 AND tipo = 'sfida' AND calendario IS NULL AND testo IN (?3, ?4) AND date(data) >= ?5`
    ).bind(sfida.id, userId, sfida.titolo, `⚡ ${sfida.titolo}`, sfida.data_inizio),
  ]);
}

// Sfida a calendario + se l'utente l'ha già completata.
function sfidaCalendario(db: D1Database, sfidaId: number, userId: number) {
  return db.prepare(
    `SELECT s.*, EXISTS(SELECT 1 FROM partecipazioni_sfide p WHERE p.sfida_id = s.id AND p.user_id = ?) AS partecipato
     FROM sfide s WHERE s.id = ? AND s.missioni_dal IS NOT NULL`
  )
    .bind(userId, sfidaId)
    .first<SfidaRiga>();
}

// Chi ha caricato la foto di una casella la cancella (Francesca, 2/12/2026): va nel cestino, il
// suo post sparisce dal Feed e la casella torna libera. Reversibile (rotta qui sotto). Chi aveva
// già completato la sfida tiene punti e completamento.
sfide.delete("/:id/caselle/:n/foto", requireAuth, async (c) => {
  const sfidaId = Number(c.req.param("id"));
  const n = Number(c.req.param("n"));
  const io = c.var.user.userId;
  const sfida = await sfidaCalendario(c.env.DB, sfidaId, io);
  if (!sfida) return c.json({ error: "Sfida non trovata" }, 404);
  // A calendario finito la casella non si potrebbe più rifare (e il 30/12 escono i collage).
  if (sfida.data_fine < adessoRoma().toISOString().slice(0, 10)) return c.json({ error: "Sfida terminata" }, 400);

  const foto = await c.env.DB.prepare(`SELECT id, foto_url AS url FROM sfide_foto WHERE sfida_id = ? AND missione = ? AND user_id = ?`)
    .bind(sfidaId, n, io)
    .first<{ id: number; url: string }>();
  if (!foto) return c.json({ error: "Non hai una foto in questa casella" }, 404);

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO sfide_foto_cestino (id, sfida_id, user_id, foto_url, data, missione, giorno, didascalia)
       SELECT id, sfida_id, user_id, foto_url, data, missione, giorno, didascalia FROM sfide_foto WHERE id = ?`
    ).bind(foto.id),
    c.env.DB.prepare(`DELETE FROM sfide_foto WHERE id = ?`).bind(foto.id),
    c.env.DB.prepare(`UPDATE post_feed SET nascosto = 1 WHERE user_id = ? AND contenuto_url = ? AND calendario IS NOT NULL`).bind(io, foto.url),
  ]);
  if (sfida.partecipato) await riallineaCompletamento(c.env.DB, sfida, io);
  return c.json({ ok: true });
});

// Rimette nella casella l'ultima foto cancellata, con didascalia, post, reazioni e commenti.
sfide.post("/:id/caselle/:n/foto/ripristina", requireAuth, async (c) => {
  const sfidaId = Number(c.req.param("id"));
  const n = Number(c.req.param("n"));
  const io = c.var.user.userId;
  const sfida = await sfidaCalendario(c.env.DB, sfidaId, io);
  if (!sfida) return c.json({ error: "Sfida non trovata" }, 404);
  const foto = await ultimaCestinata(c.env.DB, sfidaId, n, io);
  if (!foto) return c.json({ error: "Non c'è nessuna foto da ripristinare" }, 404);
  const occupata = await c.env.DB.prepare(`SELECT 1 FROM sfide_foto WHERE sfida_id = ? AND missione = ? AND user_id = ?`)
    .bind(sfidaId, n, io)
    .first();
  if (occupata) return c.json({ error: "C'è già una tua foto in questa casella: cancellala prima" }, 409);

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO sfide_foto (id, sfida_id, user_id, foto_url, data, missione, giorno, didascalia)
       SELECT id, sfida_id, user_id, foto_url, data, missione, giorno, didascalia FROM sfide_foto_cestino WHERE id = ?`
    ).bind(foto.id),
    c.env.DB.prepare(`DELETE FROM sfide_foto_cestino WHERE id = ?`).bind(foto.id),
    c.env.DB.prepare(`UPDATE post_feed SET nascosto = 0 WHERE user_id = ? AND contenuto_url = ? AND calendario IS NOT NULL`).bind(io, foto.foto),
  ]);
  if (sfida.partecipato) {
    await riallineaCompletamento(c.env.DB, sfida, io);
    return c.json({ ok: true, completata: false });
  }

  // Nel frattempo può aver fatto tutte le altre: con questa la sfida è completata.
  const oggi = adessoRoma().toISOString().slice(0, 10);
  const fatte = await caselleFatte(c.env.DB, sfidaId, io);
  if (c.var.user.role === "coach" || fatte < sfida.foto_richieste || sfida.data_fine < oggi) {
    return c.json({ ok: true, completata: false });
  }
  return completaSfida(c, sfida, foto.foto, null, null, oggi);
});

// Casella "augurio segreto" del calendario: l'atleta scrive (o cambia, finché non sono stati
// consegnati) il suo augurio per un compagno qualsiasi. Conta come casella fatta.
sfide.post("/:id/caselle/:n/augurio", requireAuth, async (c) => {
  const isCoach = c.var.user.role === "coach";
  if (c.var.user.role !== "atleta" && !isCoach) return c.json({ error: "Solo gli atleti possono partecipare alle sfide" }, 403);
  const sfidaId = Number(c.req.param("id"));
  const n = Number(c.req.param("n"));
  const body = await c.req.json<{ testo?: string }>().catch(() => ({}) as { testo?: string });
  const testo = typeof body.testo === "string" ? body.testo.trim().slice(0, 300) : "";
  if (testo.length < 3) return c.json({ error: "Scrivi il tuo augurio" }, 400);

  const io = c.var.user.userId;
  const sfida = await c.env.DB.prepare(
    `SELECT s.*, EXISTS(SELECT 1 FROM partecipazioni_sfide p WHERE p.sfida_id = s.id AND p.user_id = ?) AS partecipato
     FROM sfide s WHERE s.id = ?`
  )
    .bind(io, sfidaId)
    .first<SfidaRiga>();
  if (!sfida || !sfida.missioni || !sfida.missioni_dal || (!isCoach && sfida.solo_user_id != null && sfida.solo_user_id !== io)) {
    return c.json({ error: "Sfida non trovata" }, 404);
  }
  if (tipoCasella(sfida.missioni_tipo, n) !== "augurio") return c.json({ error: "Casella non trovata" }, 404);
  const oggi = adessoRoma().toISOString().slice(0, 10);
  const dal = (JSON.parse(sfida.missioni_dal) as string[])[n];
  if (dal && dal > oggi) return c.json({ error: `Questa casella si apre il ${dal.slice(8, 10)}/${dal.slice(5, 7)}` }, 400);
  if (sfida.data_fine < oggi) return c.json({ error: "Sfida terminata" }, 400);

  const esistente = await c.env.DB.prepare(`SELECT id FROM auguri_calendario WHERE sfida_id = ? AND missione = ? AND user_id = ?`)
    .bind(sfidaId, n, io)
    .first<{ id: number }>();
  if (esistente) {
    // Dopo la consegna qualcuno potrebbe già averlo ricevuto: non si cambia più.
    if (sfida.auguri_consegnati) return c.json({ error: "Gli auguri sono già stati consegnati" }, 409);
    await c.env.DB.prepare(`UPDATE auguri_calendario SET testo = ? WHERE id = ?`).bind(testo, esistente.id).run();
    return c.json({ ok: true, completata: false });
  }

  await c.env.DB.prepare(`INSERT OR IGNORE INTO auguri_calendario (sfida_id, missione, user_id, testo) VALUES (?, ?, ?, ?)`)
    .bind(sfidaId, n, io, testo)
    .run();
  if (sfida.auguri_consegnati) await consegnaAugurioTardivo(c.env, sfidaId, n, io);

  // Può essere l'ultima casella mancante: allora la sfida è completata.
  const fatte = await caselleFatte(c.env.DB, sfidaId, io);
  if (fatte < sfida.foto_richieste || isCoach || sfida.partecipato) return c.json({ ok: true, completata: false });
  // Nel Feed il post di completamento porta l'ultima foto (da lì nasce il collage personale).
  const ultima = await c.env.DB.prepare(`SELECT foto_url FROM sfide_foto WHERE sfida_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1`)
    .bind(sfidaId, io)
    .first<{ foto_url: string }>();
  return completaSfida(c, sfida, ultima?.foto_url ?? null, null, null, oggi);
});

// Voto alla foto più bella: un voto a testa (si può cambiare finché è aperto), mai la propria.
// Può votare ogni atleta, anche chi non ha caricato la foto, e anche la coach (Francesca).
// Si vota per id della foto (partecipazione), così il client non sa di chi è.
sfide.post("/:id/vota", requireAuth, async (c) => {
  const sfidaId = Number(c.req.param("id"));
  const body = await c.req.json<{ fotoId?: number }>().catch(() => ({}) as { fotoId?: number });
  const fotoId = Number(body.fotoId);
  if (!Number.isInteger(fotoId)) return c.json({ error: "Scegli una foto da votare" }, 400);

  const sfida = await c.env.DB.prepare(`SELECT votazione_dal, votazione_fino, risultati_dal FROM sfide WHERE id = ?`)
    .bind(sfidaId)
    .first<{ votazione_dal: string | null; votazione_fino: string | null; risultati_dal: string | null }>();
  const fase = sfida ? faseVotazione(sfida) : null;
  if (!fase) return c.json({ error: "Sfida non trovata" }, 404);
  if (fase === "caricamento") return c.json({ error: "La votazione non è ancora aperta" }, 400);
  if (fase !== "voto") return c.json({ error: "La votazione è chiusa" }, 400);

  const partecipazione = await c.env.DB.prepare(`SELECT user_id AS userId FROM partecipazioni_sfide WHERE sfida_id = ? AND id = ?`)
    .bind(sfidaId, fotoId)
    .first<{ userId: number }>();
  if (!partecipazione) return c.json({ error: "Foto non trovata" }, 400);
  const votato = partecipazione.userId;
  if (votato === c.var.user.userId) return c.json({ error: "Non puoi votare la tua foto 😉" }, 400);

  await c.env.DB.prepare(
    `INSERT INTO voti_sfide (sfida_id, votante_id, votato_id) VALUES (?, ?, ?)
     ON CONFLICT (sfida_id, votante_id) DO UPDATE SET votato_id = excluded.votato_id, data = datetime('now')`
  )
    .bind(sfidaId, c.var.user.userId, votato)
    .run();

  return c.json({ ok: true, mioVoto: fotoId });
});

sfide.post("/:id/partecipa", requireAuth, async (c) => {
  // La coach partecipa solo al Calendario dell'Avvento (Francesca, nov 2026): carica le sue
  // foto nelle caselle come tutti, ma senza punti né completamento (non è in classifica).
  const isCoach = c.var.user.role === "coach";
  if (c.var.user.role !== "atleta" && !isCoach) {
    return c.json({ error: "Solo gli atleti possono partecipare alle sfide" }, 403);
  }

  const sfidaId = Number(c.req.param("id"));

  const sfida = await c.env.DB.prepare(
    `SELECT * FROM sfide WHERE id = ?`
  )
    .bind(sfidaId)
    .first<SfidaRiga>();
  if (!sfida || (!isCoach && sfida.solo_user_id != null && sfida.solo_user_id !== c.var.user.userId)) {
    return c.json({ error: "Sfida non trovata" }, 404);
  }
  if (isCoach && !sfida.missioni_dal) {
    return c.json({ error: "Solo gli atleti possono partecipare alle sfide" }, 403);
  }
  if (sfida.tipo === "traguardo") {
    return c.json({ error: "Questa sfida si completa da sola quando raggiungi il traguardo" }, 400);
  }

  const oggi = adessoRoma().toISOString().slice(0, 10);
  if (sfida.data_fine < oggi) return c.json({ error: "Sfida terminata" }, 400);
  // Una sfida del mese si vede dal 1° (programma pubblicato), ma una "lampo" con date
  // precise (es. Halloween 26–31 ottobre) si può completare solo dentro il suo periodo.
  if (sfida.data_inizio > oggi) return c.json({ error: "La sfida non è ancora iniziata" }, 400);
  // Sfida con votazione: le foto si caricano solo prima che si apra il voto.
  const fase = faseVotazione(sfida);
  if (fase && fase !== "caricamento") return c.json({ error: "Il caricamento delle foto è chiuso: ora si vota!" }, 400);

  const esistente = await c.env.DB.prepare(`SELECT id FROM partecipazioni_sfide WHERE sfida_id = ? AND user_id = ?`)
    .bind(sfidaId, c.var.user.userId)
    .first();
  // Calendario già completato: può solo rifare una casella di cui ha cancellato la foto.
  if (esistente && !sfida.missioni_dal) return c.json({ error: "Hai già partecipato a questa sfida" }, 409);

  // Le sfide foto vanno convalidate con una foto — niente autocertificazione.
  const body = await c.req.parseBody();
  const foto = body.foto instanceof File ? body.foto : null;
  const valore = typeof body.valore === "string" ? body.valore : null;

  if (sfida.tipo === "foto" && !foto) {
    return c.json({ error: "Questa sfida richiede una foto per essere convalidata" }, 400);
  }

  // Sfida a tappe: ogni foto dice a quale missione risponde (indice nella lista).
  const missioni = sfida.missioni ? (JSON.parse(sfida.missioni) as string[]) : null;
  const missione = missioni ? Number(body.missione) : null;
  if (missioni && (!Number.isInteger(missione) || missione! < 0 || missione! >= missioni.length)) {
    return c.json({ error: "Missione non valida" }, 400);
  }
  // Calendario: una casella si può fare solo dal giorno in cui si sblocca.
  const missioniDal = sfida.missioni_dal ? (JSON.parse(sfida.missioni_dal) as string[]) : null;
  const sbloccoMissione = missioniDal && missione != null ? missioniDal[missione] : null;
  if (sbloccoMissione && sbloccoMissione > oggi) {
    return c.json({ error: `Questa casella si apre il ${sbloccoMissione.slice(8, 10)}/${sbloccoMissione.slice(5, 7)}` }, 400);
  }
  if (missioniDal && missione != null && tipoCasella(sfida.missioni_tipo, missione) === "augurio") {
    return c.json({ error: "In questa casella si scrive un augurio, non serve la foto" }, 400);
  }

  const fotoUrl = foto ? await salvaFoto(c.env.FOTO_SFIDE, "sfide", foto) : null;

  // Sfida con più foto (es. "3 merende"): ogni foto si salva in sfide_foto; finché non si
  // arriva a foto_richieste niente punti né Feed, si risponde solo col conteggio.
  if (sfida.tipo === "foto" && sfida.foto_richieste > 1 && fotoUrl) {
    // Sfida a tappe = una sola giornata: le foto di un giorno lasciato a metà non valgono
    // più, si riparte da capo oggi. Scelta di Francesca, nov 2026.
    if (missioni && !missioniDal) {
      await c.env.DB.prepare(
        `DELETE FROM sfide_foto WHERE sfida_id = ? AND user_id = ? AND missione IS NOT NULL AND giorno IS NOT ?`
      )
        .bind(sfidaId, c.var.user.userId, oggi)
        .run();
    }
    // Calendario: didascalia facoltativa sotto la foto della casella.
    const didascalia = missioniDal ? pulisciDidascalia(body.didascalia) : null;
    const ins = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO sfide_foto (sfida_id, user_id, foto_url, missione, giorno, didascalia) VALUES (?, ?, ?, ?, ?, ?)`
    )
      .bind(sfidaId, c.var.user.userId, fotoUrl, missione, missioni ? oggi : null, didascalia)
      .run();
    if ((ins.meta.changes ?? 0) === 0) return c.json({ error: "Hai già caricato la foto di questa missione" }, 409);
    // Calendario: ogni foto esce subito nella sezione "Avvento" del Feed (non in quello
    // principale), dove tutti la vedono e possono reagire e commentare. Francesca, nov 2026.
    if (missioniDal && missioni && missione != null) {
      await c.env.DB.prepare(
        `INSERT INTO post_feed (user_id, tipo, contenuto_url, testo, calendario) VALUES (?, 'sfida', ?, ?, ?)`
      )
        .bind(
          c.var.user.userId,
          fotoUrl,
          testoCasella(missioniDal[missione], missioni[missione]),
          JSON.stringify({ tipo: "foto", sfida: sfidaId, missione })
        )
        .run();
    }
    if (esistente) {
      await riallineaCompletamento(c.env.DB, sfida, c.var.user.userId);
      return c.json({ ok: true, completata: false });
    }
    // Caselle fatte: le foto + gli auguri segreti già scritti.
    const caricate = await caselleFatte(c.env.DB, sfidaId, c.var.user.userId);
    // La coach non completa mai la sfida (niente punti, partecipazione o trofei).
    if (caricate < sfida.foto_richieste || isCoach) {
      return c.json({ ok: true, completata: false, fotoCaricate: caricate, fotoRichieste: sfida.foto_richieste });
    }
  }

  return completaSfida(c, sfida, fotoUrl, valore, fase, oggi);
});

type SfidaRiga = {
  id: number; titolo: string; tipo: string; punti: number; flash: number;
  data_inizio: string; data_fine: string; foto_richieste: number; missioni: string | null; missioni_dal: string | null;
  missioni_tipo: string | null; auguri_consegnati: number; solo_user_id: number | null;
  votazione_dal: string | null; votazione_fino: string | null; risultati_dal: string | null; partecipato?: number;
};

// Foto caricate + auguri segreti scritti dall'atleta in una sfida (le caselle fatte).
async function caselleFatte(db: D1Database, sfidaId: number, userId: number): Promise<number> {
  const r = await db.prepare(
    `SELECT (SELECT COUNT(*) FROM sfide_foto WHERE sfida_id = ?1 AND user_id = ?2)
          + (SELECT COUNT(*) FROM auguri_calendario WHERE sfida_id = ?1 AND user_id = ?2) AS n`
  )
    .bind(sfidaId, userId)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

// Sfida completata: partecipazione, punti, post nel Feed, anelli, trofei e bonus del mese.
async function completaSfida(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  sfida: SfidaRiga,
  fotoUrl: string | null,
  valore: string | null,
  fase: ReturnType<typeof faseVotazione>,
  oggi: string
) {
  const sfidaId = sfida.id;
  const prima = await snapshotProgressione(c.env.DB, c.var.user.userId);

  // `INSERT OR IGNORE` (vincolo UNIQUE su sfida_id+user_id): due tap ravvicinati non
  // creano una doppia partecipazione. Se non è stata inserita nessuna riga, era già fatta.
  const ins = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO partecipazioni_sfide (sfida_id, user_id, valore, foto_url, data, punti_assegnati) VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(sfidaId, c.var.user.userId, valore, fotoUrl, oggi, sfida.punti)
    .run();
  if ((ins.meta.changes ?? 0) === 0) return c.json({ error: "Hai già partecipato a questa sfida" }, 409);

  await awardXp(c.env.DB, c.var.user.userId, "sfida", sfida.punti, sfida.id);

  // Ogni sfida completata finisce nel Feed (scelta di Francesca, 31 ago): quelle foto con
  // la foto, le altre (presenza/valore_manuale) solo col titolo; le "lampo" col prefisso ⚡.
  // I traguardi automatici pubblicano da lib/traguardi.ts.
  // Con votazione la foto resta segreta: nel Feed va solo la più votata, ai risultati
  // (lib/votazioneSfide.ts).
  if (!fase) {
    await c.env.DB.prepare(`INSERT INTO post_feed (user_id, tipo, contenuto_url, testo) VALUES (?, 'sfida', ?, ?)`)
      .bind(c.var.user.userId, fotoUrl, sfida.flash ? `⚡ ${sfida.titolo}` : sfida.titolo)
      .run();
  }

  // Completare una sfida chiude l'anello CHALLENGES del mese, che può chiudere una
  // settimana (e far salire di livello) — non solo confermare la presenza.
  const dopo = await snapshotProgressione(c.env.DB, c.var.user.userId);
  await segnalaAvanzamento(c.env.DB, c.var.user.userId, prima, dopo);

  // Se questa era l'ultima sfida mancante del blocco di stagione (Set–Dic o Gen–Lug),
  // assegna il trofeo corrispondente.
  const blocco = stagioneDi(sfida.data_inizio);
  if (blocco) {
    await verificaEAssegnaTrofeo(c.env.DB, c.var.user.userId, blocco.stagione, blocco.blocco);
  }

  // Bonus se questa era l'ultima sfida mancante del mese.
  await verificaBonusMese(c.env.DB, c.var.user.userId, sfida.data_inizio.slice(0, 7));

  return c.json({ ok: true, completata: true });
}

// Stato dei 2 trofei di stagione dell'atleta (Set–Dic / Gen–Lug) — pagina Sfide + Profilo.
sfide.get("/trofei", requireAuth, async (c) => {
  return c.json({ trofei: await statoTrofei(c.env.DB, c.var.user.userId) });
});

// Creazione sfida — riservata al coach (brief, sezione 15).
sfide.post("/", requireCoach, async (c) => {
  const body = await c.req.json<{
    titolo?: string;
    descrizione?: string;
    tipo?: string;
    criterio?: string;
    flash?: boolean | number;
    foto_richieste?: number;
    missioni?: string[];
    data_inizio?: string;
    data_fine?: string;
  }>();
  const { titolo, descrizione, tipo, criterio, data_inizio, data_fine } = body;
  const flash = body.flash ? 1 : 0;
  // Sfida a tappe: una foto per missione, quindi le missioni decidono quante foto servono.
  const missioni =
    tipo === "foto" && Array.isArray(body.missioni)
      ? body.missioni.map((m) => String(m).trim()).filter(Boolean)
      : [];
  const fotoRichieste = tipo === "foto" ? (missioni.length || Number(body.foto_richieste ?? 1)) : 1;

  if (!titolo || !tipo || !data_inizio || !data_fine) {
    return c.json({ error: "Titolo, tipo, data_inizio e data_fine sono obbligatori" }, 400);
  }
  if (!["presenza", "foto", "valore_manuale", "traguardo"].includes(tipo)) {
    return c.json({ error: "Tipo sfida non valido" }, 400);
  }
  if (tipo === "traguardo" && (!criterio || !criterioValido(criterio))) {
    return c.json({ error: "Criterio del traguardo mancante o non valido" }, 400);
  }
  if (data_fine < data_inizio) {
    return c.json({ error: "La data di fine è prima di quella di inizio" }, 400);
  }
  if (!Number.isInteger(fotoRichieste) || fotoRichieste < 1 || fotoRichieste > 10) {
    return c.json({ error: missioni.length ? "Le missioni devono essere al massimo 10" : "Il numero di foto deve essere tra 1 e 10" }, 400);
  }
  if (missioni.length === 1) {
    return c.json({ error: "Una sfida a tappe ha almeno 2 missioni" }, 400);
  }

  // Ogni sfida completata vale 10 punti fissi (sistema punti 2026-08) — non più deciso dal coach.
  const PUNTI_SFIDA = 10;
  const result = await c.env.DB.prepare(
    `INSERT INTO sfide (titolo, descrizione, tipo, criterio, punti, flash, foto_richieste, missioni, data_inizio, data_fine)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      titolo,
      descrizione ?? null,
      tipo,
      tipo === "traguardo" ? criterio : null,
      PUNTI_SFIDA,
      flash,
      fotoRichieste,
      missioni.length ? JSON.stringify(missioni) : null,
      data_inizio,
      data_fine
    )
    .run();

  return c.json({ id: result.meta.last_row_id }, 201);
});

// Eliminazione sfida dalla dashboard coach — cancella anche partecipazioni, punti e post nel
// Feed collegati (la classifica si ricalcola da xp_log). Scelta di Francesca (ago 2026).
sfide.delete("/:id", requireCoach, async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "ID sfida non valido" }, 400);

  const sfida = await c.env.DB.prepare(`SELECT titolo, flash FROM sfide WHERE id = ?`)
    .bind(id)
    .first<{ titolo: string; flash: number }>();
  if (!sfida) return c.json({ error: "Sfida non trovata" }, 404);

  const { results: parti } = await c.env.DB.prepare(
    `SELECT user_id AS userId, COUNT(*) AS n, COALESCE(SUM(punti_assegnati), 0) AS punti
     FROM partecipazioni_sfide WHERE sfida_id = ? GROUP BY user_id`
  )
    .bind(id)
    .all<{ userId: number; n: number; punti: number }>();
  const puntiRimossi = parti.reduce((tot, p) => tot + p.punti, 0);

  // 1. Post nel Feed di questa sfida (match per titolo, con/senza prefisso ⚡, e utenti coinvolti).
  if (parti.length) {
    const ph = parti.map(() => "?").join(",");
    await c.env.DB.prepare(
      `DELETE FROM post_feed WHERE tipo = 'sfida' AND testo IN (?, ?) AND user_id IN (${ph})`
    )
      .bind(sfida.titolo, `⚡ ${sfida.titolo}`, ...parti.map((p) => p.userId))
      .run();
  }

  // 2. Punti: via xp_log.sfida_id (esatto). Fallback per le sfide create prima della 0029
  //    (sfida_id NULL): per ogni partecipante, tolgo le righe 'sfida' generiche mancanti.
  const { results: xpLinkati } = await c.env.DB.prepare(
    `SELECT user_id AS userId, COUNT(*) AS n FROM xp_log WHERE sfida_id = ? GROUP BY user_id`
  )
    .bind(id)
    .all<{ userId: number; n: number }>();
  const linkatiPerUtente = new Map(xpLinkati.map((r) => [r.userId, r.n]));

  await c.env.DB.prepare(`DELETE FROM xp_log WHERE sfida_id = ?`).bind(id).run();

  for (const p of parti) {
    const daTogliere = p.n - (linkatiPerUtente.get(p.userId) ?? 0);
    if (daTogliere > 0) {
      await c.env.DB.prepare(
        `DELETE FROM xp_log WHERE id IN (
           SELECT id FROM xp_log WHERE user_id = ? AND azione = 'sfida' AND sfida_id IS NULL
           ORDER BY id DESC LIMIT ?
         )`
      )
        .bind(p.userId, daTogliere)
        .run();
    }
  }

  // 3. Partecipazioni + 4. sfida.
  await c.env.DB.prepare(`DELETE FROM partecipazioni_sfide WHERE sfida_id = ?`).bind(id).run();
  await c.env.DB.prepare(`DELETE FROM sfide WHERE id = ?`).bind(id).run();

  return c.json({ ok: true, puntiRimossi, atletiCoinvolti: parti.length });
});

export default sfide;
