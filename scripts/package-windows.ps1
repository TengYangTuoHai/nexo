# Builds the Windows release of Nexo: the app directory with the daemon beside the
# runner, verifies the bundle and the daemon, and writes the platform archives
# and their checksums.
#
# nsh's packer only copies resources it recognises, so the helper cannot ride
# along in `assets/`. It is placed beside `Nexo.exe` afterwards, which is the
# first place the native bootstrap looks for it.
#
# Usage:
#   powershell -File scripts/package-windows.ps1 [-Out dist] [-Arch x86_64] [-Helper PATH]

param(
  [string]$Out = "dist",
  [string]$Arch = "x86_64",
  [string]$Helper = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Step([string]$label) {
  Write-Host ""
  Write-Host "==> $label" -ForegroundColor Cyan
}

function Fail([string]$message) {
  [Console]::Error.WriteLine($message)
  exit 1
}

function Find-Tool([string]$name, [string]$fallback) {
  $command = Get-Command $name -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  if ($fallback -and (Test-Path -LiteralPath $fallback -PathType Leaf)) {
    return $fallback
  }
  return $null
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

# nsh-core's `HostPattern::matches`: `*` grants everything, `*.suffix` needs the
# host to end in `.suffix` with something in front of the dot, anything else is
# an exact host. Patterns are stored lower-cased.
function Test-HostGranted([string[]]$patterns, [string]$hostName) {
  $hostLower = $hostName.ToLowerInvariant()
  foreach ($pattern in $patterns) {
    $value = "$pattern".ToLowerInvariant()
    if ($value -eq "*") { return $true }
    if ($value.StartsWith("*.")) {
      $suffix = $value.Substring(2)
      if (
        $hostLower.Length -gt $suffix.Length + 1 -and
        $hostLower.EndsWith($suffix) -and
        $hostLower[$hostLower.Length - $suffix.Length - 1] -eq "."
      ) {
        return $true
      }
    } elseif ($value -eq $hostLower) {
      return $true
    }
  }
  return $false
}

function Get-ZipEntryNames([string]$path) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($path)
  try {
    return @($zip.Entries | ForEach-Object { $_.FullName -replace "\\", "/" })
  } finally {
    $zip.Dispose()
  }
}

function Assert-AppArchive([string]$path) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($path)
  try {
    $entries = @{}
    foreach ($entry in $zip.Entries) {
      $entries[($entry.FullName -replace "\\", "/")] = $entry.Length
    }
    foreach ($required in @("Nexo/Nexo.exe", "Nexo/nexo-daemon.exe", "Nexo/nsh/bundle.nshc")) {
      if (-not $entries.ContainsKey($required)) {
        throw "release archive $path has no $required"
      }
      if ($entries[$required] -le 0) {
        throw "release archive $path has an empty $required"
      }
    }
  } finally {
    $zip.Dispose()
  }
}

function Write-Checksum([string]$directory, [string]$name) {
  $path = Join-Path $directory $name
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
  $line = "$hash  $name`n"
  [System.IO.File]::WriteAllText("$path.sha256", $line, [System.Text.Encoding]::ASCII)
}

if ($env:OS -ne "Windows_NT") {
  Fail "this script packages a Windows release; run it on Windows"
}
$hostArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
if ($Arch -ne "x86_64" -or $hostArch -ne "AMD64") {
  Fail "unsupported Windows architecture: requested $Arch on $hostArch (only x86_64 is packaged)"
}

$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $root

$nsh = Find-Tool "nsh" (Join-Path $env:LOCALAPPDATA "nsh\bin\nsh.exe")
if (-not $nsh) {
  Fail "nsh is not installed: install it with irm https://nsh.dev/install.ps1 | iex, or add it to PATH"
}
$cargo = Find-Tool "cargo" $null
if (-not $cargo) { Fail "cargo is not on PATH; install Rust from https://rustup.rs" }

New-Item -ItemType Directory -Force -Path $Out | Out-Null
$outPath = (Resolve-Path $Out).Path
$staging = Join-Path $outPath (".nexo-package." + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $staging | Out-Null
$daemonProcess = $null

try {
  if ($Helper -ne "") {
    if (-not (Test-Path -LiteralPath $Helper -PathType Leaf)) {
      throw "--helper points at a file that does not exist: $Helper"
    }
    $helperSource = (Resolve-Path -LiteralPath $Helper).Path
  } else {
    Step "Building nexo-daemon (release)"
    & $cargo build --release --locked -p nexo-daemon
    if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
    $helperSource = Join-Path $root "target\release\nexo-daemon.exe"
  }
  if (-not (Test-Path -LiteralPath $helperSource -PathType Leaf)) {
    throw "no daemon helper at $helperSource"
  }

  Step "Packaging Nexo"
  $packageOut = Join-Path $staging "out"
  & $nsh package --target windows . -o $packageOut
  if ($LASTEXITCODE -ne 0) { throw "nsh package failed" }
  $appDir = Join-Path $packageOut "Nexo"
  $runner = Join-Path $appDir "Nexo.exe"
  if (-not (Test-Path -LiteralPath $runner -PathType Leaf)) {
    throw "nsh package did not produce $runner"
  }

  Step "Injecting the daemon"
  $helper = Join-Path $appDir "nexo-daemon.exe"
  Copy-Item -LiteralPath $helperSource -Destination $helper -Force

  foreach ($executable in @($runner, $helper)) {
    $machine = Get-PeMachine $executable
    if ($machine -ne 0x8664) {
      throw "wrong PE machine for $executable ($('{0:X4}' -f $machine)), expected x86_64 (8664)"
    }
  }

  Step "Checking the bundle carries the bootstrap"
  $bytes = [System.IO.File]::ReadAllBytes($runner)
  $text = [System.Text.Encoding]::ASCII.GetString($bytes)
  if ($text.IndexOf("nexo_nsh::Bootstrap", [System.StringComparison]::Ordinal) -lt 0) {
    throw "$runner carries no nexo_nsh::Bootstrap"
  }
  Write-Host "  Bootstrap is in the runner"

  Step "Checking the bundle grants the daemon's address"
  $capabilitiesPath = Join-Path $appDir "nsh\capabilities.json"
  $capabilities = Get-Content -LiteralPath $capabilitiesPath -Raw | ConvertFrom-Json
  $hosts = @()
  if ($capabilities.PSObject.Properties.Name -contains "network" -and $capabilities.network) {
    if ($capabilities.network.PSObject.Properties.Name -contains "hosts" -and $capabilities.network.hosts) {
      $hosts = @($capabilities.network.hosts)
    }
  }
  if (-not (Test-HostGranted $hosts "127.0.0.1")) {
    throw "the daemon listens on 127.0.0.1 but capabilities.network.hosts grants $($hosts -join ', ')"
  }
  Write-Host "  127.0.0.1 is granted by capabilities.network.hosts"

  Step "Smoke-testing the packaged daemon"
  $state = Join-Path $staging "state"
  New-Item -ItemType Directory -Path $state | Out-Null
  $daemonLog = Join-Path $staging "daemon.log"
  $daemonErr = Join-Path $staging "daemon.err"
  $daemonProcess = Start-Process -FilePath $helper `
    -ArgumentList "run --state-dir `"$state`" --port 0" `
    -RedirectStandardOutput $daemonLog -RedirectStandardError $daemonErr `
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
    $errText = if (Test-Path -LiteralPath $daemonErr) { Get-Content -LiteralPath $daemonErr -Raw } else { "" }
    throw "the packaged helper never became ready$([Environment]::NewLine)$errText"
  }
  Write-Host "  live daemon on $($probe.readiness.pid), endpoint $((Get-Content -LiteralPath (Join-Path $state 'daemon.json') -Raw | ConvertFrom-Json).endpoint)"

  $appManifest = Get-Content -LiteralPath (Join-Path $appDir "nsh\app.json") -Raw | ConvertFrom-Json
  $repoManifest = Get-Content -LiteralPath (Join-Path $root "nsh.json") -Raw | ConvertFrom-Json
  $daemonManifest = Get-Content -LiteralPath (Join-Path $root "crates\nexo-daemon\Cargo.toml") -Raw
  $match = [regex]::Match($daemonManifest, '(?m)^version = "([^"]+)"')
  if (-not $match.Success) { throw "could not read the daemon version from crates\nexo-daemon\Cargo.toml" }
  $daemonVersion = $match.Groups[1].Value
  $running = $probe.readiness.daemonVersion
  if ($appManifest.version -ne $repoManifest.version -or $running -ne $daemonVersion) {
    throw "Expected app $($repoManifest.version) with daemon $daemonVersion, packaged app $($appManifest.version) with daemon $running"
  }
  Write-Host "  Verified app $($appManifest.version) and daemon $daemonVersion"

  & $helper stop --state-dir $state | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "the packaged daemon refused to stop" }
  $daemonProcess.WaitForExit(5000) | Out-Null
  if (-not $daemonProcess.HasExited) { throw "the packaged daemon did not exit after stop" }
  $daemonProcess = $null

  Step "Archiving the complete app"
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $appArchiveName = "Nexo-windows-$Arch.zip"
  $appArchive = Join-Path $staging $appArchiveName
  [System.IO.Compression.ZipFile]::CreateFromDirectory(
    $appDir, $appArchive, [System.IO.Compression.CompressionLevel]::Optimal, $true
  )
  Assert-AppArchive $appArchive

  Step "Archiving for self-update"
  $version = $appManifest.version
  $updateArchiveName = "Nexo-$version-windows-$Arch.zip"
  $updateArchive = Join-Path $staging $updateArchiveName
  Copy-Item -LiteralPath $appArchive -Destination $updateArchive

  Step "Archiving the standalone daemon"
  $daemonArchiveName = "nexo-daemon-windows-$Arch.zip"
  $daemonArchive = Join-Path $staging $daemonArchiveName
  $daemonStage = Join-Path $staging "daemon"
  New-Item -ItemType Directory -Path $daemonStage | Out-Null
  Copy-Item -LiteralPath $helper -Destination (Join-Path $daemonStage "nexo-daemon.exe")
  [System.IO.Compression.ZipFile]::CreateFromDirectory(
    $daemonStage, $daemonArchive, [System.IO.Compression.CompressionLevel]::Optimal, $false
  )
  $daemonEntries = @(Get-ZipEntryNames $daemonArchive)
  if ($daemonEntries.Count -ne 1 -or $daemonEntries[0] -ne "nexo-daemon.exe") {
    throw "daemon archive must contain only nexo-daemon.exe, found $($daemonEntries -join ', ')"
  }

  foreach ($name in @($appArchiveName, $daemonArchiveName, $updateArchiveName)) {
    Move-Item -LiteralPath (Join-Path $staging $name) -Destination (Join-Path $outPath $name) -Force
    Write-Checksum $outPath $name
  }
  Write-Host ""
  Write-Host "Packaged $outPath\$appArchiveName"
  Write-Host "Packaged $outPath\$daemonArchiveName"
  Write-Host "Self-update archive: $outPath\$updateArchiveName"
} catch {
  Fail $_.Exception.Message
} finally {
  if ($daemonProcess -and -not $daemonProcess.HasExited) {
    try { $daemonProcess.Kill() } catch {}
  }
  if (Test-Path -LiteralPath $staging) {
    Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
  }
}
