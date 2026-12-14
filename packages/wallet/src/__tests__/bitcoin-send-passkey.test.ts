/**
 * "Passkey before every payment" in `BitcoinSend` (owner decision E6):
 *
 * - everything asynchronous of the passkey (the account's setting, the challenge for this payment) runs before the
 *   confirm step is offered, and the confirming click opens the prompt itself: the prompt has been asked for when
 *   `approval.approve()` returns, with no `await` and no microtask in between;
 * - nothing is signed before the passkey confirmed;
 * - a payment wallet-api refuses with 403 `PaymentConfirmationRequired` is discarded: its prepare released, its
 *   transaction never submitted again, and the app starts the payment anew;
 * - the option `paymentConfirmation` is required.
 */
import type { WalletApi, WalletBitcoinPrepare, WalletPaymentConfirmation } from '@dfx.swiss/core';
import { ApiException } from '@dfx.swiss/core';
import { Transaction } from '@scure/btc-signer';
import { base64 } from '@scure/base';
import {
  BitcoinSend,
  BitcoinSubmitError,
  KeyRing,
  PasskeyDeclinedError,
  PAYMENT_CHALLENGE_REFRESH_MS,
  PAYMENT_CONFIRMATION_DISABLED,
  PaymentConfirmationRestartError,
  WalletError,
} from '../index';
import type { BitcoinSendApproval, BitcoinSendOptions, PaymentPasskey, PreparedPasskeyConfirmation } from '../index';
import { bitcoinOutputScript, btcSignerNetwork, signBitcoinPsbt } from '../signing/bitcoin-psbt';
import { FOREIGN_SCRIPT, fundingTransaction } from './bitcoin-funding';

const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const RECEIVE0 = 'bcrt1q6rz28mcfaxtmd6v789l9rrlrusdprr9pz3cppk';
const RECEIVE1 = 'bcrt1qd7spv5q28348xl4myc8zmh983w5jx32cs707jh';
const CHANGE0 = 'bcrt1q9u62588spffmq4dzjxsr5l297znf3z6jkgnhsw';
const NOW = () => Date.parse('2026-11-28T00:00:00.000Z');
const CONFIRMATION: WalletPaymentConfirmation = {
  challengeId: '5d3c6f0e-8f2b-4a7e-9c55-2c1d7e0a9b11',
  response: { id: 'Y3JlZA', rawId: 'Y3JlZA', type: 'public-key', response: {}, clientExtensionResults: {} },
};

function ring(): KeyRing {
  return KeyRing.fromMnemonic(ABANDON, { bitcoinNetwork: 'regtest', env: 'stg' });
}

/** A max payment with one own input and one output: 110 vB at 2 sat/vB (as in bitcoin-send.test.ts). */
function serverPrepare(): WalletBitcoinPrepare {
  const fund = fundingTransaction(
    [
      { script: FOREIGN_SCRIPT, amount: 1_000n },
      { script: bitcoinOutputScript(RECEIVE0, 'regtest'), amount: 40_000n },
    ],
    { seed: 0x11 },
  );
  const tx = new Transaction();
  tx.addInput({
    txid: fund.txid,
    index: 1,
    sequence: 0xfffffffd,
    witnessUtxo: { script: bitcoinOutputScript(RECEIVE0, 'regtest'), amount: 40_000n },
    nonWitnessUtxo: fund.raw,
  });
  tx.addOutputAddress(RECEIVE1, 39_780n, btcSignerNetwork('regtest'));
  const psbt = base64.encode(tx.toPSBT(0));
  return {
    prepareId: '55555555-5555-4555-8555-555555555555',
    expiresAt: '2026-11-28T00:10:00.000Z',
    blockchain: 'BitcoinRegtest',
    psbt,
    txid: signBitcoinPsbt(ring(), psbt).txid,
    destination: RECEIVE1,
    amount: 39_780,
    fee: 220,
    feeRate: 2,
    change: 0,
    changeAddress: null,
    changeAddedToFee: 0,
    vsize: 110,
    rbf: true,
    totalInput: 40_000,
    uneconomicalUtxos: 0,
    inputs: [{ txid: fund.txid, vout: 1, value: 40_000, address: RECEIVE0 }],
    outputs: [{ address: RECEIVE1, value: 39_780, kind: 'destination' }],
  };
}

const PREPARE = serverPrepare();
const PARAMS = {
  addresses: [RECEIVE0],
  changeAddress: CHANGE0,
  destination: RECEIVE1,
  amount: 'max' as const,
  feeRateSatPerVb: 2,
  allowOwnDestination: true,
};

/** wallet-api's refusal of a signature that came without the assertion the account asks for. */
function confirmationRequired(): ApiException {
  return new ApiException(
    403,
    'PaymentConfirmationRequired',
    'PaymentConfirmationRequired',
    undefined,
    false,
    undefined,
    'Confirm.',
  );
}

/**
 * A `BitcoinSend` with a fake wallet-api and a fake passkey: `setting` is the account's setting; every challenge the
 * passkey prepares gets a prompt of its own (`prompts`), which answers `CONFIRMATION` unless `promptFails`.
 */
function setup(setting: boolean, change: { promptFails?: unknown; options?: Partial<BitcoinSendOptions> } = {}) {
  const api = {
    bitcoinPrepare: jest.fn(async () => PREPARE),
    bitcoinSubmit: jest.fn(
      async (): Promise<unknown> => ({
        txid: PREPARE.txid,
        prepareId: PREPARE.prepareId,
        alreadySubmitted: false,
      }),
    ),
    bitcoinCancelPrepare: jest.fn(async (): Promise<void> => undefined),
  };
  const prompts: jest.Mock[] = [];
  const passkey = {
    required: jest.fn(async () => setting),
    prepare: jest.fn(async (): Promise<PreparedPasskeyConfirmation> => {
      const prompt = jest.fn(
        (): Promise<WalletPaymentConfirmation> =>
          'promptFails' in change ? Promise.reject(change.promptFails) : Promise.resolve(CONFIRMATION),
      );
      prompts.push(prompt);
      return { expiresAt: NOW() + 300_000, confirm: prompt };
    }),
  };
  const send = new BitcoinSend({
    api: api as unknown as WalletApi,
    keys: ring(),
    token: 'tok',
    submitBackoffMs: () => 0,
    now: NOW,
    paymentConfirmation: passkey as PaymentPasskey,
    ...change.options,
  } as BitcoinSendOptions);
  const sign = jest.spyOn(send, 'sign');
  /** The confirming click as an app writes it: `approve()` in the handler, then yes. */
  const click = jest.fn((_prepared: unknown, approval: BitcoinSendApproval): boolean => {
    approval.approve();
    return true;
  });
  return { api, passkey, prompts, send, sign, click };
}

function order(...mocks: (jest.Mock | jest.SpyInstance)[]): number[] {
  return (mocks as jest.Mock[]).map((mock) => mock.mock.invocationCallOrder[0]);
}

async function failure(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
}

afterEach(() => {
  jest.useRealTimers();
});

describe('BitcoinSend: the passkey prompt starts in the confirming click', () => {
  it('has opened the prompt when approve() returns: no await and no microtask between click and prompt', async () => {
    const { passkey, prompts, send } = setup(true);
    let before = -1;
    let after = -1;

    await send.send(PARAMS, (_prepared, approval) => {
      // This function is the click handler. Everything asynchronous is done: the challenge is fetched.
      expect(passkey.prepare).toHaveBeenCalledTimes(1);
      before = prompts[0].mock.calls.length;
      approval.approve();
      // Read on the very next line, in the same tick.
      after = prompts[0].mock.calls.length;
      return true;
    });

    expect(before).toBe(0);
    expect(after).toBe(1);
  });

  it('reads the setting and fetches the challenge of this payment before the confirm step is offered', async () => {
    const { api, passkey, prompts, send, sign, click } = setup(true);

    const result = await send.send(PARAMS, click);

    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(passkey.prepare.mock.calls).toEqual([['bitcoin', PREPARE.prepareId]]);
    expect(click).toHaveBeenCalledWith(
      expect.objectContaining({ prepare: PREPARE }),
      expect.objectContaining({ passkeyRequired: true }),
    );
    const steps = order(api.bitcoinPrepare, passkey.required, passkey.prepare, click, prompts[0], sign);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(prompts[0]).toHaveBeenCalledTimes(1);
    // The assertion goes with the signed transaction, in the one submit.
    expect(api.bitcoinSubmit.mock.calls).toEqual([
      [
        'BitcoinRegtest',
        { prepareId: PREPARE.prepareId, transactionHex: result.signed.hex, confirmation: CONFIRMATION },
        'tok',
      ],
    ]);
  });

  it('signs only after the authenticator answered', async () => {
    let answer!: (confirmation: WalletPaymentConfirmation) => void;
    const { api, passkey, send, sign, click } = setup(true);
    passkey.prepare.mockResolvedValue({
      expiresAt: NOW() + 300_000,
      confirm: () => new Promise<WalletPaymentConfirmation>((resolve) => (answer = resolve)),
    });

    const sending = send.send(PARAMS, click);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    // The prompt is open and has not answered: nothing is signed, nothing submitted.
    expect(click).toHaveBeenCalledTimes(1);
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).not.toHaveBeenCalled();

    answer(CONFIRMATION);
    await sending;
    expect(sign).toHaveBeenCalledTimes(1);
    expect(api.bitcoinSubmit).toHaveBeenCalledTimes(1);
  });

  it('asks nothing while the setting is off: approve() does nothing and the payment goes without an assertion', async () => {
    const { api, passkey, prompts, send, click } = setup(false);

    const result = await send.send(PARAMS, click);

    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(passkey.prepare).not.toHaveBeenCalled();
    expect(prompts).toEqual([]);
    expect(click).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ passkeyRequired: false }));
    expect(api.bitcoinSubmit.mock.calls[0][1]).toEqual({
      prepareId: PREPARE.prepareId,
      transactionHex: result.signed.hex,
    });
    // A yes without approve() is enough while no passkey is asked.
    const plain = setup(false);
    await expect(plain.send.send(PARAMS, () => true)).resolves.toMatchObject({ txid: PREPARE.txid });
  });

  it('refuses a yes that did not start the prompt in the click: nothing is signed', async () => {
    const { api, prompts, send, sign } = setup(true);

    const error = await failure(send.send(PARAMS, () => true));

    expect(error).toMatchObject({ code: 'passkey-not-started' });
    expect(prompts[0]).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).not.toHaveBeenCalled();
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledWith('BitcoinRegtest', PREPARE.prepareId, 'tok');
  });

  it('opens one prompt per payment: a second approve() does nothing', async () => {
    const { prompts, send } = setup(true);
    await send.send(PARAMS, (_prepared, approval) => {
      approval.approve();
      approval.approve();
      return true;
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toHaveBeenCalledTimes(1);
  });
});

describe('BitcoinSend: nothing is signed without the passkey', () => {
  it('ends unsigned and releases the payment when the prompt gives no assertion', async () => {
    const declined = new PasskeyDeclinedError(new Error('NotAllowedError'));
    const { api, send, sign, click } = setup(true, { promptFails: declined });

    expect(await failure(send.send(PARAMS, click))).toBe(declined);

    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).not.toHaveBeenCalled();
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledWith('BitcoinRegtest', PREPARE.prepareId, 'tok');
  });

  it('ends unsigned when the user declines, also after the prompt was opened', async () => {
    const { api, prompts, send, sign } = setup(true);

    expect(await failure(send.send(PARAMS, () => false))).toMatchObject({ code: 'send-cancelled' });
    expect(prompts[0]).not.toHaveBeenCalled();

    const error = await failure(
      send.send(PARAMS, (_prepared, approval) => {
        approval.approve();
        return false;
      }),
    );
    expect(error).toMatchObject({ code: 'send-cancelled' });
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).not.toHaveBeenCalled();
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledTimes(2);
  });

  it('ends unsigned when the confirm step throws', async () => {
    const { api, send, sign } = setup(true);
    const broken = new Error('screen broke');
    expect(
      await failure(
        send.send(PARAMS, () => {
          throw broken;
        }),
      ),
    ).toBe(broken);
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the setting cannot be read', 'required'],
    ['the challenge cannot be fetched', 'prepare'],
  ] as const)('releases the payment and asks nobody when %s', async (_label, step) => {
    const { api, passkey, send, sign, click } = setup(true);
    const down = new ApiException(503, 'ChallengeLockBusy', 'ChallengeLockBusy');
    passkey[step].mockRejectedValue(down);

    expect(await failure(send.send(PARAMS, click))).toBe(down);

    expect(click).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledTimes(1);
  });
});

describe('BitcoinSend: the challenge is kept fresh while the user decides', () => {
  it(`fetches a new challenge every ${PAYMENT_CHALLENGE_REFRESH_MS / 1000} s and opens the newest in the click`, async () => {
    jest.useFakeTimers({ now: NOW() });
    const { passkey, prompts, send } = setup(true);
    let click!: () => void;
    const sending = send.send(
      PARAMS,
      (_prepared, approval) =>
        new Promise<boolean>((resolve) => {
          click = () => {
            approval.approve();
            resolve(true);
          };
        }),
    );
    await jest.advanceTimersByTimeAsync(0);
    expect(passkey.prepare).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS);
    expect(passkey.prepare).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS);
    expect(passkey.prepare).toHaveBeenCalledTimes(3);

    click();
    await sending;
    expect(prompts.map((prompt) => prompt.mock.calls.length)).toEqual([0, 0, 1]);
    // After the click nothing is fetched any more.
    await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS * 3);
    expect(passkey.prepare).toHaveBeenCalledTimes(3);
  });

  it('fetches nothing more once the user declined', async () => {
    jest.useFakeTimers({ now: NOW() });
    const { passkey, send } = setup(true);
    await failure(send.send(PARAMS, () => false));
    await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS * 3);
    expect(passkey.prepare).toHaveBeenCalledTimes(1);
  });
});

describe('BitcoinSend: reporting the prompt', () => {
  it('reports open in the click and closed when the prompt has ended, and ignores what the listener throws', async () => {
    const states: string[] = [];
    const onPasskeyPrompt = jest.fn((state: string) => {
      states.push(state);
      throw new Error('listener broke');
    });
    const { send } = setup(true, { options: { onPasskeyPrompt } });
    let inClick: string[] = [];

    await send.send(PARAMS, (_prepared, approval) => {
      approval.approve();
      inClick = [...states];
      return true;
    });

    expect(inClick).toEqual(['open']);
    expect(states).toEqual(['open', 'closed']);
  });

  it('reports closed for a prompt that gave nothing, and nothing while the setting is off', async () => {
    const onPasskeyPrompt = jest.fn();
    const declined = setup(true, { promptFails: new PasskeyDeclinedError(undefined), options: { onPasskeyPrompt } });
    await failure(declined.send.send(PARAMS, declined.click));
    expect(onPasskeyPrompt.mock.calls).toEqual([['open'], ['closed']]);

    onPasskeyPrompt.mockClear();
    const off = setup(false, { options: { onPasskeyPrompt } });
    await off.send.send(PARAMS, off.click);
    expect(onPasskeyPrompt).not.toHaveBeenCalled();
  });
});

describe('BitcoinSend: a payment wallet-api refuses for want of the passkey is discarded', () => {
  it('never asks after the signature: it releases the prepare, submits nothing again and tells the app to start anew', async () => {
    // The setting was off when the payment was prepared and confirmed, and is on when it is submitted.
    const { api, passkey, prompts, send, sign, click } = setup(false);
    const refusal = confirmationRequired();
    api.bitcoinSubmit.mockRejectedValue(refusal);

    const error = await failure(send.send(PARAMS, click));

    expect(error).toBeInstanceOf(PaymentConfirmationRestartError);
    expect(error).toMatchObject({ code: 'payment-confirmation-restart', cause: refusal });
    // Not a submit error: the signed transaction is not handed back, so it cannot be submitted again.
    expect(error).not.toBeInstanceOf(BitcoinSubmitError);
    expect(error).not.toHaveProperty('signed');
    expect(error).not.toHaveProperty('prepared');
    expect(sign).toHaveBeenCalledTimes(1);
    expect(api.bitcoinSubmit).toHaveBeenCalledTimes(1);
    expect(api.bitcoinCancelPrepare.mock.calls).toEqual([['BitcoinRegtest', PREPARE.prepareId, 'tok']]);
    // No prompt after the signature, and no challenge either.
    expect(passkey.prepare).not.toHaveBeenCalled();
    expect(prompts).toEqual([]);
  });

  it('starts again with the confirmation first: the next send reads the setting and asks before it signs', async () => {
    const first = setup(false);
    first.api.bitcoinSubmit.mockRejectedValue(confirmationRequired());
    await failure(first.send.send(PARAMS, first.click));

    // The app starts the payment again; the setting is on now.
    const again = setup(true);
    await again.send.send(PARAMS, again.click);
    const steps = order(again.passkey.required, again.passkey.prepare, again.click, again.prompts[0], again.sign);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(again.api.bitcoinSubmit.mock.calls[0][1]).toMatchObject({ confirmation: CONFIRMATION });
  });

  it('discards the payment as well when its assertion did not count', async () => {
    const { api, prompts, send, click } = setup(true);
    api.bitcoinSubmit.mockRejectedValue(confirmationRequired());

    expect(await failure(send.send(PARAMS, click))).toBeInstanceOf(PaymentConfirmationRestartError);

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toHaveBeenCalledTimes(1);
    expect(api.bitcoinSubmit).toHaveBeenCalledTimes(1);
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledTimes(1);
  });

  it('discards a kept signed payment that submit() is given again', async () => {
    const { api, passkey, send } = setup(true);
    const prepared = await send.prepare(PARAMS);
    const signed = send.sign(prepared);
    api.bitcoinSubmit.mockRejectedValue(confirmationRequired());

    const error = await failure(send.submit(prepared, signed, { outcomeUnknown: true }));

    expect(error).toBeInstanceOf(PaymentConfirmationRestartError);
    expect(api.bitcoinSubmit).toHaveBeenCalledTimes(1);
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledTimes(1);
    expect(passkey.prepare).not.toHaveBeenCalled();
    // The discard still stands when the release itself fails.
    api.bitcoinCancelPrepare.mockRejectedValue(new ApiException(404, 'PrepareNotFound', 'PrepareNotFound'));
    expect(await failure(send.submit(prepared, signed))).toBeInstanceOf(PaymentConfirmationRestartError);
  });

  it('says the same with the feature switched off in the app', async () => {
    const { api, send, click } = setup(false, { options: { paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED } });
    api.bitcoinSubmit.mockRejectedValue(confirmationRequired());

    expect(await failure(send.send(PARAMS, click))).toBeInstanceOf(PaymentConfirmationRestartError);
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledTimes(1);
  });
});

describe('BitcoinSend: paymentConfirmation is required', () => {
  it.each([
    ['none', {}],
    ['undefined', { paymentConfirmation: undefined }],
    ['an object that is no payment confirmation', { paymentConfirmation: { required: async () => false } }],
  ])('refuses to be built with %s', (_label, options) => {
    const build = () =>
      new BitcoinSend({ api: {} as WalletApi, keys: ring(), ...options } as unknown as BitcoinSendOptions);
    expect(build).toThrow(WalletError);
    expect(build).toThrow(/paymentConfirmation/);
  });

  it('takes the explicit disabled instance: nothing is read and nothing asked', async () => {
    const { api, send } = setup(false, { options: { paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED } });
    let seen: BitcoinSendApproval | undefined;

    const result = await send.send(PARAMS, (_prepared, approval) => {
      seen = approval;
      approval.approve();
      return true;
    });

    expect(seen?.passkeyRequired).toBe(false);
    expect(api.bitcoinSubmit.mock.calls[0][1]).toEqual({
      prepareId: PREPARE.prepareId,
      transactionHex: result.signed.hex,
    });
  });
});

describe('BitcoinSend.cancelPayment: a cancellation is a payment', () => {
  function cancelling(setting: boolean) {
    const context = setup(setting);
    const prepared = { blockchain: 'BitcoinRegtest' as const, prepare: PREPARE, summary: {} };
    jest.spyOn(context.send, 'prepareCancel').mockResolvedValue(prepared as never);
    return context;
  }

  it('fetches the challenge before the confirm step, opens the prompt in the click and signs after it', async () => {
    const { api, passkey, prompts, send, sign, click } = cancelling(true);

    const result = await send.cancelPayment('ab'.repeat(32), click);

    expect(passkey.prepare.mock.calls).toEqual([['bitcoin', PREPARE.prepareId]]);
    const steps = order(passkey.prepare, click, prompts[0], sign);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(api.bitcoinSubmit.mock.calls[0][1]).toEqual({
      prepareId: PREPARE.prepareId,
      transactionHex: result.signed.hex,
      confirmation: CONFIRMATION,
    });
  });

  it('signs nothing without the prompt, and discards a cancellation wallet-api refuses for want of it', async () => {
    const missing = cancelling(true);
    expect(await failure(missing.send.cancelPayment('ab'.repeat(32), () => true))).toMatchObject({
      code: 'passkey-not-started',
    });
    expect(missing.sign).not.toHaveBeenCalled();
    expect(missing.api.bitcoinCancelPrepare).toHaveBeenCalledTimes(1);

    const late = cancelling(false);
    late.api.bitcoinSubmit.mockRejectedValue(confirmationRequired());
    expect(await failure(late.send.cancelPayment('ab'.repeat(32), late.click))).toBeInstanceOf(
      PaymentConfirmationRestartError,
    );
    expect(late.api.bitcoinSubmit).toHaveBeenCalledTimes(1);
    expect(late.api.bitcoinCancelPrepare).toHaveBeenCalledTimes(1);
  });
});
