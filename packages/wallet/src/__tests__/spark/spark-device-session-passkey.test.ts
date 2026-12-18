/**
 * "Passkey before every payment" in `SparkDeviceSession.send` (owner decision E6):
 *
 * - everything asynchronous of the passkey (the account's setting, the challenge for this send) runs before the
 *   confirm step is offered, and the confirming click opens the prompt itself: the prompt has been asked for when
 *   `approval.approve()` returns, with no `await` and no microtask in between;
 * - the device signs only after the authenticator answered, and every signature of a package has its own assertion,
 *   so a renewed package is confirmed again with a fresh challenge;
 * - a signature wallet-api refuses with 403 `PaymentConfirmationRequired` is discarded and the send refused: the app
 *   starts the payment again, with the confirmation first;
 * - the option `paymentConfirmation` is required.
 */
import type { WalletPaymentApproval, WalletPaymentConfirmation, WalletSparkSend } from '@dfx.swiss/core';
import type { WalletSparkSignRequest } from '@dfx.swiss/core';
import { ApiException } from '@dfx.swiss/core';
import fixture from '../fixtures/derivation-v1.json';
import {
  PasskeyDeclinedError,
  PAYMENT_CHALLENGE_REFRESH_MS,
  PAYMENT_CONFIRMATION_DISABLED,
  PaymentConfirmationRestartError,
} from '../../session/payment-confirmation';
import type { PaymentPasskey, PreparedPasskeyConfirmation } from '../../session/payment-confirmation';
import {
  SPARK_REQUEST_POLL_MS,
  SparkDeviceSession,
  SparkDeviceSessionOptions,
  SparkPreparedSend,
  SparkSendDecision,
  SparkSendProgress,
  SparkSendResult,
} from '../../spark/device/spark-device-session';
import { SPARK_SSP_IDENTITY_PUBLIC_KEY } from '../../spark/device/spark-ssp';
import { hexToBytes } from '../../util/bytes';
import { WalletError } from '../../util/errors';
import {
  apiError,
  FAKE_ACCOUNT_ID,
  fakeLoader,
  fakeModule,
  fakeSigners,
  fakeWalletApi,
  katKeys,
  OPERATOR_RECIPIENTS,
  withSignContext,
} from './fake-signers';
import { typedSends } from './typed-sends';

// These tests send to a destination the user typed (typed-sends.ts).
typedSends();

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

function sendRow(status: string, change: Partial<WalletSparkSend> = {}, transferId = 't'): WalletSparkSend {
  const ready = status === 'prepared';
  const pkg = {
    type: 'transfer',
    prepareTransfer: {
      transferId,
      receiverPublicKey: RECEIVER_KEY,
      leaves: [],
      operatorRecipients: OPERATOR_RECIPIENTS,
      threshold: 2,
    },
    amountSat: 1000,
    feeSat: 0,
    target: { type: 'spark', address: RECEIVER.address },
  };
  return withSignContext({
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
    feeSat: ready ? 0 : null,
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
  });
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
    request: {
      args: [{ transferId: 'u', receiverPublicKey: SSP, operatorRecipients: OPERATOR_RECIPIENTS, threshold: 2 }],
    },
    createdAt: new Date(Date.now()).toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}

/**
 * A running session with a fake passkey: `setting` is the account's setting; every challenge the passkey prepares
 * gets a prompt of its own (`prompts`), which answers the assertion `challenge-<n>` unless `promptFails`.
 */
async function start(
  setting: boolean,
  change: { promptFails?: unknown; options?: Partial<SparkDeviceSessionOptions> } = {},
) {
  const api = fakeWalletApi();
  const signers = fakeSigners();
  const waiting: ((value: { requests: WalletSparkSignRequest[] }) => void)[] = [];
  api.sparkSignRequests.mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
  const prompts: jest.Mock[] = [];
  const passkey = {
    required: jest.fn(async () => setting),
    prepare: jest.fn(async (): Promise<PreparedPasskeyConfirmation> => {
      const number = prompts.length + 1;
      const prompt = jest.fn(
        (): Promise<WalletPaymentConfirmation> =>
          'promptFails' in change
            ? Promise.reject(change.promptFails)
            : Promise.resolve(assertion(`challenge-${number}`)),
      );
      prompts.push(prompt);
      return { expiresAt: Date.now() + 300_000, confirm: prompt };
    }),
  };
  const session = new SparkDeviceSession({
    enabled: true,
    api,
    loader: fakeLoader(fakeModule(signers)),
    environment: { visible: () => true, online: () => true, subscribe: () => () => undefined },
    token: 'tok',
    accountId: FAKE_ACCOUNT_ID,
    paymentConfirmation: passkey as PaymentPasskey,
    ...change.options,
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
  return { api, signers, passkey, prompts, session, signRequests };
}

type Context = Awaited<ReturnType<typeof start>>;
type Decide = (
  prepared: SparkPreparedSend,
  approval: WalletPaymentApproval,
  call: number,
) => SparkSendDecision | Promise<SparkSendDecision>;

/** The confirming click as an app writes it: `approve()` in the handler, then yes. */
const CLICK: Decide = (_prepared, approval) => {
  approval.approve();
  return true;
};

function send(context: Context, decide: Decide = CLICK, request = REQUEST) {
  const shown: SparkPreparedSend[] = [];
  const approvals: WalletPaymentApproval[] = [];
  const progress: SparkSendProgress[] = [];
  const confirm = jest.fn((prepared: SparkPreparedSend, approval: WalletPaymentApproval) => {
    shown.push(prepared);
    approvals.push(approval);
    return decide(prepared, approval, shown.length);
  });
  const outcome = context.session.send(request, confirm, { onProgress: (step) => progress.push(step) }).then(
    (result): { result?: SparkSendResult; error?: unknown } => ({ result }),
    (error: unknown) => ({ error }),
  );
  return { shown, approvals, progress, confirm, outcome };
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}

/** The bodies of the signature posts, in order. */
function posts(api: Context['api']): { signature: unknown; confirmation?: WalletPaymentConfirmation }[] {
  return api.sparkSignSend.mock.calls.map((call) => call[1] as { signature: unknown });
}

function order(...mocks: jest.Mock[]): number[] {
  return mocks.map((mock) => mock.mock.invocationCallOrder[0]);
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('SparkDeviceSession.send: the passkey prompt starts in the confirming click', () => {
  it('has opened the prompt when approve() returns: no await and no microtask between click and prompt', async () => {
    const context = await start(true);
    let before = -1;
    let after = -1;

    const { outcome } = send(context, (_prepared, approval) => {
      // This function is the click handler. Everything asynchronous is done: the challenge is fetched.
      expect(context.passkey.prepare).toHaveBeenCalledTimes(1);
      before = context.prompts[0].mock.calls.length;
      approval.approve();
      // Read on the very next line, in the same tick.
      after = context.prompts[0].mock.calls.length;
      return true;
    });

    expect((await outcome).result?.outcome).toBe('published');
    expect(before).toBe(0);
    expect(after).toBe(1);
  });

  it('reads the setting and fetches the challenge of this send before the confirm step, and signs after the prompt', async () => {
    const context = await start(true);
    const { api, signers, passkey, prompts } = context;

    const { confirm, approvals, progress, outcome } = send(context);
    expect((await outcome).result?.outcome).toBe('published');

    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(passkey.prepare.mock.calls).toEqual([['spark', 's-1']]);
    expect(approvals[0].passkeyRequired).toBe(true);
    const steps = order(
      api.sparkCreateSend,
      passkey.required,
      passkey.prepare,
      confirm,
      prompts[0],
      signers.sparkSigner.prepareTransfer,
      api.sparkSignSend,
    );
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(posts(api)).toEqual([{ signature: expect.anything(), confirmation: assertion('challenge-1') }]);
    expect(progress.map((step) => step.stage)).toEqual([
      'creating',
      'preparing',
      'confirming',
      'verifying',
      'signing',
      'following',
    ]);
  });

  it('does not sign while the passkey prompt is open', async () => {
    const context = await start(true);
    let answer!: (confirmation: WalletPaymentConfirmation) => void;
    context.passkey.prepare.mockResolvedValue({
      expiresAt: Date.now() + 300_000,
      confirm: () => new Promise<WalletPaymentConfirmation>((resolve) => (answer = resolve)),
    });

    const { progress, outcome } = send(context);
    await flush();
    expect(progress.map((step) => step.stage)).toEqual(['creating', 'preparing', 'confirming', 'verifying']);
    expect(context.signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    expect(context.api.sparkSignSend).not.toHaveBeenCalled();

    answer(assertion('late'));
    expect((await outcome).result?.outcome).toBe('published');
    expect(context.signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);
  });

  it('asks nothing while the setting is off, and reads it again for the next payment', async () => {
    const context = await start(false);

    const first = send(context);
    expect((await first.outcome).result?.outcome).toBe('published');
    expect(first.approvals[0].passkeyRequired).toBe(false);
    expect(context.passkey.prepare).not.toHaveBeenCalled();
    expect(posts(context.api)).toEqual([{ signature: expect.anything() }]);
    expect(first.progress.map((step) => step.stage)).not.toContain('verifying');

    // A yes without approve() is enough while no passkey is asked.
    const next = { ...REQUEST, clientRequestId: '0b9d0b1c-6c1f-4d6e-9d1e-0c5c7b6a5f03' };
    expect((await send(context, () => true, next).outcome).result?.outcome).toBe('published');
    expect(context.passkey.required).toHaveBeenCalledTimes(2);
  });

  it('refuses a yes that did not start the prompt in the click: nothing is signed and the send is closed', async () => {
    const context = await start(true);

    const { outcome } = send(context, () => true);

    expect(codeOf((await outcome).error)).toBe('passkey-not-started');
    expect(context.prompts[0]).not.toHaveBeenCalled();
    expect(context.signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    expect(context.api.sparkSignSend).not.toHaveBeenCalled();
    expect(context.api.sparkRefuseSend).toHaveBeenCalledWith('s-1', { code: 'invalid-request' }, 'tok');
  });
});

describe('SparkDeviceSession.send: nothing is signed without the passkey', () => {
  it('leaves the send unsigned and refuses it as declined when the prompt gives no assertion', async () => {
    const declined = new PasskeyDeclinedError(new Error('NotAllowedError'));
    const context = await start(true, { promptFails: declined });

    const { outcome } = send(context);

    expect((await outcome).error).toBe(declined);
    expect(context.signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    expect(context.api.sparkSignSend).not.toHaveBeenCalled();
    expect(context.api.sparkRefuseSend).toHaveBeenCalledWith('s-1', { code: 'user-declined' }, 'tok');
    // Nothing more is signed for that send.
    const swap = swapRequest();
    await context.signRequests([swap]);
    expect(context.api.sparkRefuseSignRequest).toHaveBeenCalledWith(swap.id, { code: 'policy' }, 'tok');
  });

  it('opens no prompt when the user declines the payment', async () => {
    const context = await start(true);

    const { outcome } = send(context, () => false);

    expect(codeOf((await outcome).error)).toBe('spark-send-declined');
    expect(context.prompts[0]).not.toHaveBeenCalled();
    expect(context.api.sparkRefuseSend).toHaveBeenCalledWith('s-1', { code: 'user-declined' }, 'tok');
  });

  it.each([
    ['the setting cannot be read', 'required'],
    ['the challenge cannot be fetched', 'prepare'],
  ] as const)('goes no further when %s: nothing is confirmed or signed', async (_label, step) => {
    const context = await start(true);
    const down = apiError('ChallengeLockBusy', 503);
    context.passkey[step].mockRejectedValue(down);

    const { confirm, outcome } = send(context);

    expect((await outcome).error).toBe(down);
    expect(confirm).not.toHaveBeenCalled();
    expect(context.signers.sparkSigner.prepareTransfer).not.toHaveBeenCalled();
    expect(context.api.sparkRefuseSend).toHaveBeenCalledWith('s-1', { code: 'invalid-request' }, 'tok');
  });
});

describe('SparkDeviceSession.send: every signature has its own assertion, started by its own click', () => {
  it('confirms a renewed package again with a fresh challenge, although its sats are the same', async () => {
    const context = await start(true);
    const { api, passkey, prompts } = context;
    // The first signature arrives too late: wallet-api answers that the package ran out on the way.
    api.sparkSignSend.mockRejectedValueOnce(apiError('SparkRequestExpired', 410));
    api.sparkRenewSend.mockResolvedValue(sendRow('prepared', {}, 't2'));

    const { confirm, shown, outcome } = send(context);

    expect((await outcome).result?.outcome).toBe('published');
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(shown.map((prepared) => [prepared.amountSat, prepared.feeSat, prepared.renewals])).toEqual([
      [1000, 0, 0],
      [1000, 0, 1],
    ]);
    expect(passkey.required).toHaveBeenCalledTimes(1);
    expect(passkey.prepare).toHaveBeenCalledTimes(2);
    expect(prompts.map((prompt) => prompt.mock.calls.length)).toEqual([1, 1]);
    expect(posts(api).map((post) => post.confirmation?.challengeId)).toEqual(['challenge-1', 'challenge-2']);
  });

  it('gets a fresh challenge for the package the user asked to renew, and never opens the old one', async () => {
    const context = await start(true);
    context.api.sparkRenewSend.mockResolvedValue(sendRow('prepared', {}, 't2'));

    const { outcome } = send(context, (prepared, approval, call) =>
      call === 1 ? 'renew' : CLICK(prepared, approval, call),
    );

    expect((await outcome).result?.outcome).toBe('published');
    expect(context.passkey.prepare).toHaveBeenCalledTimes(2);
    expect(context.prompts.map((prompt) => prompt.mock.calls.length)).toEqual([0, 1]);
    expect(posts(context.api).map((post) => post.confirmation?.challengeId)).toEqual(['challenge-2']);
  });

  it('asks again for a package renewed after its signature ran out on the way, also while the setting is off', async () => {
    const context = await start(false);
    context.api.sparkSignSend.mockRejectedValueOnce(apiError('SparkRequestExpired', 410));
    context.api.sparkRenewSend.mockResolvedValue(sendRow('prepared', {}, 't2'));

    const { confirm, outcome } = send(context);

    // One signed package per confirmation: the yes went into the first signature, with the same sats or not.
    expect((await outcome).result?.outcome).toBe('published');
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it(`fetches a new challenge every ${PAYMENT_CHALLENGE_REFRESH_MS / 1000} s while the user decides, and opens the newest`, async () => {
    const context = await start(true);
    const longLived = { expiresAt: new Date(NOW + 3_600_000).toISOString() };
    context.api.sparkCreateSend.mockResolvedValue(sendRow('prepared', longLived));
    let click!: () => void;

    const { outcome } = send(
      context,
      (_prepared, approval) =>
        new Promise<SparkSendDecision>((resolve) => {
          click = () => {
            approval.approve();
            resolve(true);
          };
        }),
    );
    await flush();
    expect(context.passkey.prepare).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS);
    expect(context.passkey.prepare).toHaveBeenCalledTimes(2);

    click();
    expect((await outcome).result?.outcome).toBe('published');
    expect(context.prompts.map((prompt) => prompt.mock.calls.length)).toEqual([0, 1]);
    expect(posts(context.api)[0].confirmation?.challengeId).toBe('challenge-2');
    await jest.advanceTimersByTimeAsync(PAYMENT_CHALLENGE_REFRESH_MS * 2);
    expect(context.passkey.prepare).toHaveBeenCalledTimes(2);
  });

  it('follows the send when the answer to the signature with the assertion is lost', async () => {
    const context = await start(true);
    context.api.sparkSignSend.mockRejectedValue(apiError('NetworkError', 0));
    context.api.sparkSend.mockResolvedValue(sendRow('published'));

    const { outcome } = send(context);
    await tick(2);

    expect((await outcome).result?.outcome).toBe('published');
    expect(context.api.sparkSignSend).toHaveBeenCalledTimes(1);
    expect(context.prompts).toHaveLength(1);
  });
});

describe('SparkDeviceSession.send: a signature wallet-api refuses for want of the passkey is discarded', () => {
  it('never asks after the signature: it refuses the send and tells the app to start anew', async () => {
    // The setting was off when the send was confirmed, and is on when its signature arrives.
    const context = await start(false);
    const refusal = confirmationRequired();
    context.api.sparkSignSend.mockRejectedValue(refusal);

    const { confirm, outcome } = send(context);
    const { error } = await outcome;

    expect(error).toBeInstanceOf(PaymentConfirmationRestartError);
    expect(error).toMatchObject({ code: 'payment-confirmation-restart', cause: refusal });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(context.api.sparkSignSend).toHaveBeenCalledTimes(1);
    // No prompt and no challenge after the signature.
    expect(context.passkey.prepare).not.toHaveBeenCalled();
    expect(context.prompts).toEqual([]);
    // The send is closed and never renewed; the device signs nothing more for it.
    expect(context.api.sparkRefuseSend.mock.calls).toEqual([['s-1', { code: 'invalid-request' }, 'tok']]);
    expect(context.api.sparkRenewSend).not.toHaveBeenCalled();
    const swap = swapRequest();
    await context.signRequests([swap]);
    expect(context.api.sparkRefuseSignRequest).toHaveBeenCalledWith(swap.id, { code: 'policy' }, 'tok');
  });

  it('discards the signature as well when its assertion did not count, and never loops', async () => {
    const context = await start(true);
    context.api.sparkSignSend.mockRejectedValue(confirmationRequired());

    const { confirm, outcome } = send(context);

    expect((await outcome).error).toBeInstanceOf(PaymentConfirmationRestartError);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(context.prompts).toHaveLength(1);
    expect(context.api.sparkSignSend).toHaveBeenCalledTimes(1);
    expect(context.api.sparkRefuseSend).toHaveBeenCalledTimes(1);
  });

  it('starts again with the confirmation first: the next send asks the passkey before it signs', async () => {
    const context = await start(false);
    context.api.sparkSignSend.mockRejectedValueOnce(confirmationRequired());
    expect((await send(context).outcome).error).toBeInstanceOf(PaymentConfirmationRestartError);

    // The app starts the payment again as a new intent; the setting is on now.
    context.passkey.required.mockResolvedValue(true);
    context.api.sparkCreateSend.mockResolvedValue(sendRow('prepared', { id: 's-2' }));
    const again = send(context, CLICK, { ...REQUEST, clientRequestId: '0b9d0b1c-6c1f-4d6e-9d1e-0c5c7b6a5f02' });

    expect((await again.outcome).result?.outcome).toBe('published');
    expect(context.passkey.prepare.mock.calls).toEqual([['spark', 's-2']]);
    const steps = order(context.passkey.prepare, again.confirm, context.prompts[0]);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(posts(context.api)[1].confirmation?.challengeId).toBe('challenge-1');
  });

  it('says the same with the feature switched off in the app', async () => {
    const context = await start(false, { options: { paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED } });
    context.api.sparkSignSend.mockRejectedValue(confirmationRequired());

    const { approvals, outcome } = send(context);

    expect((await outcome).error).toBeInstanceOf(PaymentConfirmationRestartError);
    expect(approvals[0].passkeyRequired).toBe(false);
    expect(context.api.sparkRefuseSend).toHaveBeenCalledTimes(1);
  });
});

describe('SparkDeviceSession: paymentConfirmation is required', () => {
  it.each([
    ['none', {}],
    ['undefined', { paymentConfirmation: undefined }],
    ['an object that is no payment confirmation', { paymentConfirmation: { required: async () => false } }],
  ])('refuses to be built with %s', (_label, options) => {
    const build = () =>
      new SparkDeviceSession({
        enabled: true,
        api: fakeWalletApi(),
        ...options,
      } as unknown as SparkDeviceSessionOptions);
    expect(build).toThrow(WalletError);
    expect(build).toThrow(/paymentConfirmation/);
  });

  it('takes the explicit disabled instance: nothing is read and nothing asked', async () => {
    const context = await start(false, { options: { paymentConfirmation: PAYMENT_CONFIRMATION_DISABLED } });

    const { approvals, outcome } = send(context);

    expect((await outcome).result?.outcome).toBe('published');
    expect(approvals[0].passkeyRequired).toBe(false);
    expect(posts(context.api)).toEqual([{ signature: expect.anything() }]);
  });
});
