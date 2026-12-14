import { secp256k1 } from "@noble/curves/secp256k1.js";
import { beforeEach, expect, it, vi } from "vitest";
import { prepareXrp, xrpAddress } from "./native-xrp.js";
import { fetchJson } from "./network.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));

// Disposable scalars 1 and 2, encoded independently with ripple-keypairs
// 3.1.0 and ripple-binary-codec 2.11.1. Only the mock sees either address.
const sender = "rBgGZ9tc4him9KBzD8fKFiQz3fSZpaSwMH";
const recipient = "rcM6pp3HTU5AS3Z122kH3w3AzerJRnZ1P";
const secret = Uint8Array.from([...new Uint8Array(31), 1]);
const key = secp256k1.getPublicKey(secret);
const signature = (digest: Uint8Array) => secp256k1.sign(digest, secret, { prehash: false, lowS: true });
const prepare = (tag?: number) => prepareXrp(sender, key, recipient, 1_234_567n, tag);
const request = vi.mocked(fetchJson);
const checkpoint = 108_900_000;
const zeroTagBlob = "120000228000000024000030392E00000000201B067DAEBE61400000000012D68768400000000000000A"
  + "73210279BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798"
  + "74463044022050986C6BDF2F5FC9E1D01353BE5EDD894332219A26DC51557D44BC6435CCB7DB"
  + "02200909DBA251C151326C0BC68E1C22B561077E094C98FF023357FF69FE5D85EDC3"
  + "8114751E76E8199196D454941C45D1B3A323F1433BD6831406AFD46BCDFD22EF94AC122AA11F241244A37ECC";
const zeroTagHash = "0887a1fc2a9ea7711b2121eb56a494f7c0ff43b4a3f1a9e5e60954313db03084";

function fixture() {
  const valid = { Account: sender, LedgerEntryType: "AccountRoot", Sequence: 12345, Flags: 0, OwnerCount: 2, Balance: "3000000" };
  const pending = { ...valid };
  const destination = { ...valid, Account: recipient };
  const ledger = {
    seq: checkpoint, hash: "AB".repeat(32), close_time: Math.floor(Date.now() / 1000) - 946_684_800,
    reserve_base: 1_000_000, reserve_inc: 200_000, base_fee: 10,
  };
  const state = { network_id: 0, server_state: "full", validated_ledger: ledger };
  const costs = { base_fee: "10", minimum_fee: "10", open_ledger_fee: "10" };
  const queue = { txn_count: 0 };
  const ack = {
    tx_json: { hash: zeroTagHash.toUpperCase() }, tx_blob: zeroTagBlob, engine_result: "tesSUCCESS",
    engine_result_code: 0, queued: false, accepted: true, applied: true, broadcast: true,
  };
  const overrides: Record<string, unknown> = {};
  const submissions: unknown[] = [];
  request.mockImplementation(async (url, init) => {
    expect(url).toBe("https://s1.ripple.com:51234");
    expect(init?.method).toBe("POST");
    const { method, params } = JSON.parse(String(init?.body));
    const reply = (data: object) => ({ result: { status: "success", ...data } });
    const index = ledger.seq + 2;
    const [arg] = params;
    switch (method) {
      case "server_state": return reply({ state });
      case "fee": return reply({ ledger_current_index: index, drops: costs });
      case "account_info": {
        if (arg.queue) {
          expect(arg).toEqual({ account: sender, ledger_index: "current", strict: true, queue: true });
          return reply({ ledger_current_index: index, account_data: pending, queue_data: queue });
        }
        expect([sender, recipient]).toContain(arg.account);
        expect(arg).toEqual({ account: arg.account, ledger_hash: ledger.hash, strict: true });
        return reply({ ledger_hash: ledger.hash, ledger_index: ledger.seq, validated: true,
          account_data: arg.account === sender ? valid : destination, ...overrides });
      }
      case "submit":
        submissions.push(arg);
        return reply(ack);
      default: throw new Error("Unexpected RPC request");
    }
  });
  return { valid, pending, destination, ledger, costs, state, ack, queue, overrides, submissions };
}

beforeEach(() => { request.mockReset(); });

it("derives the classic address from a compressed secp256k1 point", () => {
  expect(xrpAddress(key)).toBe(sender);
  expect(() => xrpAddress(secp256k1.getPublicKey(secret, false))).toThrow("key");
  expect(() => xrpAddress(new Uint8Array(33))).toThrow("key");
});

it.each([
  { tag: 0, digest: "f6995d72516290f0ce60876d19c84502f8d95aa4dcd3c4de3016e4223a394030", hash: zeroTagHash },
  { tag: undefined, digest: "fc7b8a682e424ae60d8f17a662540796d179310070845dc1204b6df2632c0775",
    hash: "e465daf7bc3d65f8c8f74ef99159b7d9c2b1bb1d1ca9370c24fe6d22f0890860" },
  { tag: 0xffffffff, digest: "d6e1e7debe71257f1bbb229f31635f5d4631f0593beeb6336c4f8574f4ba8507",
    hash: "6762c324edca436b4397509fade5723b7a85571365b9b8b0e6c7099b82503348" },
])("matches independent Payment digest and ID with tag $tag", async ({ tag, digest, hash }) => {
  const { submissions, ledger } = fixture();
  const plan = await prepare(tag);
  expect(plan).toMatchObject({ fee: 10n, recipient, spendKey: "xrpl:0:" + sender + ":12345" });
  expect(plan.details[0]).toContain(String(tag ?? "None"));
  expect(plan.details[1]).toContain("1400000 drops");
  expect(Buffer.from(plan.digest).toString("hex")).toBe(digest);
  ledger.seq++;
  await plan.revalidate();
  const signed = plan.finalize(signature(plan.digest));
  expect(signed.txHash).toBe(hash);
  expect(submissions).toEqual([]);
  if (tag === 0) {
    await expect(signed.submit()).resolves.toBe(hash);
    expect(submissions).toEqual([{ tx_blob: zeroTagBlob, fail_hard: true }]);
  }
});

it("rejects malformed or special classic addresses, amounts, keys and tags locally", async () => {
  for (const address of [sender, "rrrrrrrrrrrrrrrrrrrrrhoLvTp", "rrrrrrrrrrrrrrrrrrrrBZbvji",
    "rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh", "rrrrrrrrrrrrrrrrrNAMEtxvNvQ", "rrrrrrrrrrrrrrrrrrrn5RM1rHd",
    recipient.slice(0, -1) + "Q", null, 123, "X-address", "https://example.com", recipient + ":1"]) {
    await expect(prepareXrp(sender, key, address, 1n)).rejects.toThrow();
  }
  for (const value of [-1n, 0n, 100000000000000001n]) {
    await expect(prepareXrp(sender, key, recipient, value)).rejects.toThrow("amount");
  }
  for (const tag of [-1, 0x100000000, 1.1, NaN, "0", null]) {
    await expect(prepare(tag as number)).rejects.toThrow("tag");
  }
  await expect(prepareXrp(recipient, key, sender, 1n)).rejects.toThrow("sender");
  expect(request).not.toHaveBeenCalled();
});

it("checks network, sync, checkpoint and fee limits before exposing account addresses", async () => {
  for (const field of [{ network_id: 1 }, { server_state: "disconnected" }, { amendment_blocked: true }]) {
    const { state } = fixture();
    Object.assign(state, field);
    await expect(prepare()).rejects.toThrow("mainnet");
  }
  const { ledger } = fixture();
  ledger.close_time -= 100;
  await expect(prepare()).rejects.toThrow("checkpoint");
  for (const quote of ["0", "9", "1001", "3e2", "012", "100000000000000001"]) {
    const { costs } = fixture();
    costs.open_ledger_fee = quote;
    await expect(prepare()).rejects.toThrow();
  }
  expect(JSON.stringify(request.mock.calls)).not.toContain("account_info");
});

it("respects the tag requirement and advisory destination restrictions", async () => {
  const { destination } = fixture();
  destination.Flags = 0x20000;
  await expect(prepare()).rejects.toThrow("requires a destination tag");
  await expect(prepare(0)).resolves.toHaveProperty("fee", 10n);
  for (const flags of [0x80000, 0x1000000]) {
    destination.Flags = flags;
    await expect(prepare(0)).rejects.toThrow("restricts deposits");
  }
});

it("requires the same validated checkpoint and activated accounts", async () => {
  for (const field of [{ ledger_hash: "00".repeat(32) }, { ledger_index: checkpoint - 1 },
    { validated: false }, { status: "error", error: "actNotFound" }]) {
    const { overrides } = fixture();
    Object.assign(overrides, field);
    await expect(prepare()).rejects.toThrow(/validated|activated/);
  }
  const { destination } = fixture();
  destination.Account = sender;
  await expect(prepare()).rejects.toThrow("account");
});

it("checks both validated and pending balances after fees and owner reserves", async () => {
  const { pending, valid } = fixture();
  pending.Balance = valid.Balance = "2634577";
  await expect(prepare()).resolves.toHaveProperty("fee", 10n);
  pending.Balance = "2634576";
  await expect(prepare()).rejects.toThrow("reserve");
  pending.Balance = "3000000";
  valid.Balance = "2634576";
  await expect(prepare()).rejects.toThrow("reserve");
});

it("invalidates expired, inconsistent, queued, disabled or repriced payments before signing", async () => {
  for (const invalidate of [
    ({ ledger }) => { ledger.seq += 29; },
    ({ ledger }) => { ledger.seq--; },
    ({ ledger }) => { ledger.reserve_inc++; },
    ({ ledger }) => { ledger.hash = "00".repeat(32); },
    ({ queue }) => { queue.txn_count = 1; },
    ({ pending }) => { pending.Sequence++; },
    ({ valid }) => { Object.assign(valid, { SponsoringOwnerCount: 1 }); },
    ({ pending }) => { Object.assign(pending, { SponsoredOwnerCount: 1 }); },
    ({ pending, valid }) => { pending.Sequence = ++valid.Sequence; },
    ({ pending, valid }) => { pending.Flags = valid.Flags = 0x100000; },
    ({ costs }) => { costs.open_ledger_fee = "100"; },
    ({ destination }) => { destination.Flags = 0x20000; },
  ] satisfies Array<(s: ReturnType<typeof fixture>) => void>) {
    const state = fixture();
    const plan = await prepare();
    invalidate(state);
    await expect(plan.revalidate()).rejects.toThrow();
    expect(state.submissions).toHaveLength(0);
  }
});

it("does not accept an unrelated signature or a mismatched or failed submission", async () => {
  for (const field of [{ accepted: false }, { engine_result: "tecNO_DST" }, { queued: true },
    { tx_blob: "00" }, { tx_json: { hash: "00".repeat(32) } }]) {
    const { ack, submissions } = fixture();
    Object.assign(ack, field);
    const plan = await prepare(0);
    expect(() => plan.finalize(signature(new Uint8Array(32)))).toThrow("signature");
    await expect(plan.finalize(signature(plan.digest)).submit()).rejects.toThrow("Uncertain");
    expect(submissions).toHaveLength(1);
  }
});
