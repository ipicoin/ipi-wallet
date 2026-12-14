import { secp256k1 } from "@noble/curves/secp256k1.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prepareTron, tronAddress } from "./native-tron.js";
import { fetchJson } from "./network.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));

const now = 1_800_000_000_000;
const origin = "https://tron-rpc.publicnode.com";
const genesis = "00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc";
const secret = Uint8Array.from({ length: 32 }, (_, i) => Number(i === 31));
const key = secp256k1.getPublicKey(secret);
const sender = "TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC";
const recipient = "TDvSsdrNM5eeXNL3czpa6AxLDHZA9nwe9K";
const amount = 1_234_567n;
const request = vi.mocked(fetchJson);

// Independently serialized by TronWeb 6.5.2 txJsonToPb, txPbToTxID and
// signTransaction. The signature uses TRON wire recovery parity (v minus 27).
const txHash = "35b30f5ed42a441b054d37798dbe4d05bf9ae469ce4ac6ec91e56fb660fdd6b5";
const wire = "0a85010a02cd032208a013c4a4d1c5e81e40c0c9f8c2b1345a67080112630a2d747970652e676f6f676c65617069732e" +
  "636f6d2f70726f746f636f6c2e5472616e73666572436f6e747261637412320a15417e5f4552091a69125d5dfcb7b8c265" +
  "9029395bdf1215412b5ad5c4795c026514f8317c7a215e218dccd6cf1887ad4b7080a0f1c2b134124169b57086fa696a86" +
  "3dac98c6a1c0de7c747498a401d58d19b9be83ad09e9986f0503674065212e021b4c33f0b8b83955e9a92431ae548446" +
  "4d049b49c39a92d801";

function block(solid: boolean) {
  const number = solid ? 123456771 : 123456789;
  const blockID = solid ? "00000000075bcd03a013c4a4d1c5e81e662cce33df272afdc1095b90207627df"
    : "00000000075bcd157e6fde624327763865fc1c9884a44f60a42bbbe82db1395f";
  return {
    blockID,
    block_header: { raw_data: {
      number, timestamp: now - (solid ? 54_000 : 0), version: 39, txTrieRoot: "33".repeat(32),
      parentHash: (number - 1).toString(16).padStart(16, "0") + "99".repeat(24),
      witness_address: "41" + "ff".repeat(20),
    } },
  };
}

function fixture() {
  const state = {
    genesis, price: 1000, anchor: block(true), head: block(false),
    accepted: { result: true, code: "SUCCESS", txid: txHash } as unknown,
    current: { address: sender, balance: 3_000_000,
      owner_permission: { threshold: 1, keys: [{ address: sender, weight: 1 }] },
      active_permission: [{ type: "Active", id: 2, threshold: 1, keys: [{ address: sender, weight: 1 }] }],
    },
    destination: { address: recipient, type: "Normal" } as unknown, confirmed: 5_000_000,
  };
  const references = [] as string[];
  const submitted: unknown[] = [];
  request.mockImplementation(async (url, init) => {
    expect(init?.method).toBe("POST");
    const body = JSON.parse(String(init?.body));
    switch (url) {
      case origin + "/wallet/getblock":
        return body.id_or_num === "0" ? { blockID: state.genesis } : state.head;
      case origin + "/walletsolidity/getblock":
        if (body.id_or_num) references.push(body.id_or_num);
        expect(body.detail).toBe(false);
        return state.anchor;
      case origin + "/wallet/getchainparameters": return { chainParameter: [{ key: "getTransactionFee", value: state.price }] };
      case origin + "/wallet/getaccount":
      case origin + "/walletsolidity/getaccount":
        expect(body.visible).toBe(true);
        if (body.address === recipient) return state.destination;
        expect(body.address).toBe(sender);
        return url.includes("walletsolidity") ? { ...state.current, balance: state.confirmed } : state.current;
      case origin + "/wallet/broadcasthex":
        submitted.push(body);
        return state.accepted;
      default: throw new Error("Unexpected RPC endpoint");
    }
  });
  return { state, references, submitted };
}

beforeEach(() => {
  vi.useFakeTimers({ now });
  request.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

const prepare = () => prepareTron(sender, key, recipient, amount);
const sign = (digest: Uint8Array) => secp256k1.sign(digest, secret, { prehash: false, format: "compact" });

it("matches the TronWeb address, raw transaction ID, bandwidth and full signed envelope", async () => {
  const { references, submitted } = fixture();
  expect(tronAddress(key)).toBe(sender);
  const plan = await prepare();
  expect(plan).toMatchObject({
    recipient, spendKey: `tron:${sender}:${recipient}:${amount}`, fee: 267_000n, expiresAtMs: now + 90_000,
  });
  expect(Buffer.from(plan.digest).toString("hex")).toBe(txHash);
  await plan.revalidate();
  expect(references).toEqual(["123456771"]);
  const result = plan.finalize(sign(plan.digest));
  expect(result.txHash).toBe(txHash);
  expect(submitted).toEqual([]);
  expect(await result.submit()).toBe(txHash);
  expect(submitted).toEqual([{ transaction: wire }]);
});
