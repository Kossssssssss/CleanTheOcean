// Збір помилок у Sentry. Клієнт (sentry-client.ts) вантажиться окремим чанком уже після старту — не гальмує гру.
// Помилки до того моменту накопичуються й відправляються, щойно клієнт готовий. Без VITE_SENTRY_DSN, у dev чи з ?debug — вимкнено.

const DSN = import.meta.env.VITE_SENTRY_DSN;
const OFF = !DSN || import.meta.env.DEV || new URLSearchParams(location.search).has('debug');

let capture: ((e: unknown) => void) | null = null;
const early: unknown[] = [];

if (!OFF) {
  addEventListener('error', (e) => {
    if (!capture) early.push(e.error ?? e.message);
  });
  addEventListener('unhandledrejection', (e) => {
    if (!capture) early.push(e.reason);
  });
}

/** Query й hash в адресах портал може використати під свої параметри: у звіт іде лише шлях. */
const stripQuery = (url: string): string => url.replace(/[?#].*$/s, '');

/** `tags` — читаються на кожній помилці (море тощо). Жодних даних гравця: ні id, ні сесії — як і в аналітиці. */
export function initSentry(o: { env: string; tags: () => Record<string, string> }): void {
  if (OFF || !DSN) return;
  const dsn = DSN;
  void import('./sentry-client')
    .then(({ createClient }) => {
      const c = createClient({
        dsn,
        release: __BUILD__,
        env: o.env,
        beforeSend(ev) {
          ev.tags = { ...ev.tags, ...o.tags() };
          const r = ev.request;
          if (r) {
            if (r.url) r.url = stripQuery(r.url);
            delete r.query_string;
            if (r.headers?.Referer) r.headers.Referer = stripQuery(r.headers.Referer);
          }
          return ev;
        },
        beforeBreadcrumb(b) {
          for (const k of ['url', 'from', 'to'] as const) {
            const v = b.data?.[k];
            if (typeof v === 'string') b.data![k] = stripQuery(v);
          }
          return b;
        },
      });
      capture = c.capture;
      for (const e of early.splice(0)) c.capture(e);
    })
    .catch(() => undefined);
}

/** Помилка, яку ми зловили самі (напр., гра не завантажилась). */
export function reportError(e: unknown): void {
  if (OFF) return;
  if (capture) capture(e);
  else early.push(e);
}
