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
const ID = /^[A-Za-z0-9-]{8,40}$/;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

const short = (v: unknown, n: number): string | null => (typeof v === 'string' && v ? v.slice(0, n) : null);

/** Тіло: { u: uid, s: sid, v: збірка, p: платформа, e: [[подія, мс тому, море, час гри, дані?], …] } */
async function ingest(req: Request, env: Env): Promise<Response> {
  const text = await req.text();
  if (text.length > MAX_BODY) return new Response(null, { status: 413, headers: CORS });
  let body: { u?: unknown; s?: unknown; v?: unknown; p?: unknown; e?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400, headers: CORS });
  }
  const { u, s, e } = body;
  if (typeof u !== 'string' || !ID.test(u) || typeof s !== 'string' || !ID.test(s) || !Array.isArray(e)) {
    return new Response(null, { status: 400, headers: CORS });
  }
  const ver = short(body.v, 40);
  const plat = short(body.p, 20);
  const country = short((req as Request & { cf?: { country?: string } }).cf?.country, 4);
  const now = Date.now();
  const sql = env.DB.prepare(
    'INSERT INTO events (ts, uid, sid, ev, region, gt, data, ver, plat, country) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const rows: D1Stmt[] = [];
  for (const it of e.slice(0, MAX_EVENTS)) {
    if (!Array.isArray(it) || typeof it[0] !== 'string' || !EV.test(it[0])) continue;
    const ago = Math.min(Math.max(Number(it[1]) || 0, 0), 86_400_000);
    const gt = Number.isFinite(it[3]) ? Math.round(it[3]) : null;
    const data = it[4] && typeof it[4] === 'object' ? JSON.stringify(it[4]).slice(0, 1000) : null;
    rows.push(sql.bind(now - ago, u, s, it[0], short(it[2], 20), gt, data, ver, plat, country));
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
