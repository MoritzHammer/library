//! Apple iTunes Search API for crisp, high-resolution book covers (no API key needed).

use serde::Deserialize;

use super::CoverCandidate;
use crate::{error::AppResult, state::AppState};

#[derive(Deserialize)]
struct ItunesResponse {
    #[serde(default)]
    results: Vec<ItunesItem>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct ItunesItem {
    track_name: Option<String>,
    artist_name: Option<String>,
    artwork_url100: Option<String>,
}

pub async fn search_covers(state: &AppState, term: &str) -> AppResult<Vec<CoverCandidate>> {
    if term.trim().is_empty() {
        return Ok(Vec::new());
    }
    let resp = state
        .http
        .get("https://itunes.apple.com/search")
        .query(&[
            ("media", "ebook"),
            ("country", "de"),
            ("limit", "10"),
            ("term", term.trim()),
        ])
        .send()
        .await?
        .error_for_status()?
        .json::<ItunesResponse>()
        .await?;

    let mut out = Vec::new();
    for item in resp.results {
        let (Some(title), Some(art)) = (item.track_name, item.artwork_url100) else { continue };
        let hi_res = art.replace("100x100bb", "1000x1000bb").replace("100x100", "1000x1000");
        let thumb = art.replace("100x100bb", "400x400bb").replace("100x100", "400x400");
        out.push(CoverCandidate {
            source: "Apple Books".into(),
            title,
            author: item.artist_name,
            url: hi_res,
            thumb_url: thumb,
        });
    }
    Ok(out)
}
