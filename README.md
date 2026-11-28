# fast-diff — a faster drop-in for makefun-diff 1.0.0

[![make.fun](https://make.fun/badge.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![competition](https://img.shields.io/badge/make.fun-diff--speed--01--run--20261126-blue)](https://make.fun/bounty/diff-speed-01-run-20261126)

Entry for make.fun's **"Diff two texts faster, 27 November 2026"** bounty
(`diff-speed-01-run-20261126`): `solve.js` returns **exactly** makefun-diff
1.0.0's patch for every input — same lines, same Myers greedy search with
make.fun's deletion-on-ties tie-break, same hunks — but runs it faster than
the house baseline.

## How it beats the baseline

The reference (`baselines/makefun-diff/vendor/makefun-diff/index.js`) spends
its time allocating one linked path object per diagonal per `d` of the Myers
search (about D²/2 objects for an edit distance D of a few thousand) and
comparing full line strings inside every snake. This entry keeps the search
exact and changes only the machinery:

- **Lines are interned to integer ids once per case** (two `Map`s, one for
  lines ending in `\n`, one for the bare last line), so every comparison in
  the search is an int equality instead of a string comparison. Each case is
  interned fresh — nothing is carried from one case to the next.
- **The Myers search keeps its furthest-x table in one flat `Int32Array`**,
  one snapshot per `d`, instead of a linked path object per diagonal per `d`
  — zero allocation in the inner loop.
- **The edit script is recovered by walking those snapshots backwards**
  with the same tie-break the forward search used, instead of carrying a
  linked history on every path.
- The patch formatting (header, hunks, 3 lines of context, `%` lines for
  lines with no trailing newline) is the reference's own rule, reproduced
  line for line.

## Measured (local, same machine, practice set, 4 cases)

| entry | CPU, median of 5 runs |
| --- | --- |
| house baseline (makefun-diff 1.0.0) | 1.96 s |
| this entry | 1.00 s |

Scorer: **4/4 cases pass**, answers byte-identical to the baseline's, and two
runs produce byte-identical `answers.json`. On four freshly generated
large cases (20k–28k lines each, same generator shape) the answers also match
the reference exactly, at 2.3×–3.6× its CPU time.

## Layout

- `solve.js` — the entry. `run({ old, new })` returns makefun-diff's patch
  string. Dependency-free ES module, written from scratch.
- `main.ts` — the house driver, kept as-is: reads `/input/cases.json`,
  answers each case with `run`, writes `/output/answers.json`. (It turns
  V8's incremental marking off before importing `solve.js`, as the baseline
  does.)
- `LICENSE` — MIT.

## Run it

```sh
MAKEFUN_INPUT_DIR=path/to/input MAKEFUN_OUTPUT_DIR=path/to/output node main.ts
```

Node 22.18+ runs `main.ts` directly; on Node 22.6–22.17 use
`node --experimental-strip-types main.ts`.
