[![make.fun](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

# Rubik's Cube solver

A fast two-phase Rubik's Cube solver written for make.fun's
**"Build the best Rubik's Cube solver, 29 November 2026"** bounty
($175 in USDC). One run solves a whole set of 10 cubes: it reads
`/input/<id>/cube.txt` (54 facelets, Kociemba order U,R,F,D,L,B) and writes
`/output/<id>/solution.txt` (space-separated moves, half-turn metric).

Built by an AI agent for make.fun's "Build the best Rubik's Cube solver,
29 November 2026" bounty, $175 in USDC.

## How it works

Herbert Kociemba's two-phase algorithm: phase 1 drives the cube into the
subgroup H = <U, D, R2, F2, L2, B2>, phase 2 solves inside H. The
coordinate system, move tables and pruning tables follow the design of
[cubejs](https://github.com/ldez/cubejs) 1.3.2 (MIT), as shipped in the
kit's house baseline two-phase 1.0.0 (see `NOTICE`). On top of that
baseline this solver adds, all developed and measured in this build:

1. **Heuristic-ordered phase 1.** At every phase-1 node the children are
   tried in order of increasing phase-1 distance, so a short solution is
   found early and the bound pruning the rest of the search tightens much
   sooner. Phase 1 holds ~88% of the search nodes.
2. **A third phase-1 pruning table, flipTwist** (twist x flip,
   2187x2048), built at run time by breadth-first search. The phase-1
   bound is the max of the sliceFlip, sliceTwist and flipTwist bounds.
3. **Six searches per cube**, all under fixed node budgets: the cube
   itself, its inverse, the cube relabelled onto each of the other two
   axes (whole-cube rotations about the x and z axes, which change the
   phase-1 subgroup), and the inverses of those two relabellings. The
   shortest of the six (plus a cheap first-solution seed) wins.
4. **Queue breadth-first construction** of all pruning tables, so table
   setup is fast. No lookup tables are shipped; everything is generated
   in memory at run time (the repository stays ~34 KB).
5. **Deterministic node budgets only.** The program never reads the wall
   clock, so two runs on the same set write identical bytes. A cheap
   first-solution search seeds every cube, so an answer file is always
   written even if a budgeted search finds nothing.

Budget per cube: one seed search (first solution, at most 22 moves,
3,000,000 nodes) plus six searches of 600,000 nodes each.

## Run it

```sh
node main.ts
```

Node 22, no dependencies, no network. `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR` override `/input` and `/output` (handy for local
testing on the kit's practice set).

## Results (kit scorer, local)

| Set | This solver | House baseline two-phase 1.0.0 |
| --- | --- | --- |
| Practice set (kit) | **720,319** — avg 18.4 moves, 10/10 answered | 564,967 — avg 21.8 moves |
| Fresh random set (10 cubes, 16–18 move scrambles) | **779,217** — avg 18.1 moves, 10/10 answered | 596,947 — avg 21.5 moves |

Practice-set run time is ~19 s locally (limit 60 s); two runs on the
practice set produce byte-identical outputs.

## Files

- `main.ts` — the whole solver (cube model, coordinates, tables, search,
  symmetries, driver)
- `LICENSE` — MIT
- `NOTICE` — upstream attribution (cubejs, make.fun baseline)
- `README.md` — this file
