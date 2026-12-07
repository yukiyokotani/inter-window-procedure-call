import { createIwpc, implement } from '../../src';
import type { HeartbeatOptions, Peer } from '../../src';
import { labBusApi, labChildApi, labParentApi } from './lab-contracts';

/**
 * A scriptable parent for the lab specs (liveness, isolation, load): the
 * spec opens children by id and calls them; every state change is recorded
 * with a timestamp. Not a demo; nothing here is a public API.
 */
export interface LabOpen {
  noopener?: boolean;
  /** noopener channel prefix (the child gets it as `?channel=`). */
  channel?: string;
  heartbeat?: HeartbeatOptions;
  /** Heartbeat of the child's own peer, passed as `?hb=interval,timeout`. */
  childHeartbeat?: HeartbeatOptions;
  timeout?: number;
  /** The child's place in the window tree; `open()` defaults to `'bound'`. */
  lifetime?: 'bound' | 'detached';
  /** Child page query, e.g. `{ name: 'a' }`. */
  query?: Record<string, string>;
  /** Child page, default `/lab-child.html`. */
  page?: string;
  /** Open the child on another origin (window mode only), e.g. `http://localhost:4180`. */
  origin?: string;
}

export type CallResult =
  | { ok: true; value: unknown; ms: number }
  | { ok: false; error: string; message: string; ms: number };

export interface Lab {
  name: string;
  t0: number;
  /** Calls handlers on this page received, as `from`. */
  hellos: string[];
  notes: string[];
  peers: Map<string, Peer<typeof labChildApi>>;
  /** `[ms since t0, state[:reason]]` per child id. */
  states: Map<string, Array<[number, string]>>;
  open(id: string, options?: LabOpen): Promise<string>;
  /** Like `open` but never throws: resolves with the error name. */
  tryOpen(id: string, options?: LabOpen): Promise<string>;
  call(
    id: string,
    method: 'echo' | 'sleep' | 'whoami' | 'hang' | 'bad',
    params?: unknown,
    options?: { timeout?: number }
  ): Promise<CallResult>;
  bus: ReturnType<typeof makeBus>;
  busLog: Array<{ from: string; text: string }>;
  busName: string;
  now(): number;
}

const q = new URLSearchParams(location.search);
const name = q.get('name') ?? 'parent';
const busName = q.get('bus') ?? 'lab-bus';

const iwpc = createIwpc(window, {
  serve: implement(labParentApi, {
    hello: ({ from }) => {
      lab.hellos.push(from);
      return name;
    },
    slow: ({ ms }) =>
      new Promise<number>((resolve) => setTimeout(() => resolve(ms), ms)),
    note: ({ from }) => {
      lab.notes.push(from);
    }
  }),
  timeout: 10_000,
  handshakeTimeout: 4_000
});

function makeBus() {
  return iwpc.bus(busName, labBusApi);
}

const errorName = (error: unknown): [string, string] =>
  error instanceof Error ? [error.name, error.message] : [String(error), ''];

const lab: Lab = {
  name,
  t0: performance.now(),
  hellos: [],
  notes: [],
  peers: new Map(),
  states: new Map(),
  busLog: [],
  busName,
  bus: makeBus(),
  now: () => Math.round(performance.now() - lab.t0),
  async open(id, options = {}) {
    const query = new URLSearchParams({ name: id, ...options.query });
    if (options.origin !== undefined)
      query.set('parentOrigin', location.origin);
    if (options.channel !== undefined) query.set('channel', options.channel);
    if (options.childHeartbeat !== undefined)
      query.set(
        'hb',
        `${options.childHeartbeat.interval},${options.childHeartbeat.timeout}`
      );
    const peer = await iwpc.open(
      `${options.origin ?? ''}${options.page ?? '/lab-child.html'}?${query}`,
      {
        remote: labChildApi,
        ...(options.origin === undefined ? {} : { origin: options.origin }),
        noopener: options.noopener ?? false,
        ...(options.channel === undefined ? {} : { channel: options.channel }),
        ...(options.heartbeat === undefined
          ? {}
          : { heartbeat: options.heartbeat }),
        ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
        ...(options.lifetime === undefined
          ? {}
          : { lifetime: options.lifetime }),
        width: 300,
        height: 200
      }
    );
    lab.peers.set(id, peer);
    const log: Array<[number, string]> = [[lab.now(), peer.state]];
    lab.states.set(id, log);
    peer.onStateChange((state, reason) =>
      log.push([lab.now(), reason === undefined ? state : `${state}:${reason}`])
    );
    return peer.state;
  },
  async tryOpen(id, options) {
    try {
      return await lab.open(id, options);
    } catch (error) {
      return errorName(error)[0];
    }
  },
  async call(id, method, params, options) {
    const peer = lab.peers.get(id);
    if (peer === undefined) throw new Error(`no peer ${id}`);
    const start = performance.now();
    const call = peer.call as unknown as Record<
      string,
      (p?: unknown, o?: unknown) => Promise<unknown>
    >;
    try {
      const value = await call[method]!(params, options);
      return { ok: true, value, ms: Math.round(performance.now() - start) };
    } catch (error) {
      const [n, message] = errorName(error);
      return {
        ok: false,
        error: n,
        message,
        ms: Math.round(performance.now() - start)
      };
    }
  }
};

lab.bus.on.said((m) => lab.busLog.push(m));

(window as unknown as { lab: Lab }).lab = lab;
document.body.dataset['ready'] = 'true';
