import { clamp, Noise2, Rng, smoothstep } from '../core/random';
import type { Terrain } from './terrain';
import type { ForestDoc, Species } from './types';

export interface PlantedTree { species: number; x: number; y: number; z: number; scale: number; rot: number; tint: number }

/** Равномерная сетка для быстрых проверок расстояния между деревьями. */
export class Spacing {
  private readonly cells = new Map<number, [number, number][]>();

  constructor(private readonly gap: number) {}

  private key(i: number, j: number): number {
    return (i + 5000) * 10007 + (j + 5000);
  }

  free(x: number, z: number, gap = this.gap): boolean {
    const i = Math.floor(x / this.gap);
    const j = Math.floor(z / this.gap);
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        for (const [px, pz] of this.cells.get(this.key(i + a, j + b)) ?? []) {
          if ((px - x) ** 2 + (pz - z) ** 2 < gap * gap) return false;
        }
      }
    }
    return true;
  }

  add(x: number, z: number): void {
    const k = this.key(Math.floor(x / this.gap), Math.floor(z / this.gap));
    const cell = this.cells.get(k);
    if (cell) cell.push([x, z]);
    else this.cells.set(k, [[x, z]]);
  }
}

/** Выбор породы: доля из настроек, усиленная пятнами шума, чтобы породы росли группами. */
export function pickSpecies(species: Species[], noises: Noise2[], x: number, z: number, grouping: number, roll: number): number {
  let sum = 0;
  const w = species.map((s, i) => {
    const v = s.weight * Math.exp(noises[i].fbm(x / 34, z / 34, 2) * grouping * 7);
    sum += v;
    return v;
  });
  if (sum <= 0) return -1;
  let r = roll * sum;
  for (let i = 0; i < w.length; i++) {
    r -= w[i];
    if (r <= 0) return i;
  }
  return w.length - 1;
}

export function speciesNoises(doc: ForestDoc): Noise2[] {
  return doc.species.map((_, i) => new Noise2(doc.settings.seed * 31 + i * 977 + 5));
}

export function plantForest(doc: ForestDoc, terrain: Terrain): PlantedTree[] {
  const { plant, seed } = doc.settings;
  const out: PlantedTree[] = [];
  if (!doc.species.length) return out;
  const index = new Map(doc.species.map((s, i) => [s.key, i]));
  const spacing = new Spacing(Math.max(0.8, plant.spacing));

  for (const m of doc.manual) {
    const s = index.get(m.key);
    if (s === undefined || Math.max(Math.abs(m.x), Math.abs(m.z)) > terrain.half) continue;
    spacing.add(m.x, m.z);
    out.push({ species: s, x: m.x, y: terrain.heightAt(m.x, m.z), z: m.z, scale: m.scale * doc.species[s].scale, rot: m.rot, tint: (m.rot * 7.13) % 1 });
  }

  const rng = new Rng(seed ^ 0x3c6ef372);
  const glade = new Noise2(seed + 91);
  const noises = speciesNoises(doc);
  const slopeLimit = Math.cos((plant.slope * Math.PI) / 180);
  let left = Math.round(plant.count);
  const half = terrain.half * 0.98;
  for (let i = 0; i < plant.count * 14 && left > 0; i++) {
    // Число бросков на попытку постоянно, поэтому правка одной настройки не перетасовывает весь лес.
    const x = rng.range(-half, half);
    const z = rng.range(-half, half);
    const a = rng.next();
    const b = rng.next();
    const size = rng.signed();
    const rot = rng.next() * Math.PI * 2;
    const tint = rng.next();
    const density = smoothstep(-0.25, 0.3, glade.fbm(x / 40, z / 40, 3));
    if (a > 1 - plant.clump * (1 - density) * 1.05) continue;
    const y = terrain.heightAt(x, z);
    if (terrain.water !== null && y < terrain.water + 0.6) continue;
    if (terrain.flatness(x, z) < slopeLimit) continue;
    if (!spacing.free(x, z)) continue;
    const s = pickSpecies(doc.species, noises, x, z, plant.grouping, b);
    if (s < 0) continue;
    spacing.add(x, z);
    left--;
    // Стёртое дерево всё равно занимает своё место в счёте, иначе вместо него выросло бы другое.
    if (doc.erased.some((e) => (e.x - x) ** 2 + (e.z - z) ** 2 < e.r * e.r)) continue;
    out.push({ species: s, x, y, z, scale: doc.species[s].scale * clamp(1 + size * plant.sizeVar, 0.2, 3), rot, tint });
  }
  return out;
}

/** Докуда вокруг участка стоят полноценные деревья с уровнями детализации. */
export const farReach = (half: number, detail = 1): number => Math.max(half * 2.2, 260) * (detail > 1 ? 1 + (detail - 1) * 0.35 : 0.6 + detail * 0.4);
const FAR_LIMIT = 9000;
/** Размер клетки горного леса в долях расстояния: чем дальше, тем крупнее клетка, а на экране густота одинаковая. */
const REMOTE_STEP = 0.0122;
const REMOTE_LIMIT = 60000;

/** Породы на склонах: выше в горах хвойные вытесняют лиственные. */
function mountainSpecies(doc: ForestDoc, terrain: Terrain): (x: number, y: number, z: number, roll: number) => number {
  const noises = speciesNoises(doc);
  const { terrain: t, plant } = doc.settings;
  const conifer = doc.species.map((s) => s.params.leaves.type === 'needle');
  const mixed = conifer.includes(true) && conifer.includes(false);
  const line = Number.isFinite(terrain.snowLine) ? terrain.snowLine : t.peaks;
  return (x, y, z, roll) => {
    // Издалека видны только крупные пятна пород, мелкие сливаются в рябь.
    x *= 0.35;
    z *= 0.35;
    if (!mixed) return pickSpecies(doc.species, noises, x, z, plant.grouping, roll);
    const high = smoothstep(line * 0.1, line * 0.6, y);
    return pickSpecies(doc.species.map((s, i) => ({ ...s, weight: s.weight * (conifer[i] ? 1 + high * 2 : 1 - high * 0.9) })), noises, x, z, plant.grouping, roll);
  };
}

/**
 * Лес вокруг участка: на холмах и в предгорьях.
 * Клетки сетки со случайным сдвигом дают ровную густоту без проверок расстояния.
 */
export function plantFar(doc: ForestDoc, terrain: Terrain, detail = 1): PlantedTree[] {
  const { plant, seed } = doc.settings;
  const out: PlantedTree[] = [];
  if (!doc.species.length || plant.far <= 0) return out;
  const { half } = terrain;
  const reach = farReach(half, detail);
  const limit = FAR_LIMIT * Math.max(1, (reach / farReach(half)) ** 2);
  const step = Math.max(4.2, Math.sqrt((Math.PI * reach * reach - 4 * half * half) / limit));
  const n = Math.ceil(reach / step);
  const rng = new Rng(seed ^ 0x1b873593);
  const pick = mountainSpecies(doc, terrain);
  for (let j = -n; j < n; j++) {
    for (let i = -n; i < n; i++) {
      const x = (i + rng.next()) * step;
      const z = (j + rng.next()) * step;
      const keep = rng.next();
      const roll = rng.next();
      const size = rng.signed();
      const rot = rng.next() * Math.PI * 2;
      const tint = rng.next();
      if (Math.max(Math.abs(x), Math.abs(z)) < half || Math.hypot(x, z) > reach) continue;
      const y = terrain.heightAt(x, z);
      const wood = terrain.farWood(x, y, z, terrain.flatness(x, z));
      if (keep > wood) continue;
      const s = pick(x, y, z, roll);
      if (s < 0) continue;
      out.push({ species: s, x, y, z, scale: doc.species[s].scale * clamp(1 + size * plant.sizeVar, 0.2, 3) * (0.65 + 0.35 * Math.min(1, wood)), rot, tint });
    }
  }
  return out;
}

/** Лес на самих горах, до десятков тысяч деревьев. Считается по частям, чтобы не останавливать картинку. */
export function* plantRemote(doc: ForestDoc, terrain: Terrain, detail = 1): Generator<void, PlantedTree[]> {
  const { plant, seed } = doc.settings;
  const out: PlantedTree[] = [];
  if (!doc.species.length || plant.far <= 0) return out;
  const from = farReach(terrain.half, detail);
  const to = terrain.reach * 0.86;
  const rng = new Rng(seed ^ 0x52dce729);
  const pick = mountainSpecies(doc, terrain);
  let r = from;
  for (let ring = 0; r < to && out.length < REMOTE_LIMIT; ring++) {
    const step = Math.max(4.4, r * REMOTE_STEP);
    const n = Math.floor((Math.PI * 2 * r) / step);
    for (let i = 0; i < n; i++) {
      const a = ((i + rng.next()) / n) * Math.PI * 2;
      const d = r + rng.next() * step;
      const keep = rng.next();
      const roll = rng.next();
      const size = rng.signed();
      const tint = rng.next();
      const x = Math.cos(a) * d;
      const z = Math.sin(a) * d;
      const y = terrain.heightAt(x, z);
      const wood = terrain.farWood(x, y, z, terrain.flatness(x, z));
      if (keep > wood) continue;
      const s = pick(x, y, z, roll);
      if (s < 0) continue;
      // Вдали одна крона изображает несколько соседних, поэтому она немного крупнее настоящей.
      const crowd = clamp(step / 9, 1, 1.5);
      out.push({ species: s, x, y, z, scale: doc.species[s].scale * clamp(1 + size * plant.sizeVar, 0.3, 2) * (0.6 + 0.4 * Math.min(1, wood)) * crowd, rot: roll * 40, tint });
    }
    r += step;
    yield;
  }
  return out;
}
