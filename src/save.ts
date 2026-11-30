import { ANCHORS, BAND_COUNT, NETS, type Levels, type SpeciesId } from './config';
import { platform } from './platform';

const KEY = 'clean-ocean-save-v3';

export interface SaveData {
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
}

export function defaultSave(): SaveData {
  return {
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
  };
}

export function loadSave(): SaveData | null {
  const raw = platform.getItem(KEY);
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Partial<SaveData>;
    if (typeof d.coins !== 'number') return null;
    const base = defaultSave();
    const s: SaveData = { ...base, ...d, levels: { ...base.levels, ...d.levels } };
    s.rescued = NETS.map((_, i) => !!d.rescued?.[i]);
    s.milestones = base.milestones.map((_, i) => d.milestones?.[i] ?? 0);
    s.anchorsOwned = Math.min(s.anchorsOwned, ANCHORS.length - 1);
    s.anchor = Math.min(s.anchor, s.anchorsOwned);
    return s;
  } catch {
    return null;
  }
}

export function writeSave(d: SaveData): void {
  platform.setItem(KEY, JSON.stringify(d));
}

export function clearSave(): void {
  platform.removeItem(KEY);
}
