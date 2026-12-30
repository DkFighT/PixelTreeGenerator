import * as THREE from 'three';
import { Rng } from '../core/random';
import { climateUniforms, injectSurface } from './climate';
import { ORDER, type View } from './culling';
import { WIND_PARS, windUniforms } from './wind';

export interface MeadowSpot { y: number; height: number; color: [number, number, number] }
/** Что растёт в точке; null, если травы там нет. */
export type MeadowSource = (x: number, z: number, chance: number) => MeadowSpot | null;

const BLADES = 5;

/** Пучок из пяти одиночных треугольников: без текстуры и прозрачности, поэтому рисуется почти даром. */
function clumpGeometry(): THREE.BufferGeometry {
  const rng = new Rng(41);
  const pos: number[] = [];
  const col: number[] = [];
  for (let i = 0; i < BLADES; i++) {
    const a = (i / BLADES) * Math.PI * 2 + rng.signed() * 0.6;
    const turn = rng.next() * Math.PI;
    const r = rng.range(0.1, 0.5);
    const [x, z] = [Math.cos(a) * r, Math.sin(a) * r];
    const [wx, wz] = [Math.cos(turn) * 0.15, Math.sin(turn) * 0.15];
    pos.push(x - wx, 0, z - wz, x + wx, 0, z + wz, x + Math.cos(a) * 0.22, rng.range(0.7, 1.15), z + Math.sin(a) * 0.22);
    const tone = i % 2 ? 1 : 0.72;
    col.push(0.5 * tone, 0.52 * tone, 0.48 * tone, 0.5 * tone, 0.52 * tone, 0.48 * tone, 1.75 * tone, 1.75 * tone, 1.45 * tone);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

/** До какого расстояния стоят все пучки. Дальше их число падает, а оставшиеся становятся шире. */
const FULL = 70;
const LAST = 420;
const density = (d: number, full: number): number => Math.min(1, Math.max(0.1, (full / Math.max(1, d)) ** 1.25));

interface Chunk { mesh: THREE.InstancedMesh; x: number; z: number; planted: number; dirty: boolean }

/**
 * Дальняя трава. Стоит на месте и не пересаживается за камерой: лишние пучки отбрасываются счётчиком экземпляров,
 * а вокруг настоящей травы в шейдере остаётся вырез.
 */
export class Meadow {
  readonly group = new THREE.Group();
  /** Центр и радиус круга, где растёт настоящая трава. */
  private readonly hole = { value: new THREE.Vector3(0, 0, 0) };
  /** Размер крупного пикселя в метрах на расстоянии одного метра. */
  private readonly pixel = { value: 0.002 };
  private readonly full = { value: FULL };
  private readonly geometry = clumpGeometry();
  private readonly material: THREE.MeshStandardMaterial;
  private chunks: Chunk[] = [];
  private layout = '';
  private side = 32;
  private step = 1.2;
  private cursor = 0;

  constructor(private readonly source: MeadowSource) {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, windUniforms, climateUniforms, { uHole: this.hole, uPixel: this.pixel, uFull: this.full });
      s.vertexShader = s.vertexShader
        .replace('#include <common>', `#include <common>\n${WIND_PARS}\nuniform vec4 uSeason;\nuniform vec3 uHole;\nuniform float uPixel;\nuniform float uFull;`)
        .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
          {
            vec4 root = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
            float dist = distance(root.xyz, cameraPosition);
            // Номер пучка внутри квадрата решает, на каком расстоянии он исчезнет. Перед этим он плавно вжимается в землю.
            float rank = instanceMatrix[1].x;
            float dense = clamp(pow(uFull / max(dist, 1.0), 1.25), 0.1, 1.0);
            float grow = 1.0 - smoothstep(dense * 0.8, dense, rank);
            grow *= 1.0 - smoothstep(${(LAST * 0.7).toFixed(1)}, ${LAST.toFixed(1)}, dist);
            float inside = uHole.z > 0.0 ? distance(root.xz, uHole.xy) / uHole.z : 9.0;
            grow *= smoothstep(0.55, 0.95, inside + (fract(rank * 91.7) - 0.5) * 0.3);
            transformed.xz *= min(inversesqrt(dense), 2.6);
            // Пучок не бывает мельче пикселя: ниже двух пикселей он растягивается, иначе вдали трава превращается в пыль.
            float tall = length(instanceMatrix[1].yz);
            transformed.y *= max(1.0, min(uPixel * dist * 2.3, 2.4) / max(tall, 0.05));
            transformed.xz *= max(1.0, min(uPixel * dist * 1.1, 1.1) / (0.3 * length(instanceMatrix[0].xyz) * min(inversesqrt(dense), 2.6)));
            float power = uWind.z * windGust(root.xz);
            float sway = position.y * power * (0.18 + 0.16 * sin(beat(1.7) + dot(root.xz, vec2(0.21, 0.17)))) * 1.0;
            vColor.rgb *= 1.0 + 0.5 * windShade(root.xz);
            mat3 basis = mat3(normalize(instanceMatrix[0].xyz), vec3(0.0, 1.0, 0.0), normalize(instanceMatrix[2].xyz));
            transformed += transpose(basis) * vec3(uWind.x, 0.0, uWind.y) * sway;
            transformed *= grow * (1.0 - 0.6 * uSeason.w);
            // У соседних пучков разный тон: издалека трава читается по этой пестроте. У самой границы она гаснет.
            float patchy = 0.72 + 0.56 * fract(rank * 57.3);
            vColor.rgb *= mix(patchy, 1.0, smoothstep(220.0, 420.0, dist));
          }`)
        // Во второй колонке матрицы спрятан номер пучка, в преобразовании он участвовать не должен.
        .replace('#include <project_vertex>', /* glsl */ `
          mat4 clean = instanceMatrix;
          clean[1].x = 0.0;
          vec4 mvPosition = modelViewMatrix * clean * vec4(transformed, 1.0);
          gl_Position = projectionMatrix * mvPosition;`)
        .replace('#include <worldpos_vertex>', 'vec4 worldPosition = modelMatrix * clean * vec4(transformed, 1.0);')
        .replace('#include <defaultnormal_vertex>', 'vec3 transformedNormal = normalMatrix * vec3(0.0, 1.0, 0.0);');
      s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;');
      injectSurface(s, { plants: true });
    };
    m.customProgramCacheKey = () => 'meadow';
    this.material = m;
  }

  /** Сколько пучков рисуется сейчас. */
  get shown(): number {
    return this.chunks.reduce((n, c) => n + (c.mesh.visible ? c.mesh.count : 0), 0);
  }

  /** Размечает поле от -extent до extent. Сами пучки появятся по ходу advance(). */
  lay(extent: number, limit = 60000): void {
    const layout = `${extent}:${limit}`;
    if (layout !== this.layout) {
      this.layout = layout;
      for (const c of this.chunks) {
        this.group.remove(c.mesh);
        c.mesh.dispose();
      }
      const n = Math.max(2, Math.round((extent * 2) / 52));
      this.side = (extent * 2) / n;
      const across = Math.round(this.side / Math.max(1.15, (extent * 2) / Math.sqrt(limit)));
      this.step = this.side / across;
      this.chunks = [];
      for (let k = 0; k < n * n; k++) {
        const mesh = new THREE.InstancedMesh(this.geometry, this.material, across * across);
        mesh.setColorAt(0, new THREE.Color(1, 1, 1));
        mesh.count = 0;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        mesh.boundingSphere = new THREE.Sphere();
        this.group.add(mesh);
        this.chunks.push({ mesh, x: (k % n) * this.side - extent, z: Math.floor(k / n) * this.side - extent, planted: 0, dirty: true });
      }
    }
    this.touch();
  }

  /** Земля изменилась: квадраты пересадятся по очереди, до тех пор на экране остаётся прежняя трава. */
  touch(): void {
    for (const c of this.chunks) c.dirty = true;
  }

  advance(budget: number): void {
    const stop = performance.now() + budget;
    for (let i = 0; i < this.chunks.length; i++) {
      const c = this.chunks[this.cursor];
      this.cursor = (this.cursor + 1) % this.chunks.length;
      if (!c.dirty) continue;
      this.plant(c);
      if (performance.now() >= stop) return;
    }
  }

  private plant(c: Chunk): void {
    c.dirty = false;
    const { step, side } = this;
    const n = Math.round(side / step);
    const rng = new Rng((Math.imul(Math.round(c.x * 8), 73856093) ^ Math.imul(Math.round(c.z * 8), 19349663)) >>> 0);
    const spots: { x: number; z: number; rot: number; size: number; s: MeadowSpot }[] = [];
    let low = Infinity;
    let high = -Infinity;
    for (let k = 0; k < n * n; k++) {
      const x = c.x + ((k % n) + rng.next()) * step;
      const z = c.z + (Math.floor(k / n) + rng.next()) * step;
      const s = this.source(x, z, rng.next());
      const rot = rng.next() * 6.283;
      const size = rng.range(0.75, 1.3);
      if (!s) continue;
      spots.push({ x, z, rot, size, s });
      low = Math.min(low, s.y);
      high = Math.max(high, s.y);
    }
    // Порядок перемешан: первые count пучков всегда покрывают весь квадрат равномерно.
    for (let i = spots.length - 1; i > 0; i--) {
      const j = rng.int(i + 1);
      [spots[i], spots[j]] = [spots[j], spots[i]];
    }
    const m = c.mesh.instanceMatrix.array as Float32Array;
    const color = c.mesh.instanceColor!.array as Float32Array;
    spots.forEach(({ x, z, rot, size, s }, i) => {
      const w = size * step * 0.8;
      const cos = Math.cos(rot) * w;
      const sin = Math.sin(rot) * w;
      m.set([cos, 0, -sin, 0, i / spots.length, s.height * size, 0, 0, sin, 0, cos, 0, x, s.y - 0.04, z, 1], i * 16);
      color.set(s.color, i * 3);
    });
    c.planted = spots.length;
    c.mesh.instanceMatrix.needsUpdate = true;
    c.mesh.instanceColor!.needsUpdate = true;
    if (spots.length) c.mesh.boundingSphere!.set(new THREE.Vector3(c.x + side / 2, (low + high) / 2, c.z + side / 2), Math.hypot(side * 0.72, (high - low) / 2 + 2));
  }

  /** hole: где стоит настоящая трава; радиус 0, если её сейчас нет. */
  update(eye: THREE.Vector3, pixel: number, holeX: number, holeZ: number, holeRadius: number, detail = 1, view: View | null = null): void {
    this.pixel.value = pixel;
    this.full.value = FULL * detail;
    this.hole.value.set(holeX, holeZ, holeRadius);
    for (const c of this.chunks) {
      const s = c.mesh.boundingSphere!;
      const d = Math.max(0, eye.distanceTo(s.center) - s.radius);
      c.mesh.count = Math.ceil(c.planted * density(d, this.full.value));
      // Квадрат целиком внутри настоящей травы или слишком далеко рисовать незачем.
      const covered = Math.hypot(s.center.x - holeX, s.center.z - holeZ) + this.side * 0.71 < holeRadius * 0.4;
      c.mesh.visible = c.planted > 0 && d < LAST && !covered && (!view || view.seen(s.center.x, s.center.y, s.center.z, s.radius));
      // Ближние квадраты рисуются первыми.
      c.mesh.renderOrder = ORDER.meadow + d / 1e4;
    }
  }
}
