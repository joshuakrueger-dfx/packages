# React

React logic for DFX.swiss

## Environment variables

Those environment variables can be customized or left undefined. Both of them have a fallback value, which points to the production system of DFX.swiss

- REACT_APP_API_URL: URL to DFX.swiss API
- REACT_APP_REF_URL: URL for users' referral code

## Spark wallet

`useSparkWallet(session, options?)` is the state of a Spark and Lightning wallet screen. `session` is the device's
Spark session, any object of the shape `SparkWalletSession` of `@dfx.swiss/core`; `SparkDeviceSession` of
`@dfx.swiss/wallet` is one. The app creates and connects it. This package does not depend on `@dfx.swiss/wallet` and
contains nothing of the Breez SDK (`src/__tests__/spark-wallet-independence.test.ts`).

```tsx
import { useSparkWallet, useWalletApi } from '@dfx.swiss/react';

const wallet = useSparkWallet(session, { sessionToken, blockchain: 'Bitcoin' });

wallet.session; // { status, attempt, stopReason? }
wallet.balance; // { sats, syncedAt, loadedAt, loading, errorCode?, walletStatus, walletErrorCode }
wallet.payments; // { items, loadedAt, loading, errorCode? }

await wallet.receive('bolt11', 1000, 'Coffee'); // wallet.receiving: pending -> ready { paymentRequest } | failed { code }

await wallet.checkDestination(scannedText); // wallet.destination: checking -> ready { destination } | failed { code }
if (wallet.destination.status === 'ready' && wallet.destination.destination.family === 'spark') {
  void wallet.send({ destination: wallet.destination.destination.normalized, amountFiat: { amount: '10.50', currency: 'chf' } });
}
// wallet.sending: checking -> preparing -> confirming { prepared } -> [verifying] -> signing -> following -> done { result } | failed { code }
wallet.confirmSend(); // or declineSend(), or renewSend() for a current package

// With the option `paymentConfirmation` (PaymentConfirmation of @dfx.swiss/wallet):
wallet.paymentConfirmation; // { status: loading | ready | changing | failed | unavailable, passkeyBeforePayment, code? }
void wallet.setPasskeyBeforePayment(true); // from the click on the switch: the passkey is asked
```

- **State:** `session`, `balance` (`syncedAt` is how fresh the sats are at wallet-api, `loadedAt` when this screen read
  them), `payments`, `receiving`, `destination`, `sending`. No action throws: a failure is a state with a `code` the
  app translates (a wallet-api code such as `DestinationUnsupported` or `PricesNotSynced`, or a device code such as
  `spark-send-mismatch` with `detail`), plus `userMessage` and `retryable` where wallet-api sends them.
- **Send:** while `sending.stage` is `confirming`, show `sending.prepared`: `amountSat`, `feeSat`, `totalSat`, and for an
  amount in fiat `amountFiat` and `rate`. `confirmSend()` lets the device sign exactly these sats. `send` needs no
  `maxTotalSats` (`send({ destination, amountSats })`, or only `destination` for an invoice with its own amount): the
  total is bound by this confirmation, so always show `feeSat` and `totalSat` here; nothing else limits the fee. With
  `maxTotalSats` a total above it fails with `spark-send-mismatch` (`detail` `total`) before `confirming`. `done` carries
  `result.outcome`: `published`, `failed`, `refused`, `expired`, `unknown` or `pending`. Only `result.mayPayAgain` allows
  a new payment; `unknown` and `pending` must not be paid again, follow them with `followSend(sendId)`.
- **Passkey before every payment:** an account setting at wallet-api, off by default. Give the hook (or the provider)
  the option `paymentConfirmation`: any object of the shape `WalletPaymentConfirmationControl` of `@dfx.swiss/core`,
  in practice the `PaymentConfirmation` of `@dfx.swiss/wallet` the app also gives its `SparkDeviceSession` and
  `BitcoinSend` (keep one object while the wallet is unlocked). `paymentConfirmation.passkeyBeforePayment` is the
  stored value, read when the screen starts and again with `loadPaymentConfirmation()`;
  `setPasskeyBeforePayment(value)` asks the passkey and stores it (`changing`, then `ready`, or `failed` with
  `passkey-declined` and the old value). Without the option the state is `unavailable`. The payments do not use this
  state: the session reads the setting itself for each payment. While it is on, a send shows the stage `verifying`
  (the passkey prompt) between `confirming` and `signing`; a prompt that gives no assertion ends `failed` with
  `passkey-declined`, nothing is signed, and `retrySend()` starts the same payment again. Browsers may show the
  prompt only shortly after a click: call `confirmSend()` and `setPasskeyBeforePayment()` directly in the click
  handler.
- **Same payment, never twice:** `retrySend()` repeats a failed send with the request id of the failed attempt. Keep
  `sending.clientRequestId` and `sending.sendId` if the payment must survive a reload: `send({ ...request,
  clientRequestId })` takes the same send up again, `followSend(sendId)` follows a signed one.
- **Stop reasons:** `session.stopReason` is `disabled`, `locked`, `identity-mismatch`, `address-missing`,
  `family-disabled`, `unauthorized`, or one of the identity proof: `account-missing` (the session was given no
  `accountId`), `identity-challenge-invalid`, `identity-proof-required`, `identity-proof-invalid`, `identity-in-use`
  (another account holds a live session on this Spark identity).
- **Unmount:** the hook stops following the session and refreshing, and declines a send that still waits for the user.
  It never disconnects the session.
- **Shared state:** `SparkWalletContextProvider` (props: `session` and the options) calls the hook once;
  `useSparkWalletContext()` reads it below. `SparkWalletStore` is the same state without React.
- **wallet-api calls:** `useWalletApi(sessionToken)` has `checkDestination(request)` (`POST wallet/destination`, switch
  `destinationCheck` of `getConfig().features`) and `renewSparkSend(id)`, and for the setting (switch
  `paymentConfirmation`) `getPaymentConfirmation()`, `beginPaymentConfirmationSetting()`,
  `setPaymentConfirmation(request)` and `beginPaymentConfirmation({ kind, paymentId })`; a screen normally needs none
  of the four, because `PaymentConfirmation` of `@dfx.swiss/wallet` makes these calls.
