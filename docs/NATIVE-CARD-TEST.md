# Offline card signing on 14 December 2026

One initialized JCOP4 lab card signed four synthetic payments with the
existing Wallet profiles. The host ran the signing exercise without network
access. It derived each sender from the matching public key, prepared and
revalidated the plan against local fixtures, used the PC/SC bridge for one
signature and finalized the transaction locally.

| Payment | Card profile | Fixture |
| --- | --- | --- |
| [XRP](XRP.md) | Ethereum | Direct payment with tag zero and a past last eligible ledger |
| [TRX](TRON.md) | Ethereum | Synthetic reference block and expired timestamp on the real clock |
| [LTC](LTC-DOGE.md) | Ethereum | Synthetic SegWit funding output |
| [DOGE](LTC-DOGE.md) | Bitcoin | Synthetic legacy funding output |

All four signatures verified for the expected key and digest. Each failed
verification after the digest was changed. No transaction was submitted.
The applets and public keys were unchanged. Authentication counters
advanced on the two signing profiles. All three profiles ended locked with
full password and recovery attempts remaining. No operator credentials,
card identifiers, addresses, signed payloads or private logs accompany
this report.

This exercise covered transaction preparation through card signing and
local finalization. The UI and IPC tests use synthetic sessions separately.
It did not test deposits, live account state, provider acceptance, finality
or [Solana signing](SOLANA.md). It is not a security audit.

For the reproducible software checks run `npm test` and, after
`npm run build`, `npm run test:payments-ui`. These checks require no card,
passwords, API token or mainnet signing switch.
