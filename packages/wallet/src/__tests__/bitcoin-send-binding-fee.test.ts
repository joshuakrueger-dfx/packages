/**
 * Owner decision Q5 for Bitcoin: the fee shown at the confirmation is binding. `BitcoinSend.send` shows the amount
 * and the fee it read from the prepared PSBT, and signs exactly that PSBT: a transaction that is not the one shown,
 * be it one sat dearer or one sat cheaper, is refused and nothing is signed. `send()` prepares once, so there is no
 * renewed transaction to confirm again: a payment whose fee no longer holds is a new `send()`, with a new review.
 */
import type { WalletApi, WalletBitcoinPrepare } from '@dfx.swiss/core';
import { Transaction } from '@scure/btc-signer';
import { base64, hex } from '@scure/base';
import { BitcoinSend, KeyRing, PAYMENT_CONFIRMATION_DISABLED } from '../index';
import type { PreparedBitcoinSend } from '../index';
import { bitcoinOutputScript, btcSignerNetwork, signBitcoinPsbt } from '../signing/bitcoin-psbt';
import { FOREIGN_SCRIPT, fundingTransaction } from './bitcoin-funding';

const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const RECEIVE0 = 'bcrt1q6rz28mcfaxtmd6v789l9rrlrusdprr9pz3cppk';
const RECEIVE1 = 'bcrt1qd7spv5q28348xl4myc8zmh983w5jx32cs707jh';
const CHANGE0 = 'bcrt1q9u62588spffmq4dzjxsr5l297znf3z6jkgnhsw';
const INPUT = 40_000;

function ring(): KeyRing {
  return KeyRing.fromMnemonic(ABANDON, { bitcoinNetwork: 'regtest', env: 'stg' });
}

/** A max payment of one own input of 40 000 sats with the given fee: the output gets the rest. */
function serverPrepare(fee: number): WalletBitcoinPrepare {
  const fund = fundingTransaction(
    [
      { script: FOREIGN_SCRIPT, amount: 1_000n },
      { script: bitcoinOutputScript(RECEIVE0, 'regtest'), amount: BigInt(INPUT) },
    ],
    { seed: 0x11 },
  );
  const tx = new Transaction();
  tx.addInput({
    txid: fund.txid,
    index: 1,
    sequence: 0xfffffffd,
    witnessUtxo: { script: bitcoinOutputScript(RECEIVE0, 'regtest'), amount: BigInt(INPUT) },
    nonWitnessUtxo: fund.raw,
  });
  tx.addOutputAddress(RECEIVE1, BigInt(INPUT - fee), btcSignerNetwork('regtest'));
  const psbt = base64.encode(tx.toPSBT(0));
  return {
    prepareId: '55555555-5555-4555-8555-555555555555',
    expiresAt: '2026-11-28T00:10:00.000Z',
    blockchain: 'BitcoinRegtest',
    psbt,
    txid: signBitcoinPsbt(ring(), psbt).txid,
    destination: RECEIVE1,
    amount: INPUT - fee,
    fee,
    feeRate: 2,
    change: 0,
    changeAddress: null,
    changeAddedToFee: 0,
    vsize: 110,
    rbf: true,
    totalInput: INPUT,
    uneconomicalUtxos: 0,
    inputs: [{ txid: fund.txid, vout: 1, value: INPUT, address: RECEIVE0 }],
    outputs: [{ address: RECEIVE1, value: INPUT - fee, kind: 'destination' }],
  };
}

/** 110 vB at 2 sat/vB. */
const SHOWN = serverPrepare(220);
const ONE_SAT_MORE = serverPrepare(221);
const ONE_SAT_LESS = serverPrepare(219);
const PARAMS = {
  addresses: [RECEIVE0],
  changeAddress: CHANGE0,
  destination: RECEIVE1,
  amount: 'max' as const,
  feeRateSatPerVb: 2,
  allowOwnDestination: true,
};

function setup() {
  const api = {
    bitcoinPrepare: jest.fn(async () => SHOWN),
    bitcoinSubmit: jest.fn(async () => ({ txid: SHOWN.txid, prepareId: SHOWN.prepareId, alreadySubmitted: false })),
    bitcoinCancelPrepare: jest.fn(async (): Promise<void> => undefined),
  };
  const send = new BitcoinSend({
    api: api as unknown as WalletApi,
    keys: ring(),
    token: 'tok',
    paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED,
    now: () => Date.parse('2026-11-28T00:00:00.000Z'),
  });
  const sign = jest.spyOn(send, 'sign');
  return { api, send, sign };
}

/** Amount and fee of a signed transaction, read from its bytes (the input is the one coin of 40 000 sats). */
function paid(transactionHex: string): { amount: bigint; fee: bigint } {
  const tx = Transaction.fromRaw(hex.decode(transactionHex), { allowUnknownOutputs: true });
  let amount = 0n;
  for (let index = 0; index < tx.outputsLength; index++) amount += tx.getOutput(index).amount as bigint;
  return { amount, fee: BigInt(INPUT) - amount };
}

async function failure(run: Promise<unknown>): Promise<unknown> {
  try {
    await run;
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
}

describe('BitcoinSend: the fee shown at the confirmation is binding', () => {
  it('submits a transaction that pays exactly the amount and the fee the confirm step showed', async () => {
    const { api, send } = setup();
    let shown: { amount: bigint; fee: bigint } | undefined;

    const result = await send.send(PARAMS, (prepared) => {
      shown = { amount: prepared.summary.outputs[0].amount, fee: prepared.summary.fee };
      return true;
    });

    expect(shown).toEqual({ amount: 39_780n, fee: 220n });
    // Read from the bytes that were submitted, not from what any party reported.
    const submitted = (api.bitcoinSubmit.mock.calls[0] as unknown[])[1] as { transactionHex: string };
    expect(submitted.transactionHex).toBe(result.signed.hex);
    expect(paid(submitted.transactionHex)).toEqual(shown);
    expect(result.signed.txid).toBe(SHOWN.txid);
    // One prepare per send(): nothing is prepared again after the review.
    expect(api.bitcoinPrepare).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['one sat more', ONE_SAT_MORE],
    ['one sat less', ONE_SAT_LESS],
  ])('signs nothing when the transaction after the yes costs %s than the one shown', async (_label, other) => {
    const { api, send, sign } = setup();

    const error = await failure(
      send.send(PARAMS, (prepared: PreparedBitcoinSend) => {
        // The review showed 220 sats. Before the key signs, another transaction stands in its place.
        prepared.prepare = other;
        return true;
      }),
    );

    expect(error).toMatchObject({ code: 'confirmed-payment-changed' });
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).not.toHaveBeenCalled();
    expect(api.bitcoinCancelPrepare).toHaveBeenCalledWith('BitcoinRegtest', SHOWN.prepareId, 'tok');
  });

  it.each([
    ['the PSBT', { psbt: ONE_SAT_MORE.psbt }],
    ['the transaction id', { txid: ONE_SAT_MORE.txid }],
  ])('signs nothing when only %s was exchanged after the yes', async (_label, change) => {
    const { api, send, sign } = setup();

    const error = await failure(
      send.send(PARAMS, (prepared: PreparedBitcoinSend) => {
        Object.assign(prepared.prepare, change);
        return true;
      }),
    );
    // The shared fixture is put back for the next test.
    Object.assign(SHOWN, serverPrepare(220));

    expect(error).toMatchObject({ code: 'confirmed-payment-changed' });
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).not.toHaveBeenCalled();
  });

  it('holds for a cancellation as well: only the replacement that was shown is signed', async () => {
    const { api, send, sign } = setup();
    const prepared = { blockchain: 'BitcoinRegtest' as const, prepare: { ...SHOWN }, summary: {} };
    jest.spyOn(send, 'prepareCancel').mockResolvedValue(prepared as never);

    const error = await failure(
      send.cancelPayment('ab'.repeat(32), (shown) => {
        shown.prepare.psbt = ONE_SAT_MORE.psbt;
        return true;
      }),
    );

    expect(error).toMatchObject({ code: 'confirmed-payment-changed' });
    expect(sign).not.toHaveBeenCalled();
    expect(api.bitcoinSubmit).not.toHaveBeenCalled();
  });
});
