//! `roots`: the git root of each folder without starting `git` (design §1). Walks up from the folder
//! (a missing one is first walked up to one that exists) to the first `.git` that is a folder with
//! `HEAD` or a file starting with `gitdir:`. Differs from `git rev-parse --show-toplevel` only for
//! `safe.directory`, `GIT_DIR`, ceilings and symlinked paths (not resolved here).

use crate::out::{field, line};
use crate::paths::canonical;
use std::path::{Path, PathBuf};

/// `<dir>\t<root>` per folder (`<dir>` as given; an empty root: none).
pub fn roots(home: &Path, dirs: &[String]) -> String {
    let mut out = String::new();
    for d in dirs {
        let r = root_of(home, d).map(|p| canonical(&p.to_string_lossy())).unwrap_or_default();
        line(&mut out, &[&field(d), &field(&r)]);
    }
    out
}

pub fn root_of(home: &Path, d: &str) -> Option<PathBuf> {
    let mut p = match d.strip_prefix('~') {
        Some(rest) => PathBuf::from(format!("{}{}", home.to_string_lossy(), rest)),
        None => PathBuf::from(d),
    };
    if p.as_os_str().is_empty() {
        return None;
    }
    if p.is_relative() {
        p = std::env::current_dir().ok()?.join(p);
    }
    let mut e = p.as_path();
    while !e.is_dir() {
        e = e.parent()?;
    }
    if e.components().any(|c| c.as_os_str() == ".git") {
        return None;
    }
    for a in e.ancestors() {
        let g = a.join(".git");
        let Ok(m) = std::fs::metadata(&g) else { continue };
        if m.is_dir() && g.join("HEAD").is_file() {
            return Some(a.to_path_buf());
        }
        if m.is_file() && std::fs::read(&g).is_ok_and(|b| b.starts_with(b"gitdir:")) {
            return Some(a.to_path_buf());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walks_up() {
        let d = std::env::temp_dir().join(format!("hpcore-roots-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("repo/.git")).unwrap();
        std::fs::write(d.join("repo/.git/HEAD"), "ref: x\n").unwrap();
        std::fs::create_dir_all(d.join("repo/a/b")).unwrap();
        std::fs::create_dir_all(d.join("repo/wt")).unwrap();
        std::fs::write(d.join("repo/wt/.git"), "gitdir: /x\n").unwrap();
        std::fs::create_dir_all(d.join("plain/.git")).unwrap();
        let repo = d.join("repo");
        assert_eq!(root_of(&d, &d.join("repo/a/b/missing/deeper").to_string_lossy()), Some(repo.clone()));
        assert_eq!(root_of(&d, &d.join("repo/wt").to_string_lossy()), Some(repo.join("wt")));
        assert_eq!(root_of(&d, &d.join("repo/.git").to_string_lossy()), None);
        assert_eq!(root_of(&d, "~/repo/a"), Some(repo.clone()));
        let out = roots(&d, &["~/repo/a".into()]);
        assert_eq!(out, format!("~/repo/a\t{}\n", canonical(&repo.to_string_lossy())));
    }
}
