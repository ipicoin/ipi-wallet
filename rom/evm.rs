//! EVM fee limits. RPC adapters provide observations, never a fee policy.
use super::amounts::units;
use num_bigint::BigUint;
use rom::{Action, Builder, Error, Input, Resource};
use std::collections::BTreeMap;

// (chain ID, ceiling, maximum tip, minimum tip) in gwei. Zero maximum tip
// denotes a legacy gas price. Other networks are read-only.
const POLICIES: &[(u64, u64, u64, u64)] = &[
    (56, 10, 0, 0),
    (1116, 150, 0, 0),
    (2222, 10, 0, 0),
    (8217, 100, 0, 0),
    (42161, 1, 0, 0),
    (42793, 5, 0, 0),
    (1, 100, 5, 0),
    (137, 500, 150, 25),
    (43114, 150, 10, 0),
    (100, 100, 5, 0),
    (14, 2000, 10, 0),
    (25, 1000, 20, 0),
    (143, 500, 20, 0),
    (146, 250, 10, 0),
    (1030, 100, 50, 0),
    (1329, 250, 10, 0),
    (59144, 5, 2, 0),
    (80094, 50, 5, 0),
];

#[derive(Clone, Resource, Default)]
#[resource(name = "evm-fees")]
struct Fees {
    models: BTreeMap<String, String>,
    price: String,
    priority: String,
    required: String,
    issue: Option<String>,
}

const MODELS: Action<Fees, ()> = Action::new("models", |r, ()| {
    r.models = POLICIES
        .iter()
        .map(|&(chain, _, tip, _)| {
            let model = if tip == 0 {
                "legacy"
            } else if chain == 59144 {
                "linea"
            } else {
                "dynamic"
            };
            (chain.to_string(), model.into())
        })
        .collect();
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Quote {
    chain: u64,
    latest: String,
    next: String,
    tip: String,
    estimate: Option<String>,
}

fn gwei(n: u64) -> BigUint {
    BigUint::from(n * 1_000_000_000)
}

const QUOTE: Action<Fees, Quote> = Action::new("quote", |r, q| {
    let &(_, cap, max_tip, min_tip) = POLICIES
        .iter()
        .find(|p| p.0 == q.chain)
        .ok_or(Error::Denied)?;
    *r = Fees::default();
    let latest = units(&q.latest)?;
    let next = units(&q.next)?;
    let priority = units(&q.tip)?.max(gwei(min_tip));
    let zero = BigUint::default();
    let required = &next + &priority;
    let limit = gwei(cap);
    // Cronos can charge the full ceiling. Flare and Polygon may trim the
    // optional headroom, but never the fee actually required.
    let price = match q.chain {
        _ if max_tip == 0 => next.clone(),
        25 => required.clone(),
        14 | 137 => (&required + &next).min(limit.clone()),
        _ => &required + &next,
    };
    let invalid = next == zero || priority == zero || priority > gwei(max_tip);
    r.issue = if max_tip == 0 {
        (next == zero || price > limit || priority != zero)
            .then_some("Gas price outside wallet limits")
    } else if q.chain == 59144 {
        let estimate = q
            .estimate
            .as_deref()
            .map(units)
            .transpose()?
            .unwrap_or_default();
        (invalid || estimate < BigUint::from(21_000u32) || price > limit)
            .then_some("Linea fee quote outside wallet limits")
    } else if invalid || latest == zero {
        Some("EVM fee quote outside wallet limits")
    } else {
        (required > price || price > limit).then_some("EVM maximum fee exceeds the wallet limit")
    }
    .map(String::from);
    r.price = price.to_string();
    r.priority = priority.to_string();
    r.required = required.to_string();
    Ok(vec![])
});

#[derive(Clone, Resource)]
#[resource(name = "evm-payments")]
struct Payment {
    nonce: String,
    gas: String,
    price: String,
    priority: String,
    fee: String,
    issue: Option<String>,
}

#[derive(Clone, Input)]
struct Budget {
    chain: u64,
    token: bool,
    value: String,
    balance: String,
    available: String,
    nonce: String,
    pending: String,
    estimate: String,
    required: String,
    price: String,
    priority: String,
    symbol: String,
}

const PLAN: Action<Payment, Budget> = Action::new("plan", |p, b| {
    let rollup = match (b.chain, b.token) {
        (42161, true) => Some(250_000u32),
        (42161, false) => Some(100_000),
        (42793, true) => Some(2_000_000),
        (42793, false) => Some(1_000_000),
        _ => None,
    };
    let native = BigUint::from(21_000u32);
    let estimate = units(&b.estimate)?;
    let gas = if b.token || rollup.is_some() {
        (&estimate * 5u32 + 3u32) / 4u32
    } else {
        native.clone()
    };
    let balance = units(&b.balance)?.min(units(&b.available)?);
    let fee = &gas * units(&b.price)?;
    let value = units(&b.value)?;
    let required_gas = if rollup.is_some() { &estimate } else { &gas };
    p.issue = if b.nonce != b.pending || units(&b.nonce)? > BigUint::from(9_007_199_254_740_991u64)
    {
        Some("Unsupported nonce or pending EVM transaction".into())
    } else if rollup.is_some_and(|max| estimate <= native || gas > BigUint::from(max)) {
        Some("Rollup gas estimate outside wallet limits".into())
    } else if rollup.is_none() && b.token && (estimate < native || gas > BigUint::from(150_000u32))
    {
        Some("Token gas estimate outside wallet limits".into())
    } else if rollup.is_none() && !b.token && estimate != native {
        Some("Unsupported native transfer gas estimate".into())
    } else if !p.nonce.is_empty() {
        (b.nonce != p.nonce
            || balance < value + units(&p.fee)?
            || units(&b.required)? > units(&p.price)?
            || required_gas > &units(&p.gas)?
            || (b.chain == 59144 && units(&b.priority)? > units(&p.priority)?))
        .then(|| "Nonce, balance or fees changed. Review again.".into())
    } else if balance < value + &fee {
        Some(format!(
            "Insufficient {} for transfer and maximum fee",
            b.symbol
        ))
    } else {
        p.nonce = b.nonce;
        p.gas = gas.to_string();
        p.price = b.price;
        p.priority = b.priority;
        p.fee = fee.to_string();
        None
    };
    Ok(vec![])
});

pub fn register(builder: Builder) -> Builder {
    builder
        .resource(crate::resource::<Fees>().action(MODELS).action(QUOTE))
        .resource(crate::resource::<Payment>().action(PLAN))
}
