/**
 * "Passkey before every payment" on a screen (owner decision E6): the passkey prompt must start in the user's click,
 * so `confirmSend()` and `setPasskeyBeforePayment()` are synchronous up to the prompt, and everything asynchronous
 * (the challenge of a change of the setting) is fetched before, when the setting is shown. The option
 * `paymentConfirmation` is required; an app whose feature is off passes `WALLET_PAYMENT_CONFIRMATION_DISABLED`.
 */
import {
  SPARK_WALLET_CHANGE_REFRESH_MARGIN_MS,
  SparkWalletStore,
  WALLET_PAYMENT_CONFIRMATION_DISABLED,
  type SparkWalletContextProviderProps,
  type SparkWalletPaymentConfirmation,
  type SparkWalletPreparedSend,
  type SparkWalletSendDecision,
  type SparkWalletSendOptions,
  type SparkWalletSendRequest,
  type SparkWalletSendResult,
  type SparkWalletSendStage,
  type SparkWalletSession,
  type SparkWalletStoreOptions,
  type UseSparkWalletOptions,
  type WalletPaymentApproval,
  type WalletPaymentConfirmationChange,
  type WalletPaymentConfirmationControl,
  type WalletSparkSend,
} from '../index';

const REQUEST: SparkWalletSendRequest = { destination: 'spark1example', amountSats: 1000, maxTotalSats: 1005 };
const REQUEST_ID = '0b9d0b1c-6c1f-4d6e-9d1e-0c5c7b6a5f01';
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const LIFETIME_MS = 300_000;

function fakeSession() {
  return {
    sessionState: { status: 'running', attempt: 0 },
    on: jest.fn(() => () => undefined),
    state: jest.fn(async () => ({
      session: null,
      wallet: { status: 'idle', errorCode: null, balanceSats: 1, syncedAt: null },
    })),
    payments: jest.fn(async () => ({ payments: [] })),
    receive: jest.fn(),
    send: jest.fn(),
    readSend: jest.fn(),
    followSend: jest.fn(),
    renewSend: jest.fn(),
    sends: jest.fn(async () => ({ sends: [] as unknown[] })),
    declineSend: jest.fn(),
    followReceive: jest.fn(),
  };
}

/**
 * The control of the setting: `stored` is the value wallet-api holds; every prepared change has a `change` of its
 * own (`changes`), which stands for the synchronous start of the passkey prompt.
 */
function fakeControl(stored = false) {
  const changes: jest.Mock[] = [];
  const control = {
    setting: jest.fn(async (): Promise<boolean> => stored),
    prepareChange: jest.fn(async (): Promise<WalletPaymentConfirmationChange> => {
      const change = jest.fn(async (value: boolean): Promise<boolean> => value);
      changes.push(change);
      return { expiresAt: Date.now() + LIFETIME_MS, change };
    }),
  };
  return { control, changes };
}

function setup(control: WalletPaymentConfirmationControl, withSession = true) {
  const session = fakeSession();
  const store = new SparkWalletStore({
    ...(withSession ? { session: session as unknown as SparkWalletSession } : {}),
    checkDestination: jest.fn(),
    refreshMs: 0,
    paymentConfirmation: control,
  });
  const seen: SparkWalletPaymentConfirmation[] = [];
  store.subscribe(() => {
    const now = store.getSnapshot().paymentConfirmation;
    if (seen[seen.length - 1] !== now) seen.push(now);
  });
  return { store, session, seen };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function declined(): Error {
  return Object.assign(new Error('The passkey prompt gave no assertion'), { code: 'passkey-declined' });
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('SparkWalletStore: the setting "passkey before every payment"', () => {
  it('reads the setting when it starts, also without a Spark session, and then fetches the challenge of a change', async () => {
    const { control } = fakeControl(true);
    const { store, seen } = setup(control, false);
    expect(store.getSnapshot().paymentConfirmation).toEqual({
      status: 'loading',
      passkeyBeforePayment: null,
      changeReady: false,
    });

    store.start();
    await flush();

    expect(control.setting).toHaveBeenCalledTimes(1);
    expect(control.prepareChange).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([
      { status: 'loading', passkeyBeforePayment: null, changeReady: false },
      { status: 'ready', passkeyBeforePayment: true, changeReady: false },
      { status: 'ready', passkeyBeforePayment: true, changeReady: true },
    ]);
    store.dispose();
  });

  it('is unavailable with the feature switched off in the app: nothing is read and the actions do nothing', async () => {
    const { store, seen } = setup(WALLET_PAYMENT_CONFIRMATION_DISABLED);
    store.start();
    await store.loadPaymentConfirmation();
    await store.setPasskeyBeforePayment(true);

    expect(store.getSnapshot().paymentConfirmation).toEqual({
      status: 'unavailable',
      passkeyBeforePayment: null,
      changeReady: false,
    });
    expect(seen).toHaveLength(1);
    store.dispose();
  });

  it('has started the passkey prompt when setPasskeyBeforePayment() returns: the click is synchronous up to it', async () => {
    const { control, changes } = fakeControl(false);
    const { store, seen } = setup(control);
    store.start();
    await flush();
    seen.length = 0;
    let stored!: (value: boolean) => void;
    changes[0].mockReturnValueOnce(new Promise((resolve) => (stored = resolve)));

    // The click handler: one synchronous call.
    const changing = store.setPasskeyBeforePayment(true);
    // The very next line, in the same tick: the prepared change (the prompt) has been asked.
    expect(changes[0]).toHaveBeenCalledWith(true);
    // Nothing was fetched between the click and the prompt.
    expect(control.prepareChange).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().paymentConfirmation).toEqual({
      status: 'changing',
      passkeyBeforePayment: false,
      changeReady: false,
    });

    stored(true);
    await changing;
    await flush();
    // A challenge is used once: the next one is fetched for the next click.
    expect(control.prepareChange).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([
      { status: 'changing', passkeyBeforePayment: false, changeReady: false },
      { status: 'ready', passkeyBeforePayment: true, changeReady: false },
      { status: 'ready', passkeyBeforePayment: true, changeReady: true },
    ]);

    await store.setPasskeyBeforePayment(false);
    expect(changes[1]).toHaveBeenCalledWith(false);
    expect(store.getSnapshot().paymentConfirmation.passkeyBeforePayment).toBe(false);
    store.dispose();
  });

  it('asks nothing when no challenge is fetched yet: it fails with passkey-challenge-not-ready and fetches one', async () => {
    const { control, changes } = fakeControl(true);
    let arrive!: (change: WalletPaymentConfirmationChange) => void;
    control.prepareChange.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
    const { store } = setup(control);
    store.start();
    await flush();
    expect(store.getSnapshot().paymentConfirmation.changeReady).toBe(false);

    await store.setPasskeyBeforePayment(false);

    expect(store.getSnapshot().paymentConfirmation).toMatchObject({
      status: 'failed',
      passkeyBeforePayment: true,
      changeReady: false,
      code: 'passkey-challenge-not-ready',
    });
    // The challenge that was on its way is dropped; the one fetched for the next click counts.
    const dropped = jest.fn(async (value: boolean) => value);
    arrive({ expiresAt: NOW + LIFETIME_MS, change: dropped });
    await flush();
    expect(control.prepareChange).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().paymentConfirmation.changeReady).toBe(true);
    await store.setPasskeyBeforePayment(false);
    expect(dropped).not.toHaveBeenCalled();
    expect(changes[0]).toHaveBeenCalledWith(false);
    store.dispose();
  });

  it('names why the challenge could not be fetched, and fetches it with the next read', async () => {
    const { control } = fakeControl(true);
    control.prepareChange.mockRejectedValueOnce(Object.assign(new Error('limit'), { code: 'ChallengeRateLimited' }));
    const { store } = setup(control);
    store.start();
    await flush();
    expect(store.getSnapshot().paymentConfirmation).toEqual({
      status: 'ready',
      passkeyBeforePayment: true,
      changeReady: false,
      changeErrorCode: 'ChallengeRateLimited',
    });

    await store.loadPaymentConfirmation();
    await flush();
    expect(store.getSnapshot().paymentConfirmation).toEqual({
      status: 'ready',
      passkeyBeforePayment: true,
      changeReady: true,
    });
    store.dispose();
  });

  it(`fetches the challenge again ${SPARK_WALLET_CHANGE_REFRESH_MARGIN_MS / 1000} s before it runs out, and uses the newest`, async () => {
    const { control, changes } = fakeControl(false);
    const { store } = setup(control);
    store.start();
    await flush();
    expect(control.prepareChange).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(LIFETIME_MS - SPARK_WALLET_CHANGE_REFRESH_MARGIN_MS - 1);
    expect(control.prepareChange).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await flush();
    expect(control.prepareChange).toHaveBeenCalledTimes(2);

    await store.setPasskeyBeforePayment(true);
    expect(changes[0]).not.toHaveBeenCalled();
    expect(changes[1]).toHaveBeenCalledWith(true);
    store.dispose();
  });

  it('asks nothing with a challenge that has run out', async () => {
    const { control, changes } = fakeControl(false);
    // A control whose challenge is already past its time when the click comes.
    control.prepareChange.mockImplementationOnce(async () => {
      const change = jest.fn(async (value: boolean) => value);
      changes.push(change);
      return { expiresAt: NOW, change };
    });
    const { store } = setup(control);
    store.start();
    await flush();

    await store.setPasskeyBeforePayment(true);

    expect(changes[0]).not.toHaveBeenCalled();
    expect(store.getSnapshot().paymentConfirmation).toMatchObject({
      status: 'failed',
      code: 'passkey-challenge-not-ready',
    });
    store.dispose();
  });

  it('keeps the value and names the code when the passkey prompt gives no assertion', async () => {
    const { control, changes } = fakeControl(true);
    const { store } = setup(control);
    store.start();
    await flush();
    changes[0].mockRejectedValueOnce(declined());

    await store.setPasskeyBeforePayment(false);
    await flush();

    expect(store.getSnapshot().paymentConfirmation).toEqual({
      status: 'failed',
      passkeyBeforePayment: true,
      changeReady: true,
      code: 'passkey-declined',
    });
    expect(control.prepareChange).toHaveBeenCalledTimes(2);
    store.dispose();
  });

  it('keeps the value known before and names the code when a read fails', async () => {
    const { control } = fakeControl(true);
    const { store } = setup(control);
    store.start();
    await flush();
    control.setting.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'NetworkError' }));

    await store.loadPaymentConfirmation();

    expect(store.getSnapshot().paymentConfirmation).toEqual({
      status: 'failed',
      passkeyBeforePayment: true,
      changeReady: true,
      code: 'NetworkError',
    });
    store.dispose();
  });

  it('starts no second change and no read while the passkey is being asked', async () => {
    const { control, changes } = fakeControl(false);
    const { store } = setup(control);
    store.start();
    await flush();
    let stored!: (value: boolean) => void;
    changes[0].mockReturnValueOnce(new Promise((resolve) => (stored = resolve)));

    const changing = store.setPasskeyBeforePayment(true);
    await store.setPasskeyBeforePayment(false);
    await store.loadPaymentConfirmation();
    expect(changes[0]).toHaveBeenCalledTimes(1);
    expect(control.setting).toHaveBeenCalledTimes(1);

    stored(true);
    await changing;
    expect(store.getSnapshot().paymentConfirmation.passkeyBeforePayment).toBe(true);
    store.dispose();
  });

  it('does not let a read that was on its way overwrite a change', async () => {
    const { control } = fakeControl(false);
    const { store } = setup(control);
    store.start();
    await flush();
    let read!: (value: boolean) => void;
    control.setting.mockReturnValueOnce(new Promise((resolve) => (read = resolve)));

    const loading = store.loadPaymentConfirmation();
    await store.setPasskeyBeforePayment(true);
    read(false);
    await loading;

    expect(store.getSnapshot().paymentConfirmation).toMatchObject({ status: 'ready', passkeyBeforePayment: true });
    store.dispose();
  });

  it('reads, fetches and changes nothing before it started or after it was disposed', async () => {
    const { control, changes } = fakeControl(false);
    const { store } = setup(control);
    await store.loadPaymentConfirmation();
    await store.setPasskeyBeforePayment(true);
    expect(control.setting).not.toHaveBeenCalled();

    store.start();
    await flush();
    let arrive!: (change: WalletPaymentConfirmationChange) => void;
    control.prepareChange.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
    await jest.advanceTimersByTimeAsync(LIFETIME_MS - SPARK_WALLET_CHANGE_REFRESH_MARGIN_MS);
    store.dispose();
    // A challenge that arrives for a screen that is gone is dropped, and none is fetched for it any more.
    arrive({ expiresAt: NOW + 2 * LIFETIME_MS, change: jest.fn() });
    await jest.advanceTimersByTimeAsync(LIFETIME_MS * 3);
    await store.setPasskeyBeforePayment(true);

    expect(control.prepareChange).toHaveBeenCalledTimes(2);
    expect(changes[0]).not.toHaveBeenCalled();
    expect(control.setting).toHaveBeenCalledTimes(1);
  });

  it('fetches no further challenge when the screen is gone before a change has ended', async () => {
    const { control, changes } = fakeControl(false);
    const { store } = setup(control);
    store.start();
    await flush();
    let stored!: (value: boolean) => void;
    changes[0].mockReturnValueOnce(new Promise((resolve) => (stored = resolve)));

    const changing = store.setPasskeyBeforePayment(true);
    store.dispose();
    stored(true);
    await changing;
    await flush();

    expect(control.prepareChange).toHaveBeenCalledTimes(1);
  });
});

describe('SparkWalletStore: the passkey of a send', () => {
  type Confirm = (
    prepared: SparkWalletPreparedSend,
    approval: WalletPaymentApproval,
  ) => SparkWalletSendDecision | Promise<SparkWalletSendDecision>;

  const PREPARED = { id: 's-1', clientRequestId: REQUEST_ID, amountSat: 1000, feeSat: 5 } as SparkWalletPreparedSend;

  function drivenSend(session: ReturnType<typeof fakeSession>) {
    let confirm!: Confirm;
    let options!: SparkWalletSendOptions;
    let finish!: (result: SparkWalletSendResult) => void;
    let fail!: (error: unknown) => void;
    session.send.mockImplementation((_request: unknown, ask: Confirm, given: SparkWalletSendOptions) => {
      confirm = ask;
      options = given;
      return new Promise<SparkWalletSendResult>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
    });
    return {
      progress: (stage: SparkWalletSendStage) =>
        options.onProgress?.({ stage, clientRequestId: REQUEST_ID, sendId: 's-1' }),
      /** The session offers the confirm step, with the approval of this send. */
      ask: (approval: WalletPaymentApproval) => Promise.resolve(confirm(PREPARED, approval)),
      finish: (result: SparkWalletSendResult) => finish(result),
      fail: (error: unknown) => fail(error),
    };
  }

  async function confirming(passkeyRequired: boolean) {
    const context = setup(WALLET_PAYMENT_CONFIRMATION_DISABLED);
    context.store.start();
    await flush();
    const driven = drivenSend(context.session);
    void context.store.send(REQUEST);
    const approval = { passkeyRequired, approve: jest.fn() };
    const decision = driven.ask(approval);
    return { ...context, driven, approval, decision };
  }

  it('shows whether the confirming click opens the passkey prompt', async () => {
    const on = await confirming(true);
    expect(on.store.getSnapshot().sending).toEqual({
      stage: 'confirming',
      request: REQUEST,
      clientRequestId: REQUEST_ID,
      sendId: 's-1',
      prepared: PREPARED,
      passkeyRequired: true,
    });
    on.store.dispose();

    const off = await confirming(false);
    expect(off.store.getSnapshot().sending).toMatchObject({ stage: 'confirming', passkeyRequired: false });
    off.store.dispose();
  });

  it('has started the passkey prompt when confirmSend() returns, before the yes reaches the session', async () => {
    const { store, approval, decision } = await confirming(true);
    let answered = false;
    void decision.then(() => (answered = true));

    // The click handler: one synchronous call.
    store.confirmSend();
    // The very next line, in the same tick: the approval (the prompt) has been asked, the yes not delivered yet.
    expect(approval.approve).toHaveBeenCalledTimes(1);
    expect(answered).toBe(false);

    await expect(decision).resolves.toBe(true);
    // A second click finds nothing to confirm and opens no second prompt.
    store.confirmSend();
    expect(approval.approve).toHaveBeenCalledTimes(1);
    store.dispose();
  });

  it('opens no prompt when the user declines or asks for a current package', async () => {
    const declining = await confirming(true);
    declining.store.declineSend();
    await expect(declining.decision).resolves.toBe(false);
    expect(declining.approval.approve).not.toHaveBeenCalled();
    declining.store.dispose();

    const renewing = await confirming(true);
    renewing.store.renewSend();
    await expect(renewing.decision).resolves.toBe('renew');
    renewing.store.confirmSend();
    expect(renewing.approval.approve).not.toHaveBeenCalled();
    renewing.store.dispose();
  });

  it('shows verifying between confirming and signing while the passkey is asked', async () => {
    const { store, session } = setup(WALLET_PAYMENT_CONFIRMATION_DISABLED);
    store.start();
    await flush();
    const driven = drivenSend(session);
    const sending = store.send(REQUEST);

    driven.progress('verifying');
    expect(store.getSnapshot().sending).toEqual({
      stage: 'verifying',
      request: REQUEST,
      clientRequestId: REQUEST_ID,
      sendId: 's-1',
    });
    // A send that asks the passkey is on its way: no second one starts and it cannot be reset.
    await store.send(REQUEST);
    store.resetSend();
    expect(session.send).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().sending.stage).toBe('verifying');

    driven.progress('signing');
    expect(store.getSnapshot().sending.stage).toBe('signing');
    driven.finish({
      send: { id: 's-1', status: 'published' } as WalletSparkSend,
      outcome: 'published',
      final: true,
      mayPayAgain: false,
    });
    await sending;
    expect(store.getSnapshot().sending.stage).toBe('done');
    store.dispose();
  });

  it.each([
    // The prompt gave nothing: the same payment intent is repeated, with its request id.
    ['passkey-declined', REQUEST, { ...REQUEST, clientRequestId: REQUEST_ID }],
    // The send was closed for want of the passkey: the payment starts again as a new intent, without the old id.
    ['payment-confirmation-restart', REQUEST, REQUEST],
    ['payment-confirmation-restart', { ...REQUEST, clientRequestId: REQUEST_ID }, REQUEST],
  ])('ends failed with %s, and retrySend() starts the payment again', async (code, request, repeated) => {
    const { store, session } = setup(WALLET_PAYMENT_CONFIRMATION_DISABLED);
    store.start();
    await flush();
    const driven = drivenSend(session);
    const sending = store.send(request);
    driven.progress('verifying');
    driven.fail(Object.assign(declined(), { code }));
    await sending;

    expect(store.getSnapshot().sending).toEqual({
      stage: 'failed',
      request,
      clientRequestId: REQUEST_ID,
      sendId: 's-1',
      code,
    });

    void store.retrySend();
    expect(session.send).toHaveBeenLastCalledWith(repeated, expect.any(Function), expect.any(Object));
    store.dispose();
  });
});

describe('paymentConfirmation is a required option (checked by the compiler: this file is type-checked)', () => {
  it('is a type error to leave it out of the store, the hook and the provider', () => {
    const checkDestination = jest.fn();
    // @ts-expect-error paymentConfirmation is required
    const store: SparkWalletStoreOptions = { checkDestination };
    // @ts-expect-error paymentConfirmation is required
    const hook: UseSparkWalletOptions = { sessionToken: 't' };
    // @ts-expect-error paymentConfirmation is required
    const provider: SparkWalletContextProviderProps = { session: undefined };
    // @ts-expect-error a control without prepareChange is not one
    const partial: UseSparkWalletOptions = { paymentConfirmation: { setting: async () => false } };

    // The two ways to give it.
    const off: UseSparkWalletOptions = { paymentConfirmation: WALLET_PAYMENT_CONFIRMATION_DISABLED };
    const on: SparkWalletStoreOptions = { checkDestination, paymentConfirmation: fakeControl().control };
    expect([store, hook, provider, partial, off, on]).toHaveLength(6);
  });

  it('counts the explicit disabled instance as switched off: it reads nothing and prepares nothing', async () => {
    expect(WALLET_PAYMENT_CONFIRMATION_DISABLED.disabled).toBe(true);
    await expect(WALLET_PAYMENT_CONFIRMATION_DISABLED.setting()).resolves.toBe(false);
    await expect(WALLET_PAYMENT_CONFIRMATION_DISABLED.prepareChange()).rejects.toMatchObject({
      code: 'payment-confirmation-disabled',
    });
  });
});
