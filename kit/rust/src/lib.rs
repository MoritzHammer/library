//! Gemeinsame Server-Grundlage. Apps ändern diese Dateien nicht, sondern das Kit.

pub mod assets;
pub mod auth;
pub mod config;
pub mod db;
pub mod error;
pub mod server;
#[cfg(any(test, feature = "testing"))]
pub mod testing;

pub use auth::CurrentUser;
pub use config::{AuthMode, KitConfig};
pub use db::begin_write;
pub use error::{AppError, AppResult};
pub use server::{app, serve, Kit};
