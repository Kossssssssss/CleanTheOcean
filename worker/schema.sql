-- Події гри. Застосувати: npx wrangler d1 execute clean-the-ocean --remote --file worker/schema.sql
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,   -- час події, мс UTC
  ev TEXT NOT NULL,      -- назва події: start, deliver, buy, travel…
  region TEXT,           -- море, у якому сталась подія
  gt INTEGER,            -- загальний час гри гравця, с (S.time)
  data TEXT,             -- JSON з подробицями
  ver TEXT,              -- збірка
  plat TEXT,             -- crazygames | web
  country TEXT           -- країна з Cloudflare (IP не зберігаємо)
);
CREATE INDEX IF NOT EXISTS events_ev_ts ON events (ev, ts);
