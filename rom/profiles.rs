//! An incomplete initialization must verify every existing profile before the
//! first factory write. Only status flags and profile selectors enter the plan.
use rom::{Action, Builder, Error, Input, Resource};

const PROFILES: [&str; 3] = ["secure-v3", "ethereum-mainnet-v2", "bitcoin-mainnet-v2"];

#[derive(Clone, Resource, Default)]
#[resource(name = "wallet-profiles")]
struct Plan {
    verify: Vec<u64>,
    write: Vec<u64>,
    issue: Option<String>,
}

#[derive(Clone, Input)]
struct Observation {
    operation: String,
    connected: bool,
    installed: Vec<bool>,
    readers: Vec<bool>,
    profiles: Vec<String>,
    recovery: Vec<bool>,
    salts: Vec<bool>,
    initialized: Vec<bool>,
    keys: Vec<bool>,
    states: Vec<String>,
    attempts: Vec<bool>,
    original: bool,
    unchanged: bool,
}

fn select(p: &mut Plan, o: Observation) -> Result<(), &'static str> {
    if [
        o.installed.len(),
        o.readers.len(),
        o.profiles.len(),
        o.recovery.len(),
        o.salts.len(),
        o.initialized.len(),
        o.keys.len(),
        o.states.len(),
        o.attempts.len(),
    ]
    .iter()
    .any(|n| *n != 3)
    {
        return Err("Invalid card profile set");
    }
    if !o.connected {
        return Err("Insert the card being initialized");
    }
    let initialize = match o.operation.as_str() {
        "initialize" => true,
        "change" | "recover" => false,
        _ => return Err("Unknown profile operation"),
    };
    for (i, profile) in PROFILES.iter().enumerate() {
        let active = o.initialized[i];
        if initialize {
            if !o.installed[i]
                || !o.readers[i]
                || o.profiles[i] != *profile
                || !o.recovery[i]
                || !o.salts[i]
            {
                return Err("Initialization requires three Wallet v3 profiles on the same reader");
            }
            if active && (o.states[i] == "blocked" || !o.attempts[i]) {
                return Err("Card Password blocked. Open Security to review recovery options");
            }
            if active != o.keys[i] || o.states[i] != if active { "locked" } else { "factory" } {
                return Err("Inconsistent card profile state");
            }
        }
        if active && o.operation != "recover" {
            p.verify.push(i as u64);
        }
        if initialize != active {
            p.write.push(i as u64);
        }
    }
    if !o.unchanged {
        return Err("Card or profile changed. Review the card again");
    }
    if initialize && p.write.is_empty() {
        return Err("Every profile is already initialized");
    }
    if initialize && !p.verify.is_empty() && !o.original {
        return Err("Confirm the original Recovery Password before resuming");
    }
    if o.operation == "recover" {
        p.write.sort_by_key(|i| o.states[*i as usize] != "blocked");
    }
    Ok(())
}

const PLAN: Action<Plan, Observation> = Action::new("plan", |p, o| {
    *p = Plan::default();
    if let Err(issue) = select(p, o) {
        *p = Plan {
            issue: Some(issue.into()),
            ..Plan::default()
        };
    }
    Ok(vec![])
});

#[derive(Clone, Input)]
struct Mode {
    shared: bool,
    vault: bool,
    checkout: bool,
    channels: Vec<String>,
}

#[derive(Clone, Resource)]
#[resource(name = "wallet-operations")]
struct Access {
    blocked: std::collections::BTreeMap<String, String>,
}

const MODE: Action<Access, Mode> = Action::new("mode", |r, mode| {
    r.blocked.clear();
    for channel in mode.channels {
        let (group, _) = channel.split_once(':').ok_or(Error::Denied)?;
        let issue = if mode.shared
            && (matches!(group, "vault" | "send" | "checkout")
                || matches!(
                    channel.as_str(),
                    "account:balance" | "network:status" | "assets:nfts" | "payments:incoming"
                )) {
            "Legacy IPI operations are disabled in shared mode"
        } else if group == "vault" && channel != "vault:configuration" && !mode.vault {
            "Card Vault V1 is unavailable on IPI R1 Finance"
        } else if matches!(channel.as_str(), "checkout:review" | "checkout:execute")
            && !mode.checkout
        {
            "Terminal Checkout V2 is unavailable on IPI R1 Finance"
        } else {
            continue;
        };
        r.blocked.insert(channel, issue.into());
    }
    Ok(vec![])
});

pub fn register(builder: Builder) -> Builder {
    builder
        .resource(crate::resource::<Plan>().action(PLAN))
        .resource(crate::resource::<Access>().action(MODE))
}
