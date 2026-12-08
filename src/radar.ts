import boatPng from './assets/ui/ic_boat.png';
import type { TrashItem } from './trash';

/** Скільки метрів довкола водолаза видно на радарі. */
const RANGE = 24;
const TAU = Math.PI * 2;

interface XZ {
  x: number;
  z: number;
}

export interface RadarFrame {
  diver: XZ;
  /** Куди повернутий водолаз (рад, як rotation.y). */
  heading: number;
  /** Куди дивиться камера (рад): верх радара — вперед від камери, як на екрані. */
  yaw: number;
  base: XZ;
  trash: readonly TrashItem[];
  /** Сітки з тваринами; звільнені (rescued[i]) не показуємо. */
  nets: readonly XZ[];
  rescued: readonly boolean[];
  /** Межі моря: x ∈ [−halfWidth, halfWidth], z ∈ [0, maxZ]. */
  halfWidth: number;
  maxZ: number;
  /** Час повертатись (кисень, повний мішок): човен блимає. */
  urgent: boolean;
}

/**
 * Радар справа вгорі: водолаз у центрі, верх — куди дивиться камера.
 * Сміття — жовті крапки, човен і тварини в сітках — значки; ті, що далі за огляд, стоять на краю в їхньому напрямку.
 */
export class Radar {
  private readonly g: CanvasRenderingContext2D;
  /** Білий човен з ic_boat.png (маска → колір). */
  private readonly boat = document.createElement('canvas');
  private size = 0;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.g = canvas.getContext('2d')!;
    const img = new Image();
    img.onload = () => {
      this.boat.width = this.boat.height = 48;
      const b = this.boat.getContext('2d')!;
      b.drawImage(img, 0, 0, 48, 48);
      b.globalCompositeOperation = 'source-in';
      b.fillStyle = '#fff';
      b.fillRect(0, 0, 48, 48);
    };
    img.src = boatPng;
    // Розмір — із CSS (на телефоні менший); міряємо лише при зміні, не щокадру
    new ResizeObserver(() => {
      this.size = canvas.clientWidth;
      this.dpr = Math.min(2, devicePixelRatio || 1);
      canvas.width = canvas.height = Math.round(this.size * this.dpr);
    }).observe(canvas);
  }

  draw(f: RadarFrame): void {
    const s = this.size;
    if (!s) return;
    const g = this.g;
    const c = s / 2;
    const k = (c - 4) / RANGE; // пікселів на метр
    const fx = Math.sin(f.yaw);
    const fz = Math.cos(f.yaw);
    const dx0 = f.diver.x;
    const dz0 = f.diver.z;
    // Світ → радар: праворуч від камери (−fz, fx), угору — вперед (fx, fz)
    const px = (x: number, z: number) => c + k * (-fz * (x - dx0) + fx * (z - dz0));
    const py = (x: number, z: number) => c - k * (fx * (x - dx0) + fz * (z - dz0));
    const t = performance.now() / 1000;

    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, s, s);
    g.save();
    g.beginPath();
    g.arc(c, c, c - 1, 0, TAU);
    g.clip();
    // За межами моря (берег, кінець) — темніше
    g.fillStyle = 'rgba(2, 14, 24, 0.82)';
    g.fillRect(0, 0, s, s);
    const d = this.dpr;
    g.setTransform(d * k * -fz, d * k * -fx, d * k * fx, d * k * -fz, d * px(0, 0), d * py(0, 0));
    g.fillStyle = 'rgba(16, 78, 112, 0.78)';
    g.fillRect(-f.halfWidth, 0, f.halfWidth * 2, f.maxZ);
    g.setTransform(d, 0, 0, d, 0, 0);
    // Кільце на половині огляду
    g.strokeStyle = 'rgba(160, 235, 255, 0.16)';
    g.lineWidth = 1;
    g.beginPath();
    g.arc(c, c, (c - 4) / 2, 0, TAU);
    g.stroke();

    // Сміття
    const r2 = RANGE * RANGE;
    const dot = (fill: string, special: boolean) => {
      g.fillStyle = fill;
      g.beginPath();
      for (const it of f.trash) {
        if (it.state !== 'idle' || !it.special !== !special) continue;
        const ddx = it.pos.x - dx0;
        const ddz = it.pos.z - dz0;
        if (ddx * ddx + ddz * ddz > r2) continue;
        const x = px(it.pos.x, it.pos.z);
        const y = py(it.pos.x, it.pos.z);
        g.moveTo(x + 1.5, y);
        g.arc(x, y, 1.5, 0, TAU);
      }
      g.fill();
    };
    dot('rgba(255, 255, 255, 0.4)', true); // важке сміття й нафта — потрібне спорядження
    dot('#ffd166', false);
    g.restore();

    // Значок; далі за огляд — на краю радара
    const edge = c - 9;
    const place = (x: number, z: number) => {
      let ax = px(x, z) - c;
      let ay = py(x, z) - c;
      const l = Math.hypot(ax, ay);
      const far = l > edge;
      if (far) {
        ax *= edge / l;
        ay *= edge / l;
      }
      return [c + ax, c + ay, far] as const;
    };

    // Тварини в сітках: помаранчевий кружок «!» — як над ними у світі
    g.font = `800 9px 'Nunito Variable', system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    f.nets.forEach((n, i) => {
      if (f.rescued[i]) return;
      const [x, y, far] = place(n.x, n.z);
      if (far) {
        // Далеко — лише маленька крапка на краю: кілька тварин в один бік не злипаються в пляму
        g.fillStyle = 'rgb(255, 140, 40)';
        g.strokeStyle = '#fff';
        g.lineWidth = 1;
        g.beginPath();
        g.arc(x, y, 3.2, 0, TAU);
        g.fill();
        g.stroke();
        return;
      }
      const pulse = 0.5 + 0.5 * Math.sin(t * 4 + i);
      g.strokeStyle = `rgba(255, 140, 40, ${0.55 * (1 - pulse)})`;
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(x, y, 6 + 4 * pulse, 0, TAU);
      g.stroke();
      g.fillStyle = 'rgb(255, 140, 40)';
      g.strokeStyle = '#fff';
      g.beginPath();
      g.arc(x, y, 5.5, 0, TAU);
      g.fill();
      g.stroke();
      g.fillStyle = '#fff';
      g.fillText('!', x, y + 0.5);
    });

    // Човен (сміттєприймач): бірюзовий кружок з білим човном
    {
      const [x, y] = place(f.base.x, f.base.z);
      const on = f.urgent ? 0.5 + 0.5 * Math.sin(t * 8) : 0;
      g.fillStyle = on ? `rgb(${Math.round(26 + 229 * on)}, ${Math.round(160 + 49 * on)}, ${Math.round(200 - 98 * on)})` : 'rgb(26, 160, 200)';
      g.strokeStyle = '#fff';
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(x, y, 8, 0, TAU);
      g.fill();
      g.stroke();
      if (this.boat.width) g.drawImage(this.boat, x - 6, y - 6, 12, 12);
    }

    // Водолаз — біла стрілка в центрі, куди він повернутий
    const hx = Math.sin(f.heading);
    const hz = Math.cos(f.heading);
    const a = Math.atan2(-fz * hx + fx * hz, fx * hx + fz * hz);
    g.translate(c, c);
    g.rotate(a);
    g.fillStyle = '#fff';
    g.strokeStyle = 'rgba(4, 26, 42, 0.9)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(0, -6.5);
    g.lineTo(4.8, 5);
    g.lineTo(0, 2.6);
    g.lineTo(-4.8, 5);
    g.closePath();
    g.stroke();
    g.fill();
  }
}
