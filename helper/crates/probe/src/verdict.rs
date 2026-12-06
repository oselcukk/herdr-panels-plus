//! The `trash` verdict (PROTOCOL.md, "Delete"): which exit code a record of one shell operation earns.
//! Pure, so it is tested on every platform; `win/trash.rs` records the operation and calls [`judge`].
//!
//! A Windows question is told apart by *when* it appeared relative to what the shell had decided, never
//! by its text (which is localised):
//!
//! - The recycle pass ([`Pass::Recycle`]) runs with `FOF_NOCONFIRMATION`, so Windows asks no "move to
//!   the Recycle Bin?" and no "permanently delete?" question before deleting. The only question it can
//!   show is the warning that `FOF_WANTNUKEWARNING` keeps: the item, already handed to the Recycle Bin
//!   (`PreDeleteItem` with `TSF_DELETE_RECYCLE_IF_POSSIBLE`), cannot be recycled after all. A permanent
//!   delete in this pass counts as asked only when a window appeared after that `PreDeleteItem` and
//!   before the `PostDeleteItem` that reported no Recycle Bin item. A `PreDeleteItem` without
//!   `TSF_DELETE_RECYCLE_IF_POSSIBLE` (the shell has decided the item will not be recycled) is always
//!   vetoed, question or not.
//! - Only then, the permanent pass ([`Pass::Permanent`]): a delete that does not ask for the Recycle Bin
//!   at all (no `FOF_ALLOWUNDO`), so every question Windows shows in it is about deleting for good, and it
//!   appears after the shell's no-recycle decision was observed. Its `PreDeleteItem` is vetoed unless such
//!   a question was seen first.

/// Which of the two operations a record belongs to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pass {
    Recycle,
    Permanent,
}

/// `TSF_DELETE_RECYCLE_IF_POSSIBLE` (shobjidl_core.h).
pub const TSF_RECYCLE: u32 = 0x80;
/// `COPYENGINE_E_USER_CANCELLED`, `HRESULT_FROM_WIN32(ERROR_CANCELLED)`: the user said No / Cancel.
pub const CANCELLED: [u32; 2] = [0x8027_0000, 0x8007_04C7];

/// What the progress sink and the window watcher saw during one operation. Window counts are the number
/// of the helper's own windows seen since the operation started, taken at each call.
#[derive(Clone, Debug, Default)]
pub struct Record {
    /// Flags of the first `PreDeleteItem`, and the windows seen by then.
    pub pre: Option<(u32, usize)>,
    /// `PreDeleteItem` calls vetoed (E_ABORT).
    pub vetoed: u32,
    /// Successful `PostDeleteItem` calls that created a Recycle Bin item.
    pub recycled: u32,
    /// Successful `PostDeleteItem` calls without one (deleted for good), and the windows seen at the first.
    pub nobin: u32,
    pub nobin_windows: Option<usize>,
    /// The first failed `PostDeleteItem`'s HRESULT, a veto's own E_ABORT left out.
    pub failed: Option<u32>,
    /// `PerformOperations`' HRESULT (0 = S_OK) and `GetAnyOperationsAborted`.
    pub performed: u32,
    pub aborted: bool,
    /// Windows seen in the whole operation.
    pub windows: usize,
}

/// The verdict: an exit code and its reason, or "run the permanent pass".
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Verdict {
    Exit(i32, &'static str),
    /// The recycle pass was vetoed: run the permanent pass.
    NextPass,
}

fn cancel(hr: u32) -> bool {
    CANCELLED.contains(&hr)
}

impl Record {
    /// Windows that appeared after the first `PreDeleteItem`.
    fn after_pre(&self) -> usize {
        self.windows.saturating_sub(self.pre.map(|p| p.1).unwrap_or(self.windows))
    }
    /// Windows seen before the first `PreDeleteItem` (all of them when there was none).
    fn before_pre(&self) -> usize {
        self.pre.map(|p| p.1).unwrap_or(self.windows)
    }
    fn cancelled(&self) -> bool {
        cancel(self.performed) || self.failed.is_some_and(cancel) || (self.aborted && self.failed.is_none())
    }
}

/// The belt, asked by `PreDeleteItem`: veto (true) or let the shell go on. `windows`: seen so far.
pub fn veto(pass: Pass, flags: u32, windows: usize) -> bool {
    match pass {
        // The shell has decided not to recycle: never in this pass.
        Pass::Recycle => flags & TSF_RECYCLE == 0,
        // A delete for good, and Windows has not asked about it.
        Pass::Permanent => flags & TSF_RECYCLE == 0 && windows == 0,
    }
}

/// The exit code for a finished operation. `exists`: the item is still where it was.
pub fn judge(pass: Pass, r: &Record, exists: bool) -> Verdict {
    if !exists {
        if r.recycled > 0 && r.nobin == 0 && r.performed == 0 {
            return Verdict::Exit(0, "recycled");
        }
        let asked = match pass {
            // The warning came while the shell was deleting an item it had meant to recycle.
            Pass::Recycle => matches!(r.pre, Some((f, at)) if f & TSF_RECYCLE != 0 && r.nobin_windows.is_some_and(|n| n > at)),
            // The question came before the shell started deleting for good.
            Pass::Permanent => matches!(r.pre, Some((f, at)) if f & TSF_RECYCLE == 0 && at > 0),
        };
        if r.nobin > 0 && asked {
            return Verdict::Exit(5, "deleted for good after Windows asked about deleting it for good and the answer was Yes");
        }
        return Verdict::Exit(4, "DELETED WITHOUT A RECYCLE BIN ITEM AND WITHOUT WINDOWS ASKING ABOUT A PERMANENT DELETE");
    }
    if pass == Pass::Recycle && r.vetoed > 0 {
        return Verdict::NextPass;
    }
    if r.vetoed > 0 {
        return Verdict::Exit(2, "refused: the delete would be permanent and Windows did not ask about it; left in place");
    }
    // A failure that is not the user's No (a locked file, also after a Yes): an error.
    if r.failed.is_some_and(|h| !cancel(h)) {
        return Verdict::Exit(1, "error: the delete failed; left in place");
    }
    let asked = match pass {
        Pass::Recycle => r.after_pre() > 0,
        Pass::Permanent => r.before_pre() > 0,
    };
    if r.cancelled() && asked {
        return Verdict::Exit(3, "kept: Windows asked about deleting it for good and the answer was No; left in place");
    }
    Verdict::Exit(1, "not recycled; left in place")
}

#[cfg(test)]
mod tests {
    use super::*;
    use Pass::*;

    fn code(v: Verdict) -> i32 {
        match v {
            Verdict::Exit(c, _) => c,
            Verdict::NextPass => -1,
        }
    }

    // CI run 47599711951 (x64), confirmation off, normal file: pre flags 0x280, recycled, no window.
    #[test]
    fn recycled_is_0() {
        let r = Record { pre: Some((0x280, 0)), recycled: 1, ..Default::default() };
        assert_eq!(code(judge(Recycle, &r, false)), 0);
    }

    // The adversary's case (hpp-xplat-adv2 #1): "Move this file to the Recycle Bin?" answered Yes before the
    // shell started (window before PreDeleteItem, flags say recycle), then a permanent delete with no further
    // question. Windows never asked about a permanent delete: 4, not 5.
    #[test]
    fn recycle_question_then_permanent_delete_is_4() {
        let r = Record { pre: Some((0x280, 1)), nobin: 1, nobin_windows: Some(1), windows: 1, ..Default::default() };
        assert_eq!(code(judge(Recycle, &r, false)), 4);
    }

    // Same, in the permanent pass a question after PreDeleteItem does not count either.
    #[test]
    fn permanent_pass_needs_the_question_first() {
        let r = Record { pre: Some((0x200, 0)), nobin: 1, nobin_windows: Some(1), windows: 1, ..Default::default() };
        assert_eq!(code(judge(Permanent, &r, false)), 4);
    }

    // Run 47599711951, MaxCapacity answered Yes: pre@20ms flags 0x280, the too-big warning @62ms, post nobin.
    #[test]
    fn too_big_warning_yes_is_5() {
        let r = Record { pre: Some((0x280, 0)), nobin: 1, nobin_windows: Some(1), windows: 1, ..Default::default() };
        assert_eq!(code(judge(Recycle, &r, false)), 5);
    }

    // MaxCapacity answered No: post failed 0x80270000, aborted.
    #[test]
    fn too_big_warning_no_is_3() {
        let r = Record { pre: Some((0x280, 0)), failed: Some(0x8027_0000), aborted: true, windows: 1, ..Default::default() };
        assert_eq!(code(judge(Recycle, &r, true)), 3);
    }

    // NukeOnDelete / NoRecycleFiles / UNC: PreDeleteItem without TSF_DELETE_RECYCLE_IF_POSSIBLE in the
    // recycle pass is vetoed whatever was seen, then the permanent pass decides.
    #[test]
    fn no_recycle_pre_goes_to_the_permanent_pass() {
        assert!(veto(Recycle, 0x200, 0));
        assert!(veto(Recycle, 0x200, 3));
        assert!(!veto(Recycle, 0x280, 0));
        let r = Record { pre: Some((0x200, 0)), vetoed: 1, failed: None, ..Default::default() };
        assert_eq!(judge(Recycle, &r, true), Verdict::NextPass);
    }

    // Permanent pass: Windows asked (window before PreDeleteItem), Yes -> 5; no question -> belt -> 2.
    #[test]
    fn permanent_pass_question_decides() {
        assert!(!veto(Permanent, 0x200, 1));
        assert!(veto(Permanent, 0x200, 0));
        let yes = Record { pre: Some((0x200, 1)), nobin: 1, nobin_windows: Some(1), windows: 1, ..Default::default() };
        assert_eq!(code(judge(Permanent, &yes, false)), 5);
        let quiet = Record { pre: Some((0x200, 0)), vetoed: 1, ..Default::default() };
        assert_eq!(code(judge(Permanent, &quiet, true)), 2);
        // No: PerformOperations returns COPYENGINE_E_USER_CANCELLED before any PreDeleteItem.
        let no = Record { performed: 0x8027_0000, aborted: true, windows: 1, ..Default::default() };
        assert_eq!(code(judge(Permanent, &no, true)), 3);
    }

    // A locked file after the user said Yes: the delete fails with a sharing error. An error (1), not "the
    // user said No" (3), although a question was seen and the operation reports aborted.
    #[test]
    fn locked_after_yes_is_an_error_not_no() {
        let r = Record { pre: Some((0x200, 1)), failed: Some(0x8007_0020), aborted: true, windows: 1, ..Default::default() };
        assert_eq!(code(judge(Permanent, &r, true)), 1);
        let r = Record { pre: Some((0x280, 0)), failed: Some(0x8027_0027), aborted: true, windows: 1, ..Default::default() };
        assert_eq!(code(judge(Recycle, &r, true)), 1);
    }

    // Gone, a bin item and also a permanent one, or no item record at all: never 0.
    #[test]
    fn gone_without_a_clean_recycle_is_not_0() {
        let r = Record { pre: Some((0x280, 0)), recycled: 1, nobin: 1, ..Default::default() };
        assert_eq!(code(judge(Recycle, &r, false)), 4);
        assert_eq!(code(judge(Recycle, &Record::default(), false)), 4);
    }
}
