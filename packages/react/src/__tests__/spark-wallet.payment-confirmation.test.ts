import {
  SparkWalletStore,
  type SparkWalletPaymentConfirmation,
  type SparkWalletSendOptions,
  type SparkWalletSendRequest,
  type SparkWalletSendResult,
  type SparkWalletSendStage,
  type SparkWalletSession,
  type WalletPaymentConfirmationControl,
  type WalletSparkSend,
} from '../index';

const REQUEST: SparkWalletSendRequest = { destination: 'spark1example', amountSats: 1000, maxTotalSats: 1005 };
const REQUEST_ID = '0b9d0b1c-6c1f-4d6e-9d1e-0c5c7b6a5f01';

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

function fakeControl(stored = false) {
  return {
    setting: jest.fn(async (): Promise<boolean> => stored),
    change: jest.fn(async (value: boolean): Promise<boolean> => value),
  };
}

function setup(control?: WalletPaymentConfirmationControl, withSession = true) {
  const session = fakeSession();
  const store = new SparkWalletStore({
    ...(withSession ? { session: session as unknown as SparkWalletSession } : {}),
    checkDestination: jest.fn(),
    refreshMs: 0,
    ...(control ? { paymentConfirmation: control } : {}),
  });
  const seen: SparkWalletPaymentConfirmation[] = [];
  store.subscribe(() => {
    const now = store.getSnapshot().paymentConfirmation;
    if (seen[seen.length - 1] !== now) seen.push(now);
  });
  return { store, session, seen };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function declined(): Error {
  return Object.assign(new Error('The passkey prompt gave no assertion'), { code: 'passkey-declined' });
}

describe('SparkWalletStore: the setting "passkey before every payment"', () => {
  it('reads the setting when it starts, also without a Spark session', async () => {
    const control = fakeControl(true);
    const { store, seen } = setup(control, false);
    expect(store.getSnapshot().paymentConfirmation).toEqual({ status: 'loading', passkeyBeforePayment: null });

    store.start();
    await flush();

    expect(control.setting).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([
      { status: 'loading', passkeyBeforePayment: null },
      { status: 'ready', passkeyBeforePayment: true },
    ]);
    store.dispose();
  });

  it('is unavailable without a control: nothing is read and the actions do nothing', async () => {
    const { store, seen } = setup();
    store.start();
    await store.loadPaymentConfirmation();
    await store.setPasskeyBeforePayment(true);

    expect(store.getSnapshot().paymentConfirmation).toEqual({ status: 'unavailable', passkeyBeforePayment: null });
    expect(seen).toHaveLength(1);
    store.dispose();
  });

  it('switches the setting through the control and shows the stored value', async () => {
    const control = fakeControl(false);
    const { store, seen } = setup(control);
    store.start();
    await flush();
    seen.length = 0;

    let stored!: (value: boolean) => void;
    control.change.mockReturnValueOnce(new Promise((resolve) => (stored = resolve)));
    const changing = store.setPasskeyBeforePayment(true);
    // The control is called in the same turn as the click, so the passkey prompt stays inside its gesture.
    expect(control.change).toHaveBeenCalledWith(true);
    expect(store.getSnapshot().paymentConfirmation).toEqual({ status: 'changing', passkeyBeforePayment: false });

    stored(true);
    await changing;
    expect(store.getSnapshot().paymentConfirmation).toEqual({ status: 'ready', passkeyBeforePayment: true });

    await store.setPasskeyBeforePayment(false);
    expect(control.change).toHaveBeenLastCalledWith(false);
    expect(store.getSnapshot().paymentConfirmation).toEqual({ status: 'ready', passkeyBeforePayment: false });
    store.dispose();
  });

  it('keeps the value and names the code when the passkey prompt gives no assertion', async () => {
    const control = fakeControl(true);
    const { store } = setup(control);
    store.start();
    await flush();
    control.change.mockRejectedValue(declined());

    await store.setPasskeyBeforePayment(false);

    expect(store.getSnapshot().paymentConfirmation).toEqual({
      status: 'failed',
      passkeyBeforePayment: true,
      code: 'passkey-declined',
    });
    // The next attempt starts clean.
    control.change.mockResolvedValue(false);
    await store.setPasskeyBeforePayment(false);
    expect(store.getSnapshot().paymentConfirmation).toEqual({ status: 'ready', passkeyBeforePayment: false });
    store.dispose();
  });

  it('keeps the value known before and names the code when a read fails', async () => {
    const control = fakeControl(true);
    const { store } = setup(control);
    store.start();
    await flush();
    control.setting.mockRejectedValue({ code: 'SessionInvalid', userMessage: 'Sign in again.', retryable: false });

    await store.loadPaymentConfirmation();

    expect(store.getSnapshot().paymentConfirmation).toEqual({
      status: 'failed',
      passkeyBeforePayment: true,
      code: 'SessionInvalid',
      userMessage: 'Sign in again.',
      retryable: false,
    });
    store.dispose();
  });

  it('starts no second change and no read while the passkey is being asked', async () => {
    const control = fakeControl(false);
    const { store } = setup(control);
    store.start();
    await flush();
    let stored!: (value: boolean) => void;
    control.change.mockReturnValueOnce(new Promise((resolve) => (stored = resolve)));

    const changing = store.setPasskeyBeforePayment(true);
    await store.setPasskeyBeforePayment(false);
    await store.loadPaymentConfirmation();

    expect(control.change).toHaveBeenCalledTimes(1);
    expect(control.setting).toHaveBeenCalledTimes(1);
    stored(true);
    await changing;
    expect(store.getSnapshot().paymentConfirmation).toEqual({ status: 'ready', passkeyBeforePayment: true });
    store.dispose();
  });

  it('does not let a read that was on its way overwrite a change, and lets the newest read win', async () => {
    const control = fakeControl(false);
    const { store } = setup(control);
    let first!: (value: boolean) => void;
    control.setting.mockReturnValueOnce(new Promise((resolve) => (first = resolve)));
    store.start();

    await store.setPasskeyBeforePayment(true);
    first(false);
    await flush();
    expect(store.getSnapshot().paymentConfirmation).toEqual({ status: 'ready', passkeyBeforePayment: true });

    let slow!: (value: boolean) => void;
    control.setting.mockReturnValueOnce(new Promise((resolve) => (slow = resolve))).mockResolvedValue(false);
    const one = store.loadPaymentConfirmation();
    await store.loadPaymentConfirmation();
    slow(true);
    await one;
    expect(store.getSnapshot().paymentConfirmation).toEqual({ status: 'ready', passkeyBeforePayment: false });
    store.dispose();
  });

  it('reads and changes nothing before it started or after it was disposed', async () => {
    const control = fakeControl(false);
    const { store } = setup(control);
    await store.loadPaymentConfirmation();
    await store.setPasskeyBeforePayment(true);
    expect(control.setting).not.toHaveBeenCalled();
    expect(control.change).not.toHaveBeenCalled();

    store.start();
    await flush();
    store.dispose();
    await store.setPasskeyBeforePayment(true);
    expect(control.change).not.toHaveBeenCalled();
    expect(store.getSnapshot().paymentConfirmation).toEqual({ status: 'ready', passkeyBeforePayment: false });
  });
});

describe('SparkWalletStore: the passkey stage of a send', () => {
  function drivenSend(session: ReturnType<typeof fakeSession>) {
    let options!: SparkWalletSendOptions;
    let finish!: (result: SparkWalletSendResult) => void;
    let fail!: (error: unknown) => void;
    session.send.mockImplementation((_request: unknown, _confirm: unknown, given: SparkWalletSendOptions) => {
      options = given;
      return new Promise<SparkWalletSendResult>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
    });
    return {
      progress: (stage: SparkWalletSendStage) =>
        options.onProgress?.({ stage, clientRequestId: REQUEST_ID, sendId: 's-1' }),
      finish: (result: SparkWalletSendResult) => finish(result),
      fail: (error: unknown) => fail(error),
    };
  }

  it('shows verifying between confirming and signing while the passkey is asked', async () => {
    const { store, session } = setup();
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

  it('ends failed with passkey-declined when the prompt gave no assertion, and the send can be repeated', async () => {
    const { store, session } = setup();
    store.start();
    await flush();
    const driven = drivenSend(session);
    const sending = store.send(REQUEST);
    driven.progress('verifying');
    driven.fail(declined());
    await sending;

    expect(store.getSnapshot().sending).toEqual({
      stage: 'failed',
      request: REQUEST,
      clientRequestId: REQUEST_ID,
      sendId: 's-1',
      code: 'passkey-declined',
    });

    void store.retrySend();
    expect(session.send).toHaveBeenLastCalledWith(
      { ...REQUEST, clientRequestId: REQUEST_ID },
      expect.any(Function),
      expect.any(Object),
    );
    store.dispose();
  });
});
