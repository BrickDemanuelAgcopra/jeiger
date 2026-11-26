/**
 * Pairing people off with as few repeats as the history allows (`TRN-3`;
 * TASK-248, PRD §12 q1396).
 *
 * Swiss rounds (`tournament-swiss.ts`) and rotating-partner rounds
 * (`tournament-rotating.ts`) both ask one question: pair everybody, never
 * twice the same two **while any other complete pairing exists**. A greedy pass
 * cannot promise that — it can paint itself into a corner where the last two
 * have met. So the pass is guided by an exact count: the size of a **maximum
 * matching** of the "have not met" graph (Edmonds' blossom algorithm, general
 * graphs, O(V³)). Each step takes the top remaining player's most preferred
 * partner **whose pair keeps the best still reachable** — a fresh pair only if
 * it lies on some maximum matching of what remains, a repeat only if no fresh
 * pair of that player does. The invariant "pairs chosen fresh + ν(remaining) =
 * ν(start)" therefore holds at every step, so the pairing repeats exactly
 * `n/2 − ν` pairs: none when a repeat-free pairing exists, the fewest possible
 * otherwise. `pairFewestRepeats.test` checks this against brute force.
 */

/** An index of a vertex array, `-1` where there is none. */
function at(array: readonly number[], index: number): number {
  return array[index] ?? -1;
}

/**
 * The size of a maximum matching of the graph on `0…n−1` whose edges are the
 * pairs `adjacent` accepts (Edmonds' blossom algorithm).
 */
export function maximumMatchingSize(
  n: number,
  adjacent: (u: number, v: number) => boolean,
): number {
  const neighbours: number[][] = Array.from({ length: n }, () => []);
  for (let u = 0; u < n; u += 1) {
    for (let v = u + 1; v < n; v += 1) {
      if (adjacent(u, v)) {
        neighbours[u]?.push(v);
        neighbours[v]?.push(u);
      }
    }
  }
  const match = Array.from({ length: n }, () => -1);
  const parent = Array.from({ length: n }, () => -1);
  const base = Array.from({ length: n }, (_, i) => i);
  const used = Array.from({ length: n }, () => false);
  const inBlossom = Array.from({ length: n }, () => false);

  const lowestCommonAncestor = (first: number, second: number): number => {
    const seen = Array.from({ length: n }, () => false);
    let a = first;
    for (;;) {
      a = at(base, a);
      seen[a] = true;
      if (at(match, a) === -1) break;
      a = at(parent, at(match, a));
    }
    let b = second;
    for (;;) {
      b = at(base, b);
      if (seen[b] === true) return b;
      b = at(parent, at(match, b));
    }
  };

  const markPath = (start: number, blossomBase: number, child: number): void => {
    let v = start;
    let children = child;
    while (at(base, v) !== blossomBase) {
      inBlossom[at(base, v)] = true;
      inBlossom[at(base, at(match, v))] = true;
      parent[v] = children;
      children = at(match, v);
      v = at(parent, at(match, v));
    }
  };

  const findPath = (root: number): number => {
    used.fill(false);
    parent.fill(-1);
    for (let i = 0; i < n; i += 1) base[i] = i;
    used[root] = true;
    const queue: number[] = [root];
    let head = 0;
    while (head < queue.length) {
      const v = at(queue, head);
      head += 1;
      for (const to of neighbours[v] ?? []) {
        if (at(base, v) === at(base, to) || at(match, v) === to) continue;
        if (to === root || (at(match, to) !== -1 && at(parent, at(match, to)) !== -1)) {
          const blossomBase = lowestCommonAncestor(v, to);
          inBlossom.fill(false);
          markPath(v, blossomBase, to);
          markPath(to, blossomBase, v);
          for (let i = 0; i < n; i += 1) {
            if (inBlossom[at(base, i)] === true) {
              base[i] = blossomBase;
              if (used[i] !== true) {
                used[i] = true;
                queue.push(i);
              }
            }
          }
        } else if (at(parent, to) === -1) {
          parent[to] = v;
          if (at(match, to) === -1) return to;
          const next = at(match, to);
          used[next] = true;
          queue.push(next);
        }
      }
    }
    return -1;
  };

  for (let i = 0; i < n; i += 1) {
    if (at(match, i) !== -1) continue;
    let v = findPath(i);
    while (v !== -1) {
      const pv = at(parent, v);
      const ppv = at(match, pv);
      match[v] = pv;
      match[pv] = v;
      v = ppv;
    }
  }
  return match.filter((partner) => partner !== -1).length / 2;
}

/** The size of a maximum repeat-free matching among `ids`. */
export function freeMatchingSize(
  ids: readonly string[],
  repeat: (a: string, b: string) => boolean,
): number {
  return maximumMatchingSize(ids.length, (u, v) => !repeat(ids[u] ?? '', ids[v] ?? ''));
}

export interface FewestRepeatsPairing {
  readonly pairs: readonly (readonly [string, string])[];
  /** How many pairs repeat (`repeat` said yes): the fewest any complete pairing has. */
  readonly repeats: number;
}

/**
 * Pairs every id of `order` (an even count), each step pairing the first
 * remaining id with the first of `preference(first, rest)` that keeps the
 * fewest repeats reachable (see the file's comment). `preference` must list
 * every id of `rest` exactly once, most preferred first.
 */
export function pairFewestRepeats(
  order: readonly string[],
  repeat: (a: string, b: string) => boolean,
  preference: (first: string, rest: readonly string[]) => readonly string[],
): FewestRepeatsPairing {
  if (order.length % 2 !== 0) throw new RangeError('an even number of ids is paired');
  let remaining = [...order];
  const pairs: (readonly [string, string])[] = [];
  let repeats = 0;
  while (remaining.length > 0) {
    const [first, ...rest] = remaining;
    if (first === undefined) break;
    const best = freeMatchingSize(remaining, repeat);
    const ranked = preference(first, rest);
    const without = (id: string): string[] => rest.filter((other) => other !== id);
    let chosen = ranked.find(
      (id) => !repeat(first, id) && freeMatchingSize(without(id), repeat) === best - 1,
    );
    if (chosen === undefined) {
      // No fresh partner of `first` lies on a maximum matching, so one leaves it out and
      // pairs it with an id that matching also leaves out — necessarily a repeat.
      chosen = ranked.find(
        (id) => repeat(first, id) && freeMatchingSize(without(id), repeat) === best,
      );
      if (chosen === undefined) throw new Error('no partner keeps the best pairing reachable');
      repeats += 1;
    }
    pairs.push([first, chosen]);
    remaining = without(chosen);
  }
  return { pairs, repeats };
}

/** A key for an unordered pair of ids. */
export function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}
