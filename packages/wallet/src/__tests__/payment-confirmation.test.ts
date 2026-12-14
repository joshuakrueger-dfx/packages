/**
 * "Passkey before every payment": reading the account's setting, changing it with the passkey, and the assertion for
 * one payment. The ceremonies are the real `PasskeyCeremonies` over a fake `navigator.credentials`, so the options
 * the authenticator gets are checked (user verification, no PRF extension), and so is the moment it is asked: the
 * prompt must start inside the user's click, so `navigator.credentials.get` has been called when the synchronous
 * function of the click returns. Everything is imported through the package root.
 */
import type { WalletApi, WalletPaymentConfirmationBeginResponse } from '@dfx.swiss/core';
import { ApiException } from '@dfx.swiss/core';
import {
  isPaymentConfirmationRequired,
  isPaymentPasskey,
  PasskeyCeremonies,
  PasskeyDeclinedError,
  PAYMENT_CHALLENGE_LIFETIME_MS,
  PAYMENT_CHALLENGE_REFRESH_MS,
  PAYMENT_CONFIRMATION_DISABLED,
  PaymentApproval,
  PaymentConfirmation,
  PaymentConfirmationRestartError,
  RP_IDS,
  WalletError,
} from '../index';
import type { PaymentPasskey, PreparedPasskeyConfirmation } from '../index';
import type { CeremonyCredentials, CeremonyWindow } from '../passkey/ceremonies';

const CREDENTIAL_ID = new Uint8Array([9, 9, 9]);
const OTHER_ID = new Uint8Array([7, 7]);
const PRF = new Uint8Array(32).fill(5);
const CHALLENGE = new Uint8Array([1, 2, 3, 4]);
const CHALLENGE_ID = '5d3c6f0e-8f2b-4a7e-9c55-2c1d7e0a9b11';
const START = Date.parse('2026-12-01T12:00:00.000Z');

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

/** `navigator.credentials`: `got` holds the options of every `get`, pushed the moment `get` is called. */
class FakeCredentials implements CeremonyCredentials {
  next: PublicKeyCredential | null | Error = null;
  readonly got: CredentialRequestOptions[] = [];

  async create(): Promise<PublicKeyCredential | null> {
    throw new Error('a payment confirmation creates no passkey');
  }

  get(options: CredentialRequestOptions): Promise<PublicKeyCredential | null> {
    this.got.push(options);
    return this.next instanceof Error ? Promise.reject(this.next) : Promise.resolve(this.next);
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
    challengeId: CHALLENGE_ID,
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
    // Inside a click the page has a user activation; `activation: false` is a call outside of one.
    navigator: { userAgent: 'TestBrowser/1.0', userActivation: { isActive: change.activation ?? true } },
  } as unknown as CeremonyWindow;
  const clock = { now: START };
  const confirmation = new PaymentConfirmation({
    api: api as unknown as WalletApi,
    token: 'tok',
    ceremonies: new PasskeyCeremonies('stg', credentials, win),
    now: () => clock.now,
    ...(change.enabled === undefined ? {} : { enabled: change.enabled }),
  });
  return { api, credentials, confirmation, clock };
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

afterEach(() => {
  jest.useRealTimers();
});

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

describe('PaymentConfirmation: the prompt of a payment starts in the click', () => {
  it.each([
    ['bitcoin', 'p-1'],
    ['spark', 's-1'],
  ] as const)('fetches the challenge of a %s payment when it is prepared, and asks nobody yet', async (kind, id) => {
    const { api, credentials, confirmation } = setup();

    const prepared = await confirmation.prepare(kind, id);

    expect(api.paymentConfirmationBegin.mock.calls).toEqual([[{ kind, paymentId: id }, 'tok']]);
    expect(credentials.got).toHaveLength(0);
    expect(prepared.expiresAt).toBe(START + PAYMENT_CHALLENGE_LIFETIME_MS);
  });

  it('has called navigator.credentials.get when confirm() returns: no await and no microtask before it', async () => {
    const { api, credentials, confirmation } = setup();
    const prepared = await confirmation.prepare('spark', 's-1');
    api.paymentConfirmationBegin.mockClear();

    // The click handler: one synchronous call.
    const pending = prepared.confirm();
    // The very next line, in the same tick.
    expect(credentials.got).toHaveLength(1);
    // And nothing was asked of wallet-api between the click and the prompt.
    expect(api.paymentConfirmationBegin).not.toHaveBeenCalled();

    await expect(pending).resolves.toEqual({
      challengeId: CHALLENGE_ID,
      response: expect.objectContaining({ id: base64url(CREDENTIAL_ID), type: 'public-key' }),
    });
  });

  it('asks for user verification, the challenge of wallet-api and the one allowed passkey, without the PRF extension', async () => {
    const { credentials, confirmation } = setup();

    await (await confirmation.prepare('bitcoin', 'p-1')).confirm();

    const request = requestOf(credentials);
    expect(request.userVerification).toBe('required');
    expect(request.rpId).toBe(RP_IDS.stg);
    expect(new Uint8Array(request.challenge as ArrayBuffer)).toEqual(CHALLENGE);
    expect(request.allowCredentials).toHaveLength(1);
    expect(new Uint8Array(request.allowCredentials?.[0].id as ArrayBuffer)).toEqual(CREDENTIAL_ID);
    expect(request.extensions).toBeUndefined();
  });

  it('sends no PRF results even when an authenticator answers some', async () => {
    const { credentials, confirmation } = setup();
    credentials.next = fakeCredential(CREDENTIAL_ID, PRF);

    const answer = await (await confirmation.prepare('bitcoin', 'p-1')).confirm();

    expect(JSON.stringify(answer)).not.toContain('prf');
    expect(answer.response.clientExtensionResults).toEqual({});
  });

  it('opens no prompt outside of a user gesture', async () => {
    const { credentials, confirmation } = setup({ activation: false });

    const error = await failure(async () => (await confirmation.prepare('spark', 's-1')).confirm());

    expect(error).toBeInstanceOf(PasskeyDeclinedError);
    expect((error as { cause?: WalletError }).cause?.code).toBe('user-activation-missing');
    expect(credentials.got).toHaveLength(0);
  });

  it('opens one prompt per challenge', async () => {
    const { credentials, confirmation } = setup();
    const prepared = await confirmation.prepare('spark', 's-1');

    await prepared.confirm();
    expect(((await failure(() => prepared.confirm())) as WalletError).code).toBe('passkey-challenge-used');
    expect(credentials.got).toHaveLength(1);
  });

  it(`opens no prompt for a challenge that has run out after ${PAYMENT_CHALLENGE_LIFETIME_MS / 1000} s`, async () => {
    const { credentials, confirmation, clock } = setup();
    const late = await confirmation.prepare('spark', 's-1');
    const inTime = await confirmation.prepare('spark', 's-1');

    clock.now = START + PAYMENT_CHALLENGE_LIFETIME_MS - 1;
    await expect(inTime.confirm()).resolves.toBeDefined();
    clock.now = START + PAYMENT_CHALLENGE_LIFETIME_MS;
    expect(((await failure(() => late.confirm())) as WalletError).code).toBe('passkey-challenge-expired');
    expect(credentials.got).toHaveLength(1);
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
    await expect((await several.confirmation.prepare('spark', 's-1')).confirm()).resolves.toBeDefined();
    expect(requestOf(several.credentials).allowCredentials).toBeUndefined();

    const none = setup();
    none.api.paymentConfirmationBegin.mockResolvedValue(options({ allowCredentials: undefined, rpId: undefined }));
    await expect((await none.confirmation.prepare('spark', 's-1')).confirm()).resolves.toBeDefined();
    expect(requestOf(none.credentials).allowCredentials).toBeUndefined();
  });

  it.each([
    ['the user cancels the prompt', Object.assign(new Error('cancelled'), { name: 'NotAllowedError' })],
    ['the prompt times out', Object.assign(new Error('timeout'), { name: 'TimeoutError' })],
    ['the authenticator answers nothing', null],
  ])('gives no assertion when %s', async (_label, outcome) => {
    const { credentials, confirmation } = setup();
    credentials.next = outcome;

    const error = await failure(async () => (await confirmation.prepare('bitcoin', 'p-1')).confirm());
    expect(error).toBeInstanceOf(PasskeyDeclinedError);
    expect((error as WalletError).code).toBe('passkey-declined');
    expect((error as { cause?: unknown }).cause).toBeDefined();
  });

  it('gives no assertion when the ceremony cannot even start', async () => {
    const broken = new Error('no WebAuthn here');
    const confirmation = new PaymentConfirmation({
      api: { paymentConfirmationBegin: async () => options() } as unknown as WalletApi,
      ceremonies: {
        rpId: RP_IDS.stg,
        assert: () => {
          throw broken;
        },
      },
    });

    const error = await failure(async () => (await confirmation.prepare('bitcoin', 'p-1')).confirm());
    expect(error).toBeInstanceOf(PasskeyDeclinedError);
    expect((error as { cause?: unknown }).cause).toBe(broken);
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

    const error = await failure(async () => (await confirmation.prepare('spark', 's-1')).confirm());
    expect(error).toBeInstanceOf(PasskeyDeclinedError);
    expect(((error as { cause?: unknown }).cause as WalletError).code).toBe('credential-mismatch');
  });

  it('refuses a challenge of another relying party when it is prepared, before any click', async () => {
    const { api, credentials, confirmation } = setup();
    api.paymentConfirmationBegin.mockResolvedValue(options({ rpId: RP_IDS.prd }));

    expect(((await failure(() => confirmation.prepare('spark', 's-1'))) as WalletError).code).toBe('wrong-origin');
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

    expect(await failure(() => confirmation.prepare('spark', 's-1'))).toBe(refusal);
    expect(credentials.got).toHaveLength(0);
  });
});

describe('PaymentConfirmation: changing the setting starts in the click', () => {
  it('fetches the challenge when the change is prepared (the row is shown), and asks nobody yet', async () => {
    const { api, credentials, confirmation } = setup();

    const change = await confirmation.prepareChange();

    expect(api.paymentConfirmationSettingBegin.mock.calls).toEqual([['tok']]);
    expect(credentials.got).toHaveLength(0);
    expect(api.paymentConfirmationSetting).not.toHaveBeenCalled();
    expect(change.expiresAt).toBe(START + PAYMENT_CHALLENGE_LIFETIME_MS);
  });

  it.each([true, false])(
    'has called navigator.credentials.get when change(%p) returns, then stores the value with the assertion',
    async (value) => {
      const { api, credentials, confirmation } = setup();
      const change = await confirmation.prepareChange();
      api.paymentConfirmationSettingBegin.mockClear();

      // The click handler: one synchronous call.
      const pending = change.change(value);
      // The very next line, in the same tick.
      expect(credentials.got).toHaveLength(1);
      expect(api.paymentConfirmationSettingBegin).not.toHaveBeenCalled();
      expect(api.paymentConfirmationSetting).not.toHaveBeenCalled();

      await expect(pending).resolves.toBe(value);
      expect(requestOf(credentials).userVerification).toBe('required');
      expect(requestOf(credentials).extensions).toBeUndefined();
      expect(api.paymentConfirmationSetting.mock.calls).toEqual([
        [
          {
            passkeyBeforePayment: value,
            challengeId: CHALLENGE_ID,
            response: expect.objectContaining({ id: base64url(CREDENTIAL_ID) }),
          },
          'tok',
        ],
      ]);
    },
  );

  it('answers the value wallet-api stored', async () => {
    const { api, confirmation } = setup();
    api.paymentConfirmationSetting.mockResolvedValue({ passkeyBeforePayment: false });

    await expect((await confirmation.prepareChange()).change(true)).resolves.toBe(false);
  });

  it.each([undefined, 'true', 1, null])('refuses %p as a value before anything is asked', async (value) => {
    const { api, credentials, confirmation } = setup();
    const change = await confirmation.prepareChange();

    const error = await failure(() => change.change(value as unknown as boolean));
    expect((error as WalletError).code).toBe('invalid-options');
    expect(credentials.got).toHaveLength(0);
    expect(api.paymentConfirmationSetting).not.toHaveBeenCalled();
  });

  it('stores nothing when the prompt is cancelled', async () => {
    const { api, credentials, confirmation } = setup();
    credentials.next = Object.assign(new Error('cancelled'), { name: 'NotAllowedError' });

    const error = await failure(async () => (await confirmation.prepareChange()).change(true));
    expect(error).toBeInstanceOf(PasskeyDeclinedError);
    expect(api.paymentConfirmationSetting).not.toHaveBeenCalled();
  });

  it('passes on the refusals of wallet-api', async () => {
    const { api, confirmation } = setup();
    const invalid = new ApiException(400, 'x', 'ChallengeInvalid');
    api.paymentConfirmationSetting.mockRejectedValue(invalid);
    expect(await failure(async () => (await confirmation.prepareChange()).change(true))).toBe(invalid);

    const limited = new ApiException(429, 'x', 'ChallengeRateLimited');
    api.paymentConfirmationSettingBegin.mockRejectedValue(limited);
    expect(await failure(() => confirmation.prepareChange())).toBe(limited);
  });
});

describe('PAYMENT_CONFIRMATION_DISABLED: the feature switched off by the app, said explicitly', () => {
  it('never asks for the passkey and prepares nothing', async () => {
    expect(PAYMENT_CONFIRMATION_DISABLED.disabled).toBe(true);
    await expect(PAYMENT_CONFIRMATION_DISABLED.required()).resolves.toBe(false);
    await expect(PAYMENT_CONFIRMATION_DISABLED.setting()).resolves.toBe(false);
    const off = { code: 'payment-confirmation-disabled' };
    expect(await failure(() => PAYMENT_CONFIRMATION_DISABLED.prepare('spark', 's-1'))).toMatchObject(off);
    expect(await failure(() => PAYMENT_CONFIRMATION_DISABLED.prepareChange())).toMatchObject(off);
    expect(Object.isFrozen(PAYMENT_CONFIRMATION_DISABLED)).toBe(true);
  });

  it('is what the required option takes, as a PaymentConfirmation is; other values are not', () => {
    expect(isPaymentPasskey(PAYMENT_CONFIRMATION_DISABLED)).toBe(true);
    expect(isPaymentPasskey(setup().confirmation)).toBe(true);
    for (const value of [undefined, null, {}, { required: async () => false }, { prepare: async () => ({}) }, true]) {
      expect(isPaymentPasskey(value)).toBe(false);
    }
  });
});

describe('PaymentApproval: the passkey step of one confirm step', () => {
  const ASSERTION = { challengeId: CHALLENGE_ID, response: {} as never };

  /** A passkey whose every prepared challenge has a prompt of its own. */
  function passkeyOf(setting: boolean, prompt: () => Promise<typeof ASSERTION> = async () => ASSERTION) {
    const prompts: jest.Mock[] = [];
    const passkey = {
      required: jest.fn(async () => setting),
      prepare: jest.fn(async (): Promise<PreparedPasskeyConfirmation> => {
        const confirm = jest.fn(prompt);
        prompts.push(confirm);
        return { expiresAt: START + PAYMENT_CHALLENGE_LIFETIME_MS, confirm };
      }),
    };
    return { passkey: passkey as typeof passkey & PaymentPasskey, prompts };
  }

  it('does everything asynchronous when it is opened: the setting and, while it is on, the challenge', async () => {
    const { passkey, prompts } = passkeyOf(true);

    const approval = await PaymentApproval.open(passkey, 'spark', 's-1');

    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(passkey.prepare.mock.calls).toEqual([['spark', 's-1']]);
    expect(approval.passkeyRequired).toBe(true);
    expect(prompts[0]).not.toHaveBeenCalled();
    approval.close();
  });

  it('has opened the prompt when approve() returns, and gives its assertion after the yes', async () => {
    const { passkey, prompts } = passkeyOf(true);
    const approval = await PaymentApproval.open(passkey, 'spark', 's-1');

    approval.approve();
    expect(prompts[0]).toHaveBeenCalledTimes(1);

    await expect(approval.confirmation()).resolves.toBe(ASSERTION);
    approval.approve();
    expect(prompts[0]).toHaveBeenCalledTimes(1);
  });

  it('asks nothing while the setting is off, and does not read a setting the caller already knows', async () => {
    const { passkey } = passkeyOf(false);
    const approval = await PaymentApproval.open(passkey, 'bitcoin', 'p-1');
    expect(approval.passkeyRequired).toBe(false);
    approval.approve();
    await expect(approval.confirmation()).resolves.toBeUndefined();
    expect(passkey.prepare).not.toHaveBeenCalled();

    const known = passkeyOf(false);
    const required = await PaymentApproval.open(known.passkey, 'bitcoin', 'p-1', { required: true });
    expect(known.passkey.required).not.toHaveBeenCalled();
    expect(required.passkeyRequired).toBe(true);
    required.close();
  });

  it('refuses a yes whose click did not open the prompt, also after the step was closed', async () => {
    const { passkey, prompts } = passkeyOf(true);
    const approval = await PaymentApproval.open(passkey, 'spark', 's-1');
    expect(await failure(() => approval.confirmation())).toMatchObject({ code: 'passkey-not-started' });

    approval.close();
    approval.approve();
    expect(prompts[0]).not.toHaveBeenCalled();
    expect(await failure(() => approval.confirmation())).toMatchObject({ code: 'passkey-not-started' });
  });

  it('passes on a prompt that gave nothing, and leaves no unhandled rejection when nobody reads it', async () => {
    const declined = new PasskeyDeclinedError(new Error('cancelled'));
    const { passkey } = passkeyOf(true, () => Promise.reject(declined));
    const approval = await PaymentApproval.open(passkey, 'spark', 's-1');
    approval.approve();
    expect(await failure(() => approval.confirmation())).toBe(declined);

    const unread = await PaymentApproval.open(passkey, 'spark', 's-1');
    unread.approve();
    unread.close();
    await new Promise((resolve) => setImmediate(resolve));
  });

  it('reports the prompt: open in the click, closed when it has ended; a failing listener changes nothing', async () => {
    const states: string[] = [];
    const { passkey } = passkeyOf(true);
    const approval = await PaymentApproval.open(passkey, 'spark', 's-1', {
      onPrompt: (state) => {
        states.push(state);
        throw new Error('listener broke');
      },
    });
    approval.approve();
    expect(states).toEqual(['open']);
    await approval.confirmation();
    expect(states).toEqual(['open', 'closed']);
  });

  describe('refresh rule', () => {
    beforeEach(() => jest.useFakeTimers({ now: START }));

    it(`fetches the challenge again ${PAYMENT_CHALLENGE_REFRESH_MS / 1000} s after it was fetched, before it runs out`, async () => {
      expect(PAYMENT_CHALLENGE_REFRESH_MS).toBeLessThan(PAYMENT_CHALLENGE_LIFETIME_MS);
      const { passkey, prompts } = passkeyOf(true);
      const approval = await PaymentApproval.open(passkey, 'spark', 's-1');

      await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS - 1);
      expect(passkey.prepare).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(passkey.prepare).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS);
      expect(passkey.prepare).toHaveBeenCalledTimes(3);

      // The click opens the newest challenge, and nothing is fetched after it.
      approval.approve();
      expect(prompts.map((prompt) => prompt.mock.calls.length)).toEqual([0, 0, 1]);
      await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS * 2);
      expect(passkey.prepare).toHaveBeenCalledTimes(3);
    });

    it('stops when the step is closed', async () => {
      const { passkey } = passkeyOf(true);
      const approval = await PaymentApproval.open(passkey, 'spark', 's-1');
      approval.close();
      await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS * 3);
      expect(passkey.prepare).toHaveBeenCalledTimes(1);
    });

    it('keeps the challenge at hand when a refresh fails, and tries again', async () => {
      const { passkey, prompts } = passkeyOf(true);
      const approval = await PaymentApproval.open(passkey, 'spark', 's-1');
      passkey.prepare.mockRejectedValueOnce(new ApiException(429, 'x', 'ChallengeRateLimited'));

      await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS);
      expect(passkey.prepare).toHaveBeenCalledTimes(2);
      expect(prompts).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS);
      expect(passkey.prepare).toHaveBeenCalledTimes(3);

      approval.approve();
      expect(prompts.map((prompt) => prompt.mock.calls.length)).toEqual([0, 1]);
    });

    it.each(['the click', 'the end of the step'])('drops a refresh that arrives after %s', async (event) => {
      const { passkey, prompts } = passkeyOf(true);
      const approval = await PaymentApproval.open(passkey, 'spark', 's-1');
      let arrive!: (prepared: PreparedPasskeyConfirmation) => void;
      passkey.prepare.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
      await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS);

      if (event === 'the click') approval.approve();
      else approval.close();
      const late = jest.fn(async () => ASSERTION);
      arrive({ expiresAt: START + 2 * PAYMENT_CHALLENGE_LIFETIME_MS, confirm: late });
      await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS * 2);

      expect(late).not.toHaveBeenCalled();
      expect(prompts[0]).toHaveBeenCalledTimes(event === 'the click' ? 1 : 0);
      expect(passkey.prepare).toHaveBeenCalledTimes(2);
    });
  });
});

describe('PaymentConfirmationRestartError', () => {
  it('names the refusal it came from and a code of its own', () => {
    const refusal = new ApiException(403, 'x', 'PaymentConfirmationRequired');
    const error = new PaymentConfirmationRestartError(refusal);
    expect(error).toBeInstanceOf(WalletError);
    expect(error.code).toBe('payment-confirmation-restart');
    expect(error.cause).toBe(refusal);
  });
});

describe('isPaymentConfirmationRequired', () => {
  it('reads the refusal by its code only', () => {
    expect(isPaymentConfirmationRequired(new ApiException(403, 'x', 'PaymentConfirmationRequired'))).toBe(true);
    expect(isPaymentConfirmationRequired({ code: 'PaymentConfirmationRequired' })).toBe(true);
    expect(isPaymentConfirmationRequired(new ApiException(403, 'x', 'WalletFeatureDisabled'))).toBe(false);
    expect(isPaymentConfirmationRequired(new Error('PaymentConfirmationRequired'))).toBe(false);
    expect(isPaymentConfirmationRequired(null)).toBe(false);
    expect(isPaymentConfirmationRequired(undefined)).toBe(false);
  });
});
