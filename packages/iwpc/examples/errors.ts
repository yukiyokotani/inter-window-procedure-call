import {
  IwpcAbortError,
  IwpcConnectionLostError,
  IwpcInvalidParamsError,
  IwpcRemoteError,
  IwpcTimeoutError,
  type Peer
} from '@silurus/iwpc';

import type { childApi } from './contract';

export async function greet(child: Peer<typeof childApi>): Promise<string> {
  try {
    return await child.call.greet({ name: 'Ada' });
  } catch (error) {
    if (error instanceof IwpcTimeoutError) return 'too slow';
    if (error instanceof IwpcConnectionLostError) return 'child went away';
    if (error instanceof IwpcInvalidParamsError) {
      // What the other window's schema complained about.
      return error.issues.map((issue) => issue.message).join('; ');
    }
    if (error instanceof IwpcRemoteError)
      return `child threw ${error.remoteName}`;
    if (error instanceof IwpcAbortError) return 'cancelled';
    throw error;
  }
}
