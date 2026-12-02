// Логічний екран гри. Гра лише горизонтальна: якщо телефон тримають вертикально,
// увесь #app (canvas + HUD) повертається на 90° за годинниковою стрілкою, а ширина й висота міняються місцями.

const touch = matchMedia('(pointer: coarse)').matches;

export const view = { w: innerWidth, h: innerHeight, rotated: false };

/** Перерахувати розмір і поворот. Викликати на старті й на кожен resize. */
export function updateView(app: HTMLElement): void {
  const pw = innerWidth;
  const ph = innerHeight;
  const rotated = touch && ph > pw;
  view.rotated = rotated;
  view.w = rotated ? ph : pw;
  view.h = rotated ? pw : ph;
  const s = app.style;
  if (rotated) {
    s.width = `${ph}px`;
    s.height = `${pw}px`;
    s.transformOrigin = '0 0';
    s.transform = `translateX(${pw}px) rotate(90deg)`;
  } else {
    s.width = s.height = s.transformOrigin = s.transform = '';
  }
  app.classList.toggle('rotated', rotated);
  app.classList.toggle('narrow', view.w <= 480);
  app.classList.toggle('short', view.h <= 480);
}

/** Координати події (clientX/Y) → координати всередині гри. */
export function toView(x: number, y: number): { x: number; y: number } {
  return view.rotated ? { x: y, y: innerWidth - x } : { x, y };
}
