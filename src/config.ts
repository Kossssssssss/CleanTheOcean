// Усі числа для підкручування балансу — тут.

const BASE_WORLD = {
  minZ: -6,
  baseRadius: 6,
  /** Водолаз не піднімається вище за цю висоту (поверхня = 0). */
  surfaceY: -0.8,
  /** Висота зависання над дном: водолаз пливе над самим дном, вище не піднімається. */
  hover: 1.1,
};

/** Де з'являється водолаз: на стільки метрів попереду станції (вздовж z). */
export const SPAWN_Z = 4.5;

export const BAND_COUNT = 4;

export function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

export function bandOf(z: number): number {
  return clamp(Math.floor(z / BAND_LEN), 0, BAND_COUNT - 1);
}

/** Плавне змішування чистоти сусідніх поясів за позицією z. */
export function cleanlinessAt(z: number, bands: number[]): number {
  const bc = clamp(z / BAND_LEN - 0.5, 0, BAND_COUNT - 1);
  const i = Math.floor(bc);
  const j = Math.min(i + 1, BAND_COUNT - 1);
  return bands[i] + (bands[j] - bands[i]) * (bc - i);
}

// ---------- спорядження ----------

const SUIT_MAX = 4;
const DEEP_MAX = 4;

export type UpgradeId = 'oxygen' | 'cargo' | 'speed' | 'magnet' | 'suit' | 'lift' | 'sprayer' | 'lamp' | 'deep';

export interface UpgradeDef {
  id: UpgradeId;
  /**
   * Ціни рівнів, що відкриваються в кожному морі (по порядку REGION_IDS): скільки чисел — стільки нових рівнів.
   * Ціна рівня ≈ дохід за 1–2 пірнання в тому морі; перевірка — `node scripts/balance.ts`.
   */
  costs: number[][];
}

export const UPGRADES: UpgradeDef[] = [
  { id: 'oxygen', costs: [[16, 22, 30, 40, 52, 66, 82, 100], [380, 480], [740, 880], [1100, 1300], [1700]] },
  { id: 'cargo', costs: [[1, 18, 26, 36, 48, 62, 78, 96], [340, 440], [680, 820], [1000, 1200], [1600]] },
  { id: 'speed', costs: [[20, 30, 42, 56, 72, 90], [400, 500], [860], [1250]] },
  { id: 'magnet', costs: [[26, 45, 65, 90, 110, 130], [420, 540], [880], [1300]] },
  // Гідрокостюм з'являється в магазині, коли гравець дістався холодного моря
  { id: 'suit', costs: [[], [], [250, 400, 580, 800]] },
  // Надувні мішки й розпилювач — у гавані; рівень мішків = скільки їх береш у пірнання
  { id: 'lift', costs: [[], [], [], [350, 600, 900, 1300]] },
  { id: 'sprayer', costs: [[], [], [], [300, 500, 800, 1100]] },
  // Западина: ліхтар є з першого пірнання (рівень 0), покращення — довше світить і далі; балон — менше тисне глибина
  { id: 'lamp', costs: [[], [], [], [], [350, 600, 900, 1150, 1400]] },
  { id: 'deep', costs: [[], [], [], [], [500, 800, 1150, 1500]] },
];

/** Найвищий доступний рівень спорядження; `tier` — індекс найдальшого регіону, де вже був гравець. */
export function gearCap(def: UpgradeDef, tier: number): number {
  return def.costs.slice(0, tier + 1).reduce((n, c) => n + c.length, 0);
}

/**
 * У кожному морі спорядження й риби-прибиральники купуються з нуля, тож базові ціни (ланцюг `costs`) перераховуються
 * під дохід моря: ціна = mul · базова^curve. curve < 1 стискає ланцюг — перші рівні не копійчані, останні не захмарні.
 * Бухта: mul 1, curve 1 — базові ціни як є. Перевірка — `node scripts/balance.ts`.
 */
export const GEAR_PRICE: Record<RegionId, { mul: number; curve: number }> = {
  bay: { mul: 1, curve: 1 },
  reef: { mul: 2.8, curve: 0.75 },
  kelp: { mul: 6.4, curve: 0.6 },
  harbor: { mul: 12.5, curve: 0.5 },
  trench: { mul: 11.2, curve: 0.45 },
};

/** Ціна в поточному морі, округлена до гарного числа. */
export function seaPrice(base: number): number {
  const { mul, curve } = GEAR_PRICE[REGION.id];
  const v = mul * Math.pow(base, curve);
  const step = v < 100 ? 1 : v < 1000 ? 5 : 10;
  return Math.round(v / step) * step;
}

export function upgradeCost(def: UpgradeDef, level: number): number {
  const base = def.costs.flat()[level];
  return base === undefined ? Infinity : seaPrice(base);
}

export type Levels = Record<UpgradeId, number>;

export function statsFor(l: Levels) {
  return {
    oxygen: 30 + 8 * l.oxygen, // секунд на мілині
    cargo: 5 + 3 * l.cargo, // місць у мішку: спершу 5, після першого покращення 8
    speed: 5 * (1 + 0.12 * l.speed), // м/с
    magnet: 1.2 + 0.5 * l.magnet, // радіус автосітки, м: маленька з першого пірнання, покращення її розширюють
    lamp: 40 + 15 * l.lamp, // секунд заряду ліхтаря
    lampRange: 10 + 2.5 * l.lamp, // м, куди світить ліхтар
  };
}

/** Витрата кисню зростає з глибиною (глибоководний балон це пом'якшує), а в холодній воді — ще й без гідрокостюма. */
export function oxygenDrain(depth: number, suit = 0, deep = 0): number {
  const pressure = (depth / 40) * (1 - 0.15 * Math.min(deep, DEEP_MAX));
  return (1 + pressure) * (1 + REGION.cold * (1 - Math.min(1, suit / SUIT_MAX)));
}

// ---------- темрява й ліхтар (западина) ----------

export const LAMP = {
  /** З якої темряви (0…1) ліхтар вмикається сам. */
  minDark: 0.15,
  /** Без ліхтаря в повній темряві сміття видно лише на стільки метрів. */
  offSight: 4,
  /** Яку частку заряду ліхтар набирає за секунду біля кошика. */
  recharge: 0.8,
};

// ---------- важке сміття й нафта (гавань) ----------

export const SALVAGE = {
  /** На якій відстані від краю авто чи контейнера можна чіпляти мішок, м. */
  reach: 2.2,
  /** Скільки секунд кріпимо мішок. */
  attachTime: 1.5,
  /** Найбільша швидкість підйому, м/с. */
  liftSpeed: 3,
  /** У нафтовій плямі водолаз пливе повільніше. */
  oilSlow: 0.45,
};

/** Розпилювач: дальність від краю плями (м) і швидкість розчинення (частка за секунду). */
export const sprayStats = (level: number) => ({ range: 2.5 + 0.5 * level, rate: 0.25 + 0.12 * level });

// ---------- сміття ----------

export interface TrashStats {
  /** Місць у мішку: усе звичайне сміття — 1, щоб гравець не рахував; важке й нафта в мішок не йдуть — 0. */
  slots: number;
  /** Велике (шина, ящик, бочка, краболовка): риби-прибиральники його не носять. */
  big?: boolean;
  value: number;
  /** Імовірність, що предмет дрейфує в товщі води, а не лежить на дні. */
  float: number;
  /** Скільки «важить» предмет у чистоті поясу (звичайне сміття — 1). */
  clean?: number;
  /** lift — піднімається надувними мішками (bags — скільки треба), oil — розчиняється розпилювачем. */
  special?: 'lift' | 'oil';
  bags?: number;
  /** Масштаб моделі: дрібне сміття збільшене в 1.6 раза, щоб його було видно; важке — у реальному розмірі. */
  size?: number;
  /** Приблизний радіус (м) і висота (м) — для вибору кліком і взаємодії. */
  radius?: number;
  height?: number;
  /** Кольори екземплярів (авто й контейнери різнобарвні). */
  tints?: number[];
}

/** Властивості кожного типу сміття; де і як часто він трапляється — у REGION.trash. */
export const TRASH_STATS: Record<string, TrashStats> = {
  trash_bottle: { slots: 1, value: 1, float: 0.35 },
  trash_can: { slots: 1, value: 1, float: 0.1 },
  trash_bag: { slots: 1, value: 2, float: 0.7 },
  trash_rings: { slots: 1, value: 2, float: 0.8 },
  trash_tire: { slots: 1, value: 6, float: 0, big: true },
  trash_barrel: { slots: 1, value: 10, float: 0, big: true },
  trash_flipflop: { slots: 1, value: 1, float: 0.6 },
  trash_sunscreen: { slots: 1, value: 1, float: 0.3 },
  trash_line: { slots: 1, value: 3, float: 0.5 },
  trash_buoy: { slots: 1, value: 3, float: 0.9 },
  trash_crate: { slots: 1, value: 6, float: 0, big: true },
  trash_trap: { slots: 1, value: 8, float: 0, big: true },
  trash_lightstick: { slots: 1, value: 3, float: 0.3 },
  heavy_car: { slots: 0, value: 20, float: 0, clean: 4, special: 'lift', bags: 1, size: 1, radius: 2.1, height: 1.45, tints: [0xb8402e, 0x2e62aa, 0xe0dcd0, 0x3a7a4a, 0xd8a030] },
  heavy_container: { slots: 0, value: 28, float: 0, clean: 6, special: 'lift', bags: 2, size: 1, radius: 3, height: 2.6, tints: [0xc0392b, 0x1f6fb2, 0x2e8b57, 0xe67e22, 0x8a949a] },
  oil_slick: { slots: 0, value: 16, float: 1, clean: 3, special: 'oil', size: 1, radius: 1.5, height: 0 },
};

/**
 * Купи сміття на дні, крім розкиданого: одна перед кожним якорем (видно одразу з човна) і кілька в кожному поясі.
 * size — скільки предметів у купі (від / до), radius — розмір купи, м.
 */
/** Скільки ще розкиданого сміття понад REGION.trashCount (частка). */
export const TRASH_EXTRA = 0.6;
export const PILES = { perBand: 2, size: [8, 12] as const, anchorSize: [12, 15] as const, radius: 2.4 };

/** Ціна предмета: що далі від берега й що дальше море, то дорожче. */
/**
 * Як часто трапляється вид сміття на відстані z: біля берега — частіше дешеве, що далі й глибше — то більше дорогого.
 * value — базова ціна предмета (TRASH_STATS); maxZ — довжина моря. Той самий розподіл і в scripts/balance.ts.
 */
export function trashWeight(weight: number, value: number, z: number, maxZ: number): number {
  const t = -1.2 + 2.6 * clamp(z / maxZ, 0, 1);
  return weight * Math.pow(value / 2, t);
}

/** Ціна предмета стала (лише множник моря); що далі від берега — то частіше трапляється дороге (див. trashWeight). */
export const trashValue = (base: number) => Math.max(1, Math.round(base * REGION.valueMul));

// ---------- збирання рукою і рівень за рекламу ----------

/** Наскільки далеко дотягується рука водолаза (по горизонталі / по висоті). */
export const HAND = { reach: 3.2, vertical: 5 };
/** Рівень спорядження за перегляд реклами (замість ціни на картці): не частіше ніж раз на cooldown секунд. */
export const AD_UPGRADE = { cooldown: 120 };

// ---------- помічники ----------

const CLEANER_COSTS = [20, 30, 42, 56, 72, 90];
export const CLEANERS = { max: CLEANER_COSTS.length, seekRadius: 8, speed: 7.5 };
export const cleanerCost = (owned: number) => (owned < CLEANER_COSTS.length ? seaPrice(CLEANER_COSTS[owned]) : Infinity);
export const TURTLE = { speed: 3.4, range: 40 };
/** Тюлень возить сміття, як черепаха, але швидший і плаває далі. */
export const SEAL = { speed: 5, range: 60 };
export const DOLPHIN = { towSpeed: 14, cooldown: 30 };

// ---------- якорі човна ----------

export interface AnchorDef {
  z: number;
  cost: number;
  /** Пояс, який треба очистити, щоб поплисти сюди. */
  needBand: number;
  needClean: number;
}

// ---------- сітки-примари з тваринами ----------

/** turtle, seal і dolphin стають помічниками; кит — просто врятований вид. Дельфін є в кожному морі. */
export type Animal = 'turtle' | 'dolphin' | 'seal' | 'whale';

export interface NetDef {
  x: number;
  z: number;
  animal: Animal;
}

// Нагороди множаться на REGION.valueMul: у далеких морях усе дорожче
export const netBonus = () => Math.round(30 * REGION.valueMul);
/** Нагорода за чверть чистоти поясу. Перша (25% мілини, її називає кінець туторіалу) — 30 💰: вистачає на покращення. */
// Надбавка +21 не множиться на море: у далеких морях віхи ростуть лише трохи, економіка не розганяється
export const milestoneBonus = (band: number, quarter: number) => Math.round((band + 1) * 9 * quarter * REGION.valueMul) + 21;
export const speciesBonus = (band: number) => Math.round((10 + 15 * band) * REGION.valueMul);

// ---------- види, що повертаються ----------

export type SpeciesId =
  | 'sardine'
  | 'cleaner'
  | 'clown'
  | 'crab'
  | 'tang'
  | 'parrot'
  | 'turtle'
  | 'ray'
  | 'dolphin'
  | 'tuna'
  | 'lantern'
  | 'sunfish'
  | 'whale'
  | 'seahorse'
  | 'moray'
  | 'shark'
  | 'manta'
  | 'urchin'
  | 'otter'
  | 'seal'
  | 'octopus'
  | 'starfish'
  | 'conger'
  | 'glowjelly'
  | 'squid'
  | 'angler';

export type Behavior = 'school' | 'wander' | 'floor' | 'still' | 'glide' | 'giant';

export interface SpeciesDef {
  id: SpeciesId;
  band: number;
  /** Поріг чистоти поясу; null — тварину треба врятувати із сітки. */
  at: number | null;
  /** Амбієнтна фауна (для помічників — undefined). Модель — ім'я вузла в ocean.glb. */
  look?: {
    model: string;
    behavior: Behavior;
    count: number;
    groups: number;
    scale: number;
    glow?: number;
    height: number;
  };
  /** Колір у журналі. */
  color: number;
}

const BAY_SPECIES: SpeciesDef[] = [
  { id: 'sardine', band: 0, at: 0.05, color: 0x2d6a82, look: { model: 'fish_sardine', behavior: 'school', count: 30, groups: 2, scale: 0.5, height: 2 } },
  { id: 'cleaner', band: 0, at: 0.3, color: 0x3aa0ff },
  { id: 'clown', band: 0, at: 0.45, color: 0xff7a1a, look: { model: 'fish_clown', behavior: 'wander', count: 10, groups: 5, scale: 0.55, height: 1.1 } },
  { id: 'crab', band: 0, at: 0.7, color: 0xd8452e, look: { model: 'crab', behavior: 'floor', count: 8, groups: 8, scale: 0.42, height: 0 } },
  { id: 'tang', band: 1, at: 0.15, color: 0x2563eb, look: { model: 'fish_tang', behavior: 'school', count: 20, groups: 2, scale: 0.7, height: 2.2 } },
  { id: 'parrot', band: 1, at: 0.5, color: 0x34d399, look: { model: 'fish_parrot', behavior: 'wander', count: 8, groups: 4, scale: 0.9, height: 1.4 } },
  { id: 'turtle', band: 1, at: null, color: 0x7d6538 },
  { id: 'ray', band: 2, at: 0.2, color: 0x4a5866, look: { model: 'ray', behavior: 'glide', count: 4, groups: 4, scale: 1.3, height: 1.2 } },
  { id: 'dolphin', band: 2, at: null, color: 0x8a9cad },
  { id: 'tuna', band: 2, at: 0.55, color: 0x1d2f5e, look: { model: 'fish_tuna', behavior: 'school', count: 16, groups: 2, scale: 1.25, height: 3.5 } },
  { id: 'lantern', band: 3, at: 0.2, color: 0x7ff9ff, look: { model: 'fish_lantern', behavior: 'school', count: 24, groups: 3, scale: 0.45, glow: 0x1a8fb0, height: 2.5 } },
  { id: 'sunfish', band: 3, at: 0.55, color: 0xb8b3a6, look: { model: 'sunfish', behavior: 'wander', count: 3, groups: 3, scale: 1, height: 3 } },
  { id: 'whale', band: 3, at: 0.9, color: 0x22313f, look: { model: 'whale', behavior: 'giant', count: 1, groups: 1, scale: 1, height: 7 } },
];

const REEF_SPECIES: SpeciesDef[] = [
  { id: 'clown', band: 0, at: 0.15, color: 0xff7a1a, look: { model: 'fish_clown', behavior: 'wander', count: 16, groups: 8, scale: 0.55, height: 1.1 } },
  { id: 'crab', band: 0, at: 0.55, color: 0xd8452e, look: { model: 'crab', behavior: 'floor', count: 10, groups: 10, scale: 0.42, height: 0 } },
  { id: 'seahorse', band: 0, at: 0.8, color: 0xf2b632, look: { model: 'seahorse', behavior: 'wander', count: 8, groups: 8, scale: 0.9, height: 0.9 } },
  { id: 'tang', band: 1, at: 0.15, color: 0x2563eb, look: { model: 'fish_tang', behavior: 'school', count: 28, groups: 3, scale: 0.7, height: 2.2 } },
  { id: 'parrot', band: 1, at: 0.45, color: 0x34d399, look: { model: 'fish_parrot', behavior: 'wander', count: 12, groups: 6, scale: 0.9, height: 1.4 } },
  { id: 'turtle', band: 1, at: null, color: 0x7d6538 },
  { id: 'dolphin', band: 2, at: null, color: 0x8a9cad },
  { id: 'moray', band: 1, at: 0.7, color: 0x7c8a35, look: { model: 'moray', behavior: 'wander', count: 4, groups: 4, scale: 1, height: 0.5 } },
  { id: 'ray', band: 2, at: 0.2, color: 0x4a5866, look: { model: 'ray', behavior: 'glide', count: 5, groups: 5, scale: 1.3, height: 1.2 } },
  { id: 'shark', band: 2, at: 0.4, color: 0x6f7f8b, look: { model: 'shark', behavior: 'glide', count: 3, groups: 3, scale: 1, height: 3 } },
  { id: 'tuna', band: 2, at: 0.6, color: 0x1d2f5e, look: { model: 'fish_tuna', behavior: 'school', count: 18, groups: 2, scale: 1.25, height: 3.5 } },
  { id: 'lantern', band: 3, at: 0.25, color: 0x7ff9ff, look: { model: 'fish_lantern', behavior: 'school', count: 30, groups: 3, scale: 0.45, glow: 0x1a8fb0, height: 2.5 } },
  { id: 'manta', band: 3, at: 0.9, color: 0x1f2a33, look: { model: 'manta', behavior: 'giant', count: 1, groups: 1, scale: 1, height: 5 } },
];

const KELP_SPECIES: SpeciesDef[] = [
  { id: 'sardine', band: 0, at: 0.15, color: 0x2d6a82, look: { model: 'fish_sardine', behavior: 'school', count: 36, groups: 3, scale: 0.5, height: 2.5 } },
  { id: 'urchin', band: 0, at: 0.3, color: 0x6b2a7a, look: { model: 'urchin', behavior: 'still', count: 14, groups: 14, scale: 0.6, height: 0 } },
  { id: 'crab', band: 0, at: 0.55, color: 0xd8452e, look: { model: 'crab', behavior: 'floor', count: 8, groups: 8, scale: 0.42, height: 0 } },
  { id: 'tuna', band: 1, at: 0.25, color: 0x1d2f5e, look: { model: 'fish_tuna', behavior: 'school', count: 16, groups: 2, scale: 1.25, height: 4 } },
  { id: 'otter', band: 1, at: 0.6, color: 0x6b4a2e, look: { model: 'otter', behavior: 'wander', count: 4, groups: 2, scale: 1, height: 30 } },
  { id: 'turtle', band: 1, at: null, color: 0x7d6538 },
  { id: 'dolphin', band: 2, at: null, color: 0x8a9cad },
  { id: 'ray', band: 2, at: 0.2, color: 0x4a5866, look: { model: 'ray', behavior: 'glide', count: 4, groups: 4, scale: 1.3, height: 1.2 } },
  { id: 'seal', band: 2, at: null, color: 0x7a7f86, look: { model: 'seal', behavior: 'glide', count: 3, groups: 3, scale: 1, height: 3 } },
  { id: 'sunfish', band: 2, at: 0.6, color: 0xb8b3a6, look: { model: 'sunfish', behavior: 'wander', count: 3, groups: 3, scale: 1, height: 3 } },
  { id: 'lantern', band: 3, at: 0.25, color: 0x7ff9ff, look: { model: 'fish_lantern', behavior: 'school', count: 24, groups: 3, scale: 0.45, glow: 0x1a8fb0, height: 2.5 } },
  { id: 'whale', band: 3, at: 0.9, color: 0x22313f, look: { model: 'whale', behavior: 'giant', count: 1, groups: 1, scale: 1, height: 7 } },
];

const HARBOR_SPECIES: SpeciesDef[] = [
  { id: 'sardine', band: 0, at: 0.15, color: 0x2d6a82, look: { model: 'fish_sardine', behavior: 'school', count: 30, groups: 3, scale: 0.5, height: 2.5 } },
  { id: 'starfish', band: 0, at: 0.35, color: 0xe8662a, look: { model: 'starfish', behavior: 'still', count: 16, groups: 16, scale: 1.3, height: 0 } },
  { id: 'crab', band: 0, at: 0.6, color: 0xd8452e, look: { model: 'crab', behavior: 'floor', count: 8, groups: 8, scale: 0.42, height: 0 } },
  { id: 'seahorse', band: 0, at: 0.85, color: 0xf2b632, look: { model: 'seahorse', behavior: 'wander', count: 6, groups: 6, scale: 0.9, height: 0.9 } },
  { id: 'tuna', band: 1, at: 0.2, color: 0x1d2f5e, look: { model: 'fish_tuna', behavior: 'school', count: 16, groups: 2, scale: 1.25, height: 4 } },
  { id: 'octopus', band: 1, at: 0.45, color: 0xc0583c, look: { model: 'octopus', behavior: 'floor', count: 4, groups: 4, scale: 1, height: 0 } },
  { id: 'turtle', band: 1, at: null, color: 0x7d6538 },
  { id: 'dolphin', band: 2, at: null, color: 0x8a9cad },
  { id: 'ray', band: 2, at: 0.2, color: 0x4a5866, look: { model: 'ray', behavior: 'glide', count: 4, groups: 4, scale: 1.3, height: 1.2 } },
  { id: 'conger', band: 2, at: 0.5, color: 0x5a5e62, look: { model: 'conger', behavior: 'wander', count: 4, groups: 4, scale: 1, height: 0.6 } },
  { id: 'seal', band: 3, at: null, color: 0x7a7f86, look: { model: 'seal', behavior: 'glide', count: 3, groups: 3, scale: 1, height: 3 } },
  { id: 'lantern', band: 3, at: 0.25, color: 0x7ff9ff, look: { model: 'fish_lantern', behavior: 'school', count: 24, groups: 3, scale: 0.45, glow: 0x1a8fb0, height: 2.5 } },
  { id: 'whale', band: 3, at: 0.9, color: 0x22313f, look: { model: 'whale', behavior: 'giant', count: 1, groups: 1, scale: 1, height: 7 } },
];

const TRENCH_SPECIES: SpeciesDef[] = [
  { id: 'sardine', band: 0, at: 0.15, color: 0x2d6a82, look: { model: 'fish_sardine', behavior: 'school', count: 30, groups: 3, scale: 0.5, height: 2.5 } },
  { id: 'starfish', band: 0, at: 0.35, color: 0xe8662a, look: { model: 'starfish', behavior: 'still', count: 14, groups: 14, scale: 1.3, height: 0 } },
  { id: 'tuna', band: 0, at: 0.65, color: 0x1d2f5e, look: { model: 'fish_tuna', behavior: 'school', count: 16, groups: 2, scale: 1.25, height: 4 } },
  { id: 'glowjelly', band: 1, at: 0.15, color: 0x6fe8ff, look: { model: 'jelly_glow', behavior: 'wander', count: 10, groups: 5, scale: 1, height: 2.6 } },
  { id: 'conger', band: 1, at: 0.45, color: 0x5a5e62, look: { model: 'conger', behavior: 'wander', count: 4, groups: 4, scale: 1, height: 0.6 } },
  { id: 'turtle', band: 1, at: null, color: 0x7d6538 },
  { id: 'dolphin', band: 2, at: null, color: 0x8a9cad },
  { id: 'lantern', band: 2, at: 0.2, color: 0x7ff9ff, look: { model: 'fish_lantern', behavior: 'school', count: 30, groups: 3, scale: 0.45, glow: 0x1a8fb0, height: 2.5 } },
  { id: 'squid', band: 2, at: 0.45, color: 0xc8503a, look: { model: 'squid', behavior: 'school', count: 12, groups: 2, scale: 1, height: 2.8 } },
  { id: 'seal', band: 2, at: null, color: 0x7a7f86, look: { model: 'seal', behavior: 'glide', count: 3, groups: 3, scale: 1, height: 3 } },
  { id: 'angler', band: 3, at: 0.3, color: 0xbff8ff, look: { model: 'angler', behavior: 'wander', count: 5, groups: 5, scale: 0.9, height: 0.9 } },
  // Фінал: кит заплутався у великій сітці на дні безодні
  { id: 'whale', band: 3, at: null, color: 0x22313f, look: { model: 'whale', behavior: 'giant', count: 1, groups: 1, scale: 1, height: 7 } },
];

// ---------- регіони ----------
// Кожне море — окрема мапа зі своїм рельєфом (world.ts), сміттям, якорями, сітками й видами.
// Монети, спорядження й знайдені види — спільні; решта прогресу зберігається окремо для кожного регіону.

export type RegionId = 'bay' | 'reef' | 'kelp' | 'harbor' | 'trench';

/** Яке сміття трапляється в регіоні: модель (див. trash.ts), частота, з якої відстані від берега. */
export interface TrashSpawn {
  model: string;
  weight: number;
  minZ: number;
}

export interface RegionDef {
  id: RegionId;
  /** Seed генерації: від нього залежать id сміття у збереженнях — після релізу не міняти. */
  seed: number;
  halfWidth: number;
  maxZ: number;
  trashCount: number;
  trash: TrashSpawn[];
  /** Множник цін сміття й нагород. */
  valueMul: number;
  /** Скільки скупчень коралів, рослин ламінарії й морської трави; kelpMax — найвища ламінарія, м. */
  flora: { corals: number; kelp: number; seagrass: number; kelpMax?: number; kelpFrom?: number };
  /** Скільки каменів кожного з двох видів. */
  rocks?: number;
  /** Холод: на скільки швидше тратиться кисень без гідрокостюма (0 — тепла вода). */
  cold: number;
  /** Темрява: з якої глибини (м) темніє і на якій уже зовсім темно — світить лише ліхтар. */
  dark?: { from: number; to: number };
  /** Скільки медуз у кожному поясі: у брудній воді вони розмножуються. */
  jellies: number[];
  anchors: AnchorDef[];
  nets: NetDef[];
  species: SpeciesDef[];
  /** Умова відкриття: чистота іншого регіону (середня по поясах). null — відкритий одразу. */
  unlock: { region: RegionId; clean: number } | null;
  /** Важке сміття (heavy_*) і нафтові плями на сталих місцях; додаються після звичайного сміття. */
  salvage?: { model: string; x: number; z: number }[];
  /** Затонулий корабель: центр і поворот (форма корпусу — у wreck.ts). */
  wreck?: { x: number; z: number; yaw: number };
  /** Палі причалу: ряди по x, від z0 до z1 з кроком dz. */
  pier?: { xs: number[]; z0: number; z1: number; dz: number };
}

const car = (x: number, z: number) => ({ model: 'heavy_car', x, z });
const container = (x: number, z: number) => ({ model: 'heavy_container', x, z });
const oil = (x: number, z: number) => ({ model: 'oil_slick', x, z });

export const REGIONS: Record<RegionId, RegionDef> = {
  bay: {
    id: 'bay',
    seed: 1337,
    halfWidth: 38,
    maxZ: 180,
    trashCount: 260,
    trash: [
      { model: 'trash_bottle', weight: 4, minZ: 0 },
      { model: 'trash_can', weight: 4, minZ: 0 },
      { model: 'trash_bag', weight: 3, minZ: 12 },
      { model: 'trash_rings', weight: 2.5, minZ: 0 },
      { model: 'trash_tire', weight: 2, minZ: 36 },
      { model: 'trash_barrel', weight: 1.5, minZ: 80 },
    ],
    valueMul: 1,
    flora: { corals: 42, kelp: 70, seagrass: 260 },
    cold: 0,
    jellies: [0, 4, 6, 6],
    anchors: [
      { z: 0, cost: 0, needBand: -1, needClean: 0 },
      { z: 48, cost: 60, needBand: 0, needClean: 0.5 },
      { z: 93, cost: 130, needBand: 1, needClean: 0.5 },
      { z: 137, cost: 240, needBand: 2, needClean: 0.5 },
    ],
    nets: [
      { x: -10, z: 62, animal: 'turtle' },
      { x: 12, z: 80, animal: 'turtle' },
      { x: -6, z: 112, animal: 'dolphin' },
      { x: 10, z: 158, animal: 'turtle' },
    ],
    species: BAY_SPECIES,
    unlock: null,
  },
  // Тропічний риф: лагуна → кораловий сад → рифова стіна → синя прірва
  reef: {
    id: 'reef',
    seed: 7331,
    halfWidth: 38,
    maxZ: 180,
    trashCount: 280,
    trash: [
      { model: 'trash_bottle', weight: 4, minZ: 0 },
      { model: 'trash_can', weight: 3, minZ: 0 },
      { model: 'trash_bag', weight: 3, minZ: 0 },
      { model: 'trash_rings', weight: 2.5, minZ: 0 },
      { model: 'trash_tire', weight: 1.5, minZ: 40 },
      { model: 'trash_barrel', weight: 1, minZ: 95 },
      { model: 'trash_flipflop', weight: 3, minZ: 0 },
      { model: 'trash_sunscreen', weight: 3, minZ: 0 },
      { model: 'trash_line', weight: 2.5, minZ: 20 },
    ],
    valueMul: 2,
    flora: { corals: 110, kelp: 0, seagrass: 160 },
    cold: 0,
    jellies: [2, 4, 6, 8],
    anchors: [
      { z: 0, cost: 0, needBand: -1, needClean: 0 },
      { z: 45, cost: 150, needBand: 0, needClean: 0.5 },
      { z: 92, cost: 300, needBand: 1, needClean: 0.5 },
      { z: 136, cost: 500, needBand: 2, needClean: 0.5 },
    ],
    nets: [
      { x: -9, z: 70, animal: 'turtle' },
      { x: 11, z: 118, animal: 'turtle' },
      { x: -7, z: 160, animal: 'turtle' },
      // Нові сітки — лише в кінець: у збереженнях врятовані тварини лежать за індексом сітки
      { x: -14, z: 104, animal: 'dolphin' },
    ],
    species: REEF_SPECIES,
    unlock: { region: 'bay', clean: 0.8 },
  },
  // Холодне море: скелястий берег → ламінарієвий ліс → кам'яні гряди → холодна глибина
  kelp: {
    id: 'kelp',
    seed: 4242,
    halfWidth: 38,
    maxZ: 180,
    trashCount: 280,
    trash: [
      { model: 'trash_bottle', weight: 3, minZ: 0 },
      { model: 'trash_can', weight: 3, minZ: 0 },
      { model: 'trash_bag', weight: 3, minZ: 0 },
      { model: 'trash_rings', weight: 2, minZ: 0 },
      { model: 'trash_line', weight: 2.5, minZ: 0 },
      { model: 'trash_buoy', weight: 3, minZ: 0 },
      { model: 'trash_crate', weight: 2, minZ: 30 },
      { model: 'trash_tire', weight: 1.5, minZ: 40 },
      { model: 'trash_barrel', weight: 1.2, minZ: 90 },
    ],
    valueMul: 3,
    flora: { corals: 12, kelp: 520, seagrass: 60, kelpMax: 14, kelpFrom: 20 },
    rocks: 80,
    cold: 0.6,
    jellies: [2, 4, 6, 6],
    anchors: [
      { z: 0, cost: 0, needBand: -1, needClean: 0 },
      { z: 45, cost: 200, needBand: 0, needClean: 0.5 },
      { z: 92, cost: 450, needBand: 1, needClean: 0.5 },
      { z: 136, cost: 800, needBand: 2, needClean: 0.5 },
    ],
    nets: [
      { x: -10, z: 58, animal: 'turtle' },
      { x: 12, z: 104, animal: 'seal' },
      { x: -8, z: 150, animal: 'seal' },
      // Нові сітки — лише в кінець: у збереженнях врятовані тварини лежать за індексом сітки
      { x: -14, z: 120, animal: 'dolphin' },
    ],
    species: KELP_SPECIES,
    unlock: { region: 'reef', clean: 0.8 },
  },
  // Гавань: причал на палях → фарватер із контейнерами → затонулий корабель → портова западина
  harbor: {
    id: 'harbor',
    seed: 5151,
    halfWidth: 38,
    maxZ: 180,
    trashCount: 240,
    trash: [
      { model: 'trash_bottle', weight: 3, minZ: 0 },
      { model: 'trash_can', weight: 3, minZ: 0 },
      { model: 'trash_bag', weight: 3, minZ: 0 },
      { model: 'trash_rings', weight: 2, minZ: 0 },
      { model: 'trash_buoy', weight: 2, minZ: 0 },
      { model: 'trash_tire', weight: 2.5, minZ: 10 },
      { model: 'trash_line', weight: 2, minZ: 20 },
      { model: 'trash_crate', weight: 2, minZ: 20 },
      { model: 'trash_barrel', weight: 1.5, minZ: 60 },
    ],
    salvage: [
      car(17, 19), car(23, 7), car(-16, 30), car(-8, 56), car(12, 62), car(-26, 80), car(20, 98), car(8, 146), car(-14, 158),
      container(24, 52), container(-2, 76), container(20, 86), container(14, 106), container(24, 118), container(-28, 104),
      container(26, 150), container(12, 172), container(-20, 170),
      oil(-6, 34), oil(10, 50), oil(2, 66), oil(-14, 72), oil(16, 80), oil(-9, 108), oil(6, 104), oil(-24, 122),
      oil(-12, 138), oil(18, 150), oil(-26, 152), oil(-8, 164),
    ],
    valueMul: 4,
    flora: { corals: 10, kelp: 110, seagrass: 120, kelpMax: 9, kelpFrom: 45 },
    rocks: 50,
    cold: 0,
    jellies: [2, 4, 6, 6],
    anchors: [
      { z: 0, cost: 0, needBand: -1, needClean: 0 },
      { z: 45, cost: 350, needBand: 0, needClean: 0.5 },
      { z: 92, cost: 750, needBand: 1, needClean: 0.5 },
      { z: 140, cost: 1200, needBand: 2, needClean: 0.5 },
    ],
    nets: [
      { x: -20, z: 66, animal: 'turtle' },
      // У носовому трюмі корабля: туди веде лише прохід крізь перегородки
      { x: -5.9, z: 123, animal: 'turtle' },
      { x: 16, z: 160, animal: 'seal' },
      // Нові сітки — лише в кінець: у збереженнях врятовані тварини лежать за індексом сітки
      { x: 22, z: 132, animal: 'dolphin' },
    ],
    species: HARBOR_SPECIES,
    unlock: { region: 'kelp', clean: 0.8 },
    wreck: { x: -9, z: 113, yaw: 0.3 },
    pier: { xs: [14, 20, 26], z0: -3, z1: 33, dz: 4 },
  },
  // Глибоководна западина: край шельфу → звивистий каньйон → сутінкова зона → безодня; що глибше, то темніше
  trench: {
    id: 'trench',
    seed: 9091,
    halfWidth: 38,
    maxZ: 180,
    trashCount: 240,
    trash: [
      { model: 'trash_bottle', weight: 3, minZ: 0 },
      { model: 'trash_can', weight: 3, minZ: 0 },
      { model: 'trash_bag', weight: 3, minZ: 0 },
      { model: 'trash_rings', weight: 1.5, minZ: 0 },
      { model: 'trash_buoy', weight: 1.5, minZ: 0 },
      { model: 'trash_line', weight: 2.5, minZ: 10 },
      { model: 'trash_lightstick', weight: 3.5, minZ: 30 },
      { model: 'trash_trap', weight: 2.5, minZ: 20 },
      { model: 'trash_crate', weight: 1.5, minZ: 20 },
      { model: 'trash_tire', weight: 1.2, minZ: 40 },
      { model: 'trash_barrel', weight: 1.5, minZ: 70 },
    ],
    valueMul: 5,
    flora: { corals: 24, kelp: 0, seagrass: 90 },
    rocks: 90,
    cold: 0,
    dark: { from: 12, to: 40 },
    jellies: [0, 3, 5, 5],
    anchors: [
      { z: 0, cost: 0, needBand: -1, needClean: 0 },
      { z: 45, cost: 500, needBand: 0, needClean: 0.5 },
      { z: 92, cost: 1000, needBand: 1, needClean: 0.5 },
      { z: 140, cost: 1600, needBand: 2, needClean: 0.5 },
    ],
    nets: [
      { x: -14, z: 70, animal: 'turtle' },
      { x: 15, z: 112, animal: 'seal' },
      { x: 2, z: 166, animal: 'whale' },
      // Нові сітки — лише в кінець: у збереженнях врятовані тварини лежать за індексом сітки
      { x: -7, z: 104, animal: 'dolphin' },
    ],
    species: TRENCH_SPECIES,
    unlock: { region: 'harbor', clean: 0.8 },
  },
};

export const REGION_IDS = Object.keys(REGIONS) as RegionId[];

// Дані поточного регіону. Це live-прив'язки ES-модулів: після useRegion() їх бачать усі модулі.
export let REGION: RegionDef = REGIONS.bay;
export let WORLD = { ...BASE_WORLD, halfWidth: REGION.halfWidth, maxZ: REGION.maxZ };
export let BAND_LEN = WORLD.maxZ / BAND_COUNT;
export let ANCHORS: AnchorDef[] = REGION.anchors;
export let NETS: NetDef[] = REGION.nets;
export let SPECIES: SpeciesDef[] = REGION.species;

/** Зробити регіон поточним. Викликати до створення світу. */
export function useRegion(id: RegionId): void {
  REGION = REGIONS[id];
  WORLD = { ...BASE_WORLD, halfWidth: REGION.halfWidth, maxZ: REGION.maxZ };
  BAND_LEN = WORLD.maxZ / BAND_COUNT;
  ANCHORS = REGION.anchors;
  NETS = REGION.nets;
  SPECIES = REGION.species;
}
