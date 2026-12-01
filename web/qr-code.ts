// A small QR Code encoder (ISO/IEC 18004) for invite links: byte mode, error correction
// level M, versions 1–40, mask chosen by the standard penalty rules, after the structure of
// Project Nayuki's QR Code generator (MIT), without its other modes and levels.
// The pages are built without installing packages, so this stays dependency-free.

/** Level M error-correction codewords per block and block count, by version (index 0 unused). */
const ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];
/** Format bits of error-correction level M. */
const LEVEL_M = 0;

export type QrCode = { size: number; isDark(row: number, column: number): boolean };

function rawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    result -= (25 * align - 10) * align - 55;
    if (version >= 7) { result -= 36; }
  }
  return result;
}

function dataCodewords(version: number): number {
  return Math.floor(rawDataModules(version) / 8) - ECC_PER_BLOCK[version]! * BLOCKS[version]!;
}

function multiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function divisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      result[j] = multiply(result[j]!, root);
      if (j + 1 < degree) { result[j]! ^= result[j + 1]!; }
    }
    root = multiply(root, 0x02);
  }
  return result;
}

function remainder(data: readonly number[], generator: readonly number[]): number[] {
  const result = generator.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ result.shift()!;
    result.push(0);
    generator.forEach((coefficient, index) => { result[index]! ^= multiply(coefficient, factor); });
  }
  return result;
}

function alignmentPositions(version: number, size: number): number[] {
  if (version === 1) { return []; }
  const count = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const result = [6];
  for (let position = size - 7; result.length < count; position -= step) { result.splice(1, 0, position); }
  return result;
}

function bit(value: number, index: number): boolean {
  return ((value >>> index) & 1) !== 0;
}

/** Encodes `text` as UTF-8 bytes in the smallest version that holds it. */
export function encodeQr(text: string): QrCode {
  const bytes = [...new TextEncoder().encode(text)];
  let version = 1;
  for (; version <= 40; version += 1) {
    const countBits = version <= 9 ? 8 : 16;
    if (4 + countBits + bytes.length * 8 <= dataCodewords(version) * 8) { break; }
  }
  if (version > 40) { throw new Error("Text too long for a QR code."); }
  const capacity = dataCodewords(version) * 8;
  const bits: number[] = [];
  const append = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) { bits.push((value >>> i) & 1); }
  };
  append(0b0100, 4);
  append(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) { append(byte, 8); }
  append(0, Math.min(4, capacity - bits.length));
  append(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) { append(pad, 8); }
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) { data.push(bits.slice(i, i + 8).reduce((byte, b) => (byte << 1) | b, 0)); }

  // Error correction, then interleaving of the blocks.
  const blockCount = BLOCKS[version]!;
  const eccLength = ECC_PER_BLOCK[version]!;
  const raw = Math.floor(rawDataModules(version) / 8);
  const shortBlocks = blockCount - (raw % blockCount);
  const shortLength = Math.floor(raw / blockCount);
  const generator = divisor(eccLength);
  const blocks: number[][] = [];
  for (let i = 0, k = 0; i < blockCount; i += 1) {
    const chunk = data.slice(k, k + shortLength - eccLength + (i < shortBlocks ? 0 : 1));
    k += chunk.length;
    const ecc = remainder(chunk, generator);
    if (i < shortBlocks) { chunk.push(0); }
    blocks.push(chunk.concat(ecc));
  }
  const codewords: number[] = [];
  for (let i = 0; i < blocks[0]!.length; i += 1) {
    blocks.forEach((block, j) => {
      if (i !== shortLength - eccLength || j >= shortBlocks) { codewords.push(block[i]!); }
    });
  }

  // Function patterns.
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (x: number, y: number, dark: boolean) => { modules[y]![x] = dark; reserved[y]![x] = true; };
  for (let i = 0; i < size; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        const x = cx + dx; const y = cy + dy;
        if (x >= 0 && x < size && y >= 0 && y < size) { set(x, y, distance !== 2 && distance !== 4); }
      }
    }
  }
  const aligned = alignmentPositions(version, size);
  aligned.forEach((ax, i) => aligned.forEach((ay, j) => {
    const last = aligned.length - 1;
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) { return; }
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) { set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }
    }
  }));
  const drawFormat = (mask: number) => {
    const value = (LEVEL_M << 3) | mask;
    let rem = value;
    for (let i = 0; i < 10; i += 1) { rem = (rem << 1) ^ ((rem >>> 9) * 0x537); }
    const format = ((value << 10) | rem) ^ 0x5412;
    for (let i = 0; i <= 5; i += 1) { set(8, i, bit(format, i)); }
    set(8, 7, bit(format, 6)); set(8, 8, bit(format, 7)); set(7, 8, bit(format, 8));
    for (let i = 9; i < 15; i += 1) { set(14 - i, 8, bit(format, i)); }
    for (let i = 0; i < 8; i += 1) { set(size - 1 - i, 8, bit(format, i)); }
    for (let i = 8; i < 15; i += 1) { set(8, size - 15 + i, bit(format, i)); }
    set(8, size - 8, true);
  };
  drawFormat(0);
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i += 1) { rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25); }
    const info = (version << 12) | rem;
    for (let i = 0; i < 18; i += 1) {
      const a = size - 11 + (i % 3); const b = Math.floor(i / 3);
      set(a, b, bit(info, i)); set(b, a, bit(info, i));
    }
  }

  // Codewords in the zigzag order.
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) { right = 5; }
    for (let vertical = 0; vertical < size; vertical += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vertical : vertical;
        if (!reserved[y]![x] && index < codewords.length * 8) {
          modules[y]![x] = bit(codewords[index >>> 3]!, 7 - (index & 7));
          index += 1;
        }
      }
    }
  }

  const masked = (mask: number): boolean[][] => modules.map((row, y) => row.map((dark, x) => {
    if (reserved[y]![x]) { return dark; }
    const invert = [
      (x + y) % 2 === 0, y % 2 === 0, x % 3 === 0, (x + y) % 3 === 0,
      (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, ((x * y) % 2) + ((x * y) % 3) === 0,
      (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
    ][mask]!;
    return dark !== invert;
  }));
  let best: boolean[][] | null = null;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    drawFormat(mask);
    const candidate = masked(mask);
    const score = penalty(candidate);
    if (score < bestPenalty) { best = candidate; bestPenalty = score; }
  }
  const chosen = best!;
  return { size, isDark: (row, column) => chosen[row]![column]! };
}

/** Rules 1, 2 and 4 of the standard's mask penalty; any mask decodes, this only aids scanning. */
function penalty(modules: boolean[][]): number {
  const size = modules.length;
  let result = 0;
  let dark = 0;
  for (let a = 0; a < size; a += 1) {
    for (const line of [(i: number) => modules[a]![i]!, (i: number) => modules[i]![a]!]) {
      let run = 1;
      for (let i = 1; i <= size; i += 1) {
        if (i < size && line(i) === line(i - 1)) { run += 1; continue; }
        if (run >= 5) { result += run - 2; }
        run = 1;
      }
    }
    for (let b = 0; b < size; b += 1) {
      if (modules[a]![b]) { dark += 1; }
      if (a + 1 < size && b + 1 < size) {
        const color = modules[a]![b];
        if (color === modules[a]![b + 1] && color === modules[a + 1]![b] && color === modules[a + 1]![b + 1]) { result += 3; }
      }
    }
  }
  const total = size * size;
  return result + Math.ceil(Math.abs(dark * 20 - total * 10) / total - 1) * 10;
}
