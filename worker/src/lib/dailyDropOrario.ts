import { adessoRoma } from "./oggi";

// Orario del Daily Drop (brief, sezione 8): solo nei giorni di allenamento (lun/mer/ven),
// ma non ogni volta — 2 volte a settimana sui 3 giorni di allenamento. Quando
// capita, è alla stessa ora per tutti (nessuna variazione per singolo atleta). L'orario è
// "casuale" nel senso che sembra imprevedibile, ma è in realtà deterministico — derivato da
// un hash della data — così l'endpoint risponde in modo coerente per tutta la giornata senza
// dover salvare nulla su un cron/Durable Object (che restano comunque necessari per la vera
// notifica push, non ancora costruita — vedi nota in routes/daily-drop.ts).
// Mai prima delle 9:30 (regola di Francesca, 16 ott 2026). Fino al 16/10 compreso il giorno
// partiva dalle 8:00: per quelle date resta così, altrimenti cambierebbe a posteriori
// l'orario di un Daily Drop già scattato (quello del 16/10 è uscito alle 8:14).
const INIZIO_GIORNO_MIN = 9 * 60 + 30; // 09:30
const INIZIO_GIORNO_MIN_VECCHIO = 8 * 60; // 08:00, per le date fino al 2026-10-16
const DATA_REGOLA_930 = "2026-10-17";
const FINE_GIORNO_MIN = 22 * 60; // 22:00

// Daily Drop a settimana: esattamente 2 (richiesta di Francesca, "2 volte a settimana non
// di più") sui 3 giorni di allenamento. Ogni settimana si "salta" uno dei tre giorni, scelto
// a caso ma in modo deterministico dalla data del lunedì. Prima era una probabilità
// indipendente per giorno (0.35), che dava settimane da 3 e settimane da 0.
const GIORNI_ALLENAMENTO = [1, 3, 5];

// Quanto resta valida la possibilità di rispondere, da quando scatta l'orario (= da quando
// parte la notifica push, vedi lib/dailyDropPush.ts): una finestra breve e stretta, non
// tutto il giorno — dopo questi minuti la possibilità di rispondere sparisce.
export const FINESTRA_RISPOSTA_MIN = 5;

// Daily Drop speciali (Francesca, nov 2026): in queste date scattano a sorpresa in una fascia
// precisa, anche fuori dai giorni di allenamento, con più minuti per rispondere e un invito
// diverso. `da`/`a` = minuti dalla mezzanotte di Roma (a escluso). Natale 14:00–15:40 (non
// oltre: alle 16:00 c'è il promemoria acqua), Capodanno subito dopo mezzanotte.
export const DAILY_DROP_SPECIALI: Record<
  string,
  { da: number; a: number; finestra: number; titolo: string; invito: string; notifica: string }
> = {
  "2026-12-25": {
    da: 14 * 60,
    a: 15 * 60 + 40,
    finestra: 15,
    titolo: "🎄 DAILY DROP DI NATALE",
    invito: "Una foto con i tuoi parenti, adesso! Brindisi, tombola o dolci: fai vedere il tuo Natale.",
    notifica: "🎄 Daily Drop di Natale! Una foto con i tuoi parenti, adesso. Hai 15 minuti ⏱️",
  },
  "2027-01-01": {
    da: 5,
    a: 30,
    finestra: 15,
    titolo: "🥂 DAILY DROP DI CAPODANNO",
    invito: "Buon anno! Una foto del tuo brindisi di mezzanotte, con chi sei in questo momento.",
    notifica: "🥂 Buon anno! Daily Drop di Capodanno: una foto del tuo brindisi. Hai 15 minuti ⏱️",
  },
};

// Daily Drop normali a un orario deciso dalla coach (minuti dalla mezzanotte di Roma), al
// posto di quello estratto: stesso invito e stessa finestra di sempre. Valgono anche nei
// giorni in cui il Daily Drop non sarebbe toccato.
// - 30/11/2026 alle 13:30 (Francesca: "oggi fallo alle 13:30 spaccate").
const DAILY_DROP_FORZATI: Record<string, number> = {
  "2026-11-30": 13 * 60 + 30,
};

// Daily Drop normali sospesi da questa data (Francesca, 2/12/2026: le notifiche non arrivavano
// a tutti insieme). Restano solo quelli speciali. Per riattivarli: mettere null.
const NORMALI_SOSPESI_DAL: string | null = "2026-12-02";

// Minuti per rispondere al Daily Drop di quella data (più lunghi per quelli speciali).
export function finestraDailyDrop(data: string): number {
  return DAILY_DROP_SPECIALI[data]?.finestra ?? FINESTRA_RISPOSTA_MIN;
}

function fasciaAllenamento(giornoSettimana: number): { inizio: number; fine: number } | null {
  if (giornoSettimana === 1 || giornoSettimana === 3) return { inizio: 19 * 60 + 30, fine: 20 * 60 + 30 }; // lun/mer 19:30-20:30
  if (giornoSettimana === 5) return { inizio: 19 * 60, fine: 20 * 60 }; // ven 19:00-20:00
  return null;
}

// Orari del promemoria "bevi un po' d'acqua" (lib/promemoriaAcquaPush.ts, ORARI) — il Daily
// Drop non deve mai scattare vicino a questi orari, altrimenti arrivano due notifiche
// "bevi acqua" quasi insieme. ⚠️ Tenere allineato a quel file.
const ORARI_ACQUA_MIN = [11 * 60, 16 * 60];
const MARGINE_ACQUA_MIN = 20;

// Tutte le fasce da evitare per un dato giorno, in ordine — la sessione di allenamento più
// le due finestre attorno ai promemoria acqua.
function fasceEscluse(giornoSettimana: number): { inizio: number; fine: number }[] {
  const escluse = ORARI_ACQUA_MIN.map((m) => ({ inizio: m - MARGINE_ACQUA_MIN, fine: m + MARGINE_ACQUA_MIN }));
  const fascia = fasciaAllenamento(giornoSettimana);
  if (fascia) escluse.push(fascia);
  return escluse.sort((a, b) => a.inizio - b.inizio);
}

function seedDaData(data: string): number {
  let h = 0;
  for (let i = 0; i < data.length; i++) h = (Math.imul(h, 31) + data.charCodeAt(i)) >>> 0;
  return h;
}

// mulberry32 — PRNG minimale, deterministico dato lo stesso seed. Restituisce un generatore
// con stato interno, così due chiamate successive danno numeri diversi ma riproducibili.
function creaGeneratore(seed: number): () => number {
  let stato = seed;
  return () => {
    stato |= 0;
    stato = (stato + 0x6d2b79f5) | 0;
    let t = Math.imul(stato ^ (stato >>> 15), 1 | stato);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Il giorno di allenamento (1/3/5) senza Daily Drop nella settimana di `data`.
function giornoSaltato(data: string, giornoSettimana: number): number {
  const lunedi = new Date(`${data}T00:00:00Z`);
  lunedi.setUTCDate(lunedi.getUTCDate() - (giornoSettimana - 1));
  const random = creaGeneratore(seedDaData(`settimana-${lunedi.toISOString().slice(0, 10)}`));
  random();
  return GIORNI_ALLENAMENTO[Math.floor(random() * GIORNI_ALLENAMENTO.length)];
}

// Settimane con meno Daily Drop normali (Francesca, 29/11): a dicembre 2026 uno solo a
// settimana, su lunedì, mercoledì o venerdì. Chiave = data del lunedì della settimana.
const SETTIMANE_UN_SOLO_NORMALE = { dal: "2026-11-30", al: "2026-12-28" };

// Quanti Daily Drop normali restano nella settimana e quale giorno li prende.
// - Di norma 2 (i due giorni di allenamento non saltati).
// - A dicembre 2026 solo 1, scelto a caso (deterministico) tra quei due.
// - Settimana con un Daily Drop speciale (Natale, Capodanno): al massimo 2 in tutto
//   (Francesca: "massimo 2"), quindi lo speciale prende il posto di uno normale.
// `false` = questo giorno normale salta.
function normaleAmmesso(data: string, giornoSettimana: number): boolean {
  const lunedi = new Date(`${data}T00:00:00Z`);
  lunedi.setUTCDate(lunedi.getUTCDate() - (giornoSettimana - 1));
  const lunediStr = lunedi.toISOString().slice(0, 10);
  const giornoDi = (g: number) => {
    const d = new Date(lunedi);
    d.setUTCDate(d.getUTCDate() + g - 1);
    return d.toISOString().slice(0, 10);
  };
  const settimana = [1, 2, 3, 4, 5, 6, 7].map(giornoDi);
  const speciali = settimana.filter((d) => DAILY_DROP_SPECIALI[d]).length;
  const unoSolo = lunediStr >= SETTIMANE_UN_SOLO_NORMALE.dal && lunediStr <= SETTIMANE_UN_SOLO_NORMALE.al;
  const posti = Math.min(unoSolo ? 1 : 2, Math.max(0, 2 - speciali));
  if (posti >= 2) return true;
  const saltato = giornoSaltato(data, giornoSettimana);
  const normali = GIORNI_ALLENAMENTO.filter((g) => g !== saltato)
    .map(giornoDi)
    .filter((d) => !DAILY_DROP_SPECIALI[d]);
  if (posti === 0 || !normali.length) return false;
  if (!unoSolo) return normali.slice(0, posti).includes(data); // settimane speciali già decise: il primo
  const r = creaGeneratore(seedDaData(`uno-${lunediStr}`));
  return normali[Math.floor(r() * normali.length)] === data;
}

// Minuti dalla mezzanotte in cui "scatta" il Daily Drop per questa data, o null se oggi
// non è previsto (non è un giorno di allenamento, oppure è un giorno di allenamento ma
// questa volta "non tocca" — occasionale, non ogni sessione).
export function orarioDailyDrop(data: string, giornoSettimana: number): number | null {
  const forzato = DAILY_DROP_FORZATI[data];
  if (forzato != null) return forzato;
  const speciale = DAILY_DROP_SPECIALI[data];
  if (speciale) {
    const r = creaGeneratore(seedDaData(`speciale-${data}`));
    return speciale.da + Math.floor(r() * (speciale.a - speciale.da));
  }
  if (NORMALI_SOSPESI_DAL && data >= NORMALI_SOSPESI_DAL) return null;
  const fascia = fasciaAllenamento(giornoSettimana);
  if (!fascia) return null;

  if (giornoSettimana === giornoSaltato(data, giornoSettimana)) return null;
  if (!normaleAmmesso(data, giornoSettimana)) return null;

  const random = creaGeneratore(seedDaData(data));
  random(); // il primo valore serviva alla vecchia probabilità: scartarlo lascia invariati gli orari

  const escluse = fasceEscluse(giornoSettimana);
  const minutiEsclusi = escluse.reduce((tot, f) => tot + (f.fine - f.inizio), 0);
  const inizio = data >= DATA_REGOLA_930 ? INIZIO_GIORNO_MIN : INIZIO_GIORNO_MIN_VECCHIO;
  const disponibili = FINE_GIORNO_MIN - inizio - minutiEsclusi;
  const offset = Math.floor(random() * disponibili);

  let minuti = inizio + offset;
  for (const f of escluse) {
    if (minuti >= f.inizio) minuti += f.fine - f.inizio; // salta questa fascia (allenamento o promemoria acqua)
  }

  return minuti;
}

export function minutiOra(now: Date = adessoRoma()): number {
  return now.getUTCHours() * 60 + now.getUTCMinutes();
}

// Stato del Daily Drop di oggi in un colpo solo: previsto (giorno + "tocca" oggi), attivo
// (dentro la finestra di FINESTRA_RISPOSTA_MIN minuti da quando è scattato) o scaduto
// (finestra chiusa, non si può più rispondere). Non rivela mai l'orario esatto prima che
// scatti — l'endpoint dice solo previsto/attivo/scaduto, mai il minuto esatto.
export function statoDailyDrop(
  data: string,
  giornoSettimana: number,
  ora: number = minutiOra()
): { previsto: boolean; attivo: boolean; scaduto: boolean } {
  const orarioScatto = orarioDailyDrop(data, giornoSettimana);
  if (orarioScatto === null) return { previsto: false, attivo: false, scaduto: false };

  const finestra = finestraDailyDrop(data);
  const attivo = ora >= orarioScatto && ora < orarioScatto + finestra;
  const scaduto = ora >= orarioScatto + finestra;
  return { previsto: true, attivo, scaduto };
}
