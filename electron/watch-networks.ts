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
      check(!("error" in reply) && result.status === "success" && !("error" in result));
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

function cosmos(
  id: string, name: string, symbol: string, chain: string, prefix: string, denom: string, decimals = 6, origin = "https://" + id + "-rest.publicnode.com",
): Adapter {
  return {
    id, name, symbol, decimals, exampleHint: prefix + "1…", origin,
    parse(input) {
      check(decodeBech32(input, prefix).length === 20);
      return input.toLowerCase();
    },
    async balance(address) {
      const node = record(await get(this.origin + "/cosmos/base/tendermint/v1beta1/node_info"));
      check(record(node.default_node_info).network === chain, wrongChain);
      const data = record(await get(this.origin + "/cosmos/bank/v1beta1/balances/" + address + "/by_denom?denom=" + denom));
      const coin = record(data.balance);
      check(coin.denom === denom);
      return units(coin.amount, 256);
    },
  };
}

const adapters: readonly Adapter[] = [
  solana, xrp, tron, cardano, stellar, algorand,
  utxo("dogecoin", "Dogecoin", "DOGE", "D… or 9…", 30, 22),
  utxo("litecoin", "Litecoin", "LTC", "L…, M… or ltc1q…", 48, 50),
  utxo("dash", "Dash", "DASH", "X… or 7…", 76, 16),
  ...COSMOS_NETWORKS.map(network => cosmos(
    network.id, network.name, network.symbol, network.chainId, network.prefix, network.denom, network.decimals, network.origin,
  )),
  cosmos("akash", "Akash", "AKT", "akashnet-2", "akash", "uakt"),
  cosmos("atomone", "AtomOne", "ATONE", "atomone-1", "atone", "uatone"),
  cosmos("axelar", "Axelar", "AXL", "axelar-dojo-1", "axelar", "uaxl"),
  cosmos("babylon", "Babylon Genesis", "BABY", "bbn-1", "bbn", "ubbn"),
  cosmos("celestia", "Celestia", "TIA", "celestia", "celestia", "utia"),
  cosmos("cheqd", "Cheqd", "CHEQ", "cheqd-mainnet-1", "cheqd", "ncheq", 9),
  cosmos("chihuahua", "Chihuahua", "HUAHUA", "chihuahua-1", "chihuahua", "uhuahua", 6, "https://api.chihuahua.validatus.com"),
  cosmos("xpla", "CONX", "XPLA", "dimension_37-1", "xpla", "axpla", 18),
  cosmos("cro-chain", "Cronos POS Chain", "CRO", "crypto-org-chain-mainnet-1", "cro", "basecro", 8),
  cosmos("dora", "Dora Vota", "DORA", "vota-ash", "dora", "peaka", 18),
  cosmos("dydx", "dYdX", "DYDX", "dydx-mainnet-1", "dydx", "adydx", 18),
  cosmos("dymension", "Dymension", "DYM", "dymension_1100-1", "dym", "adym", 18, "https://api.dymension.nodestake.org"),
  cosmos("fetch", "Fetch.ai", "FET", "fetchhub-4", "fetch", "afet", 18),
  cosmos("haqq", "Haqq Network", "ISLM", "haqq_11235-1", "haqq", "aISLM", 18),
  cosmos("injective", "Injective", "INJ", "injective-1", "inj", "inj", 18),
  cosmos("juno", "Juno", "JUNO", "juno-1", "juno", "ujuno"),
  cosmos("kava", "Kava", "KAVA", "kava_2222-10", "kava", "ukava"),
  cosmos("nibiru", "Nibiru", "NIBI", "cataclysm-1", "nibi", "unibi", 6, "https://lcd.nibiru.fi"),
  cosmos("oraichain", "Oraichain", "ORAI", "Oraichain", "orai", "orai"),
  cosmos("persistence", "Persistence", "XPRT", "core-1", "persistence", "uxprt", 6, "https://api.persistence.validatus.com"),
  cosmos("saga", "Saga", "SAGA", "ssc-1", "saga", "usaga"),
  cosmos("sei", "Sei", "SEI", "pacific-1", "sei", "usei"),
  cosmos("sentinel", "Sentinel", "P2P", "sentinelhub-2", "sent", "udvpn"),
  cosmos("shentu", "Shentu", "CTK", "shentu-2.2", "shentu", "uctk", 6, "https://rest.shentu.org"),
  cosmos("terra", "Terra", "LUNA", "phoenix-1", "terra", "uluna"),
  cosmos("terra-classic", "Terra Classic", "LUNC", "columbus-5", "terra", "uluna", 6, "https://terra-classic-lcd.publicnode.com"),
  cosmos("coreum", "TX", "TX", "coreum-mainnet-1", "core", "ucore"),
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
