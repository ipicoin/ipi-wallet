use super::amounts::units;
use num_bigint::BigUint;
use rom::{Action, Builder, Input, Resource};
use std::collections::BTreeSet;

const SKEW_MS: u64 = 30_000;
pub(super) const LIMIT: u64 = 100;

#[derive(Clone, Resource)]
#[resource(name = "checkout-terms")]
struct Checkout {
    issue: Option<String>,
}

#[derive(Clone, Input)]
struct Terms {
    buyer: bool,
    self_payment: bool,
    chain: bool,
    denomination: bool,
    products: Vec<String>,
    owned: Vec<bool>,
    prices: Vec<String>,
    total: String,
}

const VALIDATE: Action<Checkout, Terms> = Action::new("validate", |row, t| {
    let count = t.products.len();
    let sum = t
        .prices
        .iter()
        .try_fold(BigUint::default(), |acc, p| units(p).map(|n| acc + n))?;
    row.issue = match () {
        _ if !t.buyer || t.self_payment => Some("wrong buyer or self-payment"),
        _ if !t.chain || !t.denomination => Some("wrong chain or denomination"),
        _ if !(1..=32).contains(&count) || t.prices.len() != count || t.owned.len() != count => {
            Some("invalid checkout evidence")
        }
        _ if t.products.iter().collect::<BTreeSet<_>>().len() != count => Some("duplicate product"),
        _ if t.owned.contains(&false) => Some("unexpected product owner"),
        _ if sum == BigUint::default() || sum.to_string() != t.total => {
            Some("product total mismatch")
        }
        _ => None,
    }
    .map(String::from);
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Window {
    now: u64,
    created: u64,
    expires: u64,
}

const SIGN: Action<Checkout, Window> = Action::new("sign", |row, t| {
    let lifetime = t.expires.saturating_sub(t.created);
    let valid = (300_000..=900_000).contains(&lifetime)
        && t.created <= t.now.saturating_add(SKEW_MS)
        && t.now < t.expires;
    row.issue = (!valid).then(|| "request expired or outside its validity window".into());
    Ok(vec![])
});

#[derive(Clone, Input)]
struct History {
    duplicate: bool,
    count: u64,
}

const SUBMIT: Action<Checkout, History> = Action::new("submit", |row, h| {
    row.issue = match (h.duplicate, h.count) {
        (true, _) => {
            Some("Checkout already submitted. Check the original transaction below.".into())
        }
        (_, LIMIT..) => Some(format!(
            "The session limit of {LIMIT} checkout receipts has been reached"
        )),
        _ => None,
    };
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Replay {
    unused: Vec<bool>,
}

const REPLAY: Action<Checkout, Replay> = Action::new("replay", |row, r| {
    row.issue =
        (r.unused != [true; 5]).then(|| "request already used or replay status unavailable".into());
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Products {
    active: Vec<bool>,
    transferable: Vec<bool>,
    matching: Vec<bool>,
}

const PRODUCTS: Action<Checkout, Products> = Action::new("products", |row, p| {
    let count = p.active.len();
    let valid = (1..=32).contains(&count)
        && [&p.active, &p.transferable, &p.matching]
            .iter()
            .all(|v| v.len() == count && !v.contains(&false));
    row.issue = (!valid).then(|| "product unavailable or ownership changed".into());
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Receipt {
    count: u64,
    settlements: Vec<bool>,
    payments: Vec<bool>,
    transfers: Vec<u64>,
}

const RECEIPT: Action<Checkout, Receipt> = Action::new("receipt", |row, r| {
    let transfers: BTreeSet<_> = r.transfers.iter().copied().collect();
    row.issue = match () {
        _ if r.settlements.len() > 1 || r.settlements.contains(&false) => {
            Some("settlement event mismatch")
        }
        _ if r.payments.len() > 1 || r.payments.contains(&false) => Some("payment event mismatch"),
        _ if transfers.len() != r.transfers.len()
            || transfers.iter().any(|id| !(1..=r.count).contains(id)) =>
        {
            Some("ownership event mismatch")
        }
        _ if !(1..=32).contains(&r.count)
            || r.settlements.is_empty()
            || r.payments.is_empty()
            || transfers.len() as u64 != r.count =>
        {
            Some("incomplete settlement receipt")
        }
        _ => None,
    }
    .map(String::from);
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Settlement {
    time: u64,
    created: u64,
    expires: u64,
    height: bool,
    products: bool,
    settled: bool,
    matching: bool,
}

const SETTLE: Action<Checkout, Settlement> = Action::new("settle", |row, s| {
    let valid = s.height
        && s.products
        && s.settled
        && s.matching
        && s.time >= s.created.saturating_sub(SKEW_MS)
        && s.time <= s.expires.saturating_add(SKEW_MS);
    row.issue = (!valid).then(|| "on-chain settlement differs from the signed request".into());
    Ok(vec![])
});

pub fn register(builder: Builder) -> Builder {
    builder.resource(
        crate::resource::<Checkout>()
            .action(VALIDATE)
            .action(SIGN)
            .action(SUBMIT)
            .action(REPLAY)
            .action(PRODUCTS)
            .action(RECEIPT)
            .action(SETTLE),
    )
}
