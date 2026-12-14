# Security status

This repository is an unaudited laboratory prototype. Do not use it to protect
material value.

- IPI runs on `ipi-testnet-1`.
- Mainnet transaction previews are available. The main process refuses real
  ETH and BTC signing unless launched with `IPI_WALLET_MAINNET_SEND=1`.
  Listed ERC-20s and other supported EVM networks require the additional
  `IPI_WALLET_MULTICHAIN_SEND=1` switch. XRP, TRX, LTC and DOGE require
  `IPI_WALLET_MAINNET_SEND=1` and `IPI_WALLET_NATIVE_SEND=1`. All default
  to off. [Offline card tests](docs/NATIVE-CARD-TEST.md) do not establish
  live-chain readiness.
- The Ethereum key controls EVM assets, XRP, TRX and LTC. The Bitcoin
  key also controls DOGE. Verify the network, destination tag if applicable,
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
- Vault Payment Relay is transparent receiver-balance privacy, not anonymity.
  The vault, controller, five hops, amount and recipient remain public on-chain.

Never report passwords, derived credentials, administrative card keys or
private operational logs in a public issue. Use GitHub's private
**Security → Report a vulnerability** form after the repository owner enables
private vulnerability reporting. Publishing is blocked until that channel and
an accountable security contact are configured.
