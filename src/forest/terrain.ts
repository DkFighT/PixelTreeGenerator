import { clamp, lerp, Noise2, smoothstep } from '../core/random';
import { hexToLinear, mix3, type V3 } from '../tree/skeleton';
import { Relief } from './relief';
import { SCULPT_N, type ForestSettings } from './types';

/** Участок: ровная квадратная сетка. */
export const GRID = 256;
/** Даль: кольца вокруг участка. Шаг растёт с расстоянием, поэтому на экране ячейки везде одного размера. */
export const RINGS = 240;
export const SPOKES = 768;

export interface Patch {
  cols: number;
  rows: number;
  position: Float32Array;
  normal: Float32Array;
  color: Float32Array;
  /** Доли травы, почвы, камня и песка; недостающее до единицы это снег. */
  splat: Float32Array;
}

function makePatch(cols: number, rows: number): Patch {
  const n = cols * rows;
  return { cols, rows, position: new Float32Array(n * 3), normal: new Float32Array(n * 3), color: new Float32Array(n * 3), splat: new Float32Array(n * 4) };
}

/** flip: у дали столбцы идут по кругу, и лицевая сторона получается обратной. */
export function patchIndices(p: Patch, fromCol = 0, toCol = p.cols - 1, flip = false, fromRow = 0, toRow = p.rows - 1): Uint32Array {
  const out = new Uint32Array((toRow - fromRow) * (toCol - fromCol) * 6);
  let o = 0;
  for (let j = fromRow; j < toRow; j++) {
    for (let i = fromCol; i < toCol; i++) {
      const a = j * p.cols + i;
      const b = a + p.cols;
      out.set(flip ? [a, a + 1, b, a + 1, b + 1, b] : [a, b, a + 1, a + 1, b, b + 1], o);
      o += 6;
    }
  }
  return out;
}

export class Terrain {
  readonly near = makePatch(GRID + 1, GRID + 1);
  far = makePatch(SPOKES + 1, RINGS + 1);
  private spare = makePatch(SPOKES + 1, RINGS + 1);
  private readonly base = new Float32Array((GRID + 3) ** 2);
  private noise = new Noise2(1);
  private settings!: ForestSettings;
  private relief!: Relief;
  private job: Generator<void> | null = null;
  /** Радиус голой земли вокруг главного дерева; null в обычном лесу. */
  glade: number | null = null;
  half = 1;
  /** Радиус, до которого построена даль, и участок, вокруг которого она построена. */
  reach = 1;
  private farHalf = 1;
  /** Растёт каждый раз, когда готова новая даль. */
  farVersion = 0;
  /** null, если вода выключена. */
  water: number | null = null;
  /** Высота, с которой начинается снег. */
  snowLine = Infinity;

  /** Считает участок сразу и ставит в очередь даль: её досчитывает advance(). */
  generate(settings: ForestSettings, map: Uint16Array | null = null): void {
    this.settings = structuredClone(settings);
    this.noise = new Noise2(settings.seed);
    this.relief = new Relief(this.settings, map, this.glade !== null);
    const t = settings.terrain;
    this.half = t.size / 2;
    this.snowLine = t.snow > 0.01 ? lerp(t.relief + t.peaks * 1.25, t.relief * 0.1, t.snow) : Infinity;
    this.water = t.water > 0.01 ? lerp(-t.relief * 0.75, t.relief * 0.35, t.water) : null;
    // Поляна с главным деревом всегда остаётся сушей.
    if (this.water !== null) this.water -= this.relief.base;
    this.snowLine -= this.relief.base;
    if (this.glade !== null && this.water !== null) this.water = Math.min(this.water, -0.9);
    const cell = t.size / GRID;
    const p = this.near.position;
    // Сетка с каймой в один узел: на краю участка нормали считаются так же, как внутри.
    for (let j = -1; j <= GRID + 1; j++) {
      for (let i = -1; i <= GRID + 1; i++) {
        const x = i * cell - this.half;
        const z = j * cell - this.half;
        this.base[(j + 1) * (GRID + 3) + i + 1] = this.relief.at(x, z, cell);
        if (i < 0 || j < 0 || i > GRID || j > GRID) continue;
        const k = (j * (GRID + 1) + i) * 3;
        p[k] = x;
        p[k + 2] = z;
      }
    }
    this.job = this.buildFar();
  }

  /** Лес на дальних склонах вписан в их цвет, поэтому при смене его густоты даль нужно перекрасить. */
  stale(s: ForestSettings): boolean {
    return s.plant.far !== this.settings.plant.far || s.plant.clump !== this.settings.plant.clump;
  }

  /** Продвигает расчёт дали не дольше budget миллисекунд. Возвращает true в тот момент, когда даль обновилась. */
  advance(budget: number): boolean {
    if (!this.job) return false;
    const stop = performance.now() + budget;
    do {
      if (this.job.next().done) {
        this.job = null;
        return true;
      }
    } while (performance.now() < stop);
    return false;
  }

  /** Граница участка по направлению: у квадрата она разная. */
  private border(cos: number, sin: number, half: number): number {
    return half / Math.max(Math.abs(cos), Math.abs(sin));
  }

  private *buildFar(): Generator<void> {
    const patch = this.spare;
    const { relief, half, settings } = this;
    const reach = Math.max(half * 7, settings.terrain.distance * 2.6 + 350);
    const { position: p, normal: n } = patch;
    const cols = SPOKES + 1;
    for (let j = 0; j <= RINGS; j++) {
      // Первое кольцо спрятано под краем участка, последнее уносит землю за горизонт.
      const s = (j - 1) / (RINGS - 2);
      for (let i = 0; i <= SPOKES; i++) {
        const a = ((i % SPOKES) / SPOKES) * Math.PI * 2;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        const b = this.border(cos, sin, half);
        const r = j === 0 ? b * 0.965 : j === RINGS ? reach * 3 : b * (reach / b) ** s;
        const x = cos * r;
        const z = sin * r;
        const cell = Math.max((Math.PI * 2 * r) / SPOKES, (r * Math.log(reach / b)) / RINGS);
        const k = (j * cols + i) * 3;
        p[k] = x;
        p[k + 1] = relief.at(x, z, cell) - (j === 0 ? 1.4 : 0);
        p[k + 2] = z;
      }
      if (j % 2) yield;
    }
    for (let j = 0; j <= RINGS; j++) {
      for (let i = 0; i <= SPOKES; i++) {
        const l = (j * cols + ((i - 1 + SPOKES) % SPOKES)) * 3;
        const r = (j * cols + ((i + 1) % SPOKES)) * 3;
        const u = (Math.max(1, j - 1) * cols + i) * 3;
        const d = (Math.min(RINGS, Math.max(2, j + 1)) * cols + i) * 3;
        const [ax, ay, az] = [p[r] - p[l], p[r + 1] - p[l + 1], p[r + 2] - p[l + 2]];
        const [bx, by, bz] = [p[d] - p[u], p[d + 1] - p[u + 1], p[d + 2] - p[u + 2]];
        let nx = ay * bz - az * by;
        let ny = az * bx - ax * bz;
        let nz = ax * by - ay * bx;
        const len = Math.hypot(nx, ny, nz) * (ny < 0 ? -1 : 1) || 1;
        nx /= len;
        ny /= len;
        nz /= len;
        const k = (j * cols + i) * 3;
        n[k] = nx;
        n[k + 1] = ny;
        n[k + 2] = nz;
      }
      if (j % 6 === 0) yield;
    }
    for (let j = 0; j <= RINGS; j++) {
      this.paintRow(patch, j, null);
      if (j % 3 === 0) yield;
    }
    this.spare = this.far;
    this.far = patch;
    this.reach = reach;
    this.farHalf = half;
    this.farVersion++;
  }

  /** Применяет правки кистью и пересчитывает нормали участка. */
  shape(sculpt: Float32Array | null): void {
    const { position: p, normal: n } = this.near;
    const wide = GRID + 3;
    const cell = (this.half * 2) / GRID;
    const h = sculpt ? new Float32Array(this.base) : this.base;
    if (sculpt) {
      for (let j = 0; j < wide; j++) {
        for (let i = 0; i < wide; i++) h[j * wide + i] += this.sampleSculpt(sculpt, (i - 1) * cell - this.half, (j - 1) * cell - this.half);
      }
    }
    for (let j = 0; j <= GRID; j++) {
      for (let i = 0; i <= GRID; i++) {
        const a = (j + 1) * wide + i + 1;
        const k = (j * (GRID + 1) + i) * 3;
        p[k + 1] = h[a];
        const sx = (h[a + 1] - h[a - 1]) / (cell * 2);
        const sz = (h[a + wide] - h[a - wide]) / (cell * 2);
        const len = Math.hypot(sx, 1, sz);
        n[k] = -sx / len;
        n[k + 1] = 1 / len;
        n[k + 2] = -sz / len;
      }
    }
  }

  /** Высоты участка сеткой n на n, посчитанные заново с нужной подробностью. */
  heights(n: number, sculpt: Float32Array | null): Float32Array {
    const cell = (this.half * 2) / (n - 1);
    const out = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = i * cell - this.half;
        const z = j * cell - this.half;
        out[j * n + i] = this.relief.at(x, z, cell) + (sculpt ? this.sampleSculpt(sculpt, x, z) : 0);
      }
    }
    return out;
  }

  private sampleSculpt(s: Float32Array, x: number, z: number): number {
    const edge = Math.max(Math.abs(x), Math.abs(z)) / this.half;
    if (edge >= 1) return 0;
    const fx = (x / this.half + 1) * 0.5 * (SCULPT_N - 1);
    const fz = (z / this.half + 1) * 0.5 * (SCULPT_N - 1);
    const i = Math.min(SCULPT_N - 2, Math.floor(fx));
    const j = Math.min(SCULPT_N - 2, Math.floor(fz));
    const u = fx - i;
    const v = fz - j;
    const k = j * SCULPT_N + i;
    // У самого края правки сходят на нет, чтобы участок не отрывался от дали.
    return lerp(lerp(s[k], s[k + 1], u), lerp(s[k + SCULPT_N], s[k + SCULPT_N + 1], u), v) * (1 - smoothstep(0.93, 1, edge));
  }

  /** Насколько густым здесь был бы дальний лес: общая мера для деревьев и для цвета склонов под ними. */
  farWood(x: number, y: number, z: number, up: number): number {
    if (this.water !== null && y < this.water + 0.6) return 0;
    const { plant, terrain: t } = this.settings;
    const band = 8 + t.peaks * 0.16;
    const alpine = this.snowLine === Infinity ? 1 : 1 - smoothstep(this.snowLine - band, this.snowLine, y + this.noise.at(x / 60, z / 60) * band * 0.4);
    const grove = 1 - plant.clump * 0.5 * (1 - smoothstep(-0.45, 0.05, this.noise.at(x / 95 + 63, z / 95)));
    return plant.far * grove * alpine * smoothstep(0.52, 0.68, up);
  }

  /** Раскраска участка; shade затемняет почву под кронами. */
  paint(shade: Float32Array | null): void {
    for (let j = 0; j <= GRID; j++) this.paintRow(this.near, j, shade);
  }

  private palette: { key: string; colors: Record<'gA' | 'gB' | 'soil' | 'rock' | 'sand', V3> } | null = null;

  private tones(): Record<'gA' | 'gB' | 'soil' | 'rock' | 'sand', V3> {
    const c = this.settings.colors;
    const key = JSON.stringify(c);
    if (this.palette?.key !== key) {
      this.palette = { key, colors: { gA: hexToLinear(c.grassA), gB: hexToLinear(c.grassB), soil: hexToLinear(c.soil), rock: hexToLinear(c.rock), sand: hexToLinear(c.sand) } };
    }
    return this.palette!.colors;
  }

  private paintRow(patch: Patch, j: number, shade: Float32Array | null): void {
    const { terrain: t } = this.settings;
    const { gA, gB, soil, rock, sand } = this.tones();
    const snow: V3 = [0.82, 0.86, 0.92];
    const canopy: V3 = [gA[0] * 0.42, gA[1] * 0.5, gA[2] * 0.5];
    const { cols, rows, position: p, normal: n, color, splat } = patch;
    const { noise } = this;
    const outside = patch !== this.near;
    for (let i = 0; i < cols; i++) {
      const k = j * cols + i;
      const x = p[k * 3];
      const y = p[k * 3 + 1];
      const z = p[k * 3 + 2];
      const up = n[k * 3 + 1];
      const wide = noise.fbm(x * 0.045 + 70, z * 0.045, 3);
      const fine = noise.at(x * 0.31, z * 0.31);
      let grass = 1;
      let dirt = smoothstep(0.28, 0.6, fine * 0.5 - wide * 0.6) * 0.75;
      // Горные склоны зарастают круче, чем обрывы вблизи.
      let stone = outside ? 1 - smoothstep(0.6, 0.76, up + fine * 0.05) : 1 - smoothstep(0.7, 0.86, up + fine * 0.05);
      // Крутой бок дюны это тот же песок, а не скала.
      if (t.kind === 'dunes' && y < t.relief * 3) stone *= 1 - t.arid;
      let shore = 0;
      if (this.water !== null) shore = 1 - smoothstep(0.15, 1.1, y - this.water + fine * 0.35);
      shore = Math.max(shore, t.arid * smoothstep(-0.7 + (1 - t.arid) * 1.4, 0.1 + (1 - t.arid) * 1.4, wide + 0.35));
      // Осыпь у подножия скал: полоса почвы между камнем и травой.
      dirt = Math.max(dirt, (1 - smoothstep(0.82, 0.93, up + fine * 0.04)) * 0.6);
      if (this.glade !== null && !outside) dirt = Math.max(dirt, (1 - smoothstep(this.glade * 0.5, this.glade * 2.2, Math.hypot(x, z) + wide * this.glade * 1.6 + fine * 0.4)) * 0.85);
      let white = 0;
      if (t.snow > 0.01) {
        const band = 3 + t.peaks * 0.1;
        white = smoothstep(-band * 0.4, band, y - this.snowLine + fine * 2 + wide * band) * smoothstep(0.48, 0.7, up);
      }
      stone *= 1 - white;
      shore *= (1 - white) * (1 - stone);
      dirt *= (1 - white - stone - shore) > 0 ? 1 - white - stone - shore : 0;
      grass = Math.max(0, 1 - white - stone - shore - dirt);

      let meadow = mix3(gA, gB, clamp(0.5 + wide * 0.9 + fine * 0.18, 0, 1));
      let light = shade ? shade[k] : 1;
      if (outside) {
        const wood = this.farWood(x, y, z, up);
        meadow = mix3(meadow, canopy, wood * 0.85);
        // Ложбины темнее гребней: дешёвая замена затенению, которое на горах видно издалека.
        const a = (Math.max(0, j - 2) * cols + i) * 3 + 1;
        const b = (Math.min(rows - 1, j + 2) * cols + i) * 3 + 1;
        const c = (j * cols + ((i + 3) % (cols - 1))) * 3 + 1;
        const d = (j * cols + ((i - 3 + cols - 1) % (cols - 1))) * 3 + 1;
        const r = Math.hypot(x, z);
        const hollow = ((p[a] + p[b] + p[c] + p[d]) / 4 - y) / (r * 0.03);
        if (j > 1 && j < rows - 2) light *= clamp(1 - hollow * 1.3, 0.45, 1.25);
      }
      for (let c = 0; c < 3; c++) {
        color[k * 3 + c] = (meadow[c] * grass + soil[c] * dirt + rock[c] * stone + sand[c] * shore + snow[c] * white) * light;
      }
      splat[k * 4] = grass;
      splat[k * 4 + 1] = dirt;
      splat[k * 4 + 2] = stone;
      splat[k * 4 + 3] = shore;
    }
  }

  /** Дробный номер узла участка по мировой координате. */
  gridCoord(x: number): number {
    return clamp((x / this.half + 1) * 0.5 * GRID, 0, GRID - 1e-4);
  }

  /** Последняя найденная ячейка. Поле одно на всех: высоту спрашивают сотни тысяч раз, и объект на каждый вопрос слишком дорог. */
  private readonly cell: { patch: Patch; k: number; u: number; v: number } = { patch: this.near, k: 0, u: 0, v: 0 };

  /** Находит ячейку сетки под точкой: первый узел, доли внутри ячейки и сетку. */
  private locate(x: number, z: number): void {
    const { cell } = this;
    if (Math.max(Math.abs(x), Math.abs(z)) <= this.half) {
      const fx = this.gridCoord(x);
      const fz = this.gridCoord(z);
      const i = Math.floor(fx);
      const j = Math.floor(fz);
      cell.patch = this.near;
      cell.k = j * (GRID + 1) + i;
      cell.u = fx - i;
      cell.v = fz - j;
      return;
    }
    const r = Math.hypot(x, z);
    const b = this.border(x / r, z / r, this.farHalf);
    const s = Math.log(Math.max(1, r / b)) / Math.log(this.reach / b);
    const fj = clamp(s * (RINGS - 2) + 1, 1, RINGS - 1 - 1e-4);
    const fi = (((Math.atan2(z, x) / (Math.PI * 2) + 1) % 1) * SPOKES) % SPOKES;
    const i = Math.floor(fi);
    const j = Math.floor(fj);
    cell.patch = this.far;
    cell.k = j * (SPOKES + 1) + i;
    cell.u = fi - i;
    cell.v = fj - j;
  }

  /** Значение в найденной ячейке. */
  private blend(data: Float32Array, cols: number, stride: number, offset: number): number {
    const { k, u, v } = this.cell;
    const a = k * stride + offset;
    const b = a + cols * stride;
    return lerp(lerp(data[a], data[a + stride], u), lerp(data[b], data[b + stride], u), v);
  }

  /** Высота точно по треугольникам сетки, чтобы деревья не висели над склоном. */
  heightAt(x: number, z: number): number {
    this.locate(x, z);
    const { patch, k, u, v } = this.cell;
    const y = patch.position;
    const a = k * 3 + 1;
    const c = a + patch.cols * 3;
    if (u + v <= 1) return y[a] + u * (y[a + 3] - y[a]) + v * (y[c] - y[a]);
    return y[c + 3] + (1 - u) * (y[c] - y[c + 3]) + (1 - v) * (y[a + 3] - y[c + 3]);
  }

  /** Вертикальная составляющая нормали: 1 на ровном месте. */
  flatness(x: number, z: number): number {
    this.locate(x, z);
    const { patch } = this.cell;
    return this.blend(patch.normal, patch.cols, 3, 1);
  }

  colorAt(x: number, z: number): V3 {
    this.locate(x, z);
    const { color, cols } = this.cell.patch;
    return [this.blend(color, cols, 3, 0), this.blend(color, cols, 3, 1), this.blend(color, cols, 3, 2)];
  }

  /** Доля покрытия: 0 трава, 1 почва, 2 камень, 3 песок. */
  cover(layer: 0 | 1 | 2 | 3, x: number, z: number): number {
    this.locate(x, z);
    const { patch } = this.cell;
    return this.blend(patch.splat, patch.cols, 4, layer);
  }

  /** Насколько место подходит траве: не вода, не скала, не песок, не снег. */
  fertility(x: number, z: number): number {
    if (this.water !== null && this.heightAt(x, z) < this.water + 0.35) return 0;
    return this.cover(0, x, z) * smoothstep(0.75, 0.88, this.flatness(x, z));
  }
}
