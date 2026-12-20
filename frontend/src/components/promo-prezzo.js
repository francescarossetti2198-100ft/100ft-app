import { api, ApiError } from "../api.js";

// Prezzo dell'abbonamento PROMO, deciso dalla coach per ogni atleta: un campo "€" + "Salva"
// che compare sotto il menu dell'abbonamento quando è scelto PROMO (pagina Abbonamenti e
// scheda atleta). Salvare assegna PROMO con quel prezzo, dal mese indicato in poi.
export function promoPrezzoHtml(userId, prezzo, visibile) {
  return `
    <span class="promo-prezzo" data-user-id="${userId}"
      style="display:${visibile ? "flex" : "none"}; align-items:center; gap:6px; margin-top:6px">
      <input type="number" class="promo-prezzo-input" min="0" max="1000" step="0.5" inputmode="decimal"
        value="${prezzo ?? ""}" placeholder="Prezzo"
        style="width:84px; background:var(--surface); border:1px solid var(--border); border-radius:8px; padding:5px 8px; color:var(--text); font-family:inherit; font-size:13px" />
      <span class="mono" style="color:var(--mute); font-size:12px">€ / mese</span>
      <button type="button" class="promo-prezzo-salva link-btn" style="font-size:12px">Salva</button>
    </span>`;
}

// Mostra/nasconde il campo prezzo (con `display`, perché lo stile inline vince su `hidden`).
export function mostraPromoPrezzo(box, visibile) {
  if (box) box.style.display = visibile ? "flex" : "none";
}

// `meseDi()` = {anno, mese} su cui salvare (omesso = mese corrente); `onSaved` dopo il salvataggio.
export function attachPromoPrezzo(container, meseDi = () => ({}), onSaved = () => {}) {
  container.querySelectorAll(".promo-prezzo").forEach((box) => {
    const input = box.querySelector(".promo-prezzo-input");
    const btn = box.querySelector(".promo-prezzo-salva");
    const salva = async () => {
      const prezzo = Number(String(input.value).replace(",", "."));
      if (input.value === "" || !Number.isFinite(prezzo) || prezzo < 0 || prezzo > 1000) {
        alert("Inserisci il prezzo PROMO (in €)");
        input.focus();
        return;
      }
      btn.disabled = true;
      try {
        await api.post("/pagamenti", { userId: Number(box.dataset.userId), piano: "promo", prezzo, ...meseDi() });
        btn.textContent = "Salvato ✓";
        setTimeout(() => {
          btn.textContent = "Salva";
          onSaved(Number(box.dataset.userId), prezzo);
        }, 600);
      } catch (err) {
        alert(err instanceof ApiError ? err.message : "Errore imprevisto");
      } finally {
        btn.disabled = false;
      }
    };
    btn.addEventListener("click", salva);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") salva();
    });
  });
}
