import type { Env } from "../types";
import { adessoRomaTesto } from "./suspense";
import { sendWebPush } from "./webPush";

// Notifica a tutti gli atleti ogni volta che si apre una casella del Calendario dell'Avvento
// (Francesca, 19/12/2026): il giorno della casella dalle 09:30, push + campanella. Il testo non
// dice cosa c'è dentro, così resta una sorpresa. Una volta sola per casella: la chiave sta in
// `promemoria_sfide_mese_notifiche`, anche se il cron gira ogni minuto.
const ORA_PUSH = "09:30";

export async function inviaPushCasellaSeAttivo(env: Env): Promise<void> {
  const adesso = adessoRomaTesto();
  if (adesso.slice(11) < ORA_PUSH) return;
  const oggi = adesso.slice(0, 10);

  const { results: sfide } = await env.DB.prepare(
    `SELECT id, missioni_dal AS missioniDal FROM sfide
     WHERE missioni_dal IS NOT NULL AND solo_user_id IS NULL AND data_inizio <= ? AND data_fine >= ?`
  )
    .bind(oggi, oggi)
    .all<{ id: number; missioniDal: string }>();

  for (const s of sfide) {
    if (!(JSON.parse(s.missioniDal) as string[]).includes(oggi)) continue;

    const chiave = `casella_${s.id}_${oggi}`;
    const presa = await env.DB.prepare(`INSERT OR IGNORE INTO promemoria_sfide_mese_notifiche (chiave) VALUES (?)`)
      .bind(chiave)
      .run();
    if ((presa.meta.changes ?? 0) === 0) continue; // già inviata

    const giorno = Number(oggi.slice(8));
    const testo = `Si è aperta la casella del ${giorno} dicembre: corri a scoprire cosa c'è dentro! 🎁`;

    await env.DB.prepare(
      `INSERT OR IGNORE INTO notifiche (user_id, tipo, attore_id, dato, chiave)
       SELECT u.id, 'messaggio_coach', (SELECT MIN(id) FROM users WHERE role = 'coach'), ?, ? || '_' || u.id
       FROM users u WHERE u.role = 'atleta' AND u.status = 'attivo'`
    )
      .bind(JSON.stringify({ testo: `Calendario dell'Avvento: ${testo}`, link: "/sfide" }), chiave)
      .run();

    const { results: iscrizioni } = await env.DB.prepare(
      `SELECT ps.id, ps.endpoint, ps.p256dh, ps.auth FROM push_subscriptions ps
       JOIN users u ON u.id = ps.user_id
       WHERE u.role = 'atleta' AND u.status = 'attivo'`
    ).all<{ id: number; endpoint: string; p256dh: string; auth: string }>();

    await Promise.all(
      iscrizioni.map(async (i) => {
        try {
          const res = await sendWebPush(
            { endpoint: i.endpoint, p256dh: i.p256dh, auth: i.auth },
            env.VAPID_PUBLIC_KEY,
            env.VAPID_PRIVATE_KEY,
            { title: "🗓️ Calendario dell'Avvento", body: testo, url: "/sfide" },
            43200
          );
          if (res.status === 404 || res.status === 410) {
            await env.DB.prepare(`DELETE FROM push_subscriptions WHERE id = ?`).bind(i.id).run();
          }
        } catch {
          // un invio fallito non deve bloccare gli altri
        }
      })
    );
  }
}
