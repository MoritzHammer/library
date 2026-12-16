use std::{
    net::SocketAddr,
    time::Duration,
};

use axum::http::HeaderMap;

use crate::{
    error::AppResult,
    state::AppState,
};

const RATE_WINDOW: Duration = Duration::from_secs(600);

const RATE_MAX_REQUESTS: usize = 10;

pub(super) fn client_ip_key(state: &AppState, headers: &HeaderMap, peer: SocketAddr) -> String {
    crate::net::client_ip(state, headers, peer)
}

pub(super) async fn check_rate_limit_bucket(state: &AppState, bucket: &str, max_reqs: usize) -> AppResult<()> {
    state.check_rate_limit_bucket(bucket, max_reqs, RATE_WINDOW).await
}

pub(super) async fn check_rate_limit(state: &AppState, ip: &str) -> AppResult<()> {
    check_rate_limit_bucket(state, ip, RATE_MAX_REQUESTS).await
}
