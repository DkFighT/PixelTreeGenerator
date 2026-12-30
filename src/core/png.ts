/** PNG без потерь на 8 или 16 бит: браузерный холст умеет только 8 и портит цвет под прозрачностью. */

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function through(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

const SIGN = [137, 80, 78, 71, 13, 10, 26, 10];
const COLOR_TYPE: Record<number, number> = { 1: 0, 3: 2, 4: 6 };

/** Каналов может быть 1, 3 или 4. Uint16Array даёт 16 бит на канал. */
export async function encodePng(width: number, height: number, channels: 1 | 3 | 4, data: Uint8Array | Uint16Array): Promise<Blob> {
  const deep = data instanceof Uint16Array;
  const row = width * channels * (deep ? 2 : 1);
  const step = channels * (deep ? 2 : 1);
  const raw = new Uint8Array(height * (row + 1));
  for (let y = 0; y < height; y++) {
    const at = y * (row + 1);
    // Фильтр Sub: соседние точки похожи, и разности сжимаются лучше.
    raw[at] = 1;
    for (let i = 0; i < width * channels; i++) {
      const v = data[y * width * channels + i];
      if (deep) {
        raw[at + 1 + i * 2] = v >> 8;
        raw[at + 2 + i * 2] = v & 255;
      } else raw[at + 1 + i] = v;
    }
    for (let i = row; i > step; i--) raw[at + i] = (raw[at + i] - raw[at + i - step]) & 255;
  }
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head[8] = deep ? 16 : 8;
  head[9] = COLOR_TYPE[channels];
  const parts: Uint8Array[] = [Uint8Array.from(SIGN)];
  const chunk = (name: string, body: Uint8Array) => {
    const c = new Uint8Array(body.length + 12);
    const v = new DataView(c.buffer);
    v.setUint32(0, body.length);
    for (let i = 0; i < 4; i++) c[4 + i] = name.charCodeAt(i);
    c.set(body, 8);
    v.setUint32(body.length + 8, crc(c.subarray(4, body.length + 8)));
    parts.push(c);
  };
  chunk('IHDR', head);
  chunk('IDAT', await through(raw, new CompressionStream('deflate')));
  chunk('IEND', new Uint8Array(0));
  return new Blob(parts as Uint8Array<ArrayBuffer>[], { type: 'image/png' });
}

export interface GrayImage { width: number; height: number; /** Яркость от 0 до 1. */ data: Float32Array; bits: number }

/** Читает обычные PNG с полной точностью. null, если вариант не поддерживается (палитра, чересстрочный). */
export async function decodePng(file: Uint8Array): Promise<GrayImage | null> {
  if (SIGN.some((b, i) => file[i] !== b)) return null;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const bits = file[24];
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[file[25]];
  if (!channels || (bits !== 8 && bits !== 16) || file[28] !== 0 || width * height > 64e6) return null;
  const body: Uint8Array<ArrayBuffer>[] = [];
  for (let at = 8; at + 12 <= file.length;) {
    const size = view.getUint32(at);
    if (String.fromCharCode(...file.subarray(at + 4, at + 8)) === 'IDAT') body.push(file.slice(at + 8, at + 8 + size) as Uint8Array<ArrayBuffer>);
    at += size + 12;
  }
  const raw = await through(new Uint8Array(await new Blob(body).arrayBuffer()), new DecompressionStream('deflate'));
  const bytes = bits / 8;
  const step = channels * bytes;
  const row = width * step;
  if (raw.length < height * (row + 1)) return null;
  const data = new Float32Array(width * height);
  let prev = new Uint8Array(row);
  let line = new Uint8Array(row);
  const max = bits === 16 ? 65535 : 255;
  for (let y = 0; y < height; y++) {
    const at = y * (row + 1);
    const filter = raw[at];
    for (let i = 0; i < row; i++) {
      const a = i >= step ? line[i - step] : 0;
      const b = prev[i];
      const c = i >= step ? prev[i - step] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = raw[at + 1 + i] + add;
    }
    for (let x = 0; x < width; x++) {
      const v = (n: number) => (bytes === 2 ? line[x * step + n * 2] * 256 + line[x * step + n * 2 + 1] : line[x * step + n]);
      data[y * width + x] = (channels > 2 ? v(0) * 0.2126 + v(1) * 0.7152 + v(2) * 0.0722 : v(0)) / max;
    }
    [prev, line] = [line, prev];
  }
  return { width, height, data, bits };
}
