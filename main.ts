// Original procedural cute puppy portrait — pure Node stdlib, deterministic.
// Draws a 1024x1024 PNG to /output/entry.png with a tiny software rasterizer.
import * as fs from "node:fs";
import * as zlib from "node:zlib";

const W = 1024;
const H = 1024;
const img = new Uint8ClampedArray(W * H * 3);

// Fixed-seed PRNG (mulberry32) — deterministic, no Math.random / clock.
let seed = 0x9e3779b9;
function rnd(): number {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

type Col = [number, number, number];
function lerp(a: number, b: number, t: number): number { return a + (b - a) * t; }
function mix(c1: Col, c2: Col, t: number): Col {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
}
function clamp01(v: number): number { return v < 0 ? 0 : v > 1 ? 1 : v; }
function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}
function blend(x: number, y: number, c: Col, a: number): void {
  if (x < 0 || x >= W || y < 0 || y >= H || a <= 0) return;
  if (a > 1) a = 1;
  const i = (y * W + x) * 3;
  img[i] = img[i] * (1 - a) + c[0] * a;
  img[i + 1] = img[i + 1] * (1 - a) + c[1] * a;
  img[i + 2] = img[i + 2] * (1 - a) + c[2] * a;
}
function setPx(x: number, y: number, c: Col): void {
  const i = (y * W + x) * 3;
  img[i] = c[0]; img[i + 1] = c[1]; img[i + 2] = c[2];
}

// Rotated filled ellipse with soft edge; optional vertical gradient.
function ellipse(cx: number, cy: number, rx: number, ry: number, rot: number,
  cTop: Col, cBot: Col | null, alpha: number, soft: number): void {
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const ext = Math.max(rx, ry) + 4;
  const x0 = Math.max(0, Math.floor(cx - ext)), x1 = Math.min(W - 1, Math.ceil(cx + ext));
  const y0 = Math.max(0, Math.floor(cy - ext)), y1 = Math.min(H - 1, Math.ceil(cy + ext));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx, dy = y - cy;
      const lx = dx * cos + dy * sin;
      const ly = -dx * sin + dy * cos;
      const d = Math.sqrt((lx / rx) * (lx / rx) + (ly / ry) * (ly / ry));
      const a = alpha * (1 - smoothstep(1 - soft, 1, d));
      if (a <= 0.003) continue;
      const c = cBot ? mix(cTop, cBot, clamp01(ly / ry * 0.5 + 0.5)) : cTop;
      blend(x, y, c, a);
    }
  }
}
function circle(cx: number, cy: number, r: number, c: Col, alpha: number, soft: number): void {
  ellipse(cx, cy, r, r, 0, c, null, alpha, soft);
}
// Thick round-capped line segment.
function strokeLine(x1: number, y1: number, x2: number, y2: number, wdt: number, c: Col, alpha: number): void {
  const r = wdt / 2;
  const x0 = Math.max(0, Math.floor(Math.min(x1, x2) - r - 2)), x1b = Math.min(W - 1, Math.ceil(Math.max(x1, x2) + r + 2));
  const y0 = Math.max(0, Math.floor(Math.min(y1, y2) - r - 2)), y1b = Math.min(H - 1, Math.ceil(Math.max(y1, y2) + r + 2));
  const vx = x2 - x1, vy = y2 - y1;
  const len2 = vx * vx + vy * vy || 1;
  for (let y = y0; y <= y1b; y++) {
    for (let x = x0; x <= x1b; x++) {
      let t = ((x - x1) * vx + (y - y1) * vy) / len2;
      t = clamp01(t);
      const px = x1 + vx * t, py = y1 + vy * t;
      const d = Math.hypot(x - px, y - py);
      const a = alpha * (1 - smoothstep(r - 1.2, r, d));
      if (a > 0.003) blend(x, y, c, a);
    }
  }
}
// Quadratic bezier stroke, sampled.
function strokeQuad(p0: [number, number], p1: [number, number], p2: [number, number], wdt: number, c: Col, alpha: number): void {
  let prev: [number, number] = p0;
  for (let i = 1; i <= 40; i++) {
    const t = i / 40, u = 1 - t;
    const x = u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0];
    const y = u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1];
    strokeLine(prev[0], prev[1], x, y, wdt, c, alpha);
    prev = [x, y];
  }
}
// Arc along an ellipse perimeter (for rim light / eyelids).
function strokeArc(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, wdt: number, c: Col, alpha: number): void {
  let prev: [number, number] | null = null;
  const steps = 60;
  for (let i = 0; i <= steps; i++) {
    const a = lerp(a0, a1, i / steps);
    const p: [number, number] = [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry];
    if (prev) strokeLine(prev[0], prev[1], p[0], p[1], wdt, c, alpha);
    prev = p;
  }
}

// ---------- Background: warm golden radial glow + bokeh + vignette ----------
const bgCenter: Col = [255, 232, 168];
const bgMid: Col = [250, 199, 120];
const bgEdge: Col = [232, 145, 84];
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const d = Math.hypot(x - 512, y - 430) / 760;
    const c = d < 0.5 ? mix(bgCenter, bgMid, d * 2) : mix(bgMid, bgEdge, clamp01((d - 0.5) * 2));
    setPx(x, y, c);
  }
}
// Soft bokeh circles (seeded, behind the dog).
for (let i = 0; i < 28; i++) {
  const bx = rnd() * W, by = rnd() * H * 0.85;
  const br = 18 + rnd() * 78;
  const warm: Col = rnd() > 0.5 ? [255, 244, 200] : [255, 214, 150];
  circle(bx, by, br, warm, 0.05 + rnd() * 0.1, 0.85);
}
// Gentle floor glow under the puppy.
ellipse(512, 965, 430, 110, 0, [214, 120, 70], null, 0.35, 0.9);

// ---------- Puppy ----------
// Head is tilted: right side a touch higher than the left.
const hx = 512, hy = 548;

// Floppy ears (darker golden-brown), hanging either side of the head.
ellipse(178, 470, 118, 250, 0.22, [196, 128, 66], [154, 92, 44], 1, 0.06);
ellipse(850, 445, 118, 242, -0.24, [202, 134, 70], [160, 97, 47], 1, 0.06);
// Inner ear shading.
ellipse(196, 500, 66, 170, 0.22, [222, 158, 92], [186, 116, 60], 0.85, 0.25);
ellipse(832, 475, 66, 165, -0.24, [226, 164, 96], [190, 121, 63], 0.85, 0.25);

// Head base with soft top-light to chin shading.
ellipse(hx, hy, 372, 348, 0, [243, 196, 124], [214, 150, 84], 1, 0.035);
// Forehead light.
ellipse(hx - 40, hy - 150, 250, 165, -0.08, [250, 214, 148], null, 0.55, 0.8);
// Cheek fluff, slightly lighter and wider low on the face.
ellipse(hx - 235, hy + 120, 150, 130, 0.3, [246, 205, 138], null, 0.7, 0.7);
ellipse(hx + 235, hy + 105, 150, 130, -0.3, [246, 205, 138], null, 0.7, 0.7);
// Soft shadow under the chin.
ellipse(hx, hy + 292, 250, 78, 0, [176, 112, 58], null, 0.5, 0.85);
// Warm rim light along the right edge of the head.
strokeArc(hx, hy, 366, 342, -1.15, 0.75, 10, [255, 226, 160], 0.32);
strokeArc(hx, hy, 360, 336, -1.0, 0.6, 5, [255, 240, 196], 0.42);

// Top tuft: a few sweeping strokes.
strokeQuad([430, 225], [470, 150], [545, 168], 20, [238, 183, 106], 0.9);
strokeQuad([480, 215], [545, 140], [615, 185], 17, [243, 193, 116], 0.9);
strokeQuad([395, 240], [410, 165], [475, 165], 15, [232, 174, 98], 0.85);

// Fur texture: short seeded strokes inside head + ears, flowing downward/outward.
function fur(cx: number, cy: number, rx: number, ry: number, count: number, light: Col, dark: Col): void {
  for (let i = 0; i < count; i++) {
    const a = rnd() * Math.PI * 2;
    const rr = Math.sqrt(rnd()) * 0.92;
    const x = cx + Math.cos(a) * rx * rr;
    const y = cy + Math.sin(a) * ry * rr;
    const ang = Math.PI / 2 + (x - cx) / rx * 0.55 + (rnd() - 0.5) * 0.5;
    const len = 10 + rnd() * 16;
    const c = rnd() > 0.5 ? light : dark;
    strokeLine(x, y, x + Math.cos(ang) * len, y + Math.sin(ang) * len, 2.4, c, 0.16);
  }
}
fur(hx, hy, 360, 335, 1500, [252, 222, 158], [206, 144, 78]);
fur(178, 470, 105, 235, 320, [224, 160, 94], [146, 86, 40]);
fur(850, 445, 105, 228, 320, [228, 166, 98], [152, 91, 43]);

// Eyebrow spots (soft, light) above the eyes.
ellipse(378, 428, 72, 30, -0.18, [252, 224, 164], null, 0.65, 0.8);
ellipse(648, 412, 72, 30, 0.14, [252, 224, 164], null, 0.65, 0.8);

// Blush on the cheeks.
circle(300, 632, 62, [244, 150, 128], 0.28, 0.9);
circle(728, 616, 62, [244, 150, 128], 0.28, 0.9);

// Muzzle: cream, centred low on the face.
ellipse(512, 682, 205, 142, 0, [253, 234, 196], [243, 214, 162], 1, 0.12);
ellipse(512, 650, 150, 92, 0, [255, 242, 210], null, 0.7, 0.8);

// Eyes: big, glossy, with catchlights. Left eye slightly lower (head tilt).
function eye(cx: number, cy: number): void {
  // Eyelid shadow above.
  strokeArc(cx, cy - 6, 66, 58, Math.PI * 1.08, Math.PI * 1.92, 10, [168, 104, 52], 0.8);
  // Eyeball / iris / pupil.
  ellipse(cx, cy, 62, 66, 0, [74, 44, 26], [38, 22, 13], 1, 0.08);
  ellipse(cx, cy + 4, 46, 50, 0, [110, 66, 34], [58, 34, 18], 1, 0.15);
  circle(cx, cy + 6, 27, [16, 10, 7], 1, 0.2);
  // Catchlights: one big, one small.
  circle(cx - 16, cy - 18, 13, [255, 255, 252], 0.98, 0.35);
  circle(cx + 14, cy + 16, 6, [255, 246, 225], 0.85, 0.4);
  // Lower eyelid glint.
  strokeArc(cx, cy + 2, 58, 60, Math.PI * 0.15, Math.PI * 0.85, 5, [255, 220, 170], 0.5);
}
eye(382, 505);
eye(646, 490);

// Nose: rounded, dark, with a soft highlight.
ellipse(512, 638, 58, 42, 0, [52, 36, 30], [28, 19, 16], 1, 0.1);
ellipse(512, 652, 34, 20, 0, [38, 26, 22], null, 0.9, 0.4);
ellipse(492, 622, 20, 11, -0.4, [150, 120, 105], null, 0.75, 0.7);
// Nostrils.
circle(492, 644, 7, [12, 8, 6], 0.9, 0.4);
circle(532, 644, 7, [12, 8, 6], 0.9, 0.4);

// Happy open mouth with a small pink tongue.
strokeLine(512, 676, 512, 700, 7, [120, 72, 44], 0.9); // philtrum
// Mouth cavity.
ellipse(512, 730, 78, 52, 0, [94, 42, 36], [64, 26, 24], 1, 0.15);
// Tongue, rounded and slightly to one side, with a centre groove.
ellipse(528, 758, 42, 40, 0.15, [248, 148, 158], [238, 116, 132], 1, 0.12);
strokeLine(530, 730, 536, 782, 5, [214, 92, 110], 0.7);
// Smile creases at the corners.
strokeQuad([436, 716], [420, 700], [414, 682], 7, [140, 86, 50], 0.85);
strokeQuad([588, 716], [604, 700], [610, 682], 7, [140, 86, 50], 0.85);
// Little tooth glint at the top of the mouth.
ellipse(486, 702, 16, 10, 0, [255, 252, 244], null, 0.95, 0.3);

// A small teal collar band hugging the chin, with a gold heart tag hanging
// from it — one quiet, original detail that gives the portrait its story.
strokeArc(hx, hy, 338, 316, Math.PI * 0.2, Math.PI * 0.8, 54, [32, 126, 134], 0.98);
strokeArc(hx, hy, 338, 316, Math.PI * 0.2, Math.PI * 0.8, 54, [24, 104, 112], 0.35);
strokeArc(hx, hy, 348, 326, Math.PI * 0.24, Math.PI * 0.76, 6, [150, 226, 226], 0.6);
// Heart tag: two lobes + a point, gold with a bright glint, hanging below the chin.
circle(497, 892, 17, [250, 198, 74], 1, 0.15);
circle(527, 892, 17, [250, 198, 74], 1, 0.15);
for (let i = 0; i <= 20; i++) {
  const t = i / 20;
  const y = 894 + t * 34;
  const half = 30 * (1 - t);
  strokeLine(512 - half, y, 512 + half, y, 5, [250, 198, 74], 0.95);
}
circle(502, 886, 6, [255, 244, 190], 0.9, 0.4);

// Vignette to keep the focus on the face.
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const d = Math.hypot(x - 512, y - 500) / 740;
    const v = smoothstep(0.72, 1.15, d) * 0.22;
    if (v > 0.002) blend(x, y, [120, 62, 30], v);
  }
}

// ---------- PNG encoder (CRC32 + zlib deflate, filter 0 per row) ----------
const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
const raw = Buffer.alloc(H * (1 + W * 3));
for (let y = 0; y < H; y++) {
  raw[y * (1 + W * 3)] = 0;
  Buffer.from(img.buffer, y * W * 3, W * 3).copy(raw, y * (1 + W * 3) + 1);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
fs.mkdirSync("/output", { recursive: true });
fs.writeFileSync("/output/entry.png", png);
console.log("wrote /output/entry.png bytes=" + png.length + " size=" + W + "x" + H);
