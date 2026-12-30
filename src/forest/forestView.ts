import * as THREE from 'three';
import { clamp, lerp, Noise2, Rng } from '../core/random';
import { climateUniforms, injectSurface } from '../render/climate';
import { windUniforms } from '../render/wind';
import { Grass, type GrassSpot } from '../render/ground';
import { Meadow, type MeadowSpot } from '../render/meadow';
import { CulledBatch, Horizon, inShadowMap, ORDER, shadowSeen, upload } from '../render/culling';
import { shedColor, type LeafOrigin, type LeafSource } from '../render/leafFall';
import type { Stage } from '../render/stage';
import { terrainMaterial } from '../render/terrainMaterial';
import { Water } from '../render/water';
import { FAR_LOD, LODS } from '../tree/mesh';
import { createTreeModel, type TreeModel } from '../tree/model';
import { hexToLinear } from '../tree/skeleton';
import type { TreeParams } from '../tree/params';
import { bushesOf, Flora, plantBushes } from './flora';
import { pickSpecies, plantFar, plantForest, plantRemote, speciesNoises, type PlantedTree } from './planting';
import { RemoteForest } from './remoteForest';
import { GRID, patchIndices, RINGS, SPOKES, Terrain, type Patch } from './terrain';
import { Wildlife } from './wildlife';
import { SCULPT_N, unpackMap, type ForestDoc } from './types';

export type Tool = 'view' | 'plant' | 'erase' | 'raise' | 'lower';

/**
 * Сколько треугольников деревьев рисуется в кадре, прежде чем уровни детализации начнут сдвигаться.
 * Первое число для быстрой видеокарты, второе для той, что не успевает.
 * Точек в картинке меньше полумиллиона, так что и первого хватает с избытком на любой дальности прорисовки.
 */
const TREE_BUDGET = [2.6e6, 1.1e6] as const;
/** Дальше этого уровни не сдвигаются: на картинке стало бы заметно. */
const MAX_EASE = 2.5;
/** Дерево выше стольких пикселей картинки не упрощается никогда. */
const CLOSE = 300;

/**
 * Деревья одной породы, заранее разложенные по массивам: отбор повторяется при каждом повороте камеры
 * и не должен ни считать матрицы заново, ни создавать объекты.
 */
interface Crowd {
  count: number;
  x: Float32Array; z: Float32Array; mid: Float32Array; radius: Float32Array; size: Float32Array;
  matrix: Float32Array; color: Float32Array;
  /** Расстояние до камеры и высота в пикселях картинки, для тени отдельно. */
  dist: Float32Array; px: Float32Array; castPx: Float32Array;
  /** Номера видимых деревьев и тех, чья тень видна. */
  seen: Uint32Array; cast: Uint32Array; spare: Uint32Array;
  shown: number; dark: number;
}

/** Полок с деревьями одинаковой удалённости. Точный порядок не важен, а раскладка по полкам в разы быстрее сортировки. */
const SHELVES = 256;
const shelfStart = new Uint32Array(SHELVES + 1);

function nearFirst(c: Crowd): void {
  const shelf = (n: number) => Math.min(SHELVES - 1, Math.floor(Math.sqrt(c.dist[n]) * 7));
  shelfStart.fill(0);
  for (let i = 0; i < c.shown; i++) shelfStart[shelf(c.seen[i]) + 1]++;
  for (let s = 0; s < SHELVES; s++) shelfStart[s + 1] += shelfStart[s];
  for (let i = 0; i < c.shown; i++) c.spare[shelfStart[shelf(c.seen[i])]++] = c.seen[i];
  [c.seen, c.spare] = [c.spare, c.seen];
}

function makeCrowd(trees: PlantedTree[], model: TreeModel): Crowd {
  const n = trees.length;
  const line = () => new Float32Array(n);
  const c: Crowd = {
    count: n, x: line(), z: line(), mid: line(), radius: line(), size: line(), dist: line(), px: line(), castPx: line(),
    matrix: new Float32Array(n * 16), color: new Float32Array(n * 3), seen: new Uint32Array(n), cast: new Uint32Array(n), spare: new Uint32Array(n), shown: 0, dark: 0,
  };
  const wide = Math.hypot(model.height / 2, model.radius) * 1.12;
  trees.forEach((t, i) => {
    c.x[i] = t.x;
    c.z[i] = t.z;
    c.size[i] = model.height * t.scale;
    c.mid[i] = t.y + c.size[i] / 2;
    c.radius[i] = wide * t.scale;
    const cos = Math.cos(t.rot) * t.scale;
    const sin = Math.sin(t.rot) * t.scale;
    c.matrix.set([cos, 0, -sin, 0, 0, t.scale, 0, 0, sin, 0, cos, 0, t.x, t.y - 0.08, t.z, 1], i * 16);
    const v = 0.84 + t.tint * 0.32;
    c.color.set([v * (0.95 + ((t.tint * 7.3) % 1) * 0.13), v, v * 0.97], i * 3);
  });
  return c;
}

interface Tile { mesh: THREE.Mesh; box: THREE.Box3; col: number; row: number; cols: number; rows: number }

interface Batch { model: TreeModel; source: string; meshes: THREE.InstancedMesh[][]; shades: THREE.InstancedMesh[][]; trees: PlantedTree[]; crowd: Crowd; /** Треугольников на каждом уровне. */ cost: number[] }

function patchGeometry(p: Patch): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(p.position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(p.normal, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(p.color, 3));
  geo.setAttribute('aSplat', new THREE.BufferAttribute(p.splat, 4));
  return geo;
}

function rockGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, 1);
  const pos = g.getAttribute('position');
  const n = new Noise2(3);
  for (let i = 0; i < pos.count; i++) {
    const [x, y, z] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    const k = 1 + n.at(x * 1.3 + z, y * 1.3 - z) * 0.45;
    pos.setXYZ(i, x * k, y * k * 0.7, z * k);
  }
  g.computeVertexNormals();
  return g;
}

interface Tuft extends GrassSpot { /** Высота без поправки на край круга. */ full: number }

const mod = (a: number, n: number): number => ((a % n) + n) % n;

/** Пучков настоящей травы при обычной дальности и предел, до которого её растягивает ползунок. */
const GRASS_COUNT = 26000;
const GRASS_STRETCH = 1.5;
const GRASS_CAPACITY = Math.ceil(GRASS_COUNT * GRASS_STRETCH ** 2);

/** Место для дерева из редактора: сам лес отступает от него, чтобы оно оставалось главным в кадре. */
export interface Stand {
  /** Ближе не растут деревья, кусты и не лежат камни. */
  clear: number;
  near: number;
  /** Голая земля у корней и тень под кроной. */
  bare: number;
  crown: number;
}

/** Режим леса: ландшафт, вода, камни, трава и посадка деревьев из библиотеки. */
export class ForestView implements LeafSource {
  readonly group = new THREE.Group();
  readonly terrain = new Terrain();
  /** Куски участка и дали. У каждого своя коробка, и вне кадра он не рисуется. */
  private readonly land: Tile[] = [];
  private readonly farLand: Tile[] = [];
  private readonly water = new Water();
  private readonly sea = this.water.mesh;
  /** Карта берега устарела. Пока кисть лепит рельеф, она не пересчитывается. */
  private shoreStale = true;
  private sculptedAt = -1e9;
  private readonly rocks: CulledBatch;
  private readonly soil = terrainMaterial();
  private readonly remote = new RemoteForest();
  private readonly flora = new Flora();
  /** Упрощённая трава там, куда настоящая не достаёт. */
  readonly meadow = new Meadow((x, z, chance) => this.meadowSpot(x, z, chance));
  readonly life = new Wildlife();
  private horizon: Generator<void> | null = null;
  private shade = new Float32Array(0);
  private readonly grass = new Grass(GRASS_CAPACITY);
  private readonly ring: THREE.LineLoop;
  private batches: Batch[] = [];
  private shrubs: Batch[] = [];
  bushes: PlantedTree[] = [];
  private sculpt: Float32Array | null = null;
  private grassAt = new THREE.Vector2(1e9, 1e9);
  private grassReach = 0;
  private grassNext = { x: 0, z: 0, reach: 1 };
  private readonly lodAt = new THREE.Vector3(1e9, 0, 0);
  private readonly lodDir = new THREE.Vector3();
  private lodKey = '';
  /** Во сколько раз ближе включаются простые модели, когда деревьев в кадре слишком много. */
  private ease = 1;
  private readonly horizonLine = new Horizon();
  doc!: ForestDoc;
  trees: PlantedTree[] = [];
  /** Деревья за пределами участка: кисти их не трогают. */
  far: PlantedTree[] = [];
  private farKey = '';

  /** Пейзаж вокруг дерева в редакторе; null в обычном лесу. */
  private stand: Stand | null = null;
  private readonly stock = new Map<string, TreeModel>();

  constructor(private readonly stage: Stage) {
    this.cut(this.terrain.near, this.land, GRID / 4, GRID / 4, false);
    this.cut(this.terrain.far, this.farLand, SPOKES / 16, RINGS / 3, true);
    // Тень от участка нужна, даже когда сам холм за кадром, и карта теней накрывает его почти целиком.
    // Поэтому в неё он рисуется одним куском, а не шестьюдесятью.
    const whole = new THREE.BufferGeometry();
    whole.setAttribute('position', this.land[0].mesh.geometry.getAttribute('position'));
    whole.setIndex(new THREE.BufferAttribute(patchIndices(this.terrain.near), 1));
    const cast = new THREE.Mesh(whole, new THREE.MeshBasicMaterial());
    cast.castShadow = true;
    cast.frustumCulled = false;
    cast.matrixAutoUpdate = false;
    cast.onBeforeShadow = () => whole.setDrawRange(0, Infinity);
    cast.onBeforeRender = () => whole.setDrawRange(0, 0);
    const stone = new THREE.MeshStandardMaterial({ roughness: 0.95, flatShading: true });
    stone.onBeforeCompile = (s) => injectSurface(s);
    stone.customProgramCacheKey = () => 'stone';
    const rocks = new THREE.InstancedMesh(rockGeometry(), stone, 600);
    rocks.castShadow = rocks.receiveShadow = true;
    rocks.renderOrder = ORDER.plants;
    this.rocks = new CulledBatch(rocks, 600, 16, 7);
    const circle = Array.from({ length: 72 }, () => new THREE.Vector3());
    this.ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(circle), new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false }));
    this.ring.renderOrder = 10;
    this.ring.visible = false;
    this.ring.frustumCulled = false;
    this.life.lift = (x, z) => this.water.lift(x, z);
    // Группы стоят на месте. Иначе three.js каждый кадр пересчитывал бы матрицы всех вложенных предметов.
    for (const g of [this.group, this.remote.group, this.meadow.group, this.flora.group]) g.matrixAutoUpdate = false;
    for (const m of [rocks, ...this.flora.group.children]) m.matrixAutoUpdate = false;
    this.group.add(cast, ...[...this.land, ...this.farLand].map((t) => t.mesh), this.remote.group, this.sea, rocks, this.grass.group, this.meadow.group, this.flora.group, this.life.group, this.ring);
  }

  /** Режет сетку на куски с общими вершинами. */
  private cut(patch: Patch, into: Tile[], cols: number, rows: number, flip: boolean): void {
    const whole = patchGeometry(patch);
    for (let row = 0; row < patch.rows - 1; row += rows) {
      for (let col = 0; col < patch.cols - 1; col += cols) {
        const part = new THREE.BufferGeometry();
        for (const [name, data] of Object.entries(whole.attributes)) part.setAttribute(name, data);
        part.setIndex(new THREE.BufferAttribute(patchIndices(patch, col, col + cols, flip, row, row + rows), 1));
        part.boundingSphere = new THREE.Sphere();
        const mesh = new THREE.Mesh(part, this.soil.material);
        mesh.receiveShadow = true;
        // Даль не бросает теней, поэтому её куски отсекаются по тесной коробке, а не по шару.
        mesh.frustumCulled = !flip;
        // Куски стоят на месте: матрицу незачем пересчитывать каждый кадр.
        mesh.matrixAutoUpdate = false;
        into.push({ mesh, box: new THREE.Box3(), col, row, cols, rows });
      }
    }
  }

  /** Земля изменила форму: обновляет границы кусков. */
  private measure(patch: Patch, tiles: Tile[]): void {
    const { position } = patch;
    for (const t of tiles) {
      t.box.makeEmpty();
      const { min, max } = t.box;
      for (let j = t.row; j <= t.row + t.rows; j++) {
        for (let i = t.col; i <= t.col + t.cols; i++) {
          const k = (j * patch.cols + i) * 3;
          min.set(Math.min(min.x, position[k]), Math.min(min.y, position[k + 1]), Math.min(min.z, position[k + 2]));
          max.set(Math.max(max.x, position[k]), Math.max(max.y, position[k + 1]), Math.max(max.z, position[k + 2]));
        }
      }
      t.box.getBoundingSphere(t.mesh.geometry.boundingSphere!);
    }
  }

  /** Дерево в середине изменилось. Возвращает true, если пейзаж нужно пересадить. */
  setStand(stand: Stand): boolean {
    if (JSON.stringify(stand) === JSON.stringify(this.stand)) return false;
    this.stand = stand;
    this.terrain.glade = stand.bare;
    this.life.core = stand.near;
    return true;
  }

  /** Заранее собирает модели по одной за шаг, чтобы load() не останавливал картинку. */
  *prepare(doc: ForestDoc): Generator<void> {
    const known = new Set([...this.batches, ...this.shrubs].map((b) => b.source));
    for (const params of [...doc.species.map((s) => s.params), ...bushesOf(doc.settings.flora.bushKind)]) {
      const source = JSON.stringify(params);
      if (known.has(source) || this.stock.has(source)) continue;
      this.stock.set(source, createTreeModel(params));
      yield;
    }
  }

  /** Даль уже построена хотя бы раз, и пейзаж можно показывать. */
  ready = false;

  load(doc: ForestDoc): void {
    this.doc = doc;
    this.sculpt = doc.sculpt ? Float32Array.from(doc.sculpt) : null;
    this.rebuildTerrain();
    for (const m of this.stock.values()) m.dispose();
    this.stock.clear();
  }

  rebuildTerrain(): void {
    this.terrain.generate(this.doc.settings, this.doc.settings.terrain.kind === 'map' ? unpackMap(this.doc.heightmap) : null);
    this.terrain.shape(this.sculpt);
    this.replant();
  }

  /** Даль с горами и лесом на них. Идёт маленькими шагами между кадрами. */
  private *buildHorizon(land: boolean): Generator<void> {
    const { doc, terrain } = this;
    if (land) {
      while (!terrain.advance(0)) yield;
      this.showFar();
    }
    const detail = this.detail;
    const far = plantFar(doc, terrain, detail);
    yield;
    const crowd = yield* plantRemote(doc, terrain, detail);
    this.far = far;
    this.batches = this.makeBatches(this.batches, doc.species.map((s) => s.params), [...this.trees, ...far]);
    this.remote.fill(crowd, this.batches.map((b) => b.model));
    this.invalidate();
    this.ready = true;
    this.onHorizon();
  }

  /** Вызывается, когда дальний лес пересажен. */
  onHorizon: () => void = () => {};

  private showFar(): void {
    const { far, reach } = this.terrain;
    const { attributes } = this.farLand[0].mesh.geometry;
    for (const [name, data] of [['position', far.position], ['normal', far.normal], ['color', far.color], ['aSplat', far.splat]] as const) {
      attributes[name].array.set(data);
      attributes[name].needsUpdate = true;
    }
    this.measure(far, this.farLand);
    this.shoreStale = true;
    this.horizonLine.reset();
    this.meadow.touch();
    this.sea.scale.set(reach * 6, 1, reach * 6);
  }

  /** Пересаживает деревья. Модели пород пересобираются, только если изменились их параметры. */
  replant(): void {
    const { doc, terrain } = this;
    if (terrain.stale(doc.settings)) return this.rebuildTerrain();
    const { stand } = this;
    this.trees = plantForest(doc, terrain).filter((t) => !stand || Math.hypot(t.x, t.z) > stand.clear);
    // Даль не зависит от кистей, поэтому во время мазков не пересчитывается.
    const { seed, terrain: relief, plant, colors } = doc.settings;
    const { bump, texture, strata, ...shape } = relief;
    const landKey = JSON.stringify([seed, shape, { ...colors, water: '' }, plant.far, plant.clump, shape.kind === 'map' ? doc.heightmap : null]);
    const farKey = JSON.stringify([landKey, this.detail, plant.grouping, plant.sizeVar, doc.species.map((s) => [s.key, s.weight, s.scale, s.params])]);
    const first = !this.farKey;
    if (farKey !== this.farKey) {
      const land = landKey !== this.landKey;
      this.horizon = this.buildHorizon(land || this.landPending);
      this.landPending ||= land;
      // Пока считается новая даль, на экране остаётся прежний лес, но породы в нём могли смениться.
      if (this.far.some((t) => t.species >= doc.species.length)) this.far = [];
    }
    this.landKey = landKey;
    this.farKey = farKey;
    this.batches = this.makeBatches(this.batches, doc.species.map((s) => s.params), [...this.trees, ...this.far]);
    const spots = doc.erased;
    this.bushes = plantBushes(doc.settings, terrain, this.trees, (x, z) => {
      if (stand) {
        const r = Math.hypot(x, z);
        // На поляне кусты стоят редко и не прячут ствол.
        if (r < stand.near || (r < stand.clear && Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1 > 0.3)) return true;
      }
      return spots.some((e) => (e.x - x) ** 2 + (e.z - z) ** 2 < e.r * e.r);
    });
    this.shrubs = this.makeBatches(this.shrubs, this.bushes.length ? bushesOf(doc.settings.flora.bushKind) : [], this.bushes);
    this.soil.uniforms.uRelief.value.set(bump, texture, strata);
    this.repaint();
    this.meadow.lay(terrain.half * 1.9);
    this.life.settle(doc.settings, terrain, this.trees);
    this.placeRocks();
    this.invalidate();
    // У редактора даль достраивается на ходу: дерево важнее и должно появиться сразу.
    if (first && !stand) while (this.horizon) this.advance(Infinity);
  }

  /** Сколько деревьев растёт за пределами участка. */
  get distant(): number {
    return this.far.length + this.remote.total;
  }

  /** Ползунок дальности прорисовки. */
  private get detail(): number {
    return this.stage.settings.detail.distance;
  }

  /** Насколько растянут круг настоящей травы и цветов: они дороже деревьев, поэтому растут не до конца ползунка. */
  private get stretch(): number {
    return clamp(this.detail, 0.5, GRASS_STRETCH);
  }

  private landKey = '';
  /** Рельеф дали поставлен в очередь, но ещё не показан. */
  private landPending = false;

  private advance(budget: number): void {
    const stop = performance.now() + budget;
    while (this.horizon && performance.now() < stop) {
      if (this.horizon.next().done) {
        this.horizon = null;
        this.landPending = false;
      }
    }
  }

  private makeBatches(before: Batch[], kinds: TreeParams[], all: PlantedTree[]): Batch[] {
    const old = new Map(before.map((b) => [b.source, b]));
    const lots = kinds.map((): PlantedTree[] => []);
    for (const t of all) lots[t.species].push(t);
    const used = new Set<string>();
    const batches = kinds.map((params, i) => {
      const source = JSON.stringify(params);
      const prev = used.has(source) ? undefined : old.get(source);
      used.add(source);
      const trees = lots[i];
      const model = prev?.model ?? this.stock.get(source) ?? createTreeModel(params);
      this.stock.delete(source);
      let kit: Pick<Batch, 'meshes' | 'shades'> | undefined = prev;
      if (!kit || kit.meshes[0][0].instanceMatrix.count < trees.length) {
        if (kit) this.dropMeshes(kit);
        kit = this.makeMeshes(model, Math.ceil(trees.length * 1.25) + 16);
      }
      const cost = model.lods.map((l) => (l.wood.index!.count + l.foliage.index!.count) / 3);
      return { model, source, meshes: kit.meshes, shades: kit.shades, trees, crowd: makeCrowd(trees, model), cost };
    });
    const alive = new Set(batches.map((b) => b.model));
    for (const b of before) {
      if (alive.has(b.model)) continue;
      this.dropMeshes(b);
      b.model.dispose();
    }
    return batches;
  }

  /**
   * На каждый уровень два набора: для кадра и для карты теней. В кадр идут видимые деревья, а в тени те,
   * чья тень попадает в кадр, даже если само дерево за спиной.
   */
  private makeMeshes(model: TreeModel, capacity: number): Pick<Batch, 'meshes' | 'shades'> {
    const make = (level: number, shade: boolean) => {
      const lod = model.lods[level];
      let first: THREE.InstancedMesh | undefined;
      return ([[lod.wood, model.woodMaterial, model.woodDepth], [lod.foliage, model.foliageMaterial, model.foliageDepth]] as const).map(([g, m, d]) => {
        const mesh = new THREE.InstancedMesh(g, m, first ? 0 : capacity);
        if (first) {
          // Листва стоит там же, где ствол: буфер у них общий.
          mesh.instanceMatrix = first.instanceMatrix;
          mesh.instanceColor = first.instanceColor;
        } else mesh.setColorAt(0, new THREE.Color(1, 1, 1));
        first = mesh;
        mesh.customDepthMaterial = d;
        mesh.castShadow = shade;
        mesh.receiveShadow = !shade;
        mesh.frustumCulled = false;
        mesh.matrixAutoUpdate = false;
        mesh.visible = false;
        mesh.renderOrder = ORDER.tree + level;
        mesh.count = 0;
        if (shade) {
          // three.js рисует один и тот же меш и в тень, и в кадр: в кадре этот набор пуст.
          mesh.onBeforeShadow = () => (mesh.count = mesh.userData.cast);
          mesh.onBeforeRender = () => (mesh.count = 0);
        }
        this.group.add(mesh);
        return mesh;
      });
    };
    return {
      meshes: model.lods.map((_, level) => make(level, false)),
      // Тени обходятся без самого подробного уровня.
      shades: model.lods.slice(1).map((_, level) => make(level + 1, true)),
    };
  }

  private dropMeshes({ meshes, shades }: Pick<Batch, 'meshes' | 'shades'>): void {
    for (const m of [...meshes, ...shades].flat()) {
      this.group.remove(m);
      m.dispose();
    }
  }

  private repaint(): void {
    this.tufts.step = 0;
    const t = this.terrain;
    const side = GRID + 1;
    const { position } = t.near;
    if (this.shade.length !== side * side) this.shade = new Float32Array(side * side);
    const shade = this.shade.fill(1);
    const crowns = this.trees.map((tree) => ({ x: tree.x, z: tree.z, r: Math.max(0.8, this.batches[tree.species].model.radius * tree.scale) }));
    if (this.stand) crowns.push({ x: 0, z: 0, r: this.stand.crown });
    for (const tree of crowns) {
      const { r } = tree;
      const reach = r * 1.4;
      const i0 = Math.floor(t.gridCoord(tree.x - reach));
      const i1 = Math.ceil(t.gridCoord(tree.x + reach));
      const j0 = Math.floor(t.gridCoord(tree.z - reach));
      const j1 = Math.ceil(t.gridCoord(tree.z + reach));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = j * side + i;
          const d2 = ((position[k * 3] - tree.x) ** 2 + (position[k * 3 + 2] - tree.z) ** 2) / (r * r);
          shade[k] = Math.max(0.42, shade[k] * (1 - 0.34 * Math.exp(-d2 * 2)));
        }
      }
    }
    t.paint(shade);
    this.measure(t.near, this.land);
    this.horizonLine.reset();
    const { geometry: g } = this.land[0].mesh;
    for (const name of ['position', 'normal', 'color', 'aSplat']) g.getAttribute(name).needsUpdate = true;
    this.sea.position.y = t.water ?? 0;
    this.shoreStale = true;
  }

  private placeRocks(): void {
    const { settings } = this.doc;
    const rng = new Rng(settings.seed + 17);
    const base = hexToLinear(settings.colors.rock);
    const n = Math.min(600, Math.round(settings.ground.rocks));
    const o = new THREE.Object3D();
    this.rocks.clear();
    for (let i = 0; i < n; i++) {
      const x = rng.range(-1, 1) * this.terrain.half;
      const z = rng.range(-1, 1) * this.terrain.half;
      const s = (0.18 + rng.next() ** 4 * 1.5) * (this.stand && Math.hypot(x, z) < this.stand.near + 2 ? 0 : 1);
      o.position.set(x, this.terrain.heightAt(x, z) + s * 0.05, z);
      o.rotation.set(rng.signed() * 0.4, rng.next() * 6.28, rng.signed() * 0.4);
      o.scale.set(s * rng.range(0.8, 1.4), s * rng.range(0.6, 1.1), s);
      o.updateMatrix();
      const v = rng.range(0.7, 1.15);
      if (s === 0) continue;
      this.rocks.put(o.matrix.elements, [base[0] * v, base[1] * v, base[2] * v]);
    }
    this.rocks.seal();
  }

  private readonly floraAt = new THREE.Vector2(1e9, 1e9);
  private floraReach = 1;

  /** Освещённость земли под кронами: 1 на поляне, меньше под деревьями. */
  private shadeAt(x: number, z: number): number {
    if (Math.max(Math.abs(x), Math.abs(z)) > this.terrain.half) return 0.8;
    return this.shade[Math.round(this.terrain.gridCoord(z)) * (GRID + 1) + Math.round(this.terrain.gridCoord(x))];
  }

  invalidate(): void {
    this.tufts.step = 0;
    this.grassAt.set(1e9, 1e9);
    this.floraAt.set(1e9, 1e9);
    this.lodAt.set(1e9, 0, 0);
  }

  private meadowSpot(x: number, z: number, chance: number): MeadowSpot | null {
    const { grass, grassHeight } = this.doc.settings.ground;
    const f = this.terrain.fertility(x, z);
    if (f < 0.15 + (chance * 7 % 1) * 0.4 || chance > Math.min(1, grass * 1.6)) return null;
    const c = this.terrain.colorAt(x, z);
    const v = 0.98 + chance * 0.4;
    return { y: this.terrain.heightAt(x, z), height: grassHeight * 1.05, color: [c[0] * v, c[1] * v, c[2] * v * 0.92] };
  }

  /** Пучки, посаженные в прошлый раз. Круг травы едет за камерой, и почти все они остаются на месте. */
  private readonly tufts: { step: number; side: number; home: Float64Array; spots: (Tuft | null)[] } = { step: 0, side: 0, home: new Float64Array(0), spots: [] };

  /** Пучок в клетке мира; null, если траве там не место. */
  private tuft(i: number, j: number, step: number, grassHeight: number): Tuft | null {
    // Зерно зависит от клетки мира: при движении камеры трава остаётся на месте.
    const rng = new Rng((Math.imul(i, 73856093) ^ Math.imul(j, 19349663)) >>> 0);
    rng.next();
    const x = (i + rng.next()) * step;
    const z = (j + rng.next()) * step;
    if (Math.abs(x) > this.terrain.half * 1.3 || Math.abs(z) > this.terrain.half * 1.3) return null;
    const f = this.terrain.fertility(x, z);
    if (f < 0.15 + rng.next() * 0.4) return null;
    const c = this.terrain.colorAt(x, z);
    const v = rng.range(0.95, 1.45);
    const rot = rng.next() * 6.283;
    const full = grassHeight * rng.range(0.65, 1.35);
    return { x, y: this.terrain.heightAt(x, z) - 0.03, z, rot, full, scale: full, color: [c[0] * v, c[1] * v, c[2] * v * 0.9] };
  }

  private *grassSpots(cx: number, cz: number, reach: number): Generator<GrassSpot | null> {
    const { grass, grassHeight } = this.doc.settings.ground;
    const step = Math.sqrt((Math.PI * reach * reach) / (GRASS_COUNT * this.stretch ** 2 * Math.max(0.05, grass)));
    const n = Math.ceil(reach / step);
    const ci = Math.round(cx / step);
    const cj = Math.round(cz / step);
    const side = n * 2 + 1;
    const memory = this.tufts;
    if (memory.step !== step || memory.side < side) Object.assign(memory, { step, side, home: new Float64Array(side * side).fill(NaN), spots: new Array(side * side).fill(null) });
    for (let j = -n; j <= n; j++) {
      for (let i = -n; i <= n; i++) {
        const slot = mod(cj + j, memory.side) * memory.side + mod(ci + i, memory.side);
        const home = (cj + j) * 1e6 + ci + i;
        if (memory.home[slot] !== home) {
          memory.home[slot] = home;
          memory.spots[slot] = this.tuft(ci + i, cj + j, step, grassHeight);
        }
        const tuft = memory.spots[slot];
        if (!tuft) continue;
        const d = Math.sqrt((tuft.x - cx) ** 2 + (tuft.z - cz) ** 2) / reach;
        if (d > 1) continue;
        // Один и тот же предмет меняется на месте: его сразу же копируют в буфер.
        tuft.scale = tuft.full * (1 - d ** 4 * 0.85);
        yield tuft;
      }
      // Пустой ряд тоже повод передохнуть: в пустыне травы почти нет, а клеток столько же.
      yield null;
    }
  }

  /** Раскладывает экземпляры по уровням детализации исходя из их высоты в пикселях картинки. */
  private assignLods(focus: THREE.Vector3, extent: number): void {
    const { camera, view, sunDir } = this.stage;
    const { eye } = view;
    const unit = this.stage.rows / (2 * Math.tan((camera.fov * Math.PI) / 360));
    // Самые тяжёлые модели отодвигаются слабее: вдали их разницу с соседним уровнем пиксели всё равно съедают.
    const k = this.detail;
    const steps = LODS.map((q, i) => q.px / k ** (1 - (FAR_LOD - 1 - i) * 0.2));
    const level = (px: number): number => {
      for (let i = 0; i < FAR_LOD; i++) if (px > steps[i]) return i;
      return FAR_LOD;
    };
    // Близкое дерево рассматривают, и таких в кадре единицы: его сдвиг не трогает.
    const eased = (px: number, ease: number): number => level(px / (1 + (ease - 1) * clamp((CLOSE - px) / (CLOSE * 0.7), 0, 1)));
    // Тени размыты, и ползунок дальности делает их дороже, но не красивее: им хватает обычных порогов.
    const soft = (px: number): number => {
      for (let i = 0; i < FAR_LOD; i++) if (px > LODS[i].px * 1.25) return i;
      return FAR_LOD;
    };
    // Подробность тени ограничена ещё и размером точки карты теней.
    const texels = this.stage.sun.shadow.mapSize.x / (extent * 4);
    const kinds = [...this.batches, ...this.shrubs];
    for (const b of kinds) {
      const { crowd } = b;
      const { x, z, mid, radius, size, dist, px, castPx, seen, cast } = crowd;
      let shown = 0;
      let dark = 0;
      for (let n = 0; n < crowd.count; n++) {
        const inFrame = view.sphere(x[n], mid[n], z[n], radius[n]);
        const visible = inFrame && view.seen(x[n], mid[n], z[n], radius[n]);
        // Карта теней накрывает не весь лес: дальше неё тень дерева ни на что не влияет.
        const shades = view.off || inShadowMap(sunDir, focus, extent, x[n], mid[n], z[n], radius[n]) && (inFrame || shadowSeen(view, sunDir, x[n], mid[n], z[n], radius[n]));
        if (!visible && !shades) continue;
        const foot = mid[n] - size[n] / 2;
        const d = Math.sqrt((x[n] - eye.x) ** 2 + (foot - eye.y) ** 2 + (z[n] - eye.z) ** 2);
        const tall = (size[n] * unit) / Math.max(1, d);
        dist[n] = d;
        px[n] = tall;
        if (visible) seen[shown++] = n;
        // Дерево мельче последнего порога тени не бросает: на картинке она меньше пикселя-двух.
        if (shades && tall > steps[FAR_LOD - 1]) {
          castPx[n] = Math.min(tall, size[n] * texels);
          cast[dark++] = n;
        }
      }
      crowd.shown = shown;
      crowd.dark = dark;
    }
    // В чаще деревьев столько, что треугольников выходит больше, чем пикселей. Тогда уровни сдвигаются чуть ближе.
    const price = (ease: number): number => {
      let sum = 0;
      for (const { crowd: c, cost } of kinds) for (let i = 0; i < c.shown; i++) sum += cost[eased(c.px[c.seen[i]], ease)];
      return sum;
    };
    const { strain } = this.stage.pace;
    const budget = lerp(TREE_BUDGET[0], TREE_BUDGET[1], strain);
    const most = MAX_EASE * Math.max(1, k) ** 0.5;
    while (this.ease * 1.12 <= most && price(this.ease) > budget) this.ease *= 1.12;
    while (this.ease > 1 && price(this.ease / 1.12) < budget * 0.85) this.ease = Math.max(1, this.ease / 1.12);
    for (const { crowd: c, meshes, shades } of kinds) {
      // Ближние деревья рисуются первыми и закрывают собой дальние.
      nearFirst(c);
      const fill = (sets: THREE.InstancedMesh[][], list: Uint32Array, count: number, tall: Float32Array, pick: (px: number) => number) => {
        for (const [mesh] of sets) mesh.count = 0;
        for (let i = 0; i < count; i++) {
          const n = list[i];
          const [mesh] = sets[Math.min(sets.length - 1, pick(tall[n]))];
          const at = mesh.count++;
          const matrix = mesh.instanceMatrix.array;
          const color = mesh.instanceColor!.array;
          for (let e = 0; e < 16; e++) matrix[at * 16 + e] = c.matrix[n * 16 + e];
          for (let e = 0; e < 3; e++) color[at * 3 + e] = c.color[n * 3 + e];
        }
        for (const pair of sets) {
          const total = pair[0].count;
          upload(pair[0], total);
          for (const mesh of pair) {
            mesh.count = mesh.userData.cast = total;
            mesh.visible = total > 0;
          }
        }
      };
      fill(meshes, c.seen, c.shown, c.px, (px) => eased(px, this.ease));
      // Тень размыта и ложится на неровную траву, поэтому ей хватает модели на ступень проще.
      fill(shades, c.cast, c.dark, c.castPx, soft);
    }
  }

  /** Деревья сдвинулись по высоте вместе с землёй. */
  private settleCrowds(): void {
    for (const b of [...this.batches, ...this.shrubs]) b.crowd = makeCrowd(b.trees, b.model);
  }

  update(): void {
    this.advance(9);
    const { camera, controls } = this.stage;
    // Камера общая на оба режима, а горы у каждого свои.
    const sight = Math.max(1000, this.terrain.reach * 4.4);
    if (camera.far !== sight) {
      camera.far = sight;
      camera.updateProjectionMatrix();
    }
    // За пределы участка можно заглянуть, но не улететь в горы, где всё рассчитано на взгляд издалека.
    const limit = this.terrain.half * 1.5;
    const back = controls.target.clone();
    back.x = clamp(back.x, -limit, limit);
    back.z = clamp(back.z, -limit, limit);
    camera.position.add(back.clone().sub(controls.target));
    controls.target.copy(back);
    const rows = this.stage.rows;
    const floor = this.terrain.heightAt(camera.position.x, camera.position.z);
    camera.position.y = Math.max(camera.position.y, Math.max(floor, this.terrain.water ?? -1e9) + 0.9);
    camera.updateMatrixWorld();

    // Пейзаж вокруг дерева достраивается и пока скрыт, тогда его воды в кадре нет.
    this.sea.visible = this.terrain.water !== null;
    this.stage.pipeline.wet = this.sea.visible && this.group.visible;
    if (this.sea.visible) {
      this.water.set(this.doc.settings.colors.water, this.doc.settings.water);
      this.water.follow(camera.position);
      if (this.shoreStale && performance.now() - this.sculptedAt > 250) {
        this.shoreStale = false;
        this.water.chart(this.terrain);
      }
    }
    const { view, sunDir } = this.stage;
    view.set(camera);
    view.sun.copy(sunDir);
    view.horizon = this.horizonLine;
    if (this.horizonLine.update(view.eye, (x, z) => this.terrain.heightAt(x, z))) this.lodKey = '';
    for (const t of this.land) t.mesh.renderOrder = ORDER.land + Math.min(0.9, t.box.distanceToPoint(view.eye) / 1e4);
    for (const t of this.farLand) {
      t.mesh.visible = view.box(t.box);
      t.mesh.renderOrder = ORDER.farLand + t.box.distanceToPoint(view.eye) / 1e5;
    }
    this.remote.cull(view, rows / (2 * Math.tan((camera.fov * Math.PI) / 360)));
    this.rocks.cull(view);

    const dist = camera.position.distanceTo(controls.target);
    const reach = clamp(dist * 0.95, 24, 62) * this.stretch;
    // Центр травы и теней сдвинут к камере: там, где детали видны лучше всего.
    const focus = controls.target.clone().lerp(camera.position, 0.3);
    focus.y = this.terrain.heightAt(focus.x, focus.z) + 3;
    const extent = [36, 60, 100, 160].find((e) => e >= dist * 0.95) ?? 160;
    // Всё, от чего зависит отбор деревьев, кроме положения и поворота камеры: у них свой допуск.
    const key = [rows, this.detail, this.stage.pace.strain, camera.aspect, camera.fov, extent, view.off, ...sunDir.toArray().map((v) => v.toFixed(3))].join();
    if (camera.position.distanceTo(this.lodAt) > 0.7 || view.dir.distanceTo(this.lodDir) > 0.055 || this.lodKey !== key) {
      this.lodAt.copy(camera.position);
      this.lodDir.copy(view.dir);
      this.lodKey = key;
      this.assignLods(focus, extent);
      this.near = [];
      const { x, z } = controls.target;
      for (const { model, trees } of this.batches) {
        if (model.params.leaves.fall <= 0.2) continue;
        for (const t of trees) if ((t.x - x) ** 2 + (t.z - z) ** 2 < 3600) this.near.push(t);
      }
    }

    const lush = this.doc.settings.ground.grass > 0.02 && dist < 110 * this.stretch;
    this.grass.group.visible = lush;
    const shift = Math.hypot(this.grassAt.x - focus.x, this.grassAt.y - focus.z);
    const resized = Math.abs(reach / this.grassReach - 1);
    if (lush && (shift > reach * 0.5 || resized > 0.5)) {
      // Прежняя трава уже не годится: камера перескочила или изменилась земля.
      this.grass.fill(this.grassSpots(focus.x, focus.z, reach));
      this.grassAt.set(focus.x, focus.z);
      this.grassReach = reach;
    } else if (lush) {
      // Обычное движение: круг травы переезжает за камерой по частям, без рывка.
      if (!this.grass.busy && (shift > reach * 0.2 || resized > 0.18)) {
        this.grassNext = { x: focus.x, z: focus.z, reach };
        this.grass.start(this.grassSpots(focus.x, focus.z, reach));
      }
      if (this.grass.advance(2)) {
        this.grassAt.set(this.grassNext.x, this.grassNext.z);
        this.grassReach = this.grassNext.reach;
      }
    }
    this.meadow.advance(4);
    this.meadow.update(camera.position, this.stage.pixelAngle, this.grassAt.x, this.grassAt.y, lush ? this.grassReach : 0, this.detail, view);
    const wide = Math.min(reach, 52 * this.stretch);
    this.flora.group.visible = dist < 170 * this.stretch;
    if (this.flora.group.visible && (Math.hypot(this.floraAt.x - focus.x, this.floraAt.y - focus.z) > wide * 0.12 || Math.abs(wide / this.floraReach - 1) > 0.18)) {
      const jump = Math.hypot(this.floraAt.x - focus.x, this.floraAt.y - focus.z) > wide * 0.5;
      const where = [this.doc.settings, this.terrain, focus.x, focus.z, wide, (x: number, z: number) => this.shadeAt(x, z)] as const;
      if (jump || !this.flora.busy) {
        this.floraAt.set(focus.x, focus.z);
        this.floraReach = wide;
        if (jump) this.flora.fill(...where);
        else this.flora.start(...where);
      }
    }
    // Трава и цветы пересаживаются по очереди, чтобы не занять один кадр вдвоём.
    if (!this.grass.busy) this.flora.advance(2);
    this.grass.cull(view);
    this.flora.cull(view);
    this.stage.fitShadow(focus, extent);
  }

  /** Движение, которое не зависит от камеры: облака, звери, птицы. */
  live(dt: number): void {
    const { camera, controls, settings } = this.stage;
    const { uWind } = windUniforms;
    const wind = new THREE.Vector2(uWind.value.x, uWind.value.y).multiplyScalar(uWind.value.z);
    const night = settings.light.sky === 'night';
    const clouds = climateUniforms.uClouds.value;
    // Облака ползут и в штиль, просто медленнее.
    const drift = dt * settings.wind.speed * (0.012 + 0.02 * uWind.value.z);
    clouds.x -= uWind.value.x * drift;
    clouds.y -= uWind.value.y * drift;
    clouds.z = this.doc.settings.life.clouds * (night ? 0 : 1 - Math.min(1, this.stage.overcast));
    this.life.update(dt, camera.position, controls.target, this.flora.blooms, night, wind, this.stage.view);
  }

  private near: PlantedTree[] = [];

  shed(): LeafOrigin | null {
    const t = this.near[Math.floor(Math.random() * this.near.length)];
    if (!t || !this.batches[t.species]) return null;
    const { crown, autumn, params } = this.batches[t.species].model;
    const leaf = crown[Math.floor(Math.random() * crown.length)];
    if (!leaf) return null;
    const cos = Math.cos(t.rot) * t.scale;
    const sin = Math.sin(t.rot) * t.scale;
    const [x, y, z] = leaf.p;
    return { x: t.x + cos * x + sin * z, y: t.y + y * t.scale, z: t.z - sin * x + cos * z, color: shedColor(leaf.color, autumn[0], autumn[1], params.leaves.fall) };
  }

  /** Поверхность, на которую ложится лист: земля или вода. */
  ground(x: number, z: number): number {
    return Math.max(this.terrain.heightAt(x, z), this.terrain.water ?? -1e9);
  }

  frame(): void {
    const { camera, controls } = this.stage;
    const y = Math.max(this.terrain.heightAt(0, 0), this.terrain.water ?? -1e9);
    // Взгляд почти вдоль земли: на переднем плане лес, над ним горы.
    controls.target.set(0, y + 15, 0);
    const [ex, ez] = [this.terrain.half * 0.42, this.terrain.half * 1.02];
    camera.position.set(ex, Math.max(y + 25, this.terrain.heightAt(ex, ez) + 14), ez);
    controls.minDistance = 3;
    controls.maxDistance = 330;
    controls.update();
  }

  pick(ray: THREE.Ray): THREE.Vector3 | null {
    const p = new THREE.Vector3();
    let prev = 0;
    for (let t = 1; t < 500; t += 0.6 + t * 0.006) {
      ray.at(t, p);
      if (p.y < this.terrain.heightAt(p.x, p.z)) {
        let lo = prev;
        let hi = t;
        for (let i = 0; i < 12; i++) {
          const mid = (lo + hi) / 2;
          ray.at(mid, p);
          if (p.y < this.terrain.heightAt(p.x, p.z)) hi = mid;
          else lo = mid;
        }
        ray.at(hi, p);
        return Math.max(Math.abs(p.x), Math.abs(p.z)) <= this.terrain.half ? p : null;
      }
      prev = t;
    }
    return null;
  }

  showRing(at: THREE.Vector3 | null, radius: number): void {
    this.ring.visible = at !== null;
    if (!at) return;
    const pos = this.ring.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const a = (i / pos.count) * Math.PI * 2;
      const x = at.x + Math.cos(a) * radius;
      const z = at.z + Math.sin(a) * radius;
      pos.setXYZ(i, x, this.terrain.heightAt(x, z) + 0.25, z);
    }
    pos.needsUpdate = true;
  }

  /** Один мазок кистью. Возвращает true, если документ изменился. */
  stroke(tool: Tool, at: THREE.Vector3, radius: number, power: number): boolean {
    const doc = this.doc;
    if (tool === 'plant') {
      if (!doc.species.length) return false;
      const gap = Math.max(0.8, doc.settings.plant.spacing);
      const noises = speciesNoises(doc);
      let planted = false;
      for (let i = 0; i < Math.max(1, Math.round((radius / gap) ** 2 * power)); i++) {
        const a = Math.random() * Math.PI * 2;
        const r = i === 0 ? 0 : Math.sqrt(Math.random()) * radius;
        const x = at.x + Math.cos(a) * r;
        const z = at.z + Math.sin(a) * r;
        if (Math.max(Math.abs(x), Math.abs(z)) > this.terrain.half) continue;
        if (this.trees.some((t) => (t.x - x) ** 2 + (t.z - z) ** 2 < gap * gap)) continue;
        const s = pickSpecies(doc.species, noises, x, z, doc.settings.plant.grouping, Math.random());
        if (s < 0) continue;
        const scale = clamp(1 + (Math.random() * 2 - 1) * doc.settings.plant.sizeVar, 0.2, 3);
        doc.manual.push({ key: doc.species[s].key, x, z, scale, rot: Math.random() * Math.PI * 2 });
        this.trees.push({ species: s, x, y: 0, z, scale, rot: 0, tint: 0 });
        planted = true;
      }
      if (planted) this.replant();
      return planted;
    }
    if (tool === 'erase') {
      const inside = (t: { x: number; z: number }) => (t.x - at.x) ** 2 + (t.z - at.z) ** 2 < radius * radius;
      if (!this.trees.some(inside) && !this.bushes.some(inside)) return false;
      doc.manual = doc.manual.filter((m) => !inside(m));
      doc.erased.push({ x: at.x, z: at.z, r: radius });
      this.replant();
      return true;
    }
    if (tool === 'raise' || tool === 'lower') {
      this.sculpt ??= new Float32Array(SCULPT_N * SCULPT_N);
      const cell = (this.terrain.half * 2) / (SCULPT_N - 1);
      const sign = tool === 'raise' ? 1 : -1;
      for (let j = 0; j < SCULPT_N; j++) {
        for (let i = 0; i < SCULPT_N; i++) {
          const d2 = ((i * cell - this.terrain.half - at.x) ** 2 + (j * cell - this.terrain.half - at.z) ** 2) / (radius * radius);
          if (d2 < 4) this.sculpt[j * SCULPT_N + i] += sign * power * 0.5 * Math.exp(-d2 * 2.2);
        }
      }
      this.sculptedAt = performance.now();
      this.terrain.shape(this.sculpt);
      for (const t of [...this.trees, ...this.bushes]) t.y = this.terrain.heightAt(t.x, t.z);
      this.settleCrowds();
      this.repaint();
      this.lodAt.set(1e9, 0, 0);
      return true;
    }
    return false;
  }

  /** Завершение мазка рельефа: сохраняем правки и пересаживаем лес по новой форме. */
  commitSculpt(): void {
    if (!this.sculpt) return;
    this.doc.sculpt = Array.from(this.sculpt, (v) => Math.round(v * 100) / 100);
    this.replant();
  }

}
