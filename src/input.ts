import { toView, view } from './view';

const RADIUS = 60;
/** Частка радіуса біля центру, де джойстик ще не рухає. */
const DEAD = 0.12;

/**
 * Телефон: плаваючий джойстик (один палець), огляд — другий палець.
 * ПК: плавання — WASD/стрілки, камера — мишка. Клік по грі захоплює курсор (pointer lock),
 * далі камера крутиться від руху миші, клік — по сміттю під прицілом. Esc повертає курсор.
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
  private readonly lockHint: HTMLDivElement;
  enabled = true;
  /** Чи можна зараз захопити курсор (не на паузі, не в діалозі). Ставить main.ts. */
  canLock = true;
  /** Короткий клік/дотик без перетягування. */
  onTap: (x: number, y: number) => void = () => {};
  /** Рух миші без натиснутої кнопки (наведення). */
  onHover: (x: number, y: number) => void = () => {};
  private lookId: number | null = null;
  private lookX = 0;
  private lookY = 0;
  private lookDX = 0;
  private lookDY = 0;
  private zoom = 0;
  private mouseDown = false;
  private downX = 0;
  private downY = 0;
  private downT = 0;
  private moved = false;
  private everLocked = false;
  /** false — браузер/сайт не дає захопити курсор; тоді лишається огляд правою кнопкою і Q/R. */
  lockAvailable = true;

  constructor(
    private readonly target: HTMLElement,
    overlay: HTMLElement,
  ) {
    this.base = document.createElement('div');
    this.base.className = 'joy-base';
    this.knob = document.createElement('div');
    this.knob.className = 'joy-knob';
    this.base.appendChild(this.knob);
    this.cross = document.createElement('div');
    this.cross.className = 'crosshair';
    this.lockHint = document.createElement('div');
    this.lockHint.className = 'lock-hint';
    overlay.append(this.base, this.cross, this.lockHint);

    addEventListener('keydown', (e) => this.keys.add(e.code));
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    document.addEventListener('pointerlockchange', () => {
      if (this.locked) this.everLocked = true;
      this.cross.classList.toggle('on', this.locked);
      this.lookDX = this.lookDY = 0;
    });
    document.addEventListener('pointerlockerror', () => {
      if (!this.everLocked) this.lockAvailable = false;
    });

    target.addEventListener('contextmenu', (e) => e.preventDefault());
    target.addEventListener(
      'wheel',
      (e) => {
        this.zoom += e.deltaY;
        e.preventDefault();
      },
      { passive: false },
    );
    // Усі координати — у системі гри (на повернутому екрані телефона вони не збігаються з clientX/Y)
    target.addEventListener('pointerdown', (e) => {
      const p = toView(e.clientX, e.clientY);
      if (e.pointerType === 'mouse') {
        if (e.button === 0) {
          // Курсор захоплено — клацаємо туди, куди дивиться приціл (центр екрана)
          if (this.locked) return this.onTap(view.w / 2, view.h / 2);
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
      // Другий палець — огляд (поворот і нахил камери)
      if (this.pointerId !== null && this.lookId === null) {
        this.lookId = e.pointerId;
        this.lookX = p.x;
        this.lookY = p.y;
        target.setPointerCapture(e.pointerId);
        return;
      }
      if (this.pointerId !== null) return;
      this.pointerId = e.pointerId;
      this.ox = this.downX = p.x;
      this.oy = this.downY = p.y;
      this.downT = performance.now();
      this.moved = false;
      this.base.style.left = `${p.x}px`;
      this.base.style.top = `${p.y}px`;
      this.base.classList.add('on');
      this.knob.style.transform = 'translate(-50%, -50%)';
      target.setPointerCapture(e.pointerId);
    });
    target.addEventListener('pointermove', (e) => {
      if (this.locked) {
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
        return;
      }
      if (e.pointerType === 'mouse') {
        if (this.mouseDown && Math.hypot(p.x - this.downX, p.y - this.downY) > 12) this.moved = true;
        this.onHover(p.x, p.y);
        return;
      }
      if (e.pointerId !== this.pointerId) return;
      if (Math.hypot(p.x - this.downX, p.y - this.downY) > 12) this.moved = true;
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
        this.base.style.left = `${this.ox}px`;
        this.base.style.top = `${this.oy}px`;
      }
      // Мертва зона в центрі (палець тремтить), далі — плавно до повної швидкості
      const m = len / RADIUS;
      const s = m < DEAD ? 0 : (m - DEAD) / (1 - DEAD) / Math.max(m, 1e-6);
      this.jx = (dx / RADIUS) * s;
      this.jy = (-dy / RADIUS) * s;
      this.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId === this.lookId) {
        this.lookId = null;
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
    };
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  }

  /** Курсор захоплено — камера йде за мишкою. */
  get locked(): boolean {
    return document.pointerLockElement === this.target;
  }

  lock(): void {
    if (this.locked || !this.canLock || !this.target.requestPointerLock) return;
    try {
      // Може відмовити (iframe без дозволу, щойно натиснули Esc) — тоді лишається огляд правою кнопкою
      const r = this.target.requestPointerLock() as unknown as Promise<void> | undefined;
      r?.catch?.(() => {});
    } catch {
      /* не підтримується */
    }
  }

  /** Повернути курсор (діалог, магазин біля кошика). */
  unlock(): void {
    if (this.locked) document.exitPointerLock();
  }

  /** Підказка «клацни, щоб керувати камерою»; null — сховати. */
  setLockHint(text: string | null): void {
    if (text !== null && this.lockHint.textContent !== text) this.lockHint.textContent = text;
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
