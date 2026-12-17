//! HTTP-Handler für „Gemeinsam lesen“ im Lesekreis (`/api/circle/reads...`).
//! Die Regeln (Sichtbarkeit, Spoilerschutz, Rechte) stehen in `circle::group_reads`.

use axum::{
    extract::{Extension, Path, State},
    http::StatusCode,
    Json,
};
use serde::Deserialize;

use crate::{
    auth::CurrentUser,
    circle::{
        self, ReadCommentView, ReadDetail, ReadListItem, ReadBookSuggestion,
        AcceptInput, CommentInput, CreateReadInput, ProgressInput, UpdateReadInput,
    },
    config::AuthMode,
    error::{AppError, AppResult},
    state::AppState,
};

fn ensure_multi_user(state: &AppState) -> AppResult<()> {
    if state.config.auth_mode == AuthMode::None {
        return Err(AppError::Forbidden(
            "Lesekreise sind im Single-User-Modus deaktiviert.".into(),
        ));
    }
    Ok(())
}

pub async fn list_reads(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<ReadListItem>>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::list_reads(&state.db, user.id).await?))
}

pub async fn create_read(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<CreateReadInput>,
) -> AppResult<(StatusCode, Json<ReadDetail>)> {
    ensure_multi_user(&state)?;
    let detail = circle::create_read(&state.db, user.id, input).await?;
    Ok((StatusCode::CREATED, Json(detail)))
}

pub async fn get_read(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<ReadDetail>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::get_read(&state.db, id, user.id).await?))
}

pub async fn update_read(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
    Json(input): Json<UpdateReadInput>,
) -> AppResult<Json<ReadDetail>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::update_read(&state.db, user.id, id, input).await?))
}

pub async fn end_read(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<ReadDetail>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::end_read(&state.db, user.id, id).await?))
}

pub async fn delete_read(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    ensure_multi_user(&state)?;
    circle::delete_read(&state.db, user.id, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct InviteBody {
    pub user_id: i64,
}

pub async fn invite(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
    Json(body): Json<InviteBody>,
) -> AppResult<Json<ReadDetail>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::invite(&state, user.id, id, body.user_id).await?))
}

pub async fn accept(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
    Json(input): Json<AcceptInput>,
) -> AppResult<Json<ReadDetail>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::accept(&state.db, user.id, id, input).await?))
}

pub async fn leave(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
) -> AppResult<StatusCode> {
    ensure_multi_user(&state)?;
    circle::leave(&state.db, user.id, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn set_progress(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
    Json(input): Json<ProgressInput>,
) -> AppResult<Json<ReadDetail>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::set_progress(&state.db, user.id, id, input).await?))
}

pub async fn suggest_books(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
) -> AppResult<Json<Vec<ReadBookSuggestion>>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::suggest_books(&state.db, user.id, id).await?))
}

pub async fn add_comment(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<i64>,
    Json(input): Json<CommentInput>,
) -> AppResult<(StatusCode, Json<ReadCommentView>)> {
    ensure_multi_user(&state)?;
    let c = circle::add_comment(&state, user.id, id, input).await?;
    Ok((StatusCode::CREATED, Json(c)))
}

pub async fn delete_comment(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((id, cid)): Path<(i64, i64)>,
) -> AppResult<StatusCode> {
    ensure_multi_user(&state)?;
    circle::delete_comment(&state.db, user.id, id, cid).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn reveal_comment(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((id, cid)): Path<(i64, i64)>,
) -> AppResult<Json<ReadCommentView>> {
    ensure_multi_user(&state)?;
    Ok(Json(circle::reveal_comment(&state.db, user.id, id, cid).await?))
}
