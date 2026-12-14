import {
  sparkSendSizeError,
  sparkStateSizeError,
  WALLET_SPARK_SEND_SIZE_ERROR_CODES,
  WALLET_SPARK_STATE_SIZE_ERROR_CODES,
  type WalletSparkRefusalCode,
  type WalletSparkRefusalRequest,
  type WalletSparkSendSizeErrorCode,
  type WalletSparkStateSizeErrorCode,
} from '../index';

/**
 * The codes of wallet-api for a signature that cannot be had because of its size (its branch
 * `fix/spark-sync-leaf-cap`): the device's refusal code after a 413, the error codes a send ends with, and the error
 * codes of the wallet state for a claim.
 */
describe('Spark size error codes', () => {
  it('has the refusal code a device answers a 413 SparkAnswerTooLarge with', () => {
    const code: WalletSparkRefusalCode = 'answer-too-large';
    const body: WalletSparkRefusalRequest = { code };
    expect(body).toEqual({ code: 'answer-too-large' });
  });

  it('names the two error codes of a send and the two of the wallet state', () => {
    const send: WalletSparkSendSizeErrorCode[] = ['leaf-limit', 'answer-too-large'];
    const state: WalletSparkStateSizeErrorCode[] = ['claim-leaf-limit', 'claim-answer-too-large'];
    expect([...WALLET_SPARK_SEND_SIZE_ERROR_CODES]).toEqual(send);
    expect([...WALLET_SPARK_STATE_SIZE_ERROR_CODES]).toEqual(state);
  });

  it.each([
    ['leaf-limit', 'leaf-limit'],
    ['answer-too-large', 'answer-too-large'],
    ['claim-leaf-limit', undefined],
    ['user-declined', undefined],
    ['', undefined],
    [null, undefined],
    [undefined, undefined],
  ])('reads the size error of a send with errorCode %p as %p', (errorCode, expected) => {
    expect(sparkSendSizeError({ errorCode })).toBe(expected);
  });

  it.each([
    ['claim-leaf-limit', 'claim-leaf-limit'],
    ['claim-answer-too-large', 'claim-answer-too-large'],
    ['leaf-limit', undefined],
    ['sync-failed', undefined],
    [null, undefined],
    [undefined, undefined],
  ])('reads the size error of a wallet state with errorCode %p as %p', (errorCode, expected) => {
    expect(sparkStateSizeError({ wallet: { errorCode } })).toBe(expected);
  });
});
