// Post di un atleta "tipo profilo Instagram": due schede, ▦ Griglia (tutte le foto pubblicate,
// 3 per riga, quadrate, dalla più recente) e ☰ Post (la lista del Feed com'era prima).
// Toccando una foto si passa a Post, già scorsi fino a quel post (reazioni e commenti lì).
// Usata nella scheda pubblica (#/atleta) e nel proprio Profilo. Francesca, dic 2026.
import { mediaUrl } from "./api.js";
import { montaFeed } from "./pages/feed.js";

const ICONA_GRIGLIA = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
  <rect x="3" y="3" width="18" height="18" rx="1"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/>
  <line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/></svg>`;
const ICONA_LISTA = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
  <rect x="4" y="3" width="16" height="8" rx="1"/><rect x="4" y="14" width="16" height="7" rx="1"/></svg>`;
// Più foto nello stesso post (carosello / collage): l'iconcina in alto a destra.
const ICONA_MULTI = `<svg width="16" height="16" viewBox="0 0 24 24" fill="#fff" aria-hidden="true"
  style="position:absolute; top:6px; right:6px; filter:drop-shadow(0 1px 2px rgba(0,0,0,.6))">
  <path d="M7 3h12a2 2 0 0 1 2 2v12h-2V5H7z"/><rect x="3" y="7" width="14" height="14" rx="2"/></svg>`;

function fotoDelPost(p) {
  const foto = p.foto?.length ? p.foto : p.contenutoUrl ? [p.contenutoUrl] : [];
  return foto.filter(Boolean);
}

// `onConta(n)`: quante foto ha pubblicato (per il numero in testa al profilo).
export function montaPostAtleta(container, userId, { onConta } = {}) {
  container.innerHTML = `
    <div role="tablist" style="display:flex; border-bottom:1px solid var(--border)">
      <button type="button" role="tab" data-pf-tab="griglia" aria-label="Griglia delle foto"
        style="flex:1; display:flex; justify-content:center; padding:10px 0; background:none; border:none;
               border-bottom:2px solid transparent; margin-bottom:-1px; cursor:pointer">${ICONA_GRIGLIA}</button>
      <button type="button" role="tab" data-pf-tab="lista" aria-label="Elenco dei post"
        style="flex:1; display:flex; justify-content:center; padding:10px 0; background:none; border:none;
               border-bottom:2px solid transparent; margin-bottom:-1px; cursor:pointer">${ICONA_LISTA}</button>
    </div>
    <div data-pf-griglia style="margin-top:2px"><p class="mono" style="color:var(--mute); margin-top:10px">Carico...</p></div>
    <div data-pf-lista style="margin-top:12px; display:none"><p class="mono" style="color:var(--mute)">Carico...</p></div>
  `;
  const griglia = container.querySelector("[data-pf-griglia]");
  const lista = container.querySelector("[data-pf-lista]");
  const tabs = [...container.querySelectorAll("[data-pf-tab]")];

  const mostra = (vista) => {
    griglia.style.display = vista === "griglia" ? "" : "none";
    lista.style.display = vista === "lista" ? "" : "none";
    tabs.forEach((t) => {
      const attiva = t.dataset.pfTab === vista;
      t.setAttribute("aria-selected", String(attiva));
      t.style.color = attiva ? "var(--text)" : "var(--mute)";
      t.style.borderBottomColor = attiva ? "var(--text)" : "transparent";
    });
  };
  tabs.forEach((t) => t.addEventListener("click", () => mostra(t.dataset.pfTab)));
  mostra("griglia");

  // Il Feed si ridisegna a ogni reazione e richiama onPosts: la griglia segue.
  montaFeed(lista, {
    userId,
    onPosts: (posts) => {
      const conFoto = posts.map((p) => ({ id: p.id, foto: fotoDelPost(p) })).filter((p) => p.foto.length);
      const totale = conFoto.reduce((s, p) => s + p.foto.length, 0);
      onConta?.(totale);
      if (!conFoto.length) {
        griglia.innerHTML = `<p class="mono" style="color:var(--mute); margin-top:10px">Ancora nessuna foto.</p>`;
        return;
      }
      griglia.innerHTML = `
        <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:2px">
          ${conFoto
            .map(
              (p) => `
            <button type="button" data-pf-post="${p.id}" aria-label="Apri il post"
              style="position:relative; display:block; aspect-ratio:1; padding:0; border:none; background:var(--surface-2);
                     overflow:hidden; cursor:pointer">
              <img src="${mediaUrl(p.foto[0])}" alt="" loading="lazy" decoding="async"
                style="width:100%; height:100%; object-fit:cover; display:block" />
              ${p.foto.length > 1 ? ICONA_MULTI : ""}
            </button>`
            )
            .join("")}
        </div>`;
      griglia.querySelectorAll("[data-pf-post]").forEach((b) =>
        b.addEventListener("click", () => {
          mostra("lista");
          lista.querySelector(`[data-post-card="${b.dataset.pfPost}"]`)?.scrollIntoView({ block: "start" });
        })
      );
    },
  });
}
