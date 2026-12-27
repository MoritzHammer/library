//! Dateien für die Vorlesefunktion. Gesprochen wird im Browser des Nutzers (web/js/audiobook-worker.js),
//! der Server rechnet nichts. Er holt die Dateien einmal bei Bedarf aus festen Quellen, prüft die
//! Prüfsumme, legt sie unter DATA_DIR/speech ab und liefert sie aus. So bleibt die CSP bei 'self'.

use std::{
    collections::HashMap,
    path::{Path as FsPath, PathBuf},
    sync::{LazyLock, Mutex},
    time::Duration,
};

use anyhow::{anyhow, Context};
use axum::{
    body::Body,
    extract::{Path, State},
    http::header,
    response::Response,
    Json,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio_util::io::ReaderStream;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::new_id,
};

const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);

struct SpeechFile {
    name: &'static str,
    url: &'static str,
    sha256: &'static str,
    bytes: u64,
    mime: &'static str,
}

/// Laufzeit für alle Sprachen: ONNX Runtime (MIT), piper-phonemize mit espeak-ng (GPL-3.0), lamejs (LGPL-3.0).
/// Neue Versionen brauchen einen neuen Dateinamen oder einen neuen SPEECH_CACHE in web/, sonst behalten Geräte die alten.
const ENGINE: &[SpeechFile] = &[
    SpeechFile {
        name: "ort.wasm.min.js",
        url: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.wasm.min.js",
        sha256: "e66568724f8848e57cc2a56e4bea3a5b86ce3ff81b2da11eac8ed7ab02b27bd4",
        bytes: 49_026,
        mime: "text/javascript; charset=utf-8",
    },
    SpeechFile {
        name: "ort-wasm-simd-threaded.mjs",
        url: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort-wasm-simd-threaded.mjs",
        sha256: "745eb7c0ce6f18a6aa521971b2877babc7ffb27eecb58ab3bc6e5ef4692672e8",
        bytes: 24_618,
        mime: "text/javascript; charset=utf-8",
    },
    SpeechFile {
        name: "ort-wasm-simd-threaded.wasm",
        url: "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort-wasm-simd-threaded.wasm",
        sha256: "207d02be4591c156b0a98f024f3d58005b5b04c92274d759fb390338c63559ea",
        bytes: 11_246_032,
        mime: "application/wasm",
    },
    SpeechFile {
        name: "piper_phonemize.js",
        url: "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.js",
        sha256: "fef0c2fc442d24fdef5c7c7cc37d5da2314407640fe11ab1bfe347c723dff19b",
        bytes: 120_714,
        mime: "text/javascript; charset=utf-8",
    },
    SpeechFile {
        name: "piper_phonemize.wasm",
        url: "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.wasm",
        sha256: "b777cd107a91d2bcc6a1ea46f2c26a662a7407394fe84589198aeaa83dd7a9d6",
        bytes: 635_212,
        mime: "application/wasm",
    },
    SpeechFile {
        name: "piper_phonemize.data",
        url: "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.data",
        sha256: "29f1025eb23a5b5c192cd14a6efbce4509402ff265405072ee6f7d1a09b78f8c",
        bytes: 18_077_249,
        mime: "application/octet-stream",
    },
    SpeechFile {
        name: "lamejs.iife.js",
        url: "https://cdn.jsdelivr.net/npm/@breezystack/lamejs@1.2.7/dist/lamejs.iife.js",
        sha256: "0be202ec162aa3042d5c5c4e6288ad326cff8cec7312c2894a0a91ad2f9aeda1",
        bytes: 169_114,
        mime: "text/javascript; charset=utf-8",
    },
];

/// Stimmen je Sprache aus rhasspy/piper-voices, Stand v1.0.0 (Thorsten: Datensatz unter CC0).
const VOICES: &[(&str, SpeechFile)] = &[
    (
        "de",
        SpeechFile {
            name: "de_DE-thorsten-medium.onnx",
            url: "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/de/de_DE/thorsten/medium/de_DE-thorsten-medium.onnx",
            sha256: "7e64762d8e5118bb578f2eea6207e1a35a8e0c30595010b666f983fc87bb7819",
            bytes: 63_201_294,
            mime: "application/octet-stream",
        },
    ),
    (
        "en",
        SpeechFile {
            name: "en_US-joe-medium.onnx",
            url: "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/joe/medium/en_US-joe-medium.onnx",
            sha256: "58afce0321b8d9c46d7cdf9c16500cc55a793b4220212dba6b70fb788b3baf06",
            bytes: 63_201_294,
            mime: "application/octet-stream",
        },
    ),
];

/// Laufende oder zuletzt gescheiterte Downloads je Sprache. Fertige erkennt man an den Dateien.
enum Job {
    Running,
    Failed(String),
}

static JOBS: LazyLock<Mutex<HashMap<PathBuf, Job>>> = LazyLock::new(Mutex::default);

#[derive(Serialize)]
pub struct FileInfo {
    name: &'static str,
    bytes: u64,
}

#[derive(Serialize)]
pub struct Status {
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    voice: &'static str,
    files: Vec<FileInfo>,
}

fn speech_dir(state: &AppState) -> PathBuf {
    state.config.data_dir.join("speech")
}

fn files_for(lang: &str) -> AppResult<Vec<&'static SpeechFile>> {
    let voice = VOICES
        .iter()
        .find(|(code, _)| *code == lang)
        .map(|(_, file)| file)
        .ok_or_else(|| AppError::bad("Für diese Sprache gibt es keine Stimme."))?;
    Ok(ENGINE.iter().chain([voice]).collect())
}

fn missing(dir: &FsPath, files: &[&'static SpeechFile]) -> Vec<&'static SpeechFile> {
    files.iter().copied().filter(|f| !dir.join(f.name).is_file()).collect()
}

/// Lädt erst nach `tmp_dir` (wird beim Start geleert) und verschiebt nur vollständige, geprüfte Dateien.
async fn download(http: &reqwest::Client, tmp_dir: &FsPath, dir: &FsPath, file: &SpeechFile) -> anyhow::Result<()> {
    tokio::fs::create_dir_all(dir).await?;
    let tmp = tmp_dir.join(format!("speech-{}", new_id()));
    let result = download_to(http, &tmp, file).await;
    match result {
        Ok(()) => tokio::fs::rename(&tmp, dir.join(file.name)).await.map_err(Into::into),
        Err(err) => {
            let _ = tokio::fs::remove_file(&tmp).await;
            Err(err)
        }
    }
}

async fn download_to(http: &reqwest::Client, tmp: &FsPath, file: &SpeechFile) -> anyhow::Result<()> {
    let mut resp = http.get(file.url).timeout(DOWNLOAD_TIMEOUT).send().await?.error_for_status()?;
    let mut out = tokio::fs::File::create(tmp).await?;
    let mut hash = Sha256::new();
    let mut received = 0u64;
    // Etwas Luft über der erwarteten Größe, damit eine falsche Antwort nicht die Platte füllt.
    let limit = file.bytes + file.bytes / 10;
    while let Some(chunk) = resp.chunk().await? {
        received += chunk.len() as u64;
        if received > limit {
            return Err(anyhow!("{} ist größer als erwartet", file.name));
        }
        hash.update(&chunk);
        out.write_all(&chunk).await?;
    }
    out.flush().await?;
    out.sync_all().await?;
    if hex::encode(hash.finalize()) != file.sha256 {
        return Err(anyhow!("Prüfsumme von {} stimmt nicht", file.name));
    }
    Ok(())
}

async fn download_all(http: reqwest::Client, tmp_dir: PathBuf, dir: PathBuf, files: Vec<&'static SpeechFile>) -> anyhow::Result<()> {
    for file in missing(&dir, &files) {
        download(&http, &tmp_dir, &dir, file).await.with_context(|| format!("Download von {}", file.name))?;
        tracing::info!(file = file.name, "speech file stored");
    }
    Ok(())
}

/// `POST /api/speech/{lang}/prepare`: stößt fehlende Downloads an und meldet den Stand. Der Browser fragt wiederholt nach.
pub async fn prepare(State(state): State<AppState>, Path(lang): Path<String>) -> AppResult<Json<Status>> {
    let files = files_for(&lang)?;
    let dir = speech_dir(&state);
    let voice = files.last().map(|f| f.name).unwrap_or_default();
    let status = |state, message| {
        Json(Status {
            state,
            message,
            voice,
            files: files.iter().map(|f| FileInfo { name: f.name, bytes: f.bytes }).collect(),
        })
    };
    if missing(&dir, &files).is_empty() {
        return Ok(status("ready", None));
    }
    {
        // Ein Download zur Zeit je Datenordner, auch wenn zwei Sprachen gefragt sind.
        let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
        match jobs.get(&dir) {
            Some(Job::Running) => return Ok(status("loading", None)),
            Some(Job::Failed(_)) => {
                // Einmal melden; die nächste Anfrage versucht es neu.
                if let Some(Job::Failed(message)) = jobs.remove(&dir) {
                    return Ok(status("error", Some(message)));
                }
            }
            None => {}
        }
        jobs.insert(dir.clone(), Job::Running);
    }
    let http = state.http.clone();
    let wanted = files.clone();
    let tmp_dir = state.config.tmp_dir();
    tokio::spawn(async move {
        let result = download_all(http, tmp_dir, dir.clone(), wanted).await;
        let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
        jobs.remove(&dir);
        if let Err(err) = result {
            tracing::warn!(error = ?err, "speech download failed");
            jobs.insert(dir, Job::Failed("Der Server konnte die Stimme nicht laden. Details stehen im Container-Log.".into()));
        }
    });
    Ok(status("loading", None))
}

/// `GET /api/speech/{name}`: liefert eine bekannte Datei aus.
pub async fn serve_file(State(state): State<AppState>, Path(name): Path<String>) -> AppResult<Response> {
    let file = ENGINE
        .iter()
        .chain(VOICES.iter().map(|(_, f)| f))
        .find(|f| f.name == name)
        .ok_or(AppError::NotFound)?;
    let handle = tokio::fs::File::open(speech_dir(&state).join(file.name)).await.map_err(|_| AppError::NotFound)?;
    let len = handle.metadata().await?.len();
    Response::builder()
        .header(header::CONTENT_TYPE, file.mime)
        .header(header::CONTENT_LENGTH, len)
        // Ohne Komprimierung: Der Server soll nicht rechnen, und der Browser braucht die Länge für die Anzeige.
        .header(header::CONTENT_ENCODING, "identity")
        .header(header::CACHE_CONTROL, "private, max-age=31536000, immutable")
        .body(Body::from_stream(ReaderStream::new(handle)))
        .map_err(|e| AppError::Internal(e.into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{isolated_app, test_state};

    fn file(url: &'static str, sha256: &'static str, bytes: u64) -> SpeechFile {
        SpeechFile { name: "probe.bin", url, sha256, bytes, mime: "application/octet-stream" }
    }

    /// Kleiner Server für einen Test; liefert immer „hallo“.
    async fn hallo_url() -> &'static str {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let app = axum::Router::new().route("/", axum::routing::get(|| async { "hallo" }));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Box::leak(url.into_boxed_str())
    }

    #[tokio::test]
    async fn download_prueft_pruefsumme_und_groesse() {
        const HALLO: &str = "d3751d33f9cd5049c4af2b462735457e4d3baf130bcbb87f389e349fbaeb20b9";
        let (state, _) = test_state("speech_dl").await;
        let dir = speech_dir(&state);
        let tmp = state.config.tmp_dir();
        std::fs::create_dir_all(&tmp).unwrap();
        let url = hallo_url().await;

        download(&state.http, &tmp, &dir, &file(url, HALLO, 5)).await.unwrap();
        assert_eq!(std::fs::read(dir.join("probe.bin")).unwrap(), b"hallo");
        std::fs::remove_file(dir.join("probe.bin")).unwrap();

        assert!(download(&state.http, &tmp, &dir, &file(url, "00", 5)).await.is_err());
        assert!(download(&state.http, &tmp, &dir, &file(url, HALLO, 2)).await.is_err());
        for d in [&dir, &tmp] {
            assert_eq!(std::fs::read_dir(d).unwrap().count(), 0, "keine Reste nach Fehlern");
        }
    }

    #[tokio::test]
    async fn fertige_dateien_werden_ausgeliefert_fremde_nicht() {
        let app = isolated_app("speech_files").await;
        let dir = speech_dir(&app.state);
        std::fs::create_dir_all(&dir).unwrap();
        for f in files_for("de").unwrap() {
            std::fs::write(dir.join(f.name), "x").unwrap();
        }
        std::fs::write(dir.join("geheim.txt"), "x").unwrap();

        let ready: serde_json::Value =
            app.client.post(app.url("/api/speech/de/prepare")).send().await.unwrap().json().await.unwrap();
        assert_eq!(ready["state"], "ready");
        assert_eq!(ready["voice"], "de_DE-thorsten-medium.onnx");

        let res = app.client.get(app.url("/api/speech/ort-wasm-simd-threaded.mjs")).send().await.unwrap();
        assert_eq!(res.status(), 200);
        assert!(res.headers()["content-type"].to_str().unwrap().starts_with("text/javascript"));
        for path in ["/api/speech/geheim.txt", "/api/speech/..%2Flibrary.sqlite", "/api/speech/en_US-joe-medium.onnx"] {
            assert_eq!(app.client.get(app.url(path)).send().await.unwrap().status(), 404, "{path}");
        }
        let unknown = app.client.post(app.url("/api/speech/xx/prepare")).send().await.unwrap();
        assert_eq!(unknown.status(), 400);
    }
}
