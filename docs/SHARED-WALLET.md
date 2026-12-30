# Shared wallet on R1 Finance

Card Vault V2 is a local, unaudited lab candidate. The first card creates an account with its own address. All accepted cards control that account. The same address owns the IPI, digital NFT purchases and supported physical NFTs, even if a different card later becomes the only remaining controller.

**Each accepted card can spend all funds, move digital items and remove other members.** The last card cannot remove itself. Keep an independent second card available before retiring a card. Losing every authorized key can permanently strand the assets. The contract does not implement a signing threshold or an administrator recovery key.

## Run offline

Use the Wallet setup in [README](../README.md), Node 24 and Chromium. These checks do not need a card, RPC or deployment.

```sh
npm run check
npm test
npm run build
npm run test:shared-ui
```

Set `CHROMIUM` if Chromium is outside `/usr/bin`. The UI test produces local images in `out/preview/shared-*.png`. For the signed native chain rehearsal use the [integration instructions](../../ipi-ecosystem-integration/tests/nft-wallet/README.md#shared-card-vault-v2) and the [V2 build](../../ipi-wallet-multicards/vault-v2/README.md). The rehearsal uses software accounts, simulated chips and an in-memory chain.

Follow the [bundle guide](SHARED-BUNDLE.md) to create a matching unsigned Linux installer, Wasm, template and checksums from the local sources.

## Configure an independently verified deployment

For the [read-only pilot preflight](PILOT-PREFLIGHT.md), use
`npm run check:pilot` with the trusted loopback tunnel or
`./start-ipi-wallet.sh --pilot-check` from the IPI workspace after building
Wallet. Review the report before selecting a deployment. The local virtual
lab's `.ipivault` snapshots cannot activate the Finance profile.

There is no recorded public deployment of this V2 candidate. The [example](../protocol/shared-deployment.example.json) contains the recorded Finance NFT identities and a deliberately invalid placeholder for the new code ID. Never substitute the old Testnet Vault ID or an NFT code ID. Do not send NFTs to a V1 vault. It cannot release them.

1. Independently verify the chain, code upload, allowed instantiation policy and the SHA-256 of each Wasm. Match the V2 [build checksum](../../ipi-wallet-multicards/vault-v2/candidate.sha256) and [Wallet pins](../electron/shared-release.ts). This application does not upload code.
2. Copy the example to a trusted local file. Set `vaultCodeId` to the verified decimal string. Use a trusted HTTPS REST origin or a private tunnel at exactly `http://127.0.0.1:11317`. The REST operator sees requests and is trusted for state. Wallet does not verify consensus proofs.
3. Keep the optional `physical` profile if the wallet will ever receive objects. Set it to null for a digital-only wallet. An existing account requires its original profile. Set `vault` to a verified existing address for another computer, or leave it null for setup or manual linking.
4. Check the profile before enabling the desktop. With a configured vault the preflight also checks its immutable code and collection configuration. It only issues GETs and never contacts the card.

```sh
export IPI_WALLET_SHARED_DEPLOYMENT=/absolute/path/to/shared.json
npm run check:shared
npm run build
npm start
```

Restart after configuration changes. Unset the variable to use the personal R1 Finance account, contacts and multichain portfolio. A malformed shared profile fails closed. V1, Relay and terminal Checkout are unavailable in both modes. Linking a wallet does not copy contacts, device preferences, card passwords or keys.

## Open the same wallet on a new computer

Use the same verified deployment profile. At setup Wallet looks for the card in the latest 25 indexed card transactions, then checks up to eight distinct wallet addresses. Active wallets appear before invitations. Select **Open wallet** or **Check invitation** to recheck the selected address. Discovery cannot sign a transaction or accept an invitation. Under **Cards → Open a different wallet** you can repeat this check for other wallets.

Indexes may lag or omit results. On an existing device choose **Cards → Open on another device**. On the new device paste the link or address, or choose **Read QR image** and select a PNG, JPEG or WebP. Compare the public address on both devices and press **Check access**. The QR has the form `ipi-vault:<address>?chain=ipi-r1-finance-37905100-1&version=2`. It carries no authority or credentials. Payment QR codes use a separate format. Confirm an invitation with its sender before joining. Anyone can invite a public card address.

## Operate the account

- **First card.** Fund the card address on Finance. Create a wallet and verify the initial deposit and fee. Record the confirmed wallet address. Use **Receive** for the public wallet address and a QR carrying the Finance chain ID. The separate address under **This card** is for controller fees and movement of earlier assets.
- **Another card.** Check its Finance address, invite it under **Cards**, and fund that card for acceptance. On another computer choose **Check access** using the same vault address. On the same computer an invitation can also leave a local hint. The second card reviews and accepts. Removing a card revokes its spending authority and cancels invitations it issued. Membership is checked on-chain.
- **Pending invitations.** Each member can issue up to 32 at a time. Wallet shows the limit at review and checks it again before signing. With several members and 32 or more open invitations, Wallet reads up to 300 recent contract history entries to determine whether this card has room. If the history is incomplete or conflicting and the limit remains uncertain, Wallet stops before signing. Refresh the wallet or cancel an outstanding invitation you no longer need. Other actions remain available.
- **Fees.** The controller pays network fees. The fixed lab budget is 0.00225 IPI for creation and 0.0015 IPI for a normal action, plus 0.00075 IPI per additional token in a migration batch. Check current chain conditions before use. A failed operation may still incur a fee.
- **Initial deposit.** The amount starts at zero. The optional balance shortcut subtracts the creation fee and keeps 0.015 IPI on the card for ten standard actions at the lab fee. You can edit the amount. Review the projected card balance before signing. An empty card needs funding before it can perform another transaction.
- **Existing assets.** Use **Add funds from this card** and **My NFTs → From card**. The first page is checked automatically. Select up to eight digital tokens and confirm. Listings and token-specific approvals clear on transfer. The signed transaction starts with a membership assertion so a removed member cannot inadvertently complete an import. A plain external bank or NFT transfer has no such guard.
- **Market.** Buying spends the shared balance and makes the vault the buyer. Selling lists at a public fixed price until the specified block. On sale the wallet receives the full price. Transfer sends without payment. A valid 20-byte account or another verified V2 wallet with the same configuration can receive outgoing assets. A later sale or return can leave a last-purchase record. Only current ownership determines the inventory.
- **Changes by another card.** When listing, editing, cancelling or sending a shared digital item, check its current listing number or the absence of an offer. Wallet checks the displayed state before review and signature. The vault checks it again at execution. Even a replacement at the same price has a new number. If the offer changes, refresh **My NFTs** and review the current terms. A transaction rejected on-chain can still cost the card its fee.
- **Physical assets.** For a deposit, prepare an owner-to-vault transfer in NFT Studio. For a release, the owner in the chip request must be the vault address. Paste the exported transfer JSON into the matching physical tab. Wallet checks the chip signature, owner, sequence, target and expiry before signing. The object contract checks them again. If the chip is lost, even other cards cannot release that object. The digital marketplace does not sell physical goods.
- **History.** Wallet activity lists successful controller actions. **Incoming IPI** looks up indexed transfers including sale proceeds. **Purchases and transfers** on digital items shows indexed transactions for that token, including purchases preceding migration. Indexes can be incomplete. An ordinary transfer does not create a purchase. The collection ID and token ID together identify a digital item.

## Read the digital inventory

**Purchased** requires a paid transfer to the current holder. For a shared purchase the listing ID, price and block must also agree with the vault's receipt. **Received** includes free transfers, imports and returns. **Created** is available for personal items minted by the holder to the same address. **Listed** uses the current sale offer independently of the acquisition. An older wallet purchase can remain visible after a return.

The reader checks the five latest indexed transactions per displayed digital token under a two-second index deadline. Missing or inconsistent evidence displays **Unknown**. Even a consistent index can be incomplete. The collection's current owner determines inventory. Use **Purchases and transfers** for older indexed movements. A filter scans at most three consecutive inventory pages at once. Choose **Next** to continue if no match was found.

## Sessions and unknown outcomes

Visible idle overview and NFT views refresh every 30 seconds and on return to the window. An open editor, review or paged list defers refresh. Every new review and signature checks fresh chain state. Reviews last three minutes and transactions carry a 100-block timeout. The wallet verifies the signing card and compares the reviewed and rebuilt messages and account sequence.

The desktop writes the public transaction hash before a single broadcast. A lost reply triggers lookup by hash. On restart reconnect the same card and choose **Check status**. If the timeout has passed and the node returns a missing receipt, independently check the transaction, ownership and balances first. Explicit acknowledgement archives the hash locally and permits a new review. It cannot reverse a confirmed transaction. A network error alone cannot clear the pending state.

Device links and pending public hashes live under `shared-wallets` in the Electron user data directory. They are local, readable by the operating system account and scoped by controller and deployment. They never contain a password, private key or signed transaction. Different devices discover changes from the chain. Outstanding local broadcasts do not automatically synchronize between devices. Resolve uncertain outcomes before repeating an operation elsewhere.
