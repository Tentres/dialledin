// Generates every raster icon the product ships: the DialledIn mark — black
// concentric rings — on a white plate. Pure Node, no image dependencies.
//
// Two decisions worth knowing about before editing this file.
//
// Optical sizing. Each size is drawn at its own resolution rather than
// downsampled from one big master, and below 24px the mark drops from three
// rings to a ring plus a solid centre. Three ~1px strokes separated by ~1px
// gaps do not survive a 16px box — they average into a grey smudge. The
// simplified form reads as the same mark at a glance, which is the only thing
// a toolbar button has to do.
//
// The white plate. The mark itself has no background: inside the app it is
// drawn bare, in whatever colour the text is (see src/Logo.jsx). But an icon
// file is a fixed bitmap that has to sit on grounds nobody controls — Chrome's
// dark toolbar, a dark phone wallpaper — and black ink on no background simply
// disappears there. So the shipped icons get a plate and the UI does not.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const INK = [0x00, 0x00, 0x00];
const PLATE = [0xff, 0xff, 0xff];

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

// rgba(x, y) -> [r, g, b, a], each 0-255
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: truecolour with alpha
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const i = row + 1 + x * 4;
      const [r, g, b, a] = rgba(x, y);
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; raw[i + 3] = a;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// The mark's proportions, as fractions of the canvas, at full detail. These
// are the numbers src/Logo.jsx mirrors in SVG — the favicon, the installed app
// icon, the extension's toolbar button and the in-app wordmark are one mark,
// so if they change there, change them here too.
const STROKE = 0.062;
const RINGS = [0.405, 0.265, 0.125];

// Below 24px: one ring and a solid centre, with a heavier stroke to hold up.
const STROKE_SMALL = 0.082;
const RING_SMALL = 0.385;
const DOT_SMALL = 0.135;

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

// Coverage of the mark at (x,y), antialiased. `scale` shrinks the glyph about
// the centre without moving it, for fitting a maskable safe zone.
function glyphAlpha(x, y, size, scale) {
  const c = size / 2;
  const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
  // Scale the antialias ramp with the canvas: a fixed 1px ramp is most of the
  // stroke at 16px and invisible at 512.
  const aa = Math.max(1, size / 192);
  const simple = size < 24;

  const half = (size * (simple ? STROKE_SMALL : STROKE) * scale) / 2;
  const ring = (r) => clamp01((half + aa / 2 - Math.abs(d - size * r * scale)) / aa);

  if (simple) {
    const dot = clamp01((size * DOT_SMALL * scale + aa / 2 - d) / aa);
    return Math.max(ring(RING_SMALL), dot);
  }
  return RINGS.reduce((a, r) => Math.max(a, ring(r)), 0);
}

// Signed distance to a rounded square filling the canvas; negative inside.
function roundRectDist(x, y, size, radius) {
  const h = size / 2;
  const qx = Math.abs(x + 0.5 - h) - (h - radius);
  const qy = Math.abs(y + 0.5 - h) - (h - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

// `plate`: null for a bare transparent mark, or { radius, scale } for one on
// a white ground. `radius` is a fraction of the canvas; `scale` shrinks the
// mark so it clears the plate's edge (or a maskable safe zone).
function makeIcon(size, plate) {
  const aa = Math.max(1, size / 192);
  return png(size, (x, y) => {
    const ink = glyphAlpha(x, y, size, plate ? plate.scale : 1);
    if (!plate) return [INK[0], INK[1], INK[2], Math.round(ink * 255)];

    const bg = clamp01(0.5 - roundRectDist(x, y, size, size * plate.radius) / aa);
    // Composite ink over plate, then the whole thing over transparency.
    const a = Math.max(ink, bg);
    const rgb = [0, 1, 2].map((i) => {
      const under = PLATE[i] * bg;
      return Math.round((INK[i] * ink + under * (1 - ink)) / (a || 1));
    });
    return [...rgb, Math.round(a * 255)];
  });
}

function emit(dir, files, plate) {
  mkdirSync(new URL(dir, import.meta.url), { recursive: true });
  for (const [name, size] of files) {
    writeFileSync(new URL(dir + name, import.meta.url), makeIcon(size, plate));
    console.log(dir + name, size);
  }
}

// The web app, installed to a home screen. Declared "maskable", so the OS
// crops it to whatever shape it likes and only the central 80% circle is
// guaranteed visible — hence a square plate and a mark scaled to clear it.
// The platform supplies the corner rounding, so the file must not.
emit('../public/icons/', [
  ['icon-192.png', 192],
  ['icon-512.png', 512],
  ['apple-touch-icon.png', 180],
], { radius: 0, scale: 0.9 });

// The browser extension. 16 is the toolbar button, 128 is the Web Store
// listing; Chrome picks the rest for menus and the management page. Nothing
// masks these, so they carry their own corner radius.
emit('../extension/icons/', [
  ['icon-16.png', 16],
  ['icon-32.png', 32],
  ['icon-48.png', 48],
  ['icon-128.png', 128],
], { radius: 0.21, scale: 0.88 });
