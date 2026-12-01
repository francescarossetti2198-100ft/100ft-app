// Scheda pubblica di un atleta — quello che un compagno vede toccando la sua foto (nel
// Feed, in classifica, dalla ricerca): foto, nickname, nome/cognome, livello, i suoi badge,
// i suoi progressi (presenze, settimane complete, classifica — niente statistiche) e tutti
// i post che ha pubblicato nel Feed, a griglia di foto come un profilo Instagram. Sola lettura, niente dati privati.
// Raggiunta con /atleta?id=<userId> (vedi frontend/src/router.js `currentQuery`).
import { renderTabbar } from "../components/tabbar.js";
import { renderPaginaCoach } from "../components/coach-shell.js";
import { api, ApiError } from "../api.js";
import { currentQuery, navigate } from "../router.js";
import { getUser } from "../auth.js";
import { fotoProfiloHtml, formatDataNascita, trofeiVintiDa } from "./profilo.js";
import { badgeMensiliHtml, apriDettaglioBadge, trofeoUrl } from "../badge-mensili.js";
import { montaPostAtleta } from "../griglia-foto.js";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

export function renderAtletaPubblico(appEl) {
  const montaContenuto = (el) => {
    el.innerHTML = `
      <button type="button" class="link-btn" id="atleta-indietro" style="margin-bottom:16px">‹ Indietro</button>
      <div id="atleta-content"><p class="mono" style="color:var(--mute)">Carico...</p></div>
    `;
    el.querySelector("#atleta-indietro").addEventListener("click", () => {
      if (window.history.length > 1) window.history.back();
      else navigate("/feed");
    });
    caricaAtleta(el);
  };

  // La coach arriva qui dalla classifica / dal Feed della dashboard: le teniamo il menù ☰
  // invece della tabbar da atleta.
  if (getUser()?.role === "coach") {
    renderPaginaCoach(appEl, { titolo: "Scheda atleta" }, montaContenuto);
    return;
  }

  const el = document.createElement("div");
  el.className = "screen";
  appEl.appendChild(el);
  appEl.appendChild(renderTabbar());
  montaContenuto(el);
}

async function caricaAtleta(el) {
  const content = el.querySelector("#atleta-content");
  const id = currentQuery().get("id");
  if (!id) {
    content.innerHTML = `<p class="error-text">Atleta non specificato</p>`;
    return;
  }
  try {
    const [p, atletaMese] = await Promise.all([
      api.get(`/atleti/${id}/pubblico`),
      api.get("/atleta-mese").catch(() => ({ attuale: null, storico: [] })),
    ]);
    const userId = p.userId ?? Number(id);
    const trofeiVinti = trofeiVintiDa(atletaMese.storico, userId);
    const nomeCompleto = `${p.nome ?? ""} ${p.cognome ?? ""}`.trim();
    const iniziale = (p.nickname || p.nome || "Atleta")[0]?.toUpperCase() ?? "?";
    const etichetta = p.nickname || nomeCompleto || "Atleta";
    const livelloLinea = p.livello
      ? `<p class="mono" style="color:${p.livello.attuale.colore}; font-size:13px; margin-top:4px">Livello ${p.livello.attuale.numero} — ${p.livello.attuale.nome}</p>`
      : `<p class="mono" style="color:var(--mute); font-size:12px; margin-top:4px">Nessun livello ancora.</p>`;
    const iscrizione = formatDataNascita(p.dataIscrizione);
    const iscrizioneLinea = iscrizione
      ? `<p class="mono" style="color:var(--mute); font-size:12px; margin-top:2px">Iscritto dal ${iscrizione}</p>`
      : "";

    const classifica =
      p.classifica && p.classifica.totaleAtleti
        ? `${p.classifica.posizione}°`
        : "—";
    // Un numero della riga in testa al profilo (come "post · follower · seguiti" di Instagram).
    const numero = (valore, etichettaNum, attr = "") => `
      <div style="text-align:center; flex:0 0 auto">
        <p style="font-weight:700; font-size:17px; line-height:1.2" ${attr}>${valore}</p>
        <p class="mono" style="color:var(--mute); font-size:10px; line-height:1.2; margin-top:2px; white-space:nowrap">${etichettaNum}</p>
      </div>`;

    // Profilo "tipo Instagram" (Francesca, dic 2026): foto a sinistra e i numeri accanto,
    // sotto nome e livello, poi i badge e la griglia di tutte le foto pubblicate.
    content.innerHTML = `
      <div style="padding:4px 4px 0">
        <div style="display:flex; align-items:center; gap:14px">
          <div style="flex:0 0 auto; line-height:0">${fotoProfiloHtml(p.fotoUrl, iniziale, false, p.fotoPersonalizzazione, 80)}</div>
          <div style="flex:1; min-width:0; display:flex; justify-content:space-between; gap:4px">
            ${numero("…", "foto", "data-atleta-nfoto")}
            ${numero(p.presenzeTotali ?? 0, "presenze")}
            ${numero(p.settimaneComplete ?? 0, "settimane")}
            ${numero(classifica, "classifica")}
          </div>
        </div>
        <p style="font-weight:700; font-size:16px; margin-top:12px">${esc(etichetta)}</p>
        ${
          p.nickname && nomeCompleto
            ? `<p style="font-size:14px; margin-top:1px">${esc(nomeCompleto)}</p>`
            : ""
        }
        ${livelloLinea}
        ${iscrizioneLinea}
        <div id="atleta-badge-mese"></div>
      </div>

      <div class="card" style="margin-top:16px">
        <p class="sezione-label">I badge di ${esc(etichetta)}</p>
        <div style="margin-top:12px">${badgeMensiliHtml(p.badgeMensili, trofeiVinti)}</div>
      </div>

      <div id="atleta-post" style="margin-top:16px"></div>
    `;

    const nFoto = content.querySelector("[data-atleta-nfoto]");
    montaPostAtleta(content.querySelector("#atleta-post"), userId, {
      onConta: (n) => (nFoto.textContent = n),
    });

    // "Atleta del mese": pillola in evidenza solo se questo atleta detiene il titolo del
    // mese più recente. Il trofeo dei mesi passati resta comunque tra "I badge di" sopra.
    const vinceAttuale = atletaMese.attuale?.vincitori.some((v) => v.userId === userId);
    if (vinceAttuale) {
      const a = atletaMese.attuale;
      const punti = a.vincitori.find((v) => v.userId === userId).punti;
      content.querySelector("#atleta-badge-mese").innerHTML = `
        <button type="button" class="badge-tile" data-badge-tipo="trofeo" data-mese="${a.mese}" data-anno="${a.anno}" data-punti="${punti}"
          style="display:flex; flex-direction:column; align-items:center; margin:10px 0 0; background:none; border:none; padding:0; color:inherit; cursor:pointer">
          <img src="${trofeoUrl(a.mese)}" alt="Trofeo Atleta del Mese"
            style="width:64px; height:64px; object-fit:contain" />
          <p class="mono" style="color:#F4B740; font-size:12px; margin-top:2px; font-weight:600">Atleta del Mese</p>
        </button>`;
    }

    // Dal post del Feed "è l'Atleta del Mese" si arriva con ?trofeo=YYYY-MM: apre subito il
    // trofeo vinto in quel mese.
    const trofeoRichiesto = currentQuery().get("trofeo");
    const t = trofeoRichiesto && trofeiVinti.find((x) => `${x.anno}-${String(x.mese).padStart(2, "0")}` === trofeoRichiesto);
    if (t) apriDettaglioBadge({ tipo: "trofeo", ...t });
  } catch (err) {
    content.innerHTML = `<p class="error-text">${err instanceof ApiError ? err.message : "Atleta non trovato"}</p>`;
  }
}
