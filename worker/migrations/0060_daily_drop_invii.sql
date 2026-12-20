-- Esito dell'invito al Daily Drop per ogni dispositivo: finché la finestra è aperta il cron
-- ritenta ogni minuto chi non ha un esito positivo, e dopo si può vedere a chi è partito.
-- stato = risposta HTTP di Apple/Google (201 = accettata), 0 = errore di rete.
CREATE TABLE daily_drop_invii (
  data TEXT NOT NULL,
  iscrizione_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stato INTEGER NOT NULL,
  tentativi INTEGER NOT NULL DEFAULT 1,
  ultimo_il TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (data, iscrizione_id)
);
