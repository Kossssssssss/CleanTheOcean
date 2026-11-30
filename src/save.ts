import { ANCHORS, BAND_COUNT, NETS, type Levels, type SpeciesId } from './config';
import { platform } from './platform';

// Ключ більше не міняємо: новий ключ = скинутий прогрес у всіх гравців.
// Змінили формат — збільште SAVE_VERSION і додайте крок у MIGRATIONS.
const KEY = 'clean-ocean-save-v3';

/** Версія формату збереження. Старі збереження без поля `version` — це версія 1. */
export const SAVE_VERSION = 1;

export type RawSave = Record<string, any>;

/**
 * MIGRATIONS[n] переводить сирі дані з версії n у версію n + 1. Приклад для регіонів:
 *   1: (d) => ({ ...d, regions: { bay: { gone: d.gone, rescued: d.rescued } } }),
 */
const MIGRATIONS: Record<number, (d: RawSave) => RawSave> = {};

export interface SaveData {
  version: number;
  coins: number;
  levels: Levels;
  cleaners: number;
  anchor: number;
  anchorsOwned: number;
  /** Найдальший якір, про який уже сказали гравцю. */
  anchorNotified: number;
  gone: number[];
  rescued: boolean[];
  species: SpeciesId[];
  milestones: number[];
  muted: boolean;
  won: boolean;
  delivered: number;
  time: number;
  tutorial: number;
  /** Скільки секунд гри водолаз провів у кожній зоні. */
  zoneTime: number[];
  /** На якій секунді гри зону очищено на 100% (0 — ще ні). */
  zoneDoneAt: number[];
}

export function defaultSave(): SaveData {
  return {
    version: SAVE_VERSION,
    coins: 0,
    levels: { oxygen: 0, cargo: 0, speed: 0, magnet: 0 },
    cleaners: 0,
    anchor: 0,
    anchorsOwned: 0,
    anchorNotified: 0,
    gone: [],
    rescued: NETS.map(() => false),
    species: [],
    milestones: new Array(BAND_COUNT).fill(0),
    muted: false,
    won: false,
    delivered: 0,
    time: 0,
    tutorial: 0,
    zoneTime: new Array(BAND_COUNT).fill(0),
    zoneDoneAt: new Array(BAND_COUNT).fill(0),
  };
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
  const s: SaveData = { ...base, ...d, levels: { ...base.levels, ...d.levels }, version: Math.max(SAVE_VERSION, versionOf(d)) };
  s.rescued = NETS.map((_, i) => !!d.rescued?.[i]);
  s.milestones = base.milestones.map((_, i) => d.milestones?.[i] ?? 0);
  s.zoneTime = base.zoneTime.map((_, i) => d.zoneTime?.[i] ?? 0);
  s.zoneDoneAt = base.zoneDoneAt.map((_, i) => d.zoneDoneAt?.[i] ?? 0);
  s.anchorsOwned = Math.min(s.anchorsOwned, ANCHORS.length - 1);
  s.anchor = Math.min(s.anchor, s.anchorsOwned);
  return s;
}

export function writeSave(d: SaveData): void {
  platform.setItem(KEY, JSON.stringify(d));
}

export function clearSave(): void {
  platform.removeItem(KEY);
}
