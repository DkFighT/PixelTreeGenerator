import * as THREE from 'three';
import { clamp, Noise2, Rng } from '../core/random';
import { climateUniforms, injectSurface } from '../render/climate';
import { windUniforms } from '../render/wind';
import { Grass, type GrassSpot } from '../render/ground';
import { Meadow, type MeadowSpot } from '../render/meadow';
import { shedColor, type LeafOrigin, type LeafSource } from '../render/leafFall';
import type { Stage } from '../render/stage';
import { terrainMaterial } from '../render/terrainMaterial';
import { waterGeometry, waterMaterial } from '../render/water';
import { FAR_LOD, LODS } from '../tree/mesh';
import { createTreeModel, type TreeModel } from '../tree/model';
import { hexToLinear } from '../tree/skeleton';
import type { TreeParams } from '../tree/params';
import { bushesOf, Flora, plantBushes } from './flora';
import { pickSpecies, plantFar, plantForest, plantRemote, speciesNoises, type PlantedTree } from './planting';
import { RemoteForest, SECTORS } from './remoteForest';
import { GRID, patchIndices, RINGS, SPOKES, Terrain, type Patch } from './terrain';
import { Wildlife } from './wildlife';
import { SCULPT_N, unpackMap, type ForestDoc } from './types';

export type Tool = 'view' | 'plant' | 'erase' | 'raise' | 'lower';

interface Batch { model: TreeModel; source: string; meshes: [THREE.InstancedMesh, THREE.InstancedMesh][]; trees: PlantedTree[] }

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
  private readonly land: THREE.Mesh;
  private readonly sea: THREE.Mesh;
  private readonly rocks: THREE.InstancedMesh;
  /** Даль разрезана на секторы с общими вершинами: за спиной камеры их не рисуют. */
  private readonly far3d: THREE.Mesh[] = [];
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
  private readonly lodAt = new THREE.Vector3(1e9, 0, 0);
  private readonly lodDir = new THREE.Vector3();
  private lodPixels = 0;
  doc!: ForestDoc;
  trees: PlantedTree[] = [];
  /** Деревья за пределами участка: кисти их не трогают. */
  far: PlantedTree[] = [];
  private farKey = '';
  private lodAspect = 0;

  /** Пейзаж вокруг дерева в редакторе; null в обычном лесу. */
  private stand: Stand | null = null;
  private readonly stock = new Map<string, TreeModel>();

  constructor(private readonly stage: Stage) {
    const geo = patchGeometry(this.terrain.near);
    geo.setIndex(new THREE.BufferAttribute(patchIndices(this.terrain.near), 1));
    this.land = new THREE.Mesh(geo, this.soil.material);
    const wide = patchGeometry(this.terrain.far);
    for (let i = 0; i < SECTORS; i++) {
      const part = new THREE.BufferGeometry();
      for (const [name, data] of Object.entries(wide.attributes)) part.setAttribute(name, data);
      part.setIndex(new THREE.BufferAttribute(patchIndices(this.terrain.far, (i * SPOKES) / SECTORS, ((i + 1) * SPOKES) / SECTORS, true), 1));
      part.boundingSphere = new THREE.Sphere();
      const mesh = new THREE.Mesh(part, this.soil.material);
      mesh.receiveShadow = true;
      this.far3d.push(mesh);
    }
    this.land.receiveShadow = true;
    this.land.castShadow = true;
    this.sea = new THREE.Mesh(waterGeometry(), waterMaterial());
    this.sea.receiveShadow = true;
    const stone = new THREE.MeshStandardMaterial({ roughness: 0.95, flatShading: true });
    stone.onBeforeCompile = (s) => injectSurface(s);
    stone.customProgramCacheKey = () => 'stone';
    this.rocks = new THREE.InstancedMesh(rockGeometry(), stone, 600);
    this.rocks.castShadow = this.rocks.receiveShadow = true;
    const circle = Array.from({ length: 72 }, () => new THREE.Vector3());
    this.ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(circle), new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false }));
    this.ring.renderOrder = 10;
    this.ring.visible = false;
    for (const m of [this.land, this.sea, this.rocks, this.ring]) m.frustumCulled = false;
    this.group.add(this.land, ...this.far3d, this.remote.group, this.sea, this.rocks, this.grass.mesh, this.meadow.group, this.flora.group, this.life.group, this.ring);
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
    const attributes = this.far3d[0].geometry.attributes;
    for (const [name, data] of [['position', far.position], ['normal', far.normal], ['color', far.color], ['aSplat', far.splat]] as const) {
      attributes[name].array.set(data);
      attributes[name].needsUpdate = true;
    }
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    this.far3d.forEach((mesh, s) => {
      box.makeEmpty();
      for (let j = 0; j <= RINGS; j += 4) {
        for (let i = 0; i <= SPOKES / SECTORS; i += 4) box.expandByPoint(v.fromArray(far.position, (j * far.cols + (s * SPOKES) / SECTORS + i) * 3));
      }
      box.expandByScalar(reach * 0.02).getBoundingSphere(mesh.geometry.boundingSphere!);
    });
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
    const landKey = JSON.stringify([seed, shape, colors, plant.far, plant.clump, shape.kind === 'map' ? doc.heightmap : null]);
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

  private lodDetail = 1;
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
      let meshes = prev?.meshes;
      if (!meshes || meshes[0][0].instanceMatrix.count < trees.length) {
        if (meshes) this.dropMeshes(meshes);
        meshes = this.makeMeshes(model, Math.ceil(trees.length * 1.25) + 16);
      }
      return { model, source, meshes, trees };
    });
    const alive = new Set(batches.map((b) => b.model));
    for (const b of before) {
      if (alive.has(b.model)) continue;
      this.dropMeshes(b.meshes);
      b.model.dispose();
    }
    return batches;
  }

  private makeMeshes(model: TreeModel, capacity: number): Batch['meshes'] {
    return model.lods.map((lod, level) => {
      const make = (g: THREE.BufferGeometry, m: THREE.Material, d: THREE.Material) => {
        const mesh = new THREE.InstancedMesh(g, m, capacity);
        mesh.setColorAt(0, new THREE.Color(1, 1, 1));
        mesh.customDepthMaterial = d;
        // Самый дальний уровень всегда за пределами карты теней.
        mesh.castShadow = level < FAR_LOD;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        mesh.count = 0;
        this.group.add(mesh);
        return mesh;
      };
      return [make(lod.wood, model.woodMaterial, model.woodDepth), make(lod.foliage, model.foliageMaterial, model.foliageDepth)];
    });
  }

  private dropMeshes(meshes: Batch['meshes']): void {
    for (const m of meshes.flat()) {
      this.group.remove(m);
      m.dispose();
    }
  }

  private repaint(): void {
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
    const g = this.land.geometry;
    for (const name of ['position', 'normal', 'color', 'aSplat']) g.getAttribute(name).needsUpdate = true;
    this.sea.visible = t.water !== null;
    (this.sea.material as THREE.MeshStandardMaterial).color.set(this.doc.settings.colors.water);
    this.sea.position.y = t.water ?? 0;
  }

  private placeRocks(): void {
    const { settings } = this.doc;
    const rng = new Rng(settings.seed + 17);
    const base = hexToLinear(settings.colors.rock);
    const n = Math.min(600, Math.round(settings.ground.rocks));
    const o = new THREE.Object3D();
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const x = rng.range(-1, 1) * this.terrain.half;
      const z = rng.range(-1, 1) * this.terrain.half;
      const s = (0.18 + rng.next() ** 4 * 1.5) * (this.stand && Math.hypot(x, z) < this.stand.near + 2 ? 0 : 1);
      o.position.set(x, this.terrain.heightAt(x, z) + s * 0.05, z);
      o.rotation.set(rng.signed() * 0.4, rng.next() * 6.28, rng.signed() * 0.4);
      o.scale.set(s * rng.range(0.8, 1.4), s * rng.range(0.6, 1.1), s);
      o.updateMatrix();
      this.rocks.setMatrixAt(i, o.matrix);
      const v = rng.range(0.7, 1.15);
      this.rocks.setColorAt(i, c.setRGB(base[0] * v, base[1] * v, base[2] * v));
    }
    this.rocks.count = n;
    this.rocks.instanceMatrix.needsUpdate = true;
    if (this.rocks.instanceColor) this.rocks.instanceColor.needsUpdate = true;
  }

  private readonly floraAt = new THREE.Vector2(1e9, 1e9);
  private floraReach = 1;

  /** Освещённость земли под кронами: 1 на поляне, меньше под деревьями. */
  private shadeAt(x: number, z: number): number {
    if (Math.max(Math.abs(x), Math.abs(z)) > this.terrain.half) return 0.8;
    return this.shade[Math.round(this.terrain.gridCoord(z)) * (GRID + 1) + Math.round(this.terrain.gridCoord(x))];
  }

  invalidate(): void {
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

  private *grassSpots(cx: number, cz: number, reach: number): Generator<GrassSpot> {
    const { grass, grassHeight } = this.doc.settings.ground;
    const step = Math.sqrt((Math.PI * reach * reach) / (GRASS_COUNT * this.stretch ** 2 * Math.max(0.05, grass)));
    const n = Math.ceil(reach / step);
    const ci = Math.round(cx / step);
    const cj = Math.round(cz / step);
    for (let j = -n; j <= n; j++) {
      for (let i = -n; i <= n; i++) {
        // Зерно зависит от клетки мира: при движении камеры трава остаётся на месте.
        const rng = new Rng((Math.imul(ci + i, 73856093) ^ Math.imul(cj + j, 19349663)) >>> 0);
        rng.next();
        const x = (ci + i + rng.next()) * step;
        const z = (cj + j + rng.next()) * step;
        const d = Math.hypot(x - cx, z - cz) / reach;
        if (d > 1 || Math.abs(x) > this.terrain.half * 1.3 || Math.abs(z) > this.terrain.half * 1.3) continue;
        const f = this.terrain.fertility(x, z);
        if (f < 0.15 + rng.next() * 0.4) continue;
        const c = this.terrain.colorAt(x, z);
        const v = rng.range(0.95, 1.45);
        yield {
          x, y: this.terrain.heightAt(x, z) - 0.03, z, rot: rng.next() * 6.283,
          scale: grassHeight * rng.range(0.65, 1.35) * (1 - d ** 4 * 0.85), color: [c[0] * v, c[1] * v, c[2] * v * 0.9],
        };
      }
    }
  }

  /** Раскладывает экземпляры по уровням детализации исходя из их высоты в пикселях картинки. */
  private assignLods(): void {
    const { camera } = this.stage;
    const eye = camera.position;
    const dir = this.lodDir;
    const unit = this.stage.rows / (2 * Math.tan((camera.fov * Math.PI) / 360));
    const color = [1, 1, 1];
    // Самые тяжёлые модели отодвигаются слабее: вдали их разницу с соседним уровнем пиксели всё равно съедают.
    const k = this.detail;
    const steps = [130 / k ** 0.3, 55 / k ** 0.6, 26 / k];
    // Конус вокруг кадра с запасом на поворот камеры между пересчётами.
    const tan = Math.tan((camera.fov * Math.PI) / 360);
    const cone = Math.cos(Math.atan(tan * Math.hypot(1, camera.aspect)) + 0.07);
    for (const b of [...this.batches, ...this.shrubs]) {
      const counts = LODS.map(() => 0);
      for (const t of b.trees) {
        const dx = t.x - eye.x;
        const dy = t.y - eye.y;
        const dz = t.z - eye.z;
        const dist = Math.hypot(dx, dy, dz);
        const size = b.model.height * t.scale;
        if (dist > 40 + size && dx * dir.x + dy * dir.y + dz * dir.z < -size) continue;
        // Дальше карты теней дерево вне кадра ни на что не влияет.
        if (dist > 170 && dx * dir.x + dy * dir.y + dz * dir.z < dist * cone - size) continue;
        const px = (size * unit) / Math.max(1, dist);
        const lod = px > steps[0] ? 0 : px > steps[1] ? 1 : px > steps[2] ? 2 : FAR_LOD;
        const n = counts[lod]++;
        const cos = Math.cos(t.rot) * t.scale;
        const sin = Math.sin(t.rot) * t.scale;
        const v = 0.84 + t.tint * 0.32;
        color[0] = v * (0.95 + ((t.tint * 7.3) % 1) * 0.13);
        color[1] = v;
        color[2] = v * 0.97;
        for (const mesh of b.meshes[lod]) {
          (mesh.instanceMatrix.array as Float32Array).set([cos, 0, -sin, 0, 0, t.scale, 0, 0, sin, 0, cos, 0, t.x, t.y - 0.08, t.z, 1], n * 16);
          (mesh.instanceColor!.array as Float32Array).set(color, n * 3);
        }
      }
      b.meshes.forEach((pair, i) => {
        for (const mesh of pair) {
          mesh.count = counts[i];
          if (counts[i] === 0) continue;
          // На видеокарту уходит только занятая часть буфера.
          for (const [data, width] of [[mesh.instanceMatrix, 16], [mesh.instanceColor!, 3]] as const) {
            data.clearUpdateRanges();
            data.addUpdateRange(0, counts[i] * width);
            data.needsUpdate = true;
          }
        }
      });
    }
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

    const dir = camera.getWorldDirection(new THREE.Vector3());
    if (camera.position.distanceTo(this.lodAt) > 0.7 || dir.distanceTo(this.lodDir) > 0.03 || this.lodPixels !== rows || this.lodDetail !== this.detail || this.lodAspect !== camera.aspect) {
      this.lodAt.copy(camera.position);
      this.lodDir.copy(dir);
      this.lodPixels = rows;
      this.lodDetail = this.detail;
      this.lodAspect = camera.aspect;
      this.assignLods();
      this.near = [...this.trees, ...this.far].filter((t) => this.batches[t.species].model.params.leaves.fall > 0.2 && Math.hypot(t.x - controls.target.x, t.z - controls.target.z) < 60);
    }

    const dist = camera.position.distanceTo(controls.target);
    const reach = clamp(dist * 0.95, 24, 62) * this.stretch;
    // Центр травы и теней сдвинут к камере: там, где детали видны лучше всего.
    const focus = controls.target.clone().lerp(camera.position, 0.3);
    const lush = this.doc.settings.ground.grass > 0.02 && dist < 110 * this.stretch;
    this.grass.mesh.visible = lush;
    if (lush && (this.grassAt.distanceTo(new THREE.Vector2(focus.x, focus.z)) > reach * 0.14 || Math.abs(reach / this.grassReach - 1) > 0.18)) {
      this.grassAt.set(focus.x, focus.z);
      this.grassReach = reach;
      this.grass.fill(this.grassSpots(focus.x, focus.z, reach));
    }
    this.meadow.advance(4);
    this.meadow.update(camera.position, this.stage.pixelAngle, this.grassAt.x, this.grassAt.y, lush ? this.grassReach : 0, this.detail);
    const wide = Math.min(reach, 52 * this.stretch);
    this.flora.group.visible = dist < 170 * this.stretch;
    if (this.flora.group.visible && (Math.hypot(this.floraAt.x - focus.x, this.floraAt.y - focus.z) > wide * 0.12 || Math.abs(wide / this.floraReach - 1) > 0.18)) {
      this.floraAt.set(focus.x, focus.z);
      this.floraReach = wide;
      this.flora.fill(this.doc.settings, this.terrain, focus.x, focus.z, wide, (x, z) => this.shadeAt(x, z));
    }
    const extent = [36, 60, 100, 160].find((e) => e >= dist * 0.95) ?? 160;
    this.stage.fitShadow(focus.setY(this.terrain.heightAt(focus.x, focus.z) + 3), extent);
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
    this.life.update(dt, camera.position, controls.target, this.flora.blooms, night, wind);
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
      this.terrain.shape(this.sculpt);
      for (const t of [...this.trees, ...this.bushes]) t.y = this.terrain.heightAt(t.x, t.z);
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
