// Generates the PWA icons: a Phosphor-style target glyph in the Nocturne
// accent on the app ground. Pure Node — no image dependencies.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const BG = [0x16, 0x18, 0x26];
const ACCENT = [0x91, 0x84, 0xd9];

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(size, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size * 3 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const i = row + 1 + x * 3;
      const [r, g, b] = rgb(x, y);
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// coverage of the target glyph at (x,y): two rings + a center dot, antialiased
function glyphAlpha(x, y, size) {
  const c = size / 2;
  const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
  const stroke = size * 0.055;
  const aa = 1; // 1px antialias ramp
  const ring = (r) => Math.max(0, Math.min(1, stroke / 2 + aa / 2 - Math.abs(d - r)) / aa);
  const dot = (r) => Math.max(0, Math.min(1, (r + aa / 2 - d) / aa));
  return Math.max(ring(size * 0.34), ring(size * 0.195), dot(size * 0.062));
}

function makeIcon(size) {
  return png(size, (x, y) => {
    const a = glyphAlpha(x, y, size);
    return [0, 1, 2].map((i) => Math.round(BG[i] + (ACCENT[i] - BG[i]) * a));
  });
}

mkdirSync(new URL('../public/icons/', import.meta.url), { recursive: true });
for (const [name, size] of [
  ['icon-192.png', 192],
  ['icon-512.png', 512],
  ['apple-touch-icon.png', 180],
]) {
  writeFileSync(new URL(`../public/icons/${name}`, import.meta.url), makeIcon(size));
  console.log(name, size);
}
