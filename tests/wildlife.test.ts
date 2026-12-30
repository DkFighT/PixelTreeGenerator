import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { applyBiome, BIOMES } from '../src/forest/biomes';
import { plantForest } from '../src/forest/planting';
import { Terrain } from '../src/forest/terrain';
import { completeForest, DEFAULT_FOREST } from '../src/forest/types';
import { Wildlife } from '../src/forest/wildlife';
import { Meadow } from '../src/render/meadow';
import { PRESETS } from '../src/tree/params';

const still = new THREE.Vector2();
const away = new THREE.Vector3(0, 500, 0);

function world(biome?: string) {
  const d = completeForest({ settings: DEFAULT_FOREST, species: [{ key: 'preset:a', name: 'a', params: PRESETS[0], weight: 1, scale: 1 }] });
  if (biome) applyBiome(d, BIOMES.find((b) => b.id === biome)!);
  const t = new Terrain();
  t.generate(d.settings);
  t.advance(Infinity);
  t.shape(null);
  t.paint(null);
  const trees = plantForest(d, t);
  const life = new Wildlife();
  life.settle(d.settings, t, trees);
  return { d, t, trees, life };
}

describe('живность', () => {
  const { d, t, trees, life } = world();
  it('звери за пять минут не заходят в воду, а утки не выходят на берег', () => {
    expect(life.beasts.length).toBeGreaterThan(8);
    expect(life.ducks.length).toBeGreaterThan(0);
    const start = life.beasts.map((b) => [b.x, b.z]);
    for (let i = 0; i < 6000; i++) life.update(0.05, away, away, [], false, still);
    for (const b of life.beasts) expect(t.heightAt(b.x, b.z)).toBeGreaterThan(t.water!);
    for (const k of life.ducks) expect(t.heightAt(k.x, k.z)).toBeLessThan(t.water!);
    expect(life.beasts.filter((b, i) => Math.hypot(b.x - start[i][0], b.z - start[i][1]) > 2).length).toBeGreaterThan(life.beasts.length / 2);
  });
  it('зверь убегает от камеры', () => {
    const b = life.beasts.find((x) => life.walkable(x.x + 2, x.z))!;
    const eye = new THREE.Vector3(b.x + 3, t.heightAt(b.x, b.z) + 1, b.z);
    for (let i = 0; i < 60; i++) life.update(0.05, eye, eye, [], false, still);
    expect(Math.hypot(b.x - eye.x, b.z - eye.z)).toBeGreaterThan(9);
  });
  it('правка посадки не сбрасывает зверей, нулевые ползунки убирают всех', () => {
    const before = life.beasts[0];
    life.settle(d.settings, t, trees);
    expect(life.beasts[0]).toBe(before);
    life.settle({ ...d.settings, life: { birds: 0, animals: 0, insects: 0, clouds: 0 } }, t, trees);
    life.update(0.05, away, away, [[0, 0, 0]], false, still);
    expect(life.beasts.length + life.ducks.length + life.birds + life.count('butterfly')).toBe(0);
  });
  it('бабочки держатся у цветов днём, светлячки появляются ночью', () => {
    const w = world('basins');
    const flowers = Array.from({ length: 200 }, (_, i): [number, number, number] => [i % 20, 0, i / 20]);
    w.life.update(0.05, away, away, flowers, false, still);
    expect(w.life.count('butterfly')).toBeGreaterThan(10);
    expect(w.life.count('firefly')).toBe(0);
    w.life.update(0.05, away, new THREE.Vector3(), flowers, true, still);
    expect(w.life.count('butterfly') + w.life.birds).toBe(0);
    expect(w.life.count('firefly')).toBeGreaterThan(10);
  });
});

describe('дальняя трава', () => {
  it('вдали пучков меньше, а вокруг настоящей травы вырез', () => {
    const m = new Meadow(() => ({ y: 0, height: 0.4, color: [1, 1, 1] }));
    m.lay(160);
    m.advance(Infinity);
    m.update(new THREE.Vector3(0, 20, 0), 0.002, 0, 0, 0);
    const near = m.shown;
    m.update(new THREE.Vector3(0, 250, 0), 0.002, 0, 0, 0);
    expect(m.shown).toBeLessThan(near * 0.4);
    expect(m.shown).toBeGreaterThan(1000);
    m.update(new THREE.Vector3(0, 900, 0), 0.002, 0, 0, 0);
    expect(m.shown).toBe(0);
  });
  it('там, где травы нет, пучков нет', () => {
    const m = new Meadow(() => null);
    m.lay(160);
    m.advance(Infinity);
    m.update(new THREE.Vector3(), 0.002, 0, 0, 0);
    expect(m.shown).toBe(0);
  });
});
