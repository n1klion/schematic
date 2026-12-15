//! Extractors that turn axum's plain-text rejections into the JSON error format.

use axum::extract::rejection::JsonRejection;
use axum::extract::{FromRequest, FromRequestParts, Path, Query, Request};
use axum::http::request::Parts;
use serde::de::DeserializeOwned;

use crate::AppState;
use crate::error::ApiError;

/// Path parameters; anything that does not parse (for example a malformed UUID) is a 404.
pub struct P<T>(pub T);

impl<T: DeserializeOwned + Send> FromRequestParts<AppState> for P<T> {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        Path::<T>::from_request_parts(parts, state)
            .await
            .map(|Path(v)| Self(v))
            .map_err(|_| ApiError::not_found("not found"))
    }
}

/// Query string; anything that does not parse is a 400.
pub struct Q<T>(pub T);

impl<T: DeserializeOwned + Send> FromRequestParts<AppState> for Q<T> {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        Query::<T>::from_request_parts(parts, state)
            .await
            .map(|Query(v)| Self(v))
            .map_err(|e| ApiError::BadRequest(format!("query: {e}")))
    }
}

/// JSON body; rejections are 400 in the API error format.
pub struct J<T>(pub T);

impl<T: DeserializeOwned> FromRequest<AppState> for J<T> {
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &AppState) -> Result<Self, ApiError> {
        match axum::Json::<T>::from_request(req, state).await {
            Ok(axum::Json(v)) => Ok(Self(v)),
            Err(e @ JsonRejection::BytesRejection(_)) => Err(ApiError::BadRequest(format!("request body: {e}"))),
            Err(e) => Err(ApiError::BadRequest(e.body_text())),
        }
    }
}

/// The share-link token from the `X-Share-Token` header, if present.
pub struct ShareToken(pub Option<String>);

impl FromRequestParts<AppState> for ShareToken {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &AppState) -> Result<Self, ApiError> {
        let token = parts
            .headers
            .get("x-share-token")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(str::to_owned);
        Ok(Self(token))
    }
}
