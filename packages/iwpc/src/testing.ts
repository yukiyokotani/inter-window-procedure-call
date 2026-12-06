/**
 * `@silurus/iwpc/testing`: an in-memory transport for testing code that uses
 * iwpc without windows. Connect the two ends with `createIwpc(window).connect`.
 */
export { createMemoryTransportPair } from './transport';
export type {
  MemoryControl,
  MemoryDirection,
  MemoryTransportOptions,
  MemoryTransportPair,
  PendingMessage
} from './transport';
