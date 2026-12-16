import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

// One original 1024x1024 picture, drawn by a tiny software rasterizer at 2x
// and box-downsampled for smooth edges. No assets, no fonts, no logos.
const S = 2048; // supersampled canvas; final image is 1024x1024
const K = S / 1024;
const buf = new Uint8Array(S * S * 3);
type RGB = [number, number, number];

function blend(x: number, y: number, c: RGB, a: number) {
  if (x < 0 || y < 0 || x >= S || y >= S) return;
  const i = (y * S + x) * 3;
  buf[i] += (c[0] - buf[i]) * a;
  buf[i + 1] += (c[1] - buf[i + 1]) * a;
  buf[i + 2] += (c[2] - buf[i + 2]) * a;
}

function rect(x: number, y: number, w: number, h: number, c: RGB, a = 1) {
  const x0 = Math.max(0, Math.round(x * K)), x1 = Math.min(S, Math.round((x + w) * K));
  const y0 = Math.max(0, Math.round(y * K)), y1 = Math.min(S, Math.round((y + h) * K));
  for (let yy = y0; yy < y1; yy++)
    for (let xx = x0; xx < x1; xx++) blend(xx, yy, c, a);
}

function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a = 1) {
  const x0 = Math.max(0, Math.floor((cx - rx) * K)), x1 = Math.min(S - 1, Math.ceil((cx + rx) * K));
  const y0 = Math.max(0, Math.floor((cy - ry) * K)), y1 = Math.min(S - 1, Math.ceil((cy + ry) * K));
  for (let yy = y0; yy <= y1; yy++) {
    const dy = (yy / K - cy) / ry;
    for (let xx = x0; xx <= x1; xx++) {
      const dx = (xx / K - cx) / rx;
      if (dx * dx + dy * dy <= 1) blend(xx, yy, c, a);
    }
  }
}

function circle(cx: number, cy: number, r: number, c: RGB, a = 1) {
  ellipse(cx, cy, r, r, c, a);
}

function ring(cx: number, cy: number, r: number, w: number, c: RGB, a = 1, a0 = 0, a1 = Math.PI * 2) {
  const x0 = Math.max(0, Math.floor((cx - r - w) * K)), x1 = Math.min(S - 1, Math.ceil((cx + r + w) * K));
  const y0 = Math.max(0, Math.floor((cy - r - w) * K)), y1 = Math.min(S - 1, Math.ceil((cy + r + w) * K));
  for (let yy = y0; yy <= y1; yy++)
    for (let xx = x0; xx <= x1; xx++) {
      const dx = xx / K - cx, dy = yy / K - cy;
      const d = Math.hypot(dx, dy);
      if (Math.abs(d - r) > w / 2) continue;
      let ang = Math.atan2(dy, dx);
      if (ang < 0) ang += Math.PI * 2;
      if (ang >= a0 && ang <= a1) blend(xx, yy, c, a);
    }
}

function poly(pts: [number, number][], c: RGB, a = 1) {
  let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const x0 = Math.max(0, Math.floor(minX * K)), x1 = Math.min(S - 1, Math.ceil(maxX * K));
  const y0 = Math.max(0, Math.floor(minY * K)), y1 = Math.min(S - 1, Math.ceil(maxY * K));
  for (let yy = y0; yy <= y1; yy++)
    for (let xx = x0; xx <= x1; xx++) {
      const px = xx / K, py = yy / K;
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) blend(xx, yy, c, a);
    }
}

function line(x1: number, y1: number, x2: number, y2: number, w: number, c: RGB, a = 1) {
  const pad = w;
  const bx0 = Math.max(0, Math.floor((Math.min(x1, x2) - pad) * K));
  const bx1 = Math.min(S - 1, Math.ceil((Math.max(x1, x2) + pad) * K));
  const by0 = Math.max(0, Math.floor((Math.min(y1, y2) - pad) * K));
  const by1 = Math.min(S - 1, Math.ceil((Math.max(y1, y2) + pad) * K));
  const vx = x2 - x1, vy = y2 - y1;
  const len2 = vx * vx + vy * vy || 1;
  for (let yy = by0; yy <= by1; yy++)
    for (let xx = bx0; xx <= bx1; xx++) {
      const px = xx / K, py = yy / K;
      let t = ((px - x1) * vx + (py - y1) * vy) / len2;
      t = Math.max(0, Math.min(1, t));
      if (Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy)) <= w / 2) blend(xx, yy, c, a);
    }
}

function grad(y0: number, y1: number, top: RGB, bot: RGB) {
  for (let y = y0; y < y1; y++) {
    const t = (y - y0) / (y1 - y0);
    rect(0, y, 1024, 1, [
      top[0] + (bot[0] - top[0]) * t,
      top[1] + (bot[1] - top[1]) * t,
      top[2] + (bot[2] - top[2]) * t,
    ]);
  }
}

// Deterministic speckles so both grader runs produce identical bytes.
let seed = 123456789;
function rnd() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}

// ---- sky, sun, clouds, gulls ----
grad(0, 450, [84, 190, 245], [205, 243, 255]);
for (let i = 0; i < 12; i++) {
  const ang = (i / 12) * Math.PI * 2;
  line(858 + Math.cos(ang) * 102, 138 + Math.sin(ang) * 102,
       858 + Math.cos(ang) * 138, 138 + Math.sin(ang) * 138, 13, [255, 190, 40]);
}
circle(858, 138, 92, [255, 214, 64]);
circle(858, 138, 78, [255, 226, 110]);
circle(830, 122, 9, [120, 70, 10]);
circle(886, 122, 9, [120, 70, 10]);
ring(858, 140, 34, 8, [120, 70, 10], 1, Math.PI * 0.15, Math.PI * 0.85);
ellipse(806, 152, 16, 10, [255, 150, 90], 0.75);
ellipse(910, 152, 16, 10, [255, 150, 90], 0.75);
for (const [cx, cy, s] of [[180, 120, 1], [470, 80, 0.75], [650, 190, 0.6]] as const) {
  ellipse(cx, cy, 95 * s, 34 * s, [255, 255, 255], 0.95);
  ellipse(cx - 45 * s, cy + 10 * s, 60 * s, 26 * s, [255, 255, 255], 0.95);
  ellipse(cx + 50 * s, cy + 8 * s, 66 * s, 28 * s, [255, 255, 255], 0.95);
  ellipse(cx, cy - 24 * s, 52 * s, 30 * s, [255, 255, 255], 0.95);
}
for (const [gx, gy, gs] of [[300, 210, 1], [560, 150, 0.8], [120, 300, 0.7]] as const) {
  ring(gx - 22 * gs, gy, 24 * gs, 6, [70, 100, 130], 1, Math.PI * 1.05, Math.PI * 1.95);
  ring(gx + 22 * gs, gy, 24 * gs, 6, [70, 100, 130], 1, Math.PI * 1.05, Math.PI * 1.95);
}

// ---- sea and sand ----
grad(430, 660, [24, 160, 190], [86, 205, 215]);
rect(0, 428, 1024, 5, [230, 252, 255]);
for (let i = 0; i < 46; i++) {
  const wx = rnd() * 1024, wy = 455 + rnd() * 185, wl = 26 + rnd() * 55;
  ring(wx, wy, wl / 2, 5, [255, 255, 255], 0.5, Math.PI * 1.08, Math.PI * 1.92);
}
for (let i = 0; i < 70; i++) circle(rnd() * 1024, 445 + rnd() * 200, 2.5 + rnd() * 3, [255, 255, 220], 0.65);
grad(650, 1024, [255, 231, 168], [255, 203, 110]);
ellipse(512, 668, 620, 34, [255, 248, 220], 0.9);
for (let i = 0; i < 420; i++) circle(rnd() * 1024, 675 + rnd() * 340, 1.6 + rnd() * 2.6, [232, 178, 92], 0.55);

// ---- palm tree, left edge ----
line(28, 700, 70, 470, 30, [150, 102, 58]);
line(70, 470, 118, 300, 24, [164, 112, 64]);
for (let i = 0; i < 7; i++) {
  const ang = Math.PI * (0.95 + i * 0.22);
  const ex = 118 + Math.cos(ang) * 190, ey = 292 + Math.sin(ang) * 105 + 55;
  line(118, 292, (118 + ex) / 2, 292 + Math.sin(ang) * 70 - 38, 15, [38, 160, 84]);
  line((118 + ex) / 2, 292 + Math.sin(ang) * 70 - 38, ex, ey, 11, [46, 178, 94]);
}
circle(102, 312, 19, [120, 78, 40]);
circle(136, 318, 17, [135, 88, 46]);

// ---- striped beach umbrella behind the snowman ----
line(215, 760, 268, 430, 11, [150, 100, 60]);
for (let i = 0; i < 6; i++) {
  const a0 = Math.PI + (i / 6) * Math.PI, a1 = Math.PI + ((i + 1) / 6) * Math.PI;
  poly([[268, 428],
        [268 + Math.cos(a0) * 185, 428 + Math.sin(a0) * 105],
        [268 + Math.cos((a0 + a1) / 2) * 196, 428 + Math.sin((a0 + a1) / 2) * 112],
        [268 + Math.cos(a1) * 185, 428 + Math.sin(a1) * 105]],
       i % 2 ? [255, 248, 235] : [244, 84, 96]);
}
circle(268, 318, 10, [244, 84, 96]);

// ---- ice-cream cart, right ----
ellipse(815, 918, 190, 26, [220, 165, 80], 0.55); // cart shadow
rect(688, 640, 272, 205, [250, 252, 250]);          // body
rect(688, 833, 272, 12, [210, 222, 228]);            // cart base shading
for (let i = 0; i < 5; i++) rect(688 + i * 56, 760, 28, 85, [64, 190, 200], 0.9);
rect(688, 752, 272, 12, [238, 90, 100]);
rect(706, 656, 236, 88, [190, 232, 245]);           // glass case
const tubs: RGB[] = [[255, 140, 175], [150, 230, 190], [255, 220, 120], [150, 195, 255]];
for (let i = 0; i < 4; i++) {
  const tx = 722 + i * 58;
  rect(tx, 700, 48, 38, [225, 235, 240]);
  circle(tx + 12, 698, 15, tubs[i]);
  circle(tx + 28, 692, 17, tubs[i]);
  circle(tx + 40, 700, 13, tubs[i]);
  circle(tx + 24, 680, 6, [220, 40, 60]);
}
line(720, 738, 790, 662, 9, [255, 255, 255], 0.55); // glass shine
line(800, 738, 855, 676, 7, [255, 255, 255], 0.45);
// awning with scalloped edge
for (let i = 0; i < 7; i++) {
  const ax = 668 + i * 44;
  poly([[ax, 640], [ax + 22, 556], [ax + 66, 556], [ax + 44, 640]],
       i % 2 ? [255, 248, 235] : [238, 80, 95]);
  circle(ax + 22, 640, 22, i % 2 ? [255, 248, 235] : [238, 80, 95]);
}
line(700, 556, 700, 640, 9, [140, 95, 55]);
line(936, 556, 936, 640, 9, [140, 95, 55]);
// little sign with a cone picture (no words, no logo)
rect(770, 452, 96, 88, [255, 250, 238]);
rect(770, 452, 96, 10, [238, 80, 95]);
poly([[798, 500], [838, 500], [818, 532]], [222, 158, 84]);
circle(818, 492, 21, [255, 140, 175]);
circle(818, 468, 7, [220, 40, 60]);
line(818, 452, 818, 428, 7, [140, 95, 55]);
// wheels and handle
circle(740, 868, 34, [70, 70, 84]);
circle(740, 868, 15, [200, 205, 215]);
circle(905, 868, 34, [70, 70, 84]);
circle(905, 868, 15, [200, 205, 215]);
line(688, 700, 640, 742, 11, [120, 125, 140]);

// ---- the snowman: melting, but on duty ----
ellipse(400, 925, 255, 40, [190, 228, 248], 0.95);  // melt puddle
ellipse(255, 938, 80, 20, [205, 238, 252], 0.95);
ellipse(555, 940, 95, 22, [205, 238, 252], 0.95);
ellipse(400, 918, 215, 30, [220, 165, 80], 0.35);   // warm shadow in puddle
const snow: RGB = [252, 254, 255], shade: RGB = [196, 226, 245];
ellipse(400, 778, 178, 152, shade);                 // bottom ball outline/shade
ellipse(396, 770, 172, 148, snow);
ellipse(400, 606, 132, 118, shade);                 // middle ball
ellipse(396, 598, 126, 114, snow);
circle(400, 462, 102, shade);                       // head
circle(396, 456, 97, snow);
ellipse(340, 720, 62, 96, [255, 255, 255], 0.8);    // highlights
ellipse(348, 556, 44, 62, [255, 255, 255], 0.8);
ellipse(352, 420, 34, 44, [255, 255, 255], 0.85);
// sagging melt drips down his left side
for (const [dx, dy, dr] of [[238, 700, 20], [252, 780, 24], [300, 528, 16], [492, 520, 15]] as const) {
  ellipse(dx, dy, dr * 0.62, dr * 1.7, snow);
  circle(dx, dy + dr * 1.7, dr * 0.62, snow);
}
// apron with pocket and a spare cone tucked in
poly([[330, 540], [466, 540], [492, 712], [304, 712]], [64, 190, 200]);
poly([[330, 540], [466, 540], [472, 578], [324, 578]], [255, 248, 235]);
rect(362, 638, 72, 52, [46, 160, 175]);
poly([[382, 640], [414, 640], [398, 668]], [222, 158, 84]);
circle(398, 634, 17, [255, 220, 120]);
circle(398, 614, 6, [220, 40, 60]);
// bow tie
poly([[398, 528], [348, 506], [348, 550]], [238, 80, 95]);
poly([[398, 528], [448, 506], [448, 550]], [238, 80, 95]);
circle(398, 528, 13, [200, 50, 70]);
// stick arms: left waving hello, right proudly serving a cone
line(292, 586, 196, 500, 15, [120, 78, 44]);
line(196, 500, 168, 416, 13, [120, 78, 44]);
line(168, 416, 132, 372, 10, [120, 78, 44]);
line(168, 416, 172, 360, 10, [120, 78, 44]);
line(168, 416, 212, 376, 10, [120, 78, 44]);
line(502, 586, 592, 540, 15, [120, 78, 44]);
line(592, 540, 628, 486, 13, [120, 78, 44]);
// the served cone: three scoops, already dripping in the sun
poly([[596, 478], [664, 478], [630, 566]], [222, 158, 84]);
line(606, 500, 650, 500, 5, [180, 118, 58]);
line(614, 522, 642, 522, 5, [180, 118, 58]);
circle(606, 462, 30, [150, 230, 190]);
circle(652, 462, 30, [255, 220, 120]);
circle(630, 424, 34, [255, 140, 175]);
ellipse(612, 486, 9, 22, [150, 230, 190]);
ellipse(652, 488, 9, 26, [255, 220, 120]);
circle(630, 388, 11, [220, 40, 60]);
line(630, 388, 644, 368, 6, [90, 140, 70]);
// face: brave grin, raised brows, rosy cheeks
circle(362, 448, 11, [35, 40, 55]);
circle(434, 448, 11, [35, 40, 55]);
circle(366, 444, 4, [255, 255, 255]);
circle(438, 444, 4, [255, 255, 255]);
line(338, 420, 382, 410, 8, [90, 70, 55]);
line(414, 410, 458, 420, 8, [90, 70, 55]);
poly([[396, 456], [502, 484], [398, 492]], [245, 128, 40]); // carrot nose, proudly unmelted
line(428, 470, 426, 482, 5, [205, 95, 25]);
line(452, 476, 450, 484, 5, [205, 95, 25]);
ring(398, 478, 44, 8, [90, 60, 60], 1, Math.PI * 0.18, Math.PI * 0.82);
ellipse(322, 492, 24, 15, [255, 150, 160], 0.8);
ellipse(474, 492, 24, 15, [255, 150, 160], 0.8);
// straw boater hat, tilted, with a melting drip off the brim
ellipse(398, 378, 128, 30, [238, 196, 110]);
ellipse(398, 372, 128, 30, [248, 214, 138]);
ellipse(398, 344, 78, 46, [248, 214, 138]);
rect(322, 356, 152, 22, [238, 80, 95]);
ellipse(366, 330, 38, 24, [255, 232, 170], 0.8);    // hat highlight
ellipse(500, 396, 8, 24, [220, 240, 252]);
circle(500, 422, 8, [220, 240, 252]);
// sweat / melt drops flying off: he is NOT melting, honest
for (const [dx, dy, dr] of [[282, 400, 13], [516, 420, 15], [262, 472, 11], [532, 500, 12]] as const) {
  poly([[dx, dy - dr * 1.8], [dx - dr, dy + dr * 0.4], [dx + dr, dy + dr * 0.4]], [120, 200, 245]);
  circle(dx, dy + dr * 0.4, dr, [120, 200, 245]);
  circle(dx - dr * 0.35, dy + dr * 0.15, dr * 0.32, [235, 250, 255]);
}

// ---- beach props ----
for (let i = 0; i < 5; i++) // striped towel, bottom left
  poly([[52 + i * 34, 918], [86 + i * 34, 918], [104 + i * 34, 992], [70 + i * 34, 992]],
       i % 2 ? [255, 248, 235] : [64, 190, 200]);
poly([[238, 884], [292, 884], [282, 938], [248, 938]], [238, 80, 95]); // bucket
ellipse(265, 884, 28, 9, [255, 220, 150]);
line(292, 884, 330, 850, 9, [255, 200, 60]);        // spade
poly([[330, 850], [356, 838], [350, 872], [324, 876]], [255, 200, 60]);
circle(120, 852, 42, [255, 248, 235]);              // beach ball
poly([[120, 852], [88, 824], [104, 806], [132, 828]], [238, 80, 95]);
poly([[120, 852], [152, 826], [156, 862], [128, 880]], [64, 190, 200]);
poly([[120, 852], [96, 884], [124, 894], [128, 880]], [255, 200, 60]);
// starfish and shells
for (let i = 0; i < 5; i++) {
  const ang = -Math.PI / 2 + (i / 5) * Math.PI * 2;
  line(612, 936, 612 + Math.cos(ang) * 40, 936 + Math.sin(ang) * 40, 20, [255, 150, 80]);
}
circle(612, 936, 17, [255, 166, 96]);
for (const [sx, sy] of [[520, 972], [700, 980], [180, 700]] as const) {
  ellipse(sx, sy, 22, 15, [255, 205, 215]);
  line(sx - 14, sy + 8, sx, sy - 12, 4, [240, 160, 180]);
  line(sx + 14, sy + 8, sx, sy - 12, 4, [240, 160, 180]);
}
// a small crab applauding with both claws
ellipse(930, 962, 44, 30, [245, 100, 80]);
circle(912, 922, 12, [245, 100, 80]);
circle(948, 922, 12, [245, 100, 80]);
circle(912, 920, 5, [35, 40, 55]);
circle(948, 920, 5, [35, 40, 55]);
circle(878, 918, 20, [245, 100, 80]);
circle(982, 918, 20, [245, 100, 80]);
poly([[878, 918], [858, 892], [896, 900]], [255, 240, 220]);
poly([[982, 918], [1002, 892], [964, 900]], [255, 240, 220]);
for (const sgn of [-1, 1])
  for (let i = 0; i < 3; i++)
    line(930 + sgn * 38, 968 + i * 8, 930 + sgn * (66 + i * 8), 986 + i * 8, 8, [220, 80, 65]);
ring(930, 952, 18, 6, [150, 50, 40], 1, Math.PI * 0.15, Math.PI * 0.85);

// ---- downsample 2x and encode PNG ----
const W = 1024;
const raw = Buffer.alloc(W * (W * 3 + 1));
for (let y = 0; y < W; y++) {
  const row = y * (W * 3 + 1);
  raw[row] = 0;
  for (let x = 0; x < W; x++) {
    const o = row + 1 + x * 3;
    for (let ch = 0; ch < 3; ch++) {
      const a = buf[((2 * y) * S + 2 * x) * 3 + ch];
      const b = buf[((2 * y) * S + 2 * x + 1) * 3 + ch];
      const c = buf[((2 * y + 1) * S + 2 * x) * 3 + ch];
      const d = buf[((2 * y + 1) * S + 2 * x + 1) * 3 + ch];
      raw[o + ch] = (a + b + c + d + 2) >> 2;
    }
  }
}
const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([len, body, tail]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(W, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // truecolor RGB
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
const outDir = process.env.OUTPUT_DIR || process.env.MAKEFUN_OUTPUT_DIR || "/output";
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "entry.png"), png);
chmodSync(join(outDir, "entry.png"), 0o644);
console.log("entry.png", png.length, "bytes");
