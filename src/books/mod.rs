//! Book repository: SQL for books, genres, custom shelves, series and per-user reading state.

mod duplicates;
mod list;
mod matching;
mod merge;
mod metadata;
mod model;
mod ownership;
mod progress;
mod reading;
mod sessions;
mod undo;
mod write;

pub use duplicates::*;
pub use list::*;
pub use matching::*;
pub use merge::*;
pub use metadata::*;
pub use model::*;
pub use ownership::*;
pub use progress::*;
pub use reading::*;
pub use sessions::*;
pub use undo::*;
pub use write::*;

#[cfg(test)]
mod bench_tests;

#[cfg(test)]
mod tests;
