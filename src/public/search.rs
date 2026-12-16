use std::net::SocketAddr;

use axum::{
    extract::{ConnectInfo, Query, State},
    http::HeaderMap,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    error::{AppError, AppResult},
    providers::{self, MetadataQuery},
    state::AppState,
};

use super::*;

#[derive(Deserialize)]
pub struct PublicSearchParams {
    pub q: String,
}

pub async fn public_search(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(params): Query<PublicSearchParams>,
) -> AppResult<Json<Value>> {
    let ip = client_ip_key(&state, &headers, peer);
    check_rate_limit_bucket(&state, &format!("pubsearch:{ip}"), 30).await?;

    let q = params.q.trim().to_string();
    if q.chars().count() < 2 {
        return Err(AppError::bad("Bitte mindestens 2 Zeichen für die Suche eingeben."));
    }
    let resp = providers::search_metadata(
        &state,
        None,
        &MetadataQuery {
            q: Some(q),
            title: None,
            author: None,
            isbn: None,
            subject: None,
            lang: None,
        },
    )
    .await?;
    // Strip internal library check IDs so visitors only get clean public search results.
    let items: Vec<Value> = resp
        .into_iter()
        .take(8)
        .map(|it| {
            json!({
                "title": it.title,
                "authors": it.authors,
                "isbn13": it.isbn13,
                "publisher": it.publisher,
                "published_date": it.published_date,
                "page_count": it.page_count,
                "cover_url": it.cover_url,
                "source": it.source,
            })
        })
        .collect();
    Ok(Json(json!({ "items": items })))
}
