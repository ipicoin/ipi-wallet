# IPI Finance Specification

## Purpose

Use R1 Finance for the personal card account. Preserve the separation between
personal funds, opt-in shared custody and other networks.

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
