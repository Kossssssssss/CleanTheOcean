/** Емодзі в перекладах → іконки гри (класи gi-… у style.css). Мовні файли лишаються з емодзі — заміна при показі. */
const MAP: Record<string, string> = {
  '💰': 'coin',
  '🐬': 'dolphin',
  '🐢': 'turtle',
  '🐋': 'sp-whale',
  '🦭': 'sp-seal',
  '🎈': 'up-lift',
  '🔦': 'up-lamp',
  '💨': 'up-sprayer',
  '📺': 'ad',
  '✂': 'cut',
  '🎉': 'party',
  '🖱': 'mouse',
};

const RE = new RegExp(`(${Object.keys(MAP).join('|')})\\uFE0F?`, 'gu');

/** Прибрати емодзі: у діалозі з великою іконкою вгорі мала в заголовку зайва. */
export const noEmoji = (s: string): string => s.replace(RE, '').trim();

/** Рядок уже має бути безпечним HTML (екранований або наш власний). */
export const iconize = (html: string): string => html.replace(RE, (_, e: string) => `<i class="gi gi-${MAP[e]} emo-i"></i>`);
