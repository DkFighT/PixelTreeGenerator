import { mergeKnown, PRESETS } from '../tree/params';
import { DEFAULT_FOREST, type ForestDoc, type ForestSettings, type Species } from './types';

type Part = { [K in keyof ForestSettings]?: Partial<ForestSettings[K]> };
export interface Biome { id: string; label: string; settings: Part; species: [name: string, weight: number, scale?: number][] }

const DESERT = { grassA: '#a08a4c', grassB: '#b8a05c', soil: '#a5703f', rock: '#a8603c', sand: '#d2a468' };

export const BIOMES: Biome[] = [
  { id: 'hills', label: 'Лесные холмы', settings: {}, species: [['Ель', 1], ['Берёза', 0.7], ['Дуб', 0.6]] },
  {
    id: 'alps', label: 'Альпы', species: [['Ель', 1.4], ['Сосна', 0.8]],
    settings: {
      terrain: { kind: 'mountains', relief: 17, scale: 1.1, rough: 0.45, peaks: 290, distance: 950, water: 0.3, snow: 0.5, strata: 0.2 },
      water: { clarity: 0.75, waves: 0.8 },
      colors: { grassA: '#5b7f38', grassB: '#8fa650', soil: '#6a5a46', rock: '#6b6d72', sand: '#a39c8c' },
      plant: { count: 380, slope: 42, clump: 0.9 }, ground: { rocks: 260, grassHeight: 0.32 },
      flora: { bushKind: 'juniper', bushes: 0.35, flowers: 0.8, flowerA: '#f2f0ea', flowerB: '#4d6fd0', ferns: 0.15, tallGrass: 0.2, reeds: 0.2, lilies: 0 },
    },
  },
  {
    id: 'canyon', label: 'Каньон', species: [['Сосна', 1, 0.7], ['Сухое', 0.5, 0.7]],
    settings: {
      terrain: { kind: 'canyon', relief: 19, scale: 1, rough: 0.5, ridge: 0.75, peaks: 130, distance: 840, water: 0.04, snow: 0, arid: 0.42, strata: 0.85 },
      water: { clarity: 0.45 },
      colors: { ...DESERT, grassA: '#7f8445', grassB: '#a59a55' },
      plant: { count: 130, spacing: 5, slope: 30, far: 0.4 }, ground: { grass: 0.4, grassHeight: 0.35, rocks: 320 },
      flora: { bushKind: 'dry', bushes: 0.5, flowers: 0.15, flowerA: '#f0c25a', flowerB: '#d0603f', ferns: 0, tallGrass: 0.5, mushrooms: 0, lilies: 0, reeds: 0.5, cacti: 0.25 },
    },
  },
  {
    id: 'basins', label: 'Впадины с озёрами', species: [['Берёза', 1], ['Ель', 0.8], ['Ива', 0.35, 0.8]],
    settings: {
      terrain: { kind: 'basins', relief: 11, scale: 0.9, rough: 0.35, peaks: 150, distance: 810, water: 0.44, snow: 0.3 },
      flora: { reeds: 0.9, lilies: 0.9, flowers: 0.6, ferns: 0.6 },
    },
  },
  {
    id: 'crevices', label: 'Расщелины', species: [['Сосна', 1, 0.85], ['Ель', 0.5, 0.8]],
    settings: {
      terrain: { kind: 'crevices', relief: 13, scale: 1, rough: 0.55, peaks: 230, distance: 690, water: 0, snow: 0.35, strata: 0.35 },
      colors: { grassA: '#56703a', grassB: '#84904e', soil: '#5d5144', rock: '#6f7174', sand: '#9a9182' },
      plant: { count: 260, slope: 36 }, ground: { rocks: 380, grassHeight: 0.32 },
      flora: { bushKind: 'juniper', ferns: 0.7, flowers: 0.35, mushrooms: 0.3, tallGrass: 0.2 },
    },
  },
  {
    id: 'mesa', label: 'Столовые горы', species: [['Сухое', 1, 0.6], ['Сосна', 0.4, 0.6]],
    settings: {
      terrain: { kind: 'mesa', relief: 20, scale: 1.1, rough: 0.4, ridge: 0.8, peaks: 150, distance: 780, water: 0, snow: 0, arid: 0.6, strata: 1 },
      colors: DESERT, plant: { count: 60, spacing: 7, slope: 26, far: 0.2 }, ground: { grass: 0.25, grassHeight: 0.35, rocks: 260 },
      flora: { bushKind: 'dry', bushes: 0.45, flowers: 0.1, flowerA: '#f0c25a', flowerB: '#d0603f', ferns: 0, tallGrass: 0.4, mushrooms: 0, reeds: 0, lilies: 0, cacti: 0.6 },
    },
  },
  {
    id: 'dunes', label: 'Пустыня', species: [['Пальма', 1, 0.9]],
    settings: {
      terrain: { kind: 'dunes', relief: 10, scale: 1.1, rough: 0.2, peaks: 60, distance: 1050, water: 0.1, snow: 0, arid: 1, strata: 0.6 },
      colors: { ...DESERT, sand: '#dcb27a' }, plant: { count: 24, spacing: 5, clump: 1, far: 0 }, ground: { grass: 0.1, rocks: 40 },
      flora: { bushKind: 'dry', bushes: 0.12, flowers: 0, ferns: 0, tallGrass: 0.35, mushrooms: 0, reeds: 0.8, lilies: 0.2, cacti: 0.25 },
      life: { animals: 0.1, birds: 0.3, insects: 0.1, clouds: 0.3 },
    },
  },
  {
    id: 'savanna', label: 'Саванна', species: [['Баобаб', 0.4], ['Сухое', 0.4], ['Дуб', 0.3, 0.6]],
    settings: {
      terrain: { kind: 'hills', relief: 5, scale: 1.6, rough: 0.2, ridge: 0, peaks: 110, distance: 1080, water: 0.24, snow: 0, arid: 0.25, strata: 0.3 },
      colors: { grassA: '#a3913f', grassB: '#c9ad56', soil: '#8f6237', rock: '#8c7a66', sand: '#c9a266' },
      plant: { count: 60, spacing: 9, clump: 0.7, far: 0.28 }, ground: { grass: 1, grassHeight: 0.65, rocks: 60 },
      flora: { bushKind: 'dry', bushes: 0.4, flowers: 0.1, flowerA: '#f0d060', flowerB: '#d87a3a', ferns: 0, tallGrass: 1, mushrooms: 0, reeds: 0.7, cacti: 0 },
    },
  },
  {
    id: 'island', label: 'Тропический остров', species: [['Пальма', 1], ['Джунгли', 0.5, 0.75]],
    settings: {
      terrain: { kind: 'islands', relief: 13, scale: 1.1, rough: 0.35, peaks: 0, distance: 900, water: 0.5, snow: 0, strata: 0.1 },
      water: { clarity: 0.85, waves: 1.2 },
      colors: { grassA: '#4e8a35', grassB: '#93b04a', soil: '#7a5a3c', rock: '#6d665f', sand: '#e2cc9a', water: '#137a86' },
      plant: { count: 260, spacing: 4, clump: 0.6, far: 0.7 }, ground: { rocks: 70 },
      flora: { bushKind: 'flowering', bushes: 0.8, flowers: 0.6, flowerA: '#ffd9e6', flowerB: '#e0456f', ferns: 0.9, mushrooms: 0.1, reeds: 0.1, lilies: 0 },
    },
  },
  {
    id: 'swamp', label: 'Болото', species: [['Ива', 1, 0.85], ['Сухое', 0.45], ['Берёза', 0.5, 0.8]],
    settings: {
      terrain: { kind: 'hills', relief: 2.6, scale: 0.55, rough: 0.5, ridge: 0, peaks: 45, distance: 930, water: 0.66, snow: 0 },
      water: { clarity: 0.22, waves: 0.35, caustics: 0.4 },
      colors: { grassA: '#4b5c2c', grassB: '#7b8240', soil: '#453a2b', rock: '#5f6058', sand: '#5d513a', water: '#2b3a2a' },
      plant: { count: 260, spacing: 4.5, clump: 0.6 }, ground: { grass: 0.9, grassHeight: 0.6, rocks: 30 },
      flora: { bushKind: 'leafy', bushes: 0.5, flowers: 0.25, flowerA: '#efe7c8', flowerB: '#c9b445', ferns: 0.8, tallGrass: 0.7, reeds: 1, mushrooms: 0.7, lilies: 1 },
    },
  },
  {
    id: 'taiga', label: 'Тайга', species: [['Ель', 1.6], ['Сосна', 1], ['Берёза', 0.25]],
    settings: {
      terrain: { kind: 'hills', relief: 9, scale: 1.3, rough: 0.4, ridge: 0.15, peaks: 210, distance: 930, water: 0.36, snow: 0.6 },
      colors: { grassA: '#4a6335', grassB: '#7c8a4c', soil: '#5b4a38', rock: '#757872', sand: '#8f8570' },
      plant: { count: 620, spacing: 3.4, clump: 0.5, far: 1 }, ground: { grass: 0.55, rocks: 140 },
      flora: { bushKind: 'juniper', bushes: 0.5, flowers: 0.2, flowerA: '#f3efe2', flowerB: '#a45bbf', ferns: 0.9, mushrooms: 0.8, tallGrass: 0.15 },
    },
  },
];

const presetSpecies = ([name, weight, scale = 1]: Biome['species'][number]): Species => {
  const params = PRESETS.find((p) => p.name === name)!;
  return { key: `preset:${name}`, name, params: structuredClone(params), weight, scale };
};

/** Меняет ландшафт на выбранный биом. Свои деревья остаются, готовые заменяются подходящими. Возвращает true, если породы заменены. */
export function applyBiome(doc: ForestDoc, biome: Biome): boolean {
  const { seed, terrain } = doc.settings;
  const settings = structuredClone(DEFAULT_FOREST);
  mergeKnown(settings as unknown as Record<string, unknown>, biome.settings);
  // Зерно, размер участка и вид текстур принадлежат человеку, а не биому.
  settings.seed = seed;
  settings.terrain.size = terrain.size;
  settings.terrain.bump = terrain.bump;
  settings.terrain.texture = terrain.texture;
  doc.settings = settings;
  const stock = doc.species.every((s) => s.key.startsWith('preset:'));
  if (stock) doc.species = biome.species.map(presetSpecies);
  return stock;
}
