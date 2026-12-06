# The user's hand in the trash tests (§11 test 7): watches the visible top-level windows of one process
# (the helper running `trash`), prints what each one says, and answers it by pressing the button named
# -Answer ("No" or "Yes"; "Cancel" when the window has no such button). It ends when the process ends or
# after -Seconds. Output lines (all start with "ANSWERER"):
#   ANSWERER READY <ms since start>
#   ANSWERER WINDOW <hwnd> class=<class> title=<title>
#   ANSWERER TEXT <hwnd> <control type> <name>          (UI Automation; also classic child windows)
#   ANSWERER ANSWERED <hwnd> <button> via <uia|win32>
#   ANSWERER NOBUTTON <hwnd>                             (no button to press: the window stays)
#   ANSWERER EXITED windows=<n>  /  ANSWERER TIMEOUT windows=<n>
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File answer-dialog.ps1 -ProcessId <pid> -Answer No
param([int]$ProcessId, [string]$Answer = 'No', [int]$Seconds = 40)
$ErrorActionPreference = 'Continue'
$t0 = Get-Date
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class HpWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr r);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static List<IntPtr> Top(uint pid) {
    var r = new List<IntPtr>();
    EnumWindows(delegate (IntPtr h, IntPtr l) { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h)) r.Add(h); return true; }, IntPtr.Zero);
    return r;
  }
  public static List<IntPtr> Kids(IntPtr w) {
    var r = new List<IntPtr>();
    EnumChildWindows(w, delegate (IntPtr h, IntPtr l) { r.Add(h); return true; }, IntPtr.Zero);
    return r;
  }
  public static string Text(IntPtr h) { var s = new StringBuilder(1024); GetWindowText(h, s, 1024); return s.ToString(); }
  public static string Class(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
}
"@
$ms = { [int]((Get-Date) - $t0).TotalMilliseconds }
"ANSWERER READY $(& $ms)"
$clean = { param($s) (($s -replace '&', '') -replace '[\r\n\t]', ' ').Trim() }
$answered = @{}
$count = 0
$deadline = $t0.AddSeconds($Seconds)
while ((Get-Date) -lt $deadline) {
  if (-not (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) { "ANSWERER EXITED windows=$count"; exit 0 }
  $wins = @([HpWin]::Top([uint32]$ProcessId) | Where-Object { ([HpWin]::Class($_)) -notin @('ConsoleWindowClass', 'PseudoConsoleWindow') })
  foreach ($w in $wins) {
    $key = [string]$w
    if ($answered.ContainsKey($key) -and ((Get-Date) - $answered[$key]).TotalSeconds -lt 3) { continue }
    Start-Sleep -Milliseconds 300   # let the dialog finish building its controls
    $count++
    "ANSWERER WINDOW $key class=$([HpWin]::Class($w)) title=$(& $clean ([HpWin]::Text($w))) at=$(& $ms)"
    $buttons = @()
    try {
      $el = [System.Windows.Automation.AutomationElement]::FromHandle($w)
      $all = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
      foreach ($e in $all) {
        $n = & $clean $e.Current.Name
        $t = $e.Current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
        if ($n) { "ANSWERER TEXT $key $t $n" }
        if ($t -eq 'Button' -and $n) { $buttons += , @($n, $e) }
      }
    } catch { "ANSWERER UIAERROR $key $($_.Exception.Message)" }
    $kids = [HpWin]::Kids($w)
    foreach ($k in $kids) {
      $n = & $clean ([HpWin]::Text($k))
      if ($n) { "ANSWERER TEXT $key win32:$([HpWin]::Class($k)) $n" }
    }
    $want = @($Answer)
    if ($Answer -eq 'No') { $want += 'Cancel' }
    $done = $false
    foreach ($name in $want) {
      if ($done) { break }
      foreach ($b in $buttons) {
        if ($b[0] -eq $name) {
          try {
            $b[1].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            "ANSWERER ANSWERED $key $name via uia at=$(& $ms)"; $done = $true; break
          } catch { "ANSWERER UIAERROR $key invoke $name $($_.Exception.Message)" }
        }
      }
      if ($done) { break }
      foreach ($k in $kids) {
        if ([HpWin]::Class($k) -eq 'Button' -and (& $clean ([HpWin]::Text($k))) -eq $name) {
          [void][HpWin]::PostMessage($k, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)   # BM_CLICK
          "ANSWERER ANSWERED $key $name via win32 at=$(& $ms)"; $done = $true; break
        }
      }
    }
    if (-not $done) { "ANSWERER NOBUTTON $key" }
    $answered[$key] = Get-Date
  }
  Start-Sleep -Milliseconds 50
}
"ANSWERER TIMEOUT windows=$count"
