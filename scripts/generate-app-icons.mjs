import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

// CRC32 implementation for valid PNG chunk generation
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter type 0
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Smooth signed distance field helpers (in normalized 0..108 coordinate space)
function sdRoundRect(px, py, cx, cy, halfW, halfH, r) {
  const dx = Math.abs(px - cx) - halfW + r;
  const dy = Math.abs(py - cy) - halfH + r;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function blend(dstR, dstG, dstB, dstA, srcR, srcG, srcB, srcA) {
  const a = Math.max(0, Math.min(1, srcA));
  const invA = 1 - a;
  const outA = a + dstA * invA;
  if (outA <= 0) return [0, 0, 0, 0];
  const outR = (srcR * a + dstR * dstA * invA) / outA;
  const outG = (srcG * a + dstG * dstA * invA) / outA;
  const outB = (srcB * a + dstB * dstA * invA) / outA;
  return [outR, outG, outB, outA];
}

/**
 * Renders the ScanCount icon at any pixel dimension.
 * modes:
 * - 'standard': rounded squircle icon with dark obsidian slate & amber border
 * - 'round': circular launcher icon for Android ic_launcher_round
 * - 'maskable': full-bleed background with safe-zone padded foreground
 * - 'foreground': transparent background with only the barcode + brackets + laser + check badge (for Android Adaptive Icon foreground)
 */
function renderScanCountIcon(size, mode = 'standard') {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 108 / size; // 1 pixel in 108-unit space

  // Barcode bar definitions in 108-unit space (centered around 54,54)
  const bars = [
    { x: 33.5, w: 3.2, amber: false },
    { x: 39.2, w: 1.8, amber: false },
    { x: 43.8, w: 4.0, amber: true },
    { x: 50.2, w: 2.0, amber: false },
    { x: 54.8, w: 3.6, amber: false },
    { x: 61.0, w: 1.8, amber: true },
    { x: 65.5, w: 4.2, amber: false },
    { x: 72.2, w: 2.4, amber: false },
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Normalized coordinates 0..108
      let ux = ((x + 0.5) / size) * 108;
      let uy = ((y + 0.5) / size) * 108;

      // Scale coordinate so artwork fits cleanly inside both squircle and circular borders
      if (mode === 'standard') {
        ux = 54 + (ux - 54) * 0.9;
        uy = 54 + (uy - 54) * 0.9;
      } else if (mode === 'round') {
        ux = 54 + (ux - 54) * 1.04;
        uy = 54 + (uy - 54) * 1.04;
      } else if (mode === 'maskable' || mode === 'foreground') {
        ux = 54 + (ux - 54) * 1.12;
        uy = 54 + (uy - 54) * 1.12;
      }

      let r = 0,
        g = 0,
        b = 0,
        a = 0;

      // 1. Background Layer
      if (mode !== 'foreground') {
        const rawX = ((x + 0.5) / size) * 108;
        const rawY = ((y + 0.5) / size) * 108;
        let bgDist = -100;
        if (mode === 'standard') {
          bgDist = sdRoundRect(rawX, rawY, 54, 54, 49, 49, 22);
        } else if (mode === 'round') {
          bgDist = Math.hypot(rawX - 54, rawY - 54) - 50;
        } else {
          bgDist = -100; // full bleed for maskable
        }

        const bgAlpha = mode === 'maskable' ? 1 : Math.max(0, Math.min(1, 0.5 - bgDist / aa));
        if (bgAlpha > 0) {
          // Deep obsidian-slate gradient with subtle radial amber glow in center
          const radial = Math.hypot(rawX - 54, rawY - 48) / 65;
          const glow = Math.max(0, 1 - radial);
          const bgR = 10 + glow * 26;
          const bgG = 16 + glow * 22;
          const bgB = 34 + glow * 16;
          [r, g, b, a] = [bgR, bgG, bgB, bgAlpha];

          // Subtle inner border on standard/round icons
          if (mode === 'standard' || mode === 'round') {
            const borderDist = Math.abs(bgDist + 2.2) - 1.1;
            const borderAlpha = Math.max(0, Math.min(1, 0.5 - borderDist / aa)) * 0.45 * bgAlpha;
            if (borderAlpha > 0) {
              [r, g, b, a] = blend(r, g, b, a, 245, 158, 11, borderAlpha);
            }
          }
        }
      }

      // 2. Dark inner card plate behind barcode (gives depth even on adaptive icons)
      const plateDist = sdRoundRect(ux, uy, 54, 54, 29, 29, 9);
      const plateAlpha = Math.max(0, Math.min(1, 0.5 - plateDist / aa)) * (mode === 'foreground' ? 0.92 : 0.65);
      if (plateAlpha > 0) {
        [r, g, b, a] = blend(r, g, b, a, 15, 23, 42, plateAlpha);
      }

      // 3. Amber Viewfinder Corner Brackets [  ]
      const bMin = 24;
      const bMax = 84;
      const bLen = 14;
      const bThick = 2.4;
      const cornerSegments = [
        // Top-Left
        [bMin, bMin + bLen, bMin, bMin],
        [bMin, bMin, bMin + bLen, bMin],
        // Top-Right
        [bMax - bLen, bMin, bMax, bMin],
        [bMax, bMin, bMax, bMin + bLen],
        // Bottom-Left
        [bMin, bMax - bLen, bMin, bMax],
        [bMin, bMax, bMin + bLen, bMax],
        // Bottom-Right
        [bMax - bLen, bMax, bMax, bMax],
        [bMax, bMax - bLen, bMax, bMax],
      ];

      let minBracketDist = 999;
      for (const [ax, ay, bx, by] of cornerSegments) {
        const d = sdSegment(ux, uy, ax, ay, bx, by) - bThick;
        if (d < minBracketDist) minBracketDist = d;
      }
      const bracketAlpha = Math.max(0, Math.min(1, 0.5 - minBracketDist / aa));
      if (bracketAlpha > 0) {
        [r, g, b, a] = blend(r, g, b, a, 245, 158, 11, bracketAlpha);
      }

      // 4. Vertical Barcode Bars
      for (const bar of bars) {
        const barDist = sdRoundRect(ux, uy, bar.x + bar.w / 2, 53.5, bar.w / 2, 17.5, 1.2);
        const barAlpha = Math.max(0, Math.min(1, 0.5 - barDist / aa));
        if (barAlpha > 0) {
          if (bar.amber) {
            [r, g, b, a] = blend(r, g, b, a, 251, 191, 36, barAlpha);
          } else {
            [r, g, b, a] = blend(r, g, b, a, 248, 250, 252, barAlpha);
          }
        }
      }

      // 5. Glowing Horizontal Scanner Laser Beam across middle (y = 54)
      const beamGlowDist = sdRoundRect(ux, uy, 54, 54, 30, 3.6, 1.8);
      const beamGlowAlpha = Math.max(0, Math.min(1, 1 - Math.max(0, beamGlowDist) / 4.5)) * 0.45;
      if (beamGlowAlpha > 0) {
        [r, g, b, a] = blend(r, g, b, a, 245, 158, 11, beamGlowAlpha);
      }

      const beamCoreDist = sdRoundRect(ux, uy, 54, 54, 29.5, 1.6, 0.8);
      const beamCoreAlpha = Math.max(0, Math.min(1, 0.5 - beamCoreDist / aa));
      if (beamCoreAlpha > 0) {
        [r, g, b, a] = blend(r, g, b, a, 251, 191, 36, beamCoreAlpha);
      }

      // 6. Emerald Count Verified Checkmark Badge (Bottom-Right of Barcode)
      const badgeCx = 74;
      const badgeCy = 74;
      const badgeDist = Math.hypot(ux - badgeCx, uy - badgeCy) - 11.5;
      const badgeAlpha = Math.max(0, Math.min(1, 0.5 - badgeDist / aa));
      if (badgeAlpha > 0) {
        // Dark outer ring for contrast
        [r, g, b, a] = blend(r, g, b, a, 2, 6, 23, badgeAlpha);
      }
      const innerBadgeDist = Math.hypot(ux - badgeCx, uy - badgeCy) - 9.5;
      const innerBadgeAlpha = Math.max(0, Math.min(1, 0.5 - innerBadgeDist / aa));
      if (innerBadgeAlpha > 0) {
        [r, g, b, a] = blend(r, g, b, a, 16, 185, 129, innerBadgeAlpha);
      }

      // White Checkmark inside Emerald Badge
      const checkD1 = sdSegment(ux, uy, 69.5, 74.2, 72.8, 77.5) - 1.55;
      const checkD2 = sdSegment(ux, uy, 72.8, 77.5, 78.8, 71.0) - 1.55;
      const checkDist = Math.min(checkD1, checkD2);
      const checkAlpha = Math.max(0, Math.min(1, 0.5 - checkDist / aa));
      if (checkAlpha > 0) {
        [r, g, b, a] = blend(r, g, b, a, 255, 255, 255, checkAlpha);
      }

      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(Math.max(0, Math.min(255, r)));
      rgba[idx + 1] = Math.round(Math.max(0, Math.min(255, g)));
      rgba[idx + 2] = Math.round(Math.max(0, Math.min(255, b)));
      rgba[idx + 3] = Math.round(Math.max(0, Math.min(255, a * 255)));
    }
  }

  return encodePNG(size, size, rgba);
}

// 1. Write Web & PWA Icons to /public
const publicDir = path.resolve('public');
fs.mkdirSync(publicDir, { recursive: true });

const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <radialGradient id="bgGlow" cx="50%" cy="45%" r="65%">
      <stop offset="0%" stop-color="#1e293b" />
      <stop offset="100%" stop-color="#020617" />
    </radialGradient>
    <linearGradient id="amberGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fbbf24" />
      <stop offset="100%" stop-color="#f59e0b" />
    </linearGradient>
  </defs>
  <!-- Squircle Background -->
  <rect x="16" y="16" width="480" height="480" rx="108" fill="url(#bgGlow)" stroke="#f59e0b" stroke-width="8" stroke-opacity="0.45" />
  <!-- Inner Slate Plate -->
  <rect x="88" y="88" width="336" height="336" rx="48" fill="#0f172a" fill-opacity="0.75" />
  <!-- Viewfinder Corner Brackets -->
  <g fill="none" stroke="url(#amberGrad)" stroke-width="24" stroke-linecap="round" stroke-linejoin="round">
    <path d="M 84 164 L 84 84 L 164 84" />
    <path d="M 348 84 L 428 84 L 428 164" />
    <path d="M 84 348 L 84 428 L 164 428" />
    <path d="M 348 428 L 428 428 L 428 348" />
  </g>
  <!-- Barcode Bars -->
  <g>
    <rect x="142" y="156" width="20" height="196" rx="8" fill="#f8fafc" />
    <rect x="176" y="156" width="12" height="196" rx="6" fill="#f8fafc" />
    <rect x="204" y="156" width="24" height="196" rx="8" fill="#fbbf24" />
    <rect x="244" y="156" width="12" height="196" rx="6" fill="#f8fafc" />
    <rect x="272" y="156" width="22" height="196" rx="8" fill="#f8fafc" />
    <rect x="310" y="156" width="12" height="196" rx="6" fill="#fbbf24" />
    <rect x="336" y="156" width="24" height="196" rx="8" fill="#f8fafc" />
    <rect x="374" y="156" width="14" height="196" rx="6" fill="#f8fafc" />
  </g>
  <!-- Laser Scanner Beam -->
  <rect x="104" y="246" width="304" height="20" rx="10" fill="#f59e0b" fill-opacity="0.35" />
  <rect x="112" y="250" width="288" height="12" rx="6" fill="#fbbf24" />
  <!-- Emerald Check Badge -->
  <circle cx="368" cy="368" r="62" fill="#020617" />
  <circle cx="368" cy="368" r="50" fill="#10b981" />
  <path d="M 344 369 L 362 387 L 394 351" fill="none" stroke="#ffffff" stroke-width="16" stroke-linecap="round" stroke-linejoin="round" />
</svg>`;

fs.writeFileSync(path.join(publicDir, 'icon.svg'), svgContent, 'utf8');
fs.writeFileSync(path.join(publicDir, 'pwa-192x192.png'), renderScanCountIcon(192, 'standard'));
fs.writeFileSync(path.join(publicDir, 'pwa-512x512.png'), renderScanCountIcon(512, 'standard'));
fs.writeFileSync(path.join(publicDir, 'pwa-maskable-512x512.png'), renderScanCountIcon(512, 'maskable'));
fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), renderScanCountIcon(180, 'standard'));

console.log('Generated PWA & Web icons in /public');

// 2. Write Android Launcher Icons & Adaptive Drawables if /android exists
const androidResDir = path.resolve('android/app/src/main/res');
if (fs.existsSync(androidResDir)) {
  const densities = [
    { folder: 'mipmap-mdpi', launcherSize: 48, fgSize: 108 },
    { folder: 'mipmap-hdpi', launcherSize: 72, fgSize: 162 },
    { folder: 'mipmap-xhdpi', launcherSize: 96, fgSize: 216 },
    { folder: 'mipmap-xxhdpi', launcherSize: 144, fgSize: 324 },
    { folder: 'mipmap-xxxhdpi', launcherSize: 192, fgSize: 432 },
  ];

  for (const d of densities) {
    const dir = path.join(androidResDir, d.folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ic_launcher.png'), renderScanCountIcon(d.launcherSize, 'standard'));
    fs.writeFileSync(path.join(dir, 'ic_launcher_round.png'), renderScanCountIcon(d.launcherSize, 'round'));
    fs.writeFileSync(path.join(dir, 'ic_launcher_foreground.png'), renderScanCountIcon(d.fgSize, 'foreground'));
  }

  // Update values/ic_launcher_background.xml to ScanCount Dark Obsidian Slate (#0B1120)
  const valuesDir = path.join(androidResDir, 'values');
  fs.mkdirSync(valuesDir, { recursive: true });
  fs.writeFileSync(
    path.join(valuesDir, 'ic_launcher_background.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#0B1120</color>
</resources>
`,
    'utf8'
  );

  // Update drawable/ic_launcher_background.xml
  const drawableDir = path.join(androidResDir, 'drawable');
  fs.mkdirSync(drawableDir, { recursive: true });
  fs.writeFileSync(
    path.join(drawableDir, 'ic_launcher_background.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path
        android:fillColor="#0B1120"
        android:pathData="M0,0h108v108h-108z" />
    <path
        android:fillColor="#111C35"
        android:pathData="M18,18h72v72h-72z" />
</vector>
`,
    'utf8'
  );

  // Update drawable-v24/ic_launcher_foreground.xml with custom ScanCount Barcode + Laser + Checkmark Vector
  const drawableV24Dir = path.join(androidResDir, 'drawable-v24');
  fs.mkdirSync(drawableV24Dir, { recursive: true });
  const foregroundVectorXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <!-- Inner Dark Card Plate -->
    <path
        android:fillColor="#0F172A"
        android:pathData="M24,24h60v60h-60z" />
    <!-- Amber Viewfinder Brackets -->
    <path
        android:strokeColor="#F59E0B"
        android:strokeWidth="4.2"
        android:strokeLineCap="round"
        android:strokeLineJoin="round"
        android:pathData="M23,36 L23,23 L36,23 M72,23 L85,23 L85,36 M23,72 L23,85 L36,85 M72,85 L85,85 L85,72" />
    <!-- Barcode Vertical Bars -->
    <path
        android:fillColor="#F8FAFC"
        android:pathData="M32,36h3.5v35h-3.5z M38.5,36h2v35h-2z M49.5,36h2.2v35h-2.2z M54.5,36h3.8v35h-3.8z M65.5,36h4v35h-4z M72,36h2.5v35h-2.5z" />
    <path
        android:fillColor="#FBBF24"
        android:pathData="M43.2,36h3.8v35h-3.8z M61,36h2.2v35h-2.2z" />
    <!-- Horizontal Laser Scanner Beam -->
    <path
        android:fillColor="#FBBF24"
        android:pathData="M26,52.5h56v3h-56z" />
    <!-- Emerald Check Badge -->
    <path
        android:fillColor="#10B981"
        android:pathData="M74,74m-10,0a10,10 0,1 1,20 0a10,10 0,1 1,-20 0" />
    <path
        android:strokeColor="#FFFFFF"
        android:strokeWidth="2.8"
        android:strokeLineCap="round"
        android:strokeLineJoin="round"
        android:pathData="M69.5,74.2 L72.8,77.5 L78.8,71.0" />
</vector>
`;
  fs.writeFileSync(path.join(drawableV24Dir, 'ic_launcher_foreground.xml'), foregroundVectorXml, 'utf8');
  fs.writeFileSync(path.join(drawableDir, 'ic_launcher_foreground.xml'), foregroundVectorXml, 'utf8');

  // 3. Regenerate all drawable*/splash.png files as valid binary PNGs so UTF-8 GitHub export never corrupts them
  const splashPngBuffer = renderScanCountIcon(320, 'maskable');
  const splashFolders = [
    'drawable',
    'drawable-land-mdpi',
    'drawable-land-hdpi',
    'drawable-land-xhdpi',
    'drawable-land-xxhdpi',
    'drawable-land-xxxhdpi',
    'drawable-port-mdpi',
    'drawable-port-hdpi',
    'drawable-port-xhdpi',
    'drawable-port-xxhdpi',
    'drawable-port-xxxhdpi',
  ];
  for (const folder of splashFolders) {
    const dir = path.join(androidResDir, folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'splash.png'), splashPngBuffer);
  }

  console.log('Generated Android APK launcher icons, splash PNGs & adaptive vectors in /android/app/src/main/res');
}

