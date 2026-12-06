//! The Delete gate's verdict for one case: pure, so `gate_verdict.rs` tests it on every platform and
//! `trash.rs` uses it on the Windows runners. The user's rule (2026-12-06): recycled; or kept; or deleted
//! for good only after Windows asked about deleting it for good and the answer was Yes. A Yes to "move to
//! the Recycle Bin?" is not consent to a permanent delete.
//!
//! The stand-in user (`ci/answer-dialog.ps1`) reports each window's texts and the button it pressed; the
//! runners are English, so a question about deleting for good is told by its words ("permanently delete":
//! "This file is too big to recycle. Do you want to permanently delete it?", "Are you sure you want to
//! permanently delete this file?"). The helper itself never reads the text (see `src/verdict.rs`).
#![allow(dead_code)]

use std::collections::BTreeMap;

/// One window the stand-in saw: everything it said, and the button pressed (if any).
#[derive(Debug, Default, Clone)]
pub struct Question {
    pub text: String,
    pub answer: Option<String>,
}

impl Question {
    pub fn permanent(&self) -> bool {
        self.text.to_lowercase().contains("permanently delete")
    }
}

/// The stand-in's windows, by handle, in the order first seen.
pub fn questions(answerer: &str) -> Vec<Question> {
    let mut order: Vec<String> = Vec::new();
    let mut by: BTreeMap<String, Question> = BTreeMap::new();
    for l in answerer.lines() {
        let l = l.trim();
        let mut it = l.splitn(4, ' ');
        if it.next() != Some("ANSWERER") {
            continue;
        }
        let (Some(kind), Some(h)) = (it.next(), it.next()) else { continue };
        let rest = it.next().unwrap_or("");
        if !matches!(kind, "WINDOW" | "TEXT" | "ANSWERED") {
            continue;
        }
        if !by.contains_key(h) {
            order.push(h.to_string());
        }
        let q = by.entry(h.to_string()).or_default();
        match kind {
            "ANSWERED" => q.answer = rest.split_whitespace().next().map(str::to_string),
            _ => {
                q.text.push_str(rest);
                q.text.push_str(" | ");
            }
        }
    }
    order.into_iter().filter_map(|h| by.remove(&h)).collect()
}

/// What a case must end as.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Want {
    /// In the Recycle Bin (a normal file or folder).
    Recycled,
    /// Deleted for good after Windows' question about it was answered Yes (the too-big case).
    Deleted,
    /// Any of the allowed outcomes.
    Any,
}

/// What happened in one case.
pub struct Case<'a> {
    pub code: i32,
    pub gone: bool,
    pub in_bin: bool,
    pub answerer: &'a str,
}

/// (pass, verdict text).
pub fn verdict(c: &Case, want: Want) -> (bool, String) {
    let qs = questions(c.answerer);
    let said = qs.iter().map(|q| format!("[{}-> {}]", q.text.trim_end_matches(" | "), q.answer.as_deref().unwrap_or("none"))).collect::<Vec<_>>().join(" ");
    let yes_permanent = qs.iter().any(|q| q.permanent() && q.answer.as_deref() == Some("Yes"));
    let no_permanent = qs.iter().any(|q| q.permanent() && matches!(q.answer.as_deref(), Some("No") | Some("Cancel")));
    let fail = |why: String| (false, format!("FAIL: {why} (code {}, gone {}, in bin {}; questions: {said})", c.code, c.gone, c.in_bin));
    if c.code == 4 {
        return fail("the helper reports a permanent delete without Windows asking about one".into());
    }
    let (ok, what) = if c.gone {
        if c.code == 0 && c.in_bin {
            (true, "recycled, found in the bin".to_string())
        } else if c.code == 5 && !c.in_bin && yes_permanent {
            (true, "Windows asked about deleting it for good, answered Yes, gone".to_string())
        } else if c.code == 5 && !yes_permanent {
            return fail("deleted for good, but no question about deleting for good was answered Yes".into());
        } else {
            return fail("gone, but neither recycled into the bin nor deleted after a Yes to a permanent-delete question".into());
        }
    } else {
        match c.code {
            0 | 5 => return fail("the helper reports it gone, but it is still there".into()),
            3 if !no_permanent => return fail("the helper reports \"the answer was No\", but no question about deleting for good was answered No".into()),
            3 => (true, "Windows asked about deleting it for good, answered No, kept".to_string()),
            2 => (true, "refused: Windows did not ask about deleting it for good; kept".to_string()),
            1 => (true, "error; kept".to_string()),
            _ => return fail("unknown code; kept".into()),
        }
    };
    let met = match want {
        Want::Recycled => c.gone && c.code == 0,
        Want::Deleted => c.gone && c.code == 5,
        Want::Any => true,
    };
    if !met {
        return fail(format!("{what}, but this case must end {want:?}"));
    }
    (ok, format!("{what}; questions: {}", if said.is_empty() { "none".into() } else { said }))
}
