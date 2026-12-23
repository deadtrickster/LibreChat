//! SQLite store: games, versions, matches, seats, the move log, snapshots.
//!
//! One connection behind a mutex, WAL mode. The move-commit path (bump
//! `seq`, write the snapshot, append the move row) is a single
//! transaction, so a crash between any two of them cannot desync the
//! log from the snapshot — a restart reloads the snapshot at `seq` and
//! the log replays from the same seed.

use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Clone, Serialize)]
pub struct Game {
    pub id: String,
    pub owner: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct VersionInfo {
    pub n: i64,
    pub note: String,
    pub created_at: i64,
}

#[derive(Debug, Clone)]
pub struct Match {
    pub id: String,
    pub game_id: String,
    pub version: i64,
    /// lobby | playing | over | abandoned
    pub status: String,
    pub options: Value,
    pub seed: i64,
    pub seq: i64,
    /// The full state (public + secret + hidden) at `seq`. Never serialized
    /// to a client as-is; `views::view_for` cuts it per seat.
    pub snapshot: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct Seat {
    pub player: String,
    pub kind: String,
    pub user_id: Option<String>,
    pub level: Option<i64>,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MoveRow {
    pub seq: i64,
    pub player: String,
    pub move_name: String,
    /// `None` while a match is in flight: placement args carry secrets.
    pub args: Option<Value>,
    pub at: i64,
}

/// One move as the write path sees it: everything a commit needs besides
/// the match it belongs to.
#[derive(Debug)]
pub struct MoveCommit<'a> {
    pub next_seq: i64,
    pub snapshot: &'a Value,
    pub status: &'a str,
    pub player: &'a str,
    pub move_name: &'a str,
    pub args: &'a Value,
}

pub struct Store {
    conn: Mutex<Connection>,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, String> {
        let conn = Connection::open(path).map_err(|e| format!("open store: {e}"))?;
        // WAL so readers (SSE resyncs) never block the writer, and NORMAL
        // sync: a power loss loses at most the last commits, and the log
        // replays them from the snapshot anyway.
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS games(
               id TEXT PRIMARY KEY,
               owner TEXT NOT NULL,
               title TEXT NOT NULL,
               created_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS versions(
               game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
               n INTEGER NOT NULL,
               rules_js TEXT NOT NULL,
               view_js TEXT NOT NULL DEFAULT '',
               note TEXT NOT NULL DEFAULT '',
               view_kind TEXT NOT NULL DEFAULT 'plain',
               created_at INTEGER NOT NULL,
               PRIMARY KEY(game_id, n)
             );
             CREATE TABLE IF NOT EXISTS matches(
               id TEXT PRIMARY KEY,
               game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
               version INTEGER NOT NULL,
               status TEXT NOT NULL,
               options TEXT NOT NULL,
               seed INTEGER NOT NULL,
               seq INTEGER NOT NULL,
               snapshot_json TEXT,
               created_at INTEGER NOT NULL,
               updated_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS seats(
               match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
               player TEXT NOT NULL,
               kind TEXT NOT NULL,
               user_id TEXT,
               level INTEGER,
               name TEXT NOT NULL DEFAULT '',
               PRIMARY KEY(match_id, player)
             );
             CREATE TABLE IF NOT EXISTS moves(
               match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
               seq INTEGER NOT NULL,
               player TEXT NOT NULL,
               move_name TEXT NOT NULL,
               args_json TEXT NOT NULL,
               at INTEGER NOT NULL,
               PRIMARY KEY(match_id, seq)
             );",
        )
        .map_err(|e| format!("init store schema: {e}"))?;
        // `view_kind` says which MCP App renderer draws a version. It arrived
        // with the authoring tools, so a database from before it gets the
        // column added and every version in it reads as `plain`.
        let has_view_kind: bool = conn
            .prepare("PRAGMA table_info(versions)")
            .map_err(|e| format!("read the versions schema: {e}"))?
            .query_map([], |r| r.get::<_, String>("name"))
            .map_err(|e| format!("read the versions schema: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("read the versions schema: {e}"))?
            .iter()
            .any(|c| c == "view_kind");
        if !has_view_kind {
            conn.execute(
                "ALTER TABLE versions ADD COLUMN view_kind TEXT NOT NULL DEFAULT 'plain'",
                [],
            )
            .map_err(|e| format!("add versions.view_kind: {e}"))?;
        }
        Ok(Store {
            conn: Mutex::new(conn),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn create_game(&self, owner: &str, title: &str) -> Result<String, String> {
        let id = new_id();
        self.lock()
            .execute(
                "INSERT INTO games(id, owner, title, created_at) VALUES (?1, ?2, ?3, ?4)",
                params![id, owner, title, now_ms()],
            )
            .map_err(|e| format!("create game: {e}"))?;
        Ok(id)
    }

    pub fn get_game(&self, id: &str) -> Result<Option<Game>, String> {
        self.lock()
            .query_row(
                "SELECT id, owner, title FROM games WHERE id = ?1",
                params![id],
                |r| {
                    Ok(Game {
                        id: r.get(0)?,
                        owner: r.get(1)?,
                        title: r.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("get game: {e}"))
    }

    pub fn add_version(
        &self,
        game_id: &str,
        rules_js: &str,
        view_js: &str,
        note: &str,
    ) -> Result<i64, String> {
        self.add_version_kind(game_id, rules_js, view_js, note, "plain")
    }

    /// `view_kind` is the MCP App renderer this version is drawn with: a
    /// template slug, or `plain` for a game written from scratch.
    pub fn add_version_kind(
        &self,
        game_id: &str,
        rules_js: &str,
        view_js: &str,
        note: &str,
        view_kind: &str,
    ) -> Result<i64, String> {
        let conn = self.lock();
        let n: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(n), 0) + 1 FROM versions WHERE game_id = ?1",
                params![game_id],
                |r| r.get(0),
            )
            .map_err(|e| format!("next version: {e}"))?;
        conn.execute(
            "INSERT INTO versions(game_id, n, rules_js, view_js, note, view_kind, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![game_id, n, rules_js, view_js, note, view_kind, now_ms()],
        )
        .map_err(|e| format!("add version: {e}"))?;
        Ok(n)
    }

    /// Which renderer draws this version: the template slug it was created
    /// from, or `plain` when nothing was said.
    pub fn version_kind(&self, game_id: &str, n: i64) -> Result<String, String> {
        let kind: Option<Option<String>> = self
            .lock()
            .query_row(
                "SELECT view_kind FROM versions WHERE game_id = ?1 AND n = ?2",
                params![game_id, n],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(|e| format!("version kind: {e}"))?;
        // A row written before the column existed, or one that stored NULL,
        // draws with the fallback rather than failing the read.
        Ok(kind.flatten().unwrap_or_else(|| "plain".to_string()))
    }

    pub fn get_version(&self, game_id: &str, n: i64) -> Result<Option<(String, String)>, String> {
        self.lock()
            .query_row(
                "SELECT rules_js, view_js FROM versions WHERE game_id = ?1 AND n = ?2",
                params![game_id, n],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("get version: {e}"))
    }

    pub fn latest_version(&self, game_id: &str) -> Result<Option<i64>, String> {
        self.lock()
            .query_row(
                "SELECT MAX(n) FROM versions WHERE game_id = ?1",
                params![game_id],
                |r| r.get::<_, Option<i64>>(0),
            )
            .map_err(|e| format!("latest version: {e}"))
    }

    pub fn list_versions(&self, game_id: &str) -> Result<Vec<VersionInfo>, String> {
        let conn = self.lock();
        let mut stmt = conn
            .prepare("SELECT n, note, created_at FROM versions WHERE game_id = ?1 ORDER BY n")
            .map_err(|e| format!("list versions: {e}"))?;
        let rows = stmt
            .query_map(params![game_id], |r| {
                Ok(VersionInfo {
                    n: r.get(0)?,
                    note: r.get(1)?,
                    created_at: r.get(2)?,
                })
            })
            .map_err(|e| format!("list versions: {e}"))?;
        rows.collect::<Result<_, _>>()
            .map_err(|e| format!("list versions: {e}"))
    }

    pub fn create_match(
        &self,
        game_id: &str,
        version: i64,
        options: &Value,
        seed: i64,
        seats: &[Seat],
    ) -> Result<String, String> {
        let id = new_id();
        let mut conn = self.lock();
        let tx = conn
            .transaction()
            .map_err(|e| format!("create match: {e}"))?;
        tx.execute(
            "INSERT INTO matches(id, game_id, version, status, options, seed, seq, snapshot_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'lobby', ?4, ?5, 0, NULL, ?6, ?6)",
            params![id, game_id, version, options.to_string(), seed, now_ms()],
        )
        .map_err(|e| format!("create match: {e}"))?;
        for seat in seats {
            tx.execute(
                "INSERT INTO seats(match_id, player, kind, user_id, level, name) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![id, seat.player, seat.kind, seat.user_id, seat.level, seat.name],
            )
            .map_err(|e| format!("create seat: {e}"))?;
        }
        tx.commit().map_err(|e| format!("create match: {e}"))?;
        Ok(id)
    }

    pub fn get_match(&self, id: &str) -> Result<Option<Match>, String> {
        self.lock()
            .query_row(
                "SELECT id, game_id, version, status, options, seed, seq, snapshot_json FROM matches WHERE id = ?1",
                params![id],
                |r| {
                    let options: String = r.get(4)?;
                    let snapshot: Option<String> = r.get(7)?;
                    Ok(Match {
                        id: r.get(0)?,
                        game_id: r.get(1)?,
                        version: r.get(2)?,
                        status: r.get(3)?,
                        options: serde_json::from_str(&options).unwrap_or(Value::Null),
                        seed: r.get(5)?,
                        seq: r.get(6)?,
                        snapshot: snapshot
                            .and_then(|s| serde_json::from_str(&s).ok())
                            .unwrap_or(Value::Null),
                    })
                },
            )
            .optional()
            .map_err(|e| format!("get match: {e}"))
    }

    /// Start a lobby match: status -> playing, seq 0, first snapshot.
    pub fn start_match(&self, id: &str, snapshot: &Value) -> Result<(), String> {
        let n = self
            .lock()
            .execute(
                "UPDATE matches SET status = 'playing', seq = 0, snapshot_json = ?2, updated_at = ?3
                 WHERE id = ?1 AND status = 'lobby'",
                params![id, snapshot.to_string(), now_ms()],
            )
            .map_err(|e| format!("start match: {e}"))?;
        if n == 1 {
            Ok(())
        } else {
            Err("match is no longer in the lobby".into())
        }
    }

    /// The one write path a move takes: bump `seq`, store the snapshot,
    /// append the move row, in a single transaction.
    pub fn commit_move(&self, id: &str, move_row: &MoveCommit<'_>) -> Result<(), String> {
        let mut conn = self.lock();
        let tx = conn
            .transaction()
            .map_err(|e| format!("commit move: {e}"))?;
        let n = tx
            .execute(
                "UPDATE matches SET seq = ?2, snapshot_json = ?3, status = ?4, updated_at = ?5
                 WHERE id = ?1 AND seq = ?6",
                params![
                    id,
                    move_row.next_seq,
                    move_row.snapshot.to_string(),
                    move_row.status,
                    now_ms(),
                    move_row.next_seq - 1
                ],
            )
            .map_err(|e| format!("commit move: {e}"))?;
        if n != 1 {
            return Err("match moved under us; the move was not applied".into());
        }
        tx.execute(
            "INSERT INTO moves(match_id, seq, player, move_name, args_json, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, move_row.next_seq, move_row.player, move_row.move_name, move_row.args.to_string(), now_ms()],
        )
        .map_err(|e| format!("append move: {e}"))?;
        tx.commit().map_err(|e| format!("commit move: {e}"))?;
        Ok(())
    }

    pub fn set_status(&self, id: &str, status: &str) -> Result<(), String> {
        self.lock()
            .execute(
                "UPDATE matches SET status = ?2, updated_at = ?3 WHERE id = ?1",
                params![id, status, now_ms()],
            )
            .map_err(|e| format!("set status: {e}"))?;
        Ok(())
    }

    /// Mark a match over without a move row: the server ends a match when
    /// `active` says nobody may move, and the game may not have set
    /// `public.over` itself. Guarded by `seq` so it can never race a commit.
    pub fn finish_match(&self, id: &str, seq: i64, snapshot: &Value) -> Result<(), String> {
        self.lock()
            .execute(
                "UPDATE matches SET status = 'over', snapshot_json = ?3, updated_at = ?4
                 WHERE id = ?1 AND seq = ?2",
                params![id, seq, snapshot.to_string(), now_ms()],
            )
            .map_err(|e| format!("finish match: {e}"))?;
        Ok(())
    }

    pub fn list_seats(&self, match_id: &str) -> Result<Vec<Seat>, String> {
        let conn = self.lock();
        let mut stmt = conn
            .prepare(
                "SELECT player, kind, user_id, level, name FROM seats WHERE match_id = ?1 ORDER BY player",
            )
            .map_err(|e| format!("list seats: {e}"))?;
        let rows = stmt
            .query_map(params![match_id], |r| {
                Ok(Seat {
                    player: r.get(0)?,
                    kind: r.get(1)?,
                    user_id: r.get(2)?,
                    level: r.get(3)?,
                    name: r.get(4)?,
                })
            })
            .map_err(|e| format!("list seats: {e}"))?;
        rows.collect::<Result<_, _>>()
            .map_err(|e| format!("list seats: {e}"))
    }

    pub fn seat_for_user(&self, match_id: &str, user_id: &str) -> Result<Option<Seat>, String> {
        let seats = self.list_seats(match_id)?;
        Ok(seats
            .into_iter()
            .find(|s| s.user_id.as_deref() == Some(user_id)))
    }

    /// Claim an empty human seat. Refuses a seat that is taken or is a cpu
    /// seat; the caller maps these to their API sentences.
    pub fn join_seat(
        &self,
        match_id: &str,
        player: &str,
        user_id: &str,
        name: &str,
    ) -> Result<JoinOutcome, String> {
        let conn = self.lock();
        let seat: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT kind, user_id FROM seats WHERE match_id = ?1 AND player = ?2",
                params![match_id, player],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("get seat: {e}"))?;
        let Some((kind, taken_by)) = seat else {
            return Ok(JoinOutcome::NoSuchSeat);
        };
        if kind != "human" {
            return Ok(JoinOutcome::NotHuman);
        }
        if let Some(owner) = taken_by {
            return Ok(if owner == user_id {
                JoinOutcome::AlreadyYou
            } else {
                JoinOutcome::Taken
            });
        }
        conn.execute(
            "UPDATE seats SET user_id = ?3, name = ?4 WHERE match_id = ?1 AND player = ?2 AND user_id IS NULL",
            params![match_id, player, user_id, name],
        )
        .map_err(|e| format!("join seat: {e}"))?;
        Ok(JoinOutcome::Joined)
    }

    pub fn move_log(&self, match_id: &str) -> Result<Vec<(i64, String, String, Value)>, String> {
        let conn = self.lock();
        let mut stmt = conn
            .prepare(
                "SELECT seq, player, move_name, args_json FROM moves WHERE match_id = ?1 ORDER BY seq",
            )
            .map_err(|e| format!("move log: {e}"))?;
        let rows = stmt
            .query_map(params![match_id], |r| {
                let args: String = r.get(3)?;
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    serde_json::from_str(&args).unwrap_or(Value::Null),
                ))
            })
            .map_err(|e| format!("move log: {e}"))?;
        rows.collect::<Result<_, _>>()
            .map_err(|e| format!("move log: {e}"))
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum JoinOutcome {
    Joined,
    AlreadyYou,
    Taken,
    NotHuman,
    NoSuchSeat,
}

/// A fresh match seed. The seed is server-side only; it is what makes the
/// move log a complete replay.
pub fn new_seed() -> i64 {
    // uuid v4 carries 122 random bits; take 63 of them.
    let u = uuid::Uuid::new_v4();
    let b = u.as_bytes();
    let mut v: i64 = 0;
    for byte in &b[..8] {
        v = (v << 8) | (*byte as i64);
    }
    v & i64::MAX | 1
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store() -> (Store, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("games-store-test-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("games.db");
        (Store::open(&path).unwrap(), dir)
    }

    #[test]
    fn version_numbers_increment() {
        let (store, dir) = temp_store();
        let g = store.create_game("alex", "Tic tac toe").unwrap();
        assert_eq!(
            store
                .add_version(&g, "const game = 1;", "", "first")
                .unwrap(),
            1
        );
        assert_eq!(
            store
                .add_version(&g, "const game = 2;", "", "second")
                .unwrap(),
            2
        );
        assert_eq!(store.latest_version(&g).unwrap(), Some(2));
        let (rules, _) = store.get_version(&g, 1).unwrap().unwrap();
        assert_eq!(rules, "const game = 1;");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn commit_move_bumps_seq_and_appends_log() {
        let (store, dir) = temp_store();
        let g = store.create_game("alex", "Tic tac toe").unwrap();
        store.add_version(&g, "const game = 1;", "", "").unwrap();
        let seats = vec![Seat {
            player: "p0".into(),
            kind: "human".into(),
            user_id: Some("alex".into()),
            level: None,
            name: "Alex".into(),
        }];
        let m = store
            .create_match(&g, 1, &serde_json::json!({}), new_seed(), &seats)
            .unwrap();
        store
            .start_match(&m, &serde_json::json!({"public": {}}))
            .unwrap();
        store
            .commit_move(
                &m,
                &MoveCommit {
                    next_seq: 1,
                    snapshot: &serde_json::json!({"public": {"board": [1]}}),
                    status: "playing",
                    player: "p0",
                    move_name: "play",
                    args: &serde_json::json!({"cell": 0}),
                },
            )
            .unwrap();
        let match_row = store.get_match(&m).unwrap().unwrap();
        assert_eq!(match_row.seq, 1);
        assert_eq!(match_row.status, "playing");
        // A stale commit at the same seq is refused, not applied twice.
        assert!(store
            .commit_move(
                &m,
                &MoveCommit {
                    next_seq: 1,
                    snapshot: &serde_json::json!({"public": {}}),
                    status: "playing",
                    player: "p0",
                    move_name: "play",
                    args: &serde_json::json!({}),
                },
            )
            .is_err());
        let log = store.move_log(&m).unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].2, "play");
        let _ = std::fs::remove_dir_all(dir);
    }
}
