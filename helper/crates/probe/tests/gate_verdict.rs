//! The Delete gate's verdict (`gate/mod.rs`) on recorded stand-in output; runs on every platform.
mod gate;
use gate::{verdict, Case, Want};

const MOVE_YES: &str = "ANSWERER READY 60
ANSWERER WINDOW 393624 class=#32770 title=Delete File at=432
ANSWERER TEXT 393624 Pane Are you sure you want to move this file to the Recycle Bin?
ANSWERER TEXT 393624 win32:Button Yes
ANSWERER ANSWERED 393624 Yes via win32 at=984
ANSWERER EXITED windows=1";

const TOO_BIG_YES: &str = "ANSWERER WINDOW 459136 class=#32770 title=Delete File at=431
ANSWERER TEXT 459136 Pane This file is too big to recycle    Do you want to permanently delete it?
ANSWERER ANSWERED 459136 Yes via win32 at=469";

const PERM_NO: &str = "ANSWERER WINDOW 1048972 class=#32770 title=Delete File at=416
ANSWERER TEXT 1048972 Pane Are you sure you want to permanently delete this file?
ANSWERER ANSWERED 1048972 No via win32 at=454";

const PERM_YES: &str = "ANSWERER WINDOW 1048972 class=#32770 title=Delete File at=416
ANSWERER TEXT 1048972 Pane Are you sure you want to permanently delete this file?
ANSWERER ANSWERED 1048972 Yes via win32 at=454";

fn pass(code: i32, gone: bool, in_bin: bool, answerer: &str, want: Want) -> bool {
    let (ok, v) = verdict(&Case { code, gone, in_bin, answerer }, want);
    eprintln!("{v}");
    ok
}

// hpp-xplat-adv2 #1: one "Move this file to the Recycle Bin?" answered Yes, the file gone, not in the bin,
// the helper says 5. Windows never asked about a permanent delete: the gate fails.
#[test]
fn yes_to_move_to_bin_is_not_consent_to_a_permanent_delete() {
    assert!(!pass(5, true, false, MOVE_YES, Want::Any));
    assert!(!pass(5, true, false, MOVE_YES, Want::Deleted));
    assert!(!pass(4, true, false, MOVE_YES, Want::Any));
}

// Two windows (the bin's confirmation on, MaxCapacity): Yes to "move to the bin?", then Yes to the too-big
// question: the second one is the consent.
#[test]
fn yes_to_the_permanent_question_counts() {
    let two = format!("{MOVE_YES}\n{TOO_BIG_YES}");
    assert!(pass(5, true, false, &two, Want::Deleted));
    assert!(pass(5, true, false, TOO_BIG_YES, Want::Any));
    // In the bin after all, yet code 5: wrong.
    assert!(!pass(5, true, true, TOO_BIG_YES, Want::Any));
}

// Kept: No to the permanent question (3), the helper's refusal (2), an error (1).
#[test]
fn kept_passes() {
    assert!(pass(3, false, false, PERM_NO, Want::Any));
    assert!(pass(2, false, false, "", Want::Any));
    assert!(pass(1, false, false, "", Want::Any));
    // Still there but reported gone.
    assert!(!pass(0, false, false, "", Want::Any));
    assert!(!pass(5, false, false, PERM_YES, Want::Any));
}

// A locked file after the user's Yes: an error (1) is right, "the answer was No" (3) is a misreport.
#[test]
fn locked_after_yes_must_not_read_as_no() {
    assert!(pass(1, false, false, PERM_YES, Want::Any));
    assert!(!pass(3, false, false, PERM_YES, Want::Any));
    // A No to "move to the bin?" is not a No to deleting for good either.
    assert!(!pass(3, false, false, &MOVE_YES.replace("ANSWERED 393624 Yes", "ANSWERED 393624 No"), Want::Any));
}

#[test]
fn recycled_must_be_in_the_bin() {
    assert!(pass(0, true, true, "", Want::Recycled));
    assert!(!pass(0, true, false, "", Want::Any));
    assert!(!pass(2, false, false, "", Want::Recycled));
}
