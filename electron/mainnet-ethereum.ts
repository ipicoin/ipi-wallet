import { decide } from "@ipi/rom";
import { computeAddress, getAddress, getBytes, hexlify, Interface, recoverAddress, Signature, Transaction } from "ethers";
import { readToken } from "./erc20.js";
import { evmFees } from "./evm-fees.js";
import { evmNetwork, reservedAddress } from "./evm-networks.js";
import { checkedRpc, quantity } from "./evm-rpc.js";
import type { EvmCurrency } from "./evm-types.js";
import type { MainnetPlan } from "./mainnet.js";

const tokenInterface = new Interface(["function transfer(address to, uint256 amount) returns (bool)"]);
const success = "0x" + "0".repeat(63) + "1";
const nativeGas = 21_000n;
const initial = { nonce: "", gas: "", price: "", priority: "", fee: "", issue: null };

async function paymentState(asset: EvmCurrency, sender: string, recipient: string, amount: bigint, data: string, reviewed = initial) {
  const { chainId, contract } = asset;
  const call = { from: sender, to: contract ?? recipient, value: contract ? "0x0" : "0x" + amount.toString(16), data };
  const rpc = await checkedRpc(evmNetwork(chainId));
  const [nonce, pending, balance, available, code, fees] = await Promise.all([
    rpc("eth_getTransactionCount", [sender, "latest"]).then(quantity),
    rpc("eth_getTransactionCount", [sender, "pending"]).then(quantity),
    rpc("eth_getBalance", [sender, "latest"]).then(quantity),
    rpc("eth_getBalance", [sender, "pending"]).then(quantity),
    Promise.all([sender, recipient].flatMap(address =>
      ["latest", "pending"].map(block => rpc("eth_getCode", [address, block])))),
    evmFees(chainId, rpc, call),
  ]);
  if (code.some(value => value !== "0x")) throw new Error("Only ordinary EVM accounts are supported");
  if (chainId === 8217) {
    // Kaia EOAs can rotate to a different signing key without changing
    // their address. Only AccountKeyLegacy accepts Ethereum signatures.
    const keys = await Promise.all(["latest", "pending"].map(block => rpc("kaia_getAccountKey", [sender, block])));
    if (keys.some(key => !key || typeof key !== "object" || !("keyType" in key) || key.keyType !== 1)) {
      throw new Error("Kaia transfers require an existing AccountKeyLegacy sender");
    }
  }
  const estimateGas = () => fees.estimate !== undefined ? Promise.resolve(fees.estimate)
    : rpc("eth_estimateGas", [call]).then(quantity);
  let estimate = nativeGas;
  if (contract) {
    const [bytecode, token, result, tokenGas] = await Promise.all([
      rpc("eth_getCode", [contract, "latest"]),
      readToken(chainId, sender, contract, rpc),
      rpc("eth_call", [call, "pending"]),
      estimateGas(),
    ]);
    if (typeof bytecode !== "string" || !/^0x(?:[\da-fA-F]{2})+$/.test(bytecode) ||
        !token.known || token.decimals !== asset.decimals || BigInt(token.balance) < amount) {
      throw new Error("Check token contract, decimals and available balance");
    }
    // Ethereum's original USDT transfer returns no bytes. Other tokens must
    // explicitly simulate true. Never accept a revert, false or arbitrary data.
    const emptyUSDT = chainId === 1 && contract.toLowerCase() === "0xdac17f958d2ee523a2206206994597c13d831ec7" && result === "0x";
    if (!emptyUSDT && result !== success) throw new Error("Token transfer simulation failed");
    estimate = tokenGas;
  } else if (chainId !== 1) {
    estimate = await estimateGas();
  }
  const plan = decide("evm-payments", reviewed, "plan", {
    chain: chainId, token: !!contract, value: contract ? "0" : String(amount),
    balance: String(balance), available: String(available), nonce: String(nonce), pending: String(pending),
    estimate: String(estimate), required: String(fees.required), price: String(fees.price),
    priority: String(fees.priority), symbol: asset.nativeSymbol,
  });
  if (plan.issue) throw new Error(plan.issue);
  return { rpc, nonce: Number(plan.nonce), fees, gas: BigInt(plan.gas), fee: BigInt(plan.fee), plan };
}

export async function prepareEthereum(
  sender: string, key: Uint8Array, rawRecipient: unknown, amount: bigint, asset: EvmCurrency,
): Promise<MainnetPlan> {
  if (computeAddress(hexlify(key)) !== sender) throw new Error("Ethereum sender does not match the card");
  if (typeof rawRecipient !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(rawRecipient)) {
    throw new Error("Invalid EVM recipient");
  }
  const { contract, chainId } = asset;
  const recipient = getAddress(rawRecipient);
  if (reservedAddress(chainId, recipient) || sender === recipient || recipient === contract) throw new Error("Unsupported EVM recipient");
  const data = contract ? tokenInterface.encodeFunctionData("transfer", [recipient, amount]) : "0x";
  const value = contract ? 0n : amount;
  const { rpc, nonce, fees, gas, fee, plan } = await paymentState(asset, sender, recipient, amount, data);

  const tx = Transaction.from({
    chainId, nonce, to: contract ?? recipient, value, data, gasLimit: gas,
    ...fees.type === 0 ? { type: 0, gasPrice: fees.price } :
      { type: 2, accessList: [], maxFeePerGas: fees.price, maxPriorityFeePerGas: fees.priority },
  });
  return {
    recipient, fee, digest: getBytes(tx.unsignedHash), spendKey: `evm:${chainId}:${sender}:${nonce}`,
    details: [
      ...chainId === 42161 || chainId === 42793 || chainId === 59144 ? ["Maximum fee includes data publication"] : [],
      ...chainId === 143 || chainId === 25 ? ["Budget for the full gas limit even if execution uses less"] : [],
      `${fees.type === 2 ? "EIP-1559" : "EIP-155"} · Chain ID ${chainId} · Nonce ${nonce} · Gas limit ${gas}`,
      fees.type === 2 ? `Max fee ${fees.price} wei/gas · Priority fee ${fees.priority} wei/gas` : `Gas price ${fees.price} wei/gas`,
    ],
    async revalidate() {
      await paymentState(asset, sender, recipient, amount, data, plan);
    },
    finalize(signature) {
      const r = hexlify(signature.subarray(0, 32));
      const s = hexlify(signature.subarray(32));
      for (const yParity of [0, 1] as const) {
        const candidate = Signature.from({ r, s, yParity });
        if (recoverAddress(tx.unsignedHash, candidate) !== sender) continue;
        tx.signature = candidate;
        if (!tx.hash || tx.from !== sender || tx.chainId !== BigInt(chainId)) break;
        const raw = tx.serialized;
        return { txHash: tx.hash, submit: () => rpc("eth_sendRawTransaction", [raw]) };
      }
      throw new Error("Cannot recover the reviewed EVM sender");
    },
  };
}
