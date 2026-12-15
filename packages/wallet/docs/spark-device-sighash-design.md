# Spark device signer: device-built refund sighashes (design note)

Status: DRAFT, skeleton. Sections are filled in as the evidence is collected.

Scope: `packages/wallet/src/spark/device/` and the sign-request protocol of the sync service
(Breez SDK Spark 0.28.3 in server mode with a proxy signer).

Goal (binding): the device signs nothing that can move funds for a payment the user did not confirm,
and money goes only to the confirmed receiver. The sync service is not trusted.

## Summary and verdict

To be written.

## A. Inventory of signer calls per flow

References: `sdk:` is breez/spark-sdk at tag 0.28.3 (a2732768), paths below `crates/spark/src/`;
`so:` is buildonspark/spark at 467d3893, paths below `spark/so/handler/`; `d.ts` is
`nodejs/breez_sdk_spark_wasm.d.ts` of `@breeztech/breez-sdk-spark` 0.28.3.

Transactions (all version 3, one input, built by `sdk:utils/transactions.rs:70-106`):

| Transaction | Input | Output 0 | Variants |
| --- | --- | --- | --- |
| node tx | parent node tx output | P2TR of the leaf's verifying key (user key + operator key) | cpfp, direct |
| refund tx | `node_tx.txid:0` (direct: `direct_tx.txid:0`) | P2TR key path of the receiving key, value = node value (`transactions.rs:241-296`) | cpfp (plus P2A anchor), direct and direct-from-cpfp (value minus 955 sat, `:29-31,496`) |
| HTLC refund tx | as refund tx | P2TR of an unspendable internal key with two leaves: `SHA256 <H> EQUALVERIFY <receiver> CHECKSIG` and `<2160> CSV DROP <sender identity> CHECKSIG` (`utils/htlc_transactions.rs:238-310`) | same three |
| fee-ladder rung | anchorless cpfp refund output 0 | same script as that refund, value minus fee (`utils/fee_ladder.rs:79-101`) | one per fee |

Every sighash is `taproot_key_spend_signature_hash(input 0, Prevouts::All, SIGHASH_DEFAULT)` with the parent
output as prevout (`sdk:bitcoin/service.rs:68-84`).

What the calls sign (`sdk:signer/spark_signer_adapter.rs`):

- `signFrost(jobs)`: per job a FROST round-2 share over `job.sighash` (32 bytes, taken from the request) with
  the leaf key derived from `derivation.leafId`, bound to `verifyingKey`, the operator commitments and an
  optional adaptor key (`:316-331`; `d.ts:1073-1080`). The job carries no transaction.
- `signLeafRefundSpend(leafId, sighash)`: a plain BIP340 signature with the leaf key alone over 32 request
  bytes (`:292-300`). Used only for fee-ladder rungs (`sdk:services/transfer.rs:1126-1153`).
- `prepareTransfer`: derives the old leaf key itself and generates the new one; takes transfer id, receiver
  key, leaf ids, operator recipients and threshold from the request. Returns per-operator ECIES packages of
  the key tweak shares (old minus new), the new key encrypted to `receiverPublicKey`, an identity ECDSA
  signature over `leafId || transferId || cipher` per leaf, and the identity ECDSA signature over
  `tag || transferId || packages` (`:333-446`). No amount, invoice or payment hash.
- `prepareClaim`: new key is always the device's own derivation of the leaf id; incoming key ciphertext,
  operator recipients and threshold come from the request; returns the encrypted tweak shares (`:448-511`).
- `prepareLightningReceive`: generates the preimage, returns its hash and operator-encrypted shares
  (`:513-553`). `signMessage`: identity ECDSA over request bytes (claim payload, `transfer.rs:919-925`).

Calls per flow, in order:

1. Spark-address send (`sdk:services/transfer.rs:225-262, 440-518`): `prepareTransfer(receiver)`; one
   `signFrost` batch with three jobs per leaf (cpfp, direct, direct-from-cpfp) over plain refunds paying the
   receiver's identity key (`sdk:utils/refund.rs:98-113`).
2. Lightning send (`sdk:services/lightning.rs:594-660`): `prepareTransfer(SSP)`; one `signFrost` batch, three
   jobs per leaf over HTLC refunds with the invoice's payment hash, hash-lock key = SSP, sequence-lock key =
   own identity (`refund.rs:82-96`). The invoice string goes to the operators in a separate, unsigned field.
3. Leaf swap, when no exact leaves exist (`sdk:services/swap.rs:79-300`): `prepareTransfer(SSP)`; `signFrost`
   over plain refunds to the SSP, cpfp job with an adaptor key that the SDK process generates (`swap.rs`
   submit path), direct jobs without. The SSP's return transfer is then claimed as in 4.
4. Claim, for Spark-address receive, Lightning receive and swap return (`transfer.rs:832-1120`):
   `prepareClaim`; `signLeafRefundSpend` per ladder rung when the fee ladder is on; `signFrost`, three jobs
   per leaf over refunds paying the device's own leaf key (`transfer.rs:971-976`); `signMessage(claim
   payload)`. Lightning receive starts earlier with `prepareLightningReceive` (`lightning.rs:486-493`).
5. Renewal (`sdk:services/timelock_manager.rs:351-860`): `signFrost` only. Jobs over new node txs (output =
   the same verifying-key script) and new refunds paying the key the leaf is held under (`:158-166`).

## B. Can the device reconstruct each sighash?

To be written.

## C. Hooks in the 0.28.3 external signer interface

To be written.

## D. Proposed rule set

To be written.

## E. What remains unverifiable, and who must collude

To be written.

## F. Feasibility, effort, risks, interim rule

To be written.

## G. Test plan

To be written.
