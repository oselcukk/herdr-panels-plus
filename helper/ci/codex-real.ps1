# Risk check (design §4/§11): does the real Codex CLI on Windows keep its rollout open while a turn runs,
# and how does its process show up? Installs @openai/codex from npm, points it at a provider that never
# answers (a non-routable address), so the turn stays in flight, then asks the helper. Informational:
# failures here do not fail the build. Usage: codex-real.ps1 <probe.exe>
param([string]$Probe)
$ErrorActionPreference = 'Continue'
$h = Join-Path $env:RUNNER_TEMP ("codex-real-" + [guid]::NewGuid())
New-Item -ItemType Directory -Force $h | Out-Null
$cx = Join-Path $h '.codex'
New-Item -ItemType Directory -Force $cx | Out-Null
Set-Content -Path (Join-Path $cx 'config.toml') -Encoding ascii -Value @"
model = "gpt-5"
model_provider = "blackhole"
[model_providers.blackhole]
name = "blackhole"
base_url = "http://10.255.255.1:9/v1"
env_key = "BLACKHOLE_KEY"
wire_api = "responses"
"@
npm install -g @openai/codex 2>&1 | Select-Object -Last 3
$env:CODEX_HOME = $cx
$env:BLACKHOLE_KEY = 'sk-not-a-key'
$env:HC_TERMINAL_ID = 'real-codex'
$work = Join-Path $h 'work'
New-Item -ItemType Directory -Force $work | Out-Null
$cmd = (Get-Command codex.cmd -ErrorAction SilentlyContinue).Source
Write-Output "RISK: codex launcher: $cmd"
if (-not $cmd) { Write-Output 'RISK: codex not installable here; Codex rollout question stays open'; exit 0 }
$p = Start-Process -FilePath $cmd -ArgumentList @('exec', '--skip-git-repo-check', 'say hi') -WorkingDirectory $work -PassThru -RedirectStandardOutput (Join-Path $h 'out.txt') -RedirectStandardError (Join-Path $h 'err.txt')
if (-not $p) { Write-Output 'RISK: codex did not start; Codex rollout question stays open'; exit 0 }
Start-Sleep -Seconds 15
Write-Output '--- processes named like codex (pid, ppid, name, argv) ---'
& $Probe procs | Select-String -Pattern 'codex' | ForEach-Object { $_.Line }
Write-Output '--- rollout files ---'
Get-ChildItem -Recurse -Path (Join-Path $cx 'sessions') -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName + ' ' + $_.Length }
Write-Output '--- codex-threads ---'
& $Probe codex-threads
$pids = (& $Probe procs | Select-String -Pattern 'codex' | ForEach-Object { 'X:' + ($_.Line -split "`t")[0] })
Write-Output '--- round X: every codex-named process (P lines of them, F/Q/W/!) ---'
$r = & $Probe round @pids
$r | Where-Object { $_ -match '^(F|Q|W|!)\t' -or ($_ -match '^P ' -and $_ -match 'codex') }
if (-not (Get-ChildItem -Recurse -Path (Join-Path $cx 'sessions') -Filter 'rollout-*' -ErrorAction SilentlyContinue)) { Write-Output 'RISK: codex wrote no rollout here (turn never started); question stays open' }
elseif ($r -match '^F\t') { Write-Output 'RISK: Codex holds its rollout open while a turn is in flight: YES' } else { Write-Output 'RISK: Codex holds its rollout open while a turn is in flight: NOT SEEN' }
Write-Output '--- codex stderr (last lines) ---'
Get-Content (Join-Path $h 'err.txt') -ErrorAction SilentlyContinue | Select-Object -Last 8
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Get-Process | Where-Object { $_.ProcessName -like 'codex*' } | Stop-Process -Force -ErrorAction SilentlyContinue
exit 0
