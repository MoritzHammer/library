//! Public unauthenticated storefront (currently reading, physical/digital library,
//! wishlist, book suggestions) and authenticated per-user suggestion inbox & profile settings.

mod catalog;
mod cover;
mod detail;
mod meta;
mod ratelimit;
mod search;
mod settings;
mod suggestions;
mod wishlist;

pub use catalog::*;
pub use cover::*;
pub use detail::*;
pub use meta::*;
use ratelimit::*;
pub use search::*;
pub use settings::*;
pub use suggestions::*;
pub use wishlist::*;

#[cfg(test)]
mod tests;
