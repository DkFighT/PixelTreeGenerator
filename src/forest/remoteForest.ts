import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { climateUniforms, injectSurface } from '../render/climate';
import { ORDER, type View } from '../render/culling';
import { WIND_PARS, windUniforms } from '../render/wind';
import type { TreeModel } from '../tree/model';
import type { PlantedTree } from './planting';

/** На сколько кусков по кругу и по удалению разрезан горный лес: куски за кадром не рисуются. */
const SECTORS = 16;
const BANDS = 3;
const SIDES = 5;
/** Крона ниже стольких пикселей картинки рисуется упрощённой: лишних граней на ней уже не разглядеть. */
const SMALL = 12;

/** Самое грубое дерево: силуэт кроны, снятый с настоящей модели, примерно 40 треугольников, а у tiny втрое меньше. */
export function blobGeometry(model: TreeModel, tiny = false): THREE.BufferGeometry {
  const { crown, height, radius } = model;
  const bark = new THREE.Color(model.params.bark.color).multiplyScalar(0.8);
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const leafy: number[] = [];
  const ring = (r: number, y: number, a: number): [number, number, number] => [Math.cos(a) * r, y, Math.sin(a) * r];
  const lathe = (profile: { r: number; y: number; c: THREE.Color }[], sides: number, leaf: number) => {
    for (let i = 0; i < profile.length - 1; i++) {
      const [lo, hi] = [profile[i], profile[i + 1]];
      const slope = Math.atan2(lo.r - hi.r, Math.max(1e-3, hi.y - lo.y));
      for (let j = 0; j < sides; j++) {
        const a = (j / sides) * Math.PI * 2;
        const b = ((j + 1) / sides) * Math.PI * 2;
        const v = (p: typeof lo, t: number) => {
          pos.push(...ring(p.r, p.y, t));
          nor.push(Math.cos(t) * Math.cos(slope), Math.sin(slope), Math.sin(t) * Math.cos(slope));
          col.push(p.c.r, p.c.g, p.c.b);
          leafy.push(leaf);
        };
        if (lo.r > 1e-3) for (const [p, t] of [[lo, b], [lo, a], [hi, a]] as const) v(p, t);
        if (hi.r > 1e-3) for (const [p, t] of [[lo, b], [hi, a], [hi, b]] as const) v(p, t);
      }
    }
  };
  if (crown.length < 8) {
    // Сухое дерево: только ствол с намёком на ветки.
    lathe([{ r: radius * 0.12, y: 0, c: bark }, { r: radius * 0.34, y: height * 0.65, c: bark }, { r: 0, y: height, c: bark }], 4, 0);
  } else {
    const ys = crown.map((l) => l.p[1]).sort((a, b) => a - b);
    const low = Math.max(0, ys[Math.floor(ys.length * 0.04)]);
    const top = Math.max(low + 0.5, height);
    const bands = [0, 0, 0];
    const tones = bands.map(() => new THREE.Color(0, 0, 0));
    const count = [0, 0, 0];
    const reach: number[][] = [[], [], []];
    for (const l of crown) {
      const k = Math.min(2, Math.max(0, Math.floor(((l.p[1] - low) / (top - low)) * 3)));
      reach[k].push(Math.hypot(l.p[0], l.p[2]));
      tones[k].r += l.color[0];
      tones[k].g += l.color[1];
      tones[k].b += l.color[2];
      count[k]++;
    }
    // Листья затеняют друг друга, поэтому сплошной силуэт темнее отдельного листа.
    for (const t of tones) t.multiplyScalar(0.72);
    const all = new THREE.Color(0, 0, 0);
    tones.forEach((t) => all.add(t));
    all.multiplyScalar(1 / crown.length);
    for (let k = 0; k < 3; k++) {
      const sorted = reach[k].sort((a, b) => a - b);
      bands[k] = Math.max(radius * 0.12, (sorted[Math.floor(sorted.length * 0.78)] ?? radius * 0.3) * 1.05);
      if (count[k]) tones[k].multiplyScalar(1 / count[k]);
      else tones[k].copy(all);
    }
    const span = top - low;
    // Низ кроны в тени самой кроны, верх на свету.
    // Четырёхгранник в среднем уже пятигранника, поэтому чуть раздут.
    if (tiny) lathe([
      { r: bands[0] * 0.98, y: low + span * 0.08, c: tones[0].clone().multiplyScalar(0.66) },
      { r: bands[1] * 1.04, y: low + span * 0.52, c: tones[1].clone().multiplyScalar(0.95) },
      { r: 0, y: top + span * 0.03, c: tones[2].clone().multiplyScalar(1.2) },
    ], 4, 1);
    else lathe([
      { r: bands[0] * 0.55, y: low, c: tones[0].clone().multiplyScalar(0.5) },
      { r: bands[0], y: low + span * 0.2, c: tones[0].clone().multiplyScalar(0.72) },
      { r: bands[1], y: low + span * 0.52, c: tones[1].clone().multiplyScalar(0.95) },
      { r: bands[2] * 0.72, y: low + span * 0.82, c: tones[2].clone().multiplyScalar(1.12) },
      { r: 0, y: top, c: tones[2].clone().multiplyScalar(1.2) },
    ], SIDES, 1);
    if (low > height * (tiny ? 0.3 : 0.12)) lathe([{ r: Math.max(0.12, model.params.trunk.radius), y: -0.5, c: bark }, { r: Math.max(0.1, model.params.trunk.radius * 0.7), y: low + 0.3, c: bark }], 3, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aLeafy', new THREE.Float32BufferAttribute(leafy, 1));
  return mergeVertices(g);
}

function blobMaterial(model: TreeModel): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  const { leaves, bark } = model.params;
  const own = {
    uFall: { value: leaves.fall },
    uAutumnA: { value: new THREE.Color(leaves.autumnA) },
    uAutumnB: { value: new THREE.Color(leaves.autumnB) },
    uTwig: { value: new THREE.Color(bark.color).lerp(new THREE.Color('#4a3d33'), 0.75).multiplyScalar(0.8) },
    uBloom: { value: new THREE.Color(leaves.bloomColor) },
    uTall: { value: model.height },
    uFlexible: { value: 0.35 + 0.65 * Math.min(1.2, model.params.flex.trunk + model.params.flex.branches * 0.5) },
    uBloomPart: { value: leaves.bloom * leaves.fall },
  };
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, climateUniforms, windUniforms, own);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>
${WIND_PARS}
        uniform float uTall; uniform float uFlexible;
        attribute float aLeafy;
        uniform vec4 uSeason; uniform float uFall; uniform float uBloomPart;
        uniform vec3 uAutumnA; uniform vec3 uAutumnB; uniform vec3 uTwig; uniform vec3 uBloom;`)
      .replace('#include <color_vertex>', /* glsl */ `#include <color_vertex>
        {
          float rnd = fract(instanceMatrix[3].x * 0.731 + instanceMatrix[3].z * 0.417);
          float turn = smoothstep(rnd * 0.6, rnd * 0.6 + 0.4, uSeason.x) * uFall * aLeafy;
          float tone = 0.55 + 0.55 * clamp(normal.y * 0.5 + 0.5, 0.0, 1.0);
          vColor.rgb = mix(vColor.rgb, mix(uAutumnA, uAutumnB, rnd) * tone, turn);
          vColor.rgb = mix(vColor.rgb, uBloom * tone, uSeason.z * uBloomPart * aLeafy);
          vColor.rgb = mix(vColor.rgb, uTwig * tone, (1.0 - uSeason.y) * (1.0 - uSeason.y) * uFall * aLeafy);
          // По лесу бегут светлые полосы ветра, а каждая крона ещё и мерцает листвой сама по себе.
          vec2 at = instanceMatrix[3].xz;
          vColor.rgb *= 1.0 + aLeafy * (0.42 * windShade(at) + 0.07 * min(1.0, uWind.z) * sin(beat(2.7) + rnd * 6.28));
        }`)
      // Голая крона пропускает свет и кажется тоньше.
      .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
        transformed.xz *= 1.0 - 0.4 * (1.0 - uSeason.y) * uFall * aLeafy;
        {
          vec2 at = instanceMatrix[3].xz;
          float h = max(transformed.y, 0.0) / uTall;
          float seed = dot(at, vec2(0.37, 0.71));
          // Размах заметно больше настоящего: иначе за сотни метров он меньше пикселя и лес стоит как нарисованный.
          float reach = min(0.24, 0.05 + 0.00022 * distance(instanceMatrix[3].xyz, cameraPosition)) * uTall * h * h * uFlexible;
          float power = min(1.7, uWind.z * windGust(at) * 1.3);
          vec3 lean = vec3(uWind.x, 0.0, uWind.y) * (0.35 + 0.65 * sin(beat(1.15) + seed)) + vec3(-uWind.y, 0.0, uWind.x) * 0.35 * uTurb * sin(beat(0.83) + seed * 1.7);
          mat3 basis = mat3(normalize(instanceMatrix[0].xyz), vec3(0.0, 1.0, 0.0), normalize(instanceMatrix[2].xyz));
          transformed += transpose(basis) * lean * power * reach;
        }`);
    injectSurface(s, { crown: true });
  };
  m.customProgramCacheKey = () => 'blob';
  return m;
}

/** Лес на горах: десятки тысяч неподвижных крон, разложенных по секторам. */
export class RemoteForest {
  readonly group = new THREE.Group();
  total = 0;
  private pieces: { mesh: THREE.InstancedMesh; box: THREE.Box3; tall: number; full: THREE.BufferGeometry; tiny: THREE.BufferGeometry }[] = [];
  private kinds: { dispose(): void }[] = [];

  /** unit: сколько пикселей картинки занимает метр на расстоянии одного метра. */
  cull(view: View, unit: number): void {
    for (const { mesh, box, tall, full, tiny } of this.pieces) {
      mesh.visible = view.box(box);
      if (mesh.visible) mesh.geometry = (tall * unit) / Math.max(1, box.distanceToPoint(view.eye)) < SMALL ? tiny : full;
    }
  }

  clear(): void {
    this.pieces = [];
    for (const o of [...this.group.children] as THREE.InstancedMesh[]) {
      this.group.remove(o);
      o.dispose();
    }
    for (const k of this.kinds) k.dispose();
    this.kinds = [];
    this.total = 0;
  }

  fill(trees: PlantedTree[], models: TreeModel[]): void {
    this.clear();
    this.total = trees.length;
    const lots = models.map(() => Array.from({ length: SECTORS * BANDS }, (): PlantedTree[] => []));
    let near = Infinity;
    let edge = 1;
    for (const t of trees) {
      const r = Math.hypot(t.x, t.z);
      near = Math.min(near, r);
      edge = Math.max(edge, r + 0.01);
    }
    for (const t of trees) {
      const sector = Math.floor((Math.atan2(t.z, t.x) / (Math.PI * 2) + 1) * SECTORS) % SECTORS;
      const band = Math.min(BANDS - 1, Math.floor((Math.log(Math.hypot(t.x, t.z) / near) / Math.log(edge / near)) * BANDS));
      lots[t.species][sector * BANDS + band].push(t);
    }
    const color = new THREE.Color();
    models.forEach((model, i) => {
      if (!lots[i].some((l) => l.length)) return;
      const material = blobMaterial(model);
      const full = blobGeometry(model);
      const tiny = blobGeometry(model, true);
      this.kinds.push(material, full, tiny);
      for (const lot of lots[i]) {
        if (!lot.length) continue;
        const mesh = new THREE.InstancedMesh(full, material, lot.length);
        const m = mesh.instanceMatrix.array as Float32Array;
        lot.forEach((t, n) => {
          const cos = Math.cos(t.rot) * t.scale;
          const sin = Math.sin(t.rot) * t.scale;
          m.set([cos, 0, -sin, 0, 0, t.scale * (0.85 + t.tint * 0.3), 0, 0, sin, 0, cos, 0, t.x, t.y - 0.3, t.z, 1], n * 16);
          const v = 0.76 + t.tint * 0.44;
          mesh.setColorAt(n, color.setRGB(v * (0.94 + ((t.tint * 7.3) % 1) * 0.16), v, v * 0.96));
        });
        const box = new THREE.Box3();
        const p = new THREE.Vector3();
        for (const t of lot) box.expandByPoint(p.set(t.x, t.y, t.z));
        box.expandByScalar(model.radius * 2).max.y += model.height * 2;
        // Проверку делает cull(): коробка куска гораздо теснее шара вокруг него.
        mesh.frustumCulled = false;
        mesh.renderOrder = ORDER.remote;
        mesh.matrixAutoUpdate = false;
        this.pieces.push({ mesh, box, tall: model.height * 1.15, full, tiny });
        this.group.add(mesh);
      }
    });
  }
}
