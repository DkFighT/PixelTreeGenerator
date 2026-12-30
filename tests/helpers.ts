import type { MeshData } from '../src/tree/mesh';

export const finite = (m: MeshData): boolean =>
  [m.position, m.normal, m.uv, m.color, m.wind, m.flutter].every((a) => a.every(Number.isFinite));
