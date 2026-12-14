import type {
  WalletSparkAmountFiat,
  WalletSparkCreateReceiveRequest,
  WalletSparkPayments,
  WalletSparkPaymentsQuery,
  WalletSparkRate,
  WalletSparkReceive,
  WalletSparkSend,
  WalletSparkState,
} from './wallet-api';

// The Spark wallet of a device as a screen uses it. `SparkDeviceSession` of `@dfx.swiss/wallet` implements
// `SparkWalletSession`; `useSparkWallet` of `@dfx.swiss/react` takes any object of this shape. The types live here so
// that neither of the two packages depends on the other, and `@dfx.swiss/react` stays free of the Breez SDK.

export type SparkWalletSessionStatus = 'idle' | 'starting' | 'running' | 'paused' | 'retrying' | 'stopped';

/** Why the session stopped for good; a new `connect` is needed. */
export type SparkWalletStopReason =
  | 'disabled'
  | 'locked'
  | 'identity-mismatch'
  | 'address-missing'
  | 'family-disabled'
  | 'unauthorized'
  /** The session was given no wallet account id, so it cannot prove its identity. */
  | 'account-missing'
  /** wallet-api's challenge was not the message of this device's own account, purpose and identity. */
  | 'identity-challenge-invalid'
  /** wallet-api refused the start for want of a proof (`SparkIdentityProofRequired`). */
  | 'identity-proof-required'
  /** wallet-api refused the proof twice, or the signer gave no usable signature (`SparkIdentityProofInvalid`). */
  | 'identity-proof-invalid'
  /** Another account holds a live session on this identity (`SparkIdentityInUse`). */
  | 'identity-in-use';

export interface SparkWalletSessionState {
  status: SparkWalletSessionStatus;
  /** Failed rounds in a row while `retrying`. */
  attempt: number;
  error?: SparkWalletStopReason;
}

/** A destination as the device read it from what the user pasted or scanned. */
export type SparkWalletDestination =
  | { kind: 'spark'; address: string; identityPublicKey: string }
  | { kind: 'bolt11'; invoice: string; amountSats?: number };

/** One payment the user wants to make. */
export interface SparkWalletSendRequest {
  /** What the user pasted or scanned; the device reads it itself. */
  destination: string;
  /** The amount in sats. Not together with `amountFiat`; neither for an invoice that carries its own amount. */
  amountSats?: number;
  /** The amount in fiat instead: wallet-api converts it once, and the user confirms the sats it answers. */
  amountFiat?: WalletSparkAmountFiat;
  /**
   * An optional upper bound for the total (amount plus fee), in sats, checked before the user is asked. Without it
   * the total is fixed by what the user confirms once the send is prepared: the device signs only the package whose
   * amount and fee the confirmation showed. The fee is then bounded by nothing but that confirmation, so the screen
   * must show it.
   */
  maxTotalSats?: number;
  /**
   * A UUID made once per payment intent and used again for every repetition of it, so that a lost answer never creates
   * a second send. The session makes one when it is absent and reports it with the first progress.
   */
  clientRequestId?: string;
}

/** What the user confirms before the device signs: exactly these sats, to this destination. */
export interface SparkWalletPreparedSend {
  id: string;
  clientRequestId: string;
  destination: SparkWalletDestination;
  /** The amount of the prepared package, in sats. */
  amountSat: number;
  /** Its fee, in sats. */
  feeSat: number;
  /** `amountSat + feeSat`: what leaves the wallet, and the most the device signs after this confirmation. */
  totalSat: number;
  /** The fiat amount the user entered, when the amount was entered in fiat. */
  amountFiat: WalletSparkAmountFiat | null;
  /** The price wallet-api converted it with; the device checked that `amountSat` is that conversion. */
  rate: WalletSparkRate | null;
  /** For an invoice: when it expires, ISO 8601. */
  invoiceExpiresAt: string | null;
  /** When this package expires, ISO 8601: it must be confirmed and signed before. */
  expiresAt: string;
  /** How often the send was renewed in this call; above 0 the user sees a newer package than before. */
  renewals: number;
}

/**
 * The answer to a prepared send: `true` signs it, `false` declines it, `'renew'` asks for a current package and
 * confirms that one again.
 */
export type SparkWalletSendDecision = boolean | 'renew';

/**
 * `verifying`: the user confirmed, and the account's setting "passkey before every payment" is on: the passkey prompt
 * is open. The device signs only after the authenticator answered.
 */
export type SparkWalletSendStage = 'creating' | 'preparing' | 'confirming' | 'verifying' | 'signing' | 'following';

/**
 * "Passkey before every payment" as a screen uses it: reading the account's setting and changing it, which needs a
 * passkey assertion in both directions. `PaymentConfirmation` of `@dfx.swiss/wallet` implements it.
 */
export interface WalletPaymentConfirmationControl {
  /** The setting as wallet-api holds it now; `false` while the feature is off. */
  setting(): Promise<boolean>;
  /** Asks the passkey and stores the new value; answers the value wallet-api stored. */
  change(passkeyBeforePayment: boolean): Promise<boolean>;
}

export interface SparkWalletSendProgress {
  stage: SparkWalletSendStage;
  /** The request id of this payment intent; keep it to repeat the same intent. */
  clientRequestId: string;
  /** The send at wallet-api, once it is known. */
  sendId?: string;
}

/**
 * Where a send ended, or stands:
 * - `published`: paid;
 * - `failed`, `refused`, `expired`: not paid, a new payment may be made;
 * - `unknown`: wallet-api could not tell whether the payment went out and settles it later from the wallet's
 *   payments. It must NOT be made again as a new payment; read it again later;
 * - `pending`: signed and still on its way when the wait ended; not final, follow it again;
 * - `open`: not signed yet (requested or prepared).
 */
export type SparkWalletSendOutcome = 'published' | 'failed' | 'refused' | 'expired' | 'unknown' | 'pending' | 'open';

export interface SparkWalletSendResult {
  send: WalletSparkSend;
  outcome: SparkWalletSendOutcome;
  /** True for `published`, `failed`, `refused` and `expired`: nothing more will happen to this send. */
  final: boolean;
  /** True only for `failed`, `refused` and `expired`: the payment did not go out, a new one may be made. */
  mayPayAgain: boolean;
}

export interface SparkWalletSendOptions {
  /** How long to wait for a prepared package, each time. */
  timeoutMs?: number;
  /** How long to follow the payment after the signature. */
  followTimeoutMs?: number;
  onProgress?: (progress: SparkWalletSendProgress) => void;
}

/** The session of a Spark wallet on this device, as far as a screen uses it. */
export interface SparkWalletSession {
  readonly sessionState: SparkWalletSessionState;
  on(event: 'state', listener: (state: SparkWalletSessionState) => void): () => void;
  /** Balance and sync state of the wallet, as wallet-api holds them. */
  state(): Promise<WalletSparkState>;
  payments(query?: WalletSparkPaymentsQuery): Promise<WalletSparkPayments>;
  receive(request: WalletSparkCreateReceiveRequest, options?: { timeoutMs?: number }): Promise<WalletSparkReceive>;
  /**
   * Creates (or, for a known `clientRequestId`, takes up) the send, lets the user confirm the prepared package,
   * signs and follows the payment to its end.
   */
  send(
    request: SparkWalletSendRequest,
    confirm: (prepared: SparkWalletPreparedSend) => SparkWalletSendDecision | Promise<SparkWalletSendDecision>,
    options?: SparkWalletSendOptions,
  ): Promise<SparkWalletSendResult>;
  /** Reads a send by its id, for example after a reload. */
  readSend(id: string): Promise<SparkWalletSendResult>;
  /** Follows a signed send by its id until it ends or the wait is over. */
  followSend(id: string, options?: { timeoutMs?: number }): Promise<SparkWalletSendResult>;
  /** Sends an unsigned send back to be prepared again. */
  renewSend(id: string): Promise<WalletSparkSend>;
}
