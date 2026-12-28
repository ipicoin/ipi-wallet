//! Signing reviews are session capabilities. Only the main process holds their
//! IDs, credentials, signatures and plans. These decisions receive observations.
use super::amounts::units;
use rom::{Action, Builder, Error, Input, Presence, Resource};
use std::collections::BTreeMap;

#[derive(Clone, Resource)]
#[resource(name = "wallet-reviews")]
struct Review {
    deadline: u64,
    valid: bool,
    total: Presence<String>,
    outcomes: Presence<BTreeMap<String, String>>,
}

#[derive(Clone, Input)]
struct Open {
    channel: String,
    now: u64,
    limit: Option<u64>,
    attempted: bool,
}

fn open(review: &mut Review, o: Open) -> rom::Result<()> {
    let lifetime = match o.channel.as_str() {
        "mainnet" => 90_000,
        "shared" | "lab" => 180_000,
        "transfer" | "vault" | "checkout" => 300_000,
        _ => return Err(Error::Denied),
    };
    let deadline = o.now.checked_add(lifetime).ok_or(Error::Denied)?;
    review.deadline = deadline.min(o.limit.unwrap_or(deadline));
    review.valid = !o.attempted && o.now < review.deadline;
    review.total = Presence::Missing;
    review.outcomes = Presence::Missing;
    Ok(())
}

const OPEN: Action<Review, Open> = Action::new("open", |review, o| {
    open(review, o)?;
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Mainnet {
    now: u64,
    limit: Option<u64>,
    attempted: bool,
    amount: String,
    fee: String,
    token: bool,
}

const MAINNET: Action<Review, Mainnet> = Action::new("mainnet", |review, m| {
    open(
        review,
        Open {
            channel: "mainnet".into(),
            now: m.now,
            limit: m.limit,
            attempted: m.attempted,
        },
    )?;
    let mut total = units(&m.fee)?;
    if !m.token {
        total += units(&m.amount)?;
    }
    review.total = Presence::Value(total.to_string());
    // Resolve the reply using this plan even if the host becomes unavailable after broadcast.
    review.outcomes = Presence::Value(BTreeMap::from([
        ("matched".into(), "submitted".into()),
        ("other".into(), "unknown".into()),
    ]));
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Check {
    now: u64,
    current: bool,
    matched: bool,
    busy: bool,
}

const CHECK: Action<Review, Check> = Action::new("check", |review, c| {
    review.valid = c.current && c.matched && !c.busy && c.now < review.deadline;
    Ok(vec![])
});

#[derive(Clone, Resource)]
#[resource(name = "wallet-sessions")]
struct Session {
    active: bool,
    reset: bool,
}

#[derive(Clone, Input)]
struct Card {
    exists: bool,
    address: bool,
    key: bool,
    same_key: bool,
    same_salt: bool,
}

const OBSERVE: Action<Session, Card> = Action::new("observe", |s, c| {
    let active = c.exists && c.address && c.key;
    s.reset = s.active && (!active || !c.same_key || !c.same_salt);
    s.active = active;
    Ok(vec![])
});

pub fn register(builder: Builder) -> Builder {
    builder
        .resource(
            crate::resource::<Review>()
                .action(OPEN)
                .action(MAINNET)
                .action(CHECK),
        )
        .resource(crate::resource::<Session>().action(OBSERVE))
}
