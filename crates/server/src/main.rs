use anyhow::Context;
use schematic_server::{AppState, Config, app, connect_db};
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};
use tracing_subscriber::EnvFilter;

// glibc malloc keeps freed memory in per-thread arenas: every Argon2 hash or parsed big schema on a blocking
// thread left its pages resident for good. jemalloc with a background thread hands unused pages back to the OS
// about a second after they are freed, idle threads included.
#[global_allocator]
static GLOBAL: tikv_jemallocator::Jemalloc = tikv_jemallocator::Jemalloc;

#[allow(non_upper_case_globals)]
#[unsafe(export_name = "_rjem_malloc_conf")]
pub static malloc_conf: &[u8] = b"background_thread:true,dirty_decay_ms:1000,muzzy_decay_ms:0\0";

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,sqlx=warn".into()))
        .init();
    let config = Config::from_env()?;
    let db = connect_db(&config.database_url).await.context("connecting to the database")?;
    let listener = TcpListener::bind(config.bind).await.with_context(|| format!("binding {}", config.bind))?;
    tracing::info!("listening on {}, serving {}", config.bind, config.static_dir.display());
    axum::serve(listener, app(AppState::new(db, config))).with_graceful_shutdown(shutdown()).await?;
    tracing::info!("shut down");
    Ok(())
}

async fn shutdown() {
    let mut term = signal(SignalKind::terminate()).expect("SIGTERM handler");
    let mut int = signal(SignalKind::interrupt()).expect("SIGINT handler");
    tokio::select! {
        _ = term.recv() => {}
        _ = int.recv() => {}
    }
}
