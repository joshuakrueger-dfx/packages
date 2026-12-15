/**
 * THE FROST RULE (README of this package, section "FROST rule"):
 *
 *   The device gives a FROST share (`signFrost`) or a refund signature (`signLeafRefundSpend`) only for a leaf it
 *   has seen in a request it accepted in the same job, and never in the job `session`.
 *
 * Both calls sign a hash the device cannot read with the signing key of the leaf they name. The leaves of a job are
 * those of a `prepareClaim` or `prepareTransfer` (leaf swap) sign request the device answered in that job, and for a
 * send those of the package the device signed after the user's confirmation. A signature with an adaptor is given
 * only for the leaves of a leaf swap.
 *
 * The tests run the real `SparkDeviceSession` with the real policy and rule; only wallet-api and the SDK's signer are
 * fakes.
 */
import type { WalletSparkSend, WalletSparkSignRequest } from '@dfx.swiss/core';
import fixture from '../fixtures/derivation-v1.json';
import {
  decideSignRequest,
  SPARK_MAX_JOB_LEAVES,
  SPARK_MAX_LEAF_JOBS,
  SPARK_SSP_IDENTITY_PUBLIC_KEY,
  sparkClaimLeafIds,
  SparkDeviceSession,
  SparkLeafRule,
  sparkTransferLeafIds,
} from '../../index';
import type { SparkSignContext } from '../../index';
import { PAYMENT_CONFIRMATION_DISABLED } from '../../session/payment-confirmation';
import {
  apiError,
  claimLeaf,
  claimRequest,
  FAKE_ACCOUNT_ID,
  fakeLoader,
  fakeModule,
  fakeSigners,
  fakeWalletApi,
  frostJob,
  katKeys,
  OPERATOR_RECIPIENTS,
  transferLeaf,
} from './fake-signers';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const RECEIVER = fixture.vectors[1].spark;
const SSP = Array.from(Buffer.from(SPARK_SSP_IDENTITY_PUBLIC_KEY, 'hex'));
const TRANSFER = '01a26576-a3f9-7f03-8dc2-a1264c16aaad';
const OTHER_TRANSFER = '01a26576-a3f9-7f03-8dc2-a1264c16aaae';

type Job = { job: string; jobRef: string | null };
const SESSION: Job = { job: 'session', jobRef: null };
const CLAIM: Job = { job: 'claim', jobRef: null };
const sendJob = (id: string): Job => ({ job: 'send', jobRef: id });

let nextId = 0;

function signRequest(change: Partial<WalletSparkSignRequest>): WalletSparkSignRequest {
  nextId++;
  return {
    id: `0193002d-0000-7000-8000-${String(nextId).padStart(12, '0')}`,
    job: 'claim',
    jobRef: null,
    signer: 'spark',
    method: 'signFrost',
    request: { args: [] },
    createdAt: new Date(Date.now()).toISOString(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    ...change,
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await jest.advanceTimersByTimeAsync(0);
}

/** A prepared send `id` of this device whose package gives away `leaves`. */
function preparedSend(id: string, clientRequestId: string, leaves: unknown[]): WalletSparkSend {
  const pkg = {
    type: 'transfer',
    prepareTransfer: {
      transferId: 't',
      receiverPublicKey: Array.from(Buffer.from(RECEIVER.identityPublicKey, 'hex')),
      leaves,
      operatorRecipients: OPERATOR_RECIPIENTS,
      threshold: 2,
    },
    amountSat: 1000,
    feeSat: 5,
    target: { type: 'spark', address: RECEIVER.address },
  };
  return {
    id,
    destination: RECEIVER.address,
    kind: 'sparkAddress',
    invoiceExpiresAt: null,
    amountSats: 1000,
    amountFiat: null,
    rate: null,
    clientRequestId,
    status: 'prepared',
    package: pkg,
    amountSat: 1000,
    feeSat: 5,
    target: pkg.target,
    paymentId: null,
    errorCode: null,
    createdAt: new Date(NOW).toISOString(),
    preparedAt: null,
    signedAt: null,
    publishedAt: null,
    expiresAt: new Date(NOW + 600_000).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
  };
}

const SEND_1 = { id: 's-1', clientRequestId: '0193002d-0000-7000-8000-0000000000a1' };
const SEND_2 = { id: 's-2', clientRequestId: '0193002d-0000-7000-8000-0000000000a2' };

function environment() {
  const state = { visible: true };
  const listeners = new Set<() => void>();
  return {
    visible: () => state.visible,
    online: () => true,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    show(visible: boolean) {
      state.visible = visible;
      listeners.forEach((listener) => listener());
    },
  };
}

async function start() {
  const api = fakeWalletApi();
  const signers = fakeSigners();
  const env = environment();
  let waiting: ((value: { requests: WalletSparkSignRequest[] }) => void)[] = [];
  let failing: ((error: unknown) => void)[] = [];
  api.sparkSignRequests.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        waiting.push(resolve);
        failing.push(reject);
      }),
  );
  const session = new SparkDeviceSession({
    paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED,
    enabled: true,
    api,
    loader: fakeLoader(fakeModule(signers)),
    environment: env,
    token: 'tok',
    accountId: FAKE_ACCOUNT_ID,
    random: () => 0,
  });
  await session.connect(katKeys());
  await flush();

  /** Hands the session one sign request and answers how the device decided: `signed` or `refused: <code>`. */
  const ask = async (job: Job, method: string, args: unknown[]): Promise<string> => {
    const request = signRequest({ ...job, method, request: { args } });
    await flush();
    const resolve = waiting[waiting.length - 1];
    waiting = [];
    failing = [];
    resolve({ requests: [request] });
    await flush();
    const refused = api.sparkRefuseSignRequest.mock.calls.find(([id]) => id === request.id);
    if (refused) return `refused: ${(refused[1] as { code: string }).code}`;
    expect(api.sparkAnswerSignRequest.mock.calls.map(([id]) => id)).toContain(request.id);
    return 'signed';
  };
  /** The round of the long poll fails: the session is announced again, with the signer kept. */
  const failRound = async () => {
    await flush();
    const reject = failing[failing.length - 1];
    waiting = [];
    failing = [];
    reject(apiError('SparkSessionRequired', 409));
    await flush();
  };
  const frost = (job: Job, ...jobs: unknown[]) => ask(job, 'signFrost', [jobs]);
  const refund = (job: Job, leafId: string) => ask(job, 'signLeafRefundSpend', [{ id: leafId }, { $bytes: '0101' }]);
  /** The sync service asks the device to prepare the claim of `leaves` in `job`. */
  const claim = (job: Job, leaves: string[], transferId = TRANSFER, change: Record<string, unknown> = {}) =>
    ask(job, 'prepareClaim', [claimRequest(transferId, { leaves: leaves.map(claimLeaf), ...change })]);
  /** The sync service asks the device to sign a leaf swap with the pinned SSP that gives `leaves` away in `job`. */
  const swap = (job: Job, leaves: unknown[], change: Record<string, unknown> = {}) =>
    ask(job, 'prepareTransfer', [
      {
        transferId: 't',
        receiverPublicKey: SSP,
        leaves,
        operatorRecipients: OPERATOR_RECIPIENTS,
        threshold: 2,
        ...change,
      },
    ]);
  /** Every leaf the SDK's signer gave a FROST share or a refund signature for. */
  const signedLeaves = () => [
    ...signers.sparkSigner.signFrost.mock.calls.flatMap(([jobs]) =>
      (jobs as { derivation: { leafId: { id: string } } }[]).map((job) => job.derivation.leafId.id),
    ),
    ...signers.sparkSigner.signLeafRefundSpend.mock.calls.map(([leaf]) => (leaf as { id: string }).id),
  ];
  /**
   * Starts a send of this device whose package gives `leaves` away. `confirm` answers the user: without it the send
   * waits for the user and nothing is signed; with `true` the device signs the package and posts the signature.
   */
  const openSend = async (send: typeof SEND_1, leaves: unknown[], confirm?: boolean) => {
    api.sparkCreateSend.mockResolvedValueOnce(preparedSend(send.id, send.clientRequestId, leaves));
    void session
      .send({ destination: RECEIVER.address, amountSats: 1000, clientRequestId: send.clientRequestId }, () =>
        confirm === undefined ? new Promise<boolean>(() => undefined) : confirm,
      )
      .catch(() => undefined);
    await flush();
  };
  /** The long poll comes back without a request: the loop goes round once. */
  const idle = async () => {
    await flush();
    const resolve = waiting[waiting.length - 1];
    waiting = [];
    failing = [];
    resolve({ requests: [] });
    await flush();
  };
  return { api, signers, session, env, ask, frost, refund, claim, swap, signedLeaves, openSend, failRound, idle };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

const REFUSED = 'refused: policy';

describe('FROST rule: never in the job session', () => {
  it('refuses a FROST job and a refund signature in the job session, also for a leaf it knows', async () => {
    const { frost, refund, claim, signedLeaves, session } = await start();
    expect(await frost(SESSION, frostJob('leaf-a'))).toBe(REFUSED);
    expect(await refund(SESSION, 'leaf-a')).toBe(REFUSED);
    expect(await frost(SESSION)).toBe(REFUSED);
    expect(await claim(CLAIM, ['leaf-a'])).toBe('signed');
    expect(await frost(SESSION, frostJob('leaf-a'))).toBe(REFUSED);
    expect(await refund(SESSION, 'leaf-a')).toBe(REFUSED);
    expect(signedLeaves()).toEqual([]);
    await session.disconnect();
  });
});

describe('FROST rule: only a leaf of a request the device answered in the same job', () => {
  it('refuses any sighash for a leaf no request named', async () => {
    const { frost, refund, signedLeaves, session, openSend } = await start();
    await openSend(SEND_1, [transferLeaf('leaf-p')]);
    for (const job of [CLAIM, sendJob('s-1')]) {
      expect(await frost(job, frostJob('leaf-a'))).toBe(REFUSED);
      expect(await frost(job, frostJob('leaf-a', { adaptorPublicKey: [2] }))).toBe(REFUSED);
      expect(await refund(job, 'leaf-a')).toBe(REFUSED);
    }
    expect(signedLeaves()).toEqual([]);
    await session.disconnect();
  });

  it('signs for the leaves of a claim it answered, in the job of that claim, and for no other leaf', async () => {
    const { frost, refund, claim, signedLeaves, session } = await start();
    expect(await claim(CLAIM, ['leaf-a', 'leaf-b'])).toBe('signed');
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe('signed');
    expect(await frost(CLAIM, frostJob('leaf-b'), frostJob('leaf-a'), frostJob('leaf-a'))).toBe('signed');
    expect(await refund(CLAIM, 'leaf-b')).toBe('signed');
    // Again: a claim signs several refunds of a leaf, and renews its timelock.
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe('signed');
    expect(signedLeaves()).toEqual(['leaf-a', 'leaf-b', 'leaf-a', 'leaf-a', 'leaf-a', 'leaf-b']);

    expect(await frost(CLAIM, frostJob('leaf-c'))).toBe(REFUSED);
    expect(await refund(CLAIM, 'leaf-c')).toBe(REFUSED);
    // One unknown leaf refuses the whole call, wherever it stands.
    expect(await frost(CLAIM, frostJob('leaf-a'), frostJob('leaf-c'))).toBe(REFUSED);
    expect(await frost(CLAIM, frostJob('leaf-c'), frostJob('leaf-a'))).toBe(REFUSED);
    // Names that only look alike.
    for (const id of ['leaf-A', 'leaf-a ', ' leaf-a', 'leaf-', '', 'leaf-a\u0000', '__proto__', 'constructor']) {
      expect(await frost(CLAIM, frostJob(id))).toBe(REFUSED);
      expect(await refund(CLAIM, id)).toBe(REFUSED);
    }
    expect(signedLeaves()).toHaveLength(6);
    await session.disconnect();
  });

  it('does not sign for the leaf of one job in another job', async () => {
    const { api, frost, refund, claim, signedLeaves, session, openSend } = await start();
    // Both sends are confirmed and on their way: only then are the requests of their jobs answered.
    api.sparkSignSend.mockReturnValue(new Promise(() => undefined));
    await openSend(SEND_1, [transferLeaf('leaf-p')], true);
    await openSend(SEND_2, [transferLeaf('leaf-q')], true);
    expect(await claim(CLAIM, ['leaf-a'])).toBe('signed');
    expect(await claim(sendJob('s-1'), ['leaf-s'], OTHER_TRANSFER)).toBe('signed');

    for (const job of [sendJob('s-1'), sendJob('s-2')]) {
      expect(await frost(job, frostJob('leaf-a'))).toBe(REFUSED);
      expect(await refund(job, 'leaf-a')).toBe(REFUSED);
    }
    for (const job of [CLAIM, sendJob('s-2')]) {
      expect(await frost(job, frostJob('leaf-s'))).toBe(REFUSED);
      expect(await refund(job, 'leaf-s')).toBe(REFUSED);
    }
    expect(signedLeaves()).toEqual([]);
    expect(await frost(sendJob('s-1'), frostJob('leaf-s'))).toBe('signed');
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe('signed');
    // A send of another device has no job here at all.
    expect(await frost(sendJob('s-9'), frostJob('leaf-s'))).toBe(REFUSED);
    expect(signedLeaves()).toEqual(['leaf-s', 'leaf-a']);
    await session.disconnect();
  });

  it('learns no leaf from a claim it refused, or one its signer failed', async () => {
    const { frost, refund, claim, signers, signedLeaves, session } = await start();
    // Another threshold than the pinned one: refused by the policy.
    expect(await claim(CLAIM, ['leaf-a'], TRANSFER, { threshold: 1 })).toBe(REFUSED);
    // A claim in the job session.
    expect(await claim(SESSION, ['leaf-a'])).toBe(REFUSED);
    signers.sparkSigner.prepareClaim.mockRejectedValueOnce(new Error('the signer failed'));
    expect(await claim(CLAIM, ['leaf-a'])).toBe('refused: invalid-request');
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe(REFUSED);
    expect(await refund(CLAIM, 'leaf-a')).toBe(REFUSED);
    expect(signedLeaves()).toEqual([]);
    await session.disconnect();
  });

  it('learns no leaf from a FROST job, a public key or any other request it answered', async () => {
    const { ask, frost, claim, signedLeaves, session } = await start();
    expect(await ask(CLAIM, 'getPublicKeyForLeaf', [{ id: 'leaf-x' }])).toBe('signed');
    expect(await frost(CLAIM, frostJob('leaf-x'))).toBe(REFUSED);
    expect(await claim(CLAIM, ['leaf-a'])).toBe('signed');
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe('signed');
    expect(await frost(CLAIM, frostJob('leaf-x'))).toBe(REFUSED);
    expect(signedLeaves()).toEqual(['leaf-a']);
    await session.disconnect();
  });

  it('takes the leaves back when wallet-api did not take the answer that named them (413)', async () => {
    const { api, frost, claim, swap, signedLeaves, session } = await start();
    api.sparkAnswerSignRequest.mockRejectedValueOnce(apiError('SparkAnswerTooLarge', 413));
    expect(await claim(CLAIM, ['leaf-a'])).toBe('refused: answer-too-large');
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe(REFUSED);
    api.sparkAnswerSignRequest.mockRejectedValueOnce(apiError('SparkAnswerTooLarge', 413));
    expect(await swap(CLAIM, [transferLeaf('leaf-b')])).toBe('refused: answer-too-large');
    expect(await frost(CLAIM, frostJob('leaf-b'))).toBe(REFUSED);
    expect(signedLeaves()).toEqual([]);
    // Answered again and taken: now they are leaves of the job.
    expect(await claim(CLAIM, ['leaf-a'])).toBe('signed');
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe('signed');
    await session.disconnect();
  });
});

describe('FROST rule: a signature with an adaptor only for the leaves of a leaf swap', () => {
  const adaptor = { adaptorPublicKey: [2, 1] };

  it('signs with an adaptor for a leaf the device gave away in a leaf swap of the same job, and no other', async () => {
    const { api, frost, refund, claim, swap, signedLeaves, session, openSend } = await start();
    // The send is confirmed and on its way: only then are the requests of its job answered.
    api.sparkSignSend.mockReturnValue(new Promise(() => undefined));
    await openSend(SEND_1, [transferLeaf('leaf-p')], true);
    const job = sendJob('s-1');
    expect(await frost(job, frostJob('leaf-w', adaptor))).toBe(REFUSED);
    expect(await swap(job, [transferLeaf('leaf-w'), transferLeaf('leaf-v')])).toBe('signed');
    expect(await claim(job, ['leaf-c'])).toBe('signed');

    expect(await frost(job, frostJob('leaf-w', adaptor), frostJob('leaf-v', adaptor))).toBe('signed');
    expect(await frost(job, frostJob('leaf-w'))).toBe('signed');
    expect(await refund(job, 'leaf-v')).toBe('signed');
    expect(signedLeaves()).toEqual(['leaf-w', 'leaf-v', 'leaf-w', 'leaf-v']);

    // The leaf of the claim: without an adaptor only. `null` is no adaptor.
    expect(await frost(job, frostJob('leaf-c', adaptor))).toBe(REFUSED);
    expect(await frost(job, frostJob('leaf-w', adaptor), frostJob('leaf-c', adaptor))).toBe(REFUSED);
    expect(await frost(job, frostJob('leaf-c', { adaptorPublicKey: [] }))).toBe(REFUSED);
    expect(await frost(job, frostJob('leaf-c', { adaptorPublicKey: null }))).toBe('signed');
    expect(await frost(job, frostJob('leaf-c'))).toBe('signed');
    // The swap of this send is no swap of the job claim.
    expect(await frost(CLAIM, frostJob('leaf-w', adaptor))).toBe(REFUSED);
    expect(await frost(CLAIM, frostJob('leaf-w'))).toBe(REFUSED);
    expect(signedLeaves()).toHaveLength(6);
    await session.disconnect();
  });

  it('knows a swapped leaf by the key it is held under, and learns none from a swap it refused', async () => {
    const { frost, swap, signedLeaves, session } = await start();
    // To another receiver than the pinned SSP: refused.
    const other = Array.from(Buffer.from(RECEIVER.identityPublicKey, 'hex'));
    expect(await swap(CLAIM, [transferLeaf('leaf-w')], { receiverPublicKey: other })).toBe(REFUSED);
    expect(await frost(CLAIM, frostJob('leaf-w'))).toBe(REFUSED);

    expect(await swap(CLAIM, [transferLeaf('node-1', 'key-1'), { nodeId: { id: 'node-2' } }, null])).toBe('signed');
    expect(await frost(CLAIM, frostJob('key-1', adaptor))).toBe('signed');
    // The node id names no key when the leaf is held under another one; a leaf without a key names none.
    expect(await frost(CLAIM, frostJob('node-1'))).toBe(REFUSED);
    expect(await frost(CLAIM, frostJob('node-2'))).toBe(REFUSED);
    expect(signedLeaves()).toEqual(['key-1']);
    await session.disconnect();
  });
});

describe('FROST rule: the package of a send the user confirmed', () => {
  it('signs for the leaves of the package only once the device has signed that package', async () => {
    const { api, frost, refund, signedLeaves, signers, session, openSend } = await start();
    const job = sendJob('s-1');
    // The user has not decided yet: the send is bound, its package is not signed.
    await openSend(SEND_1, [transferLeaf('leaf-p'), transferLeaf('node-q', 'key-q')]);
    expect(await frost(job, frostJob('leaf-p'))).toBe(REFUSED);
    expect(await refund(job, 'leaf-p')).toBe(REFUSED);
    expect(signedLeaves()).toEqual([]);
    await session.disconnect();
    expect(signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    expect(api.sparkSignSend).not.toHaveBeenCalled();
  });

  it('signs for exactly the leaves of the package it signed, in the job of that send, without an adaptor', async () => {
    const { api, frost, refund, signedLeaves, signers, session, openSend } = await start();
    const job = sendJob('s-1');
    const signed = { ...preparedSend('s-1', SEND_1.clientRequestId, []), status: 'signed', signedAt: 'x' };
    api.sparkSignSend.mockResolvedValue(signed);
    api.sparkSend.mockResolvedValue(signed);
    await openSend(SEND_2, [transferLeaf('leaf-z')]);
    await openSend(SEND_1, [transferLeaf('leaf-p'), transferLeaf('node-q', 'key-q')], true);
    expect(signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);

    expect(await frost(job, frostJob('leaf-p'), frostJob('key-q'))).toBe('signed');
    expect(await refund(job, 'leaf-p')).toBe('signed');
    expect(signedLeaves()).toEqual(['leaf-p', 'key-q', 'leaf-p']);

    expect(await frost(job, frostJob('leaf-x'))).toBe(REFUSED);
    expect(await frost(job, frostJob('node-q'))).toBe(REFUSED);
    expect(await frost(job, frostJob('leaf-p'), frostJob('leaf-x'))).toBe(REFUSED);
    // A package is no leaf swap: never with an adaptor.
    expect(await frost(job, frostJob('leaf-p', { adaptorPublicKey: [2] }))).toBe(REFUSED);
    // Not in the claim job, not in the other send of this device, not in the job session.
    for (const other of [CLAIM, sendJob('s-2'), SESSION]) {
      expect(await frost(other, frostJob('leaf-p'))).toBe(REFUSED);
      expect(await refund(other, 'leaf-p')).toBe(REFUSED);
    }
    // The other send is bound, but its package is not signed.
    expect(await frost(sendJob('s-2'), frostJob('leaf-z'))).toBe(REFUSED);
    expect(signedLeaves()).toHaveLength(3);
    await session.disconnect();
  });

  it('keeps the leaves of a signed package while the send is bound, also when the session is announced again', async () => {
    const { api, frost, claim, signedLeaves, session, openSend, failRound } = await start();
    const job = sendJob('s-1');
    const signed = { ...preparedSend('s-1', SEND_1.clientRequestId, []), status: 'signed', signedAt: 'x' };
    api.sparkSignSend.mockResolvedValue(signed);
    api.sparkSend.mockResolvedValue(signed);
    await openSend(SEND_1, [transferLeaf('leaf-p')], true);
    expect(await claim(job, ['leaf-c'])).toBe('signed');
    expect(await claim(CLAIM, ['leaf-a'])).toBe('signed');

    await failRound();
    expect(api.sparkStartSession).toHaveBeenCalledTimes(2);
    // The user's confirmation stands; what sign requests of the session before named is gone.
    expect(await frost(job, frostJob('leaf-c'))).toBe(REFUSED);
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe(REFUSED);
    expect(signedLeaves()).toEqual([]);
    expect(await frost(job, frostJob('leaf-p'))).toBe('signed');
    expect(signedLeaves()).toEqual(['leaf-p']);
    await session.disconnect();
  });

  it('signs nothing for the leaves of a package the user confirmed while its signature is not made yet', async () => {
    const { api, frost, refund, signedLeaves, signers, session, openSend } = await start();
    // The user said yes; the signer still works on the package.
    signers.sparkSigner.prepareTransfer.mockReturnValue(new Promise(() => undefined));
    await openSend(SEND_1, [transferLeaf('leaf-p')], true);
    expect(signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    expect(api.sparkSignSend).not.toHaveBeenCalled();

    expect(await frost(sendJob('s-1'), frostJob('leaf-p'))).toBe(REFUSED);
    expect(await refund(sendJob('s-1'), 'leaf-p')).toBe(REFUSED);
    expect(signedLeaves()).toEqual([]);
    await session.disconnect();
  });

  it('signs nothing for the leaves of a package wallet-api did not take because it ran out', async () => {
    const { api, frost, refund, signedLeaves, signers, session, openSend } = await start();
    api.sparkSignSend.mockRejectedValue(apiError('SparkRequestExpired', 410));
    // The renewal does not come back: the send stays bound and unsigned.
    api.sparkRenewSend.mockReturnValue(new Promise(() => undefined));
    await openSend(SEND_1, [transferLeaf('leaf-p')], true);
    expect(signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    expect(api.sparkRenewSend).toHaveBeenCalledTimes(1);

    expect(await frost(sendJob('s-1'), frostJob('leaf-p'))).toBe(REFUSED);
    expect(await refund(sendJob('s-1'), 'leaf-p')).toBe(REFUSED);
    expect(signedLeaves()).toEqual([]);
    await session.disconnect();
  });
});

describe('FROST rule: the leaves of sign requests end with their signer and their session', () => {
  it('forgets them when the session disconnects and connects again', async () => {
    const { frost, refund, claim, swap, signedLeaves, session } = await start();
    expect(await claim(CLAIM, ['leaf-a'])).toBe('signed');
    expect(await swap(CLAIM, [transferLeaf('leaf-w')])).toBe('signed');
    await session.disconnect();
    await session.connect(katKeys());
    await flush();
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe(REFUSED);
    expect(await frost(CLAIM, frostJob('leaf-w'))).toBe(REFUSED);
    expect(await refund(CLAIM, 'leaf-a')).toBe(REFUSED);
    expect(signedLeaves()).toEqual([]);
    await session.disconnect();
  });

  it('forgets them when the session pauses', async () => {
    const { frost, claim, signedLeaves, session, env, idle } = await start();
    expect(await claim(CLAIM, ['leaf-a'])).toBe('signed');
    env.show(false);
    await idle();
    expect(session.sessionState.status).toBe('paused');
    env.show(true);
    await flush();
    expect(session.sessionState.status).toBe('running');
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe(REFUSED);
    expect(signedLeaves()).toEqual([]);
    await session.disconnect();
  });

  it('forgets them when a round failed and the session is announced again', async () => {
    const { api, frost, claim, signedLeaves, session, failRound } = await start();
    expect(await claim(CLAIM, ['leaf-a'])).toBe('signed');
    await failRound();
    expect(api.sparkStartSession).toHaveBeenCalledTimes(2);
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe(REFUSED);
    expect(signedLeaves()).toEqual([]);
    await session.disconnect();
  });

  it('learns no leaf from a claim that was in flight when the signer was closed', async () => {
    const { signers, session, ask, frost, signedLeaves } = await start();
    let answer!: (value: unknown) => void;
    signers.sparkSigner.prepareClaim.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const prepared = ask(CLAIM, 'prepareClaim', [claimRequest(TRANSFER, { leaves: [claimLeaf('leaf-a')] })]).catch(
      () => 'not answered',
    );
    await flush();
    // The session ends and starts again while the signer still works on the claim.
    await session.disconnect();
    await session.connect(katKeys());
    await flush();
    answer({ operatorPackages: [] });
    await flush();
    expect(await prepared).toBe('not answered');
    expect(await frost(CLAIM, frostJob('leaf-a'))).toBe(REFUSED);
    expect(signedLeaves()).toEqual([]);
    await session.disconnect();
  });
});

describe('FROST rule: the policy on its own', () => {
  /** A claim of `leaf-a` answered in the job claim, a swap of `leaf-w` in send `s-1`, a signed package in `s-2`. */
  const context = (): SparkSignContext => {
    const leaves = new SparkLeafRule();
    leaves.answered('claim', null, 'prepareClaim', { leaves: [claimLeaf('leaf-a')] });
    leaves.answered('send', 's-1', 'prepareTransfer', { leaves: [transferLeaf('leaf-w')] });
    return {
      receives: new Map([['r-1', { method: 'bolt11' }]]),
      sends: new Set(['s-1', 's-2']),
      // The user confirmed these sends: only then are the signing requests of their jobs answered.
      confirmedSend: () => true,
      leaves,
      packageLeaves: (sendId) => (sendId === 's-2' ? ['leaf-p'] : undefined),
    };
  };
  const decide = (job: Job, method: string, args: unknown[], change: Partial<SparkSignContext> = {}) =>
    decideSignRequest({ ...job, signer: 'spark', method, args }, { ...context(), ...change });
  const sighash = new Uint8Array([1]);
  const refuse = (reason: string) => ({ allow: false, code: 'policy', reason });

  it('names why it refuses: the job session, an unknown leaf, an adaptor for a leaf of no swap', () => {
    expect(decide(SESSION, 'signFrost', [[frostJob('leaf-a')]])).toEqual(refuse('wrong-job'));
    expect(decide(SESSION, 'signFrost', [[]])).toEqual(refuse('wrong-job'));
    expect(decide(SESSION, 'signLeafRefundSpend', [{ id: 'leaf-a' }, sighash])).toEqual(refuse('wrong-job'));
    expect(decide(CLAIM, 'signFrost', [[frostJob('leaf-x')]])).toEqual(refuse('unknown-leaf'));
    expect(decide(CLAIM, 'signLeafRefundSpend', [{ id: 'leaf-x' }, sighash])).toEqual(refuse('unknown-leaf'));
    expect(decide(CLAIM, 'signFrost', [[frostJob('leaf-a', { adaptorPublicKey: [2] })]])).toEqual(
      refuse('adaptor-leaf'),
    );
    expect(decide(sendJob('s-2'), 'signFrost', [[frostJob('leaf-p', { adaptorPublicKey: [2] })]])).toEqual(
      refuse('adaptor-leaf'),
    );
    // What a flow of this stage never needs is named first.
    expect(decide(CLAIM, 'signFrost', [[frostJob('leaf-x', { adaptorV2: true })]])).toEqual(refuse('adaptor-v2'));
  });

  it('signs for the leaves of the job, and with nothing known for none', () => {
    expect(decide(CLAIM, 'signFrost', [[frostJob('leaf-a')]])).toEqual({ allow: true });
    expect(decide(CLAIM, 'signLeafRefundSpend', [{ id: 'leaf-a' }, sighash])).toEqual({ allow: true });
    expect(decide(sendJob('s-1'), 'signFrost', [[frostJob('leaf-w', { adaptorPublicKey: [2] })]])).toEqual({
      allow: true,
    });
    expect(decide(sendJob('s-2'), 'signFrost', [[frostJob('leaf-p')]])).toEqual({ allow: true });
    expect(decide(sendJob('s-2'), 'signLeafRefundSpend', [{ id: 'leaf-p' }, sighash])).toEqual({ allow: true });
    // A receive names no leaf: nothing is signed in it, though the job is one of this device.
    expect(decide({ job: 'receive', jobRef: 'r-1' }, 'signFrost', [[frostJob('leaf-a')]])).toEqual(
      refuse('unknown-leaf'),
    );
    // Without the leaves of the session nothing is signed; the package of a send counts in the job send only.
    const nothing = { leaves: undefined, packageLeaves: undefined };
    expect(decide(CLAIM, 'signFrost', [[frostJob('leaf-a')]], nothing)).toEqual(refuse('unknown-leaf'));
    expect(decide(CLAIM, 'signLeafRefundSpend', [{ id: 'leaf-a' }, sighash], nothing)).toEqual(refuse('unknown-leaf'));
    expect(decide(sendJob('s-1'), 'signFrost', [[frostJob('leaf-w', { adaptorPublicKey: [2] })]], nothing)).toEqual(
      refuse('unknown-leaf'),
    );
    const everywhere = { leaves: undefined, packageLeaves: () => ['leaf-p'] };
    expect(decide(CLAIM, 'signFrost', [[frostJob('leaf-p')]], everywhere)).toEqual(refuse('unknown-leaf'));
    expect(decide(sendJob('s-1'), 'signFrost', [[frostJob('leaf-p')]], everywhere)).toEqual({ allow: true });
    expect(decide(sendJob('s-1'), 'signFrost', [[frostJob('leaf-p', { adaptorPublicKey: [2] })]], everywhere)).toEqual(
      refuse('adaptor-leaf'),
    );
  });
});

describe('FROST rule: SparkLeafRule', () => {
  it('reads the leaves of a claim by node id and those of a transfer by the key they are held under', () => {
    expect(sparkClaimLeafIds({ leaves: [claimLeaf('a'), claimLeaf('b')] })).toEqual(['a', 'b']);
    expect(sparkTransferLeafIds({ leaves: [transferLeaf('a'), transferLeaf('b', 'k')] })).toEqual(['a', 'k']);
    expect(sparkClaimLeafIds({ leaves: [transferLeaf('a', 'k')] })).toEqual(['a']);
    const malformed = [
      null,
      undefined,
      'x',
      7,
      {},
      { leaves: null },
      { leaves: 'ab' },
      { leaves: { 0: claimLeaf('a') } },
    ];
    for (const request of malformed) {
      expect(sparkClaimLeafIds(request)).toEqual([]);
      expect(sparkTransferLeafIds(request)).toEqual([]);
    }
    const leaves = [null, 'a', {}, { nodeId: null }, { nodeId: {} }, { nodeId: { id: 7 } }, { nodeId: 'a' }];
    expect(sparkClaimLeafIds({ leaves })).toEqual([]);
    const keys = [null, {}, { signingKey: null }, { signingKey: {} }, { signingKey: { derivedFrom: { id: 7 } } }];
    expect(sparkTransferLeafIds({ leaves: keys })).toEqual([]);
    expect(sparkTransferLeafIds({ leaves: [claimLeaf('a')] })).toEqual([]);
  });

  it('remembers leaves per job and by the kind of request', () => {
    const rule = new SparkLeafRule();
    rule.answered('claim', null, 'signFrost', { leaves: [claimLeaf('x')] });
    rule.answered('claim', null, 'prepareClaim', { leaves: [] });
    rule.answered('claim', null, 'prepareClaim', null);
    expect(rule.size).toBe(0);
    rule.answered('claim', null, 'prepareClaim', { leaves: [claimLeaf('a')] });
    rule.answered('send', 's-1', 'prepareTransfer', { leaves: [transferLeaf('w')] });
    expect(rule.size).toBe(2);
    expect(rule.allows('claim', null, 'a', false)).toBe(true);
    expect(rule.allows('claim', null, 'a', true)).toBe(false);
    expect(rule.allows('claim', null, 'x', false)).toBe(false);
    expect(rule.allows('send', 's-1', 'w', true)).toBe(true);
    expect(rule.allows('send', 's-1', 'w', false)).toBe(true);
    expect(rule.allows('send', 's-1', 'a', false)).toBe(false);
    expect(rule.allows('send', 's-2', 'w', false)).toBe(false);
    expect(rule.allows('send', null, 'w', false)).toBe(false);
    expect(rule.allows('claim', 's-1', 'w', false)).toBe(false);
    // The job is its kind and its reference, not a text that could be put together from both.
    rule.answered('send', 'x","y', 'prepareClaim', { leaves: [claimLeaf('q')] });
    expect(rule.allows('send","x', 'y', 'q', false)).toBe(false);
    // A claim names its leaves by node id only, whatever else a leaf of it carries.
    const dressed = { ...claimLeaf('c'), signingKey: { derivedFrom: { id: 'key-c' } } };
    rule.answered('claim', null, 'prepareClaim', { leaves: [dressed] });
    expect(rule.allows('claim', null, 'c', false)).toBe(true);
    expect(rule.allows('claim', null, 'key-c', false)).toBe(false);
    // The request that named a leaf last says what it is.
    rule.answered('send', 's-1', 'prepareClaim', { leaves: [claimLeaf('w')] });
    expect(rule.allows('send', 's-1', 'w', true)).toBe(false);
    expect(rule.allows('send', 's-1', 'w', false)).toBe(true);
  });

  it('takes leaves back for the job and request they came with', () => {
    const rule = new SparkLeafRule();
    rule.answered('claim', null, 'prepareClaim', { leaves: [claimLeaf('a'), claimLeaf('b')] });
    rule.answered('claim', null, 'prepareTransfer', { leaves: [transferLeaf('n', 'k')] });
    rule.withdraw('send', 's-1', 'prepareClaim', { leaves: [claimLeaf('a')] });
    expect(rule.allows('claim', null, 'a', false)).toBe(true);
    rule.withdraw('claim', null, 'prepareClaim', { leaves: [claimLeaf('a')] });
    expect(rule.allows('claim', null, 'a', false)).toBe(false);
    expect(rule.allows('claim', null, 'b', false)).toBe(true);
    rule.withdraw('claim', null, 'prepareTransfer', { leaves: [transferLeaf('n', 'k')] });
    expect(rule.allows('claim', null, 'k', false)).toBe(false);
    expect(rule.allows('claim', null, 'b', false)).toBe(true);
  });

  it(`keeps at most ${SPARK_MAX_JOB_LEAVES} leaves of a job and drops the one seen longest ago`, () => {
    expect(SPARK_MAX_JOB_LEAVES).toBe(1024);
    const rule = new SparkLeafRule();
    const ids = Array.from({ length: SPARK_MAX_JOB_LEAVES }, (_, index) => `leaf-${index}`);
    rule.answered('claim', null, 'prepareClaim', { leaves: ids.map(claimLeaf) });
    expect(ids.every((id) => rule.allows('claim', null, id, false))).toBe(true);
    // Seen again: the first leaf is the newest now, so the second one goes when one more comes.
    rule.answered('claim', null, 'prepareClaim', { leaves: [claimLeaf('leaf-0')] });
    rule.answered('claim', null, 'prepareClaim', { leaves: [claimLeaf('one-more')] });
    expect(rule.allows('claim', null, 'leaf-0', false)).toBe(true);
    expect(rule.allows('claim', null, 'leaf-1', false)).toBe(false);
    expect(rule.allows('claim', null, 'leaf-2', false)).toBe(true);
    expect(rule.allows('claim', null, 'one-more', false)).toBe(true);
  });

  it(`keeps the leaves of at most ${SPARK_MAX_LEAF_JOBS} jobs and drops the job that saw a leaf longest ago`, () => {
    expect(SPARK_MAX_LEAF_JOBS).toBe(64);
    const rule = new SparkLeafRule();
    for (let index = 0; index < SPARK_MAX_LEAF_JOBS; index++) {
      rule.answered('send', `s-${index}`, 'prepareClaim', { leaves: [claimLeaf('a')] });
    }
    expect(rule.size).toBe(SPARK_MAX_LEAF_JOBS);
    // The first job sees a leaf again and is the newest; the second one goes when one more job comes.
    rule.answered('send', 's-0', 'prepareClaim', { leaves: [claimLeaf('b')] });
    rule.answered('claim', null, 'prepareClaim', { leaves: [claimLeaf('a')] });
    expect(rule.size).toBe(SPARK_MAX_LEAF_JOBS);
    expect(rule.allows('send', 's-0', 'a', false)).toBe(true);
    expect(rule.allows('send', 's-0', 'b', false)).toBe(true);
    expect(rule.allows('send', 's-1', 'a', false)).toBe(false);
    expect(rule.allows('send', 's-2', 'a', false)).toBe(true);
    expect(rule.allows('claim', null, 'a', false)).toBe(true);
  });
});
