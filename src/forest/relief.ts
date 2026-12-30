import { clamp, lerp, Noise2, smoothstep } from '../core/random';
import type { ForestSettings } from './types';

export type ReliefKind = 'hills' | 'mountains' | 'canyon' | 'basins' | 'crevices' | 'mesa' | 'dunes' | 'islands' | 'map';

export const RELIEFS: [ReliefKind, string][] = [
  ['hills', 'Холмы'], ['mountains', 'Горный склон'], ['canyon', 'Каньон'], ['basins', 'Впадины'], ['crevices', 'Расщелины'],
  ['mesa', 'Столовые горы'], ['dunes', 'Дюны'], ['islands', 'Острова'], ['map', 'Своя карта высот'],
];

export const MAP_N = 257;

/** Шум, у которого волны мельче двух шагов сетки плавно гаснут: иначе на крупных ячейках они превращаются в зубцы. */
function octave(wave: number, cell: number): number {
  return smoothstep(1.7, 3.4, wave / cell);
}

function fbm(n: Noise2, x: number, z: number, wave: number, octaves: number, gain: number, cell: number): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const keep = octave(wave, cell);
    norm += amp;
    if (keep > 0) sum += n.at(x / wave + i * 17.3, z / wave - i * 9.1) * amp * keep;
    amp *= gain;
    wave /= 2.03;
  }
  return sum / norm;
}

/**
 * Горный хребет: гребневой мультифрактал с искажением координат.
 * Мелкие детали появляются только на гребнях, а долины остаются гладкими, как после эрозии. Значения примерно от 0 до 1.
 */
export function mountain(n: Noise2, x: number, z: number, wave: number, cell: number): number {
  const wx = x + n.at(x / (wave * 0.62) + 5.2, z / (wave * 0.62)) * wave * 0.24;
  const wz = z + n.at(x / (wave * 0.62) - 3.7, z / (wave * 0.62) + 8.4) * wave * 0.24;
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let weight = 1;
  for (let i = 0; i < 7; i++) {
    const keep = octave(wave, cell);
    norm += amp;
    if (keep <= 0) {
      sum += amp * 0.3 * weight;
    } else {
      let ridge = 1 - Math.min(1, Math.abs(n.at(wx / wave + i * 13.7, wz / wave + i * 5.9)));
      ridge *= ridge;
      sum += lerp(0.3, ridge, keep) * weight * amp;
      weight = clamp(ridge * 1.7, 0, 1);
    }
    amp *= 0.52;
    wave /= 2.07;
  }
  return sum / norm;
}

/** Ступени осадочных пород: ровные полки и крутые стенки между ними. */
function terraces(t: number, steps: number, hard: number): number {
  const s = t * steps;
  const i = Math.floor(s);
  return lerp(t, (i + smoothstep(0.5 - 0.5 * (1 - hard * 0.8), 0.5 + 0.5 * (1 - hard * 0.8), s - i)) / steps, hard);
}

/** Ближайшие две точки клеточного шума: расстояния и случайное число ближайшей. */
function cells(x: number, z: number): { near: number; next: number; id: number } {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  let near = 9;
  let next = 9;
  let id = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = ix + i;
      const cz = iz + j;
      let h = Math.imul(cx, 374761393) ^ Math.imul(cz, 668265263);
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      const a = ((h ^ (h >>> 16)) >>> 0) / 4294967296;
      const b = (Math.imul(h, 48271) >>> 0) / 4294967296;
      const d = Math.hypot(cx + 0.15 + a * 0.7 - x, cz + 0.15 + b * 0.7 - z);
      if (d < near) {
        next = near;
        near = d;
        id = b;
      } else if (d < next) next = d;
    }
  }
  return { near, next, id };
}

export class Relief {
  private readonly n: Noise2;
  private readonly half: number;

  /** glade: выровнять середину участка на нулевой высоте, там стоит дерево из редактора. */
  constructor(private readonly s: ForestSettings, private readonly map: Uint16Array | null, private readonly glade = false) {
    this.n = new Noise2(s.seed);
    this.half = s.terrain.size / 2;
    if (!glade) return;
    // Средняя высота вокруг поляны становится нулём, иначе дерево оказалось бы на дне чаши или на столбе.
    for (let i = 0; i < 48; i++) {
      const a = (i / 16) * Math.PI * 2;
      const r = 45 + Math.floor(i / 16) * 18;
      this.base += this.local(Math.cos(a) * r, Math.sin(a) * r, 1) / 48;
    }
  }

  /** На сколько метров опущена вся местность вокруг поляны. */
  base = 0;

  /** Высота в точке; cell задаёт шаг сетки, на которой её увидят. */
  at(x: number, z: number, cell: number): number {
    const t = this.s.terrain;
    const r = Math.hypot(x, z);
    let h = this.local(x, z, cell) - this.base;
    if (this.glade) h *= smoothstep(9, 62, r);
    if (t.peaks > 0) {
      // Фронт гор неровный: где-то предгорья подходят ближе, где-то открывается долина.
      const front = r * (1 + 0.3 * this.n.at(x / 520 + 31, z / 520 - 12));
      const rise = smoothstep(t.distance * 0.45, t.distance * 1.5, front);
      if (rise > 0) {
        const mass = 0.42 + 0.75 * smoothstep(-0.45, 0.4, this.n.at(x / 760 - 7, z / 760 + 3));
        const m = mountain(this.n, x + 900, z - 400, 640, cell);
        h = lerp(h, h * 0.4, rise) + rise * t.peaks * mass * (0.06 + 1.05 * m ** 1.3);
      }
    }
    return h;
  }

  private local(x: number, z: number, cell: number): number {
    const { terrain: t } = this.s;
    const n = this.n;
    const R = t.relief;
    const f = 62 * t.scale;
    const gain = 0.28 + t.rough * 0.32;
    const rolling = () => fbm(n, x, z, f, 6, gain, cell) * 1.35;
    switch (t.kind) {
      case 'mountains': {
        const m = mountain(n, x, z, f * 3.2, cell);
        return R * (2.6 * m ** 1.3 - 0.75 + fbm(n, x + 90, z, f, 4, gain, cell) * 0.3);
      }
      case 'canyon': {
        const bend = n.at(z / (f * 2.6), 4.4) * f * 1.05 + n.at(z / (f * 0.9), 9.1) * f * 0.28;
        const away = Math.abs(x + bend);
        const wobble = fbm(n, x, z, f * 0.5, 4, 0.5, cell) * f * 0.3;
        const floor = f * 0.24;
        // Боковые промоины врезаются в стенки.
        const gully = (1 - Math.min(1, Math.abs(n.at(x / (f * 1.1) + 20, z / (f * 0.55))) * 2.4)) * f * 0.55;
        const k = smoothstep(floor, floor + f * 0.62, away + wobble - Math.max(0, gully));
        const wall = terraces(k, 5, 0.4 + 0.55 * t.ridge);
        return R * (-0.78 + 1.75 * wall + fbm(n, x, z, f * 0.6, 4, gain, cell) * (0.08 + 0.22 * wall));
      }
      case 'basins': {
        const c = cells(x / (f * 1.35), z / (f * 1.35));
        const warp = n.at(x / (f * 0.5), z / (f * 0.5)) * 0.09;
        const bowl = 1 - smoothstep(0.08, 0.36 + 0.14 * c.id, c.near + warp);
        const rim = Math.exp(-(((c.near + warp - 0.46) / 0.1) ** 2));
        return R * (rolling() * 0.45 + 0.35 + rim * 0.22 - bowl * (0.9 + 0.9 * c.id));
      }
      case 'crevices': {
        const wx = x + fbm(n, x, z, f * 0.6, 3, 0.5, cell) * f * 0.55;
        const wz = z + fbm(n, x + 70, z - 30, f * 0.6, 3, 0.5, cell) * f * 0.55;
        const c = cells(wx / (f * 1.15), wz / (f * 1.15));
        const wide = 0.05 + 0.07 * (n.at(x / (f * 2), z / (f * 2) + 50) + 0.6);
        const crack = 1 - smoothstep(wide * 0.35, wide + 0.07, c.next - c.near);
        return R * (rolling() * 0.5 + 0.45 + (c.id - 0.5) * 0.35 - crack * 1.75);
      }
      case 'mesa': {
        const m = fbm(n, x, z, f * 1.5, 4, 0.42, cell);
        const top = smoothstep(0.02, 0.2, m);
        const wall = terraces(top, 4, 0.35 + 0.55 * t.ridge);
        const scree = smoothstep(-0.14, 0.02, m) * 0.16;
        return R * (-0.55 + scree + 1.75 * wall + fbm(n, x, z, f * 0.5, 4, gain, cell) * 0.16);
      }
      case 'dunes': {
        const wave = f * 0.62;
        const bend = n.at(x / (f * 1.9), z / (f * 1.9)) * 1.1 + n.at(x / (f * 0.7), z / (f * 0.7) + 7) * 0.22;
        const u = (x * 0.82 + z * 0.57) / wave + bend;
        const p = u - Math.floor(u);
        // Пологий наветренный склон и крутой подветренный.
        const ridge = p < 0.72 ? smoothstep(0, 0.72, p) : 1 - smoothstep(0.72, 1, p);
        const size = 0.45 + 0.7 * smoothstep(-0.4, 0.5, n.at(x / (f * 2.4) + 11, z / (f * 2.4)));
        return R * (ridge * size * 1.15 - 0.5 + fbm(n, x, z, f * 2.2, 3, 0.4, cell) * 0.6);
      }
      case 'islands': {
        const d = Math.hypot(x, z) / this.half;
        const m = fbm(n, x, z, f * 1.25, 6, gain, cell) * 1.5;
        // Главный остров на участке, вокруг него в море разбросаны мелкие.
        const islets = n.at(x / (f * 3.4) + 60, z / (f * 3.4) - 25) * 1.5 + m * 0.35 - 0.38;
        const land = Math.max(m + 0.42 - 0.62 * d * d, lerp(-1, islets, smoothstep(1.3, 2.4, d)));
        return R * (land > 0 ? land ** 1.15 * 1.25 : Math.max(-1.6, land * 1.3)) - R * 0.2;
      }
      case 'map': {
        if (!this.map) return R * rolling();
        const edge = Math.max(Math.abs(x), Math.abs(z)) / this.half;
        const h = (this.sampleMap(x, z) * 2 - 1) * R;
        // За краем карты рельеф плавно переходит в обычные холмы.
        return edge <= 1 ? h : lerp(h, R * rolling() * 0.6, smoothstep(1, 1.9, edge));
      }
      default: {
        const crest = (mountain(n, x + 40, z, f * 1.9, cell) - 0.42) * 2.9;
        return lerp(rolling(), crest, t.ridge) * R;
      }
    }
  }

  private sampleMap(x: number, z: number): number {
    const m = this.map!;
    const u = clamp((x / this.half + 1) * 0.5, 0, 1) * (MAP_N - 1);
    const v = clamp((z / this.half + 1) * 0.5, 0, 1) * (MAP_N - 1);
    const i = Math.min(MAP_N - 2, Math.floor(u));
    const j = Math.min(MAP_N - 2, Math.floor(v));
    const a = j * MAP_N + i;
    return lerp(lerp(m[a], m[a + 1], u - i), lerp(m[a + MAP_N], m[a + MAP_N + 1], u - i), v - j) / 65535;
  }
}
