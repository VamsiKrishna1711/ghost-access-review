/** Voxel ghost model as plain data: no React, no three.js. */
export type Voxel = { x: number; y: number; z: number; eye: boolean };

const RX = 5.4;
const RZ = 4.4;
const DOME_Y = 8;
const DOME_H = 5.4;
export const GHOST_HEIGHT = 14;

function solid(x: number, y: number, z: number): boolean {
  if (y < 0 || y >= GHOST_HEIGHT) return false;
  const ring = (x / RX) ** 2 + (z / RZ) ** 2;
  if (y >= DOME_Y) return ring + ((y - DOME_Y) / DOME_H) ** 2 <= 1;
  if (ring > 1) return false;
  // Scalloped hem: three notches cut into the bottom two rows.
  const col = x + 5;
  if (y === 0) return col % 4 === 0 || col % 4 === 1 || col === 10;
  if (y === 1) return col % 4 !== 3;
  return true;
}

/** Surface voxels only (anything with an exposed face), with the two eyes marked. */
export function buildGhostVoxels(): Voxel[] {
  const out: Voxel[] = [];
  const eyeCols = new Set([-3, -2, 2, 3]);
  for (let x = -6; x <= 6; x++) {
    for (let y = 0; y < GHOST_HEIGHT; y++) {
      for (let z = -5; z <= 5; z++) {
        if (!solid(x, y, z)) continue;
        const exposed =
          !solid(x + 1, y, z) ||
          !solid(x - 1, y, z) ||
          !solid(x, y + 1, z) ||
          !solid(x, y - 1, z) ||
          !solid(x, y, z + 1) ||
          !solid(x, y, z - 1);
        if (!exposed) continue;
        const front = !solid(x, y, z + 1);
        out.push({ x, y, z, eye: front && eyeCols.has(x) && y >= 7 && y <= 9 });
      }
    }
  }
  return out;
}
