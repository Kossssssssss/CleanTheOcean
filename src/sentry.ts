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

/** `tags` — читаються на кожній помилці (море тощо). */
export function initSentry(o: { uid: string; sid: string; env: string; tags: () => Record<string, string> }): void {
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
          return ev;
        },
      });
      c.scope.setUser({ id: o.uid });
      c.scope.setTag('session', o.sid);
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
