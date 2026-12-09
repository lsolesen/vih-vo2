// js/qr-svg.js — Self-contained ISO/IEC 18004 QR Code SVG Generator (Byte mode UTF-8, ECC-L, Versions 1–15)
const ECC_L_TABLE = [
  null,
  [19, 7, 1, 19, 0, 0],
  [34, 10, 1, 34, 0, 0],
  [55, 15, 1, 55, 0, 0],
  [80, 20, 1, 80, 0, 0],
  [108, 26, 1, 108, 0, 0],
  [136, 18, 2, 68, 0, 0],
  [156, 20, 2, 78, 0, 0],
  [194, 24, 2, 97, 0, 0],
  [232, 30, 2, 116, 0, 0],
  [274, 18, 2, 68, 2, 69],
  [324, 20, 4, 81, 0, 0],
  [370, 24, 2, 92, 2, 93],
  [428, 26, 4, 107, 0, 0],
  [461, 30, 3, 115, 1, 116],
  [523, 22, 5, 87, 1, 88]
];

const ALIGN_POS = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70]
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const nxt = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      nxt[j] ^= poly[j];
      nxt[j + 1] ^= gfMul(poly[j], root);
    }
    poly = nxt;
  }
  return poly;
}

function rsEncode(dataBytes, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Array(ecLen).fill(0);
  for (const b of dataBytes) {
    const factor = b ^ rem[0];
    rem.shift();
    rem.push(0);
    for (let i = 0; i < ecLen; i++) {
      rem[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return rem;
}

export function makeQrMatrix(text) {
  const raw = new TextEncoder().encode(String(text || ""));
  let ver = 1;
  while (ver <= 15) {
    const totalData = ECC_L_TABLE[ver][0];
    const lenBits = ver <= 9 ? 8 : 16;
    const cap = Math.floor((totalData * 8 - 4 - lenBits) / 8);
    if (raw.length <= cap) break;
    ver++;
  }
  if (ver > 15) throw new Error("QR-tekst er for lang.");

  const [totalData, ecLen, g1B, g1D, g2B, g2D] = ECC_L_TABLE[ver];
  const bits = [];
  const pushBits = (val, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4);
  pushBits(raw.length, ver <= 9 ? 8 : 16);
  for (const b of raw) pushBits(b, 8);
  const remBits = totalData * 8 - bits.length;
  pushBits(0, Math.min(4, remBits));
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    dataCw.push(v);
  }
  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (dataCw.length < totalData) {
    dataCw.push(pads[padIdx % 2]);
    padIdx++;
  }

  const blocksD = [];
  const blocksE = [];
  let pos = 0;
  for (let i = 0; i < g1B; i++) {
    const blk = dataCw.slice(pos, pos + g1D);
    pos += g1D;
    blocksD.push(blk);
    blocksE.push(rsEncode(blk, ecLen));
  }
  for (let i = 0; i < g2B; i++) {
    const blk = dataCw.slice(pos, pos + g2D);
    pos += g2D;
    blocksD.push(blk);
    blocksE.push(rsEncode(blk, ecLen));
  }

  const finalCw = [];
  const maxD = Math.max(g1D, g2D);
  for (let i = 0; i < maxD; i++) {
    for (const blk of blocksD) if (i < blk.length) finalCw.push(blk[i]);
  }
  for (let i = 0; i < ecLen; i++) {
    for (const blk of blocksE) finalCw.push(blk[i]);
  }

  const size = ver * 4 + 17;
  const mat = Array.from({ length: size }, () => new Uint8Array(size));
  const isFn = Array.from({ length: size }, () => new Uint8Array(size));

  const setFn = (r, c, dark) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      mat[r][c] = dark ? 1 : 0;
      isFn[r][c] = 1;
    }
  };

  const placeFinder = (tr, tc) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dark =
          dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(tr + dr, tc + dc, dark);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  const ap = ALIGN_POS[ver];
  for (const r of ap) {
    for (const c of ap) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFn(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFn(8, size - 1 - i, false);
    setFn(size - 1 - i, 8, false);
  }
  setFn(size - 8, 8, true);

  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) & 1 ? 0x1f25 : 0);
    const vbits = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((vbits >> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(b, a, bit);
      setFn(a, b, bit);
    }
  }

  const stream = [];
  for (const cw of finalCw) {
    for (let i = 7; i >= 0; i--) stream.push((cw >> i) & 1);
  }

  let bitIdx = 0;
  let up = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (let dc = 0; dc >= -1; dc--) {
        const cc = col + dc;
        if (!isFn[r][cc]) {
          mat[r][cc] = bitIdx < stream.length ? stream[bitIdx] : 0;
          bitIdx++;
        }
      }
    }
    up = !up;
  }

  const drawFormat = (grid, maskId) => {
    const data = (0b01 << 3) | maskId;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) & 1 ? 0x537 : 0);
    const fbits = ((data << 10) | rem) ^ 0x5412;
    for (let i = 0; i < 6; i++) grid[8][i] = (fbits >> (14 - i)) & 1;
    grid[8][7] = (fbits >> 8) & 1;
    grid[8][8] = (fbits >> 7) & 1;
    grid[7][8] = (fbits >> 6) & 1;
    for (let i = 9; i < 15; i++) grid[14 - i][8] = (fbits >> (14 - i)) & 1;
    for (let i = 0; i < 8; i++) grid[8][size - 1 - i] = (fbits >> i) & 1;
    for (let i = 0; i < 7; i++) grid[size - 7 + i][8] = (fbits >> (14 - i)) & 1;
    grid[size - 8][8] = 1;
  };

  let bestGrid = null;
  let bestPen = Infinity;
  for (let maskId = 0; maskId < 8; maskId++) {
    const g = mat.map((row) => Uint8Array.from(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFn[r][c]) {
          const inv =
            maskId === 0 ? (r + c) % 2 === 0 :
            maskId === 1 ? r % 2 === 0 :
            maskId === 2 ? c % 3 === 0 :
            maskId === 3 ? (r + c) % 3 === 0 :
            maskId === 4 ? (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0 :
            maskId === 5 ? ((r * c) % 2) + ((r * c) % 3) === 0 :
            maskId === 6 ? (((r * c) % 2) + ((r * c) % 3)) % 2 === 0 :
            (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
          if (inv) g[r][c] ^= 1;
        }
      }
    }
    drawFormat(g, maskId);
    let pen = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (g[r][c] === g[r][c - 1]) {
          run++;
          if (run === 5) pen += 3;
          else if (run > 5) pen += 1;
        } else run = 1;
      }
    }
    if (pen < bestPen) {
      bestPen = pen;
      bestGrid = g;
    }
  }
  return bestGrid;
}

export function generateQrSvg(text, { pixelSize = 236, quietZone = 3 } = {}) {
  const grid = makeQrMatrix(text);
  const n = grid.length;
  const total = n + quietZone * 2;
  let pathD = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) {
        pathD += `M${c + quietZone},${r + quietZone}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges" style="display:block;margin:0 auto;border-radius:10px;background:#ffffff;border:1px solid #e2e8f0;">
    <rect width="${total}" height="${total}" fill="#ffffff"/>
    <path d="${pathD}" fill="#0f1d2d"/>
  </svg>`;
}
