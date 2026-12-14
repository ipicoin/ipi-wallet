import { getAddress } from "ethers";
import { reservedAddress } from "./evm-networks.js";

type TokenPreset = Readonly<{ chainId: number; contract: string; symbol: string; decimals: number }>;
type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

function checkedAddress(raw: unknown, label: string): string {
  if (typeof raw === "string" && /^0x[0-9a-fA-F]{40}$/.test(raw) && BigInt(raw) > 0xffffn) {
    try { return getAddress(raw); } catch { /* Do not expose rejected input in errors. */ }
  }
  throw new Error(`Invalid ${label} address or checksum`);
}

export function tokenContract(raw: unknown): string {
  return checkedAddress(raw, "token contract");
}

function word(raw: unknown): bigint {
  if (typeof raw !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(raw)) throw new Error("Invalid ERC-20 integer");
  return BigInt(raw);
}

function tokenSymbol(raw: unknown): string {
  const invalid = "Unsupported ERC-20 symbol";
  if (typeof raw !== "string" || !/^0x(?:[a-fA-F0-9]{64}|[a-fA-F0-9]{192})$/.test(raw)) throw new Error(invalid);
  const bytes = Buffer.from(raw.slice(2), "hex");
  let value: Buffer;
  if (bytes.length === 32) {
    // Older contracts can return a fixed-length, right-padded bytes32.
    const end = bytes.indexOf(0);
    value = end < 0 ? bytes : bytes.subarray(0, end);
  } else {
    // A single short ABI string has a 32-byte offset, length and data word.
    const offset = word(raw.slice(0, 66));
    const length = word("0x" + raw.slice(66, 130));
    if (offset !== 32n || length < 1n || length > 32n) throw new Error(invalid);
    value = bytes.subarray(64, 64 + Number(length));
  }
  const symbol = value.toString("latin1");
  if (bytes.subarray(bytes.length - 32 + value.length).some(byte => byte !== 0)
      || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/.test(symbol)) throw new Error(invalid);
  return symbol;
}

// The caller selects the RPC and checks its chain ID. Only these three read
// selectors are available. No ABI, function name or payload comes from IPC.
export async function readToken(chainId: number, owner: string, rawContract: unknown, rpc: Rpc) {
  if (!Number.isSafeInteger(chainId) || chainId < 1) throw new Error("Invalid EVM chain ID");
  const account = checkedAddress(owner, "token holder");
  const contract = tokenContract(rawContract);
  if (reservedAddress(chainId, contract)) throw new Error("Reserved token contract address");
  const known = TOKEN_PRESETS.find(token => token.chainId === chainId && token.contract === contract);
  const read = (data: string) => rpc("eth_call", [{ to: contract, data }, "latest"]);
  const [precision, symbol] = await Promise.all([
    read("0x313ce567").then(word), // decimals()
    known?.symbol ?? read("0x95d89b41").then(tokenSymbol), // symbol()
  ]);
  if (precision > 255n || (known && precision !== BigInt(known.decimals))) {
    throw new Error("Invalid or unexpected token decimals");
  }
  // Disclose the public owner to the RPC only after the metadata checks.
  const balance = word(await read("0x70a08231" + account.slice(2).toLowerCase().padStart(64, "0"))); // balanceOf(address)
  return { contract, symbol, decimals: Number(precision), balance: balance.toString(), known: !!known };
}

function preset(chainId: number, symbol: string, decimals: number, contract: string): TokenPreset {
  return Object.freeze({ chainId, symbol, decimals, contract: tokenContract(contract) });
}

// Mainnet contract identities and sources are documented in docs/TOKENS.md.
// Display labels are local. A matching ticker never selects a contract.
export const TOKEN_PRESETS: readonly TokenPreset[] = Object.freeze([
  // Ethereum
  preset(1, "USDC", 6, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"),
  preset(1, "EURC", 6, "0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c"),
  preset(1, "LINK", 18, "0x514910771AF9Ca656af840dff83E8264EcF986CA"),
  preset(1, "WETH", 18, "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"),
  preset(1, "wstETH", 18, "0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0"),
  preset(1, "WBTC", 8, "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599"),
  preset(1, "DAI", 18, "0x6B175474E89094C44Da98b954EedeAC495271d0F"),
  preset(1, "AAVE", 18, "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"),
  preset(1, "cbETH", 18, "0xBe9895146f7AF43049ca1c1AE358B0541Ea49704"),
  preset(1, "USDT", 6, "0xdAC17F958D2ee523a2206206994597C13D831ec7"),
  preset(1, "rETH", 18, "0xae78736Cd615f374D3085123A210448E74Fc6393"),
  preset(1, "LUSD", 18, "0x5f98805A4E8be255a32880FDeC7F6728C6568bA0"),
  preset(1, "CRV", 18, "0xD533a949740bb3306d119CC777fa900bA034cd52"),
  preset(1, "MKR", 18, "0x9f8F72aA9304c8B593d555F12eF6589cC3A579A2"),
  preset(1, "SNX", 18, "0xC011a73ee8576Fb46F5E1c5751cA3B9Fe0af2a6F"),
  preset(1, "BAL", 18, "0xba100000625a3754423978a60c9317c58a424e3D"),
  preset(1, "UNI", 18, "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984"),
  preset(1, "LDO", 18, "0x5A98FcBEA516Cf06857215779Fd812CA3beF1B32"),
  preset(1, "ENS", 18, "0xC18360217D8F7Ab5e7c516566761Ea12Ce7F9D72"),
  preset(1, "1INCH", 18, "0x111111111117dC0aa78b770fA6A738034120C302"),
  preset(1, "GHO", 18, "0x40D16FC0246aD3160Ccc09B8D0D3A2cD28aE6C2f"),
  preset(1, "RPL", 18, "0xD33526068D116cE69F19A9ee46F0bd304F21A51f"),
  preset(1, "sDAI", 18, "0x83F20F44975D03b1b09e64809B757c47f942BEeA"),
  preset(1, "crvUSD", 18, "0xf939E0A03FB07F59A73314E73794Be0E57ac1b4E"),
  preset(1, "PYUSD", 6, "0x6c3ea9036406852006290770BEdFcAbA0e23A0e8"),
  preset(1, "weETH", 18, "0xCd5fE23C85820F7B72D0926FC9b05b43E359b7ee"),
  preset(1, "osETH", 18, "0xf1C9acDc66974dFB6dEcB12aA385b9cD01190E38"),
  preset(1, "USDe", 18, "0x4c9EDD5852cd905f086C759E8383e09bff1E68B3"),
  preset(1, "ETHx", 18, "0xA35b1B31Ce002FBF2058D22F30f95D405200A15b"),
  preset(1, "sUSDe", 18, "0x9D39A5DE30e57443BfF2A8307A4256c8797A3497"),
  preset(1, "tBTC", 18, "0x18084fbA666a33d37592fA2633fD49a74DD93a88"),
  preset(1, "cbBTC", 8, "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf"),
  preset(1, "USDS", 18, "0xdC035D45d973E3EC169d2276DDab16f1e407384F"),
  preset(1, "rsETH", 18, "0xA1290d69c65A6Fe4DF752f95823fae25cB99e5A7"),
  preset(1, "LBTC", 8, "0x8236a87084f8B84306f72007F36F2618A5634494"),
  preset(1, "RLUSD", 18, "0x8292Bb45bf1Ee4d140127049757C2E0fF06317eD"),
  preset(1, "USDtb", 18, "0xC139190F447e929f090Edeb554D95AbB8b18aC1C"),
  preset(1, "XAUt", 6, "0x68749665FF8D2d112Fa859AA293F07A622782F38"),
  preset(1, "syrupUSDT", 6, "0x356B8d89c1e1239Cbbb9dE4815c39A1474d5BA7D"),
  preset(1, "USDG", 6, "0xe343167631d89B6Ffc58B88d6b7fB0228795491D"),
  // Arbitrum
  preset(42161, "USDC", 6, "0xaf88d065e77c8cC2239327C5EDb3A432268e5831"),
  preset(42161, "LINK", 18, "0xf97f4df75117a78c1A5a0DBb814Af92458539FB4"),
  preset(42161, "DAI", 18, "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1"),
  preset(42161, "WBTC", 8, "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f"),
  preset(42161, "WETH", 18, "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1"),
  preset(42161, "AAVE", 18, "0xba5DdD1f9d7F570dc94a51479a000E3BCE967196"),
  preset(42161, "EURS", 2, "0xD22a58f79e9481D1a88e00c343885A588b34b68B"),
  preset(42161, "wstETH", 18, "0x5979D7b546E38E414F7E9822514be443A4800529"),
  preset(42161, "rETH", 18, "0xEC70Dcb4A1EFa46b8F2D97C310C9c4790ba5ffA8"),
  preset(42161, "LUSD", 18, "0x93b346b6BC2548dA6A1E7d98E9a421B42541425b"),
  preset(42161, "ARB", 18, "0x912CE59144191C1204E64559FE8253a0e49E6548"),
  preset(42161, "weETH", 18, "0x35751007a407ca6FEFfE80b3cB397736D2cf4dbe"),
  preset(42161, "GHO", 18, "0x7dfF72693f6A4149b17e7C6314655f6A9F7c8B33"),
  preset(42161, "tBTC", 18, "0x6c84a8f1c29108F47a79964b5Fe888D4f4D0dE40"),
  // Avalanche C-Chain
  preset(43114, "USDC", 6, "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E"),
  preset(43114, "EURC", 6, "0xC891EB4cbdEFf6e073e859e987815Ed1505c2ACD"),
  preset(43114, "LINK", 18, "0x5947BB275c521040051D82396192181b413227A3"),
  preset(43114, "DAI.e", 18, "0xd586E7F844cEa2F87f50152665BCbc2C279D8d70"),
  preset(43114, "WBTC.e", 8, "0x50b7545627a5162F82A992c33b87aDc75187B218"),
  preset(43114, "WETH.e", 18, "0x49D5c2BdFfac6CE2BFdB6640F4F80f226bc10bAB"),
  preset(43114, "USDT", 6, "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7"),
  preset(43114, "AAVE.e", 18, "0x63a72806098Bd3D9520cC43356dD78afe5D386D9"),
  preset(43114, "WAVAX", 18, "0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7"),
  preset(43114, "sAVAX", 18, "0x2b2C81e08f1Af8835a78Bb2A90AE924ACE0eA4bE"),
  preset(43114, "BTC.b", 8, "0x152b9d0FdC40C096757F570A51E494bd4b943E50"),
  preset(43114, "AUSD", 6, "0x00000000eFE302BEAA2b3e6e1b18d08D69a9012a"),
  preset(43114, "GHO", 18, "0xfc421aD3C883Bf9E7C4f42dE845C4e4405799e73"),
  preset(43114, "USDe", 18, "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34"),
  preset(43114, "sUSDe", 18, "0x211Cc4DD073734dA055fbF44a2b4667d5E5fE5d2"),
  // Base
  preset(8453, "USDC", 6, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"),
  preset(8453, "EURC", 6, "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42"),
  preset(8453, "LINK", 18, "0x88Fb150BDc53A65fe94Dea0c9BA0a6dAf8C6e196"),
  preset(8453, "WETH", 18, "0x4200000000000000000000000000000000000006"),
  preset(8453, "cbETH", 18, "0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22"),
  preset(8453, "wstETH", 18, "0xc1CBa3fCea344f92D9239c08C0568f6F2F0ee452"),
  preset(8453, "weETH", 18, "0x04C0599Ae5A44757c0af6F9eC3b93da8976c150A"),
  preset(8453, "cbBTC", 8, "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf"),
  preset(8453, "GHO", 18, "0x6Bb7a212910682DCFdbd5BCBb3e28FB4E8da10Ee"),
  preset(8453, "LBTC", 8, "0xecAc9C5F704e954931349Da37F60E39f515c11c1"),
  preset(8453, "AAVE", 18, "0x63706e401c06ac8513145b7687A14804d17f814b"),
  preset(8453, "tBTC", 18, "0x236aa50979D5f3De3Bd1Eeb40E81137F22ab794b"),
  preset(8453, "syrupUSDC", 6, "0x660975730059246A68521a3e2FBD4740173100f5"),
  // Berachain
  preset(80094, "LINK", 18, "0x71052BAe71C25C78E37fD12E5ff1101A71d9018F"),
  // BNB Chain
  preset(56, "LINK", 18, "0x404460C6A5EdE2D891e8297795264fDe62ADBB75"),
  preset(56, "CAKE", 18, "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82"),
  preset(56, "WBNB", 18, "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c"),
  preset(56, "BTCB", 18, "0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c"),
  preset(56, "FDUSD", 18, "0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409"),
  preset(56, "wstETH", 18, "0x26c5e01524d2E6280A48F2c50fF6De7e52E9611C"),
  preset(56, "XAUt", 6, "0x21cAef8A43163Eea865baeE23b9C2E327696A3bf"),
  // Celo
  preset(42220, "USDC", 6, "0xcebA9300f2b948710d2653dD7B07f33A8B32118C"),
  preset(42220, "LINK", 18, "0xd07294e6E917e07dfDcee882dd1e2565085C2ae0"),
  preset(42220, "USDT", 6, "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e"),
  preset(42220, "WETH", 18, "0xD221812de1BD094f35587EE8E174B07B6167D9Af"),
  // Core
  preset(1116, "LINK", 18, "0x3902228D6A3d2Dc44731fD9d45FeE6a61c722D0b"),
  // Cronos
  preset(25, "USDC", 6, "0x3D7F2C478aAfdB65542BCB44bCeeC05849999d2D"),
  preset(25, "EURC", 6, "0xA6dE01a2d62C6B5f3525d768f34d276652C554c8"),
  preset(25, "LINK", 18, "0x8c80A01F461f297Df7F9DA3A4f740D7297C8Ac85"),
  // Etherlink
  preset(42793, "LINK", 18, "0x8ce7618E8f8E514d13889283F58FF03B794e6CC3"),
  // Fraxtal
  preset(252, "LINK", 18, "0xd6A6ba37fAaC229B9665E86739ca501401f5a940"),
  // Gnosis
  preset(100, "LINK", 18, "0xE2e73A1c69ecF83F464EFCE6A5be353a37cA09b2"),
  preset(100, "WETH", 18, "0x6A023CCd1ff6F2045C3309768eAd9E68F978f6e1"),
  preset(100, "wstETH", 18, "0x6C76971f98945AE98dD7d4DFcA8711ebea946eA6"),
  preset(100, "GNO", 18, "0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb"),
  preset(100, "WXDAI", 18, "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d"),
  preset(100, "EURe", 18, "0xcB444e90D8198415266c6a2724b7900fb12FC56E"),
  preset(100, "sDAI", 18, "0xaf204776c7245bF4147c2612BF6e5972Ee483701"),
  preset(100, "GHO", 18, "0xfc421aD3C883Bf9E7C4f42dE845C4e4405799e73"),
  // Ink
  preset(57073, "USDC", 6, "0x2D270e6886d130D724215A266106e6832161EAEd"),
  preset(57073, "EURC", 6, "0x7956dB5b0e49d12CF9f1216BBb8f60e2D719A63f"),
  preset(57073, "LINK", 18, "0x71052BAe71C25C78E37fD12E5ff1101A71d9018F"),
  // Kaia
  preset(8217, "USDT", 6, "0xd077A400968890Eacc75cdc901F0356c943e4fDb"),
  // Kava
  preset(2222, "USDT", 6, "0x919C1c267BC06a7039e03fcc2eF738525769109c"),
  // Linea
  preset(59144, "USDC", 6, "0x176211869cA2b568f2A7D4EE941E073a821EE1ff"),
  preset(59144, "LINK", 18, "0xa18152629128738a5c081eb226335FEd4B9C95e9"),
  preset(59144, "WETH", 18, "0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f"),
  preset(59144, "WBTC", 8, "0x3aAB2285ddcDdaD8edf438C1bAB47e1a9D05a9b4"),
  preset(59144, "wstETH", 18, "0xB5beDd42000b71FddE22D3eE8a79Bd49A568fC8F"),
  preset(59144, "weETH", 18, "0x1Bf74C010E6320bab11e2e5A532b5AC15e0b8aA6"),
  // Mantle
  preset(5000, "WETH", 18, "0xdEAddEaDdeadDEadDEADDEAddEADDEAddead1111"),
  preset(5000, "WMNT", 18, "0x78c1b0C915c4FAA5FffA6CAbf0219DA63d7f4cb8"),
  preset(5000, "USDe", 18, "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34"),
  preset(5000, "sUSDe", 18, "0x211Cc4DD073734dA055fbF44a2b4667d5E5fE5d2"),
  preset(5000, "FBTC", 8, "0xC96dE26018A54D51c097160568752c4E3BD6C364"),
  preset(5000, "GHO", 18, "0xfc421aD3C883Bf9E7C4f42dE845C4e4405799e73"),
  // Metis
  preset(1088, "LINK", 18, "0xd2FE54D1E5F568eB710ba9d898Bf4bD02C7c0353"),
  // Monad
  preset(143, "USDC", 6, "0x754704Bc059F8C67012fEd69BC8A327a5aafb603"),
  preset(143, "LINK", 18, "0x76f257B1DDA5cC71bee4eF637Fbdde4C801310A9"),
  preset(143, "USDe", 18, "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34"),
  preset(143, "AUSD", 6, "0x00000000eFE302BEAA2b3e6e1b18d08D69a9012a"),
  preset(143, "WETH", 18, "0xEE8c0E9f1BFFb4Eb878d8f15f368A02a35481242"),
  preset(143, "cbBTC", 8, "0xd18B7EC58Cdf4876f6AFebd3Ed1730e4Ce10414b"),
  preset(143, "wstETH", 18, "0x10Aeaf63194db8d453d4D85a06E5eFE1dd0b5417"),
  preset(143, "weETH", 18, "0xA3D68b74bF0528fdD07263c60d6488749044914b"),
  preset(143, "sUSDe", 18, "0x211Cc4DD073734dA055fbF44a2b4667d5E5fE5d2"),
  preset(143, "GHO", 18, "0xfc421aD3C883Bf9E7C4f42dE845C4e4405799e73"),
  // Moonbeam
  preset(1284, "LINK", 18, "0x012414A392F9FA442a3109f1320c439C45518aC3"),
  // Moonriver
  preset(1285, "LINK", 18, "0x8b12Ac23BFe11cAb03a634C1F117D64a7f2cFD3e"),
  // OP Mainnet
  preset(10, "USDC", 6, "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85"),
  preset(10, "LINK", 18, "0x350a791Bfc2C21F9Ed5d10980Dad2e2638ffa7f6"),
  preset(10, "DAI", 18, "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1"),
  preset(10, "WBTC", 8, "0x68f180fcCe6836688e9084f035309E29Bf0A2095"),
  preset(10, "WETH", 18, "0x4200000000000000000000000000000000000006"),
  preset(10, "AAVE", 18, "0x76FB31fb4af56892A25e32cFC43De717950c9278"),
  preset(10, "OP", 18, "0x4200000000000000000000000000000000000042"),
  preset(10, "wstETH", 18, "0x1F32b1c2345538c0c6f582fCB022739c4A194Ebb"),
  preset(10, "LUSD", 18, "0xc40F949F8a4e094D1b49a23ea9241D289B7b2819"),
  preset(10, "rETH", 18, "0x9Bcef72be871e61ED4fBbc7630889beE758eb81D"),
  // Polygon PoS
  preset(137, "USDC", 6, "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359"),
  preset(137, "LINK", 18, "0xb0897686c545045aFc77CF20eC7A532E3120E0F1"),
  preset(137, "DAI", 18, "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063"),
  preset(137, "WBTC", 8, "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6"),
  preset(137, "WETH", 18, "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619"),
  preset(137, "AAVE", 18, "0xD6DF932A45C0f255f85145f286eA0b292B21C90B"),
  preset(137, "WPOL", 18, "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270"),
  preset(137, "CRV", 18, "0x172370d5Cd63279eFa6d502DAB29171933a610AF"),
  preset(137, "SUSHI", 18, "0x0b3F868E0BE5597D5DB7fEB59E1CADBb0fdDa50a"),
  preset(137, "GHST", 18, "0x385Eeac5cB85A38A9a07A70c73e0a3271CfB54A7"),
  preset(137, "BAL", 18, "0x9a71012B13CA4d3D0Cdc72A177DF3ef03b0E76A3"),
  preset(137, "EURS", 2, "0xE111178A87A3BFf0c8d18DECBa5798827539Ae99"),
  preset(137, "wstETH", 18, "0x03b54A6e9a984069379fae1a4fC4dBAE93B3bCCD"),
  // Scroll
  preset(534352, "LINK", 18, "0x548C6944cba02B9D1C0570102c89de64D258d3Ac"),
  preset(534352, "WETH", 18, "0x5300000000000000000000000000000000000004"),
  preset(534352, "wstETH", 18, "0xf610A9dfB7C89644979b4A0f27063E9e7d7Cda32"),
  preset(534352, "weETH", 18, "0x01f0a31698C4d065659b9bdC21B3610292a1c506"),
  preset(534352, "SCR", 18, "0xd29687c813D741E2F938F4aC377128810E217b1b"),
  // Sei
  preset(1329, "USDC", 6, "0xe15fC38F6D8c56aF07bbCBe3BAf5708A2Bf42392"),
  // Sonic
  preset(146, "USDC", 6, "0x29219dd400f2Bf60E5a23d13Be72B486D4038894"),
  preset(146, "WETH", 18, "0x50c42dEAcD8Fc9773493ED674b675bE577f2634b"),
  preset(146, "wS", 18, "0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38"),
  preset(146, "stS", 18, "0xE5DA20F15420aD15DE0fa650600aFc998bbE3955"),
  // Soneium
  preset(1868, "WETH", 18, "0x4200000000000000000000000000000000000006"),
  // Unichain
  preset(130, "USDC", 6, "0x078D782b760474a361dDA0AF3839290b0EF57AD6"),
  preset(130, "LINK", 18, "0xEF66491eab4bbB582c57b14778afd8dFb70D8A1A"),
  // World Chain
  preset(480, "USDC", 6, "0x79A02482A880bCE3F13e09Da970dC34db4CD24d1"),
  preset(480, "EURC", 6, "0x1C60ba0A0eD1019e8Eb035E6daF4155A5cE2380B"),
  preset(480, "LINK", 18, "0x915b648e994d5f31059B38223b9fbe98ae185473"),
  // X Layer
  preset(196, "USDC", 6, "0xB6CEceAB302E2E4948951eE7843FC24E92933061"),
  preset(196, "LINK", 18, "0x8aF9711B44695a5A081F25AB9903DDB73aCf8FA9"),
  preset(196, "USDG", 6, "0x4ae46a509F6b1D9056937BA4500cb143933D2dc8"),
  preset(196, "WOKB", 18, "0xe538905cf8410324e03A5A23C1c177a474D59b2b"),
  preset(196, "GHO", 18, "0xDe6539018B095353A40753Dc54C91C68c9487D4E"),
  preset(196, "USDe", 18, "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34"),
  // ZKsync Era
  preset(324, "USDC", 6, "0x1d17CBcF0D6D143135aE902365D2E5e2A16538D4"),
  preset(324, "LINK", 18, "0x52869bae3E091e36b0915941577F2D47d8d8B534"),
  preset(324, "WETH", 18, "0x5AEa5775959fBC2557Cc8789bC1bf90A239D9a91"),
  preset(324, "wstETH", 18, "0x703b52F2b28fEbcB60E1372858AF5b18849FE867"),
  preset(324, "ZK", 18, "0x5A7d6b2F92C77FAD6CCaBd7EE0624E64907Eaf3E"),
  preset(324, "weETH", 18, "0xc1Fa6E2E8667d9bE0Ca938a54c7E0285E9Df924a"),
  preset(324, "sUSDe", 18, "0xAD17Da2f6Ac76746EF261E835C50b2651ce36DA8"),
]);
