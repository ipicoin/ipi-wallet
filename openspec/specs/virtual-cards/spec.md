# Virtual cards and objects specification

## Purpose

Generate disposable IPI account files and NFT Studio object keys without a
card reader or live chain. Evidence includes `virtual/*.test.ts`, the
isolated Electron test and the Integration native-chain fixtures.

## Requirements

### Requirement: Software card identity

The offline desktop SHALL generate a new secp256k1 account for each
creation and store it as a password-encrypted `.ipicard`. It SHALL
authenticate the stored public identity and verify a local signature
before displaying a selected address.

#### Scenario: A newly generated key fails its local signature check

- **WHEN** a fresh local signature fails verification against the new public point
- **THEN** creation fails before returning any encrypted file
- **AND** Wallet clears the generated secret buffer

#### Scenario: An existing card is reopened

- **WHEN** a user selects their file and supplies its password
- **THEN** the same address is selected, retaining its public identity, local path and fingerprint in memory
- **AND** an incorrect password or altered header cannot select the account

#### Scenario: The destination already contains a card

- **WHEN** a user tries to save another card under that name
- **THEN** the existing file remains unchanged

### Requirement: Separate NFT identity

The desktop SHALL prepare a new P-256 object key and an issuer-specific
V2 proof for the selected initial owner. It SHALL keep the encrypted
NFT Studio key separate from the public metadata, artwork and mint message.

#### Scenario: Verify a saved directory

- **WHEN** the user supplies the object password and the original directory
- **THEN** the application checks the object key, metadata, artwork, proof and owner
- **AND** a different card, modified image or mismatched key fails verification

### Requirement: Offline execution

The lab SHALL run independently of the ordinary Wallet and expose no generic
signing, chain connection or broadcast API. The optional contract rehearsal
SHALL receive only the public mint message and signed actions. It SHALL run a fresh instance
for each package and identify its results as temporary.

#### Scenario: A local mint fails after saving

- **WHEN** the optional runner fails or reports another owner or binding
- **THEN** the saved files remain available and no successful issuance is claimed

### Requirement: Transfer review

The lab SHALL authenticate a different recipient card, display both
addresses and require the current card and object passwords. Each
review SHALL expire after three minutes or a single signing attempt.
Transfer SHALL be disabled without contract verification.

#### Scenario: An input changes during confirmation

- **WHEN** a selected card, package or history changes before publication
- **THEN** the reviewed transfer cannot replace an existing record
- **AND** the app requires another review

### Requirement: Local history

The lab SHALL append only actions confirmed by V2 and reconstruct the
current owner from the mint and up to 64 signed transfers. Copies of the
same mint in a single profile SHALL use the same local records.

#### Scenario: The recipient opens a copy after restart

- **WHEN** A transfers to B and the app reopens an identical package in the same profile
- **THEN** B can review or return the NFT and A cannot transfer it
- **AND** after B returns it the ownership history shows A, B and A

#### Scenario: An empty profile opens a transferred package

- **WHEN** the current profile lacks records for a previously created package
- **THEN** the lab indicates that only the original issuance is known
- **AND** restoring the signed records into that empty profile recovers the last recorded owner

### Requirement: Portable recovery and synchronization

The lab SHALL separate card backups, complete NFT backups and public
history files. Before importing it SHALL validate the package and replay
its signatures with V2, show the owner and transfer count, and require
confirmation with the object password within three minutes.

#### Scenario: Recover an NFT on another profile

- **WHEN** B restores a full backup and imports a longer matching signed history
- **THEN** the lab shows the latest recorded owner without replacing the original files
- **AND** older or divergent records cannot overwrite the verified local history

### Requirement: Local Vault membership

In the contract profile an open card SHALL support creating multiple local
groups, inviting addresses, accepting pending invitations and revoking
membership through signed operations verified by Vault V2. The lab SHALL
distinguish membership from ownership of personal NFTs.

#### Scenario: Separate profiles exchange a group

- **WHEN** B imports A's invitation, accepts and returns a signed group file
- **THEN** A can import the acceptance and both cards have equal membership
- **AND** B loses access after importing A's subsequent removal
- **AND** an earlier or conflicting snapshot cannot reverse that change

### Requirement: Isolated lab decisions

The rom-ui lab SHALL use its own preload and local copy of the ROM host.
It SHALL verify signed records locally and pass record fingerprints or
temporary account indices to the history and ownership actions.

#### Scenario: A valid backup predates the current owner

- **WHEN** the imported history is a strict prefix of the local history
- **THEN** the recovery action refuses the rollback and the current owner remains unchanged

#### Scenario: A full membership history spans several contract pages

- **WHEN** two cards replay 64 signed actions comprising creation, invitation, acceptance and 61 further invitations
- **THEN** the ROM replay and the local Vault V2 contract return the same two members and the same 61 pending invitations
- **AND** the 33rd outstanding invitation from a single controller is rejected

### Requirement: Verified local exports

Wallet SHALL check saved bytes of virtual cards, bundle members, backups
and history exports before reporting success. Standalone exports SHALL
preserve an existing destination and publish only after staging succeeds.

#### Scenario: An export fails before publication

- **WHEN** a staged file fails readback or its transfer history changes before linking
- **THEN** the destination remains untouched and the failed attempt removes its staging file

#### Scenario: The published file differs

- **WHEN** the final file fails readback
- **THEN** the export reports failure without deleting an existing destination

### Requirement: Local invitation review

Wallet SHALL display the current invitation issuer during acceptance
and count the reviewing member's own open invitations. A new invitation
SHALL require at least two free actions in the local journal.

#### Scenario: An invitation was revoked and reissued

- **WHEN** another member invites the same address after the previous invitation ended
- **THEN** the recipient sees the latest issuer and only that issuer's count includes this address

#### Scenario: One history slot remains

- **WHEN** a member reviews a new invitation at 63 recorded actions
- **THEN** Wallet prevents the review before signing and still allows cancellation
- **AND** existing valid 64-action histories can be imported and exported

### Requirement: Review an incoming Vault journal

Wallet SHALL show the verified histories, common prefix, file checksum
and effect on the selected card before importing a group. Confirmation
SHALL be single-use and bound to the reviewed inputs and review deadline.

#### Scenario: An update removes the selected card

- **WHEN** a signed extension removes this member
- **THEN** the preview shows the loss of access before any append
- **AND** cancellation leaves the previous local history intact

#### Scenario: The local profile advances during review

- **WHEN** another session updates the group before confirmation
- **THEN** confirmation fails and the user must compare the histories again

#### Scenario: Histories diverge

- **WHEN** both histories contain different signed actions at the same position
- **THEN** both branches are visible and import is unavailable
