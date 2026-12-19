import type { Env } from "../types";
import { oggi, adessoRoma, giornoRomaUtc } from "./oggi";
import { orarioDailyDrop, minutiOra, FINESTRA_RISPOSTA_MIN, DAILY_DROP_SPECIALI, finestraDailyDrop } from "./dailyDropOrario";
import { sendWebPush } from "./webPush";

// Payload del push del Daily Drop (usato anche dalla simulazione della coach). Il push di
// chiusura ha un tag suo, quindi non sostituisce questa notifica; `scadeAlle` (epoch ms)
// serve al service worker se il push arriva in ritardo, a finestra già chiusa: in quel caso
// l'invito resta, ma il testo dice a che ora è scaduto.
export function payloadDailyDrop(scadeAlle: number, data?: string) {
  const speciale = data ? DAILY_DROP_SPECIALI[data] : undefined;
  return {
    title: "📸 100FT — Daily Drop!",
    body: speciale?.notifica ?? `È il momento: bevi un sorso e condividi SUBITO la foto. Hai ${FINESTRA_RISPOSTA_MIN} minuti per rispondere ⏱️`,
    // Si risponde dalla card in cima alla pagina Sfide.
    url: "/sfide",
    tag: "daily-drop",
    tipo: "daily-drop",
    scadeAlle,
  };
}

const PAYLOAD_CHIUSURA = {
  title: "100FT — Daily Drop chiuso",
  body: "Il Daily Drop di oggi è finito ⏱ Al prossimo!",
  url: "/",
  // Tag diverso dall'invito: la chiusura si aggiunge e non lo sostituisce, così sul telefono
  // resta l'invito con l'orario vero in cui è partito (Francesca, nov 2026).
  tag: "daily-drop-chiuso",
  tipo: "daily-drop-chiuso",
};

export type Iscrizione = { id: number; user_id: number; endpoint: string; p256dh: string; auth: string };
type Payload = Parameters<typeof sendWebPush>[3];

// Cifrare e firmare gli inviti tutti insieme può superare il tetto di CPU di una singola
// esecuzione: il cron verrebbe interrotto a metà e una parte degli atleti resterebbe senza
// notifica. Perciò si invia a piccoli gruppi, ognuno in un'esecuzione a sé (binding INVIO_PUSH,
// vedi wrangler.toml e index.ts).
const PER_GRUPPO = 2;

async function inviaAGruppi(env: Env, iscrizioni: Iscrizione[], payload: Payload, ttl: number, dataInvito: string | null): Promise<void> {
  const gruppi: Iscrizione[][] = [];
  for (let i = 0; i < iscrizioni.length; i += PER_GRUPPO) gruppi.push(iscrizioni.slice(i, i + PER_GRUPPO));
  const esiti = await Promise.allSettled(
    gruppi.map((g) => (env.INVIO_PUSH ? env.INVIO_PUSH.invia(g, payload, ttl, dataInvito) : inviaGruppo(env, g, payload, ttl, dataInvito)))
  );
  for (const e of esiti) if (e.status === "rejected") console.error("Daily Drop: gruppo non inviato", e.reason);
}

// Un gruppo di invii. `dataInvito` = registra l'esito in daily_drop_invii (solo per l'invito).
export async function inviaGruppo(env: Env, iscrizioni: Iscrizione[], payload: Payload, ttl: number, dataInvito: string | null): Promise<void> {
  await Promise.all(
    iscrizioni.map(async (s) => {
      let stato = 0;
      try {
        const res = await sendWebPush(
          { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth },
          env.VAPID_PUBLIC_KEY,
          env.VAPID_PRIVATE_KEY,
          payload,
          ttl
        );
        stato = res.status;
        if (!res.ok) console.error("Daily Drop: invio rifiutato", s.user_id, stato, (await res.text()).slice(0, 200));
        else await res.body?.cancel();
      } catch (err) {
        // Un singolo invio fallito (rete, endpoint irraggiungibile) non deve bloccare gli altri.
        console.error("Daily Drop: invio fallito", s.user_id, err instanceof Error ? err.message : err);
      }
      if (dataInvito) {
        await env.DB.prepare(
          `INSERT INTO daily_drop_invii (data, iscrizione_id, user_id, stato) VALUES (?, ?, ?, ?)
           ON CONFLICT (data, iscrizione_id) DO UPDATE SET
             stato = excluded.stato, tentativi = tentativi + 1, ultimo_il = datetime('now')`
        )
          .bind(dataInvito, s.id, s.user_id, stato)
          .run();
      }
      // 404/410 = sottoscrizione scaduta o revocata lato browser, va rimossa.
      if (stato === 404 || stato === 410) {
        await env.DB.prepare(`DELETE FROM push_subscriptions WHERE id = ?`).bind(s.id).run();
      }
    })
  );
}

// Chiamata dal Cron Trigger (ogni minuto, vedi wrangler.toml [triggers]) — manda il push del
// Daily Drop appena scatta l'orario del giorno. Nei minuti successivi, a finestra aperta,
// ritenta solo i dispositivi per cui non c'è un invio accettato (daily_drop_invii) e che non
// hanno già risposto. A finestra chiusa manda, a chi non ha risposto, il push "Daily Drop
// chiuso", che si aggiunge all'invito senza toglierlo.
export async function inviaDailyDropSeAttivo(env: Env): Promise<void> {
  const { data, giornoSettimana } = oggi();
  const orarioScatto = orarioDailyDrop(data, giornoSettimana);
  if (orarioScatto === null) return; // oggi non previsto
  const ora = minutiOra();
  if (ora < orarioScatto) return; // non è ancora ora

  const finestra = finestraDailyDrop(data);
  if (ora >= orarioScatto + finestra) {
    await inviaChiusura(env, data);
    return;
  }

  await env.DB.prepare(`INSERT OR IGNORE INTO daily_drop_notifiche (data) VALUES (?)`).bind(data).run();

  const giorno = giornoRomaUtc(data);
  const { results: iscrizioni } = await env.DB.prepare(
    `SELECT ps.id, ps.user_id, ps.endpoint, ps.p256dh, ps.auth
     FROM push_subscriptions ps
     JOIN users u ON u.id = ps.user_id
     WHERE u.role = 'atleta' AND u.status = 'attivo'
       AND NOT EXISTS (
         SELECT 1 FROM daily_drop_invii i
         WHERE i.data = ? AND i.iscrizione_id = ps.id AND i.stato BETWEEN 200 AND 299
       )
       AND NOT EXISTS (
         SELECT 1 FROM post_feed pf
         WHERE pf.user_id = u.id AND pf.tipo = 'daily_drop' AND pf.data >= ? AND pf.data < ?
       )`
  )
    .bind(data, giorno.da, giorno.a)
    .all<Iscrizione>();
  if (!iscrizioni.length) return;

  // Istante reale di chiusura della finestra (adessoRoma è un Date "spostato", si usa solo
  // per i secondi trascorsi da mezzanotte di Roma, non come istante).
  const r = adessoRoma();
  const secondiOra = r.getUTCHours() * 3600 + r.getUTCMinutes() * 60 + r.getUTCSeconds();
  const scadeAlle = Date.now() + ((orarioScatto + finestra) * 60 - secondiOra) * 1000;

  // Valido per tutta la finestra più 5 minuti di tolleranza sulla consegna (se arriva a
  // finestra chiusa il service worker lo mostra già come scaduto, vedi sw.js).
  await inviaAGruppi(env, iscrizioni, payloadDailyDrop(scadeAlle, data), (finestra + 5) * 60, data);
}

async function inviaChiusura(env: Env, data: string): Promise<void> {
  // Solo se il push di apertura è partito davvero oggi, e una volta sola.
  const aggiornato = await env.DB.prepare(
    `UPDATE daily_drop_notifiche SET chiusura_inviata = 1 WHERE data = ? AND chiusura_inviata = 0`
  )
    .bind(data)
    .run();
  if ((aggiornato.meta.changes ?? 0) === 0) return;

  const giorno = giornoRomaUtc(data);
  // Chi ha risposto ha già toccato la notifica: niente secondo push.
  const { results: iscrizioni } = await env.DB.prepare(
    `SELECT ps.id, ps.user_id, ps.endpoint, ps.p256dh, ps.auth
     FROM push_subscriptions ps
     JOIN users u ON u.id = ps.user_id
     WHERE u.role = 'atleta' AND u.status = 'attivo'
       AND NOT EXISTS (
         SELECT 1 FROM post_feed pf
         WHERE pf.user_id = u.id AND pf.tipo = 'daily_drop' AND pf.data >= ? AND pf.data < ?
       )`
  )
    .bind(giorno.da, giorno.a)
    .all<Iscrizione>();

  await inviaAGruppi(env, iscrizioni, PAYLOAD_CHIUSURA, 3600, null);
}
