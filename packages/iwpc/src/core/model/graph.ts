/**
 * The explored state graph and the liveness checks on it.
 *
 * Liveness under weak fairness on a finite graph: a behaviour that runs
 * forever eventually stays inside one strongly connected component C and
 * visits some set of its states infinitely often. It is weakly fair iff
 * every fairness group G is taken infinitely often or is disabled
 * infinitely often. So C admits a fair behaviour that stays in C iff, for
 * every group G, some edge of C is labelled G or some state of C has G
 * disabled (then the behaviour that cycles through all of C is fair; if
 * not, every behaviour inside C has G enabled forever and never takes it).
 * A single state with no edge back to itself is such a C too: TLA+ allows
 * stuttering there forever, which is fair iff no group is enabled.
 */

export class Graph {
  /** `edges[i]` targets of state `i`; parallel `labels` hold fairness groups (-1 = none). */
  private readonly offsets: number[] = [0];
  private targets = new Int32Array(1 << 16);
  private labels = new Int8Array(1 << 16);
  private edgeCount = 0;
  /** Bitmask of fairness groups enabled (with a state change) at each state. */
  readonly enabled: number[] = [];

  get states(): number {
    return this.offsets.length - 1;
  }

  get edges(): number {
    return this.edgeCount;
  }

  /** Adds state `this.states`'s out-edges; call once per state, in id order. */
  addState(out: readonly (readonly [number, number])[], enabled: number): void {
    const needed = this.edgeCount + out.length;
    if (needed > this.targets.length) {
      let size = this.targets.length;
      while (size < needed) size *= 2;
      const targets = new Int32Array(size);
      targets.set(this.targets);
      this.targets = targets;
      const labels = new Int8Array(size);
      labels.set(this.labels);
      this.labels = labels;
    }
    for (const [target, label] of out) {
      this.targets[this.edgeCount] = target;
      this.labels[this.edgeCount] = label;
      this.edgeCount += 1;
    }
    this.offsets.push(this.edgeCount);
    this.enabled.push(enabled);
  }

  /**
   * States from which a fair behaviour can stay forever inside `keep`
   * (states where `keep` holds), visiting one of `visit` infinitely often.
   * Returns one witness state or -1.
   */
  findFairCycle(
    groups: number,
    keep: (state: number) => boolean,
    visit: (state: number) => boolean
  ): number {
    const all = (1 << groups) - 1;
    for (const component of this.components(keep)) {
      let taken = 0;
      let disabledSomewhere = 0;
      let selfLoop = false;
      let witness = -1;
      const inside = new Set(component);
      for (const s of component) {
        disabledSomewhere |= all & ~(this.enabled[s] ?? 0);
        if (witness < 0 && visit(s)) witness = s;
        for (
          let e = this.offsets[s] ?? 0;
          e < (this.offsets[s + 1] ?? 0);
          e++
        ) {
          const t = this.targets[e] ?? 0;
          if (!inside.has(t)) continue;
          if (t === s) selfLoop = true;
          const label = this.labels[e] ?? 0;
          if (label >= 0) taken |= 1 << label;
        }
      }
      if (witness < 0) continue;
      if (component.length === 1 && !selfLoop) {
        // Only stuttering keeps a behaviour here.
        if ((this.enabled[component[0] ?? 0] ?? 0) === 0) return witness;
        continue;
      }
      if (((taken | disabledSomewhere) & all) === all) return witness;
    }
    return -1;
  }

  /** Strongly connected components of the subgraph on `keep` (iterative Tarjan). */
  /**
   * States where `keep` holds that a path through `keep` states reaches from
   * a state where `from` holds (`from` implies `keep`). For `P ~> Q`: with
   * `from = P` and `keep = ~Q`, `P ~> Q` fails iff a fair cycle lies inside
   * the result.
   */
  reachableWithin(
    from: (state: number) => boolean,
    keep: (state: number) => boolean
  ): Uint8Array {
    const n = this.states;
    const mark = new Uint8Array(n);
    const stack: number[] = [];
    for (let s = 0; s < n; s++) {
      if (from(s) && keep(s)) {
        mark[s] = 1;
        stack.push(s);
      }
    }
    while (stack.length > 0) {
      const s = stack.pop() as number;
      const end = this.offsets[s + 1] ?? 0;
      for (let e = this.offsets[s] ?? 0; e < end; e++) {
        const t = this.targets[e] ?? -1;
        if (t >= 0 && mark[t] === 0 && keep(t)) {
          mark[t] = 1;
          stack.push(t);
        }
      }
    }
    return mark;
  }

  private components(keep: (state: number) => boolean): number[][] {
    const n = this.states;
    const index = new Int32Array(n).fill(-1);
    const low = new Int32Array(n);
    const onStack = new Uint8Array(n);
    const stack: number[] = [];
    const result: number[][] = [];
    let counter = 0;
    const callStack: [number, number][] = [];
    for (let root = 0; root < n; root++) {
      if (index[root] !== -1 || !keep(root)) continue;
      callStack.push([root, this.offsets[root] ?? 0]);
      index[root] = low[root] = counter++;
      stack.push(root);
      onStack[root] = 1;
      while (callStack.length > 0) {
        const frame = callStack[callStack.length - 1];
        if (frame === undefined) break;
        const v = frame[0];
        const end = this.offsets[v + 1] ?? 0;
        let descended = false;
        while (frame[1] < end) {
          const w = this.targets[frame[1]] ?? 0;
          frame[1] += 1;
          if (!keep(w)) continue;
          if (index[w] === -1) {
            index[w] = low[w] = counter++;
            stack.push(w);
            onStack[w] = 1;
            callStack.push([w, this.offsets[w] ?? 0]);
            descended = true;
            break;
          }
          if (onStack[w]) low[v] = Math.min(low[v] ?? 0, index[w] ?? 0);
        }
        if (descended) continue;
        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1]?.[0] ?? v;
          low[parent] = Math.min(low[parent] ?? 0, low[v] ?? 0);
        }
        if (low[v] === index[v]) {
          const component: number[] = [];
          let w: number;
          do {
            w = stack.pop() ?? v;
            onStack[w] = 0;
            component.push(w);
          } while (w !== v);
          result.push(component);
        }
      }
    }
    return result;
  }
}
