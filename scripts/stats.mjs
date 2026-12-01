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

/** Нові гравці за період — від них рахуємо воронку. */
const NEW = `SELECT DISTINCT uid FROM events WHERE ev = 'start' AND json_extract(data, '$.new') = 1 AND ts > ${since}`;
/** Кроки воронки: назва → умова на подію гравця. */
const FUNNEL = [
  ['1 старт', `ev = 'start'`],
  ['2 перше пірнання', `ev = 'dive'`],
  ['3 перша здача', `ev = 'deliver'`],
  ['4 перша покупка', `ev = 'buy'`],
  ['5 зона 25%', `ev = 'milestone'`],
  ['6 Риф', `region = 'reef'`],
  ['7 Ліс', `region = 'kelp'`],
  ['8 Гавань', `region = 'harbor'`],
  ['9 Западина', `region = 'trench'`],
  ['10 кит врятований', `ev = 'rescue' AND json_extract(data, '$.animal') = 'whale'`],
];

const reports = [
  [
    'Гравці й сесії по днях',
    `SELECT date(ts / 1000, 'unixepoch') AS day, COUNT(DISTINCT uid) AS players, COUNT(DISTINCT sid) AS sessions,
       SUM(ev = 'start' AND json_extract(data, '$.new') = 1) AS new_players
     FROM events WHERE ts > ${since} GROUP BY day ORDER BY day`,
  ],
  [
    'Воронка нових гравців',
    `SELECT ${FUNNEL.map((_, i) => `SUM(s${i}) AS s${i}`).join(', ')} FROM (
       SELECT uid, ${FUNNEL.map(([, c], i) => `MAX(${c}) AS s${i}`).join(', ')}
       FROM events WHERE uid IN (${NEW}) GROUP BY uid)`,
    // Один рядок із сумами → таблиця «крок — гравців»
    ([r]) => FUNNEL.map(([step], i) => ({ step, players: r?.[`s${i}`] ?? 0 })),
  ],
  [
    'Тривалість сесії',
    `SELECT CASE WHEN d < 60 THEN '1) < 1 хв' WHEN d < 300 THEN '2) 1–5 хв' WHEN d < 900 THEN '3) 5–15 хв'
              WHEN d < 1800 THEN '4) 15–30 хв' ELSE '5) 30+ хв' END AS length, COUNT(*) AS sessions
     FROM (SELECT (MAX(ts) - MIN(ts)) / 1000 AS d FROM events WHERE ts > ${since} GROUP BY sid)
     GROUP BY length ORDER BY length`,
  ],
  [
    'Загальний час гри (S.time) на гравця',
    `SELECT COUNT(*) AS players, ROUND(AVG(gt) / 60.0, 1) AS avg_min, MAX(gt) / 60 AS max_min
     FROM (SELECT uid, MAX(gt) AS gt FROM events WHERE ts > ${since} GROUP BY uid)`,
  ],
  [
    'Де кидають туторіал (останній пройдений крок)',
    `SELECT step, COUNT(*) AS players FROM (
       SELECT uid, json_extract(data, '$.step') AS step, ROW_NUMBER() OVER (PARTITION BY uid ORDER BY ts DESC) AS n
       FROM events WHERE ev = 'tut' AND uid IN (${NEW})) WHERE n = 1 GROUP BY step ORDER BY players DESC`,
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
    `SELECT region, COUNT(*) AS faints, COUNT(DISTINCT uid) AS players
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
    `SELECT ev, COUNT(*) AS n, COUNT(DISTINCT uid) AS players FROM events
     WHERE ev IN ('boot_fail', 'gl_lost') AND ts > ${since} GROUP BY ev`,
  ],
  [
    'Країни',
    `SELECT country, COUNT(DISTINCT uid) AS players FROM events WHERE ts > ${since}
     GROUP BY country ORDER BY players DESC LIMIT 10`,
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
