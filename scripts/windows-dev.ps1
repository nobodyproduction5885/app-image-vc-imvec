param(
  [switch]$SetupOnly = $false,
  [int]$WaitSeconds = 12
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$pnpmVersion = '10.18.1'

function Write-Section($msg) { Write-Host "`n=== $msg ===" -ForegroundColor Cyan }

function Install-Node {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    throw 'Node.js missing and winget unavailable. Install Node 18+ from https://nodejs.org and rerun.'
  }
  Write-Section 'Installing Node.js LTS via winget'
  winget install --id OpenJS.NodeJS.LTS --exact --silent --accept-package-agreements --accept-source-agreements
}

function Resolve-NodePath {
  $candidates = @()
  if ($env:ProgramFiles) { $candidates += Join-Path $env:ProgramFiles 'nodejs\node.exe' }
  $pf86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  if ($pf86) { $candidates += Join-Path $pf86 'nodejs\node.exe' }
  if ($env:LOCALAPPDATA) { $candidates += Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe' }
  $candidates = $candidates | Where-Object { $_ -and (Test-Path $_) }
  foreach ($candidate in $candidates) {
    if (Test-Path $candidate) { return $candidate }
  }
  try {
    $where = & where.exe node 2>$null
    if ($where) {
      return ($where -split "`r?`n" | Where-Object { $_ })[0]
    }
  } catch {}
  return $null
}

function Import-NodePath {
  $nodeExe = Resolve-NodePath
  if ($nodeExe) {
    $nodeDir = Split-Path $nodeExe -Parent
    $pathParts = $env:PATH -split ';'
    if (-not ($pathParts -contains $nodeDir)) {
      $env:PATH = "$nodeDir;$env:PATH"
    }
  }
  return $nodeExe
}

function Invoke-NodeSetup {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Import-NodePath | Out-Null
  }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Install-Node
    Import-NodePath | Out-Null
  }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Node.js installation failed or PATH not updated. Restart PowerShell or install manually.'
  }
  $v = node -v
  Write-Host "Node $v" -ForegroundColor Green
}

function Resolve-PnpmPath {
  $candidates = @()
  if ($env:APPDATA) {
    $npmDir = Join-Path $env:APPDATA 'npm'
    $candidates += Join-Path $npmDir 'pnpm.cmd'
  }
  if ($env:ProgramFiles) { $candidates += Join-Path $env:ProgramFiles 'nodejs\pnpm.cmd' }
  $pf86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  if ($pf86) { $candidates += Join-Path $pf86 'nodejs\pnpm.cmd' }
  if ($env:LOCALAPPDATA) { $candidates += Join-Path $env:LOCALAPPDATA 'Programs\pnpm\pnpm.cmd' }
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path $candidate)) { return $candidate }
  }
  try {
    $where = & where.exe pnpm 2>$null
    if ($where) {
      return ($where -split "`r?`n" | Where-Object { $_ })[0]
    }
  } catch {}
  return $null
}

function Import-PnpmPath {
  $pnpmExe = Resolve-PnpmPath
  if ($pnpmExe) {
    $pnpmDir = Split-Path $pnpmExe -Parent
    $pathParts = $env:PATH -split ';'
    if (-not ($pathParts -contains $pnpmDir)) {
      $env:PATH = "$pnpmDir;$env:PATH"
    }
  }
  return $pnpmExe
}

function Install-Pnpm {
  $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
  $npmExe = $null
  if ($npmCmd) {
    $npmExe = $npmCmd.Source
  } else {
    $npm = Get-Command npm -ErrorAction SilentlyContinue
    if ($npm) { $npmExe = $npm.Source }
  }
  if ($npmExe) {
    Write-Section "Installing pnpm@$pnpmVersion globally via npm"
    & $npmExe install -g pnpm@$pnpmVersion
  } else {
    throw 'pnpm missing and npm unavailable. Ensure Node/npm are installed first.'
  }
}

function Invoke-PnpmSetup {
  Import-PnpmPath | Out-Null
  try { corepack enable | Out-Null } catch {}
  try { corepack prepare pnpm@$pnpmVersion --activate | Out-Null } catch {}
  if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
    Install-Pnpm
    Import-PnpmPath | Out-Null
  }
  if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
    throw "pnpm installation failed. Install manually: npm i -g pnpm@$pnpmVersion"
  }
  $pv = pnpm -v
  Write-Host "pnpm $pv" -ForegroundColor Green
}

function Install-Deps {
  Write-Section 'Installing dependencies'
  pnpm i
  if ($LASTEXITCODE -ne 0) {
    throw "pnpm install failed (exit $LASTEXITCODE). Check logs above."
  }
}

function Invoke-BuildPackages {
  Write-Section 'Building packages needed for dev'
  pnpm -w build --filter @imagevc/engine --filter @imagevc/cli
  if ($LASTEXITCODE -ne 0) {
    throw "Workspace build failed (exit $LASTEXITCODE)."
  }
}

function Start-Dev {
  Write-Section 'Starting dev (server + ui via turbo)'
  $shellCmd = Get-Command pwsh -ErrorAction SilentlyContinue
  $shellPath = $null
  if ($shellCmd) {
    $shellPath = $shellCmd.Source
  } else {
    $shellCmd = Get-Command powershell.exe -ErrorAction SilentlyContinue
    if ($shellCmd) {
      $shellPath = $shellCmd.Source
    }
  }
  if (-not $shellPath) {
    throw 'Unable to locate pwsh or powershell.exe for launching dev process.'
  }
  Start-Process -FilePath $shellPath -ArgumentList '-NoExit','-Command','pnpm dev' | Out-Null
  Write-Host "Spawned dev window. Waiting $WaitSeconds seconds before health check..."
  Start-Sleep -Seconds $WaitSeconds
  try {
    $resp = Invoke-WebRequest 'http://localhost:8787/healthz' -UseBasicParsing -TimeoutSec 5
    Write-Host "Server health: $($resp.Content)" -ForegroundColor Green
  } catch {
    Write-Warning 'Server health endpoint not reachable yet.'
  }
  Write-Host 'UI: http://localhost:3000' -ForegroundColor Green
  Write-Host 'Tip: stop by closing the dev window or Ctrl+C there.'
}

Write-Section 'Environment checks'
Invoke-NodeSetup
Invoke-PnpmSetup

Install-Deps
Invoke-BuildPackages

if ($SetupOnly) {
  Write-Host 'Setup complete. Re-run without -SetupOnly to start dev.' -ForegroundColor Yellow
  exit 0
}

Start-Dev
