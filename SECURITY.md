# Security status

This repository is an unaudited laboratory prototype. Do not use it to protect
material value.

The separate [virtual lab](docs/VIRTUAL-CARDS.md) uses password-encrypted
software keys on Linux. Anyone who obtains a file can copy it and try to
open it offline. Passwords and temporary keys can exist in host memory.
There is no hardware PIN retry counter, hardware isolation or remote
revocation of copies. Use the lab only with disposable identities. Avoid
shared folders, cloud sync, source trees and build outputs. The ordinary
Wallet does not load either kind of software key.

The virtual pilot uses signed local histories. Offline peers can have
different views, including revoked access that has not been imported.
They cannot detect a missing suffix after profile rollback. Never use
this simulation as an ownership authority. Keep all backup files private.
The object and card keys remain encrypted but public metadata, transactions
and artwork are visible. A copied card retains the original authority.

- Native IPI uses R1 Finance (`ipi-r1-finance-37905100-1`). Use a private
  REST tunnel at `http://127.0.0.1:11317` or a trusted HTTPS gateway. The
  node supplies balances, ownership and receipts. Check its identity with
  `npm run check:r1`. Wallet does not verify consensus proofs.
- Verify the chain ID on IPI payment QRs. Saved IPI addresses have no
  network binding, so confirm legacy contacts separately on Finance.
- Native IPI transfers can move funds on R1 after review and card approval.
  The launch flags below apply to the other networks.
- Signing on other mainnets requires `IPI_WALLET_MAINNET_SEND=1`. Listed ERC-20s
  and additional EVM networks also require `IPI_WALLET_MULTICHAIN_SEND=1`.
  XRP, TRX, LTC, DOGE and DASH require `IPI_WALLET_NATIVE_SEND=1`. Cosmos
  SDK transfers require `IPI_WALLET_COSMOS_SEND=1`. All default to off.
  See [provider requirements](docs/PAYMENTS.md#mainnet-payments).
  [Offline card tests](docs/NATIVE-CARD-TEST.md) do not establish live-chain readiness.
- The Ethereum key controls EVM, Cosmos SDK, XRP, TRX, LTC and DASH.
  The Bitcoin key also controls DOGE. Verify the network, tag or public memo,
  contract, recipient, amount and native fee independently. Avoid funding
  accounts on networks where spending is unavailable. External watch
  addresses give no signing rights.
- Treat QR contents and local contacts as untrusted. Check the full destination
  and cost. An uncertain submission may already have reached the network.
- The card has no trusted display or confirmation button; a compromised host
  can replace an opaque digest.
- Protocol v3 has a second user-held Recovery Password that can replace the
  Card Password while preserving card-only keys and addresses. It is not a
  private-key backup and gives its holder effective account access.
- Card Password and Recovery Password have separate 10-attempt counters per
  isolated applet. Exhausting both leaves no supported recovery path.
- Production cards require controlled issuance, unique GlobalPlatform keys,
  attestation and an independently reviewed applet.
- V1 Card Vault, Payment Relay and terminal Checkout are unavailable on
  Finance. In the opt-in [V2 profile](docs/SHARED-WALLET.md), any one
  accepted card can spend all shared funds, move digital NFTs and remove
  other members. Physical transfers also require a fresh chip proof.

Never report passwords, derived credentials, administrative card keys or
private operational logs in a public issue. Use GitHub's private
**Security → Report a vulnerability** form after the repository owner enables
private vulnerability reporting. Publishing is blocked until that channel and
an accountable security contact are configured.
