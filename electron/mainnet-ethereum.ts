import { computeAddress, getAddress, getBytes, hexlify, recoverAddress, Signature, Transaction } from "ethers";
import { ENDPOINTS } from "./config.js";
import type { MainnetPlan } from "./mainnet.js";
import { fetchJson } from "./network.js";

const GAS = 21_000n;
const MAX_TIP = 5_000_000_000n;
const MAX_PRICE = 100_000_000_000n;
let rpcId = 0;

async function rpc(method: string, params: unknown[]): Promise<unknown> {
  const id = ++rpcId;
  const response = await fetchJson(ENDPOINTS.ethereumMainnet, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  if (!response || typeof response !== "object" || !("jsonrpc" in response) || response.jsonrpc !== "2.0"
      || !("id" in response) || response.id !== id || "error" in response || !("result" in response)) {
    throw new Error(`Invalid Ethereum Mainnet response for ${method}`);
  }
  return response.result;
}

function quantity(value: unknown): bigint {
  if (typeof value !== "string" || !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/.test(value)) {
    throw new Error("Malformed Ethereum quantity");
  }
  return BigInt(value);
}

async function ethereumState(sender: string, recipient: string) {
  if (quantity(await rpc("eth_chainId", [])) !== 1n) throw new Error("Expected Ethereum Mainnet chain 1");
  const [nonce, pending, balance, available, code, fees, priority] = await Promise.all([
    rpc("eth_getTransactionCount", [sender, "latest"]).then(quantity),
    rpc("eth_getTransactionCount", [sender, "pending"]).then(quantity),
    rpc("eth_getBalance", [sender, "latest"]).then(quantity),
    rpc("eth_getBalance", [sender, "pending"]).then(quantity),
    Promise.all([sender, recipient].flatMap(address =>
      ["latest", "pending"].map(block => rpc("eth_getCode", [address, block])))),
    rpc("eth_feeHistory", ["0x1", "latest", []]),
    rpc("eth_maxPriorityFeePerGas", []).then(quantity),
  ]);
  if (nonce !== pending || nonce > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Unsupported nonce or pending Ethereum transaction");
  }
  if (code.some(value => value !== "0x")) throw new Error("Only ordinary Ethereum accounts are supported");
  if (!fees || typeof fees !== "object" || !("baseFeePerGas" in fees)
      || !Array.isArray(fees.baseFeePerGas) || fees.baseFeePerGas.length !== 2) {
    throw new Error("Invalid Ethereum fee history");
  }
  const [latest, next] = fees.baseFeePerGas.map(quantity);
  if (latest <= 0n || next <= 0n || priority <= 0n || priority > MAX_TIP || next + priority > MAX_PRICE) {
    throw new Error("Ethereum fee quote outside wallet limits");
  }
  return { nonce: Number(nonce), balance: balance < available ? balance : available, next, priority };
}

export async function prepareEthereum(
  sender: string, key: Uint8Array, rawRecipient: unknown, amount: bigint,
): Promise<MainnetPlan> {
  if (computeAddress(hexlify(key)) !== sender) throw new Error("Ethereum sender does not match the card");
  if (typeof rawRecipient !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(rawRecipient)) {
    throw new Error("Invalid Ethereum recipient");
  }
  const recipient = getAddress(rawRecipient);
  if (BigInt(recipient) < 0x10000n || sender === recipient) throw new Error("Unsupported Ethereum recipient");
  const { nonce, balance, next, priority } = await ethereumState(sender, recipient);
  const maxPrice = 2n * next + priority;
  if (maxPrice > MAX_PRICE) throw new Error("Ethereum maximum fee exceeds the wallet limit");
  const fee = GAS * maxPrice;
  if (balance < amount + fee) throw new Error("Insufficient ETH for amount and maximum fee");

  const tx = Transaction.from({
    type: 2, chainId: 1, nonce, to: recipient, value: amount, data: "0x", accessList: [],
    gasLimit: GAS, maxFeePerGas: maxPrice, maxPriorityFeePerGas: priority,
  });
  return {
    recipient, fee, digest: getBytes(tx.unsignedHash), spendKey: `ethereum:${sender}:${nonce}`,
    details: [
      `EIP-1559 · Chain ID 1 · Nonce ${nonce} · Gas limit ${GAS}`,
      `Max fee ${maxPrice} wei/gas · Priority fee ${priority} wei/gas`,
    ],
    async revalidate() {
      const current = await ethereumState(sender, recipient);
      if (current.nonce !== nonce || current.balance < amount + fee || current.next + priority > maxPrice) {
        throw new Error("Ethereum nonce, balance or fees changed. Review again.");
      }
    },
    finalize(signature) {
      // The card returns only (r, s). Accept the parity that recovers its reviewed address.
      const r = hexlify(signature.subarray(0, 32));
      const s = hexlify(signature.subarray(32));
      for (const yParity of [0, 1] as const) {
        const candidate = Signature.from({ r, s, yParity });
        if (recoverAddress(tx.unsignedHash, candidate) !== sender) continue;
        tx.signature = candidate;
        if (!tx.hash || tx.from !== sender) break;
        const raw = tx.serialized;
        return { txHash: tx.hash, submit: () => rpc("eth_sendRawTransaction", [raw]) };
      }
      throw new Error("Cannot recover the reviewed Ethereum sender");
    },
  };
}
