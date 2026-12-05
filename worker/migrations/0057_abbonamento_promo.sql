-- Abbonamento PROMO (Francesca, nov 2026): stessi giorni di TRIO (Lun · Mer · Ven), ma il
-- prezzo lo decide la coach atleta per atleta. Lo assegna solo la coach (l'atleta non lo può
-- scegliere dal Profilo). Suddivisione come TRIO: 60% alla coach.

-- Prezzo PROMO attuale di ogni atleta: vale per i mesi in cui è in PROMO, finché la coach
-- non lo cambia.
CREATE TABLE abbonamenti_promo (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  prezzo REAL NOT NULL CHECK (prezzo >= 0),
  aggiornato_il TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Prezzo fatturato quel mese (solo per PROMO), congelato come `piano`: se la coach cambia il
-- prezzo PROMO più avanti, i mesi già segnati restano col prezzo di allora.
ALTER TABLE pagamenti ADD COLUMN prezzo REAL;

INSERT OR IGNORE INTO abbonamenti_suddivisione (piano, quota_coach_pct) VALUES ('promo', 60);
