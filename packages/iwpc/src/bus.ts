import type {
  CheckedProcedure,
  ContractDefinition,
  NotificationNames,
  NotifyApi,
  ParamsOutput
} from './contract';
import { validate } from './contract';
import {
  IwpcDisposedError,
  IwpcProtocolError,
  IwpcTransportError
} from './errors';
import {
  checkParams,
  isReservedMethod,
  notification,
  parseMessage
} from './wire';
import type { JsonRpcParams } from './wire';

/**
 * A contract a bus can carry: notifications only (no `result`). A bus has
 * no addressee to answer a request.
 */
export type BusContract = Readonly<
  Record<string, CheckedProcedure & { readonly result?: undefined }>
>;

export type BusListeners<C extends ContractDefinition> = {
  readonly [M in NotificationNames<C>]: (
    listener: (params: ParamsOutput<C, M>) => void
  ) => () => void;
};

/**
 * Fire-and-forget broadcast to every other window of the same origin that
 * opened a bus with the same name. Senders do not validate; each receiver
 * validates against its contract and drops (and reports) what does not
 * match. A window does not receive its own emits: the `bus()` calls of one
 * `Iwpc` with the same name share one channel (#82, finding 20), so one
 * component's emit does not reach another component's listener in the same
 * window, whatever the binding.
 */
export interface Bus<C extends ContractDefinition> {
  /** Throws `IwpcTransportError` if the payload cannot be cloned, `IwpcDisposedError` after `close()`. */
  readonly emit: NotifyApi<C>;
  /** Subscribe to one notification; returns an unsubscribe function. */
  readonly on: BusListeners<C>;
  /** Stop sending and receiving. Idempotent. */
  close(): void;
}

/**
 * What `createIwpc` holds for a bus besides the public face: the
 * back/forward cache. `suspend()` (on `pagehide` with `persisted`) closes the
 * channel, so a page in the cache receives nothing and keeps no channel
 * open; `resume()` (on `pageshow` with `persisted`) opens a new one. What was
 * emitted in between, or was still being validated at the suspend, is never
 * dispatched: like any bus that was not open when a message was posted.
 */
export interface BusHandle<C extends ContractDefinition> extends Bus<C> {
  suspend(): void;
  resume(): void;
}

/**
 * One window's channel for a bus name. Each `open(contract)` is a `Bus`
 * with its own contract and listeners; they share the channel, so they do
 * not hear each other (one window). A message is checked against each
 * open bus's own contract: a bus whose contract has the method validates
 * the params with its own schema, dispatches to its listeners or reports
 * them invalid; a method that no open bus knows is reported once. When the
 * last bus closes, the channel closes (`onEmpty`).
 */
export interface BusChannel {
  open<C extends BusContract>(contract: C): Bus<C>;
  suspend(): void;
  resume(): void;
  /** Closes every bus on it. */
  close(): void;
}

interface Opened {
  readonly contract: BusContract;
  readonly listeners: Map<string, Set<(params: unknown) => void>>;
  closed: boolean;
}

/** The channel a bus named `name` uses. */
export function busChannelName(name: string): string {
  return `iwpc-bus:${name}`;
}

function checkBusContract(contract: BusContract): void {
  for (const method of Object.keys(contract)) {
    if (contract[method]?.result !== undefined) {
      throw new TypeError(
        `Bus contract method '${method}' has a result: a bus carries notifications only`
      );
    }
  }
}

export function createBusChannel(
  name: string,
  onProtocolError?: (error: IwpcProtocolError) => void,
  onEmpty?: () => void
): BusChannel {
  let channel: BroadcastChannel | null = new BroadcastChannel(
    busChannelName(name)
  );
  const opened = new Set<Opened>();
  let closed = false;
  /** Bumped by `suspend()`: a validation started before it dispatches nothing. */
  let generation = 0;

  const report = (error: IwpcProtocolError): void => {
    if (onProtocolError === undefined) return;
    try {
      onProtocolError(error);
    } catch (thrown) {
      rethrow(thrown);
    }
  };

  const onMessage = (event: MessageEvent): void => {
    const parsed = parseMessage(event.data);
    if (!parsed.ok) {
      report(
        new IwpcProtocolError(
          'invalidMessage',
          'Received an invalid message on a bus',
          parsed.error
        )
      );
      return;
    }
    const message = parsed.message;
    if (message.kind !== 'notification' || isReservedMethod(message.method)) {
      report(
        new IwpcProtocolError(
          'unexpectedMessage',
          'A bus carries notifications only',
          message
        )
      );
      return;
    }
    const method = message.method;
    const knowing = [...opened].filter((bus) =>
      Object.hasOwn(bus.contract, method)
    );
    if (knowing.length === 0) {
      report(
        new IwpcProtocolError(
          'unknownNotification',
          `Notification '${method}' is not in this bus's contract`,
          { method, params: message.params }
        )
      );
      return;
    }
    const started = generation;
    for (const bus of knowing) {
      const schema = bus.contract[method]?.params;
      const validated =
        schema !== undefined
          ? validate(schema, message.params)
          : Promise.resolve(
              message.params === undefined
                ? { ok: true as const, value: undefined }
                : {
                    ok: false as const,
                    issues: [{ message: 'This notification takes no params' }]
                  }
            );
      void validated.then((result) => {
        if (bus.closed || channel === null || started !== generation) return;
        if (!result.ok) {
          report(
            new IwpcProtocolError(
              'invalidNotificationParams',
              `Invalid params for notification '${method}'`,
              { method, issues: result.issues }
            )
          );
          return;
        }
        for (const listener of [...(bus.listeners.get(method) ?? [])]) {
          try {
            listener(result.value);
          } catch (error) {
            rethrow(error);
          }
        }
      });
    }
  };
  channel.addEventListener('message', onMessage);

  const shut = (): void => {
    if (channel === null) return;
    channel.removeEventListener('message', onMessage);
    channel.close();
    channel = null;
  };

  const self: BusChannel = {
    open<C extends BusContract>(contract: C): Bus<C> {
      if (closed) throw new IwpcDisposedError('The bus is closed');
      checkBusContract(contract);
      const bus: Opened = { contract, listeners: new Map(), closed: false };
      opened.add(bus);
      const emit: Record<string, (params?: JsonRpcParams) => void> = {};
      const on: Record<
        string,
        (listener: (params: unknown) => void) => () => void
      > = {};
      for (const method of Object.keys(contract)) {
        emit[method] = (params?: JsonRpcParams) => {
          if (bus.closed) throw new IwpcDisposedError('The bus is closed');
          checkParams(method, params);
          // The page is going into the back/forward cache: nobody would
          // see it as sent by a live page.
          if (channel === null) return;
          try {
            channel.postMessage(notification(method, params));
          } catch (error) {
            throw new IwpcTransportError(
              `Notification '${method}' could not be sent`,
              { cause: error }
            );
          }
        };
        on[method] = (listener) => {
          const entry = (params: unknown): void => listener(params);
          let set = bus.listeners.get(method);
          if (set === undefined) {
            set = new Set();
            bus.listeners.set(method, set);
          }
          set.add(entry);
          return () => {
            bus.listeners.get(method)?.delete(entry);
          };
        };
      }
      return Object.freeze({
        // Built from the contract's keys; typed by the same contract.
        emit: Object.freeze(emit) as unknown as NotifyApi<C>,
        on: Object.freeze(on) as unknown as BusListeners<C>,
        close() {
          if (bus.closed) return;
          bus.closed = true;
          bus.listeners.clear();
          opened.delete(bus);
          if (opened.size === 0 && !closed) {
            closed = true;
            shut();
            onEmpty?.();
          }
        }
      });
    },
    suspend() {
      if (closed || channel === null) return;
      generation += 1;
      shut();
    },
    resume() {
      if (closed || channel !== null) return;
      channel = new BroadcastChannel(busChannelName(name));
      channel.addEventListener('message', onMessage);
    },
    close() {
      if (closed) return;
      closed = true;
      for (const bus of opened) {
        bus.closed = true;
        bus.listeners.clear();
      }
      opened.clear();
      shut();
    }
  };
  return self;
}

/** A channel with one bus on it: a window with one `bus()` of this name. */
export function createBus<C extends BusContract>(
  name: string,
  contract: C,
  onProtocolError?: (error: IwpcProtocolError) => void
): BusHandle<C> {
  checkBusContract(contract);
  const channel = createBusChannel(name, onProtocolError);
  const bus = channel.open(contract);
  return Object.freeze({
    emit: bus.emit,
    on: bus.on,
    close: () => bus.close(),
    suspend: () => channel.suspend(),
    resume: () => channel.resume()
  });
}

function rethrow(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}
