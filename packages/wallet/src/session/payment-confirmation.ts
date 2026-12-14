import type {
  WalletApi,
  WalletPaymentApproval,
  WalletPaymentConfirmation,
  WalletPaymentConfirmationBeginResponse,
  WalletPaymentConfirmationChange,
  WalletPaymentConfirmationControl,
  WalletPaymentKind,
} from '@dfx.swiss/core';
import { isWalletFeatureDisabled } from '@dfx.swiss/core';
import type { PasskeyCeremonies } from '../passkey/ceremonies';
import { base64UrlDecode, base64UrlEncode, equalBytes } from '../util/bytes';
import { WalletError } from '../util/errors';

/**
 * "Passkey before every payment" (product decision E6; wallet-api README, "Payment confirmation"): a setting of the
 * wallet account, off by default. While it is on, a payment is signed only after a fresh passkey assertion with user
 * verification for exactly that payment. wallet-api enforces it (it stores no signature without the assertion); this
 * module is the device's part: it reads the setting, changes it, and asks the passkey before a signature.
 *
 * Three rules shape it (owner decision E6 of 2026-12-14):
 *
 * 1. **The prompt starts in the click.** Safari opens a passkey prompt only inside the user's gesture. So everything
 *    asynchronous (reading the setting, the challenge of wallet-api, building the options) happens before the confirm
 *    step is offered ({@link PaymentPasskey.prepare}, {@link PaymentConfirmation.prepareChange}), and the click calls
 *    one synchronous function that has called `navigator.credentials.get` when it returns
 *    ({@link PaymentApproval.approve}, `change` of a prepared change).
 * 2. **Nothing is signed before the passkey confirmed.** There is no "sign, then ask" path: a payment route that
 *    answers 403 `PaymentConfirmationRequired` ends the payment ({@link PaymentConfirmationRestartError}); what was
 *    prepared and signed for it is discarded, and the app starts the payment again, with the confirmation first.
 * 3. **The option is required.** `BitcoinSend` and `SparkDeviceSession` need `paymentConfirmation`; an app whose
 *    feature is off says so with {@link PAYMENT_CONFIRMATION_DISABLED}.
 */

/** How long a challenge of wallet-api lives (`payment-confirmation/begin` and `setting/begin`). */
export const PAYMENT_CHALLENGE_LIFETIME_MS = 300_000;
/**
 * Refresh rule: while a confirm step is open, the challenge is fetched again this long after it was fetched, 60 s
 * before it runs out, so the click always finds a challenge that still lives.
 */
export const PAYMENT_CHALLENGE_REFRESH_MS = 240_000;

/** A passkey prompt that is ready for the click: its challenge is fetched and its options are built. */
export interface PreparedPasskeyConfirmation {
  /** When the challenge runs out, in milliseconds since the epoch. */
  readonly expiresAt: number;
  /**
   * Opens the passkey prompt now: `navigator.credentials.get` has been called when this returns. To be called
   * synchronously in the click handler, once. Rejects with {@link PasskeyDeclinedError} when the prompt gives no
   * assertion, and with `passkey-challenge-expired` or `passkey-challenge-used` without opening a prompt.
   */
  confirm(): Promise<WalletPaymentConfirmation>;
}

/** What `BitcoinSend` and `SparkDeviceSession` need of {@link PaymentConfirmation}. */
export interface PaymentPasskey {
  /** Whether the account's setting is on, read from wallet-api now. */
  required(): Promise<boolean>;
  /** Fetches the challenge for one payment, before the user is asked; the click then calls `confirm` of the answer. */
  prepare(kind: WalletPaymentKind, paymentId: string): Promise<PreparedPasskeyConfirmation>;
}

export interface PaymentConfirmationOptions {
  /** `DfxApiClient.wallet`, or a `WalletApi` of its own. */
  api: Pick<
    WalletApi,
    | 'paymentConfirmation'
    | 'paymentConfirmationSettingBegin'
    | 'paymentConfirmationSetting'
    | 'paymentConfirmationBegin'
  >;
  /** Wallet session token; default the token stored on `api`. */
  token?: string;
  /** The passkey ceremonies of this page (`PasskeyCeremonies`), as `WalletApiAuth` uses them. */
  ceremonies: Pick<PasskeyCeremonies, 'assert' | 'rpId'>;
  /**
   * The feature switch: `features.paymentConfirmation` of wallet-api's `GET /v1/wallet/config`. Exactly `false` means
   * the feature is off in this environment: the setting is not read (no request) and counts as off. Left out, the
   * setting is read, and wallet-api's 403 `WalletFeatureDisabled` counts as off.
   */
  enabled?: boolean;
  /** Clock for the lifetime of a challenge (default `Date.now`). */
  now?: () => number;
}

/**
 * The passkey prompt did not give an assertion: the user cancelled it, it timed out, the browser refused it (for
 * example for want of a user gesture), or the authenticator answered a passkey the account does not hold. Nothing was
 * signed. `cause` is the error of the ceremony.
 */
export class PasskeyDeclinedError extends WalletError {
  constructor(cause: unknown) {
    super('passkey-declined', 'The passkey did not confirm', { cause });
  }
}

/**
 * A payment route answered 403 `PaymentConfirmationRequired`: the account asks for the passkey before every payment,
 * and this payment was prepared without it (the setting was switched on meanwhile) or its assertion did not count.
 * wallet-api stored nothing. What was prepared and signed for the payment is discarded: the prepared Bitcoin payment
 * is released and its transaction never submitted, the Spark send is refused. Start the payment again; it then asks
 * the passkey first. `cause` is wallet-api's refusal (with its `userMessage`).
 */
export class PaymentConfirmationRestartError extends WalletError {
  constructor(cause: unknown) {
    super(
      'payment-confirmation-restart',
      'The account asks for the passkey before every payment; start the payment again',
      { cause },
    );
  }
}

/** A refusal of a payment route that means: the account's setting is on and this request carried no assertion. */
export function isPaymentConfirmationRequired(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'PaymentConfirmationRequired';
}

export class PaymentConfirmation implements PaymentPasskey, WalletPaymentConfirmationControl {
  private readonly now: () => number;

  constructor(private readonly options: PaymentConfirmationOptions) {
    this.now = options.now ?? Date.now;
  }

  /**
   * The account's setting as wallet-api holds it now (`GET /v1/wallet/payment-confirmation`): one request, never a
   * remembered value, because the setting belongs to the account and another device may have changed it. `false`
   * while the feature is off.
   */
  async setting(): Promise<boolean> {
    if (this.options.enabled === false) return false;
    try {
      const answer = await this.options.api.paymentConfirmation(this.options.token);
      // Fail closed: anything but an explicit `false` asks for the passkey; wallet-api decides in the end.
      return answer?.passkeyBeforePayment !== false;
    } catch (error) {
      if (isWalletFeatureDisabled(error)) return false;
      throw error;
    }
  }

  required(): Promise<boolean> {
    return this.setting();
  }

  /**
   * Prepares a change of the setting: the challenge of wallet-api (`POST …/setting/begin`), fetched when the row of
   * the setting is shown. The click calls `change(value)` of the answer, which opens the passkey prompt at once and
   * then stores the value (`PUT …/setting`). Both directions need the passkey, so an unlocked device alone cannot
   * switch the check off. `change` rejects with {@link PasskeyDeclinedError} when the prompt gives no assertion;
   * refusals of wallet-api are its `ApiException` (403 `WalletFeatureDisabled`, 400 `ChallengeInvalid`, 429
   * `ChallengeRateLimited`, …). A challenge lives {@link PAYMENT_CHALLENGE_LIFETIME_MS} and is used once: prepare a
   * new change after each one, and before the old one runs out.
   */
  async prepareChange(): Promise<WalletPaymentConfirmationChange> {
    const { api, token } = this.options;
    const fetchedAt = this.now();
    const prepared = this.prepared(await api.paymentConfirmationSettingBegin(token), fetchedAt);
    return {
      expiresAt: prepared.expiresAt,
      change: (passkeyBeforePayment: boolean): Promise<boolean> => {
        if (typeof passkeyBeforePayment !== 'boolean') {
          return Promise.reject(new WalletError('invalid-options', 'The setting is true or false'));
        }
        // No `await` before this call: it opens the prompt inside the click.
        return prepared
          .confirm()
          .then((confirmation) => api.paymentConfirmationSetting({ passkeyBeforePayment, ...confirmation }, token))
          .then((answer) => answer.passkeyBeforePayment);
      },
    };
  }

  /**
   * Prepares the assertion for one payment: a challenge of wallet-api bound to this account and this payment
   * (`POST …/begin`), fetched before the user is asked. `confirm()` of the answer opens the prompt; what it resolves
   * with goes as `confirmation` with the payment's signature and allows one signature.
   */
  async prepare(kind: WalletPaymentKind, paymentId: string): Promise<PreparedPasskeyConfirmation> {
    const fetchedAt = this.now();
    return this.prepared(
      await this.options.api.paymentConfirmationBegin({ kind, paymentId }, this.options.token),
      fetchedAt,
    );
  }

  /**
   * The prompt of one begin answer, ready for the click: user verification required, no PRF extension (the assertion
   * proves the passkey, it derives nothing, and wallet-api refuses PRF results), pinned to the only allowed passkey.
   * Everything that can be checked without the user is checked here, before the click. `confirm` contains no `await`
   * before the ceremony: `ceremonies.assert` calls `navigator.credentials.get` before it returns its promise, and it
   * checks the user activation of the page itself.
   */
  private prepared(begin: WalletPaymentConfirmationBeginResponse, fetchedAt: number): PreparedPasskeyConfirmation {
    const { ceremonies } = this.options;
    if (begin.rpId !== undefined && begin.rpId !== ceremonies.rpId) {
      throw new WalletError(
        'wrong-origin',
        `The server expects RP ID ${begin.rpId}, this wallet uses ${ceremonies.rpId}`,
      );
    }
    const allowed = (begin.allowCredentials ?? []).map((credential) => credential.id);
    const pinned = allowed.length === 1 ? base64UrlDecode(allowed[0]) : undefined;
    const challenge = base64UrlDecode(begin.challenge);
    const expiresAt = fetchedAt + PAYMENT_CHALLENGE_LIFETIME_MS;
    let used = false;
    return {
      expiresAt,
      confirm: (): Promise<WalletPaymentConfirmation> => {
        if (used) {
          return Promise.reject(new WalletError('passkey-challenge-used', 'A challenge opens one passkey prompt'));
        }
        used = true;
        if (this.now() >= expiresAt) {
          return Promise.reject(
            new WalletError('passkey-challenge-expired', 'The challenge of the passkey prompt has run out'),
          );
        }
        let ceremony: ReturnType<PasskeyCeremonies['assert']>;
        try {
          ceremony = ceremonies.assert({ challenge, credentialId: pinned, withoutPrf: true });
        } catch (error) {
          return Promise.reject(new PasskeyDeclinedError(error));
        }
        return ceremony.then(
          (assertion) => {
            const credential = base64UrlEncode(assertion.credentialId);
            if (
              (pinned && !equalBytes(assertion.credentialId, pinned)) ||
              (allowed.length > 0 && !allowed.includes(credential))
            ) {
              throw new PasskeyDeclinedError(
                new WalletError('credential-mismatch', 'The authenticator returned a passkey this account cannot use'),
              );
            }
            return { challengeId: begin.challengeId, response: assertion.assertion };
          },
          // No request to wallet-api runs in the ceremony: every failure is a prompt that gave nothing.
          (error: unknown) => {
            throw new PasskeyDeclinedError(error);
          },
        );
      },
    };
  }
}

/**
 * "Passkey before every payment" switched off by the app, said explicitly (the option is required, so leaving it out
 * is no way to say it): the setting is never read and counts as off, and nothing can be prepared. wallet-api still
 * decides: for an account whose setting is on it refuses the signature, and the payment ends with
 * {@link PaymentConfirmationRestartError}.
 */
export const PAYMENT_CONFIRMATION_DISABLED: PaymentPasskey & WalletPaymentConfirmationControl = Object.freeze({
  disabled: true,
  required: async () => false,
  setting: async () => false,
  prepare: async (): Promise<PreparedPasskeyConfirmation> => {
    throw new WalletError('payment-confirmation-disabled', '"Passkey before every payment" is switched off');
  },
  prepareChange: async (): Promise<WalletPaymentConfirmationChange> => {
    throw new WalletError('payment-confirmation-disabled', '"Passkey before every payment" is switched off');
  },
});

/** Whether `value` can stand as the required option `paymentConfirmation`. */
export function isPaymentPasskey(value: unknown): value is PaymentPasskey {
  const candidate = value as Partial<PaymentPasskey> | null | undefined;
  return typeof candidate?.required === 'function' && typeof candidate.prepare === 'function';
}

export interface PaymentApprovalOptions {
  /** The setting, when the caller has read it for this payment already; read from wallet-api otherwise. */
  required?: boolean;
  /** Told when the passkey prompt opens and when it has ended, with or without an assertion. */
  onPrompt?: (state: 'open' | 'closed') => void;
}

/**
 * The passkey step of one confirm step of one payment, shared by `BitcoinSend` and `SparkDeviceSession`
 * (`WalletPaymentApproval` of `@dfx.swiss/core` towards the app).
 *
 * {@link PaymentApproval.open} runs before the confirm step is offered: it reads the setting and, while it is on,
 * fetches the challenge. While the step is open the challenge is fetched again every
 * {@link PAYMENT_CHALLENGE_REFRESH_MS}. The app calls {@link approve} in the confirming click: the prompt opens at
 * once. After the user's yes the payment awaits {@link confirmation} and signs only then.
 */
export class PaymentApproval implements WalletPaymentApproval {
  private pending?: Promise<WalletPaymentConfirmation>;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  private constructor(
    private readonly refresh: () => Promise<PreparedPasskeyConfirmation>,
    private prepared: PreparedPasskeyConfirmation | undefined,
    private readonly onPrompt?: (state: 'open' | 'closed') => void,
  ) {
    if (prepared) this.schedule();
  }

  /** Everything asynchronous of the passkey step, before the user is asked. */
  static async open(
    passkey: PaymentPasskey,
    kind: WalletPaymentKind,
    paymentId: string,
    options: PaymentApprovalOptions = {},
  ): Promise<PaymentApproval> {
    const required = options.required ?? (await passkey.required());
    const prepare = () => passkey.prepare(kind, paymentId);
    return new PaymentApproval(prepare, required ? await prepare() : undefined, options.onPrompt);
  }

  get passkeyRequired(): boolean {
    return this.prepared !== undefined;
  }

  /** Synchronous, for the click handler: while the passkey is required, the prompt is open when this returns. */
  approve(): void {
    if (!this.prepared || this.pending || this.closed) return;
    this.stopRefresh();
    this.report('open');
    this.pending = this.prepared.confirm();
    // The outcome is read in `confirmation()`; until then a failed prompt must not count as unhandled.
    this.pending.then(
      () => this.report('closed'),
      () => this.report('closed'),
    );
  }

  /**
   * After the user's yes and before anything is signed: the assertion of the prompt `approve()` opened, or
   * `undefined` while the account asks for none. Throws `passkey-not-started` when the passkey is required and
   * `approve()` was not called in the click, and what the prompt rejected with ({@link PasskeyDeclinedError}).
   */
  async confirmation(): Promise<WalletPaymentConfirmation | undefined> {
    if (!this.prepared) return undefined;
    if (!this.pending) {
      throw new WalletError(
        'passkey-not-started',
        'The passkey prompt must be started in the confirming click: call approval.approve() there',
      );
    }
    return this.pending;
  }

  /** Ends the step: no further refresh. A prompt that is open keeps its outcome. */
  close(): void {
    this.closed = true;
    this.stopRefresh();
  }

  private schedule(): void {
    this.timer = setTimeout(() => void this.renew(), PAYMENT_CHALLENGE_REFRESH_MS);
  }

  private async renew(): Promise<void> {
    try {
      const next = await this.refresh();
      if (this.closed || this.pending) return;
      this.prepared = next;
    } catch {
      // The challenge at hand stays; if it has run out at the click, the payment ends with
      // `passkey-challenge-expired` and is started again.
    }
    if (!this.closed && !this.pending) this.schedule();
  }

  private stopRefresh(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private report(state: 'open' | 'closed'): void {
    try {
      this.onPrompt?.(state);
    } catch {
      // A screen that fails to show the prompt does not change the payment.
    }
  }
}
