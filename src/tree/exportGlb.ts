import * as THREE from 'three';
import { climateUniforms, leafFate } from '../render/climate';
import type { TreeModel } from './model';

type Rgb = [number, number, number];

/** Текстура для PNG внутри GLB: у прозрачных точек остаётся чуть-чуть альфы, иначе холст теряет их цвет и листья получают чёрную кайму. */
function exportable(src: THREE.DataTexture, invertGreen = false): THREE.DataTexture {
  const data = new Uint8Array(src.image.data as Uint8Array);
  for (let i = 3; i < data.length; i += 4) data[i] = Math.max(data[i], 6);
  if (invertGreen) for (let i = 1; i < data.length; i += 4) data[i] = 255 - data[i];
  const t = new THREE.DataTexture(data, src.image.width, src.image.height, THREE.RGBAFormat);
  t.colorSpace = src.colorSpace;
  t.wrapS = src.wrapS;
  t.wrapT = src.wrapT;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/**
 * Делит цвет вершин на общий тон и отклонения от него. Тон уходит в материал,
 * поэтому дерево не станет серым в программах, которые не читают цвет вершин.
 */
function splitTint(colors: Float32Array): THREE.Color {
  const tint = [0, 1, 2].map((c) => {
    const channel = new Float32Array(colors.length / 3);
    for (let i = 0; i < channel.length; i++) channel[i] = colors[i * 3 + c];
    channel.sort();
    return Math.min(1, Math.max(0.02, channel[Math.floor(channel.length * 0.85)] ?? 1));
  }) as Rgb;
  for (let i = 0; i < colors.length; i++) colors[i] = Math.min(1, colors[i] / tint[i % 3]);
  return new THREE.Color(...tint);
}

/** Собирает геометрию только из нужных треугольников и стандартных атрибутов glTF. */
export function compact(src: THREE.BufferGeometry, triangles: number[], colors: Float32Array, uvs: Float32Array): THREE.BufferGeometry {
  const map = new Map<number, number>();
  const index = new Uint32Array(triangles.length);
  triangles.forEach((v, i) => {
    let at = map.get(v);
    if (at === undefined) map.set(v, (at = map.size));
    index[i] = at;
  });
  const pick = (data: ArrayLike<number>, size: number) => {
    const out = new Float32Array(map.size * size);
    for (const [from, to] of map) for (let k = 0; k < size; k++) out[to * size + k] = data[from * size + k];
    return new THREE.BufferAttribute(out, size);
  };
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', pick(src.getAttribute('position').array, 3));
  g.setAttribute('normal', pick(src.getAttribute('normal').array, 3));
  g.setAttribute('uv', pick(uvs, 2));
  g.setAttribute('color', pick(colors, 3));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  return g;
}

/** Повторяет на процессоре сезонную перекраску из шейдера: в файл попадает то дерево, что на экране. */
export function seasonFoliage(model: TreeModel, src: THREE.BufferGeometry): THREE.BufferGeometry {
  const { leaves, bark } = model.params;
  const season = climateUniforms.uSeason.value;
  const uv = new Float32Array(src.getAttribute('uv').array);
  const color = new Float32Array(src.getAttribute('color').array);
  const pos = src.getAttribute('position').array;
  const nor = src.getAttribute('normal').array;
  const flutter = src.getAttribute('aFlutter').array;
  const index = src.index!.array;
  const luma = (r: number, g: number, b: number) => r * 0.2126 + g * 0.7152 + b * 0.0722;
  const lin = (hex: string) => new THREE.Color(hex);
  const [a, b, bloomColor] = [lin(leaves.autumnA), lin(leaves.autumnB), lin(leaves.bloomColor)];
  const [ca, cb] = [lin(leaves.colorA), lin(leaves.colorB)];
  const twig = lin(bark.color).multiplyScalar(0.75);
  const base = Math.max(0.01, (luma(ca.r, ca.g, ca.b) + luma(cb.r, cb.g, cb.b)) / 2);
  const drop = new Uint8Array(uv.length / 2);

  for (let i = 0; i < drop.length; i++) {
    const u = uv[i * 2];
    const v = uv[i * 2 + 1];
    if (u > 0.5 && v > 0.5) drop[i] = season.y * (1 - season.z) < 0.35 && leaves.fall > 0.5 ? 1 : 0;
    else if (u < 0.5 && v > 0.5) drop[i] = season.y * (1 - season.x) < 0.4 ? 1 : 0;
    else if (u < 0.5) {
      const fate = leafFate(flutter[i * 2 + 1], season, leaves);
      const bare = fate.gone && flutter[i * 2 + 1] < 0 && fate.mix < 0.5;
      if (fate.gone && !bare) {
        drop[i] = 1;
        continue;
      }
      const c = i * 3;
      const tone = luma(color[c], color[c + 1], color[c + 2]) / base;
      const flash = season.z * leaves.fall;
      const spring: Rgb = [1 + 0.16 * flash, 1 + 0.2 * flash, 1 - 0.28 * flash];
      (['r', 'g', 'b'] as const).forEach((k, n) => {
        const autumn = (a[k] + (b[k] - a[k]) * fate.mix) * tone;
        let value = (color[c + n] + (autumn - color[c + n]) * fate.turn) * spring[n];
        if (fate.bloom) value = bloomColor[k] * tone;
        if (bare) value = twig[k] * tone;
        color[c + n] = value;
      });
      if (fate.bloom) uv[i * 2 + 1] += 0.5;
    }
  }

  const triangles: number[] = [];
  for (let t = 0; t < index.length; t += 3) {
    const [p, q, r] = [index[t], index[t + 1], index[t + 2]];
    if (drop[p]) continue;
    // Игровые движки переворачивают нормаль на обороте карточки, поэтому лицо смотрит туда же, куда нормаль объёма.
    const e = (m: number, k: number) => pos[m * 3 + k] - pos[p * 3 + k];
    const facing =
      (e(q, 1) * e(r, 2) - e(q, 2) * e(r, 1)) * nor[p * 3] +
      (e(q, 2) * e(r, 0) - e(q, 0) * e(r, 2)) * nor[p * 3 + 1] +
      (e(q, 0) * e(r, 1) - e(q, 1) * e(r, 0)) * nor[p * 3 + 2];
    if (facing >= 0) triangles.push(p, q, r);
    else triangles.push(p, r, q);
  }
  return compact(src, triangles, color, uv);
}

/** Группа со стандартными материалами, готовая к экспорту. */
export function exportScene(model: TreeModel, lod: number): THREE.Group {
  const { wood, foliage } = model.lods[lod];
  const group = new THREE.Group();
  group.name = model.params.name;

  const woodColors = new Float32Array(wood.getAttribute('color').array);
  const woodTint = splitTint(woodColors);
  const trunk = new THREE.Mesh(
    compact(wood, Array.from(wood.index!.array), woodColors, new Float32Array(wood.getAttribute('uv').array)),
    new THREE.MeshStandardMaterial({
      name: 'Bark', color: woodTint, vertexColors: true, roughness: 0.92, metalness: 0,
      map: exportable(model.woodMaterial.map as THREE.DataTexture),
      // glTF ждёт зелёный канал в обратном направлении. Переворачиваем сами и отмечаем это знаком масштаба.
      normalMap: exportable(model.woodMaterial.normalMap as THREE.DataTexture, true),
      normalScale: new THREE.Vector2(model.params.bark.relief, -model.params.bark.relief),
    }),
  );
  trunk.name = 'Wood';
  group.add(trunk);

  const leaves = seasonFoliage(model, foliage);
  if (leaves.index!.count > 0) {
    const tint = splitTint(leaves.getAttribute('color').array as Float32Array);
    const crown = new THREE.Mesh(leaves, new THREE.MeshStandardMaterial({
      name: 'Leaves', color: tint, vertexColors: true, roughness: 0.78, metalness: 0, alphaTest: 0.5, side: THREE.DoubleSide,
      map: exportable(model.foliageMaterial.map as THREE.DataTexture),
    }));
    crown.name = 'Leaves';
    group.add(crown);
  }
  return group;
}

export async function treeToGlb(model: TreeModel, lod: number): Promise<Blob> {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const group = exportScene(model, lod);
  try {
    const data = await new GLTFExporter().parseAsync(group, { binary: true });
    return new Blob([data as ArrayBuffer], { type: 'model/gltf-binary' });
  } finally {
    group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      const m = o.material as THREE.MeshStandardMaterial;
      m.map?.dispose();
      m.normalMap?.dispose();
      m.dispose();
    });
  }
}
