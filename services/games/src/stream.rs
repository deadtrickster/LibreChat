//! The per-match change stream hub.
//!
//! The hub carries sequence numbers, never state: each SSE connection
//! recomputes its own seat's view from the store after a bump, so no
//! broadcast can ever hand one seat another seat's secret.

use std::collections::HashMap;
use std::sync::Mutex;

use tokio::sync::broadcast;

const CHANNEL_CAPACITY: usize = 256;

#[derive(Default)]
pub struct Hub {
    inner: Mutex<HashMap<String, broadcast::Sender<u64>>>,
}

impl Hub {
    pub fn new() -> Self {
        Self::default()
    }

    /// Subscribe to a match's bump stream. A lagging receiver loses frames,
    /// not correctness: every `view` frame is a whole view, so the
    /// connection simply recomputes the current one.
    pub fn subscribe(&self, match_id: &str) -> broadcast::Receiver<u64> {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(tx) = inner.get(match_id) {
            return tx.subscribe();
        }
        let (tx, _rx) = broadcast::channel(CHANNEL_CAPACITY);
        // Keep the sender even with no receivers: the first publisher of a
        // match must find the same channel the subscribers were given.
        let tx = inner.entry(match_id.to_owned()).or_insert(tx).clone();
        tx.subscribe()
    }

    /// Announce that a match advanced to `seq`. Ignored when nobody is
    /// watching.
    pub fn publish(&self, match_id: &str, seq: u64) {
        let inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(tx) = inner.get(match_id) {
            let _ = tx.send(seq);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subscribers_see_the_bump() {
        let hub = Hub::new();
        let mut a = hub.subscribe("m1");
        let mut b = hub.subscribe("m1");
        hub.publish("m1", 7);
        assert_eq!(a.try_recv(), Ok(7));
        assert_eq!(b.try_recv(), Ok(7));
        // A match nobody watches publishes into the void.
        hub.publish("m2", 1);
    }
}
