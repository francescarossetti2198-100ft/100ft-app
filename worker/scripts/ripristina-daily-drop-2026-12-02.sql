-- Daily Drop del 2/12/2026 annullato da Francesca (la notifica non era arrivata a tutti):
-- tolti i +5 punti e nascosti i post 463-469. Questo file RIMETTE tutto com'era.
UPDATE post_feed SET nascosto = 0 WHERE id BETWEEN 463 AND 469 AND tipo = 'daily_drop';
INSERT OR IGNORE INTO xp_log (id, user_id, azione, xp_assegnati, data) VALUES
  (1220, 13, 'daily_drop', 5, '2026-12-02 11:00:09'),
  (1221, 20, 'daily_drop', 5, '2026-12-02 11:00:13'),
  (1222, 14, 'daily_drop', 5, '2026-12-02 11:00:38'),
  (1223, 25, 'daily_drop', 5, '2026-12-02 11:00:51'),
  (1224, 27, 'daily_drop', 5, '2026-12-02 11:02:25'),
  (1225, 21, 'daily_drop', 5, '2026-12-02 11:02:43'),
  (1226, 15, 'daily_drop', 5, '2026-12-02 11:02:55');
