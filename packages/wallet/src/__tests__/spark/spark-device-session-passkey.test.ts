/**
 * "Passkey before every payment" in `SparkDeviceSession.send`: the setting is read from wallet-api for every payment,
 * the passkey is asked after the app's confirmation and before the device signs a package, every signature of a
 * package gets its own assertion, and a prompt that gives nothing leaves the send unsigned and refused.
 */
import type { WalletPaymentConfirmation, WalletSparkSend, WalletSparkSignRequest } from '@dfx.swiss/core';
import { ApiException } from '@dfx.swiss/core';
import fixture from '../fixtures/derivation-v1.json';
import { PasskeyDeclinedError } from '../../session/payment-confirmation';
import type { PaymentPasskey } from '../../session/payment-confirmation';
import {
  SPARK_REQUEST_POLL_MS,
  SparkDeviceSession,
  SparkPreparedSend,
  SparkSendDecision,
  SparkSendProgress,
  SparkSendResult,
} from '../../spark/device/spark-device-session';
import { SPARK_SSP_IDENTITY_PUBLIC_KEY } from '../../spark/device/spark-ssp';
import { hexToBytes } from '../../util/bytes';
import { apiError, FAKE_ACCOUNT_ID, fakeLoader, fakeModule, fakeSigners, fakeWalletApi, katKeys } from './fake-signers';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const RECEIVER = fixture.vectors[1].spark;
const RECEIVER_KEY = Array.from(hexToBytes(RECEIVER.identityPublicKey));
const SSP = Array.from(hexToBytes(SPARK_SSP_IDENTITY_PUBLIC_KEY));
const REQUEST = {
  destination: RECEIVER.address,
  amountSats: 1000,
  maxTotalSats: 1005,
  clientRequestId: '0b9d0b1c-6c1f-4d6e-9d1e-0c5c7b6a5f01',
};

function assertion(challengeId: string): WalletPaymentConfirmation {
  return {
    challengeId,
    response: { id: 'Y3JlZA', rawId: 'Y3JlZA', type: 'public-key', response: {}, clientExtensionResults: {} },
  };
}

function required(): ApiException {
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

function sendRow(status: string, change: Partial<WalletSparkSend> = {}, transferId = 't'): WalletSparkSend {
  const ready = status === 'prepared';
  const pkg = {
    type: 'transfer',
    prepareTransfer: { transferId, receiverPublicKey: RECEIVER_KEY, leaves: [], operatorRecipients: [], threshold: 2 },
    amountSat: 1000,
    feeSat: 5,
    target: { type: 'spark', address: RECEIVER.address },
  };
  return {
    id: 's-1',
    destination: RECEIVER.address,
    kind: 'sparkAddress',
    invoiceExpiresAt: null,
    amountSats: 1000,
    amountFiat: null,
    rate: null,
    clientRequestId: REQUEST.clientRequestId,
    status,
    package: ready ? pkg : null,
    amountSat: ready ? 1000 : null,
    feeSat: ready ? 5 : null,
    target: ready ? pkg.target : null,
    paymentId: null,
    errorCode: null,
    createdAt: new Date(NOW).toISOString(),
    preparedAt: null,
    signedAt: null,
    publishedAt: null,
    expiresAt: ready ? new Date(Date.now() + 60_000).toISOString() : null,
    updatedAt: new Date(NOW).toISOString(),
    ...change,
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await jest.advanceTimersByTimeAsync(0);
}

async function tick(steps = 1): Promise<void> {
  for (let i = 0; i < steps; i++) {
    await flush();
    await jest.advanceTimersByTimeAsync(SPARK_REQUEST_POLL_MS);
  }
  await flush();
}

let nextId = 0;

function swapRequest(): WalletSparkSignRequest {
  nextId++;
  return {
    id: `0193002d-0000-7000-8000-${String(nextId).padStart(12, '0')}`,
    job: 'send',
    jobRef: 's-1',
    signer: 'spark',
    method: 'prepareTransfer',
    request: { args: [{ transferId: 'u', receiverPublicKey: SSP }] },
    createdAt: new Date(Date.now()).toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}

async function start(setting: boolean | 'none' = true) {
  const api = fakeWalletApi();
  const signers = fakeSigners();
  const waiting: ((value: { requests: WalletSparkSignRequest[] }) => void)[] = [];
  api.sparkSignRequests.mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
  let challenges = 0;
  const passkey = {
    required: jest.fn(async () => setting === true),
    confirm: jest.fn(async (): Promise<WalletPaymentConfirmation> => assertion(`challenge-${++challenges}`)),
  };
  const session = new SparkDeviceSession({
    enabled: true,
    api,
    loader: fakeLoader(fakeModule(signers)),
    environment: { visible: () => true, online: () => true, subscribe: () => () => undefined },
    token: 'tok',
    accountId: FAKE_ACCOUNT_ID,
    ...(setting === 'none' ? {} : { paymentConfirmation: passkey as PaymentPasskey }),
  });
  await session.connect(katKeys());
  await flush();
  const signRequests = async (requests: WalletSparkSignRequest[]) => {
    await flush();
    (waiting.shift() as (value: { requests: WalletSparkSignRequest[] }) => void)({ requests });
    await flush();
  };
  api.sparkCreateSend.mockResolvedValue(sendRow('prepared'));
  api.sparkSignSend.mockResolvedValue(sendRow('published'));
  return { api, signers, passkey, session, signRequests };
}

type Context = Awaited<ReturnType<typeof start>>;

function send(
  context: Context,
  decide: (prepared: SparkPreparedSend, call: number) => SparkSendDecision | Promise<SparkSendDecision> = () => true,
) {
  const shown: SparkPreparedSend[] = [];
  const progress: SparkSendProgress[] = [];
  const confirm = jest.fn((prepared: SparkPreparedSend) => {
    shown.push(prepared);
    return decide(prepared, shown.length);
  });
  const outcome = context.session.send(REQUEST, confirm, { onProgress: (step) => progress.push(step) }).then(
    (result): { result?: SparkSendResult; error?: unknown } => ({ result }),
    (error: unknown) => ({ error }),
  );
  return { shown, progress, confirm, outcome };
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}

/** The bodies of the signature posts, in order. */
function posts(api: Context['api']): { signature: unknown; confirmation?: WalletPaymentConfirmation }[] {
  return api.sparkSignSend.mock.calls.map((call) => call[1] as { signature: unknown });
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('SparkDeviceSession.send with "passkey before every payment"', () => {
  it('asks the passkey after the confirmation and before the device signs, and posts the signature with the assertion', async () => {
    const context = await start(true);
    const { api, signers, passkey } = context;
    const { confirm, progress, outcome } = send(context);

    expect((await outcome).result?.outcome).toBe('published');
    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(passkey.confirm).toHaveBeenCalledWith('spark', 's-1');
    // setting -> app confirm -> passkey -> sign -> signature post
    const calls = [
      passkey.required.mock.invocationCallOrder[0],
      confirm.mock.invocationCallOrder[0],
      passkey.confirm.mock.invocationCallOrder[0],
      signers.sparkSigner.prepareTransfer.mock.invocationCallOrder[0],
      api.sparkSignSend.mock.invocationCallOrder[0],
    ];
    expect([...calls].sort((a, b) => a - b)).toEqual(calls);
    expect(posts(api)).toEqual([
      { signature: { type: 'transfer', signed: { bytes: [1, 2, 3] } }, confirmation: assertion('challenge-1') },
    ]);
    expect(progress.map((step) => step.stage)).toEqual([
      'creating',
      'preparing',
      'confirming',
      'verifying',
      'signing',
      'following',
    ]);
    expect(progress[3]).toEqual({ stage: 'verifying', clientRequestId: REQUEST.clientRequestId, sendId: 's-1' });
    expect(api.sparkRefuseSend).not.toHaveBeenCalled();
  });

  it('does not sign while the passkey prompt is open', async () => {
    const context = await start(true);
    const { api, signers, passkey } = context;
    let answer!: (confirmation: WalletPaymentConfirmation) => void;
    passkey.confirm.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { outcome } = send(context);
    await flush();

    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    expect(api.sparkSignSend).not.toHaveBeenCalled();

    answer(assertion('late'));
    expect((await outcome).result?.outcome).toBe('published');
    expect(signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
  });

  it('asks nothing while the setting is off, and reads it again for the next payment', async () => {
    const context = await start(false);
    const { api, passkey } = context;
    const first = send(context);

    expect((await first.outcome).result?.outcome).toBe('published');
    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(passkey.confirm).not.toHaveBeenCalled();
    expect(posts(api)[0]).toEqual({ signature: { type: 'transfer', signed: { bytes: [1, 2, 3] } } });
    expect(first.progress.map((step) => step.stage)).not.toContain('verifying');

    // Switched on from another device before the next payment: the fresh read sees it.
    passkey.required.mockResolvedValue(true);
    await send(context).outcome;
    expect(passkey.required).toHaveBeenCalledTimes(2);
    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(posts(api)[1].confirmation).toEqual(assertion('challenge-1'));
  });

  it('reads the setting before the user is asked, so only the challenge stands between the click and the prompt', async () => {
    const context = await start(true);
    const { passkey } = context;
    const { confirm, outcome } = send(context);

    await outcome;
    expect(passkey.required.mock.invocationCallOrder[0]).toBeLessThan(confirm.mock.invocationCallOrder[0]);
  });

  it('reads and asks nothing without the option, as before', async () => {
    const context = await start('none');
    const { api, passkey } = context;

    expect((await send(context).outcome).result?.outcome).toBe('published');
    expect(passkey.required).not.toHaveBeenCalled();
    expect(passkey.confirm).not.toHaveBeenCalled();
    expect(posts(api)[0]).not.toHaveProperty('confirmation');
  });

  it('leaves the send unsigned and refuses it as declined when the prompt gives no assertion', async () => {
    const context = await start(true);
    const { api, signers, passkey } = context;
    const declined = new PasskeyDeclinedError(new Error('cancelled'));
    passkey.confirm.mockRejectedValue(declined);

    const { error } = await send(context).outcome;

    expect(error).toBe(declined);
    expect(codeOf(error)).toBe('passkey-declined');
    expect(signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    expect(api.sparkSignSend).not.toHaveBeenCalled();
    expect(api.sparkRefuseSend).toHaveBeenCalledWith('s-1', { code: 'user-declined' }, 'tok');
    // Nothing more is signed for that send.
    const swap = swapRequest();
    await context.signRequests([swap]);
    expect(api.sparkRefuseSignRequest).toHaveBeenCalledWith(swap.id, { code: 'policy' }, 'tok');
  });

  it('does not ask the passkey when the user declines the payment', async () => {
    const context = await start(true);
    const { error } = await send(context, () => false).outcome;

    expect(codeOf(error)).toBe('spark-send-declined');
    expect(context.passkey.confirm).not.toHaveBeenCalled();
    expect(context.api.sparkRefuseSend).toHaveBeenCalledWith('s-1', { code: 'user-declined' }, 'tok');
  });

  it('goes no further when the setting cannot be read: nothing is confirmed or signed', async () => {
    const context = await start(true);
    const offline = apiError('Network error', 0);
    context.passkey.required.mockRejectedValue(offline);
    const { confirm, outcome } = send(context);

    expect((await outcome).error).toBe(offline);
    expect(confirm).not.toHaveBeenCalled();
    expect(context.signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    expect(context.api.sparkRefuseSend).toHaveBeenCalledWith('s-1', { code: 'invalid-request' }, 'tok');
  });

  it('asks the passkey again for a renewed package, although the user need not confirm the same sats again', async () => {
    const context = await start(true);
    const { api, signers, passkey } = context;
    // The first package runs out while the passkey prompt is open.
    passkey.confirm.mockImplementationOnce(async () => {
      jest.setSystemTime(Date.now() + 120_000);
      return assertion('for-the-package-that-ran-out');
    });
    api.sparkRenewSend.mockResolvedValue(sendRow('requested'));
    api.sparkSend.mockImplementation(async () => sendRow('prepared', {}, 't2'));
    const { shown, outcome } = send(context);
    await tick();

    expect((await outcome).result?.outcome).toBe('published');
    expect(shown).toHaveLength(1);
    expect(api.sparkRenewSend).toHaveBeenCalledTimes(1);
    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(passkey.confirm).toHaveBeenCalledTimes(2);
    // Only the new package is signed, and with the assertion that was given for it.
    expect(signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    expect(signers.sparkSigner.prepareTransfer).toHaveBeenCalledWith(expect.objectContaining({ transferId: 't2' }));
    expect(posts(api)).toHaveLength(1);
    expect(posts(api)[0].confirmation).toEqual(assertion('challenge-1'));
  });

  it('asks the passkey again when wallet-api answers that the package ran out on the way', async () => {
    const context = await start(true);
    const { api, signers, passkey } = context;
    api.sparkSignSend
      .mockRejectedValueOnce(apiError('SparkRequestExpired', 410))
      .mockResolvedValue(sendRow('published'));
    api.sparkRenewSend.mockResolvedValue(sendRow('requested'));
    api.sparkSend.mockImplementation(async () => sendRow('prepared', {}, 't2'));
    const { outcome } = send(context);
    await tick();

    expect((await outcome).result?.outcome).toBe('published');
    // wallet-api used the first assertion up with the refused signature: the new signature has its own.
    expect(passkey.confirm).toHaveBeenCalledTimes(2);
    expect(signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(2);
    expect(posts(api).map((body) => body.confirmation)).toEqual([assertion('challenge-1'), assertion('challenge-2')]);
  });

  it('runs the prompt once and posts the same signature again when the setting was switched on meanwhile', async () => {
    const context = await start(false);
    const { api, signers, passkey } = context;
    api.sparkSignSend.mockRejectedValueOnce(required()).mockResolvedValue(sendRow('published'));
    const { progress, outcome } = send(context);

    expect((await outcome).result?.outcome).toBe('published');
    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(passkey.confirm).toHaveBeenCalledWith('spark', 's-1');
    // Nothing new is signed: the same signature goes again, now with the assertion.
    expect(signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    const [first, second] = posts(api);
    expect(first).toEqual({ signature: { type: 'transfer', signed: { bytes: [1, 2, 3] } } });
    expect(second).toEqual({ signature: first.signature, confirmation: assertion('challenge-1') });
    expect(progress.map((step) => step.stage)).toEqual([
      'creating',
      'preparing',
      'confirming',
      'signing',
      'verifying',
      'following',
    ]);
  });

  it('never loops when wallet-api still asks for the passkey after the assertion, and closes the send', async () => {
    const context = await start(false);
    const { api, passkey } = context;
    const refusal = required();
    api.sparkSignSend.mockRejectedValue(refusal);

    const { error } = await send(context).outcome;

    expect(error).toBe(refusal);
    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(api.sparkSignSend).toHaveBeenCalledTimes(2);
    // wallet-api stored no signature: the send is unbound and refused.
    expect(api.sparkRefuseSend).toHaveBeenCalledWith('s-1', { code: 'invalid-request' }, 'tok');
    const swap = swapRequest();
    await context.signRequests([swap]);
    expect(api.sparkRefuseSignRequest).toHaveBeenCalledWith(swap.id, { code: 'policy' }, 'tok');
  });

  it('refuses the send as declined when the late prompt gives no assertion', async () => {
    const context = await start(false);
    const { api, passkey } = context;
    api.sparkSignSend.mockRejectedValue(required());
    passkey.confirm.mockRejectedValue(new PasskeyDeclinedError(new Error('cancelled')));

    const { error } = await send(context).outcome;

    expect(codeOf(error)).toBe('passkey-declined');
    expect(api.sparkSignSend).toHaveBeenCalledTimes(1);
    expect(api.sparkRefuseSend).toHaveBeenCalledWith('s-1', { code: 'user-declined' }, 'tok');
  });

  it('reports the refusal and closes the send when it was given no way to ask the passkey', async () => {
    const context = await start('none');
    const { api, signers } = context;
    const refusal = required();
    api.sparkSignSend.mockRejectedValue(refusal);

    const { error } = await send(context).outcome;

    expect(error).toBe(refusal);
    expect(codeOf(error)).toBe('PaymentConfirmationRequired');
    expect(api.sparkSignSend).toHaveBeenCalledTimes(1);
    expect(signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
    expect(api.sparkRefuseSend).toHaveBeenCalledWith('s-1', { code: 'invalid-request' }, 'tok');
  });

  it('renews with a fresh assertion when the package ran out after the late prompt', async () => {
    const context = await start(false);
    const { api, signers, passkey } = context;
    api.sparkSignSend
      .mockRejectedValueOnce(required())
      .mockRejectedValueOnce(apiError('SparkRequestExpired', 410))
      .mockResolvedValue(sendRow('published'));
    api.sparkRenewSend.mockResolvedValue(sendRow('requested'));
    api.sparkSend.mockImplementation(async () => sendRow('prepared', {}, 't2'));
    const { outcome } = send(context);
    await tick();

    expect((await outcome).result?.outcome).toBe('published');
    // Once after the refusal, once for the renewed package: the setting is known to be on by then.
    expect(passkey.confirm).toHaveBeenCalledTimes(2);
    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(2);
    expect(posts(api).map((body) => body.confirmation)).toEqual([
      undefined,
      assertion('challenge-1'),
      assertion('challenge-2'),
    ]);
  });

  it('follows the send when the answer to the signature with the assertion is lost', async () => {
    const context = await start(true);
    const { api, passkey } = context;
    api.sparkSignSend.mockRejectedValue(apiError('Network error', 0));
    api.sparkSend.mockResolvedValue(sendRow('published'));
    const { outcome } = send(context);
    await tick();

    expect((await outcome).result?.outcome).toBe('published');
    expect(passkey.confirm).toHaveBeenCalledTimes(1);
    expect(api.sparkSignSend).toHaveBeenCalledTimes(1);
    expect(api.sparkRenewSend).not.toHaveBeenCalled();
  });
});
