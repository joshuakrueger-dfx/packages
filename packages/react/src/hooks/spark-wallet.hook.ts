import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { SparkWalletSession } from '../definitions/spark-wallet';
import { SparkWalletState, SparkWalletStore } from '../spark-wallet/spark-wallet.store';
import { useWalletApi } from './wallet-api.hook';

export interface UseSparkWalletOptions {
  /** The wallet session of the passkey login, for the destination check (`POST wallet/destination`). */
  sessionToken?: string;
  /** The blockchain id of the Bitcoin routes for the destination check; wallet-api's default is `Bitcoin`. */
  blockchain?: string;
  /** How often balance and payments are read again while the session runs; 0 switches it off. */
  refreshMs?: number;
  /** How many payments are read. */
  paymentsLimit?: number;
}

/**
 * What a Spark wallet screen shows and does. The state: `session` (status and stop reason), `balance` (sats and how
 * fresh they are), `payments`, `receiving`, `destination` and `sending`. The actions change that state; none of them
 * throws, a failure is a state with a `code` the app translates.
 */
export interface SparkWalletInterface extends SparkWalletState {
  /** Reads balance and payments again. */
  refresh: () => Promise<void>;
  /** Asks for a BOLT11 invoice or the Spark address; `receiving` goes `pending`, then `ready` or `failed`. */
  receive: (method: 'bolt11' | 'sparkAddress', amountSats?: number, description?: string) => Promise<void>;
  resetReceive: () => void;
  /** Asks wallet-api what a scanned, pasted or typed text is; `destination` goes `checking`, then `ready` or `failed`. */
  checkDestination: (input: string) => Promise<void>;
  resetDestination: () => void;
  /**
   * Starts a payment: `sending` goes `checking`, `preparing`, `confirming` (show `prepared`, then `confirmSend`,
   * `declineSend` or `renewSend`), `signing`, `following`, and ends `done` (with the final status) or `failed`.
   */
  send: SparkWalletStore['send'];
  confirmSend: () => void;
  declineSend: () => void;
  /** While `confirming`: asks for a current package; it is shown and confirmed again. */
  renewSend: () => void;
  /** Repeats a failed send as the same payment intent (same request id), so it is never stored twice. */
  retrySend: () => Promise<void>;
  /** Follows a send by its id to its end, for example after a reload. */
  followSend: (sendId: string) => Promise<void>;
  resetSend: () => void;
}

/**
 * The Spark wallet of a screen. `session` is the device's Spark session, any object of the shape
 * `SparkWalletSession` (`SparkDeviceSession` of `@dfx.swiss/wallet` is one): the app creates and connects it, and
 * this package neither imports that package nor the Breez SDK. While the component is mounted the hook follows the
 * session and keeps balance and payments current; when it unmounts it stops both and declines a send that still
 * waits for the user. The session itself is not disconnected: it belongs to the app.
 *
 * To share one wallet state between screens, use `SparkWalletContextProvider` and `useSparkWalletContext`.
 */
export function useSparkWallet(
  session: SparkWalletSession | undefined,
  options: UseSparkWalletOptions = {},
): SparkWalletInterface {
  const { sessionToken, blockchain, refreshMs, paymentsLimit } = options;
  const { checkDestination } = useWalletApi(sessionToken);
  // The store lives as long as the session; a new wallet token must not restart it.
  const check = useRef(checkDestination);
  check.current = checkDestination;

  const store = useMemo(
    () =>
      new SparkWalletStore({
        session,
        checkDestination: (request) => check.current(request),
        blockchain,
        refreshMs,
        paymentsLimit,
      }),
    [session, blockchain, refreshMs, paymentsLimit],
  );

  useEffect(() => {
    store.start();
    return () => store.dispose();
  }, [store]);

  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  return useMemo(
    () => ({
      ...state,
      refresh: store.refresh,
      receive: store.receive,
      resetReceive: store.resetReceive,
      checkDestination: store.checkDestination,
      resetDestination: store.resetDestination,
      send: store.send,
      confirmSend: store.confirmSend,
      declineSend: store.declineSend,
      renewSend: store.renewSend,
      retrySend: store.retrySend,
      followSend: store.followSend,
      resetSend: store.resetSend,
    }),
    [state, store],
  );
}
