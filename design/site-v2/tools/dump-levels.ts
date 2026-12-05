import { explore, modelKey } from './src/core/model/explorer.ts';
import { status } from './src/core/selectors.ts';
import { writeFileSync } from 'node:fs';
const BASE = { maxEpoch: 2, maxAttempts: 2, maxSends: 2, parentCalls: 1, childCalls: 0, maxFaults: 0, heartbeat: false };
const CONFIGS: [string, any, number][] = [
  ['Iwpc.cfg', BASE, 134844],
  ['IwpcChildCalls.cfg', { ...BASE, parentCalls: 0, childCalls: 1 }, 271533],
  ['IwpcCalls.cfg', { ...BASE, maxAttempts: 1, maxSends: 1, childCalls: 1 }, 327526],
  ['IwpcHeartbeat.cfg', { ...BASE, maxSends: 1, heartbeat: true }, 39195],
  ['IwpcHeartbeatChild.cfg', { ...BASE, maxSends: 1, parentCalls: 0, childCalls: 1, heartbeat: true }, 143597],
  ['IwpcFaults.cfg', { ...BASE, maxFaults: 1 }, 300452],
  ['IwpcFaultsChild.cfg', { ...BASE, maxSends: 1, parentCalls: 0, childCalls: 1, maxFaults: 1 }, 31095]
];
const only = process.argv[2];
for (const [name, bounds, tlc] of CONFIGS) {
  if (only && only !== name) continue;
  const seen = new Set<string>();
  const levels: number[][] = [];
  const report = explore({ bounds, observe: ((w: any, d: number, conv: boolean) => {
    const key = JSON.stringify(modelKey(w));
    if (seen.has(key)) return;
    seen.add(key);
    const p = status(w.parent), c = w.alive ? status(w.child) : 'gone';
    const both = p === 'connected' && c === 'connected';
    const ended = p === 'closed' || c === 'closed' || c === 'gone';
    // [connected on one transport, ended, on the way, connected on different transports]
    (levels[d] ??= [0, 0, 0, 0])[both ? (conv ? 0 : 3) : ended ? 1 : 2]++;
  }) as any } as any);
  const ok = report.modelStates === tlc && seen.size === tlc && report.violations.size === 0;
  console.log(name, report.modelStates, seen.size, 'depth', report.depth + 1, ok ? 'OK' : 'MISMATCH');
  writeFileSync(`out-${name}.json`, JSON.stringify({ name, states: seen.size, depth: report.depth + 1, levels }));
}
