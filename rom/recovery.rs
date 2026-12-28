//! Ephemeral decisions for the encrypted journal and the session-only ledgers.
//! Project positions, states and times. Never pass an opaque ID, key or payment.
use rom::{Action, Builder, Error, Input, Resource};

const RETENTION: u64 = 30 * 86_400_000;
const PAGE: usize = 20;
const MAX_SAFE: u64 = (1 << 53) - 1;

#[derive(Clone, Resource)]
#[resource(name = "payment-recovery")]
struct Recovery {
    mode: String,
    ready: bool,
    write: bool,
}

const ACCESS: Action<Recovery, String> = Action::new("access", |r, event| {
    if !matches!(r.mode.as_str(), "off" | "on" | "blocked") {
        return Err(Error::Denied);
    }
    match event.as_str() {
        "check" => (),
        "enable" if r.mode == "blocked" => (),
        "enable" | "restored" => r.mode = "on".into(),
        "deleted" | "absent" => r.mode = "off".into(),
        "failure" => r.mode = "blocked".into(),
        _ => return Err(Error::Denied),
    }
    r.ready = r.mode != "blocked";
    r.write = r.mode == "on";
    Ok(vec![])
});

#[derive(Clone, Resource)]
#[resource(name = "payment-retention")]
struct Retention {
    live: Vec<u64>,
    expires: Vec<u64>,
    next: u64,
}

#[derive(Clone, Input)]
struct Dates {
    now: u64,
    stamps: Vec<u64>,
}

fn select(out: &mut Retention, now: u64, expiry: &[u64]) -> Result<(), Error> {
    out.next = now
        .checked_add(3_600_000)
        .filter(|n| *n <= MAX_SAFE)
        .ok_or(Error::Denied)?;
    out.live.clear();
    for (index, &end) in expiry.iter().enumerate() {
        if end > MAX_SAFE {
            return Err(Error::Denied);
        }
        if end > now {
            out.live.push(index as u64);
            out.next = out.next.min(end);
        }
    }
    Ok(())
}

// The background sweep only needs the expiry index. Opening a file must
// independently authenticate each record, including those due for deletion.
const SWEEP: Action<Retention, Dates> = Action::new("sweep", |out, dates| {
    select(out, dates.now, &dates.stamps)?;
    Ok(vec![])
});
const INDEX: Action<Retention, Dates> = Action::new("index", |out, dates| {
    let ends = dates
        .stamps
        .into_iter()
        .map(|start| {
            if !(1..=MAX_SAFE - RETENTION).contains(&start) {
                return Err(Error::Denied);
            }
            Ok(start + RETENTION)
        })
        .collect::<Result<Vec<_>, _>>()?;
    select(out, dates.now, &ends)?;
    out.expires = ends;
    Ok(vec![])
});

#[derive(Clone, Resource)]
#[resource(name = "payment-history")]
struct History {
    positions: Vec<u64>,
    evict: Option<u64>,
}

#[derive(Clone, Input)]
struct Ledger {
    checkout: bool,
    states: Vec<String>,
    view: String,
    page: u64,
}

fn pending(checkout: bool, state: &str) -> bool {
    state == "pending" || (checkout && state == "unverified")
}

fn valid(checkout: bool, state: &str) -> bool {
    pending(checkout, state)
        || matches!(state, "failed" | "rejected")
        || matches!((checkout, state), (true, "settled") | (false, "confirmed"))
}

#[derive(Clone, Input)]
struct Checkpoint {
    transfers: Vec<String>,
    checkouts: Vec<String>,
    included: Vec<bool>,
}

// Only a locally validated height and a successful receipt count as inclusion.
// A pending row cannot carry a receipt. An unverified row must carry one.
const RESTORE: Action<History, Checkpoint> = Action::new("restore", |_, data| {
    if data.checkouts.len() as u64 > super::super::checkout::LIMIT
        || data.checkouts.len() != data.included.len()
        || data.transfers.iter().any(|s| !pending(false, s))
        || !data
            .checkouts
            .iter()
            .zip(data.included)
            .all(|(s, included)| {
                matches!(
                    (s.as_str(), included),
                    ("pending", false) | ("unverified", true)
                )
            })
    {
        return Err(Error::Denied);
    }
    Ok(vec![])
});

const LIST: Action<History, Ledger> = Action::new("list", |out, ledger| {
    let Ledger {
        checkout,
        states,
        view,
        page,
    } = ledger;
    if states.iter().any(|s| !valid(checkout, s)) || page > MAX_SAFE {
        return Err(Error::Denied);
    }
    let indices = 0..states.len() as u64;
    out.evict = None;
    out.positions = match (view.as_str(), checkout) {
        ("pending", _) => indices
            .filter(|&i| pending(checkout, &states[i as usize]))
            .collect(),
        ("list", true) => indices.rev().collect(),
        ("list", false) => indices
            .skip((page as usize).saturating_mul(PAGE))
            .take(PAGE)
            .collect(),
        ("insert", false) if states.first().is_some_and(|s| s == "pending") => {
            if states.len() > PAGE {
                out.evict = indices
                    .rev()
                    .find(|&i| !pending(false, &states[i as usize]));
            }
            vec![]
        }
        _ => return Err(Error::Denied),
    };
    Ok(vec![])
});

#[derive(Clone, Resource)]
#[resource(name = "payment-progress")]
struct Progress {
    steps: Vec<String>,
    agreement: String,
    timeout: u64,
    interval: u64,
}

#[derive(Clone, Input)]
struct Observation {
    channel: String,
    state: String,
    event: String,
    code: Option<u64>,
    same_height: bool,
    matches: Option<bool>,
    duplicate: bool,
}

const ADVANCE: Action<Progress, Observation> = Action::new("advance", |plan, obs| {
    let channel = obs.channel.as_str();
    let state = obs.state.as_str();
    let checkout = channel == "checkout";
    if !matches!(channel, "transfer" | "checkout" | "vault")
        || !valid(checkout, state)
        || obs.code.is_some_and(|c| c > u32::MAX as u64)
    {
        return Err(Error::Denied);
    }
    let steps: &[&str] = match obs.event.as_str() {
        "submit" if channel == "transfer" && obs.duplicate => &["reuse"],
        "submit" if !checkout && state == "pending" && !obs.duplicate => &["post"],
        "posted" if state != "pending" => &[],
        "posted" => match (obs.code, channel) {
            (Some(1..), _) => &["reject"],
            (_, "vault") | (Some(0), "transfer") => {
                plan.timeout = 60_000;
                plan.interval = 1_500;
                &["poll"]
            }
            _ => &[],
        },
        "recheck" if pending(checkout, state) => &["lookup"],
        "recheck" => &[],
        "receipt" if channel == "transfer" => {
            plan.agreement = match obs.matches {
                None => "hash",
                Some(true) => "verified",
                Some(false) => "mismatch",
            }
            .into();
            if state == "pending" && obs.code.is_some() && obs.matches != Some(false) {
                &["include"]
            } else {
                &[]
            }
        }
        "receipt" if checkout => match (state, obs.code) {
            ("pending", Some(0)) => &["include", "verify"],
            ("pending", Some(_)) => &["include"],
            ("unverified", Some(0)) if obs.same_height => &["verify"],
            _ => &[],
        },
        "receipt" => match obs.code {
            None => &["unconfirmed"],
            Some(0) => &["confirmed"],
            Some(_) => &["failed"],
        },
        "proof" if checkout && state == "unverified" && obs.same_height && obs.code == Some(0) => {
            &["settle"]
        }
        "proof" if checkout => &[],
        _ => return Err(Error::Denied),
    };
    plan.steps = steps.iter().map(|step| (*step).into()).collect();
    Ok(vec![])
});

pub(super) fn register(builder: Builder) -> Builder {
    builder
        .resource(crate::resource::<Recovery>().action(ACCESS))
        .resource(crate::resource::<Retention>().action(SWEEP).action(INDEX))
        .resource(crate::resource::<History>().action(LIST).action(RESTORE))
        .resource(crate::resource::<Progress>().action(ADVANCE))
}
