// Звіт з аналітики (D1 на Cloudflare): npm run stats [-- --days 7] [-- --local]
// Таблиця events — див. worker/schema.sql.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WRANGLER = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));

const args = process.argv.slice(2);
const local = args.includes('--local');
const di = args.indexOf('--days');
const days = di >= 0 ? Number(args[di + 1]) || 7 : 7;
const since = `(strftime('%s','now') - ${days} * 86400) * 1000`;

function q(sql) {
  // Напряму через node — без shell, щоб лапки в SQL дійшли як є (і на Windows)
  const out = execFileSync(
    process.execPath,
    [WRANGLER, 'd1', 'execute', 'clean-the-ocean', local ? '--local' : '--remote', '--json', '--command', sql],
    { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  return JSON.parse(out)[0].results;
}

/**
 * Кроки воронки: подія, що буває в гравця один раз (за збереженням гри). Id гравця немає (як у Sky Post),
 * тож рахуємо події; хто кинув до кроку й повернувся, на ранніх кроках рахується знову.
 */
const J = (k) => `json_extract(data, '$.${k}')`;
const FUNNEL = [
  ['1 перший старт', `ev = 'start' AND ${J('new')} = 1`],
  ['2 перше пірнання', `ev = 'dive' AND ${J('first')} = 1`],
  ['3 перша здача', `ev = 'deliver' AND ${J('total')} = ${J('n')}`],
  ['4 перша покупка', `ev = 'buy' AND ${J('first')} = 1`],
  ['5 зона 25%', `ev = 'milestone' AND region = 'bay' AND ${J('zone')} = 0 AND ${J('pct')} = 25`],
  ['6 Риф', `ev = 'travel' AND ${J('to')} = 'reef' AND ${J('first')} = 1`],
  ['7 Ліс', `ev = 'travel' AND ${J('to')} = 'kelp' AND ${J('first')} = 1`],
  ['8 Гавань', `ev = 'travel' AND ${J('to')} = 'harbor' AND ${J('first')} = 1`],
  ['9 Западина', `ev = 'travel' AND ${J('to')} = 'trench' AND ${J('first')} = 1`],
  ['10 кит врятований', `ev = 'rescue' AND ${J('animal')} = 'whale'`],
];

/** Пристрій події: 0 — ПК, 1 — сенсорний (m з 8.12; раніше — touch зі start / ready). */
const DEV = `COALESCE(${J('m')}, ${J('touch')})`;
/** Інтервал першої хвилини для секунди x (від першого кадру). */
const EDGES = [15, 30, 45, 60, 90, 120];
const bucket = (x) =>
  `CASE ${EDGES.map((e, i) => `WHEN ${x} < ${e} THEN '${i + 1}) ${i ? EDGES[i - 1] : 0}–${e} с'`).join(' ')} ELSE '7) 120+ с' END`;

const reports = [
  [
    'Відкрили сторінку (boot) → перший кадр (ready); m: 0 — ПК, 1 — сенсорний',
    `SELECT ${DEV} AS m, SUM(ev = 'boot') AS boot, SUM(ev = 'ready') AS ready
     FROM events WHERE ev IN ('boot', 'ready') AND ts > ${since} GROUP BY m ORDER BY m`,
  ],
  [
    'Перша хвилина нового гравця: що зробили вперше (t — секунди від першого кадру, медіана)',
    `WITH s AS (SELECT ev, ${DEV} AS m, ${J('t')} AS t FROM events WHERE ev GLOB 'fm_*' AND ev != 'fm_tick' AND ts > ${since}),
       r AS (SELECT ev, m, t, ROW_NUMBER() OVER (PARTITION BY ev, m ORDER BY t) AS i, COUNT(*) OVER (PARTITION BY ev, m) AS n FROM s)
     SELECT ev, m, n AS times, t AS median_t FROM r WHERE i = n / 2 + 1 ORDER BY m, median_t`,
  ],
  [
    'Перша хвилина: як (move — keys / stick, look — mouse / lock / touch / keys, pick — click / key / goto / net)',
    `SELECT ev, ${DEV} AS m, ${J('how')} AS how, COUNT(*) AS n FROM events
     WHERE ev GLOB 'fm_*' AND ${J('how')} IS NOT NULL AND ts > ${since} GROUP BY ev, m, how ORDER BY ev, m, n DESC`,
  ],
  [
    'Перша хвилина: зрізи (скільки ще грають на t с і що з ними)',
    `SELECT ${DEV} AS m, ${J('t')} AS t, COUNT(*) AS playing, ROUND(AVG(${J('picked')}), 1) AS avg_picked,
       SUM(${J('picked')} = 0) AS nothing, SUM(${J('idle')} >= 10) AS afk_10s, ROUND(AVG(${J('fps')})) AS fps
     FROM events WHERE ev = 'fm_tick' AND ts > ${since} GROUP BY m, t ORDER BY m, t`,
  ],
  [
    'Перша хвилина: коли нові гравці виходять (перший вихід; без сміття, AFK 10+ с)',
    `SELECT m, b AS interval, COUNT(*) AS exits, SUM(picked = 0) AS no_trash, SUM(idle >= 10) AS afk_10s FROM (
       SELECT ${DEV} AS m, ${bucket(J('ft'))} AS b, ${J('picked')} AS picked, ${J('idle')} AS idle
       FROM events WHERE ev = 'exit' AND ${J('ft')} IS NOT NULL AND ts > ${since})
     GROUP BY m, b ORDER BY m, b`,
  ],
  [
    'Збірки: перша хвилина (pick, m1 — грали ≥ 1 хв, q1 — вийшли < 1 хв; до 8.12 — нулі)',
    `SELECT ver, SUM(ev = 'boot') AS boot, SUM(ev = 'ready') AS ready, SUM(ev = 'start' AND ${J('new')} = 1) AS new_players,
       SUM(ev = 'fm_pick') AS pick, SUM(ev = 'fm_tick' AND ${J('t')} = 60) AS m1, SUM(ev = 'exit' AND ${J('ft')} < 60) AS q1,
       SUM(${FUNNEL[2][1]}) AS first_deliver
     FROM events WHERE ts > ${since} GROUP BY ver ORDER BY MAX(ts) DESC LIMIT 10`,
  ],
  [
    'Сесії по днях',
    `SELECT date(ts / 1000, 'unixepoch') AS day, SUM(ev = 'start') AS sessions,
       SUM(ev = 'start' AND json_extract(data, '$.new') = 1) AS new_players
     FROM events WHERE ts > ${since} GROUP BY day ORDER BY day`,
  ],
  [
    'Воронка нових гравців',
    `SELECT ${FUNNEL.map(([, c], i) => `SUM(${c}) AS s${i}`).join(', ')} FROM events WHERE ts > ${since}`,
    // Один рядок із сумами → таблиця «крок — разів»
    ([r]) => FUNNEL.map(([step], i) => ({ step, times: r?.[`s${i}`] ?? 0 })),
  ],
  [
    'Тривалість сесії (до exit: вкладку сховали чи закрили)',
    `SELECT CASE WHEN d < 60 THEN '1) < 1 хв' WHEN d < 300 THEN '2) 1–5 хв' WHEN d < 900 THEN '3) 5–15 хв'
              WHEN d < 1800 THEN '4) 15–30 хв' ELSE '5) 30+ хв' END AS length, COUNT(*) AS sessions
     FROM (SELECT json_extract(data, '$.sec') AS d FROM events WHERE ev = 'exit' AND ts > ${since})
     GROUP BY length ORDER BY length`,
  ],
  [
    'Загальний час гри (S.time) при виході',
    `SELECT COUNT(*) AS exits, ROUND(AVG(gt) / 60.0, 1) AS avg_min, MAX(gt) / 60 AS max_min
     FROM events WHERE ev = 'exit' AND gt IS NOT NULL AND ts > ${since}`,
  ],
  [
    'Туторіал (скільки разів пройдено кожен крок; кожен — раз на гравця)',
    `SELECT json_extract(data, '$.step') AS step, COUNT(*) AS times
     FROM events WHERE ev = 'tut' AND ts > ${since} GROUP BY step ORDER BY times DESC`,
  ],
  [
    'Остання подія перед виходом',
    `SELECT json_extract(data, '$.last') AS last, region, COUNT(*) AS n
     FROM events WHERE ev = 'exit' AND ts > ${since} GROUP BY last, region ORDER BY n DESC LIMIT 15`,
  ],
  [
    'Покупки',
    `SELECT json_extract(data, '$.item') AS item, COUNT(*) AS n, SUM(json_extract(data, '$.ad')) AS for_ad,
       ROUND(AVG(gt) / 60.0, 1) AS avg_game_min
     FROM events WHERE ev = 'buy' AND ts > ${since} GROUP BY item ORDER BY n DESC`,
  ],
  [
    'Реклама',
    `SELECT json_extract(data, '$.type') AS type, json_extract(data, '$.place') AS place, COUNT(*) AS n,
       SUM(json_extract(data, '$.ok')) AS ok
     FROM events WHERE ev = 'ad' AND ts > ${since} GROUP BY type, place ORDER BY n DESC`,
  ],
  [
    'Непритомність по морях',
    `SELECT region, COUNT(*) AS faints
     FROM events WHERE ev = 'faint' AND ts > ${since} GROUP BY region`,
  ],
  [
    'Завантаження до першого кадру',
    `SELECT plat, COUNT(*) AS n, ROUND(AVG(json_extract(data, '$.ms')) / 1000.0, 1) AS avg_s,
       SUM(json_extract(data, '$.ms') > 10000) AS over_10s
     FROM events WHERE ev = 'ready' AND ts > ${since} GROUP BY plat`,
  ],
  [
    'Проблеми',
    `SELECT ev, COUNT(*) AS n FROM events
     WHERE ev IN ('boot_fail', 'gl_lost') AND ts > ${since} GROUP BY ev`,
  ],
  [
    'Країни (сесій)',
    `SELECT country, COUNT(*) AS sessions FROM events WHERE ev = 'start' AND ts > ${since}
     GROUP BY country ORDER BY sessions DESC LIMIT 10`,
  ],
];

console.log(`Аналітика за ${days} дн. (${local ? 'локальна' : 'Cloudflare'} D1)`);
for (const [title, sql, shape] of reports) {
  console.log(`\n${title}`);
  let rows = q(sql.replace(/\s+/g, ' '));
  if (shape) rows = shape(rows);
  if (rows.length) console.table(rows);
  else console.log('  — даних немає');
}
