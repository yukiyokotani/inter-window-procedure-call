import { createIwpc, implement } from '../../src';
import type { Bus, Peer } from '../../src';
import { labBusApi, labChildApi, labParentApi } from './lab-contracts';

/** The scriptable child of the lab specs; `window.lab` is its driver. */
export interface ChildLab {
  name: string;
  loadId: string;
  /** How many handler invocations ran on this page load. */
  runs: number;
  states: Array<[number, string]>;
  peer: Promise<Peer<typeof labParentApi>>;
  busLog: Array<{ from: string; text: string }>;
  bus: Bus<typeof labBusApi> | null;
  now(): number;
}

const q = new URLSearchParams(location.search);
const name = q.get('name') ?? 'child';
const channel = q.get('channel');
const hb = q.get('hb')?.split(',').map(Number);
const loadId = crypto.randomUUID();
const t0 = performance.now();

const iwpc = createIwpc(window, {
  serve: implement(labChildApi, {
    echo: ({ v }) => {
      lab.runs += 1;
      return v;
    },
    sleep: ({ ms }) => {
      lab.runs += 1;
      return new Promise<number>((resolve) =>
        setTimeout(() => resolve(ms), ms)
      );
    },
    whoami: () => {
      lab.runs += 1;
      return { name, loadId, runs: lab.runs };
    },
    hang: () => new Promise<number>(() => {}),
    bad: () => () => 1
  }),
  handshakeTimeout: 4_000
});

const parentOrigin = q.get('parentOrigin');
const peer = iwpc.parent({
  remote: labParentApi,
  ...(parentOrigin === null ? {} : { origin: parentOrigin }),
  ...(channel === null ? {} : { channel }),
  ...(hb === undefined
    ? {}
    : { heartbeat: { interval: hb[0]!, timeout: hb[1]! } })
});

const lab: ChildLab = {
  name,
  loadId,
  runs: 0,
  states: [],
  peer,
  busLog: [],
  bus: null,
  now: () => Math.round(performance.now() - t0)
};
void peer.then((p) => {
  lab.states.push([lab.now(), p.state]);
  p.onStateChange((state, reason) =>
    lab.states.push([
      lab.now(),
      reason === undefined ? state : `${state}:${reason}`
    ])
  );
  document.body.dataset['state'] = 'connected';
});

const busName = q.get('bus');
if (busName !== null) {
  lab.bus = iwpc.bus(busName, labBusApi);
  lab.bus.on.said((m) => lab.busLog.push(m));
}

(window as unknown as { lab: ChildLab }).lab = lab;
