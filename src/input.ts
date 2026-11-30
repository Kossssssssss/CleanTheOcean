import { toView } from './view';

const RADIUS = 60;

/** Плаваючий джойстик (палець або миша) + WASD/стрілки. */
export class Input {
  private keys = new Set<string>();
  private pointerId: number | null = null;
  private ox = 0;
  private oy = 0;
  private jx = 0;
  private jy = 0;
  private readonly base: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  enabled = true;
  /** Короткий клік/дотик без перетягування. */
  onTap: (x: number, y: number) => void = () => {};
  /** Рух миші без натиснутої кнопки (наведення). */
  onHover: (x: number, y: number) => void = () => {};
  private lookId: number | null = null;
  private lookX = 0;
  private lookDX = 0;
  private zoom = 0;
  private downX = 0;
  private downY = 0;
  private downT = 0;
  private moved = false;

  constructor(target: HTMLElement, overlay: HTMLElement) {
    this.base = document.createElement('div');
    this.base.className = 'joy-base';
    this.knob = document.createElement('div');
    this.knob.className = 'joy-knob';
    this.base.appendChild(this.knob);
    overlay.appendChild(this.base);

    addEventListener('keydown', (e) => this.keys.add(e.code));
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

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
      // Права кнопка миші або другий палець — огляд (поворот камери)
      if ((e.pointerType === 'mouse' && e.button === 2) || (this.pointerId !== null && this.lookId === null)) {
        this.lookId = e.pointerId;
        this.lookX = p.x;
        target.setPointerCapture(e.pointerId);
        return;
      }
      if (this.pointerId !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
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
      const p = toView(e.clientX, e.clientY);
      if (e.pointerId === this.lookId) {
        this.lookDX += p.x - this.lookX;
        this.lookX = p.x;
        return;
      }
      if (this.pointerId === null && e.pointerType === 'mouse') this.onHover(p.x, p.y);
      if (e.pointerId !== this.pointerId) return;
      if (Math.hypot(p.x - this.downX, p.y - this.downY) > 12) this.moved = true;
      let dx = p.x - this.ox;
      let dy = p.y - this.oy;
      const len = Math.hypot(dx, dy);
      if (len > RADIUS) {
        dx = (dx / len) * RADIUS;
        dy = (dy / len) * RADIUS;
      }
      this.jx = dx / RADIUS;
      this.jy = -dy / RADIUS;
      this.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId === this.lookId) {
        this.lookId = null;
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

  /** Скільки пікселів протягли для огляду з минулого кадру. */
  takeLook(): number {
    const d = this.lookDX;
    this.lookDX = 0;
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
