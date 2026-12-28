//! Receipt, history and recovery policy. Card data stay in the Wallet.
#[path = "recovery.rs"]
mod recovery;
use rom::{Action, Builder, Error, Input, Resource};

#[derive(Clone, Resource)]
#[resource(name = "payment-receipts")]
struct Payment {
    checkout: bool,
    state: String,
    height: Option<String>,
    code: Option<u64>,
}

#[derive(Clone, Input)]
struct Receipt {
    code: u64,
    height: String,
}

fn block(height: &str) -> bool {
    height
        .parse::<i64>()
        .is_ok_and(|h| h > 0 && h.to_string() == height)
}

const REJECT: Action<Payment, u64> = Action::new("reject", |p, code| {
    p.state = "rejected".into();
    p.code = Some(code);
    Ok(vec![])
});

const INCLUDE: Action<Payment, Receipt> = Action::new("include", |p, receipt| {
    p.height = Some(receipt.height);
    p.code = Some(receipt.code);
    p.state = match (receipt.code, p.checkout) {
        (0, false) => "confirmed",
        (0, true) => "unverified",
        _ => "failed",
    }
    .into();
    Ok(vec![])
});

// Only the main process can supply this observation after checking both proofs.
const SETTLE: Action<Payment, String> = Action::new("settle", |p, height| {
    if p.height.as_deref() != Some(&height) {
        return Err(Error::Conflict);
    }
    p.state = "settled".into();
    Ok(vec![])
});

fn valid(before: Option<&Payment>, next: &Payment) -> bool {
    if before.is_some_and(|p| p.checkout != next.checkout) {
        return false;
    }
    let previous = before.map(|p| p.state.as_str());
    match (
        previous,
        next.state.as_str(),
        next.code,
        next.height.as_deref(),
    ) {
        (None, "pending", None, None) => true,
        (Some("pending"), "rejected", Some(1..=0xffff_ffff), None) => true,
        (Some("pending"), "failed", Some(1..=0xffff_ffff), Some(h)) => block(h),
        (Some("pending"), "confirmed", Some(0), Some(h)) => !next.checkout && block(h),
        // Restore a previously checked inclusion from the encrypted checkpoint.
        (None | Some("pending"), "unverified", Some(0), Some(h)) => next.checkout && block(h),
        (Some("unverified"), "settled", Some(0), Some(_)) => {
            next.checkout && before.is_some_and(|old| old.height == next.height)
        }
        _ => false,
    }
}

pub fn register(builder: Builder) -> Builder {
    recovery::register(builder).resource(
        crate::resource::<Payment>()
            .action(REJECT)
            .action(INCLUDE)
            .action(SETTLE)
            .validate_transition(|_, old, new| {
                if new.is_some_and(|next| valid(old, next)) {
                    Ok(())
                } else {
                    Err(Error::Denied)
                }
            }),
    )
}
