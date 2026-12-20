-- Casella "augurio segreto" del Calendario dell'Avvento (Francesca, 1/12/2026): invece della
-- foto l'atleta scrive un augurio per un compagno qualsiasi. A `auguri_dal` (ora di Roma,
-- "YYYY-MM-DD HH:MM") il cron li mischia e ognuno di quelli che l'hanno scritto ne riceve uno
-- di un altro, senza sapere di chi. Nel Feed si vede chi l'ha ricevuto, mai chi l'ha scritto.
-- `missioni_tipo` = array JSON parallelo a `missioni` ("foto" | "augurio"), NULL = tutte foto.
ALTER TABLE sfide ADD COLUMN missioni_tipo TEXT;
ALTER TABLE sfide ADD COLUMN auguri_dal TEXT;
ALTER TABLE sfide ADD COLUMN auguri_consegnati INTEGER NOT NULL DEFAULT 0;

CREATE TABLE auguri_calendario (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sfida_id INTEGER NOT NULL REFERENCES sfide(id) ON DELETE CASCADE,
  missione INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  testo TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (sfida_id, missione, user_id)
);

-- Chi ha ricevuto quale augurio (uno a testa). Chi scrive dopo la consegna ne riceve uno subito.
CREATE TABLE auguri_consegne (
  sfida_id INTEGER NOT NULL REFERENCES sfide(id) ON DELETE CASCADE,
  missione INTEGER NOT NULL,
  destinatario_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  augurio_id INTEGER NOT NULL REFERENCES auguri_calendario(id) ON DELETE CASCADE,
  data TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (sfida_id, missione, destinatario_id)
);
