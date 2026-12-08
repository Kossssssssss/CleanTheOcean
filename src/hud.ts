import { ICON, KEY_ALIAS, key, wasd } from './coach';
import { iconize, noEmoji } from './emoji';
import { L } from './i18n';
import { toView, view } from './view';

/** Розміри магазину — ті самі, що в style.css (.shop, .cards, .card). */
const SHOP_MAX_W = 720;
const CARD_MIN_W = 96;
const CARD_GAP = 8;
/** Скільки місця збоку від магазину треба панелі клавіш (з відступом). */
const KH_ROOM = 230;
/** Проміжок між появою повідомлень, с. */
const TOAST_GAP = 0.35;

/** Спільна політика конфіденційності Kosmo Games (вимога CrazyGames — посилання в самій грі); англійською, як і сама політика. */
const PRIVACY_URL = 'https://kosmogames.pages.dev/privacy';

export type ShopTab = 'gear' | 'helpers' | 'boat' | 'map';

export interface Card {
  act: string;
  title: string;
  desc: string;
  price: string;
  /** buy — можна натиснути; ad — монет бракує, але можна за рекламу; off — бракує монет; done — інформаційна; locked — ще закрито. */
  state: 'buy' | 'ad' | 'off' | 'done' | 'locked';
  pips?: [number, number];
  /** Суфікс класу іконки gi-… (див. style.css). */
  icon?: string;
  /** Ціна в монетах: перед price малюється монета. */
  coin?: boolean;
}

export interface LogEntry {
  id: string;
  name: string;
  desc: string;
  found: boolean;
  color: string;
  zone: string;
}

/** Нагорода на смужці чистоти зони. */
export interface ZoneMark {
  pct: number;
  icon: string;
  got: boolean;
}

/** Море в журналі: відкрите — чистота, закрите — умова. */
export interface SeaEntry {
  name: string;
  here: boolean;
  open: boolean;
  /** Чистота у відсотках (відкрите) або умова відкриття (закрите). */
  info: string;
}

export type SettingKey = 'music' | 'sfx' | 'sens';

/** Межі повзунка чутливості камери, % від звичайної. */
const SENS_MIN = 30;
const SENS_MAX = 200;

/** Рядок довідки: іконка (HTML) і текст (уже безпечний HTML). */
const row = (icon: string, html: string) => `<div class="hrow"><span class="hic">${icon}</span><span>${html}</span></div>`;
const gi = (c: string) => `<i class="gi gi-${c}"></i>`;
const kb = (...k: string[]) => k.map((x) => `<kbd>${esc(x)}</kbd>`).join('');

export interface DialogButton {
  act: string;
  label: string;
  primary?: boolean;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** HTML-інтерфейс поверх canvas. Пише в DOM лише коли значення змінилось. */
export class Hud {
  /** Усі натискання кнопок приходять сюди як рядок `data-act`. */
  onAction: (act: string) => void = () => {};
  /** Повзунок у налаштуваннях: music/sfx 0…1, sens — множник. */
  onSetting: (key: SettingKey, value: number) => void = () => {};
  /** Картки для вкладки магазину. */
  shopCards: (tab: ShopTab) => Card[] = () => [];
  tab: ShopTab = 'gear';

  private readonly el: Record<string, HTMLElement> = {};
  private readonly cache = new Map<HTMLElement, string>();
  private readonly toasts: { el: HTMLElement; time: number }[] = [];
  /** Повідомлення в черзі: з'являються по одному з проміжком TOAST_GAP, а не всі в одному кадрі. */
  private readonly toastQueue: { msg: string; sec: number; kind: string }[] = [];
  private toastGap = 0;
  private bump: Animation | null = null;
  private cargoBump: Animation | null = null;
  private hudEl!: HTMLElement;
  private lastCoins = -1;
  private lastUsed = -1;
  /** Скільки секунд ще висить великий напис (0 — доки не сховають). */
  private bannerLeft = 0;
  private shopOn = false;
  /** Магазин відкритий і заступив би панель клавіш (вузьке вікно). */
  private khAway = false;
  private lookOn = false;
  private lookT = 0;
  /** Ширина магазину: міряємо лише при зміні розміру екрана, а не щоразу (читання розкладки посеред кадру дороге). */
  private shopW = 0;

  constructor(root: HTMLElement) {
    root.insertAdjacentHTML(
      'beforeend',
      `<div class="hud">
        <div class="top">
          <i class="gi gi-up-oxygen o2-ic"></i><div class="o2"><div class="o2-fill"></div><span>O₂</span></div>
          <div class="stats"><span class="coins"><i class="gi gi-coin"></i><b class="coins-v"></b></span><span class="cargo"><i class="gi gi-up-cargo"></i><b class="cargo-v"></b></span><span class="lift"><i class="gi gi-up-lift"></i><b class="lift-v"></b></span><span class="lamp"><i class="gi gi-up-lamp"></i><b class="lamp-v"></b></span><span class="depth"><i class="gi gi-depth"></i><b class="depth-v"></b></span></div>
          <div class="tools">
            <button class="icon" data-act="log" aria-label="log"><i class="gi gi-log"></i><kbd class="hk">L</kbd></button>
            <button class="icon mute" data-act="mute" aria-label="sound"><i class="gi gi-sound"></i><kbd class="hk">M</kbd></button>
            <button class="icon" data-act="settings" aria-label="settings"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/></svg><kbd class="hk">P</kbd></button>
          </div>
        </div>
        <canvas class="radar"></canvas>
        <div class="o2-head"><i class="gi gi-up-oxygen"></i><div class="o2h-bar"><div class="o2h-fill"></div></div><i class="gi gi-up-cargo bag-full"></i></div>
        <div class="grab-hint"></div>
        <div class="zone" data-act="log"><span class="zone-name"></span><div class="bar zone-bar"><div class="zone-fill"></div></div><div class="zone-marks"></div></div>
        <div class="banner"><div class="banner-title"></div><div class="banner-sub"></div></div>
        <div class="feed"><div class="bag-alert"><i class="gi gi-up-cargo"></i><span class="bag-alert-text"></span></div><div class="coach"></div><div class="toasts"></div></div>
        <div class="action"><span class="action-label"></span><div class="bar"><div class="action-fill"></div></div></div>
        <button class="tow" data-act="tow"><span><i class="gi gi-dolphin"></i></span><small class="tow-label"></small></button>
        <div class="keyhelp"></div>
        <div class="shop">
          <div class="tabs">
            <button data-act="tab:gear"><i class="gi gi-up-oxygen"></i>${L.tabs.gear}</button>
            <button data-act="tab:helpers"><i class="gi gi-turtle"></i>${L.tabs.helpers}</button>
            <button data-act="tab:boat"><i class="gi gi-boat"></i>${L.tabs.boat}</button>
            <button data-act="tab:map"><i class="gi gi-map"></i>${L.tabs.map}</button>
            <kbd class="hk">Tab</kbd>
          </div>
          <div class="cards"></div>
        </div>
        <div class="modal log-modal"><div class="panel log-panel"></div></div>
        <div class="modal set-modal"><div class="panel set-panel"></div></div>
        <div class="modal dialog-modal"><div class="panel dialog-panel"></div></div>
        <div class="flash"></div>
        <div class="fade"></div>
      </div>`,
    );
    const hud = root.querySelector<HTMLElement>('.hud')!;
    this.hudEl = hud;
    for (const k of [
      'o2', 'o2-fill', 'o2-head', 'o2h-fill', 'grab-hint', 'coins', 'coins-v', 'cargo', 'cargo-v', 'lift', 'lift-v', 'lamp', 'lamp-v', 'depth', 'depth-v', 'mute', 'zone', 'zone-name', 'zone-fill', 'zone-marks', 'banner', 'banner-title', 'banner-sub', 'bag-alert', 'bag-alert-text', 'coach', 'toasts', 'action', 'action-label',
      'action-fill', 'tow', 'tow-label', 'keyhelp', 'shop', 'tabs', 'cards', 'log-modal', 'log-panel', 'set-modal', 'set-panel', 'dialog-modal', 'dialog-panel',
      'flash', 'fade',
    ]) {
      this.el[k] = hud.querySelector<HTMLElement>(`.${k}`)!;
    }
    hud.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      if (!b || (b as HTMLButtonElement).disabled) return;
      const act = b.dataset.act!;
      if (act.startsWith('tab:')) {
        this.tab = act.slice(4) as ShopTab;
        this.refreshShop();
      }
      this.onAction(act);
    });
    // Повзунки налаштувань: значення одразу в гру, панель не перемальовуємо (інакше обірветься перетягування)
    hud.addEventListener('input', (e) => {
      const r = e.target as HTMLInputElement;
      const k = r.dataset.set as SettingKey | undefined;
      if (!k) return;
      const v = Number(r.value) / 100;
      r.parentElement!.querySelector('output')!.textContent = `${r.value}%`;
      this.onSetting(k, v);
    });
    // Кнопки не повинні запускати джойстик
    hud.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button, .panel, .shop, .zone')) e.stopPropagation();
    });
  }

  /** Радар справа вгорі під кнопками (src/radar.ts). */
  get radarEl(): HTMLCanvasElement {
    return this.hudEl.querySelector('.radar')!;
  }

  /** Місце для підказок туторіалу (src/coach.ts) — над повідомленнями. */
  get coachEl(): HTMLElement {
    return this.el.coach;
  }

  private text(el: HTMLElement, s: string): void {
    if (this.cache.get(el) === s) return;
    this.cache.set(el, s);
    el.textContent = s;
  }

  private html(el: HTMLElement, s: string): boolean {
    if (this.cache.get(el) === s) return false;
    this.cache.set(el, s);
    el.innerHTML = s;
    return true;
  }

  /** `alarm` — кисню лишилось лише на дорогу до човна: смужка червона й блимає. */
  setOxygen(frac: number, alarm: boolean): void {
    this.el['o2-fill'].style.transform = `scaleX(${Math.max(0, frac).toFixed(3)})`;
    this.el.o2.classList.toggle('low', alarm);
  }

  /**
   * Кисень над головою водолаза — там, куди гравець і так дивиться. `at` — точка на екрані (координати гри); null — сховати.
   * `full` — мішок повний: поруч блимає іконка мішка.
   */
  setOxygenHead(frac: number, at: { x: number; y: number } | null, alarm = false, full = false): void {
    const el = this.el['o2-head'];
    el.classList.toggle('on', at !== null);
    if (!at) return;
    el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -100%)`;
    this.el['o2h-fill'].style.transform = `scaleX(${Math.max(0, frac).toFixed(3)})`;
    el.classList.toggle('mid', !alarm && frac < 0.5);
    el.classList.toggle('low', alarm);
    el.classList.toggle('full', full);
  }

  /** Великий напис посередині: `sec` > 0 — сам зникне, 0 — висить, доки не сховають (title = null). */
  banner(title: string | null, sub = '', kind: '' | 'warn' | 'party' = '', sec = 0): void {
    const el = this.el.banner;
    this.bannerLeft = sec;
    if (title === null) {
      el.classList.remove('on');
      return;
    }
    this.html(this.el['banner-title'], iconize(esc(title)));
    this.html(this.el['banner-sub'], iconize(esc(sub)));
    this.el['banner-sub'].hidden = !sub;
    el.className = `banner ${kind} on`;
  }

  /** Мішок повний: темна плашка з жовтою рамкою угорі, рамка м'яко світиться, напис висить, доки мішок не звільниться (null — сховати). */
  setBagFull(text: string | null): void {
    const el = this.el['bag-alert'];
    el.classList.toggle('on', text !== null);
    if (text !== null) this.html(this.el['bag-alert-text'], esc(text));
  }

  get bagFullOn(): boolean {
    return this.el['bag-alert'].classList.contains('on');
  }

  /** Напис зараз на екрані (туторіал тим часом ховається). */
  get bannerOn(): boolean {
    return this.el.banner.classList.contains('on');
  }

  /** Конфеті з-під напису: святкування без паузи. */
  confetti(): void {
    const r = this.el.banner.getBoundingClientRect();
    const { x, y } = toView(r.x + r.width / 2, r.y + r.height / 2);
    const colors = ['#ffd166', '#7ff0ff', '#8ff5a8', '#ff8fab', '#c3a6ff', '#ffffff'];
    for (let i = 0; i < 70; i++) {
      const el = document.createElement('i');
      el.className = 'confetti';
      el.style.background = colors[i % colors.length];
      this.hudEl.appendChild(el);
      const a = Math.random() * Math.PI * 2;
      const v = 120 + Math.random() * 260;
      const dx = Math.cos(a) * v;
      const dy = Math.sin(a) * v * 0.6 - 120;
      const spin = (Math.random() - 0.5) * 1440;
      const at = (px: number, py: number, rot: number) => `translate(${px.toFixed(0)}px, ${py.toFixed(0)}px) rotate(${rot.toFixed(0)}deg)`;
      el.animate(
        [
          { transform: at(x, y, 0), opacity: 1 },
          { transform: at(x + dx, y + dy, spin * 0.5), opacity: 1, offset: 0.35 },
          { transform: at(x + dx * 1.25, y + dy + 260 + Math.random() * 120, spin), opacity: 0 },
        ],
        { duration: 1800 + Math.random() * 900, easing: 'cubic-bezier(0.15, 0.7, 0.4, 1)' },
      ).onfinish = () => el.remove();
    }
  }

  /** Підказка над сміттям, як його підібрати (html — з клавішею); null — сховати. x, y — координати гри. */
  setGrabHint(html: string | null, at: { x: number; y: number } | null = null): void {
    const el = this.el['grab-hint'];
    const on = html !== null && at !== null;
    el.classList.toggle('on', on);
    if (!on) return;
    this.html(el, html);
    el.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -100%)`;
  }

  setStats(coins: number, used: number, cap: number, depth: string): void {
    if (coins > this.lastCoins && this.lastCoins >= 0) {
      // Через Web Animations: перезапуск CSS-анімації вимагав читати offsetWidth — примусовий перерахунок
      // розкладки всього інтерфейсу посеред кадру (якраз коли продаєш сміття й відкривається магазин)
      this.bump?.cancel();
      this.bump = this.el.coins.animate(
        [{ transform: 'none' }, { transform: 'scale(1.25)', color: '#ffd166', offset: 0.4 }, { transform: 'none' }],
        { duration: 300, easing: 'ease-out' },
      );
    }
    this.lastCoins = coins;
    // Мішок наповнюється — лічильник підстрибує; повний — жовтий і блимає (style.css)
    if (used > this.lastUsed && this.lastUsed >= 0) {
      this.cargoBump?.cancel();
      this.cargoBump = this.el.cargo.animate([{ transform: 'none' }, { transform: 'scale(1.3)', offset: 0.4 }, { transform: 'none' }], {
        duration: 260,
        easing: 'ease-out',
      });
    }
    this.lastUsed = used;
    this.text(this.el['coins-v'], String(coins));
    this.text(this.el['cargo-v'], `${used}/${cap}`);
    this.el.cargo.classList.toggle('full', used >= cap);
    this.text(this.el['depth-v'], depth);
  }

  /** Надувні мішки: скільки лишилось на це пірнання; null — сховати (у регіоні немає важкого сміття). */
  setLift(left: number | null, max = 0): void {
    const el = this.el.lift;
    el.hidden = left === null;
    if (left === null) return;
    this.text(this.el['lift-v'], `${left}/${max}`);
    el.classList.toggle('full', max > 0 && left === 0);
  }

  /** Заряд ліхтаря 0…1; null — сховати (у морі немає темряви). */
  setLamp(charge: number | null): void {
    const el = this.el.lamp;
    el.hidden = charge === null;
    if (charge === null) return;
    this.text(this.el['lamp-v'], `${Math.ceil(charge * 100)}%`);
    el.classList.toggle('low', charge < 0.25);
  }

  /** Назва й чистота зони; `marks` — нагороди на смужці (pct 0…1, іконка gi-…, уже отримано). */
  setZone(label: string, clean: number, marks: ZoneMark[] = []): void {
    this.text(this.el['zone-name'], label);
    this.el['zone-fill'].style.transform = `scaleX(${clean.toFixed(3)})`;
    this.html(
      this.el['zone-marks'],
      marks.map((m) => `<i class="gi gi-${m.icon}${m.got ? ' got' : ''}" style="left:${(m.pct * 100).toFixed(0)}%"></i>`).join(''),
    );
  }

  setMuted(m: boolean): void {
    this.el.mute.classList.toggle('off', m);
  }

  /** «+N» у точці екрана: злітає й тане. x, y — координати гри (як у setOxygenHead). */
  popAt(x: number, y: number, html: string): void {
    const el = document.createElement('div');
    el.className = 'pop';
    el.innerHTML = html;
    el.style.left = `${x.toFixed(0)}px`;
    el.style.top = `${y.toFixed(0)}px`;
    this.hudEl.appendChild(el);
    el.animate(
      [
        { transform: 'translate(-50%, -50%) scale(0.6)', opacity: 0 },
        { transform: 'translate(-50%, -110%) scale(1.15)', opacity: 1, offset: 0.18 },
        { transform: 'translate(-50%, -150%) scale(1)', opacity: 1, offset: 0.6 },
        { transform: 'translate(-50%, -230%) scale(0.95)', opacity: 0 },
      ],
      { duration: 1100, easing: 'ease-out' },
    ).onfinish = () => el.remove();
  }

  /** Монетки летять від точки (кошик) до лічильника монет. */
  flyCoins(x: number, y: number, n: number): void {
    // Центр іконки монет у координатах гри (toView враховує поворот екрана телефона й zoom панелі)
    const r = this.el.coins.querySelector<HTMLElement>('.gi')!.getBoundingClientRect();
    const { x: tx, y: ty } = toView(r.x + r.width / 2, r.y + r.height / 2);
    const count = Math.min(8, Math.max(3, Math.round(n / 4)));
    for (let i = 0; i < count; i++) {
      const el = document.createElement('i');
      el.className = 'gi gi-coin fly-coin';
      this.hudEl.appendChild(el);
      const sx = x + (Math.random() - 0.5) * 60;
      const sy = y + (Math.random() - 0.5) * 40;
      const mx = (sx + tx) / 2 + (Math.random() - 0.5) * 120;
      const my = Math.min(sy, ty) - 40 - Math.random() * 60;
      const at = (px: number, py: number, k: number) => `translate(${px.toFixed(0)}px, ${py.toFixed(0)}px) translate(-50%, -50%) scale(${k})`;
      el.animate(
        [
          { transform: at(x, y, 0.3), opacity: 0 },
          { transform: at(sx, sy, 1.1), opacity: 1, offset: 0.25 },
          { transform: at(mx, my, 1), opacity: 1, offset: 0.6 },
          { transform: at(tx, ty, 0.7), opacity: 0.9 },
        ],
        { duration: 800, delay: i * 70, easing: 'ease-in', fill: 'backwards' },
      ).onfinish = () => el.remove();
    }
  }

  toast(msg: string, sec = 2.4, kind = ''): void {
    this.toastQueue.push({ msg, sec, kind });
    if (this.toastGap <= 0) this.nextToast();
  }

  private nextToast(): void {
    const t = this.toastQueue.shift();
    if (!t) return;
    this.toastGap = TOAST_GAP;
    const { msg, sec, kind } = t;
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.innerHTML = iconize(esc(msg));
    this.el.toasts.appendChild(el);
    requestAnimationFrame(() => el.classList.add('on'));
    this.toasts.push({ el, time: sec });
    while (this.toasts.length > 3) this.toasts.shift()!.el.remove();
  }

  /** Прогрес дії (різання сітки); label=null — сховати. */
  setAction(label: string | null, progress = 0): void {
    this.el.action.classList.toggle('on', label !== null);
    if (label === null) return;
    this.html(this.el['action-label'], iconize(esc(label)));
    this.el['action-fill'].style.transform = `scaleX(${progress.toFixed(3)})`;
  }

  /** null — дельфіна немає; 0 — готовий; >0 — секунд до готовності; −1 — буксирує. */
  setTow(state: number | null, hint: string): void {
    const b = this.el.tow as HTMLButtonElement;
    b.classList.toggle('on', state !== null);
    if (state === null) return;
    b.disabled = state !== 0;
    b.classList.toggle('active', state < 0);
    this.text(this.el['tow-label'], state > 0 ? `${Math.ceil(state)}` : state === 0 ? hint : '');
  }

  /**
   * ПК: клавіші керування справа внизу з підписами, що вони роблять. Натиснута клавіша й її рядок світяться (pressKey).
   * Ховається на телефоні, у малому вікні й коли магазин біля кошика заступив би її. `dolphin` — рядок «Пробіл — буксир».
   */
  setKeyHelp(on: boolean, dolphin: boolean): void {
    const vis = on && !this.khAway && view.w > 480 && view.h > 480;
    this.el.keyhelp.classList.toggle('on', vis);
    this.hudEl.classList.toggle('kh', vis);
    if (!vis) return;
    const H = L.help;
    const row = (keys: string, label: string) => `<div class="kh-row"><span class="kh-k">${keys}</span><span>${esc(label)}</span></div>`;
    this.html(
      this.el.keyhelp,
      row(wasd(), H.swim) +
        row(`<kbd data-k="Mouse">${ICON.mouseLook}</kbd>`, H.look) +
        row(key('KeyE'), H.grab) +
        row(key('KeyQ') + key('KeyR'), H.turn) +
        (dolphin ? row(`<kbd data-k="Space" class="wide">${esc(L.towReady)}</kbd>`, H.tow) : ''),
    );
  }

  /** Клавішу натиснули / відпустили (null — відпустити всі): світиться вона й її рядок. */
  pressKey(code: string | null, down: boolean): void {
    const k = code === null ? null : (KEY_ALIAS[code] ?? code);
    for (const b of this.el.keyhelp.querySelectorAll<HTMLElement>(k === null ? 'kbd' : `kbd[data-k="${k}"]`)) {
      b.classList.toggle('down', down);
      const r = b.closest('.kh-row')!;
      r.classList.toggle('on', r.querySelector('kbd.down') !== null);
    }
  }

  /** Мишку рухають (огляд): її значок світиться, доки рух не стихне. */
  lookPulse(): void {
    if (!this.lookOn) this.pressKey('Mouse', (this.lookOn = true));
    clearTimeout(this.lookT);
    this.lookT = window.setTimeout(() => this.pressKey('Mouse', (this.lookOn = false)), 180);
  }

  showShop(on: boolean): void {
    if (on && !this.shopOn) this.refreshShop();
    this.shopOn = on;
    this.el.shop.classList.toggle('on', on);
    // Панель клавіш — праворуч від магазину; не влазить — ховаємо, поки магазин відкритий
    this.khAway = on && (view.w - (this.shopW || view.w * 0.96)) / 2 < KH_ROOM;
  }

  /** `remeasure` — змінився розмір екрана: заново поміряти ширину магазину. */
  refreshShop(remeasure = false): void {
    // Ширина магазину — з розкладки (на телефоні він праворуч від джойстика й вужчий за екран).
    // Міряємо до будь-яких змін DOM, тож браузер не перераховує розкладку двічі
    if (remeasure || !this.shopW) this.shopW = this.el.shop.clientWidth;
    for (const b of this.el.tabs.querySelectorAll<HTMLButtonElement>('button')) {
      b.classList.toggle('sel', b.dataset.act === `tab:${this.tab}`);
    }
    const cards = this.shopCards(this.tab);
    // Без прокрутки: усі картки видно одразу. Не влазять в один ряд — два рівні ряди (9 карток → 5 + 4)
    const width = this.shopW || view.w * 0.96;
    const fit = Math.max(1, Math.floor((Math.min(width, SHOP_MAX_W) + CARD_GAP) / (CARD_MIN_W + CARD_GAP)));
    const rows = Math.ceil(cards.length / fit);
    this.el.cards.style.setProperty('--cols', String(Math.max(1, Math.ceil(cards.length / rows))));
    this.html(
      this.el.cards,
      cards
        .map((c, i) => {
          const pips = c.pips
            ? `<span class="pips">${'<i class="f"></i>'.repeat(c.pips[0])}${'<i></i>'.repeat(c.pips[1] - c.pips[0])}</span>`
            : '';
          // Довге слово в назві («Ламінарієвий», «Глибоководна») — дрібніший шрифт, щоб влізло без переносу
          const long = Math.max(...c.title.split(/\s+/).map((w) => w.length)) > 10 ? ' long' : '';
          return `<button class="card ${c.state}${long}" data-act="${c.act}" ${c.state === 'buy' || c.state === 'ad' ? '' : 'disabled'}>
            ${i < 9 ? `<kbd class="hk">${i + 1}</kbd>` : ''}${c.icon ? `<i class="gi gi-${c.icon}"></i>` : ''}<b>${esc(c.title)}</b>${pips}<small>${esc(c.desc)}</small><em>${c.coin ? '<i class="gi gi-coin"></i>' : c.state === 'locked' ? '<i class="gi gi-lock"></i>' : c.state === 'done' ? '<i class="gi gi-check"></i>' : c.state === 'ad' ? '<i class="gi gi-ad"></i>' : ''}<span>${c.state === 'ad' ? esc(noEmoji(c.price)) : iconize(esc(c.price))}</span></em></button>`;
        })
        .join(''),
    );
  }

  showLog(
    open: boolean,
    entries: LogEntry[] = [],
    zones: { name: string; clean: number }[] = [],
    found = '',
    resetLabel = '',
    seas: SeaEntry[] = [],
  ): void {
    this.el['log-modal'].classList.toggle('on', open);
    if (!open) return;
    const z = zones
      .map(
        (zz) =>
          `<div class="lz"><span>${esc(zz.name)}</span><div class="bar"><div style="transform:scaleX(${zz.clean.toFixed(3)})"></div></div><b>${Math.round(zz.clean * 100)}%</b></div>`,
      )
      .join('');
    // Усі моря: відкриті — з чистотою, закриті — із замочком і умовою
    const s = seas
      .map(
        (e) =>
          `<div class="ls${e.here ? ' here' : ''}${e.open ? '' : ' locked'}"><i class="gi gi-${e.open ? 'map' : 'lock'}"></i><b>${esc(e.name)}</b><small>${esc(e.info)}</small></div>`,
      )
      .join('');
    const g = entries
      .map(
        (e) =>
          `<div class="entry ${e.found ? 'found' : ''}"><div class="pt" style="--c:${e.color}"><i class="gi gi-sp-${e.id}"></i></div><div><b>${esc(e.name)}</b><small>${esc(e.desc)}</small><span>${esc(e.zone)}</span></div></div>`,
      )
      .join('');
    this.html(
      this.el['log-panel'],
      `<div class="head"><h2>${esc(L.logTitle)}</h2><button class="icon" data-act="close"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
       <div class="log-zones">${z}</div>
       ${s ? `<div class="log-seas">${s}</div>` : ''}
       <div class="log-grid">${g}</div>
       <div class="foot"><span>${esc(found)}</span><button class="danger" data-act="reset">${esc(resetLabel)}</button></div>`,
    );
  }

  /**
   * Налаштування: гучність музики, звуків, чутливість камери + коротка довідка (керування під пристрій і всі механіки).
   * Не влазить — панель гортається.
   */
  showSettings(open: boolean, v: Record<SettingKey, number> = { music: 1, sfx: 1, sens: 1 }, touch = false, keys: (code: string) => string = (c) => c): void {
    this.el['set-modal'].classList.toggle('on', open);
    if (!open) return;
    const H = L.help;
    const T = L.tut;
    const slider = (k: SettingKey, label: string, min: number, max: number) => {
      const val = Math.round(Math.min(max, Math.max(min, v[k] * 100)));
      return `<label class="srow"><span>${esc(label)}</span><input type="range" data-set="${k}" min="${min}" max="${max}" step="5" value="${val}"><output>${val}%</output></label>`;
    };
    const b = (s: string) => `<b>${iconize(esc(s))}</b>`;
    const t = (s: string) => iconize(esc(s));
    const controls = touch
      ? [
          row(ICON.joystick, `${b(H.swim)} — ${t(H.joystick)}`),
          row(ICON.swipe, `${b(H.look)} — ${t(H.swipe)}`),
          row(ICON.tap, `${b(H.grab)} — ${t(H.tap)}`),
          row(gi('dolphin'), `${b(H.tow)} — ${t(H.towBtn)}`),
        ]
      : [
          row(kb(...['KeyW', 'KeyA', 'KeyS', 'KeyD'].map(keys)), `${b(H.swim)} — ${t(H.arrows)}`),
          row(ICON.mouseLook, `${b(H.look)} — ${t(H.mouse)}`),
          row(kb(keys('KeyE')), `${b(H.grab)} — ${t(H.click)}`),
          row(kb(keys('KeyQ'), keys('KeyR')), b(H.turn)),
          row(kb(H.wheel), b(H.zoom)),
          row(kb('Space'), b(H.tow)),
          row(kb('L'), b(L.logTitle)),
          row(kb('M'), b(H.mute)),
          row(kb('P'), b(H.title)),
          row(kb('1', '…', '9'), b(T.buy)),
          row(kb('Tab'), [L.tabs.gear, L.tabs.helpers, L.tabs.boat, L.tabs.map].map(b).join(' · ')),
          row(kb('Esc'), b(H.cursor)),
        ];
    const rules = [
      row(gi('up-oxygen'), t(H.o2)),
      row(gi('up-cargo'), t(H.bag)),
      row(gi('coin'), t(H.shop)),
      row(gi('up-magnet'), `${b(L.upgrades.magnet[0])} — ${t(L.autoNetDesc)}`),
      row(gi('log'), t(H.clean)),
      row(gi('cleaner'), t(H.cleaners)),
      row(gi('turtle'), t(H.nets)),
      row(gi('anchor'), t(H.boat)),
      row(gi('sp-glowjelly'), t(H.jelly)),
      row(gi('cold'), `${b(T.cold)} — ${t(T.coldSub)}`),
      row(gi('up-lift'), `${b(T.harbor)} — ${t(T.harborSub)}`),
      row(gi('up-lamp'), `${b(T.dark)} — ${t(T.darkSub)}`),
    ];
    this.html(
      this.el['set-panel'],
      `<div class="head"><h2>${esc(H.title)}</h2><button class="icon" data-act="close"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
       <div class="sliders">${slider('music', H.music, 0, 100)}${slider('sfx', H.sfx, 0, 100)}${slider('sens', H.sens, SENS_MIN, SENS_MAX)}</div>
       <h3>${esc(H.controls)}</h3>${controls.join('')}
       <h3>${esc(H.rules)}</h3>${rules.join('')}
       <a class="privacy" href="${PRIVACY_URL}" target="_blank" rel="noopener">Privacy</a>`,
    );
  }

  /** icon — суфікс gi-… для великої іконки над заголовком. */
  showDialog(open: boolean, title = '', text = '', buttons: DialogButton[] = [], icon = ''): void {
    this.el['dialog-modal'].classList.toggle('on', open);
    if (!open) return;
    this.html(
      this.el['dialog-panel'],
      `${icon ? `<div class="hero"><i class="gi gi-${icon}"></i></div>` : ''}<h2>${iconize(esc(icon ? noEmoji(title) : title))}</h2><p>${iconize(esc(text))}</p><div class="btns">${buttons
        .map((b) => `<button class="${b.primary ? 'primary' : ''}" data-act="${b.act}">${iconize(esc(b.label))}</button>`)
        .join('')}</div>`,
    );
  }

  flash(): void {
    const f = this.el.flash;
    f.classList.remove('on');
    void f.offsetWidth;
    f.classList.add('on');
  }

  setFade(a: number): void {
    this.el.fade.style.opacity = a.toFixed(3);
  }

  update(dt: number): void {
    if (this.bannerLeft > 0 && (this.bannerLeft -= dt) <= 0) this.banner(null);
    if (this.toastGap > 0 && (this.toastGap -= dt) <= 0) this.nextToast();
    for (let i = this.toasts.length - 1; i >= 0; i--) {
      const t = this.toasts[i];
      t.time -= dt;
      if (t.time <= 0) {
        t.el.classList.remove('on');
        const el = t.el;
        setTimeout(() => el.remove(), 300);
        this.toasts.splice(i, 1);
      }
    }
  }
}
