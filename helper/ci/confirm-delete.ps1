# The Recycle Bin's "Display delete confirmation dialog" setting (SHELLSTATE.fNoConfirmRecycle), read or
# set through SHGetSetSettings, as the bin's Properties dialog does. Used by the trash tests (§11 test 7)
# to run each case with the setting off (Windows' default) and on.
# Usage: confirm-delete.ps1 [-Set on|off]   Prints "CONFIRM was=<on|off> now=<on|off>".
param([string]$Set = '')
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class HpShellState {
  [StructLayout(LayoutKind.Sequential)]
  public struct SHELLSTATE {
    public uint bits1; public uint dwWin95Unused; public uint uWin95Unused; public int lParamSort;
    public int iSortDirection; public uint version; public uint uNotUsed; public uint bits2;
  }
  [DllImport("shell32.dll")] public static extern void SHGetSetSettings(ref SHELLSTATE s, uint mask, bool set);
  public const uint SSF_NOCONFIRMRECYCLE = 0x00008000;
  public const uint NO_CONFIRM_BIT = 0x4;   // fNoConfirmRecycle: the third bit field of SHELLSTATE
  public static bool Confirm() { var s = new SHELLSTATE(); SHGetSetSettings(ref s, SSF_NOCONFIRMRECYCLE, false); return (s.bits1 & NO_CONFIRM_BIT) == 0; }
  public static void SetConfirm(bool on) {
    var s = new SHELLSTATE(); SHGetSetSettings(ref s, SSF_NOCONFIRMRECYCLE, false);
    s.bits1 = on ? (s.bits1 & ~NO_CONFIRM_BIT) : (s.bits1 | NO_CONFIRM_BIT);
    SHGetSetSettings(ref s, SSF_NOCONFIRMRECYCLE, true);
  }
}
"@
$was = [HpShellState]::Confirm()
if ($Set -eq 'on') { [HpShellState]::SetConfirm($true) } elseif ($Set -eq 'off') { [HpShellState]::SetConfirm($false) }
$now = [HpShellState]::Confirm()
"CONFIRM was=$(if ($was) { 'on' } else { 'off' }) now=$(if ($now) { 'on' } else { 'off' })"
