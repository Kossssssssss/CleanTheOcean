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

/** Те саме разом зі словом перед емодзі (через пробіл; без тегів і сутностей) — щоб не розривати їх. */
const RE_WORD = new RegExp(`(?:([^\\s<>"=&;]+) )?(${Object.keys(MAP).join('|')})\\uFE0F?`, 'gu');

/** Рядок уже має бути безпечним HTML (екранований або наш власний). Слово перед іконкою не відривається від неї:
 *  інакше на вузькому екрані іконка (монета після «+30») сама переноситься на новий рядок. */
export const iconize = (html: string): string =>
  html.replace(RE_WORD, (_, w: string | undefined, e: string) => {
    const icon = `<i class="gi gi-${MAP[e]} emo-i"></i>`;
    return w ? `<span class="nobr">${w} ${icon}</span>` : icon;
  });
