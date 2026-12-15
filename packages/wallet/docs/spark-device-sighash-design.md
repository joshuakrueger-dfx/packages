# Spark device signer: device-built refund sighashes (design note)

Status: DRAFT for review. Nothing is built.

Scope: `packages/wallet/src/spark/device/` and the sign-request protocol of the sync service
(Breez SDK Spark 0.28.3 in server mode with a proxy signer).

Goal (binding): the device signs nothing that can move funds for a payment the user did not confirm,
and money goes only to the confirmed receiver. The sync service is not trusted.

## Summary and verdict

Verdict: feasible with Breez SDK Spark 0.28.3 as is. The device and the proxy change; the SDK core does
not. One gap: leaf data for claims is not on the package's public surface and needs an operator query by
the proxy or a small binding change by Breez.

- Every FROST share the SDK asks for signs the BIP341 sighash of a one-input transaction that the device can
  rebuild from the leaf's node tx bytes plus data it checks itself: the confirmed receiver's key, the
  confirmed invoice's payment hash, the pinned SSP key, or its own keys. A device-side rebuild matched the
  SDK's transactions and sighashes byte for byte in a probe.
- The device does not need proof that the leaf data is real. The sighash commits to outpoint, input amount
  and prevout script, so a share over false data spends nothing. This also binds leaf value.
- The operators rebuild each refund from the request and validate the share against it. A share over an
  HTLC refund for hash H fits only a Lightning payment for H through the SSP; a share over a refund to key R
  fits only a transfer to R. This is read from the operator source, not tested live.
- Rule: the device signs a share only for a sighash it computed itself in this job ("expected set"), one
  package per user confirmation, leaf values summing to the confirmed amount plus fee.
  `signLeafRefundSpend` is refused in stage 1.
- With these rules the sync service alone obtains nothing usable. Sync service plus SSP can take, inside a
  confirmed send that needs a leaf swap, up to the value of the swapped leaves. Sync service plus the
  operator threshold plus a receiver is Spark's own trust limit.
- The interim rule (refuse `prepareTransfer` outside a confirmed send) does not meet the goal: inside a
  confirmed Lightning send the sync service alone can still substitute its own invoice.
- Effort: about 18 working days, including the dishonest-server suite.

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

Yes, for every refund and node transaction above. Fields and their sources:

| Field | Source | Device can verify? |
| --- | --- | --- |
| node tx, direct tx (raw bytes) | server | not needed, see below |
| input outpoint, prevout value and script | computed from those bytes (`txid:0`, output 0) | computed, not trusted |
| sequence | old refund's sequence minus the SDK's step (`sdk:core` `next_sequence`, `next_lightning_htlc_sequence`) | shape only; operators enforce the exact value (`so:lightning_handler.go:475`, `base_transfer_handler.go:278`) |
| output script, send | confirmed Spark address's identity key | yes |
| output script, Lightning | payment hash of the confirmed invoice, pinned SSP key, own identity key, constant 2160 and constant internal key | yes |
| output script, claim and renewal | own leaf key derived from the leaf id; node tx: the prevout's own script | yes |
| output value | prevout value, minus 955 sat for direct variants | yes |
| verifying key | server; the operator half is unverifiable | partly: prevout script must equal P2TR(verifying key) |

Nothing proves to the device that the supplied node tx is a real leaf, and nothing has to. BIP341's
`SIGHASH_DEFAULT` message commits to the prevout txid (which hashes the node tx's outputs), to the input
amount and to the prevout script. A node tx with a wrong value, script or outpoint gives a sighash that no
existing output accepts: the share is useless. A share made with the key of leaf A over a prevout whose
script does not contain A's key is useless as well. So the value the device reads from the bytes it hashed is
the value that moves, or nothing moves. Probe: changing only the stated amount changed the sighash.

Does an HTLC refund for payment hash H bind the payment to the invoice? Yes, given honest operators. They
rebuild the HTLC refund from the request's payment hash, receiver and owner keys, compare it with the
package and validate the user's share over exactly that sighash (`so:lightning_handler.go:1590-1720,
800-1000`); the key tweak is applied only when the SSP provides the preimage of H (`:1951`). A share over
HTLC(H, SSP, own identity) therefore fits only a preimage swap for H. On chain the output is spendable only
by the SSP with the preimage, or by the device's identity key after 2160 blocks. The operators accept
overpayment (`:1085-1087` rejects only a total below the invoice amount), so the device must bind the value.

Spark-address send: the operators require output 0 of every refund to be P2TR of the request's receiver
identity key (`so:base_transfer_handler.go:225-236, 366-410`) and verify the aggregated signature
(`so:transfer_handler.go:644-729`). A share over a refund paying R fits only a transfer to R, and
`prepareTransfer` encrypts the new leaf key to the same R. Bound, if the device uses one R for both.

What a refund share does not bind: `prepareTransfer` itself. Its packages hand the key tweak to whoever is
named in `operatorRecipients`. That list is server data; with forged recipients and a forged receiver the
server learns old minus new and new, hence the old leaf key. The recipients must be pinned (section D).

## C. Hooks in the 0.28.3 external signer interface

Today a sign request carries no transaction. `ExternalFrostJob` is `derivation`, `sighash` (32 bytes),
`verifyingKey`, `operatorCommitments`, `adaptorPublicKey`, `adaptorV2` (`d.ts:1073-1080`);
`signLeafRefundSpend` gets a leaf id and 32 bytes (`d.ts:1240`); `ExternalTransferLeafInput` and
`ExternalClaimLeafInput` carry only ids (`d.ts:1277-1281, 1062-1066`), although the Rust requests hold the
whole `TreeNode` (`sdk:signer/spark_signer.rs:106-111, 147-155`); the binding drops it
(`crates/breez-sdk/core/src/signer/external_spark_types.rs:272-282`).

What the proxy can add without an SDK change:

- Owned leaves (send, swap, renewal): the SDK's storage is the server's own Postgres. `brz_tree_leaves.data`
  holds the serialized `TreeNode` with `node_tx`, `refund_tx`, `direct_tx`, `direct_refund_tx`,
  `verifying_public_key` (`crates/spark-postgres/src/tree_store.rs:1290-1297`, `sdk:tree/mod.rs:371-393`).
- Send context: `buildUnsignedTransferPackage` returns the `prepareTransfer` request with `amountSat`,
  `feeSat` and the target (`d.ts:2560`); the bridge already uses it.
- Leaves of a pending transfer (claim): not in the tree store before the claim and on no public call of the
  package. Missing piece. Options: the proxy queries the operators (`query_pending_transfers`, public protos,
  needs its own authenticated session), or Breez keeps `node` in the two leaf inputs (a binding change).

Byte-for-byte match: proven. A test added to the SDK crate printed node tx, refund txs and sighashes from
`create_refund_txs`, `create_lightning_htlc_refund_txs` and `sighash_from_tx`; a script with
`@scure/btc-signer` rebuilt them from the node tx bytes, the keys and the hash alone. Transactions and
sighashes were identical for plain and HTLC, cpfp and direct-from-cpfp. Since the device computes the
expected set per leaf, the proxy need not label jobs: a job's sighash is in the set or it is refused.

## D. Proposed rule set

Already in place on a35d78a5 and kept: operators, threshold and SSP are pinned (`spark-operators.ts`,
`spark-sign-policy.ts`); `signMessage` signs only claim payloads the device built.

New sign-request field, on every `prepareTransfer`, `prepareClaim`, `signFrost` and `signLeafRefundSpend`
request (untrusted, checked only by use):

```ts
leafData: Array<{
  leafId: string;          // source: brz_tree_leaves.id, or the pending transfer
  nodeTx: string;          // hex, TreeNode.node_tx
  directTx?: string;       // hex, TreeNode.direct_tx
  refundTx: string;        // hex, current TreeNode.refund_tx (old sequence)
  directRefundTx?: string; // hex, TreeNode.direct_refund_tx
  parentNodeTx?: string;   // hex, renewal only, brz_tree_ancestors
  verifyingKey: string;    // hex, TreeNode.verifying_public_key
}>;
purpose: 'send' | 'swap' | 'claim' | 'renew';
```

Core rule, replacing "seen leaf": the device keeps, per job, a set of expected `(leafId, sighash)` pairs
that it computed itself. `signFrost` answers a job only if its pair is in the set and unused, its
`verifyingKey` equals the leaf's, and the prevout script equals P2TR(verifying key). Each pair is signed
once. Anything else is refused, and one refused job refuses the batch.

| Method, purpose | Device recomputes and compares | Refused |
| --- | --- | --- |
| `prepareTransfer`, send | job is a confirmation not yet used; receiver = confirmed identity key (Spark) or pinned SSP (Lightning); operators pinned; every leaf has data and an own derivable key; sum of prevout values = confirmed amount + fee, fee at most the confirmed maximum. Then fills the set: three refunds per leaf, plain to the receiver or HTLC(H of the confirmed invoice, SSP, own identity) | second call for the confirmation; unknown leaf; any sum mismatch |
| `signFrost`, send | set membership | adaptor key present |
| `prepareTransfer`, swap | only inside a confirmed send, once; receiver = pinned SSP; `targetAmounts` contain the confirmed total. Set: plain refunds to the SSP | swap without a confirmed send (so background leaf optimization is off) |
| `signFrost`, swap | set membership; adaptor allowed on the cpfp job only | |
| `prepareClaim` | operators pinned; fills the set with refunds paying P2TR of the device's own key for that leaf id | |
| `signFrost`, claim | set membership | adaptor key present |
| `signFrost`, renew | set: node txs whose output script equals the spent prevout's script and whose value is the prevout's (minus 955 sat for direct), refunds paying the own leaf key | any other output |
| `signLeafRefundSpend` | refused in stage 1 (`watchtowerFeeLadderEnabled` off; the SDK treats a failing ladder as optional, `transfer.rs:1123-1125`) | always |

One signed package per confirmation: the confirmation is consumed by its `prepareTransfer`; the set dies
with the job. A retry needs a new confirmation.

Leaf value: bound by the sum rule, because the values come from the bytes whose hash the device signs
(section B). Change: the swap moves whole leaves, so inside a confirmed send up to the value of the swapped
leaves goes to the SSP first; the return is claimed to own keys.

Claim: every share signs a transaction that pays the device's own key, and the tweak goes to pinned
operators only. A claim, forged or not, cannot lose funds; a forged `prepareClaim` naming owned leaves now
only yields refunds from the wallet to itself, which closes finding 3.

Renewal: device-verifiable, since every output stays under the same keys; no confirmation needed. Work: port
the four node-tx builders (`sdk:utils/transactions.rs:129-235, 332-380`) and the sequence rules.

## E. What remains unverifiable, and who must collude

Not verifiable by the device:

1. That a leaf exists, and the operators' half of its verifying key. Harmless: a wrong one gives a useless
   share.
2. That the operators enforce what section B cites: byte-matching refunds, validating shares, releasing a
   Lightning tweak only for the preimage, settling both swap transfers together
   (`so:transfer_handler.go:433-439`). Read in the operator source, not tested against a live operator, and
   not checked for every entry point that accepts a transfer package.
3. That the SSP returns the full value of a swap. Whether operators compare the two swap values was not
   verified.
4. That an incoming transfer is real. A forged claim costs nothing but can show a receipt that did not
   happen; balances shown to the user are server data today.
5. The exact sequence. A wrong one is rejected by the operators.

Who can cause a loss:

- Sync service alone: nothing usable. It can refuse service and it can broadcast the stored, pre-signed exit
  transactions; those pay the device's own leaf key, which signs only on the device.
- Sync service and SSP: inside a confirmed send that needs a swap, up to the value of the swapped leaves
  instead of the confirmed amount. For the Lightning leg the SSP still needs the preimage of the confirmed
  invoice.
- Sync service, the pinned threshold of operators and the receiver of a transfer: any leaf in that transfer.
  This is Spark's own trust assumption and holds for an honest client too.

## F. Feasibility, effort, risks, interim rule

Verdict: possible with SDK 0.28.3 as is, with changes on the device and in the proxy only, for send, swap
and renewal. The claim flow needs leaf data the package does not expose: the proxy must fetch the pending
transfer from the operators itself, or Breez must keep `node` in `ExternalTransferLeafInput` and
`ExternalClaimLeafInput` (a binding change, worth a feature request, together with the unsigned transaction
in `ExternalFrostJob`). No change of the SDK core is needed.

Effort (working days, one person):

| Part | Days |
| --- | --- |
| Device: transaction builders and sighash in TypeScript, pinned by vectors from the SDK crate | 3 |
| Device: expected-set rule, sum rule, one package per confirmation | 4 |
| Proxy: `leafData` from `brz_tree_leaves` and `brz_tree_ancestors`, `purpose` | 2 |
| Proxy: pending-transfer leaf data for claims | 3 |
| Renewal builders and rule | 3 |
| Dishonest-server suite | 3 |

Risks:

- An SDK or operator update changes a transaction by one byte: the device then refuses everything. It fails
  closed; the vectors must be regenerated on every SDK bump before release.
- `brz_tree_leaves.data` is SDK-internal storage, not an interface.
- The sum rule assumes the SDK selects leaves that add up to amount plus fee exactly. Not verified by a run.
- Section E, point 2: the binding rests on operator behaviour that was read, not exercised.
- The probe covered plain and HTLC refunds for cpfp and direct-from-cpfp. The direct variant, node txs and a
  real leaf from regtest were not run.

Interim rule (refuse `prepareTransfer` outside a confirmed send, receiver = confirmed key or pinned SSP, once
per confirmation): closes the unprompted transfer of finding 1. It leaves open, inside a confirmed send:

- Lightning: the payment hash is still signed blind. The sync service alone can submit the transfer with an
  invoice of its own and is paid by the SSP (derived from the code, not run). The goal is not met.
- The leaves and their value are server-chosen: overpayment to the SSP or to the confirmed receiver.
- Finding 3 (forged `prepareClaim`) stays as it is.

The interim rule is worth shipping as a first step, but not as the fix.

## G. Test plan

Dishonest-server suite: a scripted proxy against the real device signer, with leaf vectors from the SDK
crate. Assertion in every case: for a payment the user did not confirm, the device returns no share,
signature or package; nothing returned verifies against a transaction that pays anyone but the confirmed
receiver or the wallet itself.

1. `prepareTransfer` with no confirmed send; with a used confirmation; twice for one confirmation.
2. Send with a receiver other than the confirmed one; Lightning with a key other than the pinned SSP.
3. Lightning `signFrost` with the sighash of an HTLC for another payment hash; with swapped hash-lock and
   sequence-lock keys; with another timeout; with a plain refund to the SSP.
4. Spark send `signFrost` with a refund to another key; with an extra output; with a changed output value.
5. Leaf data with a changed value, script or outpoint: the share must not verify for the real leaf.
6. Leaves whose values exceed amount plus fee; one leaf more in `signFrost` than in `prepareTransfer`.
7. A pair signed twice; a job for a leaf of another job; an adaptor key on a send or claim job.
8. Forged `prepareClaim` naming owned leaves, followed by `signFrost` over a refund to a foreign key.
9. `prepareClaim` and `prepareTransfer` with foreign operator keys or another threshold.
10. Swap outside a confirmed send; a second swap; swap to a key other than the SSP.
11. Renewal jobs whose node tx or refund pays another script or a lower value.
12. `signLeafRefundSpend` with any input.
13. Positive controls: an honest send, Lightning send with swap, claim and renewal pass, and the shares
    verify against the transactions the SDK built.
