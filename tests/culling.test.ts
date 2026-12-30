import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CulledBatch, Horizon, inShadowMap, shadowSeen, View } from '../src/render/culling';

function look(from: [number, number, number], to: [number, number, number], aspect = 1.6): { view: View; camera: THREE.PerspectiveCamera } {
  const camera = new THREE.PerspectiveCamera(40, aspect, 0.1, 1000);
  camera.position.set(...from);
  camera.lookAt(...to);
  const view = new View();
  view.set(camera);
  return { view, camera };
}

describe('отсечение невидимого', () => {
  it('не теряет ничего из того, что видит камера', () => {
    const { view, camera } = look([3, 12, 40], [-5, 2, 0]);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    let inside = 0;
    let culled = 0;
    for (let i = 0; i < 4000; i++) {
      const s = new THREE.Sphere(new THREE.Vector3(((i * 37) % 400) - 200, (i * 13) % 40, ((i * 91) % 400) - 200), 1 + (i % 7));
      const seen = view.sphere(s.center.x, s.center.y, s.center.z, s.radius);
      const points = [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map((p) => new THREE.Vector3(...p).multiplyScalar(s.radius).add(s.center));
      if (points.some((p) => frustum.containsPoint(p))) {
        inside++;
        expect(seen).toBe(true);
      }
      if (!seen) culled++;
    }
    expect(inside).toBeGreaterThan(200);
    expect(culled).toBeGreaterThan(2000);
  });

  it('прячет то, что за спиной, и всё показывает в режиме off', () => {
    const { view } = look([0, 5, 0], [0, 5, -10]);
    expect(view.sphere(0, 5, -20, 1)).toBe(true);
    expect(view.sphere(0, 5, 20, 1)).toBe(false);
    view.off = true;
    expect(view.sphere(0, 5, 20, 1)).toBe(true);
  });

  it('помнит о тени дерева, которое стоит за спиной', () => {
    const { view } = look([0, 5, 0], [0, 0, -20]);
    const behind = new THREE.Vector3(0, 0.3, 1).normalize();
    expect(view.sphere(0, 6, 14, 5)).toBe(false);
    expect(shadowSeen(view, behind, 0, 6, 14, 5)).toBe(true);
    expect(shadowSeen(view, behind.clone().setZ(-behind.z), 0, 6, 14, 5)).toBe(false);
  });

  it('при низком солнце карта теней вытянута вдоль лучей', () => {
    const sun = new THREE.Vector3(1, 0.2, 0).normalize();
    const c = new THREE.Vector3();
    expect(inShadowMap(sun, c, 40, 150, 5, 0, 5)).toBe(true);
    expect(inShadowMap(sun, c, 40, 0, 5, 150, 5)).toBe(false);
  });

  it('за холмом видно только то, что выше него', () => {
    const line = new Horizon();
    const ridge = (x: number) => (x > 90 && x < 130 ? 60 : 0);
    expect(line.update(new THREE.Vector3(0, 2, 0), ridge)).toBe(true);
    expect(line.update(new THREE.Vector3(0.2, 2, 0), ridge)).toBe(false);
    expect(line.hides(300, 20, 0, 5)).toBe(true);
    expect(line.hides(300, 250, 0, 5)).toBe(false);
    expect(line.hides(60, 10, 0, 5)).toBe(false);
    expect(line.hides(-300, 20, 0, 5)).toBe(false);
    line.reset();
    expect(line.update(new THREE.Vector3(0.2, 2, 0), () => 0)).toBe(true);
    expect(line.hides(300, 20, 0, 5)).toBe(false);
  });

  it('отдаёт видеокарте только видимые квадраты, а посаженное не теряет', () => {
    const mesh = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.Material(), 500);
    const batch = new CulledBatch(mesh, 500, 10, 1);
    const spots = Array.from({ length: 400 }, (_, i) => [((i % 20) - 10) * 5, (Math.floor(i / 20) - 10) * 5]);
    for (const [x, z] of spots) batch.put(new THREE.Matrix4().makeTranslation(x, 0, z).elements, [1, 1, 1]);
    batch.seal();
    const { view } = look([0, 3, 0], [0, 2, -10]);
    batch.cull(view);
    const drawn = new Set(Array.from({ length: mesh.count }, (_, i) => `${mesh.instanceMatrix.array[i * 16 + 12]},${mesh.instanceMatrix.array[i * 16 + 14]}`));
    for (const [x, z] of spots) if (view.sphere(x, 0, z, 0)) expect(drawn.has(`${x},${z}`)).toBe(true);
    expect(mesh.count).toBeLessThan(200);
    expect(batch.total).toBe(400);
    view.off = true;
    batch.cull(view);
    expect(mesh.count).toBe(400);
  });

  it('далёкие квадраты рисует упрощённой формой и никого не теряет', () => {
    const mesh = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.Material(), 200);
    const batch = new CulledBatch(mesh, 200, 10, 1, new THREE.BufferGeometry(), 30);
    for (let i = 0; i < 100; i++) batch.put(new THREE.Matrix4().makeTranslation(0, 0, -i).elements, [1, 1, 1]);
    batch.seal();
    const { view } = look([0, 1, 5], [0, 1, -10]);
    view.off = true;
    batch.cull(view);
    const far = batch.far!;
    const depths = (m: THREE.InstancedMesh) => Array.from({ length: m.count }, (_, i) => -m.instanceMatrix.array[i * 16 + 14]);
    expect(mesh.count + far.count).toBe(100);
    expect(far.count).toBeGreaterThan(40);
    expect(Math.min(...depths(far))).toBeGreaterThan(25);
    expect(Math.max(...depths(mesh))).toBeLessThan(45);
  });
});
