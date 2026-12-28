//! Public index pages identify a transfer by the first successful transaction
//! with a given hash. The adapter supplies a request-local index for that hash.
use rom::{Action, Builder, Error, Input, Resource};
use std::collections::BTreeMap;

#[derive(Clone, Resource)]
#[resource(name = "incoming-payments")]
struct Page {
    indices: Vec<u64>,
    amounts: Vec<String>,
    more: bool,
    overflow: bool,
}

#[derive(Clone, Input)]
struct Index {
    page: u64,
    count: u64,
    total: Option<String>,
    hashes: Vec<u64>,
    transactions: Vec<u64>,
    addressed: Vec<bool>,
    own: Vec<bool>,
    coins: Vec<Vec<String>>,
}

const SELECT: Action<Page, Index> = Action::new("select", |p, x| {
    let count = x.transactions.len();
    if x.count > 10
        || x.hashes.len() as u64 > x.count
        || !(1..=100).contains(&x.page)
        || x.addressed.len() != count
        || x.own.len() != count
        || x.coins.len() != count
    {
        return Err(Error::Denied);
    }
    let mut first = BTreeMap::new();
    for (i, key) in x.hashes.iter().enumerate() {
        first.entry(key).or_insert(i as u64);
    }
    p.more = x.page < 100
        && x.total
            .and_then(|v| v.parse::<u128>().ok())
            .map_or(x.count == 10, |total| total > u128::from(x.page * 10));
    p.indices.clear();
    p.amounts.clear();
    p.overflow = false;
    for (i, coins) in x.coins.iter().enumerate() {
        let tx = x.transactions[i];
        let key = x.hashes.get(tx as usize).ok_or(Error::Denied)?;
        if first[key] != tx || !x.addressed[i] || x.own[i] || coins.len() > 100 {
            continue;
        }
        let mut amounts = coins
            .iter()
            .filter_map(|s| s.strip_suffix("aipi"))
            .filter(|s| {
                !s.is_empty()
                    && !s.starts_with('0')
                    && s.len() <= 78
                    && s.bytes().all(|b| b.is_ascii_digit())
            });
        if let (Some(amount), None) = (amounts.next(), amounts.next()) {
            if p.indices.len() == 200 {
                p.overflow = true;
                break;
            }
            p.indices.push(i as u64);
            p.amounts.push(amount.into());
        }
    }
    Ok(vec![])
});

pub fn register(builder: Builder) -> Builder {
    builder.resource(crate::resource::<Page>().action(SELECT))
}
