//! Codex's `state_5.sqlite`: the same recursive query as `LINUX_SCRIPT`, read-only through the bundled
//! SQLite (never `immutable`: the WAL must be read), rows as `sqlite3 -json` writes them.

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use std::path::Path;
use std::time::Duration;

/// The query, around the quoted id list.
pub fn query(ids: &[String]) -> String {
    let list = ids.iter().map(|i| format!("'{i}'")).collect::<Vec<_>>().join(",");
    format!(
        "with recursive tr(id) as (select id from threads where id in ({list}) union select e.child_thread_id from thread_spawn_edges e join tr on e.parent_thread_id = tr.id) select t.id, t.name, t.cwd, t.created_at_ms as created, t.rollout_path as path, t.agent_nickname as nick, t.agent_path as apath, t.model, t.reasoning_effort as effort, e.parent_thread_id as parent from threads t join tr on t.id = tr.id left join thread_spawn_edges e on e.child_thread_id = t.id"
    )
}

/// The rows as one line of JSON, and every row's `path` (for the `W` lines). `ids` must be uuids.
pub fn threads(db: &Path, ids: &[String]) -> Result<(String, Vec<String>), String> {
    if !ids.iter().all(|i| crate::scan::is_uuid(i)) {
        return Err("not a thread id".into());
    }
    if !db.is_file() {
        return Err(format!("no {}", db.display()));
    }
    let c = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|e| e.to_string())?;
    c.busy_timeout(Duration::from_millis(250)).map_err(|e| e.to_string())?;
    let mut st = c.prepare(&query(ids)).map_err(|e| e.to_string())?;
    let names: Vec<String> = st.column_names().map(|s| s.to_string()).collect();
    let mut rows = st.query([]).map_err(|e| e.to_string())?;
    let mut json = String::from("[");
    let mut paths = Vec::new();
    let mut first = true;
    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
        if !first {
            json.push(',');
        }
        first = false;
        json.push('{');
        for (i, n) in names.iter().enumerate() {
            if i > 0 {
                json.push(',');
            }
            json.push_str(&serde_json::to_string(n).unwrap_or_default());
            json.push(':');
            let v = match r.get_ref(i).map_err(|e| e.to_string())? {
                ValueRef::Null => serde_json::Value::Null,
                ValueRef::Integer(x) => x.into(),
                ValueRef::Real(x) => serde_json::Number::from_f64(x).map(serde_json::Value::Number).unwrap_or(serde_json::Value::Null),
                ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned().into(),
                ValueRef::Blob(b) => String::from_utf8_lossy(b).into_owned().into(),
            };
            if n == "path" {
                if let Some(p) = v.as_str() {
                    paths.push(p.to_string());
                }
            }
            json.push_str(&v.to_string());
        }
        json.push('}');
    }
    json.push(']');
    Ok((json, paths))
}
