import * as THREE from 'three';
import { injectSurface } from '../render/climate';
import { injectTreeWind, type LeafUniforms, type TreeUniforms } from '../render/wind';
import { buildFoliage, buildWood, LODS, type MeshData } from './mesh';
import type { TreeParams } from './params';
import { growTree, type V3 } from './skeleton';
import { barkMaps, leafAtlas } from './textures';

export interface TreeLod { wood: THREE.BufferGeometry; foliage: THREE.BufferGeometry }

export interface TreeModel {
  params: TreeParams;
  lods: TreeLod[];
  woodMaterial: THREE.MeshStandardMaterial;
  foliageMaterial: THREE.MeshStandardMaterial;
  woodDepth: THREE.MeshDepthMaterial;
  foliageDepth: THREE.MeshDepthMaterial;
  height: number;
  radius: number;
  /** Образцы листьев: отсюда берутся падающие. */
  crown: { p: V3; color: V3 }[];
  autumn: [THREE.Color, THREE.Color];
  stats: { stems: number; leaves: number; triangles: number };
  dispose(): void;
}

function toGeometry(d: MeshData): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(d.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(d.normal, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(d.uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(d.color, 3));
  g.setAttribute('aWind', new THREE.BufferAttribute(d.wind, 4));
  g.setAttribute('aFlutter', new THREE.BufferAttribute(d.flutter, 2));
  g.setIndex(new THREE.BufferAttribute(d.position.length / 3 < 65536 ? new Uint16Array(d.index) : d.index, 1));
  return g;
}

/**
 * При уменьшении текстуры альфа размывается и листья «тают».
 * Подъём альфы вместе с уровнем мип-карты сохраняет плотность кроны вдали.
 */
const ALPHA_KEEP = /* glsl */ `
#include <map_fragment>
#ifdef USE_MAP
{
  vec2 texel = vMapUv * vec2(textureSize(map, 0));
  float mip = max(0.0, 0.5 * log2(max(dot(dFdx(texel), dFdx(texel)), dot(dFdy(texel), dFdy(texel)))));
  diffuseColor.a *= 1.0 + mip * 0.28;
}
#endif
`;

/** detail: сколько уровней детализации строить. Редактору хватает одного, лесу нужны все. */
export function createTreeModel(params: TreeParams, detail: number = LODS.length): TreeModel {
  const graph = growTree(params);
  const lods: TreeLod[] = [];
  let triangles = 0;
  for (let i = 0; i < detail; i++) {
    const wood = buildWood(graph, i);
    const foliage = buildFoliage(graph, i);
    if (i === 0) triangles = (wood.index.length + foliage.index.length) / 3;
    lods.push({ wood: toGeometry(wood), foliage: toGeometry(foliage) });
  }

  const own: TreeUniforms = {
    uFlex: { value: new THREE.Vector3(params.flex.trunk, params.flex.branches, params.flex.leaves) },
    uTreeH: { value: params.trunk.height },
  };
  const L = params.leaves;
  const lum = (c: THREE.Color) => c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
  const leaf: LeafUniforms = {
    uFall: { value: L.fall },
    uBloom: { value: L.bloom },
    uLeafLum: { value: Math.max(0.01, (lum(new THREE.Color(L.colorA)) + lum(new THREE.Color(L.colorB))) / 2) },
    uAutumnA: { value: new THREE.Color(L.autumnA) },
    uAutumnB: { value: new THREE.Color(L.autumnB) },
    uBloomColor: { value: new THREE.Color(L.bloomColor) },
    uTwig: { value: new THREE.Color(params.bark.color).multiplyScalar(0.75) },
  };
  const { map, normalMap } = barkMaps(params.bark.type);
  const atlas = leafAtlas(params.leaves.type);
  const glow = { value: params.leaves.glow };

  const woodMaterial = new THREE.MeshStandardMaterial({ map, normalMap, vertexColors: true, roughness: 0.92, metalness: 0 });
  woodMaterial.normalScale.setScalar(params.bark.relief);
  woodMaterial.onBeforeCompile = (s) => {
    injectTreeWind(s, own);
    injectSurface(s);
  };
  woodMaterial.customProgramCacheKey = () => 'tree-wood';

  const foliageMaterial = new THREE.MeshStandardMaterial({
    map: atlas, vertexColors: true, roughness: 0.78, metalness: 0, alphaTest: 0.5, side: THREE.DoubleSide,
  });
  foliageMaterial.onBeforeCompile = (s) => {
    injectTreeWind(s, own, leaf);
    injectSurface(s, { crown: true });
    s.uniforms.uGlow = glow;
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uGlow;')
      .replace('#include <map_fragment>', ALPHA_KEEP)
      // Нормаль листа описывает объём кроны, поэтому на обороте карточки она не переворачивается.
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;')
      .replace('#include <lights_fragment_end>', /* glsl */ `
        #include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
        {
          // Свет, прошедший сквозь лист: теплее и желтее отражённого.
          float through = saturate(0.35 - 0.65 * dot(normal, directLight.direction));
          float toward = pow(saturate(dot(-geometryViewDir, directLight.direction)), 3.0);
          vec3 tint = diffuseColor.rgb * vec3(1.25, 1.1, 0.55);
          reflectedLight.directDiffuse += directLight.color * tint * RECIPROCAL_PI * uGlow * (through * 0.8 + toward * 1.6);
        }
        #endif
      `);
  };
  foliageMaterial.customProgramCacheKey = () => 'tree-foliage';

  const woodDepth = new THREE.MeshDepthMaterial();
  woodDepth.onBeforeCompile = (s) => injectTreeWind(s, own, undefined, true);
  woodDepth.customProgramCacheKey = () => 'tree-wood-depth';
  const foliageDepth = new THREE.MeshDepthMaterial({ map: atlas, alphaTest: 0.5, side: THREE.DoubleSide });
  foliageDepth.onBeforeCompile = (s) => {
    injectTreeWind(s, own, leaf, true);
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', ALPHA_KEEP);
  };
  foliageDepth.customProgramCacheKey = () => 'tree-foliage-depth';

  return {
    params, lods, woodMaterial, foliageMaterial, woodDepth, foliageDepth,
    height: graph.height, radius: graph.radius,
    crown: graph.leaves.slice(0, 240).map(({ p, color }) => ({ p, color })),
    autumn: [leaf.uAutumnA.value, leaf.uAutumnB.value],
    stats: { stems: graph.stems.length, leaves: graph.leaves.length + graph.vineLeaves.length, triangles },
    dispose() {
      for (const l of lods) {
        l.wood.dispose();
        l.foliage.dispose();
      }
      for (const m of [woodMaterial, foliageMaterial, woodDepth, foliageDepth]) m.dispose();
    },
  };
}
