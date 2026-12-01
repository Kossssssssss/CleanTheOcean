import en, { type Dict } from './lang/en';

export type { Dict };

/**
 * 20 мов. Англійська вбудована в бандл (запасна), решта — окремі файли src/lang/*.ts,
 * Vite робить із кожного окремий chunk, і завантажується лише потрібний.
 */
export const LANGS = ['en', 'uk', 'ru', 'es', 'pt', 'fr', 'de', 'it', 'pl', 'tr', 'nl', 'ro', 'cs', 'id', 'vi', 'th', 'ja', 'ko', 'zh', 'ar'] as const;
export type Lang = (typeof LANGS)[number];

/** Поточна мова й тексти. `let` — після loadLang() усі модулі бачать нові значення. */
export let lang: Lang = 'en';
export let L: Dict = en;

const loaders = import.meta.glob<{ default: Dict }>(['./lang/*.ts', '!./lang/en.ts']);

/** Перша підтримувана мова зі списку локалей ('pt-BR' → pt, 'zh-TW' → zh); жодної — англійська. */
export function pickLang(...locales: (string | null | undefined)[]): Lang {
  for (const l of locales) {
    if (!l) continue;
    let code = l.toLowerCase().split(/[-_]/)[0];
    if (code === 'in') code = 'id'; // старий код індонезійської
    if ((LANGS as readonly string[]).includes(code)) return code as Lang;
  }
  return 'en';
}

/** Завантажити тексти мови; не вдалося — лишається англійська. */
export async function loadLang(code: Lang): Promise<void> {
  if (code !== 'en') {
    try {
      L = (await loaders[`./lang/${code}.ts`]()).default;
      lang = code;
    } catch (e) {
      console.warn(`Language "${code}" failed to load, using English`, e);
    }
  }
  document.documentElement.lang = lang;
  document.title = L.title;
}

export function fmt(s: string, p: Record<string, string | number>): string {
  return s.replace(/\{(\w+)\}/g, (_, k: string) => String(p[k] ?? ''));
}
