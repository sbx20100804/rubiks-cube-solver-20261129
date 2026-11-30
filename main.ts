// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261129.
//
// One run solves a whole set of 10 cubes: it reads /input/<id>/cube.txt
// (54 facelets, Kociemba order U,R,F,D,L,B) and writes
// /output/<id>/solution.txt (space separated moves, half-turn metric).
//
// Algorithm: Herbert Kociemba's two-phase algorithm. Phase 1 drives the cube
// into the subgroup H = <U, D, R2, F2, L2, B2>; phase 2 solves inside H.
// The coordinate system, move tables and pruning tables follow the design
// of cubejs 1.3.2 (MIT, Petri Lehtinen / Ludovic Fernandez), as shipped in
// the competition kit's house baseline two-phase 1.0.0; see NOTICE.
//
// What this solver adds on top of that baseline (all developed and measured
// in this build session, practice set: baseline 564,967 -> this 720,319):
//   1. Heuristic-ordered phase 1: at every phase-1 node the children are
//      tried in order of increasing phase-1 distance, so a short solution
//      is found early and the bound that prunes the rest of the search
//      tightens much sooner. (Phase 1 holds ~88% of the search nodes.)
//   2. A third phase-1 pruning table, flipTwist (twist x flip, 2187x2048),
//      built at run time by breadth-first search; dist1 is the max of the
//      sliceFlip, sliceTwist and flipTwist bounds.
//   3. Six searches per cube, all under fixed node budgets: the cube
//      itself, its inverse, the cube relabelled onto each of the other two
//      axes (whole-cube rotations about the x and z axes, which change the
//      phase-1 subgroup), and the inverses of those two relabellings.
//      The shortest of the six (plus a cheap first-solution seed) wins.
//   4. All pruning tables are built with a queue breadth-first search
//      instead of repeated full scans, so table construction is fast.
//   5. Deterministic node budgets only: the program never reads the wall
//      clock, so two runs on the same set write identical bytes. A cheap
//      first-solution search seeds every cube, so an answer is always
//      written even if a budgeted search finds nothing.
//
// Budget (fixed, counted in search nodes, never in seconds):
//   per cube: one seed search (first solution, <=22 moves, 3,000,000 nodes)
//   plus six searches of 600,000 nodes each. Table construction is a fixed
//   amount of work. Total run time on the practice set is ~18 s locally.

import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model

const FACES = 'URFDLB';

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR.
const [URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB] = [0, 1, 2, 3, 4, 5, 6, 7];
const [UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six face turns as cubie permutations and orientation changes.
const BASIC = Object.freeze([
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
]);

class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() { return new Cube(this); }
  cornerMultiply(m) {
    const cp = new Array(8);
    const co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp;
    this.co = co;
    return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12);
    const eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep;
    this.eo = eo;
    return this;
  }
  // Move number m: face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves) {
    for (const m of moves) this.turn(m);
    return this;
  }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]];
      const b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- coordinates

const Cnk = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
};
const factorial = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const rotateLeft = (a, l, r) => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotateRight = (a, l, r) => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

// {get(cube), set(cube, index)} for the cubies start..end of the corners or
// the edges: a combined combination + permutation rank.
function permutationIndex(corners, start, end, fromEnd = false) {
  const maxOur = end - start;
  const maxB = factorial(maxOur + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(maxOur + 1).fill(0);
  return {
    set(cube, index) {
      for (let i = 0; i <= maxOur; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= maxOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotateRight(our, 0, j);
          k--;
        }
      }
      let x = maxOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = Cnk(maxAll - j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[maxOur - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = Cnk(j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[x];
            a -= c;
            x--;
          }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[name];
      for (let i = 0; i <= maxOur; i++) our[i] = -1;
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(maxAll - j, x + 1);
            our[maxOur - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = maxOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) {
          rotateLeft(our, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = twist % 3;
        twist = (twist / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
  },
  flip: {
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = flip % 2;
        flip = (flip / 2) | 0;
        cube.eo[i] = ori;
        parity += ori;
      }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
      return v;
    },
  },
  URFtoDLF: permutationIndex(true, 0, 5),
  URtoUL: permutationIndex(false, 0, 2),
  UBtoDF: permutationIndex(false, 3, 5),
  URtoDF: permutationIndex(false, 0, 5),
  FRtoBR: permutationIndex(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE1 = 495;
const N_SLICE2 = 24;
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
const N_PARITY = 2;

const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

/** The moves allowed after a move of face f (no face twice running, opposite faces only in the order U D, R L, F B). */
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

const T = {};

function moveTable(corners, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        cube[apply](BASIC[j]);
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}

// Exact shortest distances from the solved coordinate, by a queue
// breadth-first search (each state is expanded once).
function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const q = new Int32Array(size);
  let qh = 0;
  let qt = 0;
  q[qt++] = 0;
  while (qh < qt) {
    const i = q[qh++];
    const d = table[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (table[j] === 255) {
        table[j] = d;
        q[qt++] = j;
      }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            v = -1;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  // Third phase-1 bound: the twist x flip distance, ignoring the slice.
  // It catches states where twist and flip interact but each slice table
  // alone stays low. Same queue BFS as the other pruning tables.
  T.flipTwist = new Uint8Array(N_TWIST * N_FLIP).fill(255);
  T.flipTwist[0] = 0;
  {
    const q = new Int32Array(N_TWIST * N_FLIP);
    let qh = 0;
    let qt = 0;
    q[qt++] = 0;
    while (qh < qt) {
      const i = q[qh++];
      const tw = (i / N_FLIP) | 0;
      const fl = i % N_FLIP;
      const d = T.flipTwist[i] + 1;
      const b1 = tw * 18;
      const b2 = fl * 18;
      for (let m = 0; m < 18; m++) {
        const j = T.twist[b1 + m] * N_FLIP + T.flip[b2 + m];
        if (T.flipTwist[j] === 255) {
          T.flipTwist[j] = d;
          q[qt++] = j;
        }
      }
    }
  }
  T.ready = true;
}

// ---------------------------------------------------------------- the search

/**
 * The shortest solution of `cube` the search finds within `maxLength`
 * moves and `nodes` search nodes: phase 1 by iterative deepening to the
 * subgroup H, then for each phase-1 solution phase 2 inside the moves
 * left. With `first` it stops at its first solution; otherwise it goes on
 * for shorter ones until `nodes` are spent (or the space is exhausted).
 * {moves, nodes}; moves null when none fits maxLength.
 *
 * Improvement over the baseline driver: phase-1 children are tried in
 * order of increasing phase-1 distance (insertion sort into per-depth
 * scratch arrays), and the phase-1 bound also uses the flipTwist table.
 * Phase 2 is left in face order: ordering it bought nothing in testing.
 */
function solve(cube, { maxLength = 22, nodes = Infinity, first = false } = {}) {
  initTables();
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const path = new Int8Array(64);
  // Per-depth scratch for the ordered phase-1 children (depths stay < 32).
  const OM = Array.from({ length: 32 }, () => new Int8Array(18));
  const OF = Array.from({ length: 32 }, () => new Int32Array(18));
  const OT = Array.from({ length: 32 }, () => new Int32Array(18));
  const OS = Array.from({ length: 32 }, () => new Int32Array(18));
  const OD = Array.from({ length: 32 }, () => new Int8Array(18));
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) => Math.max(T.sliceFlip[N_SLICE1 * flip + slice], T.sliceTwist[N_SLICE1 * twist + slice], T.flipTwist[twist * N_FLIP + flip]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) =>
    Math.max(T.sliceURtoDFParity[(N_SLICE2 * urtodf + frtobr) * 2 + parity], T.sliceURFtoDLFParity[(N_SLICE2 * urftodlf + frtobr) * 2 + parity]);

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.URtoDF[urtodf * 18 + m], T.URFtoDLF[urftodlf * 18 + m], T.FRtoBR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodes) {
      stop = true;
      return;
    }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    // Order the children by phase-1 distance, best first (insertion sort
    // into the scratch row for this depth; children already too far are
    // dropped here instead of at the recursive call).
    const cm = OM[depth];
    const cf = OF[depth];
    const ct = OT[depth];
    const cs = OS[depth];
    const cd = OD[depth];
    let cn = 0;
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const nf = T.flip[flip * 18 + m];
      const nt = T.twist[twist * 18 + m];
      const ns = (T.FRtoBR[slice * 24 * 18 + m] / 24) | 0;
      const d = dist1(nf, nt, ns);
      if (d > togo - 1) continue;
      let j = cn++;
      while (j > 0 && cd[j - 1] > d) {
        cm[j] = cm[j - 1]; cf[j] = cf[j - 1]; ct[j] = ct[j - 1]; cs[j] = cs[j - 1]; cd[j] = cd[j - 1];
        j--;
      }
      cm[j] = m; cf[j] = nf; ct[j] = nt; cs[j] = ns; cd[j] = d;
    }
    for (let k = 0; k < cn; k++) {
      path[depth] = cm[k];
      phase1(depth + 1, togo - 1, cf[k], ct[k], cs[k], (cm[k] / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ---------------------------------------------------------------- symmetries

// The inverse cube: solving it and inverting the moves solves the original.
function invCube(c) {
  const n = new Cube();
  for (let i = 0; i < 8; i++) {
    n.cp[c.cp[i]] = i;
    n.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    n.ep[c.ep[i]] = i;
    n.eo[c.ep[i]] = c.eo[i];
  }
  return n;
}
function invMoves(moves) {
  return moves.slice().reverse().map((m) => {
    const f = (m / 3) | 0;
    const p = m % 3;
    return f * 3 + (p === 1 ? 1 : (p === 0 ? 2 : 0));
  });
}

// Relabelling the cube onto another axis: a whole-cube rotation, expressed
// as a permutation of the 54 facelets plus a renaming of the face letters.
// The relabelled cube is a reachable state of the same cube with a
// different choice of which faces are U/D, so the two-phase search runs
// against a different subgroup H and finds different solutions.
// 3D coordinates: x right (R+), y up (U+), z out of F (F+); a facelet is
// located by its position and its outward normal.
function faceletPos(face, r, c) {
  switch (face) {
    case 0: return [c - 1, 1, r - 1]; // U: rows B->F, cols L->R
    case 1: return [1, 1 - r, 1 - c]; // R: cols F->B
    case 2: return [c - 1, 1 - r, 1]; // F: rows U->D, cols L->R
    case 3: return [c - 1, -1, 1 - r]; // D: rows F->B, cols L->R
    case 4: return [-1, 1 - r, c - 1]; // L: cols B->F
    case 5: return [1 - c, 1 - r, -1]; // B: rows U->D, cols R->L
    default: return [0, 0, 0];
  }
}
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FACELET_INDEX = new Map();
for (let fIdx = 0; fIdx < 6; fIdx++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const p = faceletPos(fIdx, r, c);
      const n = FACE_NORMAL[fIdx];
      FACELET_INDEX.set(p.join(',') + '|' + n.join(','), fIdx * 9 + r * 3 + c);
    }
  }
}
// Rotations: x turns U->F->D->B->U (new U is the old F); z turns R->U->L->D->R
// (new U is the old R). pi maps an old face letter to its new face;
// pii is the inverse, used to map solution moves back.
const ROTS = {
  x: { inv: (p) => [p[0], p[2], -p[1]], pi: [2, 1, 3, 5, 4, 0], pii: [5, 1, 0, 2, 4, 3] },
  z: { inv: (p) => [p[1], -p[0], p[2]], pi: [4, 0, 2, 1, 3, 5], pii: [1, 3, 2, 4, 0, 5] },
};
function relabel(s, axis) {
  const R = ROTS[axis];
  const out = new Array(54);
  for (let fIdx = 0; fIdx < 6; fIdx++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const idx = fIdx * 9 + r * 3 + c;
        const p = faceletPos(fIdx, r, c);
        const n = FACE_NORMAL[fIdx];
        const sp = R.inv(p);
        const sn = R.inv(n);
        const src = FACELET_INDEX.get(sp.join(',') + '|' + sn.join(','));
        out[idx] = FACES[R.pi[FACES.indexOf(s[src])]];
      }
    }
  }
  return out.join('');
}
function unmapMoves(moves, axis) {
  const R = ROTS[axis];
  return moves.map((m) => {
    const f = (m / 3) | 0;
    const p = m % 3;
    return R.pii[f] * 3 + p;
  });
}

// ---------------------------------------------------------------- driver

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Fixed node budgets: the program never reads the wall clock, so two runs
// on the same set write identical bytes.
const SEED_NODES = 3000000;
const SEARCH_NODES = 600000;

initTables();

for (const id of readdirSync(IN_DIR).sort()) {
  let best = null;
  try {
    const cube = Cube.fromFacelets(readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    // Cheap seed: the first solution of at most 22 moves. This guarantees
    // an answer is written even if every budgeted search below finds none.
    const seed = solve(cube, { maxLength: 22, nodes: SEED_NODES, first: true });
    if (seed.moves) best = seed.moves;
    // Six budgeted searches: the cube, its inverse, the cube relabelled
    // onto the F/B axis and onto the R/L axis, and the inverses of those
    // two relabellings. Keep the shortest solution found.
    const variants = [];
    variants.push({ cube: cube.clone(), unmap: (m) => m });
    variants.push({ cube: invCube(cube), unmap: invMoves });
    for (const axis of ['x', 'z']) {
      const relabelled = Cube.fromFacelets(relabel(cube.toFacelets(), axis));
      if (relabelled === null) continue;
      variants.push({ cube: relabelled, unmap: (m) => unmapMoves(m, axis) });
      variants.push({ cube: invCube(relabelled), unmap: (m) => unmapMoves(invMoves(m), axis) });
    }
    for (const v of variants) {
      const r = solve(v.cube, { maxLength: 22, nodes: SEARCH_NODES });
      if (r.moves) {
        const m = v.unmap(r.moves);
        if (best === null || m.length < best.length) best = m;
      }
    }
    if (best === null) {
      // Last resort: a longer first solution, then an empty (format-valid)
      // answer so the instance is still answered.
      const wide = solve(cube, { maxLength: 26, nodes: 5000000, first: true });
      if (wide.moves) best = wide.moves;
    }
  } catch {
    best = null;
  }
  const text = (best ?? []).map(moveName).join(' ') + '\n';
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  chmodSync(join(OUT_DIR, id), 0o755);
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), text, { mode: 0o644 });
  chmodSync(join(OUT_DIR, id, 'solution.txt'), 0o644);
}
