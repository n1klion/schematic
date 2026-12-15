use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::{Context, Result};

/// Runtime settings, read from the environment (`RUST_LOG` is handled by the tracing filter).
#[derive(Clone, Debug)]
pub struct Config {
    pub database_url: String,
    pub bind: SocketAddr,
    pub static_dir: PathBuf,
    /// Mark the session cookie `Secure` (HTTPS only). Must be on in production behind HTTPS.
    pub cookie_secure: bool,
    /// Whether `POST /api/auth/signup` is open.
    pub allow_signup: bool,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let database_url = std::env::var("DATABASE_URL").context("DATABASE_URL is required")?;
        let bind = std::env::var("BIND").unwrap_or_else(|_| "127.0.0.1:8080".into());
        let bind = bind.parse().with_context(|| format!("invalid BIND address: {bind}"))?;
        let static_dir = std::env::var_os("STATIC_DIR").map(PathBuf::from).unwrap_or_else(|| "web/dist".into());
        let cookie_secure = env_bool("COOKIE_SECURE", false)?;
        let allow_signup = env_bool("ALLOW_SIGNUP", true)?;
        Ok(Self { database_url, bind, static_dir, cookie_secure, allow_signup })
    }
}

fn env_bool(name: &str, default: bool) -> Result<bool> {
    match std::env::var(name) {
        Err(_) => Ok(default),
        Ok(v) => match v.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" | "on" => Ok(true),
            "0" | "false" | "no" | "off" | "" => Ok(false),
            _ => anyhow::bail!("{name} must be true or false, got {v:?}"),
        },
    }
}
