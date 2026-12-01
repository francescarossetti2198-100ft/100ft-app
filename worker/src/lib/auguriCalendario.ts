import type { Env } from "../types";
import { adessoRomaTesto } from "./suspense";
import { sendWebPush } from "./webPush";

// Calendario dell'Avvento, casella "augurio segreto" (Francesca, 1/12/2026): ognuno scrive un
// augurio per un compagno qualsiasi; a `sfide.auguri_dal` (il 25 mattina) il cron li mischia e
// chi ne ha scritto uno ne riceve uno di un altro, senza sapere di chi. Nel Feed esce un post
// col nome di chi l'ha ricevuto (mai di chi l'ha scritto) + una notifica a chi lo riceve.

// Indici delle caselle "augurio" di una sfida (da `missioni_tipo`).
export function caselleAugurio(missioniTipo: string | null): number[] {
  if (!missioniTipo) return [];
  return (JSON.parse(missioniTipo) as string[]).flatMap((t, i) => (t === "augurio" ? [i] : []));
}

export function tipoCasella(missioniTipo: string | null, n: number): "foto" | "augurio" {
  return caselleAugurio(missioniTipo).includes(n) ? "augurio" : "foto";
}

// Fisher–Yates.
function mischia<T>(a: T[]): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

type Augurio = { id: number; userId: number; testo: string };

// Registra la consegna di `augurio` a `destinatario`: riga in auguri_consegne, post nel Feed e
// notifica. Se il destinatario ne ha già uno non fa nulla.
async function consegna(env: Env, sfidaId: number, missione: number, destinatario: number, augurio: Augurio): Promise<boolean> {
  const ins = await env.DB.prepare(
    `INSERT OR IGNORE INTO auguri_consegne (sfida_id, missione, destinatario_id, augurio_id) VALUES (?, ?, ?, ?)`
  )
    .bind(sfidaId, missione, destinatario, augurio.id)
    .run();
  if ((ins.meta.changes ?? 0) === 0) return false;

  await env.DB.prepare(`INSERT INTO post_feed (user_id, tipo, testo, calendario) VALUES (?, 'sfida', ?, ?)`)
    .bind(destinatario, augurio.testo, JSON.stringify({ tipo: "augurio", sfida: sfidaId, missione }))
    .run();

  const { results: iscrizioni } = await env.DB.prepare(
    `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?`
  )
    .bind(destinatario)
    .all<{ id: number; endpoint: string; p256dh: string; auth: string }>();
  await Promise.all(
    iscrizioni.map(async (s) => {
      try {
        const res = await sendWebPush(
          { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth },
          env.VAPID_PUBLIC_KEY,
          env.VAPID_PRIVATE_KEY,
          { title: "🤫 Hai ricevuto un augurio segreto", body: "Un compagno di 100FT ha scritto un augurio per te: aprilo nel Calendario dell'Avvento 🎁", url: "/sfide" },
          86400
        );
        if (res.status === 404 || res.status === 410) {
          await env.DB.prepare(`DELETE FROM push_subscriptions WHERE id = ?`).bind(s.id).run();
        }
      } catch {
        // Un invio fallito non blocca gli altri.
      }
    })
  );
  return true;
}

async function auguriDi(env: Env, sfidaId: number, missione: number): Promise<Augurio[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, user_id AS userId, testo FROM auguri_calendario WHERE sfida_id = ? AND missione = ? ORDER BY id`
  )
    .bind(sfidaId, missione)
    .all<Augurio>();
  return results;
}

// Cron (ogni minuto): all'ora di `auguri_dal` la grande consegna, una volta sola per sfida.
// Si mischiano gli autori e ognuno riceve l'augurio di quello dopo di lui nel giro: nessuno
// riceve il proprio (con almeno 2 auguri).
export async function consegnaAuguriSeAttivo(env: Env): Promise<void> {
  const { results: sfide } = await env.DB.prepare(
    `SELECT id, missioni_tipo AS missioniTipo FROM sfide
     WHERE auguri_dal IS NOT NULL AND auguri_dal <= ? AND auguri_consegnati = 0`
  )
    .bind(adessoRomaTesto())
    .all<{ id: number; missioniTipo: string | null }>();

  for (const s of sfide) {
    const presa = await env.DB.prepare(`UPDATE sfide SET auguri_consegnati = 1 WHERE id = ? AND auguri_consegnati = 0`)
      .bind(s.id)
      .run();
    if ((presa.meta.changes ?? 0) === 0) continue;

    for (const missione of caselleAugurio(s.missioniTipo)) {
      const giro = mischia(await auguriDi(env, s.id, missione));
      if (giro.length < 2) continue; // da solo non c'è nessuno con cui scambiare: aspetta il prossimo
      for (let i = 0; i < giro.length; i++) {
        await consegna(env, s.id, missione, giro[i].userId, giro[(i + 1) % giro.length]);
      }
    }
  }
}

// Augurio scritto DOPO la consegna (la casella resta aperta fino a fine sfida): chi lo scrive
// ne riceve subito uno di un altro (prima quelli che nessuno ha ancora ricevuto), e il suo va a
// chi era rimasto senza (es. l'unico che l'aveva scritto prima della consegna).
export async function consegnaAugurioTardivo(env: Env, sfidaId: number, missione: number, autoreId: number): Promise<void> {
  const tutti = await auguriDi(env, sfidaId, missione);
  const mio = tutti.find((a) => a.userId === autoreId);
  if (!mio) return;
  const { results: consegne } = await env.DB.prepare(
    `SELECT destinatario_id AS destinatario, augurio_id AS augurio FROM auguri_consegne WHERE sfida_id = ? AND missione = ?`
  )
    .bind(sfidaId, missione)
    .all<{ destinatario: number; augurio: number }>();
  const hanno = new Set(consegne.map((c) => c.destinatario));
  const ricevuti = new Set(consegne.map((c) => c.augurio));

  // Il mio va a chi l'ha scritto ma è ancora senza.
  const inAttesa = mischia(tutti.filter((a) => a.userId !== autoreId && !hanno.has(a.userId)));
  if (inAttesa.length) {
    await consegna(env, sfidaId, missione, inAttesa[0].userId, mio);
    ricevuti.add(mio.id);
  }
  // Io ne ricevo uno di un altro, preferendo quelli che nessuno ha ancora ricevuto.
  if (!hanno.has(autoreId)) {
    const altri = tutti.filter((a) => a.userId !== autoreId);
    const liberi = altri.filter((a) => !ricevuti.has(a.id));
    const scelta = mischia(liberi.length ? liberi : altri)[0];
    if (scelta) await consegna(env, sfidaId, missione, autoreId, scelta);
  }
}
