//! Monetary values cross the host boundary as decimal strings, including 256-bit balances.
use num_bigint::BigUint;
use rom::{Action, Builder, Error, Input, Resource};

pub(crate) fn units(value: &str) -> rom::Result<BigUint> {
    if value.len() > 78 || !value.bytes().all(|c| c.is_ascii_digit()) {
        return Err(Error::invalid("wallet-amounts", "units"));
    }
    value
        .parse()
        .map_err(|_| Error::invalid("wallet-amounts", "units"))
}

#[derive(Clone, Resource, Default)]
#[resource(name = "wallet-amounts")]
struct Amount {
    amount: String,
    fee: String,
    gas: String,
    total: String,
    issue: Option<String>,
}

#[derive(Clone, Input)]
struct Display {
    text: String,
    decimals: i64,
}

fn convert(display: Display) -> Result<u128, String> {
    let (whole, fraction) = match display.text.split_once('.') {
        None => (display.text.as_str(), ""),
        Some((w, f)) if !f.is_empty() => (w, f),
        _ => ("", ""),
    };
    if whole.is_empty()
        || display.text.len() > 80
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return Err("Amount must be a positive decimal number".into());
    }
    if !(0..=38).contains(&display.decimals) {
        return Err("Amount precision is unsupported".into());
    }
    let places = display.decimals as usize;
    if fraction.len() > places {
        return Err(format!("Amount supports at most {places} decimals"));
    }
    match format!("{whole}{fraction:0<places$}").parse::<u128>() {
        Ok(0) => Err("Amount must be greater than zero".into()),
        Err(_) => Err("Amount exceeds the supported range".into()),
        Ok(amount) => Ok(amount),
    }
}

const CONVERT: Action<Amount, Display> = Action::new("convert", |row, input| {
    *row = Amount::default();
    match convert(input) {
        Ok(n) => row.amount = n.to_string(),
        Err(reason) => row.issue = Some(reason),
    }
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Quote {
    amount: String,
    balance: String,
    base_fee: String,
    base_gas: u64,
    products: Option<u64>,
}

const QUOTE: Action<Amount, Quote> = Action::new("quote", |row, q| {
    if q.base_gas == 0 || q.products.is_some_and(|p| !(1..=32).contains(&p)) {
        return Err(Error::Denied);
    }
    let gas = q
        .base_gas
        .checked_add((q.products.unwrap_or(1) - 1) * 50_000)
        .ok_or(Error::Denied)?;
    let fee = units(&q.base_fee)? * gas / q.base_gas;
    let total = units(&q.amount)? + &fee;
    let issue = (total > units(&q.balance)?).then(|| {
        if q.products.is_some() {
            "Checkout total including fee exceeds the card balance".into()
        } else {
            "Amount plus fee exceeds wallet balance".into()
        }
    });
    *row = Amount {
        amount: q.amount,
        fee: fee.to_string(),
        gas: gas.to_string(),
        total: total.to_string(),
        issue,
    };
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Bitcoin {
    funded: String,
    spent: String,
    incoming: String,
    outgoing: String,
}

const BITCOIN: Action<Amount, Bitcoin> = Action::new("bitcoin", |row, b| {
    *row = Amount::default();
    let funded = units(&b.funded)?;
    let spent = units(&b.spent)?;
    let total = &funded + units(&b.incoming)?;
    let used = &spent + units(&b.outgoing)?;
    if spent > funded || used > total {
        row.issue = Some("Malformed Bitcoin balance response".into());
    } else {
        row.amount = (total - used).to_string();
    }
    Ok(vec![])
});

pub fn register(builder: Builder) -> Builder {
    builder.resource(
        crate::resource::<Amount>()
            .action(CONVERT)
            .action(QUOTE)
            .action(BITCOIN),
    )
}
