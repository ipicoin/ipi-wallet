pub(crate) mod amounts;
mod checkout;
mod contacts;
mod evm;
mod incoming;
mod lab;
mod native;
mod payments;
mod portfolio;
mod profiles;
mod reviews;
mod utxo;

pub fn register(builder: rom::Builder) -> rom::Builder {
    let builder = amounts::register(builder);
    let builder = checkout::register(builder);
    let builder = contacts::register(builder);
    let builder = evm::register(builder);
    let builder = utxo::register(builder);
    let builder = lab::register(builder);
    let builder = incoming::register(builder);
    let builder = native::register(builder);
    let builder = payments::register(builder);
    let builder = portfolio::register(builder);
    let builder = profiles::register(builder);
    reviews::register(builder)
}
