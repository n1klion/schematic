//! CPU- and memory-heavy work (parsing schemas, diffs, exports, password hashing) off the async threads, at most
//! one job per CPU at a time. More parallel jobs would not finish sooner, but each holds a parsed model (tens of
//! MiB for a 2,000-table schema) or an Argon2 buffer (19 MiB), so an unbounded number made the peak memory grow
//! with the request rate.

use std::sync::OnceLock;

use tokio::sync::Semaphore;
use tokio::task::JoinError;

fn permits() -> &'static Semaphore {
    static PERMITS: OnceLock<Semaphore> = OnceLock::new();
    PERMITS.get_or_init(|| Semaphore::new(std::thread::available_parallelism().map_or(2, |n| n.get())))
}

/// Like `tokio::task::spawn_blocking(f).await`, but waits for a free slot first.
pub async fn run<F, R>(f: F) -> Result<R, JoinError>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    let _permit = permits().acquire().await.expect("the semaphore is never closed");
    tokio::task::spawn_blocking(f).await
}
