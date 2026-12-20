-- Calendario dell'Avvento: chi ha caricato la foto di una casella può cancellarla e
-- ripristinarla (Francesca, 2/12/2026). La foto cancellata esce da sfide_foto (così non si
-- vede né conta più da nessuna parte e la casella torna libera) e aspetta qui, con lo stesso
-- id: rimettendola torna nello stesso punto del carosello. Il file su R2 resta.
CREATE TABLE sfide_foto_cestino (
  id INTEGER PRIMARY KEY,
  sfida_id INTEGER NOT NULL REFERENCES sfide(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  foto_url TEXT NOT NULL,
  data TEXT NOT NULL,
  missione INTEGER NOT NULL,
  giorno TEXT,
  didascalia TEXT,
  cancellata_il TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_sfide_foto_cestino ON sfide_foto_cestino(sfida_id, user_id, missione);

-- Il post della foto cancellata si nasconde invece di cancellarlo: col ripristino tornano
-- anche le reazioni e i commenti.
ALTER TABLE post_feed ADD COLUMN nascosto INTEGER NOT NULL DEFAULT 0;
