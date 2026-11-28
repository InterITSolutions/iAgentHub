// Draws build/icon.png (1024x1024): three rounded bars in the status colors on a dark rounded tile.
import fs from 'node:fs';
import zlib from 'node:zlib';

const S = 1024;
const px = new Float32Array(S * S * 4);

function roundRectDist(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - (hw - r);
  const qy = Math.abs(y - cy) - (hh - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function paint(shape, color, alpha = 1) {
  const [r, g, b] = color;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const d = shape(x + 0.5, y + 0.5);
      const cov = Math.min(1, Math.max(0, 0.5 - d)) * alpha;
      if (cov <= 0) continue;
      const i = (y * S + x) * 4;
      const a0 = px[i + 3];
      const a = cov + a0 * (1 - cov);
      for (const [k, v] of [[0, r], [1, g], [2, b]]) px[i + k] = (v * cov + px[i + k] * a0 * (1 - cov)) / (a || 1);
      px[i + 3] = a;
    }
  }
}

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

// Tile (macOS-style inset so it sits well in the Dock)
paint((x, y) => roundRectDist(x, y, 512, 512, 412, 412, 92), hex('#15161a'));
paint((x, y) => Math.max(roundRectDist(x, y, 512, 512, 412, 412, 92), -roundRectDist(x, y, 512, 512, 404, 404, 86)), hex('#2a2c31'));

const bars = [
  { y: 352, w: 520, c: '#56c2e6' },
  { y: 512, w: 380, c: '#f4b740' },
  { y: 672, w: 450, c: '#74d39a' },
];
for (const b of bars) {
  const left = 252;
  paint((x, y) => roundRectDist(x, y, left + b.w / 2, b.y, b.w / 2, 44, 44), hex(b.c));
}

// Encode PNG
const raw = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    const o = y * (S * 4 + 1) + 1 + x * 4;
    raw[o] = Math.round(px[i]);
    raw[o + 1] = Math.round(px[i + 1]);
    raw[o + 2] = Math.round(px[i + 2]);
    raw[o + 3] = Math.round(px[i + 3] * 255);
  }
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
fs.mkdirSync('build', { recursive: true });
fs.writeFileSync('build/icon.png', png);
console.log('build/icon.png', png.length, 'bytes');
