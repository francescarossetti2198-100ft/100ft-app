-- Dedup dei promemoria "ti mancano ancora delle sfide del mese" (lib/promemoriaSfideMesePush.ts):
-- una riga per invio programmato, così il cron (ogni minuto) lo manda una volta sola.
CREATE TABLE promemoria_sfide_mese_notifiche (chiave TEXT PRIMARY KEY); -- "YYYY-MM-DD HH:MM"
