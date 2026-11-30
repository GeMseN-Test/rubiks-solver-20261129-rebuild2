# Rubik's Cube Solver — Two-Phase IDA* (rebuild 2)

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/GeMseN-Test/rubiks-solver-20261129-rebuild2.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/GeMseN-Test/rubiks-solver-20261129-rebuild2/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/GeMseN-Test/rubiks-solver-20261129-rebuild2/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

Entry for [Rubik's Cube Solver, 29 November 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) — one Node 22 program (`main.ts`, standard library only) that solves all 10 cubes of a set in one run, in the half-turn metric, deterministically.

## Score

**Grade-local (practice set): 685.918** — 10/10 answered, deterministic (L1 regrade reproduced byte for byte), ~17 s of the 60 s wall budget.

| cube | moves | par | points |
|------|------:|----:|-------:|
| i001 | 17 | 14 | 742.561 |
| i002 | 17 | 15 | 822.837 |
| i003 | 18 | 14 | 683.951 |
| i004 | 21 | 14 | 555.556 |
| i005 | 19 | 16 | 767.313 |
| i006 | 19 | 14 | 634.349 |
| i007 | 20 | 14 | 592.000 |
| i008 | 19 | 15 | 698.615 |
| i009 | 20 | 16 | 712.000 |
| i010 | 20 | 15 | 650.000 |

Mean solution length 19.0 moves. Previous entry ("Fair Plasma", rewrite) scored 662.198 at mean 19.7 — this rebuild is +23.7.

## How it works

Kociemba two-phase IDA*, written from scratch in one file:

- **Cubie model** (corner/edge permutation + orientation) with the six face turns as defined by the bounty spec.
- **Coordinates**: twist (3^7), flip (2^11), slice C(12,4), corner perm (8!), UD-edge perm (8!), E-slice perm (4!). Move tables and pruning tables are built by BFS at startup (~3 s): twist×flip, slice×twist, slice×flip for phase 1; corner×E-slice and UD-edge×E-slice for phase 2.
- **Phase 1** (IDA*): reach twist = flip = slice = 0. **Phase 2** (IDA*, optimal): finish with the 10 moves U, U2, U', D, D2, D', R2, L2, F2, B2.
- **Total-length-bounded search**: find a solution of length ≤ maxLen, then keep trying maxLen − 1, maxLen − 2, … while the node budget lasts. At each phase-1 depth it collects up to 900 endpoints, sorts them by their phase-2 lower bound, and tries the most promising first.
- **Seeds for diversity**: six move-order rotations × solving the cube and its inverse (12 seeds), cycled while improving.
- **Determinism**: every budget is a node count, never the wall clock; no clock reads, no randomness, no network. Two executions write the same bytes.

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node repo/main.ts
```

Reads `/input/<id>/cube.txt` (or `MAKEFUN_INPUT_DIR`), writes `/output/<id>/solution.txt` (or `MAKEFUN_OUTPUT_DIR`).

## License

MIT — see [LICENSE](LICENSE).
