import { computeAddress, getAddress, getBytes, hexlify, recoverAddress, Signature, Transaction } from "ethers";
import { ENDPOINTS } from "./config.js";
import type { MainnetPlan } from "./mainnet.js";
import { checkedRpc, quantity } from "./evm-rpc.js";

const GAS = 21_000n;
const MAX_TIP = 5_000_000_000n;
const MAX_PRICE = 100_000_000_000n;

async function ethereumState(sender: string, recipient: string) {
  const rpc = await checkedRpc({ chainId: 1, rpc: ENDPOINTS.ethereumMainnet });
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
  return { rpc, nonce: Number(nonce), balance: balance < available ? balance : available, next, priority };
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
  const { rpc, nonce, balance, next, priority } = await ethereumState(sender, recipient);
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
