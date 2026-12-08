import { BAND_COUNT, REGIONS, REGION_IDS, UPGRADES, gearCap, type Levels, type RegionId, type SpeciesId } from './config';
import { platform } from './platform';

// Ключ більше не міняємо: новий ключ = скинутий прогрес у всіх гравців.
// Змінили формат — збільште SAVE_VERSION і додайте крок у MIGRATIONS.
const KEY = 'clean-ocean-save-v3';

/** Версія формату збереження. Старі збереження без поля `version` — це версія 1. */
export const SAVE_VERSION = 4;

export type RawSave = Record<string, any>;

/** Поля, що з версії 2 зберігаються окремо для кожного регіону. */
const REGION_KEYS = ['anchor', 'anchorsOwned', 'anchorNotified', 'gone', 'rescued', 'milestones', 'won', 'zoneTime', 'zoneDoneAt'] as const;

/** MIGRATIONS[n] переводить сирі дані з версії n у версію n + 1. */
const MIGRATIONS: Record<number, (d: RawSave) => RawSave> = {
  // v1 → v2: одна бухта → регіони; прогрес бухти переїжджає в regions.bay
  1: (d) => {
    const bay: RawSave = {};
    const rest: RawSave = { ...d };
    for (const k of REGION_KEYS) {
      if (k in d) bay[k] = d[k];
      delete rest[k];
    }
    return { ...rest, region: 'bay', regions: { bay } };
  },
  // v2 → v3: знайдені види — окремо для кожного регіону (риби-клоуни на рифі повертаються заново)
  2: (d) => {
    const { species, ...rest } = d;
    const regions: RawSave = { ...rest.regions };
    regions.bay = { ...regions.bay, species: species ?? [] };
    return { ...rest, regions };
  },
  // v3 → v4: спорядження й риби-прибиральники — окремо для кожного моря.
  // Де що купили, невідомо: кожне відвідане море отримує те, що було (у межах рівнів цього моря).
  3: (d) => {
    const { levels, cleaners, ...rest } = d;
    const regions: RawSave = {};
    for (const [id, r] of Object.entries(rest.regions ?? {})) {
      const tier = REGION_IDS.indexOf(id as RegionId);
      const lv: RawSave = {};
      for (const u of UPGRADES) lv[u.id] = Math.min(levels?.[u.id] ?? 0, tier < 0 ? Infinity : gearCap(u, tier));
      regions[id] = { ...(r as RawSave), levels: lv, cleaners: cleaners ?? 0 };
    }
    return { ...rest, regions };
  },
};

/** Прогрес у конкретному регіоні. */
export interface RegionSave {
  anchor: number;
  anchorsOwned: number;
  /** Найдальший якір, про який уже сказали гравцю. */
  anchorNotified: number;
  gone: number[];
  rescued: boolean[];
  milestones: number[];
  /** Знайдені види цього регіону. */
  species: SpeciesId[];
  /** Спорядження й риби-прибиральники, куплені в цьому морі: у кожному новому морі прокачка з нуля. */
  levels: Levels;
  cleaners: number;
  won: boolean;
  /** Середня чистота регіону (для карти, коли регіон не завантажений). */
  clean: number;
  /** Скільки секунд гри водолаз провів у кожній зоні. */
  zoneTime: number[];
  /** На якій секунді гри зону очищено на 100% (0 — ще ні). */
  zoneDoneAt: number[];
}

export interface SaveData {
  version: number;
  /** Регіон, у якому зараз човен. */
  region: RegionId;
  coins: number;
  muted: boolean;
  /** Налаштування: гучність музики й звуків 0…1, чутливість камери (множник). */
  music: number;
  sfx: number;
  sens: number;
  /** Регіони, про відкриття яких уже сказали гравцю. */
  mapNotified: RegionId[];
  delivered: number;
  time: number;
  tutorial: number;
  /** Виконані кроки туторіалу й показані поради (src/tutorial.ts). */
  tips: string[];
  /** Скільки разів непритомнів з уловом (перший раз улов лишається — урок, див. main.ts). */
  faints: number;
  regions: Partial<Record<RegionId, RegionSave>>;
}

const noLevels = (): Levels => ({ oxygen: 0, cargo: 0, speed: 0, magnet: 0, suit: 0, lift: 0, sprayer: 0, lamp: 0, deep: 0 });

export function defaultRegionSave(id: RegionId): RegionSave {
  return {
    anchor: 0,
    anchorsOwned: 0,
    anchorNotified: 0,
    gone: [],
    rescued: REGIONS[id].nets.map(() => false),
    milestones: new Array(BAND_COUNT).fill(0),
    species: [],
    levels: noLevels(),
    cleaners: 0,
    won: false,
    clean: 0,
    zoneTime: new Array(BAND_COUNT).fill(0),
    zoneDoneAt: new Array(BAND_COUNT).fill(0),
  };
}

export function defaultSave(): SaveData {
  return {
    version: SAVE_VERSION,
    region: 'bay',
    coins: 0,
    muted: false,
    music: 1,
    sfx: 1,
    sens: 1,
    mapNotified: [],
    delivered: 0,
    time: 0,
    tutorial: 0,
    tips: [],
    faints: 0,
    regions: { bay: defaultRegionSave('bay') },
  };
}

/** Прогрес регіону; якщо гравець там ще не був — створює порожній. */
export function regionSave(s: SaveData, id: RegionId): RegionSave {
  return (s.regions[id] ??= defaultRegionSave(id));
}

/** Дотягнути сирі дані регіону до поточного конфігу (кількість сіток, якорів, поясів). */
function normalizeRegion(id: RegionId, d: RawSave): RegionSave {
  const base = defaultRegionSave(id);
  const r: RegionSave = { ...base, ...d };
  r.gone = Array.isArray(d.gone) ? d.gone.filter((n: unknown) => typeof n === 'number') : [];
  r.rescued = base.rescued.map((_, i) => !!d.rescued?.[i]);
  r.milestones = base.milestones.map((_, i) => d.milestones?.[i] ?? 0);
  r.species = Array.isArray(d.species) ? d.species : [];
  r.levels = { ...base.levels, ...d.levels };
  r.cleaners = typeof d.cleaners === 'number' ? d.cleaners : 0;
  r.zoneTime = base.zoneTime.map((_, i) => d.zoneTime?.[i] ?? 0);
  r.zoneDoneAt = base.zoneDoneAt.map((_, i) => d.zoneDoneAt?.[i] ?? 0);
  r.anchorsOwned = Math.min(r.anchorsOwned, REGIONS[id].anchors.length - 1);
  r.anchor = Math.min(r.anchor, r.anchorsOwned);
  return r;
}

const versionOf = (d: RawSave): number => (typeof d.version === 'number' ? d.version : 1);

/** Довести сирі дані до версії `target`. Новіші за код збереження не чіпаємо. */
export function migrate(d: RawSave, migrations = MIGRATIONS, target = SAVE_VERSION): RawSave {
  for (let v = versionOf(d); v < target; v++) {
    const step = migrations[v];
    if (!step) throw new Error(`No save migration from v${v}`);
    d = { ...step(d), version: v + 1 };
  }
  return d;
}

export function loadSave(): SaveData | null {
  const raw = platform.getItem(KEY);
  if (!raw) return null;
  let d: RawSave;
  try {
    d = JSON.parse(raw) as RawSave;
    if (typeof d !== 'object' || d === null || typeof d.coins !== 'number') throw new Error('Bad save shape');
    const from = versionOf(d);
    // Перед міграцією лишаємо копію — якщо міграція виявиться хибною, прогрес можна відновити
    if (from < SAVE_VERSION) platform.setItem(`${KEY}-backup-v${from}`, raw);
    d = migrate(d);
  } catch (e) {
    console.warn('Save could not be loaded, starting a new game. The old data is kept under', `${KEY}-broken`, e);
    platform.setItem(`${KEY}-broken`, raw);
    return null;
  }
  const base = defaultSave();
  const s: SaveData = { ...base, ...d, version: Math.max(SAVE_VERSION, versionOf(d)), regions: {} };
  // Невідомі (новіші) регіони лишаємо як є, щоб не загубити їх при записі
  for (const [id, r] of Object.entries(d.regions ?? {})) {
    s.regions[id as RegionId] = id in REGIONS ? normalizeRegion(id as RegionId, r as RawSave) : (r as RegionSave);
  }
  if (!Array.isArray(s.tips)) s.tips = [];
  if (!REGION_IDS.includes(s.region)) s.region = 'bay';
  regionSave(s, s.region);
  return s;
}

export function writeSave(d: SaveData): void {
  platform.setItem(KEY, JSON.stringify(d));
}

export function clearSave(): void {
  platform.removeItem(KEY);
}
