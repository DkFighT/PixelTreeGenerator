import { describe, expect, it } from 'vitest';
import { decodePng, encodePng } from '../src/core/png';
import { decodeRaw16, heightField, heightTo16, paintMap, toHeightmap } from '../src/forest/maps';
import { MAP_N } from '../src/forest/relief';
import { Terrain } from '../src/forest/terrain';
import { completeForest, DEFAULT_FOREST, packMap, unpackMap } from '../src/forest/types';

const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

function land(change: (s: typeof DEFAULT_FOREST) => void = () => {}, map: Uint16Array | null = null) {
  const settings = structuredClone(DEFAULT_FOREST);
  change(settings);
  const t = new Terrain();
  t.generate(settings, map);
  t.shape(null);
  t.paint(null);
  return t;
}

describe('карты ландшафта', () => {
  const t = land();
  const f = heightField(t, MAP_N, null);

  it('PNG на 16 бит читается обратно без потерь', async () => {
    const src = heightTo16(f);
    const back = (await decodePng(await bytes(await encodePng(MAP_N, MAP_N, 1, src))))!;
    expect([back.width, back.height, back.bits]).toEqual([MAP_N, MAP_N, 16]);
    let worst = 0;
    src.forEach((v, i) => (worst = Math.max(worst, Math.abs(back.data[i] * 65535 - v))));
    expect(worst).toBeLessThan(0.02);
  });
  it('выгруженная карта высот после загрузки даёт тот же рельеф', async () => {
    const png = await encodePng(MAP_N, MAP_N, 1, heightTo16(f));
    const map = toHeightmap((await decodePng(await bytes(png)))!);
    const relief = (f.max - f.min) / 2;
    const copy = land((s) => Object.assign(s.terrain, { kind: 'map', relief, peaks: 0 }), map);
    const shift = (f.max + f.min) / 2;
    let worst = 0;
    copy.heights(MAP_N, null).forEach((h, i) => (worst = Math.max(worst, Math.abs(h + shift - f.data[i]))));
    expect(worst).toBeLessThan(0.01);
  });
  it('RAW читается, а карта одного цвета отвергается', () => {
    const src = heightTo16(f);
    expect(Math.abs(decodeRaw16(new Uint8Array(src.buffer)).data[777] * 65535 - src[777])).toBeLessThan(0.02);
    expect(() => decodeRaw16(new Uint8Array(10))).toThrow(/квадратным/);
    expect(() => toHeightmap({ width: 4, height: 4, bits: 8, data: new Float32Array(16).fill(0.3) })).toThrow(/одного цвета/);
  });
  it('карта нормалей смотрит вверх и повторяет наклон рельефа', () => {
    const n = paintMap('normal', t, f);
    const [i, j] = [120, 90];
    const k = j * MAP_N + i;
    const slope = f.data[k + 1] - f.data[k - 1];
    expect(Math.sign(127.5 - n[k * 3])).toBe(Math.sign(slope));
    for (let a = 2; a < n.length; a += 3) if (n[a] <= 127) throw new Error('нормаль смотрит вниз');
  });
  it('доли покрытий и затенение лежат в пределах', () => {
    const splat = paintMap('splat', t, f);
    for (let k = 0; k < splat.length; k += 4) if (splat[k] + splat[k + 1] + splat[k + 2] + splat[k + 3] > 256) throw new Error('сумма больше единицы');
    const ao = paintMap('ao', t, f);
    expect(Math.max(...ao.slice(0, 3000))).toBeGreaterThan(150);
  });
  it('карта сохраняется в документе, испорченная отбрасывается', () => {
    const map = heightTo16(f);
    const text = packMap(map);
    expect(unpackMap(text)).toEqual(map);
    const settings = { terrain: { kind: 'map' } };
    expect(completeForest({ settings, heightmap: text }).settings.terrain.kind).toBe('map');
    const broken = completeForest({ settings, heightmap: 'нет' });
    expect([broken.heightmap, broken.settings.terrain.kind]).toEqual([null, 'hills']);
  });
});
