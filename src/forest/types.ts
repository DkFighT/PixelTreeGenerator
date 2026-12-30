import { MAP_N, RELIEFS, type ReliefKind } from './relief';
import { completeTree, mergeKnown, type TreeParams } from '../tree/params';

export type BushKind = 'mixed' | 'leafy' | 'flowering' | 'juniper' | 'dry';
export const BUSH_KINDS: [BushKind, string][] = [['mixed', 'Разные'], ['leafy', 'Лиственные'], ['flowering', 'Цветущие'], ['juniper', 'Можжевельник'], ['dry', 'Сухие']];

export interface ForestSettings {
  seed: number;
  terrain: {
    kind: ReliefKind;
    size: number;
    relief: number;
    scale: number;
    rough: number;
    ridge: number;
    /** Высота гор на горизонте и расстояние до них, метры. */
    peaks: number;
    distance: number;
    water: number;
    snow: number;
    /** Засушливость: доля песка вместо травы. */
    arid: number;
    /** Слоистость скал. */
    strata: number;
    /** Сила рельефа на текстурах земли и их масштаб. */
    bump: number;
    texture: number;
  };
  /** Прозрачность, отражения, блики на дне, рябь и прибой с пеной. */
  water: { clarity: number; reflect: number; caustics: number; waves: number; surf: number };
  colors: { grassA: string; grassB: string; soil: string; rock: string; sand: string; water: string };
  plant: { count: number; spacing: number; clump: number; grouping: number; sizeVar: number; slope: number; far: number };
  ground: { grass: number; grassHeight: number; rocks: number };
  flora: {
    bushKind: BushKind;
    bushes: number;
    flowers: number;
    flowerA: string;
    flowerB: string;
    ferns: number;
    tallGrass: number;
    reeds: number;
    mushrooms: number;
    lilies: number;
    cacti: number;
  };
  /** Обитатели и движение: густота каждого вида от 0 до 1. */
  life: { birds: number; animals: number; insects: number; clouds: number };
}

export interface Species {
  key: string;
  name: string;
  params: TreeParams;
  weight: number;
  scale: number;
}

export interface ManualTree { key: string; x: number; z: number; scale: number; rot: number }
export interface ErasedSpot { x: number; z: number; r: number }

export const SCULPT_N = 97;

export interface ForestDoc {
  id: string;
  name: string;
  updated: number;
  thumb: string;
  settings: ForestSettings;
  species: Species[];
  manual: ManualTree[];
  erased: ErasedSpot[];
  /** Правки рельефа кистью, сетка SCULPT_N на SCULPT_N; null, если рельеф не трогали. */
  sculpt: number[] | null;
  /** Загруженная карта высот MAP_N на MAP_N, 16 бит на точку, в base64. */
  heightmap: string | null;
}

export const DEFAULT_FOREST: ForestSettings = {
  seed: 4821,
  terrain: {
    kind: 'hills', size: 170, relief: 11, scale: 1, rough: 0.35, ridge: 0.25, peaks: 210, distance: 800, water: 0.42, snow: 0.35,
    arid: 0, strata: 0.15, bump: 0.8, texture: 1,
  },
  water: { clarity: 0.6, reflect: 1, caustics: 1, waves: 1, surf: 1 },
  colors: { grassA: '#5d7a33', grassB: '#93a048', soil: '#6d5439', rock: '#7d7a73', sand: '#b9a477', water: '#1f4a4e' },
  plant: { count: 340, spacing: 4.2, clump: 0.85, grouping: 0.6, sizeVar: 0.28, slope: 34, far: 0.95 },
  ground: { grass: 0.7, grassHeight: 0.42, rocks: 90 },
  flora: {
    bushKind: 'mixed', bushes: 0.45, flowers: 0.5, flowerA: '#f3efe2', flowerB: '#8b63c7',
    ferns: 0.4, tallGrass: 0.3, reeds: 0.6, mushrooms: 0.3, lilies: 0.5, cacti: 0,
  },
  life: { birds: 0.6, animals: 0.5, insects: 0.6, clouds: 0.7 },
};

export function packMap(map: Uint16Array): string {
  const bytes = new Uint8Array(map.buffer, map.byteOffset, map.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}

/** null, если строка повреждена или другого размера. */
export function unpackMap(text: string | null): Uint16Array | null {
  if (!text) return null;
  try {
    const raw = atob(text);
    if (raw.length !== MAP_N * MAP_N * 2) return null;
    return new Uint16Array(Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer);
  } catch {
    return null;
  }
}

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'object' && x !== null) : []);

/** Приводит внешние данные (файл импорта, старая запись) к корректному документу леса. */
export function completeForest(raw: unknown): ForestDoc {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const settings = structuredClone(DEFAULT_FOREST);
  mergeKnown(settings as unknown as Record<string, unknown>, r.settings);
  if (!RELIEFS.some(([id]) => id === settings.terrain.kind)) settings.terrain.kind = 'hills';
  if (!BUSH_KINDS.some(([id]) => id === settings.flora.bushKind)) settings.flora.bushKind = 'mixed';
  const heightmap = typeof r.heightmap === 'string' && unpackMap(r.heightmap) ? r.heightmap : null;
  if (settings.terrain.kind === 'map' && !heightmap) settings.terrain.kind = 'hills';
  const sculpt = Array.isArray(r.sculpt) && r.sculpt.length === SCULPT_N * SCULPT_N ? r.sculpt.map((v) => num(v, 0)) : null;
  return {
    id: typeof r.id === 'string' ? r.id : crypto.randomUUID(),
    name: typeof r.name === 'string' ? r.name : 'Новый лес',
    updated: num(r.updated, Date.now()),
    thumb: typeof r.thumb === 'string' && r.thumb.startsWith('data:image/') ? r.thumb : '',
    settings, sculpt, heightmap,
    species: list(r.species).map((s) => {
      const params = completeTree(s.params);
      return { key: String(s.key ?? crypto.randomUUID()), name: String(s.name ?? params.name), params, weight: num(s.weight, 1), scale: num(s.scale, 1) };
    }),
    manual: list(r.manual).map((m) => ({ key: String(m.key), x: num(m.x, 0), z: num(m.z, 0), scale: num(m.scale, 1), rot: num(m.rot, 0) })),
    erased: list(r.erased).map((e) => ({ x: num(e.x, 0), z: num(e.z, 0), r: num(e.r, 1) })),
  };
}
