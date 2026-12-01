import { ICON, key, keyName, wasd, type Step } from './coach';
import { REGION_IDS, type RegionId } from './config';
import type { ShopTab } from './hud';
import { L, fmt } from './i18n';

/** Що туторіал знає про гру (все — живі значення, тож функції). */
export interface TutorCtx {
  touch: boolean;
  /** ПК: курсор захоплено (камера за мишкою) / браузер узагалі дає його захопити. */
  locked: () => boolean;
  lockAvailable: () => boolean;
  /** Скільки метрів водолаз проплив сам (джойстиком чи клавішами). */
  swum: () => number;
  /** На скільки радіан загалом повертали й нахиляли камеру. */
  looked: () => number;
  /** Підібрано сміття за всю гру (здане + у мішку). */
  picked: () => number;
  /** Скільки разів здавали сміття в кошик. */
  deliveries: () => number;
  /** Заповненість мішка й запас кисню, 0…1. */
  cargo: () => number;
  oxygen: () => number;
  coins: () => number;
  /** Найдешевший доступний рівень спорядження (Infinity — нічого купити). */
  cheapest: () => number;
  /** Скільки рівнів спорядження й риб-прибиральників куплено. */
  bought: () => number;
  atBase: () => boolean;
  tab: () => ShopTab;
  /** Ціна автосітки, поки її ще немає; null — уже куплена. */
  autonet: () => number | null;
  cleanersBack: () => boolean;
  cleaners: () => number;
  region: RegionId;
  anchors: number;
  /** Якір i можна купити: умова чистоти виконана, ще не куплено. */
  anchorReady: (i: number) => boolean;
  anchorOwned: (i: number) => boolean;
  /** Море відкрите, але човен там ще не був. */
  seaNew: (id: RegionId) => boolean;
  /** Дельфін є й готовий буксирувати звідси (не біля кошика, не в трюмі, не на перезарядці). */
  towReady: () => boolean;
  /** Скільки разів кликали дельфіна. */
  tows: () => number;
}

const tabSel = (t: ShopTab) => `.tabs [data-act="tab:${t}"]`;
/** Підсвітити картку в магазині, якщо відкрита її вкладка; інакше — саму вкладку. */
const cardOrTab = (c: TutorCtx, t: ShopTab, card: string) => (c.tab() === t ? card : tabSel(t));

/**
 * Кроки туторіалу по порядку. Спершу вступ (core): плисти → роззирнутись → підібрати → кисень → здати →
 * назбирати на покращення → купити → знову по сміття. Далі — поради, коли стає доступне щось нове
 * (автосітка, риби-прибиральники, якір далі, нове море); про магазин — з підсвіткою вкладки біля човна.
 */
export function tutorialSteps(c: TutorCtx): Step[] {
  const T = L.tut;
  let look0 = 0;
  let deliveries0 = 0;
  const steps: Step[] = [
    {
      id: 'move',
      core: true,
      min: 1.2,
      done: () => c.swum() >= 8,
      view: () => ({
        icon: c.touch ? ICON.joystick : wasd(),
        text: T.move,
        sub: c.touch ? T.moveTouch : fmt(T.moveKeys, { keys: ['KeyW', 'KeyA', 'KeyS', 'KeyD'].map(keyName).join('') }),
        focus: c.touch ? '.joy-base.home' : null,
      }),
    },
    {
      id: 'look',
      core: true,
      min: 1,
      start: () => (look0 = c.looked()),
      done: () => c.looked() - look0 >= 1.2,
      view: () => ({
        icon: c.touch ? ICON.swipe : ICON.mouseLook,
        text: T.look,
        sub: c.touch ? T.lookTouch : !c.lockAvailable() ? fmt(T.lookDrag, { q: keyName('KeyQ'), r: keyName('KeyR') }) : c.locked() ? T.lookMouse : T.lookClick,
      }),
    },
    {
      id: 'grab',
      core: true,
      done: () => c.picked() >= 2,
      arrow: () => 'trash',
      view: () => ({
        icon: c.touch ? ICON.tap : ICON.mouse,
        text: T.grab,
        sub: c.touch ? T.grabTap : fmt(T.grabClick, { key: key('KeyE') }),
      }),
    },
    {
      id: 'o2',
      core: true,
      min: 3,
      done: () => c.cargo() >= 0.75 || c.oxygen() <= 0.5,
      view: () => ({ icon: ICON.o2, text: T.o2, sub: T.o2Sub, focus: '.o2' }),
    },
    {
      id: 'deliver',
      core: true,
      start: () => (deliveries0 = c.deliveries()),
      done: () => c.deliveries() > deliveries0,
      arrow: () => 'base',
      view: () => ({ icon: ICON.deliver, text: T.deliver, sub: T.deliverSub }),
    },
    {
      id: 'more',
      core: true,
      done: () => c.coins() >= c.cheapest(),
      view: () => ({ icon: ICON.coin, text: T.more, sub: fmt(T.moreSub, { n: c.coins(), cost: c.cheapest() }), focus: '.coins' }),
    },
    {
      id: 'buy',
      core: true,
      done: () => c.bought() > 0,
      arrow: () => (c.atBase() ? null : 'base'),
      view: () =>
        c.atBase()
          ? {
              icon: ICON.upgrade,
              text: T.buy,
              sub: T.buySub,
              focus: document.querySelector('.shop .card.buy') ? '.shop .card.buy' : tabSel('gear'),
            }
          : { icon: ICON.upgrade, text: T.buyAway, sub: T.buyAwaySub },
    },
    {
      id: 'again',
      core: true,
      min: 2,
      max: 10,
      done: () => !c.atBase(),
      view: () => ({ icon: ICON.waves, text: T.again, sub: T.againSub }),
    },
    {
      id: 'autonet',
      max: 8,
      when: () => c.atBase() && c.autonet() !== null && c.coins() >= c.autonet()!,
      done: () => c.autonet() === null,
      view: () => ({ icon: ICON.net, text: T.autonet, sub: T.autonetSub, focus: cardOrTab(c, 'gear', '.card[data-act="buy:magnet"]') }),
    },
    {
      id: 'cleaners',
      shop: true,
      min: 2.5,
      max: 10,
      when: () => c.cleanersBack() && c.cleaners() === 0,
      done: () => c.cleaners() > 0 || c.tab() === 'helpers',
      view: () => ({
        icon: ICON.cleaner,
        text: T.cleaners,
        sub: T.cleanersSub,
        focus: c.atBase() ? cardOrTab(c, 'helpers', '.card[data-act="cleaner"]') : null,
      }),
    },
    {
      // Щойно врятували дельфіна: показати, як його кликати
      id: 'dolphin',
      max: 14,
      // Поки буксирує, кнопка недоступна — але крок має дожити до галочки
      when: () => c.towReady() || c.tows() > 0,
      done: () => c.tows() > 0,
      view: () => ({
        icon: c.touch ? ICON.tap : '<i class="gi gi-dolphin emo"></i>',
        text: T.dolphin,
        sub: c.touch ? T.dolphinTouch : fmt(T.dolphinKeys, { key: `<kbd data-k="Space">${L.towReady}</kbd>` }),
        focus: '.tow',
      }),
    },
  ];
  for (let i = 1; i < c.anchors; i++) {
    steps.push({
      id: `anchor:${c.region}:${i}`,
      shop: true,
      min: 2.5,
      max: 10,
      when: () => c.anchorReady(i),
      done: () => c.anchorOwned(i) || c.tab() === 'boat',
      view: () => ({
        icon: ICON.anchor,
        text: T.anchor,
        sub: T.anchorSub,
        focus: c.atBase() ? cardOrTab(c, 'boat', `.card[data-act="anchor:${i}"]`) : null,
      }),
    });
  }
  for (const id of REGION_IDS) {
    steps.push({
      id: `sea:${id}`,
      shop: true,
      min: 2.5,
      max: 10,
      when: () => c.seaNew(id),
      done: () => c.tab() === 'map',
      view: () => ({
        icon: ICON.map,
        text: fmt(T.sea, { region: L.regions[id] }),
        sub: T.seaSub,
        focus: c.atBase() ? cardOrTab(c, 'map', `.card[data-act="region:${id}"]`) : null,
      }),
    });
  }
  return steps;
}
