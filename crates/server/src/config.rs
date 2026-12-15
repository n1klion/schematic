use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::{Context, Result};

/// Runtime settings, read from the environment (`RUST_LOG` is handled by the tracing filter).
#[derive(Clone, Debug)]
pub struct Config {
    pub database_url: String,
    pub bind: SocketAddr,
    pub static_dir: PathBuf,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let database_url = std::env::var("DATABASE_URL").context("DATABASE_URL is required")?;
        let bind = std::env::var("BIND").unwrap_or_else(|_| "127.0.0.1:8080".into());
        let bind = bind.parse().with_context(|| format!("invalid BIND address: {bind}"))?;
        let static_dir = std::env::var_os("STATIC_DIR").map(PathBuf::from).unwrap_or_else(|| "web/dist".into());
        Ok(Self { database_url, bind, static_dir })
    }
}
