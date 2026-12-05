import type {
  ContractDefinition,
  NotificationNames,
  NotifyApi,
  ParamsOutput,
  StandardSchemaV1
} from './contract';
import { validate } from './contract';
import {
  IwpcDisposedError,
  IwpcProtocolError,
  IwpcTransportError
} from './errors';
import { isReservedMethod, notification, parseMessage } from './wire';
import type { JsonRpcParams } from './wire';

/**
 * A contract a bus can carry: notifications only (no `result`). A bus has
 * no addressee to answer a request.
 */
export type BusContract = Readonly<
  Record<
    string,
    {
      readonly params?: StandardSchemaV1 | undefined;
      readonly result?: undefined;
    }
  >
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
 * match. A window does not receive its own emits.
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

/** The channel a bus named `name` uses. */
export function busChannelName(name: string): string {
  return `iwpc-bus:${name}`;
}

export function createBus<C extends BusContract>(
  name: string,
  contract: C,
  onProtocolError?: (error: IwpcProtocolError) => void
): BusHandle<C> {
  for (const method of Object.keys(contract)) {
    if (contract[method]?.result !== undefined) {
      throw new TypeError(
        `Bus contract method '${method}' has a result: a bus carries notifications only`
      );
    }
  }
  let channel = new BroadcastChannel(busChannelName(name));
  const listeners = new Map<string, Set<(params: unknown) => void>>();
  let closed = false;
  let suspended = false;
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
    if (!Object.hasOwn(contract, method)) {
      report(
        new IwpcProtocolError(
          'unknownNotification',
          `Notification '${method}' is not in this bus's contract`,
          { method, params: message.params }
        )
      );
      return;
    }
    const schema = contract[method]?.params;
    const started = generation;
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
      if (closed || suspended || started !== generation) return;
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
      for (const listener of [...(listeners.get(method) ?? [])]) {
        try {
          listener(result.value);
        } catch (error) {
          rethrow(error);
        }
      }
    });
  };
  channel.addEventListener('message', onMessage);

  const emit: Record<string, (params?: JsonRpcParams) => void> = {};
  const on: Record<
    string,
    (listener: (params: unknown) => void) => () => void
  > = {};
  for (const method of Object.keys(contract)) {
    emit[method] = (params?: JsonRpcParams) => {
      if (closed) throw new IwpcDisposedError('The bus is closed');
      // The page is going into the back/forward cache: nobody would see
      // it as sent by a live page.
      if (suspended) return;
      try {
        channel.postMessage(notification(method, params));
      } catch (error) {
        throw new IwpcTransportError(
          `Notification '${method}' could not be sent`,
          {
            cause: error
          }
        );
      }
    };
    on[method] = (listener) => {
      const entry = (params: unknown): void => listener(params);
      let set = listeners.get(method);
      if (set === undefined) {
        set = new Set();
        listeners.set(method, set);
      }
      set.add(entry);
      return () => {
        listeners.get(method)?.delete(entry);
      };
    };
  }

  return Object.freeze({
    // Built from the contract's keys; typed by the same contract.
    emit: Object.freeze(emit) as unknown as NotifyApi<C>,
    on: Object.freeze(on) as unknown as BusListeners<C>,
    close() {
      if (closed) return;
      closed = true;
      channel.removeEventListener('message', onMessage);
      channel.close();
      listeners.clear();
    },
    suspend() {
      if (closed || suspended) return;
      suspended = true;
      generation += 1;
      channel.removeEventListener('message', onMessage);
      channel.close();
    },
    resume() {
      if (closed || !suspended) return;
      suspended = false;
      channel = new BroadcastChannel(busChannelName(name));
      channel.addEventListener('message', onMessage);
    }
  });
}

function rethrow(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}
