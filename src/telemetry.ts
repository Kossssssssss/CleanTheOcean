// Власна аналітика: події збираються в чергу й пачками йдуть на Cloudflare Worker (worker/index.ts → D1).
// Гравець — анонімний випадковий id; жодних персональних даних. У dev, з ?debug чи ?noanalytics — лише в консоль.

type Data = Record<string, string | number | boolean | null>;
/** [подія, мс тому (поки не відправлено — час створення), море, час гри, дані] */
type Row = [string, number, string | null, number | null, Data | undefined];

const ENDPOINT = import.meta.env.VITE_ANALYTICS_URL || 'https://clean-the-ocean.kosmo-shrooms.workers.dev/api/e';
const params = new URLSearchParams(location.search);
const OFF = import.meta.env.DEV || params.has('debug') || params.has('noanalytics');
const FLUSH_MS = 20_000;
const MAX_QUEUE = 200;

const rid = (): string =>
  typeof crypto?.randomUUID === 'function'
    ? crypto.randomUUID()
    : Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10)).join('-');

const sid = rid();
let uid = '';
let plat = 'web';
let ctx: () => { region: string | null; gt: number | null } = () => ({ region: null, gt: null });
const queue: Row[] = [];
let timer = 0;

function send(useBeacon: boolean): void {
  if (!queue.length || !uid || OFF) return;
  const now = performance.now();
  const e = queue.splice(0).map(([ev, at, region, gt, data]) => [ev, Math.round(now - at), region, gt, data]);
  const body = JSON.stringify({ u: uid, s: sid, v: __BUILD__, p: plat, e });
  // text/plain — «простий» запит без CORS-preflight
  if (useBeacon && navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: 'text/plain' }))) return;
  fetch(ENDPOINT, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => undefined);
}

export const telemetry = {
  sid,
  get uid(): string {
    return uid;
  },

  /** Після platform.init(): id гравця зберігається поруч зі збереженням (на CrazyGames — у їхньому data-модулі). */
  init(o: { plat: string; getItem(k: string): string | null; setItem(k: string, v: string): void }): void {
    plat = o.plat;
    uid = o.getItem('cto-uid') ?? '';
    if (!/^[A-Za-z0-9-]{8,40}$/.test(uid)) {
      uid = rid();
      o.setItem('cto-uid', uid);
    }
    if (OFF) return;
    timer = window.setInterval(() => send(false), FLUSH_MS);
    // Вкладку сховали чи закрили — дошлемо все, що є
    addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') send(true);
    });
    addEventListener('pagehide', () => send(true));
  },

  /** Звідки брати море й загальний час гри для кожної події. */
  context(fn: typeof ctx): void {
    ctx = fn;
  },

  /** Поточне море (для міток Sentry). */
  region(): string {
    return ctx().region ?? '-';
  },

  track(ev: string, data?: Data): void {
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
