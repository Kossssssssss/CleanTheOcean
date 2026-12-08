import { audio } from './audio';
import { iconize } from './emoji';

/** Що показує підказка зараз. */
export interface CoachView {
  /** HTML іконки: svg або клавіші (див. ICON, keys()). */
  icon: string;
  text: string;
  /** Другий рядок — уточнення чи лічильник. */
  sub?: string;
  /** CSS-селектор елемента інтерфейсу, який підсвітити пульсуючою рамкою. */
  focus?: string | null;
}

export interface Step {
  id: string;
  /** Крок вступу: під підказкою — крапки прогресу. */
  core?: boolean;
  /** Чи можна показати зараз (інакше — чекає). */
  when?: () => boolean;
  /** Ціль виконано. */
  done: () => boolean;
  view: () => CoachView;
  /** Коли крок з'являється на екрані. */
  start?: () => void;
  /** Куди показати стрілкою над водолазом: до човна чи до найближчого сміття. */
  arrow?: () => 'base' | 'trash' | null;
  /** Порада про магазин: далеко від кошика — лише коротко (оголошення), біля кошика — до max. */
  shop?: boolean;
  /** done() зараховуємо не раніше, ніж підказка провисить стільки секунд. */
  min?: number;
  /** Підказка сама зникає після стількох секунд (біля кошика — для shop). */
  max?: number;
  /** Не записувати в збереження. */
  temp?: boolean;
}

/** Скільки секунд порада про магазин висить, поки водолаз далеко від кошика. */
const ANNOUNCE = 4.5;
/** Галочка «виконано» перед тим, як підказка зникне. */
const OK_TIME = 0.5;
const OUT_TIME = 0.2;
const GAP = 0.1;

const svg = (body: string, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;

/** Мінімалістичні лінійні іконки в одному стилі (колір — currentColor). Решта — картинки гри, ті самі, що в магазині (gi-… у style.css). */
export const ICON = {
  mouse: svg('<rect x="6" y="3" width="12" height="18" rx="6"/><path d="M12 3v6"/><path class="lb" d="M12 3.3A5.7 5.7 0 0 0 6.3 9H12z"/>', 'mouse'),
  mouseLook: svg('<rect x="6" y="3" width="12" height="18" rx="6"/><path d="M12 3v6"/>', 'mouse look'),
  joystick: svg('<circle cx="12" cy="12" r="9"/><circle class="knob" cx="12" cy="12" r="3.6"/>', 'joy'),
  swipe: svg('<path d="M4 12h16M7 9l-3 3 3 3M17 9l3 3-3 3"/><circle class="dot" cx="12" cy="12" r="2.6"/>', 'swipe'),
  tap: svg('<circle class="dot" cx="12" cy="12" r="3"/><circle class="ring" cx="12" cy="12" r="8"/>', 'tap'),
  o2: '<i class="gi gi-up-oxygen emo rise"></i>',
  deliver: '<i class="gi gi-boat emo drop"></i>',
  coin: '<i class="gi gi-coin emo"></i>',
  upgrade: svg('<path d="M7 12.5l5-5 5 5M7 17.5l5-5 5 5"/>', 'up'),
  waves: '<i class="gi gi-waves emo"></i>',
  cleaner: '<i class="gi gi-cleaner emo"></i>',
  anchor: '<i class="gi gi-anchor emo"></i>',
  map: '<i class="gi gi-map emo"></i>',
  net: '<i class="gi gi-up-magnet emo"></i>',
  cold: '<i class="gi gi-cold emo"></i>',
  balloon: '<i class="gi gi-up-lift emo"></i>',
  lamp: '<i class="gi gi-up-lamp emo"></i>',
  wreck: '<i class="gi gi-wreck emo"></i>',
  down: '<i class="gi gi-up-deep emo sink"></i>',
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 'check'),
};

/**
 * Підписи клавіш за розкладкою гравця: на французькій AZERTY фізичні WASD — це ZQSD.
 * Лише латинські літери (на кирилиці лишаємо WASD — так їх і знають). Без Keyboard API (Firefox, Safari, iframe) — як є.
 */
const keyLabels: Record<string, string> = {};
(navigator as Navigator & { keyboard?: { getLayoutMap(): Promise<Map<string, string>> } }).keyboard
  ?.getLayoutMap()
  .then((m) => {
    for (const [code, v] of m) if (/^[a-z]$/i.test(v)) keyLabels[code] = v.toUpperCase();
  })
  .catch(() => undefined);
/** Підпис клавіші за кодом (KeyW → W, на AZERTY → Z). */
export const keyName = (code: string) => keyLabels[code] ?? code.replace(/^Key/, '');
/** Клавіша, що підсвічується, коли її справді натискають. */
export const key = (code: string) => `<kbd data-k="${code}">${keyName(code)}</kbd>`;
/** Хрестовина W / A S D. */
export const wasd = () => `<span class="keys">${key('KeyW')}${key('KeyA')}${key('KeyS')}${key('KeyD')}</span>`;
/** Стрілки світять ті самі клавіші, що й WASD. */
export const KEY_ALIAS: Record<string, string> = { ArrowUp: 'KeyW', ArrowLeft: 'KeyA', ArrowDown: 'KeyS', ArrowRight: 'KeyD', KeyF: 'KeyE' };

interface Runtime {
  /** Скільки секунд показано (для shop — лише біля кошика). */
  shown: number;
  /** Скільки секунд показано далеко від кошика (shop). */
  away: number;
}

/**
 * Поступовий туторіал: одна коротка підказка за раз, угорі по центру.
 * Кроки йдуть у порядку списку; наступний з'являється, коли попередній виконано (галочка → зникає).
 * Разові поради (tip) мають чергу й показуються перед кроками. Кроки поза вступом (core) теж показуються лише раз.
 */
export class Coach {
  /** Виконано назавжди (зберігається). */
  readonly done: Set<string>;
  onDone: (id: string) => void = () => {};

  private readonly steps: Step[] = [];
  private readonly tips: Step[] = [];
  private readonly rt = new Map<string, Runtime>();
  private cur: Step | null = null;
  private phase: 'show' | 'ok' | 'out' | 'idle' = 'idle';
  private phaseT = 0;
  private gap = 0; // перша картка — одразу, щойно гравець натиснув «Пірнаймо!»
  private tipN = 0;
  private focused: Element | null = null;
  private readonly iconEl: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly subEl: HTMLElement;
  private readonly dotsEl: HTMLElement;
  private readonly cache = new Map<HTMLElement, string>();

  constructor(
    private readonly el: HTMLElement,
    done: string[],
    signal: AbortSignal,
  ) {
    this.done = new Set(done);
    el.innerHTML = `<div class="coach-card"><div class="coach-icon"></div><div class="coach-body"><div class="coach-text"></div><div class="coach-sub"></div></div></div><div class="coach-dots"></div>`;
    this.iconEl = el.querySelector('.coach-icon')!;
    this.textEl = el.querySelector('.coach-text')!;
    this.subEl = el.querySelector('.coach-sub')!;
    this.dotsEl = el.querySelector('.coach-dots')!;
    const press = (e: KeyboardEvent, on: boolean) => {
      const k = KEY_ALIAS[e.code] ?? e.code;
      for (const b of el.querySelectorAll(`kbd[data-k="${k}"]`)) b.classList.toggle('down', on);
    };
    addEventListener('keydown', (e) => press(e, true), { signal });
    addEventListener('keyup', (e) => press(e, false), { signal });
  }

  add(...steps: Step[]): void {
    this.steps.push(...steps);
  }

  /** Разова порада: стає в чергу, зникає сама за `sec` секунд. */
  tip(icon: string, text: string, sec = 5, sub?: string): void {
    this.tips.push({ id: `tip${this.tipN++}`, temp: true, done: () => false, max: sec, view: () => ({ icon, text, sub }) });
  }

  /** Крок, що зараз на екрані (для стрілки й підсвітки цілі у світі). */
  get active(): Step | null {
    return this.phase === 'show' ? this.cur : null;
  }

  isDone(id: string): boolean {
    return this.done.has(id);
  }

  private runtime(s: Step): Runtime {
    let r = this.rt.get(s.id);
    if (!r) this.rt.set(s.id, (r = { shown: 0, away: 0 }));
    return r;
  }

  private eligible(s: Step, atBase: boolean): boolean {
    if (s.when && !s.when()) return false;
    return !s.shop || atBase || this.runtime(s).away < ANNOUNCE;
  }

  private finish(s: Step): void {
    if (s.temp || this.done.has(s.id)) return;
    this.done.add(s.id);
    this.onDone(s.id);
  }

  /** `hidden` — пауза, діалог, непритомність: підказку ховаємо, але не скидаємо. */
  update(dt: number, atBase: boolean, hidden: boolean): void {
    this.el.classList.toggle('hidden', hidden);
    if (hidden) return this.setFocus(null);

    if (this.phase === 'ok' || this.phase === 'out') {
      this.phaseT += dt;
      if (this.phase === 'ok' && this.phaseT >= OK_TIME) this.leave();
      else if (this.phase === 'out' && this.phaseT >= OUT_TIME) {
        this.phase = 'idle';
        this.cur = null;
        this.gap = GAP;
      }
      return;
    }

    if (this.cur) {
      const s = this.cur;
      // Показану підказку не міняємо на іншу, навіть якщо її умова зникла (монети витратили, відплив) — дозріває до max
      const r = this.runtime(s);
      if (s.shop && !atBase) r.away += dt;
      else r.shown += dt;
      if (r.shown >= (s.min ?? 0) && s.done()) {
        this.finish(s);
        this.phase = 'ok';
        this.phaseT = 0;
        this.el.classList.add('ok');
        this.html(this.iconEl, ICON.check);
        this.setFocus(null);
        audio.play('step');
        return;
      }
      if ((s.max !== undefined && r.shown >= s.max) || (s.shop && !atBase && r.away >= ANNOUNCE)) {
        this.finish(s);
        return this.leave();
      }
      return this.render(s);
    }

    if ((this.gap -= dt) > 0) return;
    const next = this.pick(atBase);
    if (!next) return;
    this.cur = next;
    // Поради (не вступ) — разові: показали раз — більше не повертаємо, гравець сам вирішує, що купувати
    if (!next.core) this.finish(next);
    this.phase = 'show';
    next.start?.();
    this.el.classList.remove('ok');
    this.render(next);
    this.el.classList.add('on');
  }

  private pick(atBase: boolean): Step | null {
    if (this.tips.length) return this.tips.shift()!;
    for (const s of this.steps) {
      if (this.done.has(s.id) || !this.eligible(s, atBase)) continue;
      // Ціль уже виконана до показу — тихо зараховуємо й ідемо далі (крім порад, яким треба провисіти min)
      if (!s.min && s.done()) {
        this.finish(s);
        continue;
      }
      return s;
    }
    return null;
  }

  private leave(): void {
    this.phase = 'out';
    this.phaseT = 0;
    this.el.classList.remove('on');
    this.setFocus(null);
  }

  private render(s: Step): void {
    const v = s.view();
    this.html(this.iconEl, v.icon);
    this.html(this.textEl, iconize(v.text));
    this.html(this.subEl, iconize(v.sub ?? ''));
    this.subEl.hidden = !v.sub;
    if (s.core) {
      const core = this.steps.filter((c) => c.core);
      const i = core.indexOf(s);
      this.html(this.dotsEl, core.map((_, k) => `<i class="${k < i ? 'f' : k === i ? 'c' : ''}"></i>`).join(''));
    } else this.html(this.dotsEl, '');
    this.setFocus(v.focus ? document.querySelector(v.focus) : null);
  }

  private setFocus(el: Element | null): void {
    if (el === this.focused) return;
    this.focused?.classList.remove('coach-focus');
    el?.classList.add('coach-focus');
    this.focused = el;
  }

  private html(el: HTMLElement, s: string): void {
    if (this.cache.get(el) === s) return;
    this.cache.set(el, s);
    el.innerHTML = s;
  }
}
