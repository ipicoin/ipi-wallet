//! Offline profile histories. Only record fingerprints and transient card indices
//! are used here. The caller verifies the exact signed bytes and replays the VM.
use rom::{Action, Builder, Error, Input, Resource};

const LIMIT: usize = 64;

#[derive(Clone, Resource)]
#[resource(name = "lab-histories")]
struct History {
    status: String,
    append: bool,
    restore: bool,
}

#[derive(Clone, Input)]
struct Prefix {
    local: Vec<String>,
    incoming: Vec<String>,
}

const COMPARE: Action<History, Prefix> = Action::new("compare", |r, p| {
    if p.local.len().max(p.incoming.len()) > LIMIT
        || !p
            .local
            .iter()
            .chain(&p.incoming)
            .all(|s| crate::sha256_hex(s))
    {
        return Err(Error::Denied);
    }
    r.status = if p.local == p.incoming {
        "current"
    } else if p.local.starts_with(&p.incoming) {
        "older"
    } else if p.local.is_empty() {
        "new"
    } else if p.incoming.starts_with(&p.local) {
        "advance"
    } else {
        "conflict"
    }
    .into();
    r.append = r.status == "current" && p.local.len() < LIMIT;
    r.restore = !matches!(r.status.as_str(), "older" | "conflict");
    Ok(vec![])
});

#[derive(Clone, Resource)]
#[resource(name = "lab-ownership")]
struct Ownership {
    owner: u64,
    sequence: u64,
    transferable: bool,
    issue: Option<String>,
}

#[derive(Clone, Input)]
struct Transfers {
    original: u64,
    senders: Vec<u64>,
    recipients: Vec<u64>,
    signer: Option<u64>,
    recipient: Option<u64>,
}

const REPLAY: Action<Ownership, Transfers> = Action::new("replay", |o, t| {
    if t.senders.len() != t.recipients.len() || t.senders.len() > LIMIT {
        return Err(Error::Denied);
    }
    o.owner = t.original;
    o.sequence = 0;
    o.issue = None;
    for (sender, recipient) in t.senders.into_iter().zip(t.recipients) {
        if sender != o.owner || sender == recipient {
            o.issue = Some(
                if sender != o.owner {
                    "Card is not the current owner."
                } else {
                    "Choose a different recipient."
                }
                .into(),
            );
            break;
        }
        o.owner = recipient;
        o.sequence += 1;
    }
    o.transferable = o.issue.is_none() && o.sequence < LIMIT as u64;
    if o.issue.is_none()
        && let Some(signer) = t.signer
    {
        o.issue = if !o.transferable {
            Some("Reached the limit of 64 transfers.")
        } else if t.recipient == Some(o.owner) {
            Some("Choose a different recipient.")
        } else if signer != o.owner {
            Some("Card is not the current owner.")
        } else {
            None
        }
        .map(String::from);
    }
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Backup {
    full: bool,
    signed_in: bool,
    owner: bool,
    original: bool,
    local: bool,
    received: bool,
}

const BACKUP: Action<Ownership, Backup> = Action::new("backup", |o, a| {
    let authorized = a.signed_in
        && if a.full {
            a.owner
        } else {
            a.original || a.local || a.received
        };
    o.issue = (!authorized).then(|| "Select an authorized card.".into());
    Ok(vec![])
});

pub fn register(builder: Builder) -> Builder {
    builder
        .resource(crate::resource::<History>().action(COMPARE))
        .resource(crate::resource::<Ownership>().action(REPLAY).action(BACKUP))
}
