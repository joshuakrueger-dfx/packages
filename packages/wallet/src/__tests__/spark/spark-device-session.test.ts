import fixture from '../fixtures/derivation-v1.json';
import type { WalletSparkSignRequest } from '@dfx.swiss/core';
import {
  SPARK_DEFER_MS,
  SPARK_MAX_STARTED,
  SPARK_POLL_WAIT_SECONDS,
  SPARK_REQUEST_POLL_MS,
  SparkDeviceSession,
  SparkDeviceSessionOptions,
  SparkDeviceState,
  SparkSignOutcome,
} from '../../spark/device/spark-device-session';
import { SparkSdkUnavailableError } from '../../spark/loader';
import { WalletError } from '../../util/errors';
import {
  apiError,
  claimRequest,
  FAKE_ACCOUNT_ID,
  FAKE_CHALLENGE,
  fakeLoader,
  fakeModule,
  fakeSigners,
  fakeWalletApi,
  KAT_IDENTITY,
  katKeys,
  katLoginChallengeHex,
  OTHER_IDENTITY,
  OPERATOR_RECIPIENTS,
  seenLeafRequest,
  FAKE_PAYMENT_HASH,
  withRequestContext,
} from './fake-signers';
import { refundJob } from './session-harness';
import { invoiceFor } from './bolt11-vectors';
import { PAYMENT_CONFIRMATION_DISABLED } from '../../session/payment-confirmation';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const RECEIVER = fixture.vectors[1].spark;

/**
 * A `prepareClaim` request as JSON gives it, whose `operatorRecipients` and `threshold` are not its own: they stand
 * under the key `__proto__`. Copied key by key into a plain object, they would become its prototype, and the check
 * of the pinned operators would pass on fields the request inherits.
 */
const PROTO_CLAIM: unknown = (() => {
  const { operatorRecipients, threshold, ...own } = claimRequest('01a26576-a3f9-7f03-8dc2-a1264c16aaad');
  return JSON.parse(
    `{"__proto__": ${JSON.stringify({ operatorRecipients, threshold })}, ${JSON.stringify(own).slice(1)}`,
  );
})();

type Deferred<T> = { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void };

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await jest.advanceTimersByTimeAsync(0);
}

let nextId = 0;

function signRequest(change: Partial<WalletSparkSignRequest> = {}): WalletSparkSignRequest {
  nextId++;
  return withRequestContext({
    id: `0193002d-0000-7000-8000-${String(nextId).padStart(12, '0')}`,
    job: 'session',
    jobRef: null,
    signer: 'spark',
    method: 'signAuthenticationChallenge',
    // A login challenge of an operator for this wallet, of now: the one thing this method signs.
    request: { args: [{ $bytes: katLoginChallengeHex() }] },
    createdAt: new Date(Date.now()).toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...change,
  });
}

function environment(visible = true, online = true) {
  const state = { visible, online };
  const listeners = new Set<() => void>();
  return {
    listeners,
    visible: () => state.visible,
    online: () => state.online,
    subscribe: jest.fn((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    set(change: Partial<typeof state>) {
      Object.assign(state, change);
      listeners.forEach((listener) => listener());
    },
  };
}

/** Controls the long poll: every `sparkSignRequests` call waits until the test answers it. */
function polls(api: ReturnType<typeof fakeWalletApi>) {
  const waiting: Deferred<{ requests: WalletSparkSignRequest[] }>[] = [];
  api.sparkSignRequests.mockImplementation(() => {
    const next = deferred<{ requests: WalletSparkSignRequest[] }>();
    waiting.push(next);
    return next.promise;
  });
  const take = async () => {
    await flush();
    const next = waiting.shift();
    if (!next) throw new Error('no poll is waiting');
    return next;
  };
  return {
    get waiting() {
      return waiting.length;
    },
    async respond(requests: WalletSparkSignRequest[]) {
      (await take()).resolve({ requests });
      await flush();
    },
    async fail(error: unknown) {
      (await take()).reject(error);
      await flush();
    },
  };
}

async function start(options: Partial<SparkDeviceSessionOptions> = {}, connect = true) {
  const api = fakeWalletApi();
  const signers = fakeSigners();
  const loader = fakeLoader(fakeModule(signers));
  const env = environment();
  const poll = polls(api);
  const session = new SparkDeviceSession({
    paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED,
    enabled: true,
    api,
    loader,
    environment: env,
    token: 'tok',
    accountId: FAKE_ACCOUNT_ID,
    random: () => 0.5,
    ...options,
  });
  const keys = katKeys();
  const states: SparkDeviceState[] = [];
  const outcomes: SparkSignOutcome[] = [];
  session.on('state', (state) => states.push(state));
  session.on('signRequest', (outcome) => outcomes.push(outcome));
  if (connect) {
    await session.connect(keys);
    await flush();
    // The session start signed its identity proof (spark-device-session-proof.test.ts); the tests here look at
    // what is signed afterwards.
    signers.sparkSigner.signMessage.mockClear();
  }
  return { api, signers, loader, env, poll, session, keys, states, outcomes };
}

/** Spark signer methods other than the identity read of `open`. */
function signingCalls(signers: ReturnType<typeof fakeSigners>): string[] {
  return Object.entries(signers.sparkSigner)
    .filter(([name, mock]) => name !== 'getIdentityPublicKey' && name !== 'free' && mock.mock.calls.length > 0)
    .map(([name]) => name);
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('SparkDeviceSession: loop', () => {
  it('opens the signer, announces the session and long-polls with the wallet token', async () => {
    const { api, loader, session, states, env } = await start();
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(api.sparkStartSession).toHaveBeenCalledWith(
      {
        identityPublicKey: KAT_IDENTITY,
        challenge: FAKE_CHALLENGE,
        signature: expect.stringMatching(/^[0-9a-f]{128}$/),
      },
      'tok',
    );
    expect(api.sparkSignRequests).toHaveBeenCalledWith(SPARK_POLL_WAIT_SECONDS, 'tok');
    expect(session.sessionState).toEqual({ status: 'running', attempt: 0 });
    expect(states).toEqual([
      { status: 'starting', attempt: 0 },
      { status: 'running', attempt: 0 },
    ]);
    expect(env.listeners.size).toBe(1);
  });

  it('signs an allowed request with the decoded arguments and answers with the encoded result', async () => {
    const { api, signers, poll, outcomes } = await start();
    signers.sparkSigner.signAuthenticationChallenge.mockResolvedValue({ value: BigInt(5), raw: new Uint8Array([1]) });
    const request = signRequest();
    await poll.respond([request]);
    expect(signers.sparkSigner.signAuthenticationChallenge).toHaveBeenCalledWith(
      Uint8Array.from(Buffer.from(katLoginChallengeHex(NOW), 'hex')),
    );
    expect(api.sparkAnswerSignRequest).toHaveBeenCalledWith(
      request.id,
      { answer: { value: { $bigint: '5' }, raw: { $bytes: '01' } } },
      'tok',
    );
    expect(outcomes).toEqual([
      { id: request.id, job: 'session', method: 'signAuthenticationChallenge', outcome: 'signed' },
    ]);
    expect(poll.waiting).toBe(1);
  });

  it.each([
    ['a message', { method: 'signMessage', request: { args: [{ $bytes: '00' }] } }, 'policy'],
    ['an unknown method', { method: 'exportSeed', request: { args: [] } }, 'unknown-method'],
    [
      'the Breez signer on m',
      { signer: 'breez', method: 'signEcdsa', request: { args: [{ bytes: [1] }, 'm'] } },
      'policy',
    ],
    ['a request without envelope', { request: null }, 'invalid-request'],
    ['arguments that are not a list', { request: { args: {} } }, 'invalid-request'],
    ['broken tagged bytes', { request: { args: [{ $bytes: 'XYZ' }] } }, 'invalid-request'],
    [
      'an argument with a __proto__ key',
      { request: { args: [JSON.parse('{"__proto__": {"a": 1}}')] } },
      'invalid-request',
    ],
    [
      'a claim whose operators and threshold come through __proto__',
      { job: 'claim', method: 'prepareClaim', request: { args: [PROTO_CLAIM] } },
      'invalid-request',
    ],
    [
      'a receive this device did not start',
      {
        job: 'receive',
        jobRef: 'r-x',
        method: 'prepareLightningReceive',
        request: { args: [{ operatorRecipients: OPERATOR_RECIPIENTS, threshold: 2 }] },
      },
      'policy',
    ],
  ])('refuses %s without signing', async (_label, change, code) => {
    const { api, signers, poll, outcomes } = await start();
    const request = signRequest(change as Partial<WalletSparkSignRequest>);
    await poll.respond([request]);
    expect(api.sparkRefuseSignRequest).toHaveBeenCalledWith(request.id, { code }, 'tok');
    expect(api.sparkAnswerSignRequest).not.toHaveBeenCalled();
    expect(signingCalls(signers)).toEqual([]);
    expect(Object.values(signers.breezSigner).every((mock) => mock.mock.calls.length === 0)).toBe(true);
    expect(outcomes[0]).toMatchObject({ outcome: 'refused', code });
  });

  it.each([
    [
      'the signer fails',
      (signers: ReturnType<typeof fakeSigners>) => signers.sparkSigner.signFrost.mockRejectedValue(new Error('x')),
    ],
    [
      'the result cannot be encoded',
      (signers: ReturnType<typeof fakeSigners>) => signers.sparkSigner.signFrost.mockResolvedValue(new Date(0)),
    ],
  ])('refuses as invalid-request when %s', async (_label, prepare) => {
    const { api, signers, poll } = await start();
    prepare(signers);
    // The claim that brought the leaf: the device signs FROST jobs only for leaves of a request it answered.
    await poll.respond([signRequest({ job: 'claim', method: 'prepareClaim', request: seenLeafRequest('leaf') })]);
    api.sparkAnswerSignRequest.mockClear();
    // The hash of the refund that pays the wallet's own key of that leaf: the one the device computed for the claim.
    const jobs = [refundJob('claim', 'leaf')];
    const request = signRequest({ job: 'claim', method: 'signFrost', request: { args: [jobs] } });
    await poll.respond([request]);
    expect(signers.sparkSigner.signFrost).toHaveBeenCalledWith(jobs);
    expect(api.sparkRefuseSignRequest).toHaveBeenCalledWith(request.id, { code: 'invalid-request' }, 'tok');
    expect(api.sparkAnswerSignRequest).not.toHaveBeenCalled();
  });

  it('skips an expired request', async () => {
    const { api, signers, poll } = await start();
    await poll.respond([signRequest({ expiresAt: new Date(NOW).toISOString() })]);
    expect(api.sparkAnswerSignRequest).not.toHaveBeenCalled();
    expect(api.sparkRefuseSignRequest).not.toHaveBeenCalled();
    expect(signingCalls(signers)).toEqual([]);
    expect(poll.waiting).toBe(1);
  });

  it('ignores an answer the server no longer takes and goes on', async () => {
    const { api, poll, session } = await start();
    api.sparkAnswerSignRequest.mockRejectedValueOnce(apiError('SparkRequestExpired', 410));
    api.sparkRefuseSignRequest.mockRejectedValueOnce(apiError('SparkRequestClosed'));
    await poll.respond([signRequest(), signRequest({ method: 'signMessage' })]);
    expect(session.sessionState.status).toBe('running');
    expect(api.sparkSignRequests).toHaveBeenCalledTimes(2);
  });

  it('backs off after an error and announces the session again, without reopening the signer', async () => {
    const { api, loader, poll, session } = await start();
    api.sparkAnswerSignRequest.mockRejectedValueOnce(apiError('Internal', 500));
    await poll.respond([signRequest()]);
    expect(session.sessionState).toEqual({ status: 'retrying', attempt: 1 });
    await jest.advanceTimersByTimeAsync(1_999);
    expect(api.sparkStartSession).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await flush();
    expect(api.sparkStartSession).toHaveBeenCalledTimes(2);
    expect(loader.load).toHaveBeenCalledTimes(1);
    expect(session.sessionState).toEqual({ status: 'running', attempt: 0 });
  });

  it('announces an ended session again at once, and backs off if that does not help', async () => {
    const { api, poll, session } = await start();
    await poll.fail(apiError('SparkSessionRequired'));
    expect(api.sparkStartSession).toHaveBeenCalledTimes(2);
    expect(session.sessionState.status).toBe('running');
    await poll.fail(apiError('SparkSessionRequired'));
    expect(session.sessionState).toEqual({ status: 'retrying', attempt: 2 });
  });

  it('retries a failed SDK load with backoff', async () => {
    const { loader, session, states } = await start({}, false);
    loader.load.mockRejectedValueOnce(new SparkSdkUnavailableError('TypeError'));
    await session.connect(katKeys());
    await flush();
    expect(session.sessionState).toEqual({ status: 'retrying', attempt: 1 });
    await jest.advanceTimersByTimeAsync(2_000);
    await flush();
    expect(session.sessionState).toEqual({ status: 'running', attempt: 0 });
    expect(states.map((state) => state.status)).toEqual(['starting', 'retrying', 'running']);
  });

  it.each([
    ['WalletFamilyDisabled', 403, 'family-disabled'],
    ['SparkIdentityMismatch', 409, 'identity-mismatch'],
    ['SparkAddressMissing', 409, 'address-missing'],
    ['SessionInvalid', 401, 'unauthorized'],
    ['SessionRequired', 401, 'unauthorized'],
  ])('stops for good when wallet-api answers %s', async (code, status, error) => {
    const { api, signers, session, env } = await start({}, false);
    api.sparkStartSession.mockRejectedValue(apiError(code, status));
    await session.connect(katKeys());
    await flush();
    expect(session.sessionState).toEqual({ status: 'stopped', attempt: 0, error });
    expect(signers.free).toHaveBeenCalled();
    expect(api.sparkSignRequests).not.toHaveBeenCalled();
    expect(api.sparkEndSession).not.toHaveBeenCalled();
    expect(env.listeners.size).toBe(0);
  });

  it('ends the open session when it stops during the poll', async () => {
    const { api, poll, session } = await start();
    await poll.fail(apiError('WalletFamilyDisabled', 403));
    expect(session.sessionState.error).toBe('family-disabled');
    expect(api.sparkEndSession).toHaveBeenCalledWith('tok');
  });

  it('stops when the SDK identity is not the wallet identity', async () => {
    const { api, loader, session } = await start({}, false);
    loader.load.mockResolvedValue(fakeModule(fakeSigners(OTHER_IDENTITY)));
    await session.connect(katKeys());
    await flush();
    expect(session.sessionState).toEqual({ status: 'stopped', attempt: 0, error: 'identity-mismatch' });
    expect(api.sparkStartSession).not.toHaveBeenCalled();
  });

  it('refuses with locked and stops when the key ring is wiped', async () => {
    const { api, signers, poll, session, keys, env } = await start();
    keys.wipe();
    const [first, second] = [signRequest(), signRequest()];
    await poll.respond([first, second]);
    expect(api.sparkRefuseSignRequest).toHaveBeenCalledWith(first.id, { code: 'locked' }, 'tok');
    expect(api.sparkRefuseSignRequest).toHaveBeenCalledWith(second.id, { code: 'locked' }, 'tok');
    expect(signingCalls(signers)).toEqual([]);
    expect(session.sessionState).toEqual({ status: 'stopped', attempt: 0, error: 'locked' });
    expect(api.sparkEndSession).toHaveBeenCalled();
    expect(signers.free).toHaveBeenCalled();
    expect(env.listeners.size).toBe(0);
  });

  it('does not start with a wiped key ring', async () => {
    const { loader, session } = await start({}, false);
    const keys = katKeys();
    keys.wipe();
    await session.connect(keys);
    await flush();
    expect(session.sessionState.error).toBe('locked');
    expect(loader.load).not.toHaveBeenCalled();
  });

  it('does not start while the page is hidden and starts once it is visible', async () => {
    const { api, loader, session, env } = await start({}, false);
    env.set({ visible: false });
    await session.connect(katKeys());
    await flush();
    expect(session.sessionState.status).toBe('paused');
    expect(loader.load).not.toHaveBeenCalled();
    expect(api.sparkStartSession).not.toHaveBeenCalled();

    env.set({ visible: true });
    await flush();
    expect(session.sessionState.status).toBe('running');
  });

  it('pauses after the running poll, frees the signer and resumes with a new session', async () => {
    const { api, loader, signers, poll, session, env } = await start();
    env.set({ online: false });
    expect(session.sessionState.status).toBe('running');
    await poll.respond([]);
    expect(session.sessionState.status).toBe('paused');
    expect(api.sparkEndSession).toHaveBeenCalledTimes(1);
    expect(signers.free).toHaveBeenCalled();

    env.set({ online: true });
    await flush();
    expect(session.sessionState.status).toBe('running');
    expect(loader.load).toHaveBeenCalledTimes(2);
    expect(api.sparkStartSession).toHaveBeenCalledTimes(2);
  });

  it('does not answer a request whose signature arrives after a disconnect', async () => {
    const { api, signers, poll, session } = await start();
    const pending = deferred<unknown>();
    signers.sparkSigner.signFrost.mockReturnValue(pending.promise);
    await poll.respond([signRequest({ job: 'claim', method: 'prepareClaim', request: seenLeafRequest('leaf') })]);
    api.sparkAnswerSignRequest.mockClear();
    await poll.respond([
      signRequest({
        job: 'claim',
        method: 'signFrost',
        request: { args: [[refundJob('claim', 'leaf')]] },
      }),
    ]);
    await session.disconnect();
    pending.resolve({ bytes: [1] });
    await flush();
    expect(api.sparkAnswerSignRequest).not.toHaveBeenCalled();
    expect(api.sparkRefuseSignRequest).not.toHaveBeenCalled();
    expect(session.sessionState).toEqual({ status: 'idle', attempt: 0 });
  });
});

describe('SparkDeviceSession: connect and disconnect', () => {
  it('ends the session, frees the signer and ignores the poll that answers later', async () => {
    const { api, signers, poll, session, env } = await start();
    api.sparkEndSession.mockRejectedValue(apiError('Offline', 0)); // best effort: a failure changes nothing
    await session.disconnect();
    expect(api.sparkEndSession).toHaveBeenCalledWith('tok');
    expect(signers.free).toHaveBeenCalled();
    expect(session.sessionState).toEqual({ status: 'idle', attempt: 0 });
    expect(env.listeners.size).toBe(0);
    await poll.respond([signRequest()]);
    expect(api.sparkAnswerSignRequest).not.toHaveBeenCalled();
    expect(session.sessionState.status).toBe('idle');
  });

  it('ignores a poll error after a disconnect', async () => {
    const { poll, session, states } = await start();
    await session.disconnect();
    await poll.fail(apiError('Internal', 500));
    expect(states.at(-1)).toEqual({ status: 'idle', attempt: 0 });
  });

  it('closes a signer that opens after a disconnect', async () => {
    const { api, loader, signers, session } = await start({}, false);
    const load = deferred<ReturnType<typeof fakeModule>>();
    loader.load.mockReturnValue(load.promise);
    await session.connect(katKeys());
    await session.disconnect();
    load.resolve(fakeModule(signers));
    await flush();
    expect(signers.free).toHaveBeenCalled();
    expect(api.sparkStartSession).not.toHaveBeenCalled();
  });

  it('ends a session announced during a disconnect', async () => {
    const { api, session } = await start({}, false);
    const announced = deferred<unknown>();
    api.sparkStartSession.mockReturnValue(announced.promise);
    api.sparkEndSession.mockRejectedValue(apiError('Offline', 0)); // best effort: a failure changes nothing
    await session.connect(katKeys());
    await flush();
    await session.disconnect();
    expect(api.sparkEndSession).not.toHaveBeenCalled();
    announced.resolve({});
    await flush();
    expect(api.sparkEndSession).toHaveBeenCalledTimes(1);
    expect(api.sparkSignRequests).not.toHaveBeenCalled();
  });

  it('stays idle when a disconnect comes while pausing', async () => {
    const { api, poll, session, env } = await start();
    const ended = deferred<undefined>();
    api.sparkEndSession.mockReturnValue(ended.promise);
    env.set({ visible: false });
    await poll.respond([]);
    await session.disconnect();
    ended.resolve(undefined);
    await flush();
    expect(session.sessionState).toEqual({ status: 'idle', attempt: 0 });
  });

  it('stays idle when a disconnect comes while stopping', async () => {
    const { api, poll, session } = await start();
    const ended = deferred<undefined>();
    api.sparkEndSession.mockReturnValue(ended.promise);
    await poll.fail(apiError('WalletFamilyDisabled', 403));
    await session.disconnect();
    ended.resolve(undefined);
    await flush();
    expect(session.sessionState).toEqual({ status: 'idle', attempt: 0 });
  });

  it('handles no further request of a batch after a disconnect', async () => {
    const { api, poll, session } = await start();
    const answered = deferred<undefined>();
    api.sparkAnswerSignRequest.mockReturnValueOnce(answered.promise);
    await poll.respond([signRequest(), signRequest()]);
    await session.disconnect();
    answered.resolve(undefined);
    await flush();
    expect(api.sparkAnswerSignRequest).toHaveBeenCalledTimes(1);
  });

  it('lets the newest connect win', async () => {
    const { api, loader, poll, session } = await start();
    await session.connect(katKeys());
    await flush();
    expect(loader.load).toHaveBeenCalledTimes(2);
    await poll.respond([signRequest()]); // the first loop's poll: ignored
    expect(api.sparkAnswerSignRequest).not.toHaveBeenCalled();
    await poll.respond([signRequest()]); // the second loop's poll
    expect(api.sparkAnswerSignRequest).toHaveBeenCalledTimes(1);
  });

  it('runs with the browser environment and the clock by default', async () => {
    const api = fakeWalletApi();
    polls(api);
    const session = new SparkDeviceSession({
      paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED,
      enabled: true,
      api,
      loader: fakeLoader(),
      accountId: FAKE_ACCOUNT_ID,
    });
    await session.connect(katKeys());
    await flush();
    expect(session.sessionState.status).toBe('running');
    await session.disconnect();
  });

  it('removes a listener with the returned function', async () => {
    const { session } = await start({}, false);
    const listener = jest.fn();
    const off = session.on('state', listener);
    off();
    await session.connect(katKeys());
    await flush();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('SparkDeviceSession: helpers', () => {
  function receiveRow(id: string, status = 'ready') {
    return {
      id,
      method: 'bolt11',
      amountSats: 1000,
      description: null,
      status,
      // The invoice of the payment hash the device's own signer made for the receive.
      paymentRequest: status === 'ready' ? invoiceFor(FAKE_PAYMENT_HASH) : null,
      errorCode: null,
      createdAt: new Date(NOW).toISOString(),
      updatedAt: new Date(NOW).toISOString(),
    };
  }

  it('reads the wallet state and payments with the token', async () => {
    const { api, session } = await start({}, false);
    await session.state();
    expect(api.sparkState).toHaveBeenCalledWith('tok');
    await session.payments();
    expect(api.sparkPayments).toHaveBeenLastCalledWith({}, 'tok');
    await session.payments({ limit: 5 });
    expect(api.sparkPayments).toHaveBeenLastCalledWith({ limit: 5 }, 'tok');
  });

  it('refuses receive and send while the session is not running', async () => {
    const { session } = await start({}, false);
    for (const run of [
      () => session.receive({ method: 'bolt11', amountSats: 1 }),
      () => session.send({ destination: RECEIVER.address, amountSats: 1, maxTotalSats: 2 }, () => true),
    ]) {
      const error = await run().catch((caught: unknown) => caught);
      expect((error as WalletError).code).toBe('spark-session-not-running');
    }
  });

  it('creates a receive, waits until it is ready and signs only for it', async () => {
    const { api, signers, poll, session } = await start();
    api.sparkCreateReceive.mockResolvedValue(receiveRow('r-1', 'requested'));
    api.sparkReceive.mockResolvedValue(receiveRow('r-1'));
    const receiving = session.receive({ method: 'bolt11', amountSats: 1000 });
    await flush();
    expect(api.sparkCreateReceive).toHaveBeenCalledWith({ method: 'bolt11', amountSats: 1000 }, 'tok');
    await poll.respond([
      signRequest({
        job: 'receive',
        jobRef: 'r-1',
        method: 'prepareLightningReceive',
        request: { args: [{ operatorRecipients: OPERATOR_RECIPIENTS, threshold: 2 }] },
      }),
    ]);
    expect(signers.sparkSigner.prepareLightningReceive).toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(SPARK_REQUEST_POLL_MS);
    await expect(receiving).resolves.toMatchObject({ id: 'r-1', status: 'ready' });
    expect(api.sparkReceive).toHaveBeenCalledWith('r-1', 'tok');
  });

  it('holds back a request for a receive that is still being created, then signs it', async () => {
    const { api, signers, poll, session } = await start();
    const created = deferred<ReturnType<typeof receiveRow>>();
    api.sparkCreateReceive.mockReturnValue(created.promise);
    const receiving = session.receive({ method: 'bolt11', amountSats: 1000 });
    const request = signRequest({
      job: 'receive',
      jobRef: 'r-2',
      method: 'prepareLightningReceive',
      request: { args: [{ operatorRecipients: OPERATOR_RECIPIENTS, threshold: 2 }] },
    });
    await poll.respond([request]);
    expect(api.sparkRefuseSignRequest).not.toHaveBeenCalled();
    expect(poll.waiting).toBe(0); // waiting before the next poll
    await jest.advanceTimersByTimeAsync(SPARK_DEFER_MS);
    created.resolve(receiveRow('r-2', 'requested'));
    api.sparkReceive.mockResolvedValue(receiveRow('r-2'));
    await flush();
    await poll.respond([request]);
    expect(signers.sparkSigner.prepareLightningReceive).toHaveBeenCalledTimes(1);
    expect(api.sparkAnswerSignRequest).toHaveBeenCalledWith(request.id, expect.anything(), 'tok');
    await jest.advanceTimersByTimeAsync(SPARK_REQUEST_POLL_MS);
    await expect(receiving).resolves.toMatchObject({ id: 'r-2' });
  });

  it('reports a failed receive and a receive that is not ready in time', async () => {
    const { api, session } = await start();
    api.sparkCreateReceive.mockResolvedValueOnce(receiveRow('r-3', 'failed'));
    const failed = await session.receive({ method: 'bolt11' }).catch((caught: unknown) => caught);
    expect((failed as WalletError).code).toBe('spark-receive-failed');

    api.sparkCreateReceive.mockResolvedValueOnce(receiveRow('r-4', 'requested'));
    api.sparkReceive.mockResolvedValue(receiveRow('r-4', 'requested'));
    const late = session.receive({ method: 'bolt11' }, { timeoutMs: 1_500 }).catch((caught: unknown) => caught);
    await jest.advanceTimersByTimeAsync(3_000);
    expect(((await late) as WalletError).code).toBe('spark-timeout');
  });

  it(`remembers the newest ${SPARK_MAX_STARTED} receives only`, async () => {
    const { api, poll, session } = await start();
    // Receives that wait for their invoice: each is known from its creation on.
    api.sparkReceive.mockImplementation(async (id: string) => receiveRow(id, 'requested'));
    for (let i = 0; i <= SPARK_MAX_STARTED; i++) {
      api.sparkCreateReceive.mockResolvedValueOnce(receiveRow(`r-${i}`, 'requested'));
      void session.receive({ method: 'bolt11' }).catch(() => undefined);
      await flush();
    }
    const oldest = signRequest({
      job: 'receive',
      jobRef: 'r-0',
      method: 'prepareLightningReceive',
      request: { args: [{ operatorRecipients: OPERATOR_RECIPIENTS, threshold: 2 }] },
    });
    const newest = signRequest({
      job: 'receive',
      jobRef: `r-${SPARK_MAX_STARTED}`,
      method: 'prepareLightningReceive',
      request: { args: [{ operatorRecipients: OPERATOR_RECIPIENTS, threshold: 2 }] },
    });
    await poll.respond([oldest, newest]);
    expect(api.sparkRefuseSignRequest).toHaveBeenCalledWith(oldest.id, { code: 'policy' }, 'tok');
    expect(api.sparkAnswerSignRequest).toHaveBeenCalledWith(newest.id, expect.anything(), 'tok');
  });
});
