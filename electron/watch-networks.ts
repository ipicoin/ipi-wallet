import { createHash } from "node:crypto";
import { sha256 } from "@noble/hashes/sha2.js";
import { base32nopad, base58, base58xrp, bech32, createBase58check } from "@scure/base";
import { COSMOS_NETWORKS } from "./cosmos-networks.js";

// All lookups take a supplied public address. This module never accesses the card.
type WatchNetwork = Readonly<{ id: string; name: string; symbol: string; decimals: number; exampleHint: string }>;
type Adapter = WatchNetwork & {
  origin: string;
  parse(input: string): string;
  balance(address: string): Promise<string>;
};

const wrongChain = "Unexpected watch network";
function check(ok: unknown, reason = "Invalid balance response"): asserts ok {
  if (!ok) throw new Error(reason);
}

function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function units(value: unknown, bits = 64): string {
  check(typeof value === "string" && /^(0|[1-9]\d{0,77})$/.test(value) && BigInt(value) < (1n << BigInt(bits)));
  return value;
}

function post(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

async function get(url: string, init?: RequestInit): Promise<unknown> {
  const { fetchJson } = await import("./network.js");
  return fetchJson(url, init);
}

// Several providers send uint64 balances as JSON numbers. Read the original
// token in Node 24, including when a JS number would round it above 2^53.
async function numericJson(url: string, field: string, init?: RequestInit): Promise<unknown> {
  const { fetchText } = await import("./network.js");
  const text = await fetchText(url, init);
  try {
    return JSON.parse(text, (key, value, context?: { source: string }) => {
      if (key !== field) return value;
      check(typeof value === "number" && context);
      return units(context.source);
    });
  } catch {
    throw new Error("Invalid balance response");
  }
}

let requestId = 0;
async function rpc(url: string, method: string, params: unknown[], numberField?: string): Promise<unknown> {
  const id = ++requestId;
  const init = post({ jsonrpc: "2.0", id, method, params });
  const reply = record(await (numberField ? numericJson(url, numberField, init) : get(url, init)));
  check(reply.id === id && reply.jsonrpc === "2.0" && !("error" in reply) && "result" in reply);
  return reply.result;
}

const base58check = createBase58check(sha256);
function legacyAddress(address: string, ...versions: number[]): string {
  const bytes = base58check.decode(address);
  check(bytes.length === 21 && versions.includes(bytes[0]));
  return address;
}

function decodeBech32(address: string, prefix: string, limit = 90) {
  const decoded = bech32.decode(address as `${string}1${string}`, limit);
  check(decoded.prefix === prefix);
  return bech32.fromWords(decoded.words);
}

const solana: Adapter = {
  id: "solana", name: "Solana", symbol: "SOL", decimals: 9, exampleHint: "Base58 public address",
  origin: "https://api.mainnet.solana.com",
  parse(input) {
    // Program-derived addresses can be off curve. Solana has no address checksum.
    check(input.length <= 44 && base58.decode(input).length === 32);
    return input;
  },
  async balance(address) {
    const genesis = await rpc(this.origin, "getGenesisHash", []);
    check(genesis === "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", wrongChain);
    const result = record(await rpc(this.origin, "getBalance", [address, { commitment: "finalized" }], "value"));
    const slot = record(result.context).slot;
    check(typeof slot === "number" && Number.isSafeInteger(slot) && slot >= 0);
    return units(result.value);
  },
};

const xrp: Adapter = {
  id: "xrp", name: "XRP Ledger", symbol: "XRP", decimals: 6, exampleHint: "Classic address · r…",
  origin: "https://s1.ripple.com:51234",
  parse(input) {
    const data = base58xrp.decode(input);
    check(data.length === 25 && data[0] === 0);
    const checksum = sha256(sha256(data.subarray(0, 21))).subarray(0, 4);
    check(Buffer.from(checksum).equals(data.subarray(21)));
    return input;
  },
  async balance(address) {
    const query = async (method: string, params: object) => {
      const reply = record(await get(this.origin, post({ method, params: [params] })));
      const result = record(reply.result);
      check(!("error" in reply));
      if (method === "account_info" && result.status === "error" && result.error === "actNotFound") {
        check(!("validated" in result) || result.validated === true);
        throw new Error("XRP address is not activated on the ledger yet");
      }
      check(result.status === "success" && !("error" in result));
      return result;
    };
    const server = await query("server_info", {});
    check(record(server.info).network_id === 0, wrongChain);
    const result = await query("account_info", { account: address, ledger_index: "validated", strict: true });
    const data = record(result.account_data);
    check(result.validated === true && data.Account === address);
    return units(data.Balance);
  },
};

const tron: Adapter = {
  id: "tron", name: "TRON", symbol: "TRX", decimals: 6, exampleHint: "TRON address · T…",
  origin: "https://tron-evm-rpc.publicnode.com",
  parse: input => legacyAddress(input, 0x41),
  async balance(address) {
    check(await rpc(this.origin, "eth_chainId", []) === "0x2b6653dc", wrongChain);
    const account = Buffer.from(base58check.decode(address).subarray(1)).toString("hex");
    const amount = await rpc(this.origin, "eth_getBalance", ["0x" + account, "latest"]);
    check(typeof amount === "string" && /^0x(?:0|[1-9a-fA-F][a-fA-F0-9]{0,15})$/.test(amount));
    return BigInt(amount).toString();
  },
};

const cardano: Adapter = {
  id: "cardano", name: "Cardano", symbol: "ADA", decimals: 6, exampleHint: "Base or enterprise · addr1…",
  origin: "https://api.koios.rest",
  parse(input) {
    const bytes = decodeBech32(input, "addr", 128);
    const kind = bytes[0] >> 4;
    check((bytes[0] & 15) === 1);
    check((kind <= 3 && bytes.length === 57) || ((kind === 6 || kind === 7) && bytes.length === 29));
    return input.toLowerCase();
  },
  async balance(address) {
    const chain = await get(this.origin + "/api/v1/genesis");
    check(Array.isArray(chain) && chain.length === 1, wrongChain);
    const genesis = record(chain[0]);
    check(genesis.networkid === "Mainnet" && (genesis.networkmagic === "764824073" || genesis.networkmagic === 764824073), wrongChain);
    const accounts = await get(this.origin + "/api/v1/address_info", post({ _addresses: [address] }));
    check(Array.isArray(accounts) && accounts.length === 1);
    const account = record(accounts[0]);
    check(account.address === address);
    return units(account.balance);
  },
};

const stellar: Adapter = {
  id: "stellar", name: "Stellar", symbol: "XLM", decimals: 7, exampleHint: "Account ID · G…",
  origin: "https://horizon.stellar.org",
  parse(input) {
    const bytes = base32nopad.decode(input);
    check(bytes.length === 35 && bytes[0] === 48 && base32nopad.encode(bytes) === input);
    // SEP-23 stores the CRC-16/XMODEM of the version and key in little-endian order.
    let crc = 0;
    for (const byte of bytes.subarray(0, 33)) {
      crc ^= byte << 8;
      for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff;
    }
    check(bytes[33] === (crc & 0xff) && bytes[34] === (crc >> 8));
    return input;
  },
  async balance(address) {
    const root = record(await get(this.origin + "/"));
    check(root.network_passphrase === "Public Global Stellar Network ; September 2015", wrongChain);
    const account = record(await get(this.origin + "/accounts/" + address));
    check(account.account_id === address && Array.isArray(account.balances));
    const native = account.balances.map(record).filter(item => item.asset_type === "native");
    check(native.length === 1);
    const { balance } = native[0];
    check(typeof balance === "string" && /^(0|[1-9]\d{0,11})(\.\d{1,7})?$/.test(balance));
    const [whole, fraction = ""] = balance.split(".");
    return units((BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0"))).toString(), 63);
  },
};

const algorand: Adapter = {
  id: "algorand", name: "Algorand", symbol: "ALGO", decimals: 6, exampleHint: "58 Base32 characters",
  origin: "https://mainnet-api.algonode.cloud",
  parse(input) {
    const bytes = base32nopad.decode(input);
    check(bytes.length === 36 && base32nopad.encode(bytes) === input);
    const digest = createHash("sha512-256").update(bytes.subarray(0, 32)).digest();
    check(digest.subarray(28).equals(bytes.subarray(32)));
    return input;
  },
  async balance(address) {
    const params = record(await get(this.origin + "/v2/transactions/params"));
    check(params["genesis-id"] === "mainnet-v1.0" && params["genesis-hash"] === "wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=", wrongChain);
    const account = record(await numericJson(this.origin + "/v2/accounts/" + address + "?exclude=all", "amount"));
    check(account.address === address);
    return units(account.amount);
  },
};

function utxo(id: string, name: string, symbol: string, exampleHint: string, ...versions: number[]): Adapter {
  return {
    id, name, symbol, decimals: 8, exampleHint, origin: "https://api.blockcypher.com",
    parse(input) {
      if (id === "litecoin" && input.toLowerCase().startsWith("ltc1")) {
        const { prefix, words } = bech32.decode(input as `${string}1${string}`);
        check(prefix === "ltc" && words[0] === 0 && [20, 32].includes(bech32.fromWords(words.slice(1)).length));
        return input.toLowerCase();
      }
      return legacyAddress(input, ...versions);
    },
    async balance(address) {
      const base = this.origin + "/v1/" + symbol.toLowerCase() + "/main";
      check(record(await get(base)).name === symbol + ".main", wrongChain);
      const data = record(await numericJson(base + "/addrs/" + address + "/balance", "balance"));
      check(data.address === address);
      return units(data.balance);
    },
  };
}

type CosmosBalanceNetwork = Omit<WatchNetwork, "exampleHint"> & {
  prefix: string;
  chainId: string;
  denom: string;
  origin: string;
};

function cosmos({ id, name, symbol, decimals, prefix, chainId, denom, origin }: CosmosBalanceNetwork): Adapter {
  return {
    id, name, symbol, decimals, exampleHint: prefix + "1…", origin,
    parse(input) {
      check(decodeBech32(input, prefix).length === 20);
      return input.toLowerCase();
    },
    async balance(address) {
      const node = record(await get(this.origin + "/cosmos/base/tendermint/v1beta1/node_info"));
      check(record(node.default_node_info).network === chainId, wrongChain);
      const data = record(await get(this.origin + "/cosmos/bank/v1beta1/balances/" + address + "/by_denom?denom=" + denom));
      const coin = record(data.balance);
      check(coin.denom === denom);
      return units(coin.amount, 256);
    },
  };
}

// These networks support external address lookup only. Do not infer signing
// or fee compatibility from a Bech32 prefix or the presence of a bank API.
const watchOnlyCosmos: readonly CosmosBalanceNetwork[] = [
  { id: "atomone", name: "AtomOne", symbol: "ATONE", decimals: 6, prefix: "atone", chainId: "atomone-1", denom: "uatone", origin: "https://atomone-rest.publicnode.com" },
  { id: "xpla", name: "CONX", symbol: "XPLA", decimals: 18, prefix: "xpla", chainId: "dimension_37-1", denom: "axpla", origin: "https://xpla-rest.publicnode.com" },
  { id: "dymension", name: "Dymension", symbol: "DYM", decimals: 18, prefix: "dym", chainId: "dymension_1100-1", denom: "adym", origin: "https://api.dymension.nodestake.org" },
  { id: "haqq", name: "Haqq Network", symbol: "ISLM", decimals: 18, prefix: "haqq", chainId: "haqq_11235-1", denom: "aISLM", origin: "https://haqq-rest.publicnode.com" },
  { id: "injective", name: "Injective", symbol: "INJ", decimals: 18, prefix: "inj", chainId: "injective-1", denom: "inj", origin: "https://injective-rest.publicnode.com" },
  { id: "kava", name: "Kava", symbol: "KAVA", decimals: 6, prefix: "kava", chainId: "kava_2222-10", denom: "ukava", origin: "https://kava-rest.publicnode.com" },
  { id: "nibiru", name: "Nibiru", symbol: "NIBI", decimals: 6, prefix: "nibi", chainId: "cataclysm-1", denom: "unibi", origin: "https://lcd.nibiru.fi" },
  { id: "sei", name: "Sei", symbol: "SEI", decimals: 6, prefix: "sei", chainId: "pacific-1", denom: "usei", origin: "https://sei-rest.publicnode.com" },
  { id: "terra-classic", name: "Terra Classic", symbol: "LUNC", decimals: 6, prefix: "terra", chainId: "columbus-5", denom: "uluna", origin: "https://terra-classic-lcd.publicnode.com" },
  { id: "coreum", name: "TX", symbol: "TX", decimals: 6, prefix: "core", chainId: "coreum-mainnet-1", denom: "ucore", origin: "https://coreum-rest.publicnode.com" },
];

const adapters: readonly Adapter[] = [
  solana, xrp, tron, cardano, stellar, algorand,
  utxo("dogecoin", "Dogecoin", "DOGE", "D… or 9…", 30, 22),
  utxo("litecoin", "Litecoin", "LTC", "L…, M… or ltc1q…", 48, 50),
  utxo("dash", "Dash", "DASH", "X… or 7…", 76, 16),
  ...COSMOS_NETWORKS.map(cosmos),
  ...watchOnlyCosmos.map(cosmos),
];

export const WATCH_NETWORKS: readonly WatchNetwork[] = Object.freeze(adapters.map(
  ({ id, name, symbol, decimals, exampleHint }) => Object.freeze({ id, name, symbol, decimals, exampleHint }),
));
export const WATCH_ORIGINS: readonly string[] = Object.freeze([...new Set(adapters.map(item => item.origin))]);

function adapter(id: unknown): Adapter {
  const found = adapters.find(network => network.id === id);
  if (!found) throw new Error("Unsupported watch network");
  return found;
}

export function watchAddress(id: unknown, raw: unknown): string {
  const network = adapter(id);
  try {
    check(typeof raw === "string" && raw.length <= 128);
    const input = raw.trim();
    check(/^[A-Za-z0-9]+$/.test(input));
    return network.parse(input);
  } catch {
    throw new Error("Invalid " + network.name + " public address");
  }
}

export async function watchBalance(id: unknown, raw: unknown): Promise<string> {
  const address = watchAddress(id, raw);
  return adapter(id).balance(address);
}
