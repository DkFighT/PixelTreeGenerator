import * as THREE from 'three';
import { injectSurface } from './climate';
import { WIND_PARS, windUniforms } from './wind';
import { groundTextures } from './groundTextures';

export interface TerrainUniforms {
  /** Сила рельефа текстур, их масштаб и слоистость скал. */
  uRelief: { value: THREE.Vector3 };
}

/**
 * Земля: цвет приходит из вершин, а фактура складывается из пяти рельефных плиток по долям aSplat.
 * Плитки смешиваются по высоте: трава прорастает между камней, а не лежит поверх полупрозрачным слоем.
 */
export function terrainMaterial(): { material: THREE.MeshStandardMaterial; uniforms: TerrainUniforms } {
  const uniforms: TerrainUniforms = { uRelief: { value: new THREE.Vector3(0.8, 1, 0.15) } };
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  m.onBeforeCompile = (s) => {
    injectSurface(s, { plants: true, litter: true });
    Object.assign(s.uniforms, windUniforms, uniforms, { tGround: { value: groundTextures() } });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aSplat;\nvarying vec3 vGround;\nvarying vec4 vSplat;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvSplat = aSplat;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', /* glsl */ `#include <common>
${WIND_PARS}
        varying vec3 vGround;
        varying vec4 vSplat;
        uniform vec3 uRelief;
        uniform sampler2DArray tGround;
        float gHeight = 0.5;
        float gWild = 0.0;
        // Производные считаются заранее: выборки стоят внутри ветвлений.
        vec4 tile(vec2 uv, float layer, vec2 dx, vec2 dy) {
          vec4 t = textureGrad(tGround, vec3(uv, layer), dx, dy);
          return vec4(t.r, t.gb * 2.0 - 1.0, t.a);
        }
        vec4 cliff(vec2 uv, vec2 dx, vec2 dy, float fine) {
          return mix(tile(uv * 0.11, 2.0, dx * 0.11, dy * 0.11), tile(uv, 2.0, dx, dy), fine);
        }
        `)
      .replace('#include <normal_fragment_begin>', /* glsl */ `#include <normal_fragment_begin>
        {
          vec3 wn = normalize(transpose(mat3(viewMatrix)) * normal);
          float dist = length(vViewPosition);
          float scale = 0.24 / uRelief.y;
          vec2 q = vGround.xz * scale;
          // Поворот второй выборки прячет повторение плитки.
          vec2 q2 = mat2(0.8, 0.6, -0.6, 0.8) * q * 0.27 + 0.37;
          float white = max(0.0, 1.0 - dot(vSplat, vec4(1.0)));

          vec3 px = dFdx(vGround);
          vec3 py = dFdy(vGround);
          vec2 dx = px.xz * scale;
          vec2 dy = py.xz * scale;
          // Вдали мелкие трещины сливаются, и их место занимают крупные глыбы.
          float close = exp(-dist * 0.012);

          // Каждая плитка читается только там, где она есть.
          vec4 grass = vec4(0.6, 0.0, 0.0, 0.5);
          vec4 soil = grass;
          vec4 sand = vec4(0.8, 0.0, 0.0, 0.5);
          vec4 snow = vec4(0.9, 0.0, 0.0, 0.5);
          if (vSplat.x > 0.02) grass = mix(tile(q, 0.0, dx, dy), tile(q2, 0.0, dx * 0.27, dy * 0.27), 0.4);
          if (vSplat.y > 0.02) soil = tile(q, 1.0, dx, dy);
          if (vSplat.w > 0.02) sand = tile(q * 0.8, 3.0, dx * 0.8, dy * 0.8);
          if (white > 0.02) snow = tile(q * 0.5, 4.0, dx * 0.5, dy * 0.5);

          // Скалы берут плитку с трёх сторон, иначе на стенах каньона она растянулась бы в полосы.
          vec2 rock = vec2(0.62, 0.5);
          vec3 rockTilt = vec3(0.0);
          vec3 layered = vec3(1.0);
          if (vSplat.z > 0.02) {
            vec3 side = max(pow(abs(wn), vec3(4.0)) - 0.03, 0.0);
            side /= side.x + side.y + side.z;
            float rs = scale * 0.62;
            float fine = 0.35 + 0.4 * close;
            rock = vec2(0.0);
            if (side.x > 0.0) { vec4 r = cliff(vGround.zy * rs, px.zy * rs, py.zy * rs, fine); rock += r.ra * side.x; rockTilt += vec3(0.0, r.z, r.y) * side.x; }
            if (side.y > 0.0) { vec4 r = cliff(vGround.xz * rs, px.xz * rs, py.xz * rs, fine); rock += r.ra * side.y; rockTilt += vec3(r.y, 0.0, r.z) * side.y; }
            if (side.z > 0.0) { vec4 r = cliff(vGround.xy * rs, px.xy * rs, py.xy * rs, fine); rock += r.ra * side.z; rockTilt += vec3(r.y, r.z, 0.0) * side.z; }
            // Слои осадочных пород видны только на камне.
            float level = vGround.y * 0.42 + cNoise(vGround.xz * 0.03) * 3.0;
            float band = cNoise(vec2(level, 3.7)) * 0.65 + cNoise(vec2(level * 3.1, 9.2)) * 0.35;
            layered = mix(vec3(0.62, 0.55, 0.52), vec3(1.42, 1.2, 1.02), smoothstep(0.25, 0.75, band));
          }

          vec4 weight = vSplat;
          vec4 rise = vec4(grass.a, soil.a, rock.y, sand.a);
          vec4 blend = weight * (0.3 + rise);
          float whiteBlend = white * (0.3 + snow.a);
          float top = max(max(max(blend.x, blend.y), max(blend.z, blend.w)), whiteBlend) * 0.72;
          blend = max(blend - top, 0.0);
          whiteBlend = max(whiteBlend - top, 0.0);
          float total = max(dot(blend, vec4(1.0)) + whiteBlend, 1e-4);
          blend /= total;
          whiteBlend /= total;

          float tone = dot(blend, vec4(grass.r / 0.6, soil.r / 0.62, rock.x / 0.62, sand.r / 0.8)) + whiteBlend * snow.r / 0.9;
          gHeight = dot(blend, rise) + whiteBlend * snow.a;
          gWild = blend.x;
          vec3 tilt = vec3(grass.y, 0.0, grass.z) * blend.x + vec3(soil.y, 0.0, soil.z) * blend.y + rockTilt * blend.z * 1.5
                    + vec3(sand.y, 0.0, sand.z) * blend.w + vec3(snow.y, 0.0, snow.z) * whiteBlend;
          float force = uRelief.x * mix(1.0, mix(0.4, 1.3, vSplat.z), 1.0 - close);

          diffuseColor.rgb *= mix(vec3(1.0), layered, uRelief.z * vSplat.z);

          // Те же полосы ветра, что и по траве: на дальних лугах сами травинки уже не видны.
          diffuseColor.rgb *= 1.0 + 0.4 * windShade(vGround.xz) * vSplat.x * smoothstep(20.0, 120.0, dist);
          float patchy = cNoise(vGround.xz * 0.9) * 0.5 + cNoise(vGround.xz * 0.21) * 0.5;
          diffuseColor.rgb *= mix(1.0, tone, 0.35 + 0.65 * min(uRelief.x, 1.0)) * (0.86 + 0.28 * patchy);
          // Щели между камнями и травинками получают меньше света неба.
          diffuseColor.rgb *= 1.0 - 0.3 * min(uRelief.x, 1.5) * (1.0 - smoothstep(0.12, 0.5, gHeight));
          normal = normalize(mat3(viewMatrix) * normalize(wn + tilt * force * 1.25));
        }`)
      .replace('#include <clearcoat_normal_fragment_begin>', /* glsl */ `#include <clearcoat_normal_fragment_begin>
        {
          // Лужи собираются в низинах фактуры на ровных местах.
          vec3 flatUp = viewMatrix[1].xyz;
          float low = 1.0 - smoothstep(0.3, 0.5, gHeight * 0.55 + cNoise(vGround.xz * 0.33) * 0.45);
          float pool = low * uWet * smoothstep(0.93, 0.985, dot(normalize(vNormal), flatUp)) * (1.0 - smoothstep(0.2, 0.6, uSeason.w));
          diffuseColor.rgb *= 1.0 - 0.45 * pool;
          roughnessFactor = mix(roughnessFactor, 0.06, pool);
          normal = normalize(mix(normal, flatUp, pool));
        }`);
  };
  m.customProgramCacheKey = () => 'terrain';
  return { material: m, uniforms };
}
