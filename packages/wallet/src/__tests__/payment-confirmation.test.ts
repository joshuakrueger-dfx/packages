/**
 * "Passkey before every payment": reading the account's setting, changing it with the passkey, and the assertion for
 * one payment. The ceremonies are the real `PasskeyCeremonies` over a fake `navigator.credentials`, so the options
 * the authenticator gets are checked: user verification, no PRF extension. Everything is imported through the
 * package root.
 */
import type { WalletApi, WalletPaymentConfirmationBeginResponse } from '@dfx.swiss/core';
import { ApiException } from '@dfx.swiss/core';
import {
  isPaymentConfirmationRequired,
  PasskeyCeremonies,
  PasskeyDeclinedError,
  PaymentConfirmation,
  RP_IDS,
  WalletError,
} from '../index';
import type { PaymentPasskey } from '../index';
import type { CeremonyCredentials, CeremonyWindow } from '../passkey/ceremonies';

const CREDENTIAL_ID = new Uint8Array([9, 9, 9]);
const OTHER_ID = new Uint8Array([7, 7]);
const PRF = new Uint8Array(32).fill(5);
const CHALLENGE = new Uint8Array([1, 2, 3, 4]);

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

class FakeCredentials implements CeremonyCredentials {
  next: PublicKeyCredential | null | Error = null;
  readonly got: CredentialRequestOptions[] = [];

  async create(): Promise<PublicKeyCredential | null> {
    throw new Error('a payment confirmation creates no passkey');
  }

  async get(options: CredentialRequestOptions): Promise<PublicKeyCredential | null> {
    this.got.push(options);
    if (this.next instanceof Error) throw this.next;
    return this.next;
  }
}

/** An assertion as an authenticator returns it; with `prf` it also answers PRF results, although none were asked. */
function fakeCredential(id = CREDENTIAL_ID, prf?: Uint8Array): PublicKeyCredential {
  return {
    id: base64url(id),
    rawId: id.slice().buffer,
    type: 'public-key',
    authenticatorAttachment: 'platform',
    response: {
      clientDataJSON: new Uint8Array([1]).buffer,
      authenticatorData: new Uint8Array(37).buffer,
      signature: new Uint8Array([3]).buffer,
      userHandle: new Uint8Array(32).fill(1).buffer,
    },
    getClientExtensionResults: () => (prf ? { prf: { results: { first: prf } } } : {}),
  } as unknown as PublicKeyCredential;
}

function options(change: Partial<WalletPaymentConfirmationBeginResponse> = {}): WalletPaymentConfirmationBeginResponse {
  return {
    challenge: base64url(CHALLENGE),
    rpId: RP_IDS.stg,
    timeout: 60000,
    userVerification: 'required',
    allowCredentials: [{ id: base64url(CREDENTIAL_ID), type: 'public-key' }],
    challengeId: '5d3c6f0e-8f2b-4a7e-9c55-2c1d7e0a9b11',
    ...change,
  } as WalletPaymentConfirmationBeginResponse;
}

function setup(change: { enabled?: boolean; activation?: boolean } = {}) {
  const api = {
    paymentConfirmation: jest.fn(async (): Promise<unknown> => ({ passkeyBeforePayment: true })),
    paymentConfirmationSettingBegin: jest.fn(async () => options()),
    paymentConfirmationSetting: jest.fn(async (request: { passkeyBeforePayment: boolean }) => ({
      passkeyBeforePayment: request.passkeyBeforePayment,
    })),
    paymentConfirmationBegin: jest.fn(async () => options()),
  };
  const credentials = new FakeCredentials();
  credentials.next = fakeCredential();
  const win = {
    location: { hostname: RP_IDS.stg },
    // The prompt follows a request to wallet-api: it must not depend on a fresh activation here.
    navigator: { userAgent: 'TestBrowser/1.0', userActivation: { isActive: change.activation ?? false } },
  } as unknown as CeremonyWindow;
  const confirmation = new PaymentConfirmation({
    api: api as unknown as WalletApi,
    token: 'tok',
    ceremonies: new PasskeyCeremonies('stg', credentials, win),
    ...(change.enabled === undefined ? {} : { enabled: change.enabled }),
  });
  return { api, credentials, confirmation };
}

function requestOf(credentials: FakeCredentials, index = 0): PublicKeyCredentialRequestOptions {
  return credentials.got[index].publicKey as PublicKeyCredentialRequestOptions;
}

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('PaymentConfirmation: the setting', () => {
  it.each([true, false])('reads %p from wallet-api with the wallet session, every time anew', async (value) => {
    const { api, confirmation } = setup();
    api.paymentConfirmation.mockResolvedValue({ passkeyBeforePayment: value });

    await expect(confirmation.setting()).resolves.toBe(value);
    await expect(confirmation.required()).resolves.toBe(value);
    expect(api.paymentConfirmation).toHaveBeenCalledTimes(2);
    expect(api.paymentConfirmation).toHaveBeenCalledWith('tok');

    api.paymentConfirmation.mockResolvedValue({ passkeyBeforePayment: !value });
    await expect(confirmation.required()).resolves.toBe(!value);
  });

  it('counts as off without a request while the feature is switched off', async () => {
    const { api, confirmation } = setup({ enabled: false });

    await expect(confirmation.setting()).resolves.toBe(false);
    await expect(confirmation.required()).resolves.toBe(false);
    expect(api.paymentConfirmation).not.toHaveBeenCalled();
  });

  it('reads the setting when the feature is on, and counts a refused feature as off', async () => {
    const on = setup({ enabled: true });
    await expect(on.confirmation.setting()).resolves.toBe(true);
    expect(on.api.paymentConfirmation).toHaveBeenCalledTimes(1);

    const off = setup();
    off.api.paymentConfirmation.mockRejectedValue(new ApiException(403, 'x', 'WalletFeatureDisabled'));
    await expect(off.confirmation.setting()).resolves.toBe(false);
  });

  it.each([
    ['an answer without the field', {}],
    ['a value that is no boolean', { passkeyBeforePayment: 'false' }],
    ['no answer', null],
  ])('asks for the passkey after %s: only an explicit false switches it off', async (_label, answer) => {
    const { api, confirmation } = setup();
    api.paymentConfirmation.mockResolvedValue(answer);

    await expect(confirmation.required()).resolves.toBe(true);
  });

  it('passes on every other failure of the read, so no payment goes on without knowing the setting', async () => {
    const { api, confirmation } = setup();
    const offline = new ApiException(0, 'Network error');
    api.paymentConfirmation.mockRejectedValue(offline);

    expect(await failure(() => confirmation.required())).toBe(offline);
  });
});

describe('PaymentConfirmation: changing the setting', () => {
  it.each([true, false])('asks the passkey and stores %p with the assertion', async (value) => {
    const { api, credentials, confirmation } = setup();

    await expect(confirmation.change(value)).resolves.toBe(value);

    expect(api.paymentConfirmationSettingBegin).toHaveBeenCalledWith('tok');
    expect(credentials.got).toHaveLength(1);
    expect(api.paymentConfirmationSetting).toHaveBeenCalledWith(
      {
        passkeyBeforePayment: value,
        challengeId: '5d3c6f0e-8f2b-4a7e-9c55-2c1d7e0a9b11',
        response: expect.objectContaining({ id: base64url(CREDENTIAL_ID), type: 'public-key' }),
      },
      'tok',
    );
    // The prompt comes between the two requests.
    expect(api.paymentConfirmationSettingBegin.mock.invocationCallOrder[0]).toBeLessThan(
      api.paymentConfirmationSetting.mock.invocationCallOrder[0],
    );
  });

  it('answers the value wallet-api stored', async () => {
    const { api, confirmation } = setup();
    api.paymentConfirmationSetting.mockResolvedValue({ passkeyBeforePayment: false });

    await expect(confirmation.change(true)).resolves.toBe(false);
  });

  it.each([undefined, 'true', 1, null])('refuses %p as a value before anything is asked', async (value) => {
    const { api, credentials, confirmation } = setup();

    const error = await failure(() => confirmation.change(value as unknown as boolean));
    expect((error as WalletError).code).toBe('invalid-options');
    expect(api.paymentConfirmationSettingBegin).not.toHaveBeenCalled();
    expect(credentials.got).toHaveLength(0);
  });

  it('stores nothing when the prompt is cancelled', async () => {
    const { api, credentials, confirmation } = setup();
    const cancelled = Object.assign(new Error('The operation was not allowed'), { name: 'NotAllowedError' });
    credentials.next = cancelled;

    const error = await failure(() => confirmation.change(false));
    expect(error).toBeInstanceOf(PasskeyDeclinedError);
    expect(error).toBeInstanceOf(WalletError);
    expect((error as WalletError).code).toBe('passkey-declined');
    expect((error as { cause?: unknown }).cause).toBe(cancelled);
    expect(api.paymentConfirmationSetting).not.toHaveBeenCalled();
  });

  it('passes on the refusals of wallet-api', async () => {
    const off = setup();
    const disabled = new ApiException(403, 'x', 'WalletFeatureDisabled');
    off.api.paymentConfirmationSettingBegin.mockRejectedValue(disabled);
    expect(await failure(() => off.confirmation.change(true))).toBe(disabled);
    expect(off.credentials.got).toHaveLength(0);

    const invalid = setup();
    const refused = new ApiException(400, 'x', 'ChallengeInvalid');
    invalid.api.paymentConfirmationSetting.mockRejectedValue(refused);
    expect(await failure(() => invalid.confirmation.change(true))).toBe(refused);
  });
});

describe('PaymentConfirmation: the assertion for one payment', () => {
  it.each([
    ['bitcoin', '44444444-4444-4444-8444-444444444444'],
    ['spark', '0193002d-0000-7000-8000-000000000001'],
  ] as const)(
    'begins the challenge of a %s payment by its id and answers what goes with the signature',
    async (kind, id) => {
      const { api, credentials, confirmation } = setup();
      const passkey: PaymentPasskey = confirmation;

      const answer = await passkey.confirm(kind, id);

      expect(api.paymentConfirmationBegin).toHaveBeenCalledWith({ kind, paymentId: id }, 'tok');
      expect(credentials.got).toHaveLength(1);
      expect(answer).toEqual({
        challengeId: '5d3c6f0e-8f2b-4a7e-9c55-2c1d7e0a9b11',
        response: expect.objectContaining({ id: base64url(CREDENTIAL_ID), type: 'public-key' }),
      });
      expect(Object.keys(answer).sort()).toEqual(['challengeId', 'response']);
    },
  );

  it('asks for user verification, the challenge of wallet-api and the one allowed passkey, without the PRF extension', async () => {
    const { credentials, confirmation } = setup();

    await confirmation.confirm('spark', 's-1');

    const request = requestOf(credentials);
    expect(request.userVerification).toBe('required');
    expect(request.rpId).toBe(RP_IDS.stg);
    expect(new Uint8Array(request.challenge as ArrayBuffer)).toEqual(CHALLENGE);
    expect(request.allowCredentials).toHaveLength(1);
    expect(new Uint8Array(request.allowCredentials?.[0].id as ArrayBuffer)).toEqual(CREDENTIAL_ID);
    // No PRF input reaches the authenticator: the assertion proves the passkey and derives nothing.
    expect(request).not.toHaveProperty('extensions');
    expect(JSON.stringify(Object.keys(request))).not.toContain('extensions');
  });

  it('sends no PRF results even when an authenticator answers some', async () => {
    const { credentials, confirmation } = setup();
    credentials.next = fakeCredential(CREDENTIAL_ID, PRF);

    const answer = await confirmation.confirm('bitcoin', 'p-1');

    const sent = JSON.stringify(answer);
    expect(sent).not.toContain('prf');
    expect(sent).not.toContain(base64url(PRF));
  });

  it('does not ask for a fresh user activation itself, with and without one', async () => {
    const without = setup({ activation: false });
    await expect(without.confirmation.confirm('spark', 's-1')).resolves.toBeDefined();
    const withOne = setup({ activation: true });
    await expect(withOne.confirmation.confirm('spark', 's-1')).resolves.toBeDefined();
  });

  it('leaves the choice to the authenticator when wallet-api allows several passkeys or names none', async () => {
    const several = setup();
    several.api.paymentConfirmationBegin.mockResolvedValue(
      options({
        allowCredentials: [
          { id: base64url(OTHER_ID), type: 'public-key' },
          { id: base64url(CREDENTIAL_ID), type: 'public-key' },
        ],
      }),
    );
    await expect(several.confirmation.confirm('spark', 's-1')).resolves.toBeDefined();
    expect(requestOf(several.credentials).allowCredentials).toBeUndefined();

    const none = setup();
    none.api.paymentConfirmationBegin.mockResolvedValue(options({ allowCredentials: undefined, rpId: undefined }));
    await expect(none.confirmation.confirm('spark', 's-1')).resolves.toBeDefined();
    expect(requestOf(none.credentials).allowCredentials).toBeUndefined();
  });

  it.each([
    ['the user cancels the prompt', Object.assign(new Error('cancelled'), { name: 'NotAllowedError' })],
    ['the prompt times out', Object.assign(new Error('timeout'), { name: 'TimeoutError' })],
    ['the authenticator answers nothing', null],
  ])('gives no assertion when %s', async (_label, outcome) => {
    const { credentials, confirmation } = setup();
    credentials.next = outcome;

    const error = await failure(() => confirmation.confirm('bitcoin', 'p-1'));
    expect(error).toBeInstanceOf(PasskeyDeclinedError);
    expect((error as WalletError).code).toBe('passkey-declined');
    expect((error as { cause?: unknown }).cause).toBeDefined();
  });

  it.each([
    ['another passkey than the one allowed', [CREDENTIAL_ID]],
    ['a passkey that is not among the allowed ones', [CREDENTIAL_ID, new Uint8Array([5])]],
  ])('gives no assertion when the authenticator answers %s', async (_label, allowed) => {
    const { api, credentials, confirmation } = setup();
    api.paymentConfirmationBegin.mockResolvedValue(
      options({ allowCredentials: allowed.map((id) => ({ id: base64url(id), type: 'public-key' as const })) }),
    );
    credentials.next = fakeCredential(OTHER_ID);

    const error = await failure(() => confirmation.confirm('spark', 's-1'));
    expect(error).toBeInstanceOf(PasskeyDeclinedError);
    expect(((error as { cause?: unknown }).cause as WalletError).code).toBe('credential-mismatch');
  });

  it('opens no prompt for a challenge of another relying party', async () => {
    const { api, credentials, confirmation } = setup();
    api.paymentConfirmationBegin.mockResolvedValue(options({ rpId: RP_IDS.prd }));

    expect(((await failure(() => confirmation.confirm('spark', 's-1'))) as WalletError).code).toBe('wrong-origin');
    expect(credentials.got).toHaveLength(0);
  });

  it.each([
    ['PrepareNotFound', 404],
    ['SparkRequestNotFound', 404],
    ['ChallengeRateLimited', 429],
    ['ChallengeLockBusy', 503],
    ['WalletFeatureDisabled', 403],
  ])('passes on %s of the begin and opens no prompt', async (code, status) => {
    const { api, credentials, confirmation } = setup();
    const refusal = new ApiException(status, 'x', code);
    api.paymentConfirmationBegin.mockRejectedValue(refusal);

    expect(await failure(() => confirmation.confirm('spark', 's-1'))).toBe(refusal);
    expect(credentials.got).toHaveLength(0);
  });
});

describe('isPaymentConfirmationRequired', () => {
  it('reads the refusal by its code only', () => {
    expect(isPaymentConfirmationRequired(new ApiException(403, 'x', 'PaymentConfirmationRequired'))).toBe(true);
    expect(isPaymentConfirmationRequired({ code: 'PaymentConfirmationRequired' })).toBe(true);
    expect(isPaymentConfirmationRequired(new ApiException(403, 'PaymentConfirmationRequired'))).toBe(false);
    expect(isPaymentConfirmationRequired(new ApiException(403, 'x', 'WalletFeatureDisabled'))).toBe(false);
    expect(isPaymentConfirmationRequired(null)).toBe(false);
    expect(isPaymentConfirmationRequired(undefined)).toBe(false);
  });
});
