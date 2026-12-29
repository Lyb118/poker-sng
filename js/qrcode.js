/**
 * 纯前端零依赖二维码引擎（ISO/IEC 18004）：
 * - Byte 模式，Reed-Solomon GF(256) 纠错，默认 Level M，长串自动兜底 Level L
 * - 自动适配 Version 1-6，8 种掩码惩罚分优选 + BCH(15,5) 格式信息
 * - renderQrSvg 输出带 4 模块纯白静区（#ffffff）与纯黑模块（#000000）的矢量 SVG
 *
 * 注意：本模块会被 scripts/build-offline.mjs 拼进单文件 IIFE，
 * 所有模块私有顶层常量/辅助函数统一使用 qr_ 前缀，禁止 export default / import * as。
 */

const qr_EC_INDICATOR = Object.freeze({ L: 1, M: 0, Q: 3, H: 2 });

/** 每个版本 Level M / L 的分块参数（groups: [块数, 每块数据码字数]）。 */
const qr_VERSION_SPECS = Object.freeze({
  1: {
    size: 21,
    totalCodewords: 26,
    levels: {
      L: { ecCodewords: 7, groups: [[1, 19]] },
      M: { ecCodewords: 10, groups: [[1, 16]] },
    },
  },
  2: {
    size: 25,
    totalCodewords: 44,
    levels: {
      L: { ecCodewords: 10, groups: [[1, 34]] },
      M: { ecCodewords: 16, groups: [[1, 28]] },
    },
  },
  3: {
    size: 29,
    totalCodewords: 70,
    levels: {
      L: { ecCodewords: 15, groups: [[1, 55]] },
      M: { ecCodewords: 26, groups: [[1, 44]] },
    },
  },
  4: {
    size: 33,
    totalCodewords: 100,
    levels: {
      L: { ecCodewords: 20, groups: [[1, 80]] },
      M: { ecCodewords: 18, groups: [[2, 32]] },
    },
  },
  5: {
    size: 37,
    totalCodewords: 134,
    levels: {
      L: { ecCodewords: 26, groups: [[1, 108]] },
      M: { ecCodewords: 24, groups: [[2, 43]] },
    },
  },
  6: {
    size: 41,
    totalCodewords: 172,
    levels: {
      L: { ecCodewords: 18, groups: [[2, 68]] },
      M: { ecCodewords: 16, groups: [[4, 27]] },
    },
  },
});

const qr_ALIGN_CENTERS = Object.freeze({
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
});

const qr_MAX_VERSION = 6;
const qr_QUIET_ZONE = 4;

/* -------------------- GF(256) 与 Reed-Solomon -------------------- */
const qr_GF_EXP = new Array(512);
const qr_GF_LOG = new Array(256);
{
  let qr_gfX = 1;
  for (let qr_gfI = 0; qr_gfI < 255; qr_gfI += 1) {
    qr_GF_EXP[qr_gfI] = qr_gfX;
    qr_GF_LOG[qr_gfX] = qr_gfI;
    qr_gfX <<= 1;
    if (qr_gfX & 0x100) qr_gfX ^= 0x11d;
  }
  for (let qr_gfI = 255; qr_gfI < 512; qr_gfI += 1) {
    qr_GF_EXP[qr_gfI] = qr_GF_EXP[qr_gfI - 255];
  }
}

function qr_gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return qr_GF_EXP[qr_GF_LOG[a] + qr_GF_LOG[b]];
}

function qr_rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = qr_GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= qr_gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function qr_rsRemainder(data, ecCount) {
  const gen = qr_rsGenerator(ecCount);
  const rem = new Array(ecCount).fill(0);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.shift();
    rem.push(0);
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= qr_gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

/* -------------------- 基础编码工具 -------------------- */
function qr_toUtf8Bytes(text) {
  if (typeof TextEncoder === 'function') {
    return Array.from(new TextEncoder().encode(String(text ?? '')));
  }
  const str = unescape(encodeURIComponent(String(text ?? '')));
  const out = [];
  for (let i = 0; i < str.length; i += 1) out.push(str.charCodeAt(i) & 0xff);
  return out;
}

function qr_pushBits(bits, value, length) {
  for (let i = length - 1; i >= 0; i -= 1) {
    bits.push((value >>> i) & 1);
  }
}

function qr_dataCodewordCount(version, ecLevel) {
  const spec = qr_VERSION_SPECS[version];
  const level = spec?.levels?.[ecLevel];
  if (!level) return -1;
  return level.groups.reduce((sum, [count, dataLen]) => sum + count * dataLen, 0);
}

/** Byte 模式容量：4 位模式指示 + 8 位字符计数（Version 1-9）。 */
function qr_byteCapacity(version, ecLevel) {
  const dataCodewords = qr_dataCodewordCount(version, ecLevel);
  if (dataCodewords <= 0) return 0;
  return Math.floor((dataCodewords * 8 - 12) / 8);
}

function qr_pickVersion(byteLength, ecLevel) {
  for (let version = 1; version <= qr_MAX_VERSION; version += 1) {
    if (byteLength <= qr_byteCapacity(version, ecLevel)) return version;
  }
  return 0;
}

function qr_buildDataCodewords(bytes, version, ecLevel) {
  const dataCount = qr_dataCodewordCount(version, ecLevel);
  const capacityBits = dataCount * 8;
  const bits = [];
  qr_pushBits(bits, 0b0100, 4);
  qr_pushBits(bits, bytes.length, 8);
  for (const byte of bytes) qr_pushBits(bits, byte, 8);
  const terminator = Math.min(4, Math.max(0, capacityBits - bits.length));
  for (let i = 0; i < terminator; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  const pad = [0xec, 0x11];
  let padIndex = 0;
  while (codewords.length < dataCount) {
    codewords.push(pad[padIndex % 2]);
    padIndex += 1;
  }
  return codewords;
}

function qr_interleaveWithEc(dataCodewords, version, ecLevel) {
  const level = qr_VERSION_SPECS[version].levels[ecLevel];
  const blocks = [];
  let offset = 0;
  for (const [count, dataLen] of level.groups) {
    for (let i = 0; i < count; i += 1) {
      const data = dataCodewords.slice(offset, offset + dataLen);
      offset += dataLen;
      blocks.push({ data, ec: qr_rsRemainder(data, level.ecCodewords) });
    }
  }
  const out = [];
  const maxDataLen = Math.max(...blocks.map((block) => block.data.length));
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of blocks) {
      if (i < block.data.length) out.push(block.data[i]);
    }
  }
  for (let i = 0; i < level.ecCodewords; i += 1) {
    for (const block of blocks) out.push(block.ec[i]);
  }
  return out;
}

/* -------------------- 矩阵构建 -------------------- */
function qr_createGrid(size, fill) {
  return Array.from({ length: size }, () => new Array(size).fill(fill));
}

function qr_drawFinder(modules, isFunc, size, centerRow, centerCol) {
  for (let dr = -4; dr <= 4; dr += 1) {
    for (let dc = -4; dc <= 4; dc += 1) {
      const r = centerRow + dr;
      const c = centerCol + dc;
      if (r < 0 || c < 0 || r >= size || c >= size) continue;
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      modules[r][c] = dist !== 2 && dist !== 4;
      isFunc[r][c] = true;
    }
  }
}

function qr_drawAlignment(modules, isFunc, centerRow, centerCol) {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      modules[centerRow + dr][centerCol + dc] = dist !== 1;
      isFunc[centerRow + dr][centerCol + dc] = true;
    }
  }
}

function qr_setupFunctionPatterns(version) {
  const size = qr_VERSION_SPECS[version].size;
  const modules = qr_createGrid(size, false);
  const isFunc = qr_createGrid(size, false);

  qr_drawFinder(modules, isFunc, size, 3, 3);
  qr_drawFinder(modules, isFunc, size, 3, size - 4);
  qr_drawFinder(modules, isFunc, size, size - 4, 3);

  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    if (!isFunc[6][i]) {
      modules[6][i] = dark;
      isFunc[6][i] = true;
    }
    if (!isFunc[i][6]) {
      modules[i][6] = dark;
      isFunc[i][6] = true;
    }
  }

  const centers = qr_ALIGN_CENTERS[version] || [];
  if (centers.length > 1) {
    const first = centers[0];
    const last = centers[centers.length - 1];
    for (const row of centers) {
      for (const col of centers) {
        if ((row === first && col === first) || (row === first && col === last) || (row === last && col === first)) {
          continue;
        }
        qr_drawAlignment(modules, isFunc, row, col);
      }
    }
  }

  // 固定黑点（Dark module）：行 4*version + 9，列 8
  modules[size - 8][8] = true;
  isFunc[size - 8][8] = true;

  // 预留格式信息区（两处各 15 位）
  for (let i = 0; i <= 5; i += 1) {
    isFunc[i][8] = true;
    isFunc[8][i] = true;
  }
  isFunc[7][8] = true;
  isFunc[8][7] = true;
  isFunc[8][8] = true;
  for (let i = 0; i < 8; i += 1) isFunc[8][size - 1 - i] = true;
  for (let i = 0; i < 7; i += 1) isFunc[size - 1 - i][8] = true;

  return { modules, isFunc };
}

function qr_mapData(modules, isFunc, size, codewords) {
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let i = 0; i < size; i += 1) {
      const row = upward ? size - 1 - i : i;
      for (let offset = 0; offset < 2; offset += 1) {
        const c = col - offset;
        if (isFunc[row][c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          dark = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex += 1;
        }
        modules[row][c] = dark;
      }
    }
    upward = !upward;
  }
}

function qr_maskCondition(mask, row, col) {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: return false;
  }
}

function qr_formatBits(ecLevel, mask) {
  const indicator = qr_EC_INDICATOR[ecLevel];
  const data = ((indicator & 0x3) << 3) | (mask & 0x7);
  let rem = data;
  for (let i = 0; i < 10; i += 1) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  const bits = (((data << 10) | (rem & 0x3ff)) ^ 0x5412) & 0x7fff;
  return bits;
}

function qr_writeFormatBits(modules, size, ecLevel, mask) {
  const bits = qr_formatBits(ecLevel, mask);
  const getBit = (index) => ((bits >>> index) & 1) === 1;

  for (let i = 0; i <= 5; i += 1) modules[i][8] = getBit(i);
  modules[7][8] = getBit(6);
  modules[8][8] = getBit(7);
  modules[8][7] = getBit(8);
  for (let i = 9; i < 15; i += 1) modules[8][14 - i] = getBit(i);

  for (let i = 0; i < 8; i += 1) modules[8][size - 1 - i] = getBit(i);
  for (let i = 8; i < 15; i += 1) modules[size - 15 + i][8] = getBit(i);

  modules[size - 8][8] = true;
}

function qr_penalty(modules, size) {
  let score = 0;
  // N1：行列同色连续 >=5
  for (let r = 0; r < size; r += 1) {
    let color = modules[r][0];
    let run = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === color) {
        run += 1;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        color = modules[r][c];
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let color = modules[0][c];
    let run = 1;
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === color) {
        run += 1;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        color = modules[r][c];
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // N2：2x2 同色块
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }
  // N3：1011101 + 4 个浅色模块（横竖各扫 11 位窗口）
  const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matches = (getter, start) => {
    let ok1 = true;
    let ok2 = true;
    for (let k = 0; k < 11; k += 1) {
      const bit = getter(start + k) ? 1 : 0;
      if (bit !== p1[k]) ok1 = false;
      if (bit !== p2[k]) ok2 = false;
    }
    return ok1 || ok2;
  };
  for (let r = 0; r < size; r += 1) {
    for (let start = 0; start + 11 <= size; start += 1) {
      if (matches((idx) => modules[r][idx], start)) score += 40;
    }
  }
  for (let c = 0; c < size; c += 1) {
    for (let start = 0; start + 11 <= size; start += 1) {
      if (matches((idx) => modules[idx][c], start)) score += 40;
    }
  }
  // N4：深色比例偏离 50%
  let dark = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) dark += 1;
    }
  }
  const percent = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

/**
 * 生成二维码矩阵（Byte 模式）。
 * @param {string} text 待编码文本（UTF-8）
 * @param {{ ecLevel?: 'M'|'L' }} [opts]
 * @returns {{ version:number, size:number, ecLevel:'M'|'L', mask:number, modules:boolean[][] }}
 */
export function encodeQrMatrix(text, opts = {}) {
  const requested = String(opts.ecLevel || 'M').toUpperCase();
  if (requested !== 'M' && requested !== 'L') {
    throw new Error(`不支持的纠错级别：${requested}（仅支持 M / L）`);
  }
  const bytes = qr_toUtf8Bytes(text);
  let ecLevel = requested;
  let version = qr_pickVersion(bytes.length, ecLevel);
  if (version === 0 && ecLevel === 'M') {
    ecLevel = 'L';
    version = qr_pickVersion(bytes.length, ecLevel);
  }
  if (version === 0) {
    throw new Error(`二维码内容过长：${bytes.length} 字节超出 Version 6-${ecLevel} 容量`);
  }

  const dataCodewords = qr_buildDataCodewords(bytes, version, ecLevel);
  const codewords = qr_interleaveWithEc(dataCodewords, version, ecLevel);
  const size = qr_VERSION_SPECS[version].size;
  const { modules: base, isFunc } = qr_setupFunctionPatterns(version);
  qr_mapData(base, isFunc, size, codewords);

  let best = null;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row) => row.slice());
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunc[r][c] && qr_maskCondition(mask, r, c)) {
          candidate[r][c] = !candidate[r][c];
        }
      }
    }
    qr_writeFormatBits(candidate, size, ecLevel, mask);
    const penalty = qr_penalty(candidate, size);
    if (!best || penalty < best.penalty) {
      best = { mask, penalty, modules: candidate };
    }
  }

  return {
    version,
    size,
    ecLevel,
    mask: best.mask,
    modules: best.modules,
    byteLength: bytes.length,
  };
}

function qr_escapeAttr(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

/**
 * 渲染带 4 模块纯白静区的二维码 SVG 字符串。
 * @param {string} text
 * @param {{ ecLevel?: 'M'|'L', label?: string }} [opts]
 * @returns {string}
 */
export function renderQrSvg(text, opts = {}) {
  const matrix = encodeQrMatrix(text, opts);
  const quiet = qr_QUIET_ZONE;
  const total = matrix.size + quiet * 2;
  const segments = [];
  for (let r = 0; r < matrix.size; r += 1) {
    let c = 0;
    while (c < matrix.size) {
      if (!matrix.modules[r][c]) {
        c += 1;
        continue;
      }
      let run = 1;
      while (c + run < matrix.size && matrix.modules[r][c + run]) run += 1;
      segments.push(`M${c + quiet} ${r + quiet}h${run}v1h-${run}z`);
      c += run;
    }
  }
  const label = qr_escapeAttr(opts.label || '扫码打开朋友局 SNG');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${total}" height="${total}" role="img" aria-label="${label}" shape-rendering="crispEdges">`,
    `<rect x="0" y="0" width="${total}" height="${total}" fill="#ffffff"/>`,
    `<path fill="#000000" shape-rendering="crispEdges" d="${segments.join('')}"/>`,
    '</svg>',
  ].join('');
}
