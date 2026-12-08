// Cloudflare Worker: роздає збірку гри (dist), приймає події аналітики в D1 (POST /api/e) і показує звіти (GET /report).
// Пароль до звітів: npx wrangler secret put REPORT_PASSWORD (локально — у .dev.vars)
// Гра на CrazyGames живе на їхньому домені, тому запити крос-доменні: відповідаємо з CORS.

import { report } from './report';

interface D1Stmt {
  bind(...v: unknown[]): D1Stmt;
  all(): Promise<{ results: Record<string, string | number | null>[] }>;
}
interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  DB: { prepare(sql: string): D1Stmt; batch(s: D1Stmt[]): Promise<unknown> };
  REPORT_PASSWORD?: string;
}

const MAX_BODY = 32_000;
const MAX_EVENTS = 100;
const EV = /^[a-z][a-z0-9_]{0,31}$/;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

const short = (v: unknown, n: number): string | null => (typeof v === 'string' && v ? v.slice(0, n) : null);

/** Тіло: { v: збірка, p: платформа, d: пристрій (pc | touch), e: [[подія, мс тому, море, час гри, дані?], …] }. Жодних id гравця чи сесії. */
async function ingest(req: Request, env: Env): Promise<Response> {
  const text = await req.text();
  if (text.length > MAX_BODY) return new Response(null, { status: 413, headers: CORS });
  let body: { v?: unknown; p?: unknown; d?: unknown; e?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400, headers: CORS });
  }
  const { e } = body;
  if (!Array.isArray(e)) {
    return new Response(null, { status: 400, headers: CORS });
  }
  const ver = short(body.v, 40);
  const plat = short(body.p, 20);
  const country = short((req as Request & { cf?: { country?: string } }).cf?.country, 4);
  // Пристрій для кожної події (m: 1 — сенсорний, 0 — ПК), щоб звіт міг ділити всі кроки. Беремо, як його визначила гра (d),
  // а для старих збірок без d — з User-Agent. Сам User-Agent не зберігаємо.
  const m =
    body.d === 'touch' ? 1
    : body.d === 'pc' ? 0
    : /Mobi|Android|iPhone|iPad|iPod/i.test(req.headers.get('User-Agent') ?? '') || req.headers.get('Sec-CH-UA-Mobile') === '?1' ? 1
    : 0;
  const now = Date.now();
  const sql = env.DB.prepare(
    'INSERT INTO events (ts, ev, region, gt, data, ver, plat, country) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const rows: D1Stmt[] = [];
  for (const it of e.slice(0, MAX_EVENTS)) {
    if (!Array.isArray(it) || typeof it[0] !== 'string' || !EV.test(it[0])) continue;
    const ago = Math.min(Math.max(Number(it[1]) || 0, 0), 86_400_000);
    const gt = Number.isFinite(it[3]) ? Math.round(it[3]) : null;
    const data = JSON.stringify({ ...(it[4] && typeof it[4] === 'object' ? it[4] : {}), m }).slice(0, 1000);
    rows.push(sql.bind(now - ago, it[0], short(it[2], 20), gt, data, ver, plat, country));
  }
  if (rows.length) await env.DB.batch(rows);
  return new Response(null, { status: 204, headers: CORS });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/api/e') {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      if (req.method !== 'POST') return new Response(null, { status: 405, headers: CORS });
      try {
        return await ingest(req, env);
      } catch {
        return new Response(null, { status: 500, headers: CORS });
      }
    }
    if (url.pathname === '/report' && req.method === 'GET') return report(req, env);
    return env.ASSETS.fetch(req);
  },
};
