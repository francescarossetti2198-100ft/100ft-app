-- Sfide extra di dicembre 2026 (decise da Francesca il 24/11), una volta sola: 10 punti,
-- tranne il Daily Drop di Natale e Capodanno (5).
-- "Festa di Natale 100FT": a foto (migrazione 0050), solo il 12/12: chi viene alla festa in
--   palestra si fa una foto lì, niente dress code.
-- "Allenati la settimana di Natale": automatica (criterio 'giorni:…', lib/bonusSettimana.ts
--   verificaExtraGiorni), scatta all'appello quando l'atleta è presente il 21 e il 23/12.
--   (Il 28 tolto il 29/11: dopo Natale la palestra è chiusa.)
-- In produzione:
--   npx wrangler d1 execute 100ft-db --remote --file=scripts/sfide-extra-dicembre-2026.sql
INSERT INTO sfide_extra (anno, mese, titolo, descrizione, punti, foto, aperta_dal, aperta_fino) VALUES
  (2026, 12, '🎅 Festa di Natale 100FT',
   'Sabato 12 dicembre si fa festa in palestra! Vieni anche tu e scattati una foto in palestra durante la festa: chi c''è prende i punti 🎉',
   10, 1, '2026-12-12', '2026-12-12');

INSERT INTO sfide_extra (anno, mese, titolo, descrizione, punti, criterio) VALUES
  (2026, 12, '🎄 Allenati la settimana di Natale',
   'Allenati lunedì 21 e mercoledì 23 dicembre, la settimana di Natale. Se ci sei tutti e due i giorni, i punti arrivano da soli.',
   10, 'giorni:2026-12-21,2026-12-23');

-- "Daily Drop di Natale e Capodanno": automatica (criterio 'daily_drop_date:…',
-- lib/extraDailyDrop.ts). I due Daily Drop speciali sono in lib/dailyDropOrario.ts
-- (DAILY_DROP_SPECIALI): 25/12 a sorpresa 14:00–15:40 con 10 minuti per rispondere, 1/1 a
-- sorpresa 00:05–00:30 con 15 minuti. 5 punti (Francesca, 29/11). Punti datati 31/12 anche se l'ultimo è il 1° gennaio.
INSERT INTO sfide_extra (anno, mese, titolo, descrizione, punti, criterio) VALUES
  (2026, 12, '🥂 Daily Drop di Natale e Capodanno',
   'Il 25 dicembre, tra le 14 e le 16, arriva il Daily Drop di Natale: una foto con i tuoi parenti, hai 10 minuti. Subito dopo la mezzanotte di Capodanno arriva quello del brindisi, hai 15 minuti. Rispondi a tutti e due e i punti arrivano da soli!',
   5, 'daily_drop_date:2026-12-25,2027-01-01');
