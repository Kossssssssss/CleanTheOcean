import { iconize } from './emoji';
import { toView, view } from './view';

const RADIUS = 60;
/** Частка радіуса біля центру, де джойстик ще не рухає. */
const DEAD = 0.12;

/**
 * Телефон: ліва половина екрана — джойстик (завжди видно зліва посередині; торкнешся деінде зліва — переїде під палець),
 * права половина — камера (тягни: поворот і нахил), без жодного кружка. Обидва пальці разом; короткий дотик по сміттю — підібрати.
 * ПК: плавання — WASD/стрілки, камера — мишка. Клік по грі захоплює курсор (pointer lock),
 * далі камера крутиться від руху миші, клік — по сміттю під прицілом. Біля кошика курсор лишається захопленим,
 * а мишка водить намальований курсор по магазину. Esc повертає курсор.
 */
export class Input {
  private keys = new Set<string>();
  private pointerId: number | null = null;
  private ox = 0;
  private oy = 0;
  private jx = 0;
  private jy = 0;
  private readonly base: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  private readonly cross: HTMLDivElement;
  private readonly moveLabel: HTMLElement;
  /** Де джойстик стоїть, коли його не чіпають. */
  private homeX = 0;
  private homeY = 0;
  private lookDownX = 0;
  private lookDownY = 0;
  private lookDownT = 0;
  private lookMoved = false;
  private readonly lockHint: HTMLDivElement;
  private lockHintText = '';
  enabled = true;
  /** Чи можна зараз захопити курсор (не на паузі, не в діалозі). Ставить main.ts. */
  canLock = true;
  /** Короткий клік/дотик без перетягування. */
  onTap: (x: number, y: number) => void = () => {};
  /**
   * Клік намальованим курсором біля кошика (координати вікна, clientX/Y). Повертає false, якщо під курсором
   * немає кнопки — тоді клік іде в гру, як звичайний onTap у цій точці.
   */
  onUiClick: (x: number, y: number) => boolean = () => false;
  private ui = false;
  private readonly vcursor: HTMLDivElement;
  private vx = 0;
  private vy = 0;
  private vhover: Element | null = null;
  /** Рух миші без натиснутої кнопки (наведення). */
  onHover: (x: number, y: number) => void = () => {};
  private lookId: number | null = null;
  private lookX = 0;
  private lookY = 0;
  private lookDX = 0;
  private lookDY = 0;
  /** Для фільтра хибних стрибків миші: коли захопили курсор і розмах останньої прийнятої події. */
  private lockedAt = 0;
  private lastMove = 0;
  private zoom = 0;
  private mouseDown = false;
  private downX = 0;
  private downY = 0;
  private downT = 0;
  private moved = false;
  private everLocked = false;
  /** Курсор відпустила гра (магазин, діалог), а не гравець через Esc — захоплюємо знову самі, без кліку. */
  private relockWanted = false;
  private releasing = false;
  private lockAt = -1e9;
  /** false — браузер/сайт не дає захопити курсор; тоді лишається огляд правою кнопкою і Q/R. */
  lockAvailable = true;

  constructor(
    private readonly target: HTMLElement,
    overlay: HTMLElement,
    /** Слухачі знімаються, коли гра перебудовується для іншого моря. */
    signal: AbortSignal,
  ) {
    const on = { signal };
    this.base = document.createElement('div');
    this.base.className = 'joy-base';
    this.knob = document.createElement('div');
    this.knob.className = 'joy-knob';
    this.moveLabel = document.createElement('small');
    this.moveLabel.className = 'pad-label';
    this.base.append(this.knob, this.moveLabel);
    this.cross = document.createElement('div');
    this.cross.className = 'crosshair';
    this.lockHint = document.createElement('div');
    this.lockHint.className = 'lock-hint';
    this.vcursor = document.createElement('div');
    this.vcursor.className = 'vcursor';
    this.vcursor.innerHTML =
      '<svg viewBox="0 0 20 24" aria-hidden="true"><path d="M2 2v17l4.6-4.3 3 6.8 3.2-1.4-3-6.7H16z"/></svg>';
    overlay.append(this.base, this.cross, this.lockHint, this.vcursor);
    // На сенсорному екрані джойстик видно завжди — одразу ясно, де плисти
    if (matchMedia('(pointer: coarse)').matches) this.base.classList.add('home');

    addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      // Натискання клавіші — теж жест користувача: як почав плисти клавішами, курсор захоплюється й без кліку
      // (повтори затиснутої клавіші теж рахуються — спрацює й тоді, коли відплив від кошика з магазином)
      if (MOVE_KEYS.has(e.code)) this.lock();
    }, on);
    addEventListener('keyup', (e) => this.keys.delete(e.code), on);
    addEventListener('blur', () => this.keys.clear(), on);
    document.addEventListener('pointerlockchange', () => {
      this.lockAt = -1e9;
      if (this.locked) this.everLocked = this.relockWanted = true;
      else if (this.releasing) this.releasing = false;
      else this.relockWanted = false; // Esc чи інше вікно — гравець сам забрав курсор, не нав'язуємо
      this.showCursor();
      this.lookDX = this.lookDY = 0;
      this.lockedAt = performance.now();
      this.lastMove = 0;
    }, on);
    document.addEventListener('pointerlockerror', () => {
      this.lockAt = -1e9;
      this.relockWanted = false; // без кліку браузер не дав — далі підказка «клацни»
      if (!this.everLocked) this.lockAvailable = false;
    }, on);

    // Свайп не прокручує сторінку й не гортає історію (у Safari touch-action діє не завжди) — гортаються лише панелі
    document.addEventListener(
      'touchmove',
      (e) => {
        if (!(e.target as Element).closest?.('.panel')) e.preventDefault();
      },
      { passive: false, signal },
    );
    target.addEventListener('contextmenu', (e) => e.preventDefault(), on);
    target.addEventListener(
      'wheel',
      (e) => {
        this.zoom += e.deltaY;
        e.preventDefault();
      },
      { passive: false, signal },
    );
    // Усі координати — у системі гри (на повернутому екрані телефона вони не збігаються з clientX/Y)
    target.addEventListener('pointerdown', (e) => {
      const p = toView(e.clientX, e.clientY);
      if (e.pointerType === 'mouse') {
        if (e.button === 0) {
          // Курсор захоплено — клацаємо туди, куди дивиться приціл (центр екрана)
          if (this.locked) {
            // Біля кошика курсор лишається захопленим: клацаємо намальованим курсором по магазину
            if (this.ui) {
              if (!this.onUiClick(this.vx, this.vy)) {
                const v = toView(this.vx, this.vy);
                this.onTap(v.x, v.y);
              }
              this.placeCursor(); // магазин перемалювався — підсвітити нову кнопку під курсором
              return;
            }
            return this.onTap(view.w / 2, view.h / 2);
          }
          this.mouseDown = true;
          this.downX = p.x;
          this.downY = p.y;
          this.downT = performance.now();
          this.moved = false;
          this.lock();
        } else if (e.button === 2 && !this.locked) {
          // Запасний огляд, якщо курсор не захоплено (наприклад, сайт не дозволяє)
          this.lookId = e.pointerId;
          this.lookX = p.x;
          this.lookY = p.y;
          target.setPointerCapture(e.pointerId);
        }
        return;
      }
      // Права половина — камера (поворот і нахил)
      if (p.x >= view.w / 2) {
        if (this.lookId !== null) return;
        this.lookId = e.pointerId;
        this.lookX = this.lookDownX = p.x;
        this.lookY = this.lookDownY = p.y;
        this.lookDownT = performance.now();
        this.lookMoved = false;
        target.setPointerCapture(e.pointerId);
        return;
      }
      // Ліва половина — джойстик
      if (this.pointerId !== null) return;
      this.pointerId = e.pointerId;
      this.downX = p.x;
      this.downY = p.y;
      this.downT = performance.now();
      this.moved = false;
      // Біля джойстика — він лишається на місці й одразу відхиляється; деінде зліва — переїжджає під палець
      const near = Math.hypot(p.x - this.homeX, p.y - this.homeY) <= RADIUS * 1.2;
      this.ox = near ? this.homeX : p.x;
      this.oy = near ? this.homeY : p.y;
      this.placeBase(this.ox, this.oy);
      this.base.classList.add('on');
      this.stick(p);
      target.setPointerCapture(e.pointerId);
    }, on);
    target.addEventListener('pointermove', (e) => {
      if (this.locked) {
        // Chrome (особливо на Windows) іноді віддає хибний стрибок movementX/Y на сотні пікселів —
        // камеру тоді «проносить» на пів оберту. Ігноруємо перші миті після захоплення й поодинокий
        // різкий сплеск; справжній швидкий рух наростає поступово, тож наступна подія вже пройде.
        const m = Math.max(Math.abs(e.movementX), Math.abs(e.movementY));
        const spike = m > 120 && m > this.lastMove * 4 + 40;
        this.lastMove = m;
        if (spike || performance.now() - this.lockedAt < 80) return;
        if (this.ui) {
          // Курсор упирається в край вікна — далі крутиться камера
          const x = this.vx + e.movementX;
          const y = this.vy + e.movementY;
          this.vx = Math.min(innerWidth - 1, Math.max(0, x));
          this.vy = Math.min(innerHeight - 1, Math.max(0, y));
          this.lookDX += x - this.vx;
          this.lookDY += y - this.vy;
          this.placeCursor();
          return;
        }
        this.lookDX += e.movementX;
        this.lookDY += e.movementY;
        return;
      }
      const p = toView(e.clientX, e.clientY);
      if (e.pointerId === this.lookId) {
        this.lookDX += p.x - this.lookX;
        this.lookDY += p.y - this.lookY;
        this.lookX = p.x;
        this.lookY = p.y;
        if (Math.hypot(p.x - this.lookDownX, p.y - this.lookDownY) > 12) this.lookMoved = true;
        return;
      }
      if (e.pointerType === 'mouse') {
        if (this.mouseDown && Math.hypot(p.x - this.downX, p.y - this.downY) > 12) this.moved = true;
        this.onHover(p.x, p.y);
        return;
      }
      if (e.pointerId !== this.pointerId) return;
      if (Math.hypot(p.x - this.downX, p.y - this.downY) > 12) this.moved = true;
      this.stick(p);
    }, on);
    const end = (e: PointerEvent) => {
      if (e.pointerId === this.lookId) {
        this.lookId = null;
        // Короткий дотик справа без перетягування — підібрати сміття
        if (e.pointerType !== 'mouse' && e.type === 'pointerup' && !this.lookMoved && performance.now() - this.lookDownT < 400) {
          this.onTap(this.lookDownX, this.lookDownY);
        }
        return;
      }
      if (e.pointerType === 'mouse') {
        // Перший клік, що захоплює курсор, теж підбирає сміття під ним
        if (this.mouseDown && e.type === 'pointerup' && !this.moved && performance.now() - this.downT < 400) {
          this.onTap(this.downX, this.downY);
        }
        this.mouseDown = false;
        return;
      }
      if (e.pointerId !== this.pointerId) return;
      if (e.type === 'pointerup' && !this.moved && performance.now() - this.downT < 400) {
        const p = toView(e.clientX, e.clientY);
        this.onTap(p.x, p.y);
      }
      this.pointerId = null;
      this.jx = this.jy = 0;
      this.base.classList.remove('on');
      this.placeBase(this.homeX, this.homeY);
      this.knob.style.transform = 'translate(-50%, -50%)';
    };
    target.addEventListener('pointerup', end, on);
    target.addEventListener('pointercancel', end, on);
  }

  /** Джойстик за точкою пальця p (у координатах гри). */
  private stick(p: { x: number; y: number }): void {
    let dx = p.x - this.ox;
    let dy = p.y - this.oy;
    let len = Math.hypot(dx, dy);
    if (len > RADIUS) {
      // Основа тягнеться за пальцем: щоб розвернутись, не треба вести палець назад через увесь круг
      dx = (dx / len) * RADIUS;
      dy = (dy / len) * RADIUS;
      len = RADIUS;
      this.ox = p.x - dx;
      this.oy = p.y - dy;
      this.placeBase(this.ox, this.oy);
    }
    // Мертва зона в центрі (палець тремтить), далі — плавно до повної швидкості
    const m = len / RADIUS;
    const s = m < DEAD ? 0 : (m - DEAD) / (1 - DEAD) / Math.max(m, 1e-6);
    this.jx = (dx / RADIUS) * s;
    this.jy = (-dy / RADIUS) * s;
    this.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  }

  private placeBase(x: number, y: number): void {
    this.base.style.left = `${x}px`;
    this.base.style.top = `${y}px`;
  }

  /** Поставити джойстик зліва посередині. Викликати на старті й на resize. */
  layout(): void {
    this.homeX = Math.min(170, Math.max(100, view.w * 0.14));
    // Посередині висоти, але нижче кнопки автосітки (вона над джойстиком, див. style.css) і не впритул до низу
    this.homeY = Math.min(Math.max(view.h * 0.5, 200), view.h - RADIUS - 16);
    if (this.pointerId === null) this.placeBase(this.homeX, this.homeY);
  }

  /** Підпис під джойстиком. */
  setLabel(move: string): void {
    this.moveLabel.textContent = move;
  }

  /** Курсор захоплено — камера йде за мишкою. */
  get locked(): boolean {
    return document.pointerLockElement === this.target;
  }

  /**
   * ПК біля кошика: курсор не відпускаємо (CrazyGames — курсор захоплений усю гру), а мишка водить
   * намальований курсор по магазину. Ставить main.ts щокадру.
   */
  set uiMode(on: boolean) {
    if (on === this.ui) return;
    this.ui = on;
    if (on) {
      // Починаємо з прицілу — курсор з'являється там, куди гравець і так дивиться
      this.vx = innerWidth / 2;
      this.vy = innerHeight / 2;
    }
    this.showCursor();
  }

  private showCursor(): void {
    const ui = this.ui && this.locked;
    this.cross.classList.toggle('on', this.locked && !this.ui);
    this.vcursor.classList.toggle('on', ui);
    if (ui) this.placeCursor();
    else this.hover(null);
  }

  private placeCursor(): void {
    this.vcursor.style.transform = `translate(${this.vx}px, ${this.vy}px)`;
    const el = document.elementFromPoint(this.vx, this.vy)?.closest('button:not(:disabled)') ?? null;
    this.hover(el);
  }

  /** Кнопка під намальованим курсором підсвічується, як під справжнім (:hover тут не спрацює). */
  private hover(el: Element | null): void {
    if (el === this.vhover) return;
    this.vhover?.classList.remove('vhover');
    el?.classList.add('vhover');
    this.vhover = el;
  }

  lock(): void {
    // Запит уже в дорозі (відповідь приходить подією) — не повторюємо щокадру
    if (this.locked || performance.now() - this.lockAt < 1000 || !this.canLock || !this.target.requestPointerLock) return;
    this.lockAt = performance.now();
    try {
      // Може відмовити (iframe без дозволу, щойно натиснули Esc) — тоді лишається огляд правою кнопкою
      const r = this.target.requestPointerLock() as unknown as Promise<void> | undefined;
      r?.catch?.(() => {});
    } catch {
      this.lockAt = -1e9; // не підтримується
    }
  }

  /** Повернути курсор (діалог, магазин біля кошика). */
  unlock(): void {
    if (!this.locked) return;
    this.releasing = true;
    document.exitPointerLock();
  }

  /**
   * Знову захопити курсор, якщо його відпускала гра. Браузер дозволяє це без кліку,
   * коли курсор звільнили через exitPointerLock(); не дозволить — покажемо підказку.
   */
  relock(): void {
    if (this.relockWanted) this.lock();
  }

  /** Курсор ось-ось захопиться знову сам — підказка «клацни» не потрібна. */
  get relocking(): boolean {
    return this.relockWanted && !this.locked;
  }

  /** Підказка «клацни, щоб керувати камерою»; null — сховати. */
  setLockHint(text: string | null): void {
    if (text !== null && this.lockHintText !== text) this.lockHint.innerHTML = iconize((this.lockHintText = text));
    this.lockHint.classList.toggle('on', text !== null);
  }

  /** Скільки пікселів протягли/провели мишкою для огляду з минулого кадру. */
  takeLook(): { x: number; y: number } {
    const d = { x: this.lookDX, y: this.lookDY };
    this.lookDX = this.lookDY = 0;
    return d;
  }

  takeZoom(): number {
    const z = this.zoom;
    this.zoom = 0;
    return z;
  }

  /** Водолаз пливе джойстиком (а не клавішами). */
  get stickOn(): boolean {
    return this.jx !== 0 || this.jy !== 0;
  }

  /** Поворот камери клавішами: R — праворуч (+1), Q — ліворуч (−1). */
  get turn(): number {
    return (this.keys.has('KeyR') ? 1 : 0) - (this.keys.has('KeyQ') ? 1 : 0);
  }

  get vector(): { x: number; y: number } {
    if (!this.enabled) return { x: 0, y: 0 };
    const k = this.keys;
    let x = this.jx + (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    let y = this.jy + (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const len = Math.hypot(x, y);
    if (len > 1) {
      x /= len;
      y /= len;
    }
    return { x, y };
  }
}

/** Клавіші руху: натиснув — курсор захоплюється для огляду мишкою. */
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
