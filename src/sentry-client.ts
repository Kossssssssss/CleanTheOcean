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
import type { ErrorEvent } from '@sentry/browser';

export function createClient(o: {
  dsn: string;
  release: string;
  env: string;
  beforeSend: (ev: ErrorEvent) => ErrorEvent;
}): { capture(e: unknown): void; scope: ReturnType<typeof getCurrentScope> } {
  const client = new BrowserClient({
    dsn: o.dsn,
    release: o.release,
    environment: o.env,
    transport: makeFetchTransport,
    stackParser: defaultStackParser,
    integrations: [breadcrumbsIntegration({ dom: false }), globalHandlersIntegration(), linkedErrorsIntegration(), dedupeIntegration()],
    tracesSampleRate: 0,
    // Без IP та інших даних користувача — лише анонімний id гравця
    dataCollection: { userInfo: false },
    // Лише наш код: помилки рекламних скриптів і розширень браузера — не наші
    allowUrls: [location.origin],
    beforeSend: o.beforeSend,
  });
  const scope = getCurrentScope();
  scope.setClient(client);
  client.init();
  return { capture: (e) => scope.captureException(e), scope };
}
