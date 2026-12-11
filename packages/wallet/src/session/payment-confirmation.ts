import type {
  WalletApi,
  WalletPaymentConfirmation,
  WalletPaymentConfirmationBeginResponse,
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
 * class is the device's part: it reads the setting, changes it, and asks the passkey before a signature.
 *
 * `BitcoinSend` and `SparkDeviceSession` take an instance as `paymentConfirmation` and run the check themselves,
 * before the key signs, not in the user interface. Without an instance they work as before and ask nothing.
 */

/** What `BitcoinSend` and `SparkDeviceSession` need of {@link PaymentConfirmation}. */
export interface PaymentPasskey {
  /** Whether the account's setting is on, read from wallet-api now. */
  required(): Promise<boolean>;
  /** Asks the passkey for one payment and answers what goes with its signature. */
  confirm(kind: WalletPaymentKind, paymentId: string): Promise<WalletPaymentConfirmation>;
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

/** A refusal of a payment route that means: the account's setting is on and this request carried no assertion. */
export function isPaymentConfirmationRequired(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'PaymentConfirmationRequired';
}

export class PaymentConfirmation implements PaymentPasskey, WalletPaymentConfirmationControl {
  constructor(private readonly options: PaymentConfirmationOptions) {}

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
   * Switches the setting on or off: a challenge of wallet-api (`POST …/setting/begin`), one passkey assertion with
   * user verification, then `PUT …/setting`. Both directions need the passkey, so an unlocked device alone cannot
   * switch the check off. Call it from the click that asks for the change (the prompt needs a user gesture in some
   * browsers). Throws {@link PasskeyDeclinedError} when the prompt gives no assertion; refusals of wallet-api are its
   * `ApiException` (403 `WalletFeatureDisabled`, 400 `ChallengeInvalid`, 429 `ChallengeRateLimited`, …).
   */
  async change(passkeyBeforePayment: boolean): Promise<boolean> {
    if (typeof passkeyBeforePayment !== 'boolean') {
      throw new WalletError('invalid-options', 'The setting is true or false');
    }
    const { api, token } = this.options;
    const confirmation = await this.assert(await api.paymentConfirmationSettingBegin(token));
    const answer = await api.paymentConfirmationSetting({ passkeyBeforePayment, ...confirmation }, token);
    return answer.passkeyBeforePayment;
  }

  /**
   * The assertion for one payment: a challenge of wallet-api bound to this account and this payment
   * (`POST …/begin`), then the passkey prompt. The answer goes as `confirmation` with the payment's signature; it
   * allows one signature. Throws {@link PasskeyDeclinedError} when the prompt gives no assertion.
   */
  async confirm(kind: WalletPaymentKind, paymentId: string): Promise<WalletPaymentConfirmation> {
    return this.assert(await this.options.api.paymentConfirmationBegin({ kind, paymentId }, this.options.token));
  }

  /**
   * One assertion on the options of a begin answer: user verification required, no PRF extension (the assertion
   * proves the passkey, it derives nothing, and wallet-api refuses PRF results), pinned to the only allowed passkey.
   * It does not ask for a fresh user activation itself: the prompt follows a request to wallet-api, and the browser
   * decides whether the gesture still holds.
   */
  private async assert(begin: WalletPaymentConfirmationBeginResponse): Promise<WalletPaymentConfirmation> {
    const { ceremonies } = this.options;
    if (begin.rpId !== undefined && begin.rpId !== ceremonies.rpId) {
      throw new WalletError(
        'wrong-origin',
        `The server expects RP ID ${begin.rpId}, this wallet uses ${ceremonies.rpId}`,
      );
    }
    const allowed = (begin.allowCredentials ?? []).map((credential) => credential.id);
    const pinned = allowed.length === 1 ? base64UrlDecode(allowed[0]) : undefined;
    let assertion: Awaited<ReturnType<PasskeyCeremonies['assert']>>;
    try {
      assertion = await ceremonies.assert({
        challenge: base64UrlDecode(begin.challenge),
        credentialId: pinned,
        continueCeremony: true,
        withoutPrf: true,
      });
    } catch (error) {
      // No request to wallet-api runs in here: every failure is a prompt that gave nothing.
      throw new PasskeyDeclinedError(error);
    }
    const used = base64UrlEncode(assertion.credentialId);
    if ((pinned && !equalBytes(assertion.credentialId, pinned)) || (allowed.length > 0 && !allowed.includes(used))) {
      throw new PasskeyDeclinedError(
        new WalletError('credential-mismatch', 'The authenticator returned a passkey this account cannot use'),
      );
    }
    return { challengeId: begin.challengeId, response: assertion.assertion };
  }
}
