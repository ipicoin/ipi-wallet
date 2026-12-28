//! Native transfer policy. Only numeric observations and local comparison results enter ROM.
use super::amounts::units;
use num_bigint::BigUint;
use rom::{Action, Builder, Error, Input, Resource};

#[derive(Clone, Resource, Default)]
#[resource(name = "native-payments")]
struct Plan {
    fee: String,
    reserve: String,
    deadline: String,
    gas: u64,
    issue: Option<String>,
}

impl Plan {
    fn require(&mut self, ok: bool, message: &str) {
        if !ok && self.issue.is_none() {
            self.issue = Some(message.into());
        }
    }
}

#[derive(Clone, Input)]
struct Amount {
    network: String,
    value: String,
}

const AMOUNT: Action<Plan, Amount> = Action::new("amount", |p, a| {
    let (limit, message) = match a.network.as_str() {
        "cosmos" => (u128::MAX, "Invalid Cosmos amount"),
        "tron" => (i64::MAX as u128, "Invalid TRX amount"),
        "xrp" => (100_000_000_000_000_000, "Invalid XRP amount"),
        _ => return Err(Error::Denied),
    };
    p.require(
        a.value
            .parse::<u128>()
            .is_ok_and(|n| n > 0 && n <= limit && n.to_string() == a.value),
        message,
    );
    Ok(vec![])
});

const BLOCK_WINDOW: u64 = 60;
const MIN_GAS: u64 = 100_000;
const MAX_GAS: u64 = 400_000;

const COSMOS_HEIGHT: Action<Plan, String> = Action::new("cosmos-height", |p, height| {
    match height.parse::<u64>() {
        Ok(n) if n > 0 && n <= i64::MAX as u64 - BLOCK_WINDOW => {
            p.deadline = (n + BLOCK_WINDOW).to_string()
        }
        _ => p.issue = Some("Invalid Cosmos block height".into()),
    }
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Cosmos {
    amount: String,
    balance: String,
    price: String,
    used: Option<String>,
}

const COSMOS: Action<Plan, Cosmos> = Action::new("cosmos", |p, c| {
    // Simulate with the floor, then sign with 40% headroom. Round up in base units.
    p.gas = match c.used {
        None => MIN_GAS,
        Some(v) => match v.parse::<u64>() {
            Ok(used @ 1..=MAX_GAS) => (used * 14).div_ceil(10).max(MIN_GAS),
            _ => {
                p.issue =
                    Some("Cannot simulate this Cosmos transfer within the wallet gas limit".into());
                return Ok(vec![]);
            }
        },
    };
    p.require(p.gas <= MAX_GAS, "Simulation exceeds the wallet gas limit");
    let (whole, fraction) = match c.price.split_once('.') {
        None => (c.price.as_str(), ""),
        Some((w, f)) if !f.is_empty() => (w, f),
        _ => ("", ""),
    };
    if !(1..=20).contains(&whole.len()) || fraction.len() > 18 {
        p.issue = Some("Invalid Cosmos fee policy".into());
        return Ok(vec![]);
    }
    let scale = BigUint::from(10u32).pow(fraction.len() as u32);
    let price = units(&format!("{whole}{fraction}"))?;
    if price == BigUint::from(0u32) {
        p.issue = Some("Missing Cosmos fee policy".into());
        return Ok(vec![]);
    }
    let fee = (price * p.gas + &scale - 1u32) / scale;
    p.require(
        units(&c.balance)? >= units(&c.amount)? + &fee,
        "Insufficient balance for amount and fee",
    );
    p.fee = fee.to_string();
    Ok(vec![])
});

#[derive(Clone, Input)]
struct CosmosCheck {
    account_unchanged: bool,
    initial: String,
    current: String,
    balance: String,
    amount: String,
    fee: String,
}

const COSMOS_CHECK: Action<Plan, CosmosCheck> = Action::new("cosmos-check", |p, c| {
    let prior = units(&c.initial)?;
    let now = units(&c.current)?;
    p.require(
        c.account_unchanged && now >= prior && now + 2u32 <= prior + BLOCK_WINDOW,
        "Cosmos account or block changed. Review again.",
    );
    p.require(
        units(&c.balance)? >= units(&c.amount)? + units(&c.fee)?,
        "Insufficient balance for amount and fee",
    );
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Simulation {
    used: String,
    limit: u64,
}

const SIMULATION: Action<Plan, Simulation> = Action::new("cosmos-gas", |p, s| {
    p.require(
        s.used
            .parse::<u64>()
            .is_ok_and(|n| n > 0 && n <= s.limit.min(MAX_GAS)),
        "Gas estimate changed. Review again.",
    );
    Ok(vec![])
});

#[derive(Clone, Input)]
struct TronBlock {
    now: u64,
    timestamp: u64,
    height: u64,
    anchor_time: u64,
    anchor_height: u64,
    same_anchor: Option<bool>,
}

const TRON_BLOCK: Action<Plan, TronBlock> = Action::new("tron-block", |p, b| {
    let lag = if b.same_anchor.is_some() {
        240_000
    } else {
        120_000
    };
    p.require(
        b.same_anchor != Some(false)
            && b.timestamp.saturating_sub(b.now) <= 10_000
            && b.now.saturating_sub(b.timestamp) <= 30_000
            && (1..=lag).contains(&b.timestamp.saturating_sub(b.anchor_time))
            && (1..=100).contains(&b.height.saturating_sub(b.anchor_height)),
        "Stale or changed TRON reference block",
    );
    p.deadline = b
        .timestamp
        .checked_add(120_000)
        .ok_or(Error::Denied)?
        .to_string();
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Tron {
    bytes: u64,
    price: String,
    amount: String,
    available: String,
    confirmed: String,
    prior_price: Option<String>,
    expiration: u64,
    height: u64,
    timestamp: u64,
    initial_height: u64,
    initial_timestamp: u64,
}

const TRON: Action<Plan, Tron> = Action::new("tron", |p, t| {
    // Stop approval 30 seconds before the encoded transaction expiration.
    p.deadline = t
        .expiration
        .checked_sub(30_000)
        .ok_or(Error::Denied)?
        .to_string();
    p.gas = t.bytes.checked_add(64).ok_or(Error::Denied)?;
    let fee = units(&t.price)? * p.gas;
    let sufficient = units(&t.available)?.min(units(&t.confirmed)?) >= units(&t.amount)? + &fee;
    if let Some(price) = t.prior_price {
        p.require(
            t.height >= t.initial_height
                && t.timestamp >= t.initial_timestamp
                && price == t.price
                && sufficient,
            "TRON state changed. Review again.",
        );
    }
    p.require(
        fee <= BigUint::from(300_000u32),
        "TRON bandwidth cost exceeds the wallet limit",
    );
    p.require(
        sufficient,
        "Insufficient TRX for the amount and estimated bandwidth cost",
    );
    p.fee = fee.to_string();
    Ok(vec![])
});

#[derive(Clone, Input)]
struct XrpLedger {
    index: u64,
    age_ms: i64,
}

const XRP_LEDGER: Action<Plan, XrpLedger> = Action::new("xrp-ledger", |p, l| {
    p.require(
        (-15_000..=60_000).contains(&l.age_ms) && (1..=u32::MAX as u64 - 30).contains(&l.index),
        "Invalid or stale XRP Ledger checkpoint",
    );
    p.deadline = l.index.saturating_add(30).to_string();
    Ok(vec![])
});

#[derive(Clone, Input)]
struct OpenLedger {
    index: u64,
    open: u64,
}

const OPEN: Action<Plan, OpenLedger> = Action::new("xrp-open", |p, l| {
    p.require(
        (1..=5).contains(&l.open.saturating_sub(l.index)),
        "XRP Ledger state changed. Review again.",
    );
    Ok(vec![])
});

#[derive(Clone, Input)]
struct XrpFee {
    base: String,
    quoted_base: String,
    minimum: String,
    fee: String,
}

const XRP_FEE: Action<Plan, XrpFee> = Action::new("xrp-fee", |p, q| {
    let fee = units(&q.fee)?;
    p.require(
        q.base == q.quoted_base
            && fee >= units(&q.base)?
            && fee >= units(&q.minimum)?
            && fee <= BigUint::from(1000u32),
        "XRP fee quote outside wallet limits",
    );
    p.fee = q.fee;
    Ok(vec![])
});

#[derive(Clone, Input)]
struct XrpFunds {
    amount: String,
    fee: String,
    reserve: String,
    increment: String,
    owners: u64,
    flags: u64,
    destination_flags: u64,
    has_tag: bool,
    unchanged: bool,
    balance: String,
    pending: String,
}

const XRP_FUNDS: Action<Plan, XrpFunds> = Action::new("xrp-funds", |p, x| {
    p.require(x.unchanged, "Pending XRP account changes. Review again.");
    p.require(x.flags & 0x0010_0000 == 0, "XRP master key is disabled");
    p.require(
        x.destination_flags & (0x0100_0000 | 0x0008_0000) == 0,
        "XRP destination restricts deposits",
    );
    p.require(
        x.has_tag || x.destination_flags & 0x0002_0000 == 0,
        "This XRP account requires a destination tag",
    );
    let reserve = units(&x.reserve)? + units(&x.increment)? * x.owners;
    let required = units(&x.amount)? + units(&x.fee)? + &reserve;
    p.require(
        units(&x.balance)?.min(units(&x.pending)?) >= required,
        "Insufficient XRP after account reserve and fee",
    );
    p.reserve = reserve.to_string();
    Ok(vec![])
});

#[derive(Clone, Input)]
struct XrpCheck {
    same_sequence: bool,
    same_hash: bool,
    fee: String,
    prior_fee: String,
    reserve: String,
    prior_reserve: String,
    index: u64,
    prior_index: u64,
    open: u64,
    last: u64,
}

const XRP_CHECK: Action<Plan, XrpCheck> = Action::new("xrp-check", |p, x| {
    p.require(
        x.same_sequence
            && x.fee == x.prior_fee
            && x.reserve == x.prior_reserve
            && x.index >= x.prior_index
            && (x.index != x.prior_index || x.same_hash)
            && x.open < x.last,
        "XRP sequence, fee, reserve or ledger changed. Review again.",
    );
    Ok(vec![])
});

pub fn register(builder: Builder) -> Builder {
    builder.resource(
        crate::resource::<Plan>()
            .action(AMOUNT)
            .action(COSMOS_HEIGHT)
            .action(COSMOS)
            .action(COSMOS_CHECK)
            .action(SIMULATION)
            .action(TRON_BLOCK)
            .action(TRON)
            .action(XRP_LEDGER)
            .action(OPEN)
            .action(XRP_FEE)
            .action(XRP_FUNDS)
            .action(XRP_CHECK),
    )
}
