// fast-diff: a fast drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// Written from scratch. It returns exactly makefun-diff 1.0.0's patch for every
// input — the same lines, the same Myers greedy search with make.fun's
// deletion-on-ties tie-break, the same hunks — but it runs the search over
// interned line ids in flat Int32Arrays, with no allocation in the inner loop,
// so it beats the reference's path-object search on CPU time.
//
// How it differs from the reference (baselines/makefun-diff/vendor/):
//   - lines are interned to integer ids once per case (two Maps, one for lines
//     with "\n", one for the bare last line), so every line comparison in the
//     search is an int equality instead of a string comparison;
//   - the Myers search keeps its furthest-x table in one flat Int32Array,
//     one snapshot per d, instead of allocating a linked path object per
//     diagonal per d (the reference allocates ~D^2/2 path objects);
//   - the edit script is recovered by walking those snapshots backwards with
//     the same tie-break the forward search used, instead of carrying a
//     linked history on every path.
// The patch formatting (header, hunks, context, "%" lines) is the reference's
// own rule, reproduced line for line.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/**
 * Myers's greedy search over the middle slices a (old) and b (new), both
 * Int32Arrays of interned line ids. Returns { D, V }: D the smallest edit
 * distance, V the flat snapshot table — V[d] starts at offset d*d, holds
 * 2d+1 entries indexed by k+d, and stores the furthest old-lines-consumed x
 * after d edits and its snake, or -1 when no path reaches that diagonal.
 * Tie-break, exactly the reference's: the deletion when its post-edit x is
 * at least the insertion's, and a move past either text's end is no
 * candidate. The first (d, k) to reach both ends wins.
 */
function myers(a, b) {
  const n = a.length;
  const m = b.length;
  let maxD = 1024;
  let V = new Int32Array((maxD + 1) * (maxD + 1));
  const ensure = (d) => {
    if (d <= maxD) return;
    let nd = maxD * 2;
    while (d > nd) nd *= 2;
    const NV = new Int32Array((nd + 1) * (nd + 1));
    NV.set(V);
    V = NV;
    maxD = nd;
  };
  // d = 0: the snake from the first lines.
  let x = 0;
  while (x < n && x < m && a[x] === b[x]) x++;
  V[0] = x;
  if (x === n && x === m) return { D: 0, V };
  const K = n - m;
  for (let d = 1; ; d++) {
    ensure(d);
    const base = d * d;
    const prevBase = (d - 1) * (d - 1);
    const prevLen = 2 * d - 1;
    // k = -d: insertion only, from diagonal -(d-1), the first entry of V[d-1].
    {
      const v = V[prevBase];
      if (v !== -1 && v + d <= m) {
        let xx = v;
        let y = xx + d;
        while (xx < n && y < m && a[xx] === b[y]) {
          xx++;
          y++;
        }
        V[base] = xx;
        if (K === -d && xx === n) return { D: d, V };
      } else V[base] = -1;
    }
    // Interior diagonals, k = -(d-2) .. d-2: both neighbours of V[d-1] are in
    // range, at indices i - 2 (k - 1) and i (k + 1) for i = k + d.
    for (let i = 2; i <= 2 * d - 2; i += 2) {
      const k = i - d;
      const vd0 = V[prevBase + i - 2];
      const vi0 = V[prevBase + i];
      let xx;
      if (vd0 !== -1 && vd0 < n) {
        const xDel = vd0 + 1;
        xx = vi0 !== -1 && vi0 - k <= m ? (xDel >= vi0 ? xDel : vi0) : xDel;
      } else if (vi0 !== -1 && vi0 - k <= m) {
        xx = vi0;
      } else {
        V[base + i] = -1;
        continue;
      }
      let y = xx - k;
      while (xx < n && y < m && a[xx] === b[y]) {
        xx++;
        y++;
      }
      V[base + i] = xx;
      if (k === K && xx === n) return { D: d, V };
    }
    // k = d: deletion only, from diagonal d - 1, the last entry of V[d-1].
    {
      const v = V[prevBase + prevLen - 1];
      if (v !== -1 && v < n) {
        let xx = v + 1;
        let y = xx - d;
        while (xx < n && y < m && a[xx] === b[y]) {
          xx++;
          y++;
        }
        V[base + 2 * d] = xx;
        if (K === d && xx === n) return { D: d, V };
      } else V[base + 2 * d] = -1;
    }
  }
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** make.fun's own patch of input.old into input.new — fast-diff's answer. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }

  // --- tokenize + intern: fresh maps per case, so each case is answered alone.
  // A line with "\n" and the same text without it are different lines, so
  // they intern in separate maps; one shared id space keeps old and new
  // comparable. byId[id] is the line's exact text, for the patch output.
  let nextId = 0;
  const byId = [];
  const mapNL = new Map();
  const mapBare = new Map();
  const tokenize = (text) => {
    const parts = text.split('\n');
    const last = parts.length - 1;
    const ids = new Int32Array(parts.length);
    let count = 0;
    for (let i = 0; i < last; i++) {
      const part = parts[i];
      let id = mapNL.get(part);
      if (id === undefined) {
        id = nextId++;
        mapNL.set(part, id);
        byId.push(`${part}\n`);
      }
      ids[count++] = id;
    }
    if (parts[last] !== '') {
      const part = parts[last];
      let id = mapBare.get(part);
      if (id === undefined) {
        id = nextId++;
        mapBare.set(part, id);
        byId.push(part);
      }
      ids[count++] = id;
    }
    return ids.subarray(0, count);
  };
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;

  // --- the common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const aa = a.subarray(prefix, n - suffix);
  const bb = b.subarray(prefix, m - suffix);

  // --- the search, then the runs, walking the snapshots backwards.
  const { D, V } = myers(aa, bb);
  const nn = aa.length;
  const mm = bb.length;
  const rev = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else rev.push({ kind, count });
  };
  let x = nn;
  let y = mm;
  let k = nn - mm;
  for (let d = D; d >= 1; d--) {
    const prevBase = (d - 1) * (d - 1);
    const prevLen = 2 * d - 1;
    const jDel = k + d - 2;
    const jIns = k + d;
    let del = false;
    let ins = false;
    let vDel = -1;
    let vIns = -1;
    if (jDel >= 0) {
      const v = V[prevBase + jDel];
      if (v !== -1 && v < nn) {
        del = true;
        vDel = v + 1;
      }
    }
    if (jIns < prevLen) {
      const v = V[prevBase + jIns];
      if (v !== -1 && v - k <= mm) {
        ins = true;
        vIns = v;
      }
    }
    if (del && (!ins || vDel >= vIns)) {
      // A deletion from diagonal k - 1: the snake, then the deleted line.
      push(KEEP, x - vDel);
      push(DELETE, 1);
      x = vDel - 1;
      y = x - (k - 1);
      k = k - 1;
    } else {
      // An insertion from diagonal k + 1: the snake, then the inserted line.
      push(KEEP, x - vIns);
      push(INSERT, 1);
      x = vIns;
      y = x - (k + 1);
      k = k + 1;
    }
  }
  push(KEEP, x); // the d = 0 snake, from the first lines.
  rev.reverse();
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of rev) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // --- the patch: the reference's own formatting, line for line.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.at(-1);
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }
  const hunks = [];
  for (const c of changes) {
    const h = hunks.at(-1);
    const prev = h?.at(-1);
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h.at(-1);
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, byId[a[at]]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, byId[a[c.o + i]]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, byId[b[c.p + i]]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, byId[a[at]]));
  }
  return out.join('');
}
