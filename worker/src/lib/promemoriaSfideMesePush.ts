import type { Env } from "../types";
import { sendWebPush } from "./webPush";

// Promemoria push "ti mancano ancora delle sfide del mese", a orari decisi dalla coach.
// Va solo agli atleti attivi che non hanno ancora completato TUTTE le sfide di quel mese
// (stessa regola del badge, lib/traguardi.ts verificaBonusMese), e dice quali mancano.
// `quando` = ora di Roma "YYYY-MM-DD HH:MM"; `mese` = "YYYY-MM" delle sfide.
const PROMEMORIA: { quando: string; mese: string }[] = [
  // Francesca, 29/11: ultimo giorno di novembre alle 8 di mattina.
  { quando: "2026-11-30 08:00", mese: "2026-11" },
];

function adessoRomaStr(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

// Titoli senza l'emoji iniziale, per la frase della notifica.
function pulisciTitolo(t: string): string {
  return t.replace(/^[^\p{L}\p{N}]+/u, "").trim();
}

export function testoPromemoriaSfideMese(mancanti: string[]): { title: string; body: string } {
  const n = mancanti.length;
  const elenco = mancanti.map(pulisciTitolo).join(", ");
  return {
    title: "100FT — Ultimo giorno per le sfide di novembre! ⏳",
    body:
      n === 1
        ? `Ti manca solo una sfida: ${elenco}. Hai tempo fino a mezzanotte per prenderti il badge del mese 🏅`
        : `Ti mancano ${n} sfide: ${elenco}. Hai tempo fino a mezzanotte per prenderti il badge del mese 🏅`,
  };
}

export async function inviaPromemoriaSfideMeseSeAttivo(env: Env): Promise<void> {
  const ora = adessoRomaStr();
  const p = PROMEMORIA.find((x) => x.quando === ora);
  if (!p) return;

  const inserito = await env.DB.prepare(`INSERT OR IGNORE INTO promemoria_sfide_mese_notifiche (chiave) VALUES (?)`)
    .bind(p.quando)
    .run();
  if ((inserito.meta.changes ?? 0) === 0) return; // già inviato

  const { results: sfide } = await env.DB.prepare(
    `SELECT id, titolo FROM sfide WHERE substr(data_inizio, 1, 7) = ? AND solo_user_id IS NULL ORDER BY id`
  )
    .bind(p.mese)
    .all<{ id: number; titolo: string }>();
  if (!sfide.length) return;

  const { results: iscrizioni } = await env.DB.prepare(
    `SELECT ps.id, ps.user_id, ps.endpoint, ps.p256dh, ps.auth
     FROM push_subscriptions ps
     JOIN users u ON u.id = ps.user_id
     WHERE u.role = 'atleta' AND u.status = 'attivo'`
  ).all<{ id: number; user_id: number; endpoint: string; p256dh: string; auth: string }>();
  if (!iscrizioni.length) return;

  const ids = sfide.map((s) => s.id);
  const { results: fatte } = await env.DB.prepare(
    `SELECT DISTINCT user_id, sfida_id FROM partecipazioni_sfide WHERE sfida_id IN (${ids.map(() => "?").join(",")})`
  )
    .bind(...ids)
    .all<{ user_id: number; sfida_id: number }>();
  const fattePer = new Map<number, Set<number>>();
  for (const f of fatte) {
    if (!fattePer.has(f.user_id)) fattePer.set(f.user_id, new Set());
    fattePer.get(f.user_id)!.add(f.sfida_id);
  }

  await Promise.all(
    iscrizioni.map(async (s) => {
      const mie = fattePer.get(s.user_id);
      const mancanti = sfide.filter((x) => !mie?.has(x.id)).map((x) => x.titolo);
      if (!mancanti.length) return; // le ha già fatte tutte
      try {
        const res = await sendWebPush(
          { endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth },
          env.VAPID_PUBLIC_KEY,
          env.VAPID_PRIVATE_KEY,
          { ...testoPromemoriaSfideMese(mancanti), url: "/sfide" },
          43200 // 12 ore: le sfide chiudono a mezzanotte
        );
        if (res.status === 404 || res.status === 410) {
          await env.DB.prepare(`DELETE FROM push_subscriptions WHERE id = ?`).bind(s.id).run();
        }
      } catch {
        // Un singolo invio fallito non deve bloccare gli altri.
      }
    })
  );
}
