import {
  LAND_MASK_COLS,
  LAND_MASK_INITIAL_BIT,
  LAND_MASK_RLE,
  LAND_MASK_ROWS,
} from './landMaskData';

let decodedBitset: Uint8Array | null = null;

/**
 * Decodes the RLE-compressed 0.25° Earth land mask once per isolate into a
 * compact 129.6 KB packed bitset (1 bit per cell). Subsequent lookups are O(1).
 */
function getLandBitset(): Uint8Array {
  if (decodedBitset) return decodedBitset;

  const totalCells = LAND_MASK_COLS * LAND_MASK_ROWS;
  const bitset = new Uint8Array(Math.ceil(totalCells / 8));
  let bit = LAND_MASK_INITIAL_BIT;
  let cellIdx = 0;

  let start = 0;
  const len = LAND_MASK_RLE.length;
  while (start < len && cellIdx < totalCells) {
    let comma = LAND_MASK_RLE.indexOf(',', start);
    if (comma === -1) comma = len;
    const run = parseInt(LAND_MASK_RLE.slice(start, comma), 36);
    if (bit === 1 && run > 0) {
      const end = Math.min(totalCells, cellIdx + run);
      for (let i = cellIdx; i < end; i++) {
        bitset[i >> 3] |= 1 << (i & 7);
      }
    }
    cellIdx += run;
    bit ^= 1;
    start = comma + 1;
  }

  decodedBitset = bitset;
  return bitset;
}

/**
 * O(1) offline land check backed by Natural Earth 50m land minus major lakes (0.25° grid).
 * Zero network calls, zero allocations per call — safe for 100k+ concurrent players.
 */
export function isLandCoordinate(lat: number, lng: number): boolean {
  if (
    typeof lat !== 'number' ||
    typeof lng !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -85 ||
    lat > 85 ||
    lng < -180 ||
    lng > 180
  ) {
    return false;
  }

  const bitset = getLandBitset();
  const normLng = (((lng + 180) % 360) + 360) % 360;
  const col = Math.min(LAND_MASK_COLS - 1, Math.floor(normLng * 4));
  const row = Math.max(0, Math.min(LAND_MASK_ROWS - 1, Math.floor((90 - lat) * 4)));
  const idx = row * LAND_MASK_COLS + col;
  return (bitset[idx >> 3] & (1 << (idx & 7))) !== 0;
}
