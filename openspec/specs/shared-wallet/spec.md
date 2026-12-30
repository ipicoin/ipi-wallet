# Shared wallet specification

## Purpose

Use one verified Card Vault V2 address for a wallet from its first controller onward. The existing card-only NFT reader remains available in the default personal profile. Evidence includes `electron/shared-wallet.test.ts`, `electron/window-controls.test.ts`, `scripts/test-shared-ui.mjs` and the separate native integration suite.

## Requirements

### Requirement: Explicit Finance profile

The main process SHALL require an explicitly configured local file for shared mode. It SHALL verify chain ID, node synchronization, approved code bytes, immutable collection addresses and the exact vault configuration. It SHALL disable personal IPI routes under this profile. Outside shared mode, personal Finance transfers and the read-only NFT inventory SHALL remain available.

#### Scenario: An old deployment is selected

- **WHEN** a vault has the old code, a mismatched collection or a migration administrator
- **THEN** Wallet refuses to attach or transfer assets to that vault

### Requirement: Persistent shared ownership

Wallet SHALL use the same address for receipt, balance, NFT queries and sales when one or more cards control the account. Only a verified member can use it. Invitation acceptance SHALL be signed by the invited address. A stale local association SHALL confer no authority.

#### Scenario: Another card joins and the original leaves

- **WHEN** A buys a token, B accepts and B removes A
- **THEN** B can still operate on the original inventory
- **AND** A cannot authorize spending or inspect the shared account through the linked view

#### Scenario: A card reaches the invitation limit

- **WHEN** an active card has 32 outstanding invitations at review or immediately before signing
- **THEN** Wallet refuses to sign or broadcast a new invitation and still allows cancellation
- **AND** invitations attributed to another member do not count against this card
- **AND** if the roster and up to 300 recent contract history entries cannot establish room, the review stops

### Requirement: First card and device discovery

Wallet SHALL show the initial fee and remaining card balance for review. It SHALL allow the user to enter an amount or reserve fees for ten standard actions. Recent indexed card events and local QR images SHALL supply only address hints. The desktop SHALL verify contract identity and current access before opening the selected wallet. Discovery SHALL neither change the saved link nor sign a transaction.

#### Scenario: A new device lacks an index

- **WHEN** a card reads a valid Finance Vault V2 QR image during setup
- **THEN** Wallet fills the address and waits for an explicit access check
- **AND** a payment request, different chain, wrong version or ambiguous link is refused

#### Scenario: An old invitation remains indexed

- **WHEN** an indexed event names the card and the verified vault has neither a current invitation nor membership
- **THEN** discovery does not offer that wallet for the card

### Requirement: Reviewed digital and physical actions

The main process SHALL construct typed messages, check price, listing ID, owner, card and expiration, and revalidate the reviewed bytes before signing. Membership SHALL be asserted in the same transaction before any personal deposit or import. Physical transfers SHALL require a fresh chip proof bound to the exact owner and destination. Native fees SHALL be charged to the signing card.

#### Scenario: Old assets are moved into shared custody

- **WHEN** a member imports one to eight personal IPID tokens
- **THEN** Wallet warns about cancelled listings, submits an atomic batch and reads ownership from the verified collection
- **AND** it keeps the original indexed purchase distinct from the transfer

#### Scenario: An offer changes

- **WHEN** the listing revision or exact price changes during review
- **THEN** Wallet rejects the old purchase before signing

### Requirement: Keep the seller's reviewed listing

For listing, editing, cancelling and sending a digital token held by the vault, Wallet SHALL compare the active listing ID or absence displayed in the inventory to a fresh read at review and signing. It SHALL encode the verified ID as `expected_listing_id`, using `"0"` for absence. Cancellation SHALL require an active offer.

#### Scenario: Another card starts a sale during a transfer

- **WHEN** a card opens a transfer on an unlisted token and another card lists it before signing
- **THEN** Wallet requires a new review and produces no signature or broadcast

### Requirement: Shared inventory and reconciliation

Wallet SHALL recheck each displayed owner, isolate responses by session, keep historical purchase evidence separate from current title, and refresh idle inventory without losing edits. It SHALL persist a hash before posting and avoid automatic resubmission.

#### Scenario: A purchased NFT is returned

- **WHEN** a vault buys an item, sells it and receives it back by ordinary transfer
- **THEN** the latest indexed acquisition is Received and the earlier purchase price remains historical
- **AND** incomplete evidence leaves the origin Unknown without hiding verified ownership

#### Scenario: A broadcast reply disappears

- **WHEN** the node fails to acknowledge signed bytes
- **THEN** Wallet looks up the signed hash and blocks further submissions for this link until resolved
- **AND** clearing a missing receipt requires timeout, another lookup and explicit acknowledgement

#### Scenario: A different controller buys while a form is open

- **WHEN** a passive refresh would replace user input
- **THEN** Wallet preserves the form and checks live state again before signing

### Requirement: Read-only pilot check

The Finance pilot check SHALL use bounded requests to the configured local
tunnel, verify chain identity and sync, both NFT collections, and the
unique released Vault V2 upload and its public instantiation permission.
It SHALL neither activate a profile nor request a signature.

#### Scenario: Missing or ambiguous deployment

- **WHEN** the code catalog is incomplete or has zero or multiple matching uploads
- **THEN** the report identifies a blocker and has no deployment candidate
- **AND** an existing profile cannot override that failure

### Requirement: Use the Multicards application rules

Wallet SHALL use the shared ROM actions for controller access, budgets,
inventory, listing checks and submission. The visible fee estimate SHALL
come from the same budget as the review.

#### Scenario: A purchase includes an unrelated amount

- **WHEN** the listing price exceeds shared funds and an additional amount is lower
- **THEN** the review is refused using the listing price before any signature

### Requirement: Recover a shared submission in the same profile

Wallet SHALL select the `vault-links` record by deployment and controller.
It SHALL validate and import a legacy JSON link only when that record is
absent. It SHALL retain the original file and block a wallet switch while
a submission remains pending. Restoring a link SHALL confer no authority.

#### Scenario: A different deployment uses the same card

- **WHEN** Wallet imported a pending hash and the operator selects a different Vault code ID
- **THEN** the second deployment cannot inherit the first link or its pending hash

#### Scenario: Acknowledgement was interrupted after writing the archive

- **WHEN** the pending operation survives a restart and its receipt file already exists
- **THEN** Wallet accepts an identical archive and records resolution of that exact hash
- **AND** a different archive prevents resolution and remains untouched
