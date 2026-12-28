//! One confirmed input, optional change. Funding transactions, scripts,
//! and actual outpoints stay with the chain adapters.
use rom::{Action, Builder, Error, Input, Resource};

#[derive(Clone, Resource)]
#[resource(name = "utxo-payments")]
struct Plan {
    index: Option<u64>,
    size: u64,
    fee: u64,
    change: u64,
    rate: u64,
    valid: bool,
}

#[derive(Clone, Input)]
struct Funds {
    values: Vec<u64>,
    amount: String,
    minimum: u64,
    maximum: u64,
    single: u64,
    double: u64,
}

const SELECT: Action<Plan, Funds> = Action::new("select", |p, f| {
    let amount = f.amount.parse::<u64>().map_err(|_| Error::Denied)?;
    if !(f.minimum..=f.maximum).contains(&amount)
        || p.rate == 0
        || f.single == 0
        || f.double <= f.single
    {
        return Err(Error::Denied);
    }
    let one = f.single.checked_mul(p.rate).ok_or(Error::Denied)?;
    let two = f.double.checked_mul(p.rate).ok_or(Error::Denied)?;
    let selected = f
        .values
        .iter()
        .copied()
        .enumerate()
        .filter_map(|(i, value)| {
            let remaining = value.checked_sub(amount)?;
            if remaining == one {
                Some((value, i, f.single, one, 0))
            } else {
                let change = remaining.checked_sub(two)?;
                (change >= f.minimum).then_some((value, i, f.double, two, change))
            }
        })
        .min_by_key(|row| row.0);
    p.valid = selected.is_some();
    if let Some((_, index, size, fee, change)) = selected {
        p.index = Some(index as u64);
        p.size = size;
        p.fee = fee;
        p.change = change;
    }
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Rate {
    symbol: String,
    quote: u64,
}

const RATE: Action<Plan, Rate> = Action::new("rate", |p, r| {
    p.rate = match (r.symbol.as_str(), r.quote) {
        ("BTC", 1..=100) => r.quote,
        ("LTC" | "DASH", 1..=100_000) => r.quote.div_ceil(1000),
        ("DOGE", _) => 1_000,
        _ => 0,
    };
    p.valid = p.rate > 0;
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Fresh {
    bitcoin: bool,
    current: u64,
    unspent: bool,
}

const CHECK: Action<Plan, Fresh> = Action::new("check", |p, c| {
    p.valid =
        c.unspent && c.current > 0 && (c.current == p.rate || !c.bitcoin && c.current < p.rate);
    Ok(vec![])
});

pub fn register(builder: Builder) -> Builder {
    builder.resource(
        crate::resource::<Plan>()
            .action(SELECT)
            .action(RATE)
            .action(CHECK),
    )
}
