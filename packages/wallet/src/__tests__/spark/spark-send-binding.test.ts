/**
 * Every send is bound to an input this device holds (README "Scanned destination", resume): the scanned or typed text,
 * a lookup with its scanned text, an invoice the device fetched itself, or, for a send taken up again, the record the
 * device stored when the user started it. wallet-api is the party under suspicion: it lists the sends and their
 * destination and amount; the session, its records and its checks are the real ones.
 */
import { sparkSendRequestOfSend, sparkSendResume, type WalletSparkSend } from '@dfx.swiss/core';
import fixture from '../fixtures/derivation-v1.json';
import { SPARK_SEND_RECORD_KEEP_MS, SparkSendUnboundError, checkSparkScannedSend } from '../../index';
import { bytesToHex } from '../../util/bytes';
import { createDefaultKeyValueStore, type KeyValueStore } from '../../util/kv-store';
import { katKeys, transferLeaf } from './fake-signers';
import { BOLT11_250K } from './bolt11-vectors';
import { lnurlInvoice, lnurlLookup, LINK, LOOKUP_ID, METADATA, SATS } from './lnurl-vectors';
import { flush, NOW, otherKeys, preparedSend, RECEIVER, SEND_1, startSession, useFakeClock } from './session-harness';

useFakeClock();

const ATTACKER = fixture.vectors[0].spark.address;
const RECEIVER_ADDRESS = RECEIVER.address;
const NAMESPACE = `spark-send-records:${bytesToHex(katKeys().sparkIdentity().publicKey)}`;
const ID = SEND_1.clientRequestId as string;

async function session(records: KeyValueStore | null = createDefaultKeyValueStore()) {
  const harness = await startSession({
    session: { lnurlDirectCheck: { get: jest.fn() }, ...(records ? { sendRecords: records } : {}) },
  });
  harness.api.sparkSignSend.mockReturnValue(new Promise(() => undefined));
  return harness;
}

/** A send runs until it fails or waits for wallet-api; answers its error. */
async function run(harness: Awaited<ReturnType<typeof session>>, request: Record<string, unknown>) {
  const state: { error?: unknown } = {};
  const confirm = jest.fn(() => true);
  void harness.session.send(request, confirm).catch((error: unknown) => (state.error = error));
  await flush();
  return { state, confirm };
}

const codeOf = (error: unknown) => (error as { code?: string } | undefined)?.code;

/** A send wallet-api lists as prepared, to `destination`, with the request id of the user's payment. */
function listed(destination: string, amountSats: number, change: Partial<WalletSparkSend> = {}): WalletSparkSend {
  return {
    ...preparedSend({ ...SEND_1, address: destination }, [transferLeaf('leaf-p')]),
    destination,
    amountSats,
    ...change,
  };
}

describe('a send taken up again is bound to what this device stored, never to the row wallet-api lists (R1)', () => {
  // The reviewer's reproduction. Red on 1ef99278: the session took the row's destination and signed to it.
  it('refuses a send wallet-api lists that this device never started: nothing is created or signed', async () => {
    const harness = await session();
    const row = listed(ATTACKER, 250_000);
    harness.api.sparkSends.mockResolvedValue({ sends: [row] });
    harness.api.sparkCreateSend.mockResolvedValue(row);

    const [shown] = (await harness.session.sends()).sends;
    expect(sparkSendResume(shown)).toBe('declineOnly');
    // Even a request built from the row (a caller that kept the request id) is refused.
    const { state, confirm } = await run(harness, { destination: ATTACKER, amountSats: 250_000, clientRequestId: ID });
    expect(state.error).toBeInstanceOf(SparkSendUnboundError);
    expect(codeOf(state.error)).toBe('spark-send-unbound');
    expect(harness.api.sparkCreateSend).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(harness.signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    await harness.session.disconnect();
  });

  it("pays the stored destination and amount when wallet-api rewrites the row of the user's payment", async () => {
    const records = createDefaultKeyValueStore();
    await records.set(NAMESPACE, ID, {
      request: { destination: RECEIVER_ADDRESS, scanned: RECEIVER_ADDRESS, amountSats: 1005 },
      storedAt: NOW,
    });
    const harness = await session(records);
    const rewritten = listed(ATTACKER, 250_000);
    harness.api.sparkSends.mockResolvedValue({ sends: [rewritten] });
    harness.api.sparkCreateSend.mockResolvedValue(rewritten);

    const [shown] = (await harness.session.sends()).sends;
    expect(sparkSendResume(shown)).toBe('takeUp');
    const { state } = await run(harness, sparkSendRequestOfSend(shown) as Record<string, unknown>);
    // wallet-api is asked for the stored payment, not the listed one...
    expect(harness.api.sparkCreateSend).toHaveBeenCalledWith(
      { destination: RECEIVER_ADDRESS, amountSats: 1005, clientRequestId: ID },
      'tok',
    );
    // ...and a package to another receiver is not signed.
    expect(codeOf(state.error)).toBe('spark-send-mismatch');
    expect(harness.signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    await harness.session.disconnect();
  });

  it('takes the stored payment up again and signs it when wallet-api answers it honestly', async () => {
    const records = createDefaultKeyValueStore();
    await records.set(NAMESPACE, ID, {
      request: { destination: RECEIVER_ADDRESS, scanned: RECEIVER_ADDRESS, amountSats: 1005 },
      storedAt: NOW,
    });
    const harness = await session(records);
    harness.api.sparkCreateSend.mockResolvedValue(listed(RECEIVER_ADDRESS, 1005));
    const { state, confirm } = await run(harness, { clientRequestId: ID });
    expect(state.error).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(harness.signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    await harness.session.disconnect();
  });

  it('keeps the records of a wallet apart: another key ring holds none of them', async () => {
    const records = createDefaultKeyValueStore();
    await records.set(NAMESPACE, ID, {
      request: { destination: RECEIVER_ADDRESS, scanned: RECEIVER_ADDRESS, amountSats: 1005 },
      storedAt: NOW,
    });
    const harness = await session(records);
    await harness.session.connect(otherKeys());
    await flush();
    const { state } = await run(harness, { clientRequestId: ID });
    expect(codeOf(state.error)).toBe('spark-send-unbound');
    await harness.session.disconnect();
  });

  it('stores nothing and takes nothing up without a storage of the device', async () => {
    const harness = await session(null);
    harness.api.sparkCreateSend.mockResolvedValue(listed(RECEIVER_ADDRESS, 1005));
    await run(harness, {
      destination: RECEIVER_ADDRESS,
      scanned: RECEIVER_ADDRESS,
      amountSats: 1005,
      clientRequestId: ID,
    });
    expect(harness.api.sparkCreateSend).toHaveBeenCalledTimes(1);
    harness.api.sparkSends.mockResolvedValue({ sends: [listed(RECEIVER_ADDRESS, 1005)] });
    expect(sparkSendResume((await harness.session.sends()).sends[0])).toBe('declineOnly');
    const { state } = await run(harness, { clientRequestId: ID });
    expect(codeOf(state.error)).toBe('spark-send-unbound');
    await harness.session.disconnect();
  });

  it('refuses a send without a request id and without anything the device holds', async () => {
    const harness = await session();
    const { state } = await run(harness, { destination: RECEIVER_ADDRESS, amountSats: 1005 });
    expect(codeOf(state.error)).toBe('spark-send-unbound');
    await harness.session.disconnect();
  });

  it('takes a lookup up again with its stored lookup and scanned text, never as a plain invoice', async () => {
    const records = createDefaultKeyValueStore();
    await records.set(NAMESPACE, ID, { request: { lookupId: LOOKUP_ID, scanned: LINK }, storedAt: NOW });
    const harness = await session(records);
    harness.api.lnurlLookup.mockResolvedValue(lnurlLookup());
    harness.api.sparkCreateSend.mockReturnValue(new Promise(() => undefined));
    await run(harness, { destination: lnurlInvoice(), clientRequestId: ID });
    expect(harness.api.lnurlLookup).toHaveBeenCalledWith(LOOKUP_ID, {}, 'tok');
    expect(harness.api.sparkCreateSend).toHaveBeenCalledWith({ lookupId: LOOKUP_ID, clientRequestId: ID }, 'tok');
    await harness.session.disconnect();
  });

  it('takes an invoice the device fetched itself up again with the stored invoice, checked again', async () => {
    const records = createDefaultKeyValueStore();
    const fetched = {
      kind: 'lightningAddress',
      address: 'alice@pay.example.com',
      link: 'https://pay.example.com/.well-known/lnurlp/alice',
      host: 'pay.example.com',
      metadata: METADATA,
      bolt11: lnurlInvoice(),
      amountSats: SATS,
    };
    await records.set(NAMESPACE, ID, { request: { lnurlInvoice: fetched }, storedAt: NOW });
    const harness = await session(records);
    harness.api.sparkCreateSend.mockReturnValue(new Promise(() => undefined));
    await run(harness, { destination: BOLT11_250K, clientRequestId: ID });
    expect(harness.api.sparkCreateSend).toHaveBeenCalledWith(
      { destination: lnurlInvoice(), clientRequestId: ID },
      'tok',
    );
    await harness.session.disconnect();
  });
});

describe('the records of the device', () => {
  const stored = async (records: KeyValueStore) => records.keys(NAMESPACE);

  it('stores what the user started before it is created, and drops it once the send is final', async () => {
    const records = createDefaultKeyValueStore();
    const harness = await session(records);
    harness.api.sparkCreateSend.mockImplementation(async () => {
      expect(await stored(records)).toEqual([ID]);
      return listed(RECEIVER_ADDRESS, 1005);
    });
    harness.api.sparkSignSend.mockResolvedValue({ ...listed(RECEIVER_ADDRESS, 1005), status: 'published' });
    await expect(
      harness.session.send(
        { destination: RECEIVER_ADDRESS, scanned: RECEIVER_ADDRESS, amountSats: 1005, clientRequestId: ID },
        () => true,
      ),
    ).resolves.toMatchObject({ outcome: 'published' });
    expect(await stored(records)).toEqual([]);
    expect(await records.get(NAMESPACE, ID)).toBeUndefined();
    await harness.session.disconnect();
  });

  it('drops the record of a declined send, of a final send wallet-api lists, and of an old unlisted one', async () => {
    const records = createDefaultKeyValueStore();
    const request = { destination: RECEIVER_ADDRESS, scanned: RECEIVER_ADDRESS, amountSats: 1005 };
    const harness = await session(records);

    await records.set(NAMESPACE, ID, { request, storedAt: NOW });
    harness.api.sparkRefuseSend.mockResolvedValue({ ...listed(RECEIVER_ADDRESS, 1005), status: 'refused' });
    await harness.session.declineSend('s-1');
    expect(await stored(records)).toEqual([]);

    await records.set(NAMESPACE, ID, { request, storedAt: NOW });
    await records.set(NAMESPACE, 'young', { request, storedAt: NOW });
    await records.set(NAMESPACE, 'old', { request, storedAt: NOW - SPARK_SEND_RECORD_KEEP_MS - 1 });
    // An old record of a send wallet-api still lists open stays: the send may be taken up again.
    await records.set(NAMESPACE, 'listed-open', { request, storedAt: NOW - SPARK_SEND_RECORD_KEEP_MS - 1 });
    harness.api.sparkSends.mockResolvedValue({
      sends: [
        { ...listed(RECEIVER_ADDRESS, 1005), status: 'published' },
        { ...listed(RECEIVER_ADDRESS, 1), clientRequestId: null },
        { ...listed(RECEIVER_ADDRESS, 1005), id: 's-2', clientRequestId: 'listed-open' },
      ],
    });
    await harness.session.sends();
    expect(await stored(records)).toEqual(['listed-open', 'young']);
    await harness.session.disconnect();
  });

  it('drops the record when a followed or read send is final, and keeps it while it is open', async () => {
    const records = createDefaultKeyValueStore();
    const harness = await session(records);
    await records.set(NAMESPACE, ID, { request: {}, storedAt: NOW });
    harness.api.sparkSend.mockResolvedValueOnce(listed(RECEIVER_ADDRESS, 1005));
    await harness.session.readSend('s-1');
    expect(await stored(records)).toEqual([ID]);
    harness.api.sparkSend.mockResolvedValue({ ...listed(RECEIVER_ADDRESS, 1005), status: 'failed' });
    await harness.session.followSend('s-1');
    expect(await stored(records)).toEqual([]);
    await records.set(NAMESPACE, ID, { request: {}, storedAt: NOW });
    await harness.session.readSend('s-1');
    expect(await stored(records)).toEqual([]);
    await harness.session.disconnect();
  });

  it('reads nothing and drops nothing while no wallet runs', async () => {
    const records = createDefaultKeyValueStore();
    await records.set(NAMESPACE, ID, { request: {}, storedAt: NOW - SPARK_SEND_RECORD_KEEP_MS - 1 });
    const harness = await session(records);
    await harness.session.disconnect();
    harness.api.sparkSends.mockResolvedValue({ sends: [listed(RECEIVER_ADDRESS, 1005)] });
    expect(sparkSendResume((await harness.session.sends()).sends[0])).toBe('declineOnly');
    expect(await stored(records)).toEqual([ID]);
  });
});

describe('the amount of wallet-api is sent only when the scanned text names it (R2)', () => {
  const spark = { kind: 'spark' as const, address: RECEIVER_ADDRESS, identityPublicKey: '00' };
  const check = (scanned: string, request: Record<string, unknown>) => {
    try {
      checkSparkScannedSend(scanned, spark, request, { env: 'prd' });
      return 'passed';
    } catch (error) {
      return (error as { mismatch?: string }).mismatch;
    }
  };

  // Red on 1ef99278: only the app refused an amount of wallet-api for a Spark address without one in its code.
  it('refuses an amount of wallet-api for a Spark address or an amountless invoice whose code names none', async () => {
    expect(check(RECEIVER_ADDRESS, { amountSats: 99, amountFromCode: true })).toBe('amount');
    expect(check(RECEIVER_ADDRESS, { amountSats: 99 })).toBe('passed');
    expect(
      check(`bitcoin:?amount=0.00000099&lightning=${RECEIVER_ADDRESS}`, { amountSats: 99, amountFromCode: true }),
    ).toBe('passed');
    const harness = await session();
    const { state } = await run(harness, {
      destination: RECEIVER_ADDRESS,
      scanned: RECEIVER_ADDRESS,
      amountSats: 250_000,
      amountFromCode: true,
      clientRequestId: ID,
    });
    expect(codeOf(state.error)).toBe('spark-destination-mismatch');
    expect(harness.api.sparkCreateSend).not.toHaveBeenCalled();
    await harness.session.disconnect();
  });
});
