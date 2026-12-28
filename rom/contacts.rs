//! Shared slot rules for the local JSON file and authenticated card session.
//! The caller supplies only opaque contact IDs. No address or name crosses the pipe.
use rom::{Action, Builder, Error, Resource};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Resource)]
#[resource(name = "contact-slots")]
struct Book {
    slots: BTreeMap<String, u64>,
    choices: Vec<u64>,
}

const CAPACITY: u64 = 200;

// An edit or deletion has exactly one target. For consecutive additions the
// authenticated card session can consume the ordered vacancies one by one.
const SELECT: Action<Book, Option<String>> = Action::new("select", |book, id| {
    book.choices = match id {
        Some(id) => vec![*book.slots.get(&id).ok_or(Error::Conflict)?],
        None => {
            let used: BTreeSet<_> = book.slots.values().copied().collect();
            (0..CAPACITY).filter(|slot| !used.contains(slot)).collect()
        }
    };
    Ok(vec![])
});

pub fn register(builder: Builder) -> Builder {
    builder
        .resource(
            crate::resource::<Contacts>()
                .action(DISTINCT)
                .action(ENROLL),
        )
        .resource(
            crate::resource::<Book>()
                .action(SELECT)
                .validate_transition(|_, _, new| {
                    let slots = &new.ok_or(Error::Denied)?.slots;
                    if slots.keys().any(String::is_empty)
                        || slots.values().any(|slot| *slot >= CAPACITY)
                        || slots.values().collect::<BTreeSet<_>>().len() != slots.len()
                    {
                        return Err(Error::Denied);
                    }
                    Ok(())
                }),
        )
}

#[derive(Clone, Resource)]
#[resource(name = "contact-books")]
struct Contacts {
    valid: bool,
}

#[derive(Clone, rom::Input)]
struct Names {
    names: Vec<u64>,
    addresses: Vec<u64>,
}

const DISTINCT: Action<Contacts, Names> = Action::new("distinct", |r, keys| {
    let n = keys.names.len();
    r.valid = n as u64 <= CAPACITY
        && keys.addresses.len() == n
        && keys.names.iter().collect::<BTreeSet<_>>().len() == n
        && keys.addresses.iter().collect::<BTreeSet<_>>().len() == n;
    Ok(vec![])
});

#[derive(Clone, rom::Input)]
struct Enrollment {
    confirmed: bool,
    state: String,
    matches: bool,
    contactless: bool,
    revision: Option<u64>,
    tries: Option<u64>,
}

const ENROLL: Action<Contacts, Enrollment> = Action::new("enroll", |r, info| {
    r.valid = info.matches
        && !info.contactless
        && if info.confirmed {
            info.state == "active" && info.revision == Some(0) && info.tries == Some(10)
        } else {
            info.state == "factory"
        };
    Ok(vec![])
});
