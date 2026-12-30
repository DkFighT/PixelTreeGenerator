export interface Palette { id: string; label: string; colors: string[] }

const hex = (s: string): string[] => s.split(' ').map((c) => `#${c}`);

export const PALETTES: Palette[] = [
  { id: 'none', label: 'Свои цвета', colors: [] },
  { id: 'forest', label: 'Лесная, 32', colors: hex('0f1413 1b2420 26332a 33442f 45592f 5d7135 7b8c3f 9ea84f c4c56b e6e0a0 2a1d18 432d22 5f4230 7f5b3f a37b54 c9a274 e8cfa3 1d2a38 2c4459 43677f 6592a5 94bcc4 c6dedb f4f5e6 5a2323 8f3626 c2562c e2893a f2bf5c a34d6c d98ba0 f5cfd2') },
  { id: 'endesga', label: 'Endesga 32', colors: hex('be4a2f d77643 ead4aa e4a672 b86f50 733e39 3e2731 a22633 e43b44 f77622 feae34 fee761 63c74d 3e8948 265c42 193c3e 124e89 0099db 2ce8f5 ffffff c0cbdc 8b9bb4 5a6988 3a4466 262b44 181425 ff0044 68386c b55088 f6757a e8b796 c28569') },
  { id: 'sweetie', label: 'Sweetie 16', colors: hex('1a1c2c 5d275d b13e53 ef7d57 ffcd75 a7f070 38b764 257179 29366f 3b5dc9 41a6f6 73eff7 f4f4f4 94b0c2 566c86 333c57') },
  { id: 'pico', label: 'PICO-8', colors: hex('000000 1d2b53 7e2553 008751 ab5236 5f574f c2c3c7 fff1e8 ff004d ffa300 ffec27 00e436 29adff 83769c ff77a8 ffccaa') },
  { id: 'gameboy', label: 'Game Boy', colors: hex('0f380f 306230 8bac0f 9bbc0f') },
];
