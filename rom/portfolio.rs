//! Offline Overview selections. The adapter verifies EIP-55 and redacts labels,
//! balances, owner and provider details. Indices refer to local then incoming IDs.
use rom::{Action, Builder, Input, Resource};
use std::collections::BTreeSet;

const MAX: usize = 2048;
const BASE: [&str; 2] = ["bitcoin", "evm-1"];

#[derive(Clone, Resource, Default)]
#[resource(name = "wallet-portfolios")]
struct Portfolio {
    selected: Vec<u64>,
    visible: Vec<u64>,
    custom: Vec<u64>,
    existing: Vec<u64>,
    issue: Option<String>,
}

#[derive(Clone, Input)]
struct Request {
    operation: String,
    local: Vec<String>,
    incoming: Vec<String>,
    networks: Vec<String>,
    native: Vec<String>,
    presets: Vec<String>,
    checked: Option<String>,
    format: String,
    version: u64,
    same_card: bool,
}

fn valid(id: &str, native: &[String]) -> bool {
    let (key, contract) = id.split_once(':').map_or((id, None), |(n, c)| (n, Some(c)));
    if contract.is_none() && BASE.contains(&key) {
        return false;
    }
    let Some(chain) = key.strip_prefix("evm-") else {
        return contract.is_none() && native.iter().any(|n| n == key);
    };
    if chain.starts_with('0')
        || !chain.bytes().all(|n| n.is_ascii_digit())
        || !chain
            .parse::<u64>()
            .is_ok_and(|n| n <= 9_007_199_254_740_991)
    {
        return false;
    }
    // Skip reserved contract addresses.
    match contract {
        None => true,
        Some(c) => {
            c.len() == 42
                && c.starts_with("0x")
                && c[2..].bytes().all(|v| v.is_ascii_hexdigit())
                && c[2..38].bytes().any(|v| v != b'0')
        }
    }
}

fn review(input: Request) -> Result<Portfolio, &'static str> {
    let mut result = Portfolio::default();
    let op = input.operation.as_str();
    let importing = matches!(op, "preview" | "merge");
    if importing {
        if input.format != "ipi-wallet-portfolio" || input.version != 1 {
            return Err("Unsupported account list file");
        }
        if !input.same_card {
            return Err("Account list belongs to a different IPI Card");
        }
    } else if !matches!(op, "read" | "add" | "remove" | "export") {
        return Err("Invalid account list operation");
    }
    if (!importing && matches!(op, "read" | "export") && !input.incoming.is_empty())
        || input.incoming.len() > MAX
        || (matches!(op, "add" | "remove") && input.incoming.len() != 1)
        || (op == "export" && input.local.len() > MAX)
    {
        return Err("Invalid account list size");
    }

    let mut seen = BTreeSet::new();
    let mut additions = BTreeSet::new();
    let local_count = input.local.len();
    let networks: BTreeSet<_> = input.networks.iter().map(String::as_str).collect();
    let presets: BTreeSet<_> = input.presets.iter().collect();
    for (index, id) in input.local.iter().chain(&input.incoming).enumerate() {
        let local = index < local_count;
        let strict = !local || op == "export";
        if local && local_count > MAX {
            continue;
        }
        if !valid(id, &input.native) {
            if strict {
                return Err("Invalid account list entry");
            }
            continue;
        }
        let (network, token) = id
            .split_once(':')
            .map_or((id.as_str(), false), |(k, _)| (k, true));
        let available = networks.contains(network);
        let custom = token && !presets.contains(id);
        let index = index as u64;
        if local {
            if !seen.insert(id) {
                if strict {
                    return Err("Duplicate account in the list");
                }
                continue;
            }
            if op == "preview" || (op == "remove" && id == &input.incoming[0]) {
                continue;
            }
        } else {
            if !available {
                return Err("Account unavailable in this wallet");
            }
            if !additions.insert(id) {
                return Err("Duplicate account in the list");
            }
            if op == "remove" {
                continue;
            }
            if op == "add" && custom && input.checked.as_ref() != Some(id) {
                return Err("Check this token balance first");
            }
            if seen.contains(id) {
                if op != "preview" {
                    continue;
                }
                result.existing.push(index);
            }
        }
        result.selected.push(index);
        if available {
            result.visible.push(index);
            if custom {
                result.custom.push(index);
            }
        }
    }
    if result.selected.len() > MAX {
        return Err("Too many accounts in Overview");
    }
    Ok(result)
}

const REVIEW: Action<Portfolio, Request> = Action::new("review", |out, input| {
    *out = review(input).unwrap_or_else(|issue| Portfolio {
        issue: Some(issue.into()),
        ..Portfolio::default()
    });
    Ok(vec![])
});

#[derive(Clone, Resource, Default)]
#[resource(name = "wallet-asset-access")]
struct Access {
    ready: bool,
    base: Vec<String>,
    transfers: Vec<String>,
}

#[derive(Clone, Input)]
struct Profile {
    chain: String,
    profile: String,
    same_reader: bool,
    installed: bool,
    initialized: bool,
    public_key: bool,
    address: bool,
    salt: bool,
    supported: bool,
    recovery: bool,
    blocked: bool,
}

const PROFILE: Action<Access, Profile> = Action::new("profile", |out, p| {
    *out = Access::default();
    out.ready = p.installed
        && p.initialized
        && p.public_key
        && p.address
        && p.salt
        && p.same_reader
        && p.supported
        && p.recovery
        && !p.blocked
        && matches!(p.chain.as_str(), "ethereum" | "bitcoin")
        && p.profile == format!("{}-mainnet-v2", p.chain);
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Catalogue {
    enabled: Vec<String>,
    native: Vec<String>,
    watch: Vec<String>,
    presets: Vec<String>,
}

// Preview eligibility is independent from whether broadcasting is enabled.
// Unknown contracts and external watch targets never enter this list.
const CATALOGUE: Action<Access, Catalogue> = Action::new("catalogue", |out, c| {
    *out = Access::default();
    out.base = BASE.map(String::from).to_vec();
    out.transfers.push("bitcoin".into());
    out.transfers
        .extend(c.native.into_iter().filter(|n| c.watch.contains(n)));
    out.transfers.extend(c.presets.into_iter().filter(|id| {
        id.split_once(':')
            .is_some_and(|(key, _)| c.enabled.iter().any(|n| n == key))
            && valid(id, &[])
    }));
    out.transfers.extend(c.enabled);
    Ok(vec![])
});

pub fn register(builder: Builder) -> Builder {
    builder
        .resource(crate::resource::<Portfolio>().action(REVIEW))
        .resource(
            crate::resource::<Access>()
                .action(PROFILE)
                .action(CATALOGUE),
        )
}
