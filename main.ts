// Rubik's Cube solver — Kociemba two-phase IDA*, written from scratch.
// Node 22, standard library only. Deterministic: all budgets are node counts,
// never the wall clock. Reads /input/<id>/cube.txt, writes /output/<id>/solution.txt.
//
// Design (mine, not copied from any solver):
//  - Cubie model (cp/co/ep/eo) with the 6 face turns as defined by the bounty spec.
//  - Kociemba coordinates: twist (3^7), flip (2^11), slice C(12,4), corner perm (8!),
//    UD-edge perm (8!), E-slice perm (4!). Move + pruning tables built by BFS at startup.
//  - Phase 1 (IDA*): reach twist=flip=slice=0. Phase 2 (IDA*, optimal): finish with the
//    10 moves U,U2,U',D,D2,D',R2,L2,F2,B2.
//  - Total-length-bounded search: find a solution of length <= maxLen, then keep trying
//    maxLen-1, maxLen-2, ... while the node budget lasts. Several deterministic seeds
//    (move-order rotations + solving the inverse cube) diversify the endpoints.
//  - Move-order rule (Kociemba): never repeat a face; of an opposite-face pair only the
//    lower-numbered face may come first (U before D, R before L, F before B). Every
//    sequence can be rewritten into this form at no extra length, so nothing is lost.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
// Corner positions: URF UFL ULB UBR DFR DLF DBL DRB (0..7).
// Edge positions:   UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// The six face turns, as cubie permutations + orientation deltas (bounty spec).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
// Move number m = face*3 + power (0 = quarter CW, 1 = half, 2 = quarter CCW).
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const invMove = (m: number): number => (m - (m % 3)) + (m % 3 === 0 ? 2 : m % 3 === 2 ? 0 : 1);
// Phase-2 moves only: U,U2,U',D,D2,D',R2,L2,F2,B2.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
// All 18 moves, face-major order.
const ALLMOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
const solvedCubie = (): Cubie => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

// Apply one BASIC face turn (face 0..5) to a cubie, in place on copies.
function applyFace(c: Cubie, face: number): Cubie {
  const b = BASIC[face];
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let to = 0; to < 8; to++) { const f = b.cp[to]; cp[to] = c.cp[f]; co[to] = (c.co[f] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const f = b.ep[to]; ep[to] = c.ep[f]; eo[to] = (c.eo[f] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
function applyMove(c: Cubie, m: number): Cubie {
  let out = c;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) out = applyFace(out, (m / 3) | 0);
  return out;
}

// ---- facelet string <-> cubie (Kociemba order, spec) ----
const fidx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}
function toFacelets(c: Cubie): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}
function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function invertCubie(c: Cubie): Cubie {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}

// ---- coordinates ----
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = (() => {
  const b: number[][] = [];
  for (let n = 0; n <= 12; n++) { b.push(new Array(13).fill(0)); b[n][0] = 1; for (let k = 1; k <= n; k++) b[n][k] = b[n - 1][k - 1] + b[n - 1][k]; }
  return b;
})();

function twistOf(co: number[]): number {
  let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t;
}
function twistToCo(t: number, co: number[]): void {
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
function flipOf(eo: number[]): number {
  let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f;
}
function flipToEo(f: number, eo: number[]): void {
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; s += eo[i]; f = (f / 2) | 0; }
  eo[11] = s % 2;
}
// Slice: combination rank of the 4 positions holding E-slice edges (ep 8..11),
// centred so the solved state (edges at positions 8,9,10,11) is 0.
function sliceOf(ep: number[]): number {
  let r = 0; let k = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { r += BINOM[i][k + 1]; k++; }
  return 494 - r;
}
function sliceToPos(s: number, pos: number[]): void {
  let raw = 494 - s;
  let k = 4;
  for (let i = 11; i >= 0; i--) {
    if (raw >= BINOM[i][k]) { raw -= BINOM[i][k]; pos[--k] = i; if (k === 0) break; }
  }
}
function permToIndex(p: number[], n: number): number {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function indexToPerm(idx: number, n: number, p: number[]): void {
  const avail = new Array(n);
  for (let i = 0; i < n; i++) avail[i] = i;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0; idx -= q * f;
    p[i] = avail[q]; avail.splice(q, 1);
  }
}
function cornerOf(cp: number[]): number { return permToIndex(cp, 8); }
function udEdgeOf(ep: number[]): number { return permToIndex(ep.slice(0, 8), 8); }
function eSliceOf(ep: number[]): number {
  const p = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
  return permToIndex(p, 4);
}

// ---- move tables + pruning tables (built once at startup) ----
const NTW = 2187, NFL = 2048, NSL = 495, NCP = 40320, NUD = 40320, NES = 24;
let twistMove: Int32Array, flipMove: Int32Array, sliceMove: Int32Array;
let cornerMove: Int32Array, udEdgeMove: Int32Array, eSliceMove: Int32Array;
let twistFlip: Uint8Array, sliceTwist: Uint8Array, sliceFlip: Uint8Array;
let cornerSlice: Uint8Array, udEdgeSlice: Uint8Array;

function buildMoveTables(): void {
  twistMove = new Int32Array(NTW * 18);
  flipMove = new Int32Array(NFL * 18);
  sliceMove = new Int32Array(NSL * 18);
  cornerMove = new Int32Array(NCP * 18);
  udEdgeMove = new Int32Array(NUD * 18);
  eSliceMove = new Int32Array(NES * 18);
  const co = new Array(8); const eo = new Array(12);
  const pos = new Array(4); const p8 = new Array(8); const p4 = new Array(4);
  // Twist / flip / slice: decode coordinate, apply each of the 18 moves, re-encode.
  for (let t = 0; t < NTW; t++) {
    twistToCo(t, co);
    const base = solvedCubie(); base.co = co.slice();
    for (let m = 0; m < 18; m++) { const c2 = applyMove(base, m); twistMove[t * 18 + m] = twistOf(c2.co); }
  }
  for (let f = 0; f < NFL; f++) {
    flipToEo(f, eo);
    const base = solvedCubie(); base.eo = eo.slice();
    for (let m = 0; m < 18; m++) { const c2 = applyMove(base, m); flipMove[f * 18 + m] = flipOf(c2.eo); }
  }
  for (let s = 0; s < NSL; s++) {
    sliceToPos(s, pos);
    const base = solvedCubie();
    for (let k = 0; k < 4; k++) base.ep[pos[k]] = 8 + k;
    // Fill the other 8 positions with UD edges 0..7 in order.
    const used = new Set(pos);
    let nxt = 0;
    for (let i = 0; i < 12; i++) if (!used.has(i)) base.ep[i] = nxt++;
    for (let m = 0; m < 18; m++) { const c2 = applyMove(base, m); sliceMove[s * 18 + m] = sliceOf(c2.ep); }
  }
  // Corner perm / UD-edge perm / E-slice perm.
  for (let c = 0; c < NCP; c++) {
    indexToPerm(c, 8, p8);
    const base = solvedCubie(); base.cp = p8.slice();
    for (let m = 0; m < 18; m++) { const c2 = applyMove(base, m); cornerMove[c * 18 + m] = cornerOf(c2.cp); }
  }
  // UD-edge and E-slice perms are only defined inside G1 (slice = 0), so their move
  // tables are built for the 10 phase-2 moves only; other entries are never read.
  for (let u = 0; u < NUD; u++) {
    indexToPerm(u, 8, p8);
    const base = solvedCubie();
    for (let i = 0; i < 8; i++) base.ep[i] = p8[i];
    for (let i = 8; i < 12; i++) base.ep[i] = i;
    for (const m of P2MOVES) { const c2 = applyMove(base, m); udEdgeMove[u * 18 + m] = udEdgeOf(c2.ep); }
  }
  for (let e = 0; e < NES; e++) {
    indexToPerm(e, 4, p4);
    const base = solvedCubie();
    for (let i = 0; i < 4; i++) base.ep[8 + i] = 8 + p4[i];
    for (const m of P2MOVES) { const c2 = applyMove(base, m); eSliceMove[e * 18 + m] = eSliceOf(c2.ep); }
  }
}

// BFS over a pair coordinate. next(state, move) -> state. Returns Uint8Array depths (255 = unvisited).
function bfsPair(nA: number, nB: number, moveA: Int32Array, moveB: Int32Array, moves: number[]): Uint8Array {
  const n = nA * nB;
  const dist = new Uint8Array(n).fill(255);
  const q = new Int32Array(n);
  let qh = 0, qt = 0;
  dist[0] = 0; q[qt++] = 0;
  while (qh < qt) {
    const s = q[qh++];
    const a = (s / nB) | 0, b = s % nB;
    const d = dist[s] + 1;
    for (const m of moves) {
      const ns = moveA[a * 18 + m] * nB + moveB[b * 18 + m];
      if (dist[ns] === 255) { dist[ns] = d; q[qt++] = ns; }
    }
  }
  return dist;
}

function buildPruningTables(): void {
  twistFlip = bfsPair(NTW, NFL, twistMove, flipMove, ALLMOVES);
  sliceTwist = bfsPair(NSL, NTW, sliceMove, twistMove, ALLMOVES);
  sliceFlip = bfsPair(NSL, NFL, sliceMove, flipMove, ALLMOVES);
  cornerSlice = bfsPair(NCP, NES, cornerMove, eSliceMove, P2MOVES);
  udEdgeSlice = bfsPair(NUD, NES, udEdgeMove, eSliceMove, P2MOVES);
}

// ---- search ----
const BUDGET_OUT = {};
let nodes = 0;       // nodes used by the current cube
let nodeLimit = 0;   // per-cube node budget
let totalNodes = 0;  // nodes used across the whole set
let globalNodeLimit = 220_000_000;

function checkBudget(): void {
  // Hard cap is per-cube only: every cube must at least get its first solution, even
  // late in the set. The global cap only gates the improvement loop (soft).
  if (nodes >= nodeLimit) throw BUDGET_OUT;
}

// Opposite face of f (0..5): (f+3)%6. A move is forbidden after prevFace when it repeats
// the face, or when it is the opposite face with a smaller number (canonical order).
function moveAllowed(face: number, prevFace: number): boolean {
  if (prevFace < 0) return true;
  if (face === prevFace) return false;
  if ((face + 3) % 6 === prevFace && face < prevFace) return false;
  return true;
}

type Coords = { tw: number; fl: number; sl: number; cp: number; ud: number; es: number };
function coordsOf(c: Cubie): Coords {
  return {
    tw: twistOf(c.co), fl: flipOf(c.eo), sl: sliceOf(c.ep),
    cp: cornerOf(c.cp), ud: udEdgeOf(c.ep), es: eSliceOf(c.ep),
  };
}

// Phase-2 optimal search from a G1 state. Returns the move list or null.
function solvePhase2(cp: number, ud: number, es: number, limit: number, order: number[]): number[] | null {
  const h0 = Math.max(cornerSlice[cp * NES + es], udEdgeSlice[ud * NES + es]);
  const path: number[] = [];
  for (let d = h0; d <= limit; d++) {
    if (dfs2(cp, ud, es, 0, d, -1, path, order)) return path.slice();
  }
  return null;
}
function dfs2(cp: number, ud: number, es: number, depth: number, maxDepth: number, prevFace: number, path: number[], order: number[]): boolean {
  nodes++; totalNodes++; checkBudget();
  if (depth === maxDepth) return cp === 0 && ud === 0 && es === 0;
  const h = Math.max(cornerSlice[cp * NES + es], udEdgeSlice[ud * NES + es]);
  if (depth + h > maxDepth) return false;
  for (const m of order) {
    const face = (m / 3) | 0;
    if (!moveAllowed(face, prevFace)) continue;
    path.push(m);
    if (dfs2(cornerMove[cp * 18 + m], udEdgeMove[ud * 18 + m], eSliceMove[es * 18 + m], depth + 1, maxDepth, face, path, order)) return true;
    path.pop();
  }
  return false;
}

// Bounded-total search: a solution of length <= maxLen from `start`, or null.
// Enumerates phase-1 depths ascending; for each endpoint replays the phase-1 path on
// the start cube to get the true G1 state, then runs optimal phase 2.
// (Only twist/flip/slice are tracked inside phase 1: the UD-edge and E-slice perms
// are meaningless outside G1, so they are recovered by replay, never tracked.)
function searchBounded(startCube: Cubie, maxLen: number, order1: number[], order2: number[], maxEndpoints: number): number[] | null {
  const start = coordsOf(startCube);
  const h1 = Math.max(
    twistFlip[start.tw * NFL + start.fl],
    sliceTwist[start.sl * NTW + start.tw],
    sliceFlip[start.sl * NFL + start.fl],
  );
  const d1max = Math.min(13, maxLen);
  for (let d1 = h1; d1 <= d1max; d1++) {
    // Collect up to K phase-1 endpoints at this depth, best (smallest phase-2 bound)
    // first: short totals come from endpoints whose phase-2 lower bound is small.
    const ends: { p1: number[]; cp: number; ud: number; es: number; h2: number }[] = [];
    const path: number[] = [];
    try {
      dfs1(start.tw, start.fl, start.sl, 0, d1, -1, path, order1, (p1) => {
        let end = startCube;
        for (const m of p1) end = applyMove(end, m);
        const cp = cornerOf(end.cp), ud = udEdgeOf(end.ep), es = eSliceOf(end.ep);
        const h2 = Math.max(cornerSlice[cp * NES + es], udEdgeSlice[ud * NES + es]);
        ends.push({ p1, cp, ud, es, h2 });
        return ends.length >= maxEndpoints;
      });
    } catch (e) {
      if (e !== BUDGET_OUT) throw e;
      // Budget out while collecting: try what we have, then give up this level.
    }
    ends.sort((a, b) => a.h2 - b.h2);
    for (const e of ends) {
      if (e.h2 > maxLen - d1) break;
      const p2 = solvePhase2(e.cp, e.ud, e.es, maxLen - d1, order2);
      if (p2) return e.p1.concat(p2);
    }
  }
  return null;
}
function dfs1(tw: number, fl: number, sl: number, depth: number, maxDepth: number, prevFace: number, path: number[], order: number[], onEnd: (p1: number[]) => boolean): boolean {
  nodes++; totalNodes++; checkBudget();
  if (depth === maxDepth) {
    if (tw === 0 && fl === 0 && sl === 0) return onEnd(path.slice());
    return false;
  }
  const h = Math.max(
    twistFlip[tw * NFL + fl],
    sliceTwist[sl * NTW + tw],
    sliceFlip[sl * NFL + fl],
  );
  if (depth + h > maxDepth) return false;
  for (const m of order) {
    const face = (m / 3) | 0;
    if (!moveAllowed(face, prevFace)) continue;
    path.push(m);
    if (dfs1(
      twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
      depth + 1, maxDepth, face, path, order, onEnd,
    )) return true;
    path.pop();
  }
  return false;
}

function rotateOrder(arr: number[], k: number): number[] {
  const n = arr.length; const r = ((k % n) + n) % n;
  return arr.slice(r).concat(arr.slice(0, r));
}

function solveCube(c: Cubie): number[] {
  if (isSolved(c)) return [];
  const inv = invertCubie(c);
  nodes = 0;
  const perCube = 22_000_000;
  nodeLimit = perCube;
  const orders = [0, 3, 6, 9, 12, 15].map((k) => ({ o1: rotateOrder(ALLMOVES, k), o2: rotateOrder(P2MOVES, k) }));
  const seeds = [];
  for (const o of orders) { seeds.push({ c, o, inv: false }); seeds.push({ c: inv, o, inv: true }); }
  let best: number[] | null = null;
  const runSeed = (seed: (typeof seeds)[number], maxLen: number, slice: number): number[] | null => {
    const saveLimit = nodeLimit;
    nodeLimit = nodes + slice;
    let sol: number[] | null = null;
    try {
      sol = searchBounded(seed.c, maxLen, seed.o.o1, seed.o.o2, 900);
    } catch (e) {
      if (e !== BUDGET_OUT) throw e;
      sol = null;
    }
    nodeLimit = saveLimit;
    if (!sol) return null;
    if (seed.inv) {
      // Invert the solution of the inverse cube: reverse order, invert each move.
      const out: number[] = [];
      for (let i = sol.length - 1; i >= 0; i--) out.push(invMove(sol[i]));
      return out;
    }
    return sol;
  };
  // First solution, generous cap.
  const first = runSeed(seeds[0], 24, 10_000_000);
  if (first) best = first;
  if (!best) {
    // Fallback: more budget on the first seed; a solution <= 24 always exists.
    const fb = runSeed(seeds[0], 24, 19_000_000);
    if (fb) best = fb;
  }
  if (!best) return []; // should never happen; an empty answer scores 0 but stays valid
  // Improvement loop: keep trying one move shorter, cycling seeds, until the cube is
  // short enough or its own budget is gone. (No shared global gate: every cube gets
  // the same per-cube budget, so late cubes are not starved by early ones.)
  let maxLen = best.length - 1;
  let seedIdx = 1;
  let failsAtLevel = 0;
  while (best.length > 17 && maxLen >= 15 && nodes < nodeLimit) {
    const seed = seeds[seedIdx % seeds.length]; seedIdx++;
    const sol = runSeed(seed, maxLen, 10_000_000);
    if (sol && sol.length <= maxLen) {
      best = sol;
      maxLen = best.length - 1;
      failsAtLevel = 0;
    } else {
      failsAtLevel++;
      if (failsAtLevel >= seeds.length) break;
    }
  }
  return best;
}

// ---- main ----
function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildMoveTables();
  buildPruningTables();
  const ids = readdirSync(I).sort();
  for (const id of ids) {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    let moves: number[] = [];
    if (cube) moves = solveCube(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

if (process.argv[1] && process.argv[1].endsWith('main.ts')) main();

export function getStats(): { nodes: number; totalNodes: number } { return { nodes, totalNodes }; }
export { fromFacelets, toFacelets, isSolved, coordsOf, buildMoveTables, buildPruningTables, solveCube, applyMove, moveName, twistMove, flipMove, sliceMove, cornerMove, udEdgeMove, eSliceMove, twistFlip, sliceTwist, sliceFlip, cornerSlice, udEdgeSlice, searchBounded, solvePhase2 };
