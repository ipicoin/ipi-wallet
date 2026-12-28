# IPI Finance Specification

## Purpose

Use R1 Finance for the personal card account. Preserve the separation between
personal funds, opt-in shared custody and other networks. The offline
`electron/card-send.test.ts` and opt-in `electron/terminal-ipc.test.ts`
fixtures exercise recovery. The terminal fixture enables Checkout only in
the test process.

## Requirements

### Requirement: Native Finance profile

The default IPI account SHALL use `ipi-r1-finance-37905100-1` with 18-decimal `aipi` and the REST origin `http://127.0.0.1:11317` or a trusted HTTPS origin from `IPI_REST_ENDPOINT`. Network status SHALL check node identity, synchronization and the latest block without requiring EVM RPC. Wallet SHALL display IPI balances without a fixed fiat valuation.

#### Scenario: Wrong or unsynchronized node

- **WHEN** the gateway reports a different network or an ongoing sync
- **THEN** the wallet does not report Finance as ready for use

### Requirement: Native transfers and recovery

Personal transfers SHALL use the native bank module with 200,000 gas and a fee of 300,000,000,000,000 aipi. Payment recovery SHALL scope saved attempts by chain and card address and SHALL use hash lookup without automatic resubmission.

#### Scenario: An old pending record exists

- **WHEN** the same card has saved transactions on the retired testnet
- **THEN** Finance does not load those attempts as pending personal payments

### Requirement: Payment requests

IPI receive QR codes SHALL include the Finance chain ID with or without an amount. A payment request SHALL require review before signing. Stored IPI contact addresses SHALL confer no proof of network identity.

#### Scenario: Request without a specified amount

- **WHEN** a user leaves the receive amount empty
- **THEN** Wallet encodes the address and Finance chain ID in the IPI URI

### Requirement: Retired services

The V1 vault and Payment Relay code IDs SHALL remain null even when their historical environment variables are set. Wallet SHALL block terminal Checkout in the interface and IPC while allowing native payment requests. Card Vault V2 SHALL require the separate verified profile.

#### Scenario: Historical settings are present at launch

- **WHEN** the old Vault code ID is set to 2
- **THEN** Wallet keeps V1 unavailable and never treats the Finance digital collection as a vault

### Requirement: Local payment status

Wallet SHALL use the in-memory ROM payment receipt to check status changes.
Only the transaction hash, checkout flag, status, code and block height MAY
cross this boundary. Recovery SHALL continue to use the optional encrypted
store. An indexed checkout requires verification of both proofs at the same
height before settlement.

#### Scenario: An interrupted broadcast is recovered

- **WHEN** Wallet restarts with a pending transaction in the encrypted store
- **THEN** it checks the original hash without sending the transaction again
- **AND** a missing receipt leaves the entry pending

#### Scenario: A returned bank message differs from the signed transfer

- **WHEN** a saved one-aipi transfer has a successful indexed receipt with a different amount or fee
- **THEN** inspection reports a mismatch and leaves the original transfer pending
- **AND** a later matching receipt confirms the original hash without another signature

#### Scenario: A checkout has only one proof

- **WHEN** a checkout is indexed successfully but its settlement is unverified
- **THEN** the receipt stays unverified and a different block height cannot settle it

#### Scenario: The terminal simulator loses the submission response

- **WHEN** Wallet restores a signed Checkout after the response is lost
- **THEN** it refuses another submission of that request
- **AND** a missing ownership event or a different settlement amount leaves the included payment unverified
- **AND** matching events and a matching settlement at the original height clear the pending record

### Requirement: Wallet decisions in the trusted process

Wallet SHALL obtain session permissions, review deadlines, exact integer
quotes, Checkout acceptance and recovery plans from the local ROM host.
The renderer MUST NOT receive a generic resource client or a signing secret.

#### Scenario: One transfer appears twice

- **WHEN** the signed purchase has two products and both ownership events refer to the first
- **THEN** the receipt action rejects the evidence even when payment and settlement events match

#### Scenario: Recovery contains a completed payment

- **WHEN** a recovery file contains a final state or a proof inconsistent with its status
- **THEN** Wallet refuses to restore the session and sends no payment
