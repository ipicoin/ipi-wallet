# NFT inventory Specification

## Purpose

Display an IPI account's IPI Digital token IDs on R1 Finance. The wallet relies on a trusted REST node for current state. The offline checks in `electron/nft-inventory.test.ts`, `electron/mainnet-ipc.test.ts` and `scripts/test-payments-ui.mjs` use simulated responses and sessions.

## Requirements

### Requirement: Deployment verification before owner lookup

Source and packaged builds SHALL default to the recorded Finance IPI Digital collection at code ID 2 using the personal REST origin. An explicit absolute manifest path SHALL override the reader. Each page SHALL verify chain ID, collection address, code ID, administrator absence, Wasm checksum and IPID identity before disclosing the owner. Requests SHALL use a trusted HTTPS origin or `http://127.0.0.1:11317` and reject redirects.

#### Scenario: No configured override

- **WHEN** the user opens My NFTs without a manifest override
- **THEN** the wallet verifies the built-in Finance deployment and reads the active card's inventory

#### Scenario: Explicit manifest is invalid

- **WHEN** the configured manifest cannot be opened or validated
- **THEN** the reader fails closed without querying the card address

#### Scenario: The reported checksum matches but the downloaded Wasm differs

- **WHEN** the wallet verifies the collection
- **THEN** it rejects the page before sending the owner's address

### Requirement: Local verification before disclosing the account

The main process SHALL use the ROM `vault-inventory` and `nft-readers`
actions to check the selected network, collection identity, code ID and
the checksum of the downloaded bytes. The rom-ui view SHALL request a
page through the typed preload API. Only the main process MAY select a
deployment file or query the trusted REST gateway.

#### Scenario: The host becomes unavailable after a successful read

- **WHEN** the operator refreshes an inventory and the local verification action cannot complete
- **THEN** Wallet refuses the new page before sending an owner query
- **AND** it cannot reuse a previous page's verification to authorize the request

### Requirement: Read-only inventory for the active account

My NFTs SHALL show at most eight strictly increasing IDs per page after checking each with `owner_of`. It SHALL discard stale results on session changes, fetch no artwork or token URLs, and leave payment configuration and signing untouched.

#### Scenario: Page through nine tokens and refresh

- **WHEN** the first query returns nine ordered IDs for the current owner
- **THEN** the first page shows eight and the next query starts after the eighth
- **AND** Refresh restarts from the first page and repeats ownership checks

#### Scenario: Account or ownership changes

- **WHEN** the card session changes during a request or any displayed token has a different owner
- **THEN** the wallet discards the page

#### Scenario: An index repeats the previous cursor

- **WHEN** a later page starts with its exclusive cursor or contains a duplicate ID
- **THEN** Wallet rejects that page without advancing the cursor
