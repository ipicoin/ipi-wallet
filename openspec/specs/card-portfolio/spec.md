# Card portfolio Specification

## Purpose

Let users organize existing card accounts in Overview and move the list between computers. The tests in `src/portfolio-accounts.test.ts`, `src/portfolio-backup.test.ts`, `electron/mainnet-ipc.test.ts`, `electron/watch-networks.test.ts` and `scripts/test-payments-ui.mjs` use local fixtures.

## Requirements

### Requirement: Card-specific account selection

Overview SHALL retain IPI, Ethereum and Bitcoin as base accounts. It SHALL store extra network and token selections locally under a hash of the current IPI address. The stored entries MAY include display symbols for custom tokens. They SHALL exclude wallet addresses, balances, credentials and signing permissions.

#### Scenario: Change cards and return

- **WHEN** a user adds XRP for one card and opens a different IPI account
- **THEN** the second account shows its own selections
- **AND** reopening the first account restores the XRP row until the user hides it

### Requirement: Local browsing and explicit balance checks

Searching the catalogue SHALL work offline. The main process SHALL validate the owner and the entire requested native network list before deriving the selected addresses. Custom ERC-20 contracts SHALL require an explicit network and successful balance check before addition through the picker and remain balance-only unless the catalogue lists the exact network and contract.

#### Scenario: Invalid native address selection

- **WHEN** a request contains a valid native network and an unsupported identifier
- **THEN** the wallet rejects the entire request without deriving any address

#### Scenario: Inactive XRP account

- **WHEN** the XRP mainnet account lookup returns `actNotFound` without an explicit failed validation
- **THEN** the wallet reports the inactive address without displaying a balance

### Requirement: Reviewed account list transfer

The wallet SHALL export an unencrypted versioned account list containing a card fingerprint and asset identifiers. The fingerprint detects card mismatches and cannot authenticate the file. The wallet SHALL reject imports over 256 KiB, lists over 2,048 entries, duplicate or unsupported entries, extra fields and card mismatches.

#### Scenario: Merge a valid list

- **WHEN** the user previews a list for the current card
- **THEN** the wallet shows the networks and contracts and preserves existing selections
- **AND** only an explicit merge adds missing entries without fetching balances or enabling signing

#### Scenario: Invalid entry among valid accounts

- **WHEN** a file contains even one entry with a provider override
- **THEN** the wallet rejects the entire file and leaves the saved list unchanged

### Requirement: Address book slots

Wallet SHALL use the same local ROM action for both address books. Only
opaque identifiers and slot numbers MAY enter the in-memory resource. The
card session SHALL require a matching response before adopting any mutation.

#### Scenario: Reuse the first gap

- **WHEN** a saved contact leaves a gap in an otherwise full 200-slot book
- **THEN** the next new contact takes that slot without moving other entries
- **AND** editing a missing contact fails

### Requirement: Resumable card initialization

The `wallet-profiles` action SHALL plan verification and writes from the
observed profiles. Before using the plan, Wallet SHALL require the reviewed
reader, profile salts and existing public keys to match the current card.
Only the card adapter SHALL perform the planned writes.

#### Scenario: The public key changes after a write

- **WHEN** a new IPI, Ethereum or Bitcoin key differs from the subsequent live read
- **THEN** the main process refuses to confirm initialization
- **AND** the setup flow never retries that write automatically

#### Scenario: Two profiles have the same public key

- **WHEN** setup finds a repeated public key among reviewed or newly initialized profiles
- **THEN** Wallet locks the session and stops before the next profile write
- **AND** a later status read still warns about repeated keys even when all three profiles are initialized

#### Scenario: An existing profile fails verification

- **WHEN** IPI and Bitcoin already exist, Ethereum is empty and Bitcoin verification fails
- **THEN** Wallet stops before initializing Ethereum
- **AND** after successful verification of both existing profiles a retry writes only Ethereum

#### Scenario: A different card replaces the reviewed one

- **WHEN** a reader, salt or existing key has changed since review
- **THEN** Wallet refuses the stale plan before any credential check or write

### Requirement: Portfolio and transfer decisions on ROM

Wallet SHALL use `wallet-portfolios` and `wallet-asset-access` for membership,
merge and access decisions. It SHALL calculate EVM fees, UTXO selection and
XRP, Cosmos and TRON transfer constraints using ROM before signing.

#### Scenario: Balance checks return out of order

- **WHEN** a newer custom contract was checked before the previous check returned
- **THEN** only the latest check for the current session can authorize addition through the picker
