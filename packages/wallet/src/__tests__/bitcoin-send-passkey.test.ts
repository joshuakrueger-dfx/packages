/**
 * "Passkey before every payment" in `BitcoinSend`: the setting is read from wallet-api for every payment, the passkey
 * is asked after the app's confirmation and before the key signs, and a setting that was switched on meanwhile costs
 * one prompt and one repetition of the same signed transaction, never a second transaction.
 */
import type { WalletApi, WalletBitcoinPrepare, WalletPaymentConfirmation } from '@dfx.swiss/core';
import { ApiException } from '@dfx.swiss/core';
import { Transaction } from '@scure/btc-signer';
import { base64 } from '@scure/base';
import { BitcoinSend, BitcoinSubmitError, KeyRing, PasskeyDeclinedError, WalletError } from '../index';
import type { PaymentPasskey } from '../index';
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

function required(userMessage = true): ApiException {
  return userMessage
    ? new ApiException(
        403,
        'PaymentConfirmationRequired',
        'PaymentConfirmationRequired',
        undefined,
        false,
        undefined,
        'Confirm.',
      )
    : new ApiException(403, 'PaymentConfirmationRequired', 'PaymentConfirmationRequired');
}

function setup(setting: boolean | 'none' = true) {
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
  const passkey = {
    required: jest.fn(async () => setting === true),
    confirm: jest.fn(async (): Promise<WalletPaymentConfirmation> => CONFIRMATION),
  };
  const send = new BitcoinSend({
    api: api as unknown as WalletApi,
    keys: ring(),
    token: 'tok',
    submitBackoffMs: () => 0,
    now: NOW,
    ...(setting === 'none' ? {} : { paymentConfirmation: passkey as PaymentPasskey }),
  });
  const sign = jest.spyOn(send, 'sign');
  const confirm = jest.fn((): boolean | Promise<boolean> => true);
  return { api, passkey, send, sign, confirm };
}

function order(...mocks: jest.Mock[] | jest.SpyInstance[]): number[] {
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

describe('BitcoinSend with "passkey before every payment"', () => {
  it('asks the passkey after the confirmation and before the key signs, and submits with the assertion', async () => {
    const { api, passkey, send, sign, confirm } = setup(true);

    const result = await send.send(PARAMS, confirm);

    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(passkey.confirm).toHaveBeenCalledWith('bitcoin', PREPARE.prepareId);
    // prepare -> setting -> app confirm -> passkey -> sign -> submit
    const calls = order(
      api.bitcoinPrepare,
      passkey.required,
      confirm,
      passkey.confirm,
      sign as never,
      api.bitcoinSubmit,
    );
    expect([...calls].sort((a, b) => a - b)).toEqual(calls);
    expect(api.bitcoinSubmit).toHaveBeenCalledTimes(1);
    expect(api.bitcoinSubmit).toHaveBeenCalledWith(
      'BitcoinRegtest',
      { prepareId: PREPARE.prepareId, transactionHex: result.signed.hex, confirmation: CONFIRMATION },
      'tok',
    );
    expect(api.bitcoinCancelPrepare).not.toHaveBeenCalled();
  });

  it('does not sign while the passkey prompt is open', async () => {
    const { api, passkey, send, sign, confirm } = setup(true);
    let answer!: (confirmation: WalletPaymentConfirmation) => void;
    passkey.confirm.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    const sending = send.send(PARAMS, confirm);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).not.toHaveBeenCalled();

    answer(CONFIRMATION);
    await sending;
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it('asks nothing while the setting is off, and reads the setting again for the next payment', async () => {
    const { api, passkey, send, confirm } = setup(false);

    const first = await send.send(PARAMS, confirm);
    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(passkey.confirm).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).toHaveBeenCalledWith(
      'BitcoinRegtest',
      { prepareId: PREPARE.prepareId, transactionHex: first.signed.hex },
      'tok',
    );

    // Switched on from another device before the next payment: the fresh read sees it.
    passkey.required.mockResolvedValue(true);
    await send.send(PARAMS, confirm);
    expect(passkey.required).toHaveBeenCalledTimes(2);
    expect(passkey.confirm).toHaveBeenCalledTimes(1);
  });

  it('reads and asks nothing without the option, as before', async () => {
    const { api, passkey, send, confirm } = setup('none');

    const result = await send.send(PARAMS, confirm);

    expect(passkey.required).not.toHaveBeenCalled();
    expect(passkey.confirm).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).toHaveBeenCalledWith(
      'BitcoinRegtest',
      { prepareId: PREPARE.prepareId, transactionHex: result.signed.hex },
      'tok',
    );
  });

  it('signs nothing when the passkey prompt gives no assertion, and releases the prepared payment', async () => {
    const { api, passkey, send, sign, confirm } = setup(true);
    const declined = new PasskeyDeclinedError(new Error('cancelled'));
    passkey.confirm.mockRejectedValue(declined);

    const error = await failure(send.send(PARAMS, confirm));

    expect(error).toBe(declined);
    expect((error as WalletError).code).toBe('passkey-declined');
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).not.toHaveBeenCalled();
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledWith('BitcoinRegtest', PREPARE.prepareId, 'tok');
  });

  it('does not ask the passkey when the user declines the payment', async () => {
    const { api, passkey, send, sign } = setup(true);

    const error = await failure(send.send(PARAMS, () => false));

    expect((error as WalletError).code).toBe('send-cancelled');
    expect(passkey.confirm).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledTimes(1);
  });

  it('goes no further when the setting cannot be read: nothing is confirmed or signed', async () => {
    const { api, passkey, send, sign, confirm } = setup(true);
    const offline = new ApiException(0, 'Network error');
    passkey.required.mockRejectedValue(offline);

    expect(await failure(send.send(PARAMS, confirm))).toBe(offline);
    expect(confirm).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledTimes(1);
  });

  it('runs the prompt once and repeats the same signed transaction when the setting was switched on meanwhile', async () => {
    const { api, passkey, send, sign, confirm } = setup(false);
    api.bitcoinSubmit.mockRejectedValueOnce(required());

    const result = await send.send(PARAMS, confirm);

    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(passkey.confirm).toHaveBeenCalledWith('bitcoin', PREPARE.prepareId);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(api.bitcoinPrepare).toHaveBeenCalledTimes(1);
    expect(api.bitcoinSubmit).toHaveBeenCalledTimes(2);
    const [first, second] = api.bitcoinSubmit.mock.calls.map((call) => (call as unknown[])[1]);
    expect(first).toEqual({ prepareId: PREPARE.prepareId, transactionHex: result.signed.hex });
    // The same transaction, now with the assertion.
    expect(second).toEqual({
      prepareId: PREPARE.prepareId,
      transactionHex: result.signed.hex,
      confirmation: CONFIRMATION,
    });
  });

  it.each([
    ['with wallet-api’s sentence', true],
    ['without it', false],
  ])('never loops when wallet-api still asks for the passkey after the assertion (%s)', async (_label, userMessage) => {
    const { api, passkey, send, sign, confirm } = setup(false);
    api.bitcoinSubmit.mockRejectedValue(required(userMessage));

    const error = (await failure(send.send(PARAMS, confirm))) as BitcoinSubmitError;

    expect(error).toBeInstanceOf(BitcoinSubmitError);
    expect(error.code).toBe('submit-refused');
    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(api.bitcoinSubmit).toHaveBeenCalledTimes(2);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(error.refusal?.code).toBe(userMessage ? 'PaymentConfirmationRequired' : undefined);
  });

  it.each([
    ['with wallet-api’s sentence', true],
    ['without it', false],
  ])('keeps the signed payment when the late prompt gives no assertion (%s)', async (_label, userMessage) => {
    const { api, passkey, send, confirm } = setup(false);
    api.bitcoinSubmit.mockRejectedValue(required(userMessage));
    const declined = new PasskeyDeclinedError(new Error('cancelled'));
    passkey.confirm.mockRejectedValue(declined);

    const error = (await failure(send.send(PARAMS, confirm))) as BitcoinSubmitError;

    expect(error).toBeInstanceOf(BitcoinSubmitError);
    expect(error.code).toBe('submit-refused');
    expect((error as { cause?: unknown }).cause).toBe(declined);
    expect(error.refusal?.code).toBe(userMessage ? 'PaymentConfirmationRequired' : undefined);
    expect(error.signed.txid).toBe(PREPARE.txid);
    // Nothing was stored, so nothing is sent a second time and nothing is released: the app may submit again.
    expect(api.bitcoinSubmit).toHaveBeenCalledTimes(1);
    expect(api.bitcoinCancelPrepare).not.toHaveBeenCalled();

    // Submitting the kept payment again asks the passkey again and sends the same transaction.
    passkey.confirm.mockResolvedValue(CONFIRMATION);
    api.bitcoinSubmit
      .mockRejectedValueOnce(required(userMessage))
      .mockResolvedValue({ txid: PREPARE.txid, prepareId: PREPARE.prepareId, alreadySubmitted: false });
    await expect(send.submit(error.prepared, error.signed)).resolves.toMatchObject({ txid: PREPARE.txid });
    expect(api.bitcoinSubmit).toHaveBeenLastCalledWith(
      'BitcoinRegtest',
      { prepareId: PREPARE.prepareId, transactionHex: error.signed.hex, confirmation: CONFIRMATION },
      'tok',
    );
  });

  it('reports the refusal as before when it was given no way to ask the passkey', async () => {
    const { api, passkey, send, confirm } = setup('none');
    api.bitcoinSubmit.mockRejectedValue(required());

    const error = (await failure(send.send(PARAMS, confirm))) as BitcoinSubmitError;

    expect(error.code).toBe('submit-refused');
    expect(error.refusal).toMatchObject({ code: 'PaymentConfirmationRequired', retryable: false });
    expect(passkey.confirm).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).toHaveBeenCalledTimes(1);
  });

  it('needs no new assertion to submit a payment again that wallet-api already holds', async () => {
    const { api, passkey, send, confirm } = setup(true);
    const first = await send.send(PARAMS, confirm);
    expect(passkey.confirm).toHaveBeenCalledTimes(1);

    // wallet-api answers a repeated submit of a queued payment without asking: no signature is stored.
    api.bitcoinSubmit.mockResolvedValue({ txid: PREPARE.txid, prepareId: PREPARE.prepareId, alreadySubmitted: true });
    await expect(send.submit(first.prepared, first.signed)).resolves.toMatchObject({ alreadySubmitted: true });

    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(api.bitcoinSubmit).toHaveBeenLastCalledWith(
      'BitcoinRegtest',
      { prepareId: PREPARE.prepareId, transactionHex: first.signed.hex },
      'tok',
    );
  });

  it('sends an assertion the caller hands to submit()', async () => {
    const { api, passkey, send } = setup('none');
    const prepared = await send.prepare(PARAMS);
    const signed = send.sign(prepared);

    await send.submit(prepared, signed, { confirmation: CONFIRMATION });

    expect(api.bitcoinSubmit).toHaveBeenCalledWith(
      'BitcoinRegtest',
      { prepareId: PREPARE.prepareId, transactionHex: signed.hex, confirmation: CONFIRMATION },
      'tok',
    );
    expect(passkey.confirm).not.toHaveBeenCalled();
  });
});

describe('BitcoinSend reports the passkey prompt', () => {
  function reporting(setting: boolean, onPasskeyPrompt?: (state: 'open' | 'closed') => void) {
    const context = setup(setting);
    const events: string[] = [];
    context.passkey.confirm.mockImplementation(async () => {
      events.push('prompt');
      return CONFIRMATION;
    });
    const send = new BitcoinSend({
      api: context.api as unknown as WalletApi,
      keys: ring(),
      token: 'tok',
      submitBackoffMs: () => 0,
      now: NOW,
      paymentConfirmation: context.passkey as PaymentPasskey,
      onPasskeyPrompt: onPasskeyPrompt ?? ((state) => events.push(state)),
    });
    const signing = jest.spyOn(send, 'sign');
    const original = BitcoinSend.prototype.sign;
    signing.mockImplementation(function (this: BitcoinSend, prepared) {
      events.push('sign');
      return original.call(send, prepared);
    });
    const confirm = jest.fn((): boolean => {
      events.push('confirm');
      return true;
    });
    return { ...context, send, events, confirm };
  }

  it('says open after the confirmation and closed before the key signs', async () => {
    const { send, events, confirm } = reporting(true);

    await send.send(PARAMS, confirm);

    expect(events).toEqual(['confirm', 'open', 'prompt', 'closed', 'sign']);
  });

  it('says closed as well when the prompt gives no assertion, and nothing is signed', async () => {
    const { send, events, confirm, passkey } = reporting(true);
    passkey.confirm.mockImplementation(async () => {
      events.push('prompt');
      throw new PasskeyDeclinedError(new Error('cancelled'));
    });

    expect(((await failure(send.send(PARAMS, confirm))) as { code?: string }).code).toBe('passkey-declined');
    expect(events).toEqual(['confirm', 'open', 'prompt', 'closed']);
  });

  it('reports nothing while the setting is off, and nothing when the user declines', async () => {
    const off = reporting(false);
    await off.send.send(PARAMS, off.confirm);
    expect(off.events).toEqual(['confirm', 'sign']);

    const declined = reporting(true);
    await failure(declined.send.send(PARAMS, () => false));
    expect(declined.events).toEqual([]);
  });

  it('reports the late prompt after wallet-api asked for the passkey, around that prompt only', async () => {
    const { api, send, events, confirm } = reporting(false);
    api.bitcoinSubmit.mockRejectedValueOnce(required());

    await send.send(PARAMS, confirm);

    expect(events).toEqual(['confirm', 'sign', 'open', 'prompt', 'closed']);
    expect(api.bitcoinSubmit).toHaveBeenCalledTimes(2);
  });

  it('goes on with the payment when the report itself fails', async () => {
    const { api, send, confirm, passkey } = reporting(true, () => {
      throw new Error('screen gone');
    });

    await expect(send.send(PARAMS, confirm)).resolves.toMatchObject({ txid: PREPARE.txid });
    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(api.bitcoinSubmit).toHaveBeenCalledTimes(1);
  });
});
