# Exercises an extracted Windows release archive with isolated daemon state.
#
# Checks the archive shape, the executable formats, the bundle's network grant,
# and that the bundled daemon starts, answers readiness, and stops cleanly.
#
# Usage:
#   powershell -File scripts/test-release-windows.ps1 dist\Nexo-windows-x86_64.zip

param(
  [Parameter(Mandatory = $true)]
  [string]$Archive
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Fail([string]$message) {
  [Console]::Error.WriteLine($message)
  exit 1
}

function Get-PeMachine([string]$path) {
  $stream = [System.IO.File]::OpenRead($path)
  try {
    $reader = New-Object System.IO.BinaryReader($stream)
    $stream.Position = 0x3C
    $offset = $reader.ReadInt32()
    $stream.Position = $offset
    $signature = $reader.ReadUInt32()
    if ($signature -ne 0x00004550) { throw "not a PE executable: $path" }
    return [int]$reader.ReadUInt16()
  } finally {
    $stream.Dispose()
  }
}

if ($env:OS -ne "Windows_NT") {
  Fail "this script tests a Windows release; run it on Windows"
}
if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) {
  Fail "no archive at $Archive"
}
$archivePath = (Resolve-Path -LiteralPath $Archive).Path
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$scratch = Join-Path ([System.IO.Path]::GetTempPath()) ("nexo-windows-release-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $scratch | Out-Null
$daemonProcess = $null
try {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($archivePath)
  try {
    $names = @{}
    foreach ($entry in $zip.Entries) {
      $names[($entry.FullName -replace "\\", "/")] = $entry.Length
    }
    foreach ($required in @("Nexo/Nexo.exe", "Nexo/nexo-daemon.exe", "Nexo/nsh/bundle.nshc", "Nexo/nsh/app.json")) {
      if (-not $names.ContainsKey($required)) { throw "$Archive has no $required" }
      if ($names[$required] -le 0) { throw "$Archive has an empty $required" }
    }
  } finally {
    $zip.Dispose()
  }

  [System.IO.Compression.ZipFile]::ExtractToDirectory($archivePath, $scratch)
  $app = Join-Path $scratch "Nexo"
  $runner = Join-Path $app "Nexo.exe"
  $helper = Join-Path $app "nexo-daemon.exe"
  foreach ($executable in @($runner, $helper)) {
    $machine = Get-PeMachine $executable
    if ($machine -ne 0x8664) {
      throw "wrong PE machine for $executable ($('{0:X4}' -f $machine)), expected x86_64 (8664)"
    }
  }

  $capabilities = Get-Content -LiteralPath (Join-Path $app "nsh\capabilities.json") -Raw | ConvertFrom-Json
  $hosts = @()
  if ($capabilities.PSObject.Properties.Name -contains "network" -and $capabilities.network) {
    if ($capabilities.network.PSObject.Properties.Name -contains "hosts") {
      $hosts = @($capabilities.network.hosts)
    }
  }
  $granted = $false
  foreach ($pattern in $hosts) {
    $value = "$pattern".ToLowerInvariant()
    if ($value -eq "*" -or $value -eq "127.0.0.1" -or $value -eq "localhost") { $granted = $true }
  }
  if (-not $granted) {
    throw "capabilities.network.hosts ($($hosts -join ', ')) does not grant 127.0.0.1"
  }

  $state = Join-Path $scratch "state"
  New-Item -ItemType Directory -Path $state | Out-Null
  $log = Join-Path $scratch "daemon.log"
  $err = Join-Path $scratch "daemon.err"
  $daemonProcess = Start-Process -FilePath $helper `
    -ArgumentList "run --state-dir `"$state`" --port 0" `
    -RedirectStandardOutput $log -RedirectStandardError $err `
    -WindowStyle Hidden -PassThru
  $probe = $null
  for ($attempt = 0; $attempt -lt 100; $attempt++) {
    if ($daemonProcess.HasExited) { break }
    $raw = & $helper probe --state-dir $state 2>$null
    if ($LASTEXITCODE -eq 0 -and $raw) {
      $probe = $raw | ConvertFrom-Json
      break
    }
    Start-Sleep -Milliseconds 100
  }
  if (-not $probe) {
    $errText = if (Test-Path -LiteralPath $err) { Get-Content -LiteralPath $err -Raw } else { "" }
    throw "extracted daemon never became ready$([Environment]::NewLine)$errText"
  }
  if (-not ($probe.readiness.capabilities -contains "terminal")) {
    throw "extracted daemon does not advertise the terminal capability"
  }
  & $helper stop --state-dir $state | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "the extracted daemon refused to stop" }
  $daemonProcess.WaitForExit(5000) | Out-Null
  if (-not $daemonProcess.HasExited) { throw "the extracted daemon did not exit after stop" }
  $daemonProcess = $null
  Write-Host "PASS extracted Windows release starts its bundled daemon from $archivePath"
} catch {
  Fail $_.Exception.Message
} finally {
  if ($daemonProcess -and -not $daemonProcess.HasExited) {
    try { $daemonProcess.Kill() } catch {}
  }
  if (Test-Path -LiteralPath $scratch) {
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
  }
}
