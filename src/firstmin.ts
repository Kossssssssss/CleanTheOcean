// Аналітика першої хвилини (ROADMAP 6.5 B3–B5): що саме робить новий гравець і де застрягає.
// Події fm_* — лише в першій сесії нового гравця (ще без збереження), кожна раз, з t — секунди від першого кадру.
// fm_tick — зріз стану на 15/30/45/60/90/120 с. Секунди без вводу й FPS рахуються для всіх (їх бере й exit).
// Як і решта аналітики — жодних id; у dev, з ?debug чи ?noanalytics telemetry нічого не відправляє.

import { telemetry } from './telemetry';

type Data = Record<string, string | number | boolean | null>;

/** Коли знімати зріз fm_tick, с від першого кадру. */
const TICKS = [15, 30, 45, 60, 90, 120];
/** Зріз, що запізнився більше ніж на стільки секунд (вкладку ховали), пропускаємо: він був би вже не про ту мить. */
const TICK_LATE = 5;
/** За скільки секунд рахувати «поточний» FPS. */
const FPS_WINDOW = 5_000;
/** Перерва між кадрами, після якої FPS рахуємо заново (вкладку ховали — кадрів не було). */
const GAP = 1_000;

const now = (): number => performance.now();

/** Пишемо fm_* (перша сесія нового гравця). */
let on = false;
/** Перший кадр гри (0 — ще не було). */
let t0 = 0;
const done = new Set<string>();
/** Наступний зріз у TICKS. */
let tick = 0;
let tickFrames = 0;
let tickAt = 0;
let winFrames = 0;
let winAt = 0;
let lastFrame = 0;
let fpsNow = 0;
let lastInput = now();
/** Скільки сміття підібрано за сесію (рукою й автосіткою). */
let picked = 0;
/** ft (секунди від першого кадру) — лише в першому exit нового гравця: це і є його «вийшов на N-й секунді». */
let firstExit = true;

const mark = (): void => {
  lastInput = now();
};
for (const ev of ['keydown', 'pointerdown', 'pointermove', 'wheel']) addEventListener(ev, mark, { capture: true, passive: true });

const fps = (): number => {
  if (fpsNow) return Math.round(fpsNow);
  const span = now() - winAt;
  return span > 500 ? Math.round((winFrames * 1000) / span) : 0;
};

export const firstMin = {
  /** Перший кадр гри. fresh — новий гравець: для нього пишемо fm_*. Між морями не перезапускається. */
  begin(fresh: boolean): void {
    if (t0) return;
    t0 = winAt = tickAt = lastFrame = now();
    on = fresh;
  },

  /** Секунди від першого кадру (з десятими). */
  get t(): number {
    return t0 ? Math.round((now() - t0) / 100) / 10 : 0;
  },

  /** Подія першої сесії нового гравця: кожна раз. */
  once(ev: string, data?: Data): void {
    if (!on || done.has(ev)) return;
    done.add(ev);
    telemetry.track(ev, { t: this.t, ...data });
  },

  /** Підібрано сміття; how — click | key | goto | net. Перше — fm_pick. */
  pick(how: string, n = 1): void {
    picked += n;
    this.once('fm_pick', { how });
  },

  /** Секунд без жодного вводу. */
  idle(): number {
    return Math.round((now() - lastInput) / 1000);
  },

  /**
   * Щокадру. active — гравець пливе чи крутить камеру (затиснута клавіша чи нерухомий палець на джойстику — теж ввід,
   * хоч подій і немає). snap — стан гри для зрізу (кличеться лише в момент зрізу).
   */
  frame(active: boolean, snap: () => Data): void {
    const n = now();
    if (active) lastInput = n;
    if (n - lastFrame > GAP) {
      winFrames = tickFrames = 0;
      winAt = tickAt = n;
    }
    lastFrame = n;
    winFrames++;
    tickFrames++;
    if (n - winAt >= FPS_WINDOW) {
      fpsNow = (winFrames * 1000) / (n - winAt);
      winFrames = 0;
      winAt = n;
    }
    if (!on || tick >= TICKS.length) return;
    const t = (n - t0) / 1000;
    if (t < TICKS[tick]) return;
    let i = tick;
    while (i + 1 < TICKS.length && t >= TICKS[i + 1]) i++;
    tick = i + 1;
    if (t - TICKS[i] <= TICK_LATE) {
      const f = n - tickAt > 500 ? Math.round((tickFrames * 1000) / (n - tickAt)) : fps();
      telemetry.track('fm_tick', { t: TICKS[i], picked, idle: this.idle(), fps: f, ...snap() });
    }
    tickFrames = 0;
    tickAt = n;
  },

  /** Подробиці для exit: секунди без вводу, FPS, підібрано за сесію; ft — лише в першому exit нового гравця. */
  exit(): Data {
    if (!t0) return {};
    const d: Data = { idle: this.idle(), fps: fps(), picked };
    if (on && firstExit) {
      firstExit = false;
      d.ft = this.t;
    }
    return d;
  },
};
