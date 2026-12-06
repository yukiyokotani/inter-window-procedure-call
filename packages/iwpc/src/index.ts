/**
 * `@silurus/iwpc`: type-safe RPC between browser windows (JSON-RPC 2.0, Standard
 * Schema contracts, pluggable transports). React hooks live in
 * `@silurus/iwpc/react`, the in-memory transport for tests in
 * `@silurus/iwpc/testing`.
 */
export { createIwpc } from './iwpc';
export type {
  AttachOptions,
  ConnectOptions,
  ConnectionOptions,
  Iwpc,
  IwpcOptions,
  OpenOptions,
  ParentOptions,
  TreeOptions
} from './iwpc';
export type {
  ChildInfo,
  CloseGuard,
  CloseRequest,
  CloseResult,
  CloseWindowOptions,
  KeptWindow,
  Lifetime,
  ParentReloadPolicy,
  WindowId,
  WindowNode
} from './tree/types';
export type {
  CallOptions,
  CloseReason,
  GoneReason,
  HeartbeatOptions,
  Peer,
  PeerStatus,
  StateListener
} from './peer';
export type { Bus, BusContract, BusListeners } from './bus';
export { defineContract, implement } from './contract';
export type {
  AnyHandler,
  CallApi,
  CallArgs,
  CallerPeer,
  CheckedProcedure,
  Contract,
  ContractInput,
  ContractDefinition,
  HandlerContext,
  Handlers,
  Implementation,
  InferInput,
  InferOutput,
  MethodNames,
  NotificationNames,
  ProcedureDefinition,
  RequestNames,
  NotifyApi,
  ParamsInput,
  ParamsOutput,
  ResultInput,
  ResultOutput,
  StandardSchemaV1,
  ValidationIssue,
  ValidationResult
} from './contract';
export type { ProtocolErrorDetail, RemoteErrorData } from './errors';
export {
  IwpcAbortError,
  IwpcClosingError,
  IwpcConnectionLostError,
  IwpcDisposedError,
  IwpcError,
  IwpcHandshakeError,
  IwpcInvalidParamsError,
  IwpcInvalidResultError,
  IwpcMethodNotFoundError,
  IwpcProtocolError,
  IwpcRemoteError,
  IwpcTimeoutError,
  IwpcTransportError
} from './errors';
export { broadcastChannelTransport, messagePortTransport } from './transport';
export type { Transport } from './transport';
