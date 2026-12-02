// Мінімальний клієнт Sentry: лише помилки (без replay, feedback, tracing) — щоб чанк був малий.
// Вантажиться динамічно з sentry.ts.
import {
  BrowserClient,
  breadcrumbsIntegration,
  dedupeIntegration,
  defaultStackParser,
  getCurrentScope,
  globalHandlersIntegration,
  linkedErrorsIntegration,
  makeFetchTransport,
} from '@sentry/browser';
import type { Breadcrumb, ErrorEvent } from '@sentry/browser';

export function createClient(o: {
  dsn: string;
  release: string;
  env: string;
  beforeSend: (ev: ErrorEvent) => ErrorEvent;
  beforeBreadcrumb: (b: Breadcrumb) => Breadcrumb;
}): { capture(e: unknown): void; scope: ReturnType<typeof getCurrentScope> } {
  const client = new BrowserClient({
    dsn: o.dsn,
    release: o.release,
    environment: o.env,
    transport: makeFetchTransport,
    stackParser: defaultStackParser,
    integrations: [breadcrumbsIntegration({ dom: false }), globalHandlersIntegration(), linkedErrorsIntegration(), dedupeIntegration()],
    tracesSampleRate: 0,
    // Жодних даних гравця: без IP, id, cookies — лише браузер, збірка гри й море
    dataCollection: { userInfo: false, cookies: false },
    // Лише наш код: помилки рекламних скриптів і розширень браузера — не наші
    allowUrls: [location.origin],
    beforeSend: o.beforeSend,
    beforeBreadcrumb: o.beforeBreadcrumb,
  });
  const scope = getCurrentScope();
  scope.setClient(client);
  client.init();
  return { capture: (e) => scope.captureException(e), scope };
}
