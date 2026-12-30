import * as THREE from 'three';
import { clamp, lerp, Noise2, Rng, smoothstep } from '../core/random';
import { Grass, type GrassSpot } from '../render/ground';
import { Meadow } from '../render/meadow';
import { terrainMaterial } from '../render/terrainMaterial';
import { shedColor, type LeafOrigin, type LeafSource } from '../render/leafFall';
import type { Stage } from '../render/stage';
import { climateUniforms } from '../render/climate';
import { windUniforms } from '../render/wind';
import { createTreeModel, type TreeModel } from './model';
import type { TreeParams } from './params';
import { hexToLinear, mix3 } from './skeleton';

/** Меши одного экземпляра дерева с правильными материалами теней. */
export function treeMeshes(model: TreeModel): THREE.Mesh[] {
  const wood = new THREE.Mesh(model.lods[0].wood, model.woodMaterial);
  wood.customDepthMaterial = model.woodDepth;
  const foliage = new THREE.Mesh(model.lods[0].foliage, model.foliageMaterial);
  foliage.customDepthMaterial = model.foliageDepth;
  for (const m of [wood, foliage]) {
    m.castShadow = true;
    m.receiveShadow = true;
    // Границы с запасом на ветер: дерево пропадает, только когда целиком ушло из кадра.
    m.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, model.height / 2, 0), Math.hypot(model.height / 2, model.radius) * 1.3 + 1);
  }
  return [wood, foliage];
}

/** Сетка земли в редакторе: число ячеек по стороне и расстояние до края. */
const CELLS = 160;
const REACH = 420;

/** Режим редактора: одно дерево на поляне. */
export class TreeView implements LeafSource {
  readonly group = new THREE.Group();
  private readonly decor = new THREE.Group();
  private readonly holder = new THREE.Group();
  private readonly grass = new Grass(5200);
  /** Высоты и цвета земли в узлах сетки: по ним расставляется дальняя трава. */
  private field = { height: new Float32Array(0), color: new Float32Array(0) };
  private readonly meadow = new Meadow((x, z, chance) => {
    if (Math.hypot(x, z) < 6) return null;
    const v = 0.98 + chance * 0.4;
    const at = (data: Float32Array, stride: number, offset: number) => {
      const spread = (t: number) => clamp((Math.sign(t) * (Math.abs(t) / REACH) ** (1 / 2.6) + 1) * (CELLS / 2), 0, CELLS - 1e-3);
      const [u, w] = [spread(x), spread(z)];
      const [i, j] = [Math.floor(u), Math.floor(w)];
      const get = (a: number, b: number) => data[(b * (CELLS + 1) + a) * stride + offset];
      return lerp(lerp(get(i, j), get(i + 1, j), u - i), lerp(get(i, j + 1), get(i + 1, j + 1), u - i), w - j);
    };
    const { height, color } = this.field;
    return { y: at(height, 1, 0), height: 0.4, color: [at(color, 3, 0) * v, at(color, 3, 1) * v, at(color, 3, 2) * v * 0.92] };
  });
  model: TreeModel | null = null;
  /** Высота земли под падающим листом: своя у поляны и у пейзажа. */
  floor: (x: number, z: number) => number = () => 0;

  /** Кадр с пейзажем: камера ниже и дальше, чтобы над поляной были видны горы. */
  scenic = false;

  /** Простая поляна вместо пейзажа. */
  set plain(on: boolean) {
    this.decor.visible = on;
  }

  constructor(private readonly stage: Stage) {
    this.group.add(this.decor, this.holder);
    this.decor.add(this.makeGround(), this.grass.group, this.meadow.group);
    this.meadow.lay(170);
  }

  private makeGround(): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(1, 1, CELLS, CELLS).rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position');
    const colors = new Float32Array(pos.count * 3);
    const splat = new Float32Array(pos.count * 4);
    const noise = new Noise2(5);
    const a = hexToLinear('#5d7a33');
    const b = hexToLinear('#8d9a48');
    const soil = hexToLinear('#6b5338');
    for (let i = 0; i < pos.count; i++) {
      // Вершины гуще у ствола и редеют к горизонту.
      const x = Math.sign(pos.getX(i)) * (Math.abs(pos.getX(i)) * 2) ** 2.6 * REACH;
      const z = Math.sign(pos.getZ(i)) * (Math.abs(pos.getZ(i)) * 2) ** 2.6 * REACH;
      const d = Math.hypot(x, z);
      const y = noise.fbm(x / 45, z / 45, 3) * 7 * smoothstep(16, 90, d);
      pos.setXYZ(i, x, y, z);
      const n = noise.fbm(x * 0.12, z * 0.12, 3);
      const bare = (1 - smoothstep(0.6, 3.2, d + n * 2)) * 0.75;
      const c = mix3(mix3(a, b, clamp(0.5 + n, 0, 1)), soil, bare);
      splat.set([1 - bare, bare], i * 4);
      colors.set(c, i * 3);
    }
    this.field = { height: Float32Array.from({ length: pos.count }, (_, i) => pos.getY(i)), color: colors };
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSplat', new THREE.BufferAttribute(splat, 4));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, terrainMaterial().material);
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    return mesh;
  }

  private grassHole = -1;

  private scatterGrass(radius: number): void {
    if (radius === this.grassHole) return;
    this.grassHole = radius;
    const rng = new Rng(99);
    const noise = new Noise2(5);
    const a = hexToLinear('#5d7a33');
    const b = hexToLinear('#9aa64c');
    const spots: GrassSpot[] = [];
    const R = 20;
    for (let i = 0; i < 9000 && spots.length < 5200; i++) {
      const r = Math.sqrt(rng.next()) * R;
      const t = rng.next() * Math.PI * 2;
      const x = Math.cos(t) * r;
      const z = Math.sin(t) * r;
      const patch = noise.fbm(x * 0.3, z * 0.3, 2);
      const keep = smoothstep(radius * 0.9, radius * 2.4, r + patch * 1.5) * (0.55 + patch);
      if (rng.next() > keep + 0.12 || r < radius) continue;
      const c = mix3(a, b, clamp(0.5 + noise.fbm(x * 0.12, z * 0.12, 3) + rng.signed() * 0.25, 0, 1));
      spots.push({ x, y: -0.02, z, scale: rng.range(0.22, 0.48) * (1 - 0.5 * (r / R) ** 4), rot: rng.next() * 6.283, color: c });
    }
    this.grass.fill(spots);
  }

  setTree(params: TreeParams): TreeModel {
    this.model?.dispose();
    this.holder.clear();
    const model = createTreeModel(params, 1);
    this.model = model;
    this.holder.add(...treeMeshes(model));
    this.scatterGrass(params.trunk.radius * 2.2);
    return model;
  }

  shed(): LeafOrigin | null {
    const m = this.model;
    if (!m || !m.crown.length || m.params.leaves.fall < 0.2) return null;
    const leaf = m.crown[Math.floor(Math.random() * m.crown.length)];
    const [x, y, z] = leaf.p;
    return { x, y, z, color: shedColor(leaf.color, m.autumn[0], m.autumn[1], m.params.leaves.fall) };
  }

  ground(x: number, z: number): number {
    return this.floor(x, z);
  }

  /** Ставит камеру так, чтобы дерево целиком помещалось в кадр. */
  frame(): void {
    if (!this.model) return;
    const { height, radius } = this.model;
    const { camera, controls } = this.stage;
    const half = Math.tan((camera.fov * Math.PI) / 360);
    const aspect = Math.max(0.5, this.stage.canvas.clientWidth / Math.max(1, this.stage.canvas.clientHeight));
    const dist = Math.max((height * 0.62) / half, (radius * 1.25) / (half * aspect)) + radius * 0.4;
    controls.target.set(0, height * (this.scenic ? 0.55 : 0.47), 0);
    const dir = new THREE.Vector3(0.35, this.scenic ? 0.045 : 0.13, 1).normalize();
    camera.position.copy(controls.target).addScaledVector(dir, dist * (this.scenic ? 1.14 : 1));
    // Невысокое дерево не повод ложиться в траву.
    camera.position.y = Math.max(camera.position.y, 1.7);
    controls.minDistance = 1.5;
    controls.maxDistance = 90;
    controls.update();
  }

  update(): void {
    // С пейзажем траву и тени ведёт он сам.
    if (!this.decor.visible) return;
    // Поляна вокруг дерева ровная, за холмами прятать нечего.
    this.stage.view.horizon = null;
    this.stage.pipeline.wet = false;
    this.stage.view.set(this.stage.camera);
    this.grass.cull(this.stage.view);
    this.meadow.advance(4);
    this.meadow.update(this.stage.camera.position, this.stage.pixelAngle, 0, 0, 20);
    if (!this.model) return;
    const { height, radius } = this.model;
    this.stage.fitShadow(new THREE.Vector3(0, height * 0.5, 0), Math.max(height * 0.62, radius) * 1.25 + 1.5);
  }

  /** Спрайт текущего дерева на прозрачном фоне. */
  sprite(model: TreeModel, heightPx: number): HTMLCanvasElement {
    return this.shoot(model, heightPx, 1.08, 1)[0].canvas;
  }

  /** Кадры с одной и той же точки. До каждого кадра вызывается before с его номером. */
  private shoot(model: TreeModel, heightPx: number, pad: number, frames: number, before?: (frame: number) => void): { canvas: HTMLCanvasElement; foot: [number, number] }[] {
    const { scene, pipeline, camera: main } = this.stage;
    const cam = new THREE.PerspectiveCamera(18, 1, 1, 400);
    const h = (model.height + 0.6) * pad;
    const w = Math.max(model.radius * 2, 1) * pad;
    const heightPixels = Math.max(16, Math.round(heightPx));
    const widthPixels = clamp(Math.round((heightPixels * w) / h), 16, heightPixels * 3);
    const dist = h / 2 / Math.tan((cam.fov * Math.PI) / 360) + model.radius;
    const look = new THREE.Vector3().subVectors(main.position, this.stage.controls.target).setY(0);
    if (look.lengthSq() < 1e-6) look.set(0, 0, 1);
    look.normalize();
    cam.position.set(look.x * dist, model.height * 0.52, look.z * dist);
    cam.lookAt(0, model.height * 0.5 - 0.15, 0);
    cam.aspect = widthPixels / heightPixels;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    const root = new THREE.Vector3(0, 0, 0).project(cam);
    const foot: [number, number] = [(root.x * 0.5 + 0.5) * widthPixels, (0.5 - root.y * 0.5) * heightPixels];

    const hidden = scene.children.filter((c) => c !== this.stage.sun && c !== this.stage.sun.target && c.visible);
    const background = scene.background;
    const clouds = climateUniforms.uClouds.value.z;
    climateUniforms.uClouds.value.z = 0;
    const solo = new THREE.Group();
    solo.add(...treeMeshes(model));
    hidden.forEach((c) => (c.visible = false));
    scene.background = null;
    scene.add(solo);
    this.stage.fitShadow(new THREE.Vector3(0, model.height * 0.5, 0), Math.max(model.height * 0.62, model.radius) * 1.25 + 1.5);
    try {
      return Array.from({ length: frames }, (_, i) => {
        before?.(i);
        return { canvas: pipeline.sprite(scene, cam, widthPixels, heightPixels), foot };
      });
    } finally {
      scene.remove(solo);
      scene.background = background;
      climateUniforms.uClouds.value.z = clouds;
      hidden.forEach((c) => (c.visible = true));
    }
  }

  /** Замкнутая анимация качания: кадры сеткой, обрезанные по общему контуру. */
  sheet(model: TreeModel, heightPx: number, frames: number, seconds: number): SpriteSheet {
    const time = windUniforms.uTime.value;
    windUniforms.uLoop.value = seconds;
    let shots: ReturnType<TreeView['shoot']>;
    try {
      const wind = Math.min(2.5, windUniforms.uWind.value.z);
      // Поле кадра растёт вместе с размахом, а само дерево остаётся заданной высоты.
      const pad = 1.1 + wind * 0.12;
      shots = this.shoot(model, heightPx * pad, pad, frames, (i) => (windUniforms.uTime.value = (seconds * i) / frames));
    } finally {
      windUniforms.uLoop.value = 0;
      windUniforms.uTime.value = time;
    }
    const { width, height } = shots[0].canvas;
    let [x0, y0, x1, y1] = [width, height, 0, 0];
    for (const { canvas } of shots) {
      const px = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
      for (let i = 3; i < px.length; i += 4) {
        if (!px[i]) continue;
        const x = ((i - 3) / 4) % width;
        const y = Math.floor((i - 3) / 4 / width);
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    }
    // Пиксель запаса по краям, чтобы соседние кадры не просачивались при фильтрации.
    x0 = Math.max(0, x0 - 1);
    y0 = Math.max(0, y0 - 1);
    const w = Math.min(width, x1 + 2) - x0;
    const h = Math.min(height, y1 + 2) - y0;
    const columns = Math.ceil(Math.sqrt((frames * h) / w));
    const canvas = document.createElement('canvas');
    canvas.width = columns * w;
    canvas.height = Math.ceil(frames / columns) * h;
    const ctx = canvas.getContext('2d')!;
    const places = shots.map((s, i) => {
      const at = { x: (i % columns) * w, y: Math.floor(i / columns) * h, w, h };
      ctx.drawImage(s.canvas, x0, y0, w, h, at.x, at.y, w, h);
      return at;
    });
    const [fx, fy] = shots[0].foot;
    return { canvas, frames: places, columns, duration: Math.round((seconds * 1000) / frames), pivot: { x: (fx - x0) / w, y: (fy - y0) / h } };
  }
}

export interface SpriteSheet {
  canvas: HTMLCanvasElement;
  frames: { x: number; y: number; w: number; h: number }[];
  columns: number;
  /** Длительность кадра в миллисекундах. */
  duration: number;
  /** Точка, где ствол выходит из земли, в долях кадра. */
  pivot: { x: number; y: number };
}
