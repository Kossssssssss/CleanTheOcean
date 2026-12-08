// Власна аналітика: події збираються в чергу й пачками йдуть на Cloudflare Worker (worker/index.ts → D1).
// Як у Sky Post: жодного id гравця, пристрою чи сесії — лише назва події, море, час гри й параметри; і нічого не зберігаємо
// на пристрої саме для аналітики. «Уперше» виводиться зі збереження гри, «за сесію» — з пам'яті сторінки.
// Кінець сесії — подія exit (вкладку сховали чи закрили), повернення — back; справжні виходи = exit мінус back.
// Пристрій (d: pc | touch — як керує гра) — у кожній пачці; подія boot іде ще з index.html (vite.config.ts, bootBeacon).
// У dev, з ?debug чи ?noanalytics — лише в консоль.

type Data = Record<string, string | number | boolean | null>;
/** [подія, мс тому (поки не відправлено — час створення), море, час гри, дані] */
type Row = [string, number, string | null, number | null, Data | undefined];

const ENDPOINT = import.meta.env.VITE_ANALYTICS_URL || 'https://clean-the-ocean.kosmo-shrooms.workers.dev/api/e';
const params = new URLSearchParams(location.search);
const OFF = import.meta.env.DEV || params.has('debug') || params.has('noanalytics');
const FLUSH_MS = 20_000;
const MAX_QUEUE = 200;

/** Ключ старого анонімного id гравця (до відмови від id): стираємо. */
const OLD_UID_KEY = 'cto-uid';

let plat = 'web';
/** Пристрій так само, як його визначає гра (src/main.ts, isTouch). */
const dev = matchMedia('(pointer: coarse)').matches ? 'touch' : 'pc';
let started = false;
/** Остання подія гри (для exit: що гравець зробив перед виходом). */
let last = '';
let hidden = false;
let ctx: () => { region: string | null; gt: number | null } = () => ({ region: null, gt: null });
/** Стан гри в момент виходу (крок туторіалу, кисень, мішок…). */
let exitInfo: () => Data = () => ({});
const queue: Row[] = [];
let timer = 0;

function send(useBeacon: boolean): void {
  if (!queue.length || !started || OFF) return;
  const now = performance.now();
  const e = queue.splice(0).map(([ev, at, region, gt, data]) => [ev, Math.round(now - at), region, gt, data]);
  const body = JSON.stringify({ v: __BUILD__, p: plat, d: dev, e });
  // text/plain — «простий» запит без CORS-preflight
  if (useBeacon && navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: 'text/plain' }))) return;
  fetch(ENDPOINT, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => undefined);
}

/** Секунди від відкриття сторінки. */
const sec = (): number => Math.round(performance.now() / 1000);

function onHide(): void {
  if (hidden) return;
  hidden = true;
  // Вкладку могли закрити: exit і все, що назбиралось, — зараз
  let info: Data = {};
  try {
    info = exitInfo();
  } catch {
    // Гра саме перебудовується (перехід між морями) — без подробиць
  }
  telemetry.track('exit', { sec: sec(), last: last || null, ...info });
  send(true);
}

function onShow(): void {
  if (!hidden) return;
  hidden = false;
  telemetry.track('back', { sec: sec(), last: last || null });
}

export const telemetry = {
  /** Після platform.init(). */
  init(o: { plat: string; removeItem(k: string): void }): void {
    if (started) return;
    started = true;
    plat = o.plat;
    try {
      o.removeItem(OLD_UID_KEY);
    } catch {
      // Сховище недоступне — стирати нічого
    }
    if (OFF) return;
    timer = window.setInterval(() => send(false), FLUSH_MS);
    addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? onHide() : onShow()));
    addEventListener('pagehide', onHide);
  },

  /** Звідки брати море й загальний час гри для кожної події. */
  context(fn: typeof ctx): void {
    ctx = fn;
  },

  /** Що додати до exit: стан гри, щоб відрізнити «пішов AFK», «загубився», «гальмувало», «не зрозумів туторіал». */
  onExit(fn: typeof exitInfo): void {
    exitInfo = fn;
  },

  /** Поточне море (для міток Sentry). */
  region(): string {
    return ctx().region ?? '-';
  },

  track(ev: string, data?: Data): void {
    if (ev !== 'exit' && ev !== 'back') last = ev;
    const { region, gt } = ctx();
    if (OFF) {
      if (import.meta.env.DEV) console.debug('[track]', ev, data ?? '');
      return;
    }
    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push([ev, performance.now(), region, gt === null ? null : Math.round(gt), data]);
  },

  /** Відправити зараз (перед перезавантаженням сторінки). */
  flush(): void {
    send(true);
  },

  stop(): void {
    clearInterval(timer);
  },
};
