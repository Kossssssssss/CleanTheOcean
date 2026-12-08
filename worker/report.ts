// Сторінка звітів /report?days=7 | ?day=2026-12-07, &v=<збірка>, &p=<платформа>: запити до D1, графіки (CSS, без JS) і таблиці.
// Вхід — HTTP Basic, пароль із секрету REPORT_PASSWORD (ім'я будь-яке). Без секрету сторінки немає (404).

type Row = Record<string, string | number | null>;
interface Stmt {
  bind(...v: unknown[]): Stmt;
  all(): Promise<{ results: Row[] }>;
}
export interface ReportEnv {
  DB: { prepare(sql: string): Stmt };
  REPORT_PASSWORD?: string;
}

const SEAS: Array<[string, string]> = [
  ['bay', 'Бухта'],
  ['reef', 'Кораловий риф'],
  ['kelp', 'Ламінарієвий ліс'],
  ['harbor', 'Гавань'],
  ['trench', 'Западина'],
];
const SEA = new Map(SEAS);

/**
 * Кроки воронки: подія, що буває в гравця один раз (за збереженням гри) — «уперше». Id гравця немає (як у Sky Post),
 * тож рахуємо події: хто кинув до кроку й повернувся в іншій сесії, на ранніх кроках рахується знову.
 */
const J = (k: string) => `json_extract(data, '$.${k}')`;
const FUNNEL: Array<[string, string]> = [
  ['Відкрили гру вперше', `ev = 'start' AND ${J('new')} = 1`],
  ['Побачили перший кадр', `ev = 'ready' AND ${J('new')} = 1`],
  ['Пройшли «плисти»', `ev = 'tut' AND ${J('step')} = 'move'`],
  ['Перше пірнання', `ev = 'dive' AND ${J('first')} = 1`],
  ['Перша здача сміття', `ev = 'deliver' AND ${J('total')} = ${J('n')}`],
  ['Перша покупка', `ev = 'buy' AND ${J('first')} = 1`],
  ['Зона очищена на 25%', `ev = 'milestone' AND region = 'bay' AND ${J('zone')} = 0 AND ${J('pct')} = 25`],
  ['Кораловий риф', `ev = 'travel' AND ${J('to')} = 'reef' AND ${J('first')} = 1`],
  ['Ламінарієвий ліс', `ev = 'travel' AND ${J('to')} = 'kelp' AND ${J('first')} = 1`],
  ['Гавань', `ev = 'travel' AND ${J('to')} = 'harbor' AND ${J('first')} = 1`],
  ['Западина', `ev = 'travel' AND ${J('to')} = 'trench' AND ${J('first')} = 1`],
  ['Кит врятований', `ev = 'rescue' AND ${J('animal')} = 'whale'`],
];

/** Колонки таблиці «По днях»: ключові кроки воронки + гра пройдена повністю. */
const DAY_STEPS: Array<[string, string]> = [
  ['Пірнули', FUNNEL[3][1]],
  ['Здали', FUNNEL[4][1]],
  ['Купили', FUNNEL[5][1]],
  ['Бухта 25%', FUNNEL[6][1]],
  ['Риф', FUNNEL[7][1]],
  ['Пройшли гру', `ev = 'win' AND region = 'trench'`],
];

/** Кроки туторіалу в порядку гри (src/tutorial.ts). */
const TUT = ['move', 'look', 'grab', 'o2', 'deliver', 'more', 'buy', 'again', 'autonet', 'cleaners', 'dolphin'];

/** Пристрій події: m (з 8.12 — у кожній події; 1 — сенсорний, 0 — ПК), а раніше — touch зі start / ready. */
const DEV = `COALESCE(${J('m')}, ${J('touch')})`;
const DEVS: Array<[number, string]> = [
  [0, 'ПК'],
  [1, 'телефон'],
];

/** Події першої сесії нового гравця (src/firstmin.ts), у порядку гри. */
const FM: Array<[string, string]> = [
  ['fm_move', 'Почав плисти'],
  ['fm_look', 'Покрутив камеру'],
  ['fm_click', 'Клацнув по смітті'],
  ['fm_hint', 'Побачив «Клацни або E»'],
  ['fm_goto_cancel', 'Скасував автопідпливання'],
  ['fm_pick', 'Підібрав перше сміття'],
  ['fm_full', 'Мішок уперше повний'],
  ['fm_o2', '«Повертайся, кисню обмаль»'],
  ['fm_deliver', 'Перша здача'],
];
/** Межі інтервалів шкали першої хвилини, с — моменти зрізів fm_tick. */
const FM_EDGES = [15, 30, 45, 60, 90, 120];
/** Номер інтервалу для секунди x (останній — 120+). */
const fmBucket = (x: string) => `CASE ${FM_EDGES.map((e, i) => `WHEN ${x} < ${e} THEN ${i}`).join(' ')} ELSE ${FM_EDGES.length} END`;

// ---------- вхід ----------

function same(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  return x.byteLength === y.byteLength && (crypto.subtle as unknown as { timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean }).timingSafeEqual(x, y);
}

function authorized(req: Request, password: string): boolean {
  const h = req.headers.get('authorization') ?? '';
  if (!h.startsWith('Basic ')) return false;
  try {
    const pair = atob(h.slice(6));
    return same(pair.slice(pair.indexOf(':') + 1), password);
  } catch {
    return false;
  }
}

// ---------- розмітка ----------

const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
const n = (v: unknown): number => Number(v) || 0;
const int = (v: number): string => Math.round(v).toLocaleString('uk-UA');
const pct = (a: number, b: number): string => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');
const mins = (sec: number): string => (sec < 60 ? `${Math.round(sec)} с` : `${(sec / 60).toFixed(1)} хв`);

/** Комірка таблиці: текст (екранується) або готова розмітка { html }. */
type Cell = string | number | { html: string };

function table(head: string[], rows: Cell[][], note = ''): string {
  if (!rows.length) return '<p class="empty">Даних ще немає</p>';
  return (
    (note ? `<p class="note">${note}</p>` : '') +
    '<div class="wrap"><table><thead><tr>' +
    head.map((h) => `<th>${esc(h)}</th>`).join('') +
    '</tr></thead><tbody>' +
    rows.map((r) => '<tr>' + r.map((c) => `<td>${typeof c === 'object' ? c.html : esc(c)}</td>`).join('') + '</tr>').join('') +
    '</tbody></table></div>'
  );
}

/** Таблиця згорнута під графіком — для точних чисел. */
const details = (inner: string): string => `<details><summary>Таблиця</summary>${inner}</details>`;

interface Bar {
  label: string;
  value: number;
  /** Текст праворуч від числа (частка тощо). */
  note?: string;
  /** Підказка при наведенні. */
  tip?: string;
}

/** Горизонтальні стовпчики: мітка — смуга — число. Один ряд, тож без легенди. */
function hbars(bars: Bar[], max = Math.max(1, ...bars.map((b) => b.value))): string {
  if (!bars.length) return '<p class="empty">Даних ще немає</p>';
  return (
    '<div class="hbars">' +
    bars
      .map((b) => {
        const w = (b.value / max) * 100;
        return `<div class="hb" title="${esc(b.tip ?? `${b.label}: ${int(b.value)}${b.note ? ' · ' + b.note : ''}`)}">
<span class="hb-l">${esc(b.label)}</span><span class="hb-t"><span class="hb-f" style="width:${w.toFixed(2)}%"></span></span>
<span class="hb-v">${int(b.value)}${b.note ? ` <small>${esc(b.note)}</small>` : ''}</span></div>`;
      })
      .join('') +
    '</div>'
  );
}

/** Вертикальні стовпчики по днях, два ряди стопкою (нові знизу). Легенда й підказки. */
function dayColumns(rows: Row[], href: (day: string) => string): string {
  if (!rows.length) return '<p class="empty">Даних ще немає</p>';
  const max = Math.max(1, ...rows.map((r) => n(r.sessions)));
  const cols = rows
    .map((r) => {
      const fresh = n(r.fresh);
      const other = Math.max(0, n(r.sessions) - fresh);
      const d = String(r.d);
      return `<a class="col" href="${esc(href(d))}" title="${esc(`${d}: ${int(n(r.sessions))} сесій, з них нових гравців ${int(fresh)} · відкрити цей день`)}">
<span class="col-v">${int(n(r.sessions))}</span>
<span class="col-s" style="height:${((other / max) * 100).toFixed(2)}%"></span>
<span class="col-n" style="height:${((fresh / max) * 100).toFixed(2)}%"></span>
<span class="col-d">${esc(d.slice(5))}</span></a>`;
    })
    .join('');
  return `<div class="legend"><span><i class="sw sw-n"></i>Сесії нових гравців</span><span><i class="sw sw-s"></i>Інші сесії</span></div>
<div class="cols">${cols}</div>`;
}

function tiles(items: Array<[string, string, string?]>): string {
  return (
    '<div class="tiles">' +
    items.map(([k, v, sub]) => `<div class="tile"><div class="tile-v">${esc(v)}</div><div class="tile-k">${esc(k)}</div>${sub ? `<div class="tile-s">${esc(sub)}</div>` : ''}</div>`).join('') +
    '</div>'
  );
}

const STYLE = `
:root{color-scheme:light;--bg:#f4f3ef;--surface:#fcfcfb;--ink:#0b0b0b;--ink2:#52514e;--muted:#6f6e69;--line:#e4e2dc;--grid:#ecebe6;
--s1:#2a78d6;--s1-soft:#a9c9f0;--accent:#1b6fb8}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){color-scheme:dark;--bg:#111110;--surface:#1a1a19;--ink:#f0efec;--ink2:#c3c2b7;
--muted:#9a998f;--line:#33322f;--grid:#262624;--s1:#3987e5;--s1-soft:#2c4a70;--accent:#6aa8f0}}
:root[data-theme="dark"]{color-scheme:dark;--bg:#111110;--surface:#1a1a19;--ink:#f0efec;--ink2:#c3c2b7;--muted:#9a998f;--line:#33322f;
--grid:#262624;--s1:#3987e5;--s1-soft:#2c4a70;--accent:#6aa8f0}
*{box-sizing:border-box}
body{margin:0;padding:16px;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1100px;margin:0 auto}h1{margin:0 0 12px;font-size:24px}
h2{margin:0 0 4px;font-size:18px}h3{margin:16px 0 6px;font-size:15px}
nav{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;margin:0 0 8px;color:var(--ink2)}
nav a,nav b{padding:3px 10px;border-radius:999px;border:1px solid var(--line);text-decoration:none;color:var(--ink2);font-size:13px}
nav b{background:var(--ink);color:var(--surface);border-color:var(--ink)}
section{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:16px;margin:16px 0}
.note,.empty{color:var(--muted);margin:2px 0 12px;font-size:13px}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin:16px 0}
.tile{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:12px 14px}
.tile-v{font-size:26px;font-weight:650;font-variant-numeric:tabular-nums}.tile-k{color:var(--ink2);font-size:13px}.tile-s{color:var(--muted);font-size:12px}
.hbars{display:grid;gap:6px}
.hb{display:grid;grid-template-columns:minmax(90px,220px) 1fr minmax(70px,auto);gap:10px;align-items:center;padding:2px 0}
.hb:hover .hb-f{filter:brightness(1.12)}.hb:hover .hb-l{color:var(--ink)}
.hb-l{color:var(--ink2);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hb-t{height:14px;background:var(--grid);border-radius:0 4px 4px 0}
.hb-f{display:block;height:100%;min-width:2px;background:var(--s1);border-radius:0 4px 4px 0}
.hb-v{font-variant-numeric:tabular-nums;font-size:13px;white-space:nowrap}.hb-v small{color:var(--muted)}
.legend{display:flex;gap:16px;font-size:13px;color:var(--ink2);margin:4px 0 8px}
.sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}
.sw-n,.col-n{background:var(--s1)}.sw-s,.col-s{background:var(--s1-soft)}
.cols{display:flex;align-items:stretch;gap:2px;height:200px;overflow-x:auto;padding-top:18px;border-bottom:1px solid var(--line)}
.col{position:relative;flex:1 0 18px;max-width:48px;display:flex;flex-direction:column;justify-content:flex-end;padding-bottom:18px}
.col:hover .col-n,.col:hover .col-s{filter:brightness(1.12)}a.col{text-decoration:none}
.col-s{display:block;border-radius:4px 4px 0 0;margin-bottom:2px}.col-n{display:block}
.col-s[style*="height:0.00%"]{margin:0}.col-s[style*="height:0.00%"]+.col-n{border-radius:4px 4px 0 0}
.col-v{position:absolute;top:-16px;left:0;right:0;text-align:center;font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
.col-d{position:absolute;bottom:0;left:0;right:0;text-align:center;font-size:11px;color:var(--muted)}
details{margin-top:10px}summary{cursor:pointer;color:var(--accent);font-size:13px}
.wrap{overflow-x:auto;margin-top:8px}table{border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}
th,td{border-bottom:1px solid var(--line);padding:5px 10px;text-align:right;white-space:nowrap}
th:first-child,td:first-child{text-align:left}th{color:var(--ink2);font-weight:600}
@media (max-width:600px){body{padding:12px}.hb{grid-template-columns:minmax(70px,120px) 1fr auto}.tile-v{font-size:22px}}
`;

// ---------- звіт ----------

export async function report(req: Request, env: ReportEnv): Promise<Response> {
  if (!env.REPORT_PASSWORD) return new Response(null, { status: 404 });
  if (!authorized(req, env.REPORT_PASSWORD)) {
    return new Response('Потрібен пароль', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="clean-the-ocean"' } });
  }
  const url = new URL(req.url);
  const days = Math.min(90, Math.max(1, Math.floor(Number(url.searchParams.get('days')) || 7)));
  const vRaw = url.searchParams.get('v') ?? '';
  const ver = /^[\w.-]{1,40}$/.test(vRaw) ? vRaw : '';
  // Один календарний день (UTC) замість періоду: ?day=2026-12-07
  const dRaw = url.searchParams.get('day') ?? '';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(dRaw) && !Number.isNaN(Date.parse(dRaw)) ? dRaw : '';
  const pRaw = url.searchParams.get('p') ?? '';
  const plat = /^[a-z]{1,20}$/.test(pRaw) ? pRaw : '';
  // Пристрій: ?d=pc | phone. m пише worker з 8.12.2026; раніше пристрій знали лише старт і ready (touch)
  const dev = ({ pc: 'pc', phone: 'phone' } as Record<string, string>)[url.searchParams.get('d') ?? ''] ?? '';
  const from = day ? Date.parse(day) : Date.now() - days * 86_400_000;
  const to = day ? from + 86_400_000 : Date.now() + 60_000;

  /** Фільтр періоду, збірки, платформи й пристрою. ?1–?2 — час [від, до), ?3 — збірка, ?4 — платформа, ?5 — пристрій (1 телефон, 0 ПК; '' — усі). */
  const W = () =>
    `ts >= ?1 AND ts < ?2 AND (?3 = '' OR ver = ?3) AND (?4 = '' OR plat = ?4)` +
    ` AND (?5 = '' OR ${DEV} = ?5)`;
  const args = [from, to, ver, plat, dev ? (dev === 'phone' ? 1 : 0) : ''];
  /** Посилання на цей звіт зі зміненими параметрами. */
  const href = (o: { days?: number; day?: string; v?: string; p?: string; d?: string }) => {
    const s = new URLSearchParams();
    const d = o.day ?? day;
    if (d) s.set('day', d);
    else s.set('days', String(o.days ?? days));
    if (o.v ?? ver) s.set('v', o.v ?? ver);
    if (o.p ?? plat) s.set('p', o.p ?? plat);
    if (o.d ?? dev) s.set('d', o.d ?? dev);
    return '?' + s.toString();
  };
  const q = (sql: string, a: unknown[] = args) =>
    env.DB.prepare(sql.replace(/\s+/g, ' '))
      .bind(...a)
      .all()
      .then((r) => r.results);
  /**
   * Медіани: vals — пари [ключ, значення] (SQL-вирази над ev, ver, gt, data); для кожного ключа окремо на кожному
   * пристрої (m: 0 ПК, 1 сенсорний) і всі разом (m = -1).
   */
  const medians = (where: string, vals: Array<[string, string]>) =>
    q(`WITH s AS (SELECT ${DEV} AS m, ev, ver, gt, data FROM events WHERE ${W()} AND ${where}),
       a AS (${vals.map(([k, v]) => `SELECT ${k} AS k, m, ${v} AS v FROM s`).join(' UNION ALL ')}),
       b AS (SELECT k, m, v FROM a WHERE v IS NOT NULL UNION ALL SELECT k, -1, v FROM a WHERE v IS NOT NULL),
       r AS (SELECT k, m, v, ROW_NUMBER() OVER (PARTITION BY k, m ORDER BY v) AS i, COUNT(*) OVER (PARTITION BY k, m) AS c FROM b)
       SELECT k, m, v FROM r WHERE i = c / 2 + 1`);

  let body: string;
  try {
    const [sum, dur, med, gt, daily, play, fun, tut, exits, seas, buys, ads, load, probs, countries, all, versions,
      loadMed, gtMed, freshDev, bootDev, fmCnt, fmMed, fmPickB, ticks, tickTut, exitFm, vers, verMed] = await Promise.all([
      q(`SELECT SUM(ev = 'start') AS sessions, SUM(ev = 'start' AND json_extract(data, '$.new') = 1) AS fresh
           FROM events WHERE ${W()}`),
      // Тривалість сесії — з exit (секунди від відкриття сторінки до моменту, коли вкладку сховали чи закрили)
      q(`SELECT CASE WHEN d < 60 THEN 0 WHEN d < 300 THEN 1 WHEN d < 900 THEN 2 WHEN d < 1800 THEN 3 WHEN d < 3600 THEN 4 ELSE 5 END AS b,
           COUNT(*) AS n FROM (SELECT json_extract(data, '$.sec') AS d FROM events WHERE ${W()} AND ev = 'exit') GROUP BY b`),
      q(`WITH s AS (SELECT json_extract(data, '$.sec') AS d FROM events WHERE ${W()} AND ev = 'exit')
         SELECT d FROM s ORDER BY d LIMIT 1 OFFSET (SELECT COUNT(*) / 2 FROM s)`),
      q(`SELECT AVG(gt) AS avg, COUNT(*) AS n FROM events WHERE ${W()} AND ev = 'exit' AND gt IS NOT NULL`),
      q(`SELECT date(ts / 1000, 'unixepoch') AS d, SUM(ev = 'start') AS sessions,
           SUM(ev = 'start' AND ${J('new')} = 1) AS fresh, SUM(ev = 'start' AND ${J('new')} = 1 AND ${J('touch')} = 1) AS fresh_touch,
           ${DAY_STEPS.map(([, c], i) => `SUM(${c}) AS k${i}`).join(', ')}
         FROM events WHERE ${W()} GROUP BY d ORDER BY d`),
      // Час гри нового гравця — оцінка: id гравця немає, тож беремо найбільший S.time (gt) у кожній парі «день + країна»
      // і ділимо суму на кількість нових гравців. Точно, коли в країні за день один новий гравець; інакше — нижня межа.
      q(`SELECT d, SUM(m) AS gt, SUM(np) AS np FROM (
           SELECT date(ts / 1000, 'unixepoch') AS d, country, MAX(gt) AS m, SUM(ev = 'start' AND ${J('new')} = 1) AS np
           FROM events WHERE ${W()} GROUP BY d, country) WHERE np > 0 GROUP BY d`),
      q(`SELECT ${FUNNEL.map(([, c], i) => `SUM(${c}) AS s${i}`).join(', ')} FROM events WHERE ${W()}`),
      q(`SELECT json_extract(data, '$.step') AS step, COUNT(*) AS n FROM events WHERE ${W()} AND ev = 'tut' GROUP BY step`),
      q(`SELECT json_extract(data, '$.last') AS last, region, COUNT(*) AS n FROM events WHERE ${W()} AND ev = 'exit'
         GROUP BY last, region ORDER BY n DESC LIMIT 15`),
      q(`SELECT region, SUM(ev IN ('start', 'travel_ready')) AS visits, SUM(ev = 'deliver') AS delivers,
           SUM(ev = 'buy') AS buys, SUM(ev = 'faint') AS faints, SUM(ev = 'win') AS wins
         FROM events WHERE ${W()} AND region IS NOT NULL GROUP BY region`),
      q(`SELECT json_extract(data, '$.item') AS item, COUNT(*) AS n, SUM(json_extract(data, '$.ad')) AS ad,
           AVG(json_extract(data, '$.cost')) AS cost, AVG(gt) AS gt FROM events WHERE ${W()} AND ev = 'buy' GROUP BY item ORDER BY n DESC`),
      q(`SELECT json_extract(data, '$.type') AS type, json_extract(data, '$.place') AS place, COUNT(*) AS n,
           SUM(json_extract(data, '$.ok')) AS ok FROM events WHERE ${W()} AND ev = 'ad' GROUP BY type, place ORDER BY n DESC`),
      q(`SELECT CASE WHEN json_extract(data, '$.touch') = 1 THEN 'телефон' ELSE 'ПК' END AS dev,
           CASE WHEN ms < 3000 THEN 0 WHEN ms < 6000 THEN 1 WHEN ms < 10000 THEN 2 WHEN ms < 20000 THEN 3 ELSE 4 END AS b,
           COUNT(*) AS n, AVG(ms) AS avg
         FROM (SELECT data, json_extract(data, '$.ms') AS ms FROM events WHERE ${W()} AND ev = 'ready') GROUP BY dev, b`),
      q(`SELECT ev, COUNT(*) AS n FROM events WHERE ${W()} AND ev IN ('boot_fail', 'gl_lost', 'faint', 'reset') GROUP BY ev`),
      q(`SELECT country, COUNT(*) AS sessions FROM events WHERE ${W()} AND ev = 'start' GROUP BY country ORDER BY sessions DESC LIMIT 15`),
      q(`SELECT ev, COUNT(*) AS n FROM events WHERE ${W()} GROUP BY ev ORDER BY n DESC`),
      q(`SELECT ver, COUNT(*) AS n, MAX(ts) AS last FROM events WHERE ts > ?1 AND ev = 'start'
           GROUP BY ver ORDER BY last DESC LIMIT 8`, [Date.now() - 90 * 86_400_000]),
      // --- медіани: середнє роздувають кілька довгих гравців і вкладки, що вантажились у фоні ---
      medians(`ev = 'ready'`, ['ms', 'js', 'sdk', 'lang', 'model'].map((k) => [`'${k}'`, J(k)])),
      medians(`ev = 'exit'`, [[`'gt'`, 'gt']]),
      // --- перша хвилина (src/firstmin.ts; з 8.12) ---
      // Нові гравці лише тих збірок, що вже пишуть fm_* — інакше старі збірки занижують частки
      q(`SELECT ${DEV} AS m, COUNT(*) AS n FROM events WHERE ${W()} AND ev = 'start' AND ${J('new')} = 1
           AND ver IN (SELECT DISTINCT ver FROM events WHERE ${W()} AND ev GLOB 'fm_*') GROUP BY m`),
      q(`SELECT ev, ${DEV} AS m, COUNT(*) AS n FROM events WHERE ${W()} AND ev IN ('boot', 'ready') GROUP BY ev, m`),
      q(`SELECT ev, ${DEV} AS m, ${J('how')} AS how, COUNT(*) AS n FROM events
           WHERE ${W()} AND ev GLOB 'fm_*' AND ev != 'fm_tick' GROUP BY ev, m, how`),
      medians(`ev GLOB 'fm_*' AND ev != 'fm_tick'`, [['ev', J('t')]]),
      q(`SELECT ${DEV} AS m, ${fmBucket(J('t'))} AS b, COUNT(*) AS n FROM events WHERE ${W()} AND ev = 'fm_pick' GROUP BY m, b`),
      q(`SELECT ${DEV} AS m, ${J('t')} AS t, COUNT(*) AS n, AVG(${J('picked')}) AS picked, SUM(${J('picked')} = 0) AS none,
           SUM(${J('idle')} >= 10) AS afk, AVG(${J('fps')}) AS fps, SUM(${J('fps')} < 30) AS slow
         FROM events WHERE ${W()} AND ev = 'fm_tick' GROUP BY m, t`),
      q(`SELECT ${DEV} AS m, ${J('t')} AS t, ${J('tut')} AS tut, COUNT(*) AS n FROM events WHERE ${W()} AND ev = 'fm_tick' GROUP BY m, t, tut`),
      q(`SELECT m, b, COUNT(*) AS n, SUM(picked = 0) AS none, SUM(idle >= 10) AS afk FROM (
           SELECT ${DEV} AS m, ${fmBucket(J('ft'))} AS b, ${J('picked')} AS picked, ${J('idle')} AS idle
           FROM events WHERE ${W()} AND ev = 'exit' AND ${J('ft')} IS NOT NULL) GROUP BY m, b`),
      // --- порівняння збірок ---
      q(`SELECT ver, MAX(ts) AS last, SUM(ev = 'boot') AS boot, SUM(ev = 'ready') AS ready, SUM(ev = 'start' AND ${J('new')} = 1) AS fresh,
           SUM(ev GLOB 'fm_*') AS fm, SUM(ev = 'fm_pick') AS pick, SUM(ev = 'fm_tick' AND ${J('t')} = 60) AS m1,
           SUM(ev = 'exit' AND ${J('ft')} < 60) AS q1, SUM(${FUNNEL[4][1]}) AS del
         FROM events WHERE ${W()} GROUP BY ver ORDER BY last DESC LIMIT 10`),
      medians(`ev = 'fm_pick'`, [['ver', J('t')]]),
    ]);

    /** Медіана з medians(): ключ k на пристрої m (-1 — усі разом); null — даних немає. */
    const medOf = (rows: Row[], k: string, m = -1): number | null => {
      const r = rows.find((r) => String(r.k) === k && r.m !== null && Number(r.m) === m);
      return r ? n(r.v) : null;
    };
    /** Сума n у рядках пристрою m (і умови f). */
    const devSum = (rows: Row[], m: number, f: (r: Row) => boolean = () => true) =>
      rows.filter((r) => r.m !== null && Number(r.m) === m && f(r)).reduce((a, r) => a + n(r.n), 0);
    const secs = (v: number | null): string => (v === null ? '—' : v < 10 ? `${v.toFixed(1)} с` : mins(v));
    const loadSec = (v: number | null): string => (v === null ? '—' : `${(v / 1000).toFixed(1)} с`);

    // --- плитки ---
    const S = sum[0] ?? {};
    const sessions = n(S.sessions);
    const fresh = n(S.fresh);
    const loadAll = load.reduce((a, r) => a + n(r.n), 0);
    const loadAvg = loadAll ? load.reduce((a, r) => a + n(r.avg) * n(r.n), 0) / loadAll : 0;
    const head = tiles([
      ['Сесій', int(sessions), `нових гравців: ${int(fresh)}`],
      ['Медіана сесії', med[0] ? mins(n(med[0].d)) : '—'],
      ['Час гри при виході', medOf(gtMed, 'gt') !== null ? mins(medOf(gtMed, 'gt')!) : '—', gt[0]?.n ? `загальний, медіана · середнє ${mins(n(gt[0].avg))}` : 'загальний, медіана'],
      ['Завантаження', loadSec(medOf(loadMed, 'ms')), `до першого кадру, медіана` + (loadAll ? ` · середнє ${(loadAvg / 1000).toFixed(1)} с` : '')],
    ]);

    // --- по днях ---
    const playMap = new Map(play.map((r) => [String(r.d), n(r.np) ? n(r.gt) / n(r.np) : 0]));
    const dayRows: Cell[][] = daily.map((r) => {
      const d = String(r.d);
      const fresh = n(r.fresh);
      const touch = n(r.fresh_touch);
      return [
        d === day ? d : { html: `<a href="${esc(href({ day: d }))}">${esc(d)}</a>` },
        int(n(r.sessions)),
        int(fresh),
        `${int(fresh - touch)} / ${int(touch)}`,
        ...DAY_STEPS.map((_, i) => `${int(n(r[`k${i}`]))} · ${pct(n(r[`k${i}`]), fresh)}`),
        playMap.get(d) ? mins(playMap.get(d)!) : '—',
      ];
    });
    const dailyHtml =
      '<section><h2>По днях (UTC)</h2><p class="note">Сесія — одне відкриття гри. Новий гравець — ще не мав збереження. ' +
      'Натисни на день (стовпчик чи дату в таблиці), щоб побачити весь звіт лише за нього. День — за UTC (у Києві з 02:00 до 02:00).</p>' +
      dayColumns(daily, (d) => href({ day: d })) +
      table(
        ['День', 'Сесій', 'Нових', 'Нових: ПК / телефон', ...DAY_STEPS.map(([k]) => k), 'Час гри нового'],
        dayRows,
        'Кроки — скільки разів уперше дійшли до кроку й частка від нових гравців того дня. ' +
          '«Час гри нового» — оцінка (нижня межа) середнього загального часу гри (без пауз), бо id гравця немає.',
      ) +
      '</section>';

    // --- воронка ---
    const F = fun[0] ?? {};
    const steps = FUNNEL.map(([label], i) => ({ label, value: n(F[`s${i}`]) }));
    const start = steps[0].value;
    const funBars = steps.map((s, i) => ({
      ...s,
      note: i ? `${pct(s.value, start)} · від попер. ${pct(s.value, steps[i - 1].value)}` : '',
    }));
    const funnelHtml =
      '<section><h2>Воронка нових гравців</h2><p class="note">Скільки разів за період гравці вперше дійшли до кожного кроку (за збереженням гри). Id гравця немає: хто кинув до кроку й повернувся, на ранніх кроках рахується знову.</p>' +
      hbars(funBars) +
      details(table(['Крок', 'Разів', 'Від старту', 'Від попереднього'], steps.map((s, i) => [s.label, int(s.value), pct(s.value, start), i ? pct(s.value, steps[i - 1].value) : '—']))) +
      '</section>';

    // --- туторіал ---
    const tutMap = new Map(tut.map((r) => [String(r.step), n(r.n)]));
    const tutOrder = [...TUT.filter((k) => tutMap.has(k)), ...[...tutMap.keys()].filter((k) => !TUT.includes(k))];
    const tutHtml =
      '<section><h2>Туторіал</h2><p class="note">Скільки разів пройдено кожну підказку (у порядку гри; кожна — раз на гравця). Різкий спад — місце, де гравці застрягають або кидають.</p>' +
      hbars(tutOrder.map((k) => ({ label: k, value: tutMap.get(k)!, note: pct(tutMap.get(k)!, start) })), start || undefined) +
      '</section>';

    // --- тривалість сесій ---
    const durLabels = ['< 1 хв', '1–5 хв', '5–15 хв', '15–30 хв', '30–60 хв', '60+ хв'];
    const durMap = new Map(dur.map((r) => [n(r.b), n(r.n)]));
    const durTotal = [...durMap.values()].reduce((a, b) => a + b, 0);
    const durHtml =
      '<section><h2>Тривалість сесії</h2><p class="note">Від відкриття гри до моменту, коли вкладку сховали чи закрили (подія exit; якщо гравець повертався, сесія рахується кілька разів).</p>' +
      hbars(durLabels.map((label, i) => ({ label, value: durMap.get(i) ?? 0, note: pct(durMap.get(i) ?? 0, durTotal) }))) +
      '</section>';

    // --- де закінчують ---
    const exitTotal = exits.reduce((a, r) => a + n(r.n), 0);
    const exitHtml =
      '<section><h2>Остання подія сесії</h2><p class="note">Що гравець зробив останнім перед тим, як сховати чи закрити гру. «start» чи «ready» — пішов, не почавши грати.</p>' +
      hbars(exits.map((r) => ({ label: `${r.last ?? '—'} · ${SEA.get(String(r.region)) ?? r.region ?? '—'}`, value: n(r.n), note: pct(n(r.n), exitTotal) }))) +
      '</section>';

    // --- моря ---
    const seaMap = new Map(seas.map((r) => [String(r.region), r]));
    const seaRows = SEAS.filter(([id]) => seaMap.has(id)).map(([id, name]) => ({ name, r: seaMap.get(id)! }));
    const seasHtml =
      '<section><h2>Моря</h2><p class="note">Скільки разів гру відкривали в кожному морі або припливали в нього за період.</p>' +
      hbars(seaRows.map(({ name, r }) => ({ label: name, value: n(r.visits) }))) +
      details(
        table(
          ['Море', 'Відвідувань', 'Здач', 'Покупок', 'Непритомностей', 'Очищено повністю'],
          seaRows.map(({ name, r }) => [name, int(n(r.visits)), int(n(r.delivers)), int(n(r.buys)), int(n(r.faints)), int(n(r.wins))]),
        ),
      ) +
      '</section>';

    // --- покупки й реклама ---
    const buysHtml =
      '<section><h2>Покупки</h2>' +
      hbars(buys.map((r) => ({ label: String(r.item), value: n(r.n), note: n(r.ad) ? `за рекламу: ${int(n(r.ad))}` : '' }))) +
      details(
        table(
          ['Що', 'Разів', 'За рекламу', 'Сер. ціна', 'Сер. час гри'],
          buys.map((r) => [String(r.item), int(n(r.n)), int(n(r.ad)), int(n(r.cost)), mins(n(r.gt))]),
        ),
      ) +
      '</section>';
    const adsHtml =
      '<section><h2>Реклама</h2><p class="note">Досмотрено — реклама завершилась успішно (для rewarded — гравець отримав нагороду).</p>' +
      hbars(ads.map((r) => ({ label: `${r.type} · ${r.place}`, value: n(r.n), note: `досмотрено ${pct(n(r.ok), n(r.n))}` }))) +
      '</section>';

    // --- завантаження ---
    const loadLabels = ['< 3 с', '3–6 с', '6–10 с', '10–20 с', '20+ с'];
    const loadHtml =
      '<section><h2>Завантаження до першого кадру</h2>' +
      ['ПК', 'телефон']
        .map((dev) => {
          const rows = load.filter((r) => r.dev === dev);
          const total = rows.reduce((a, r) => a + n(r.n), 0);
          if (!total) return '';
          const avg = rows.reduce((a, r) => a + n(r.avg) * n(r.n), 0) / total;
          const by = new Map(rows.map((r) => [n(r.b), n(r.n)]));
          const m = dev === 'ПК' ? 0 : 1;
          return `<h3>${dev} · медіана ${loadSec(medOf(loadMed, 'ms', m))} · середнє ${(avg / 1000).toFixed(1)} с</h3>` + hbars(loadLabels.map((label, i) => ({ label, value: by.get(i) ?? 0, note: pct(by.get(i) ?? 0, total) })));
        })
        .join('') +
      (load.length ? '' : '<p class="empty">Даних ще немає</p>') +
      (medOf(loadMed, 'sdk') !== null
        ? '<h3>Етапи (медіана)</h3>' +
          table(
            ['Етап', ...DEVS.map(([, d]) => d)],
            ([['js', 'Бандл гри запустився (від відкриття)'], ['sdk', 'Чекали SDK'], ['lang', 'Мова'], ['model', 'Моделі'], ['ms', 'Усього до першого кадру']] as Array<[string, string]>).map(
              ([k, label]) => [label, ...DEVS.map(([m]) => loadSec(medOf(loadMed, k, m)))],
            ),
            'Етапи пишуться з 8.12. Мова й моделі вантажаться паралельно після SDK, тож не сумуються.',
          )
        : '') +
      '</section>';

    // --- решта ---
    const probNames: Record<string, string> = { boot_fail: 'Гра не завантажилась', gl_lost: 'Втрачено WebGL', faint: 'Непритомність', reset: 'Почали заново' };
    const miscHtml =
      '<section><h2>Проблеми й скидання</h2><p class="note">Помилки коду — у Sentry.</p>' +
      table(['Подія', 'Разів'], probs.map((r) => [probNames[String(r.ev)] ?? String(r.ev), int(n(r.n))])) +
      '</section><section><h2>Країни</h2><p class="note">Сесій за країною (визначає Cloudflare; IP не зберігаємо).</p>' +
      hbars(countries.map((r) => ({ label: String(r.country ?? '—'), value: n(r.sessions), note: pct(n(r.sessions), sessions) }))) +
      '</section><section><h2>Усі події</h2>' +
      table(['Подія', 'Разів'], all.map((r) => [String(r.ev), int(n(r.n))])) +
      '</section>';

    // --- перша хвилина ---
    const freshBy = DEVS.map(([m]) => devSum(freshDev, m));
    const fmTiles = tiles(
      DEVS.flatMap(([m, d], i): Array<[string, string, string?]> => {
        const boot = devSum(bootDev, m, (r) => r.ev === 'boot');
        const ready = devSum(bootDev, m, (r) => r.ev === 'ready');
        const m1 = devSum(ticks, m, (r) => n(r.t) === 60);
        const pick = devSum(fmCnt, m, (r) => r.ev === 'fm_pick');
        return [
          [`${d}: відкрили → перший кадр`, boot ? pct(ready, boot) : '—', boot ? `${int(boot)} → ${int(ready)}` : 'boot пишеться з 8.12'],
          [`${d}: грали ≥ 1 хв`, pct(m1, freshBy[i]), `${int(m1)} з ${int(freshBy[i])} нових`],
          [`${d}: до першого підбору`, secs(medOf(fmMed, 'fm_pick', m)), `медіана · підібрали ${int(pick)} (${pct(pick, freshBy[i])})`],
        ];
      }),
    );
    const hows = (ev: string): string =>
      DEVS.map(([m, d]) => {
        const list = fmCnt.filter((r) => r.ev === ev && r.how !== null && r.m !== null && Number(r.m) === m).sort((a, b) => n(b.n) - n(a.n));
        return list.length ? `${d}: ${list.map((r) => `${r.how} ${int(n(r.n))}`).join(', ')}` : '';
      })
        .filter(Boolean)
        .join(' · ') || '—';
    const fmSteps = table(
      ['Що зробили вперше', ...DEVS.map(([, d]) => `${d}: разів · від нових · медіана t`), 'Як'],
      FM.map(([ev, label]) => [
        label,
        ...DEVS.map(([m], i) => {
          const c = devSum(fmCnt, m, (r) => r.ev === ev);
          return c ? `${int(c)} · ${pct(c, freshBy[i])} · ${secs(medOf(fmMed, ev, m))}` : '—';
        }),
        hows(ev),
      ]),
      't — секунди від першого кадру. Як: move — keys / stick, look — mouse (права кнопка) / lock (захоплений курсор) / touch / keys (Q, R), ' +
        'click — near / far, pick — click / key / goto / net, скасування — keys / stuck (уперлись у камінь).',
    );
    const fmLabels = FM_EDGES.map((e, i) => `${i ? FM_EDGES[i - 1] : 0}–${e} с`).concat(`${FM_EDGES[FM_EDGES.length - 1]}+ с`);
    const fmLine = table(
      ['Інтервал', ...DEVS.flatMap(([, d]) => [`${d}: грають на кінець`, `${d}: вийшли`, `${d}: підібрали`])],
      fmLabels.map((label, b) => [
        label,
        ...DEVS.flatMap(([m], i) => {
          const alive = b < FM_EDGES.length ? devSum(ticks, m, (r) => n(r.t) === FM_EDGES[b]) : null;
          const ex = exitFm.find((r) => r.m !== null && Number(r.m) === m && n(r.b) === b);
          const picked = devSum(fmPickB, m, (r) => n(r.b) <= b);
          return [
            alive === null ? '—' : `${int(alive)} · ${pct(alive, freshBy[i])}`,
            ex ? `${int(n(ex.n))} · без сміття ${int(n(ex.none))} · AFK ${int(n(ex.afk))}` : '0',
            `${int(picked)} · ${pct(picked, freshBy[i])}`,
          ];
        }),
      ]),
      'Грають — дійшли до зрізу на кінці інтервалу (вкладка відкрита). Вийшли — перший вихід нового гравця (сховав чи закрив вкладку) ' +
        'на цьому інтервалі; «без сміття» — не підняв жодного, AFK — 10+ с без вводу. Підібрали — наростаючим підсумком.',
    );
    const fmTicks = DEVS.map(([m, d]) => {
      const rows = ticks.filter((r) => r.m !== null && Number(r.m) === m).sort((a, b) => n(a.t) - n(b.t));
      if (!rows.length) return '';
      return (
        `<h3>Зрізи · ${d}</h3>` +
        table(
          ['t', 'Грають', 'Сер. підібрано', 'Нічого не підібрали', 'AFK ≥ 10 с', 'Сер. FPS', 'FPS < 30', 'Підказка на екрані'],
          rows.map((r) => {
            const tuts = tickTut
              .filter((x) => x.m !== null && Number(x.m) === m && n(x.t) === n(r.t))
              .sort((a, b) => n(b.n) - n(a.n))
              .slice(0, 3)
              .map((x) => `${x.tut ?? 'немає'} ${int(n(x.n))}`)
              .join(', ');
            return [`${n(r.t)} с`, int(n(r.n)), n(r.picked).toFixed(1), `${int(n(r.none))} · ${pct(n(r.none), n(r.n))}`,
              `${int(n(r.afk))} · ${pct(n(r.afk), n(r.n))}`, int(n(r.fps)), `${int(n(r.slow))} · ${pct(n(r.slow), n(r.n))}`, tuts || '—'];
          }),
        )
      );
    }).join('');
    const fmHtml =
      '<section><h2>Перша хвилина нового гравця</h2><p class="note">Лише перша сесія нового гравця (ще без збереження), збірки з 8.12. ' +
      'Частки — від нових гравців на пристрої за період (лише збірок, що вже пишуть ці події). «Відкрили» — подія boot з index.html, ще до SDK і гри (усі гравці, не лише нові).</p>' +
      fmTiles +
      (fmCnt.length || ticks.length ? fmSteps + '<h3>Шкала 0–120 с</h3>' + fmLine + fmTicks : '<p class="empty">Даних ще немає</p>') +
      '</section>';

    // --- збірки ---
    const verHtml =
      '<section><h2>Збірки</h2><p class="note">Як змінюється перша хвилина від збірки до збірки (найновіші — вгорі). ' +
      'Збірки до 8.12 не мають подій першої хвилини — там «—».</p>' +
      table(
        ['Збірка', 'Відкрили', 'Перший кадр', 'Нових', 'Підібрали', 'Медіана до підбору', 'Грали ≥ 1 хв', 'Вийшли < 1 хв', 'Перша здача'],
        vers.map((r) => {
          const v = String(r.ver ?? '');
          const fresh = n(r.fresh);
          const fm = n(r.fm) > 0;
          return [
            v === ver ? v || '—' : { html: `<a href="${esc(href({ v }))}">${esc(v || '—')}</a>` },
            n(r.boot) ? int(n(r.boot)) : '—',
            n(r.boot) ? `${int(n(r.ready))} · ${pct(n(r.ready), n(r.boot))}` : int(n(r.ready)),
            int(fresh),
            fm ? `${int(n(r.pick))} · ${pct(n(r.pick), fresh)}` : '—',
            fm ? secs(medOf(verMed, v)) : '—',
            fm ? `${int(n(r.m1))} · ${pct(n(r.m1), fresh)}` : '—',
            fm ? `${int(n(r.q1))} · ${pct(n(r.q1), fresh)}` : '—',
            `${int(n(r.del))} · ${pct(n(r.del), fresh)}`,
          ];
        }),
      ) +
      '</section>';

    // --- навігація ---
    const link = (on: boolean, to: string, label: string) => (on ? `<b>${esc(label)}</b>` : `<a href="${esc(to)}">${esc(label)}</a>`);
    // Останні 7 календарних днів (UTC), найновіший — першим
    const lastDays = Array.from({ length: 7 }, (_, i) => new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10));
    const plats: Array<[string, string]> = [['', 'усі'], ['crazygames', 'CrazyGames'], ['web', 'сайт']];
    const nav =
      `<nav>Період: ${[1, 7, 30, 90].map((d) => link(!day && d === days, href({ days: d, day: '' }), `${d} дн.`)).join('')}</nav>` +
      `<nav>День: ${lastDays.map((d, i) => link(d === day, href({ day: d }), i === 0 ? 'сьогодні' : i === 1 ? 'вчора' : d.slice(5))).join('')}</nav>` +
      `<nav>Платформа: ${plats.map(([p, label]) => link(p === plat, href({ p }), label)).join('')}</nav>` +
      `<nav>Пристрій: ${([['', 'усі'], ['pc', 'ПК'], ['phone', 'телефон']] as Array<[string, string]>).map(([d, label]) => link(d === dev, href({ d }), label)).join('')}</nav>` +
      `<nav>Збірка: ${link(!ver, href({ v: '' }), 'усі')}${versions.map((r) => link(String(r.ver) === ver, href({ v: String(r.ver) }), `${r.ver} (${int(n(r.n))})`)).join('')}</nav>` +
      (day ? `<p class="note">Показано лише ${esc(day)} (UTC).</p>` : '') +
      (dev && from < Date.UTC(2026, 11, 9) ? `<p class="note">До 8.12 пристрій записаний лише для старту гри, тож кроки воронки за ті дні з фільтром пристрою — нулі.</p>` : '');

    body = nav + head + fmHtml + verHtml + dailyHtml + funnelHtml + tutHtml + durHtml + exitHtml + seasHtml + buysHtml + adsHtml + loadHtml + miscHtml;
  } catch (e) {
    body = `<p>Не вдалося отримати дані: ${esc(e instanceof Error ? e.message : e)}</p>`;
  }
  const html = `<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Clean the Ocean · аналітика</title><style>${STYLE}</style></head>
<body><main><h1>Clean the Ocean · аналітика</h1>${body}</main></body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
