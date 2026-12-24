# Runs the app's tests on Windows against a state directory of this run's own.
#
# Mirrors `scripts/test.sh`: builds the daemon the isolated app starts, gives the
# run a temporary state directory with its own daemon, stops and removes both
# when the run ends, and points every agent at its scripted fixture.
#
# Usage:
#   powershell -File scripts/test.ps1                                    # every test file
#   powershell -File scripts/test.ps1 tests\protocol.test.tsx --target windows

param(
  [Parameter(Position = 0, ValueFromRemainingArguments = $true)]
  [string[]]$TestArgs = @()
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $root

$helper = $env:NEXO_HELPER_PATH
if (-not $helper) {
  cargo build -q -p nexo-daemon
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  $helper = Join-Path $root "target\debug\nexo-daemon.exe"
}
if (-not (Test-Path -LiteralPath $helper -PathType Leaf)) {
  [Console]::Error.WriteLine("the daemon for the tests is missing: $helper")
  exit 1
}

$owned = $false
$state = $env:NEXO_STATE_DIR
if (-not $state) {
  $state = Join-Path ([System.IO.Path]::GetTempPath()) ("nexo-test-" + [Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $state | Out-Null
  $owned = $true
}

$saved = @{}
$names = @(
  "NEXO_STATE_DIR", "NEXO_HELPER_PATH", "NEXO_PORT", "NEXO_USAGE_SCAN_HOME",
  "PI_BINARY", "DSH_BINARY", "CODEX_BINARY", "CLAUDE_BINARY", "OMP_BINARY",
  "EI_BINARY", "AGY_BINARY"
)
foreach ($name in $names) {
  $saved[$name] = [Environment]::GetEnvironmentVariable($name)
}

try {
  $env:NEXO_STATE_DIR = $state
  $env:NEXO_HELPER_PATH = $helper
  # An OS-assigned port keeps this run's daemon clear of a fixed-port daemon.
  $env:NEXO_PORT = "0"
  # Isolate historical transcript scanning (`usage.list`) from the developer's
  # real agent directories unless the caller explicitly set a scan root.
  if (-not $env:NEXO_USAGE_SCAN_HOME) {
    $env:NEXO_USAGE_SCAN_HOME = $state
  }
  $fixtures = [ordered]@{
    PI_BINARY = "tests\support\fake-pi.cmd"
    DSH_BINARY = "tests\support\fake-dsh.cmd"
    CODEX_BINARY = "tests\support\fake-codex.cmd"
    CLAUDE_BINARY = "tests\support\fake-claude.cmd"
    OMP_BINARY = "tests\support\fake-omp.cmd"
    EI_BINARY = "tests\support\fake-ei.cmd"
    AGY_BINARY = "tests\support\fake-agy.cmd"
  }
  foreach ($name in $fixtures.Keys) {
    if (-not [Environment]::GetEnvironmentVariable($name)) {
      Set-Item "Env:$name" (Join-Path $root $fixtures[$name])
    }
  }
  New-Item -ItemType Directory -Force -Path (Join-Path $root "shots") | Out-Null
  Write-Host "test state: $state" -ForegroundColor DarkGray
  & nsh test @TestArgs
  $code = $LASTEXITCODE
} finally {
  if ($owned) {
    if (Test-Path -LiteralPath $helper -PathType Leaf) {
      & $helper stop --state-dir $state 2>$null | Out-Null
    }
    Remove-Item -LiteralPath $state -Recurse -Force -ErrorAction SilentlyContinue
  }
  foreach ($name in $names) {
    if ($null -eq $saved[$name]) {
      Remove-Item "Env:$name" -ErrorAction SilentlyContinue
    } else {
      Set-Item "Env:$name" $saved[$name]
    }
  }
}
exit $code
