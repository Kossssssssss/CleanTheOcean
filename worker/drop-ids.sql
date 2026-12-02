-- Одноразово: прибрати id гравця й сесії з уже зібраних подій (тепер їх не збираємо, як і в Sky Post).
-- npx wrangler d1 execute clean-the-ocean --remote --file worker/drop-ids.sql
ALTER TABLE events DROP COLUMN uid;
ALTER TABLE events DROP COLUMN sid;
