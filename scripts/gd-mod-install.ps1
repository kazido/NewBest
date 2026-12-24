# Installs a new build of the Geometry Dash mod once the game is closed. Developer tool only.
#   .\gd-mod-install.ps1 -Queue <file.geode>   keep this build to install (and try right away)
#   .\gd-mod-install.ps1                       install the waiting build, if the game is closed
# "New Best Dev" runs the second form every second. The game is never closed, and nothing in it
# changes while it runs. The replaced mod is kept in gd-mod\backups.
param(
    [string]$Queue,
    [string]$ModsDir,
    [string]$GameProcess = 'GeometryDash',
    [string]$Root = (Split-Path $PSScriptRoot -Parent)
)
$ErrorActionPreference = 'Stop'

$pending = Join-Path $Root 'gd-mod\pending'
if ($Queue) {
    New-Item -ItemType Directory -Force $pending | Out-Null
    Copy-Item -LiteralPath $Queue -Destination $pending -Force
}
# A build waiting under the mod's id from before 1.0 would put the old mod back.
Get-ChildItem $pending -Filter 'clipdeck.*.geode' -ErrorAction SilentlyContinue | Remove-Item
$waiting = @(Get-ChildItem $pending -Filter *.geode -ErrorAction SilentlyContinue)
if (-not $waiting -or (Get-Process $GameProcess -ErrorAction SilentlyContinue)) {
    if ($Queue) { "Waiting for the game to close." }
    return
}

if (-not $ModsDir) {
    # Where the Geode command line tool knows the game to be.
    $config = Get-Content "$env:LOCALAPPDATA\Geode\config.json" -Raw | ConvertFrom-Json
    $game = ($config.profiles | Where-Object name -EQ $config.'current-profile').'gd-path'
    $ModsDir = Join-Path (Split-Path $game -Parent) 'geode\mods'
}

foreach ($mod in $waiting) {
    $installed = Join-Path $ModsDir $mod.Name
    if (Test-Path $installed) {
        $backups = Join-Path $Root 'gd-mod\backups'
        New-Item -ItemType Directory -Force $backups | Out-Null
        # Named after the old build's own time, so a retried install doesn't pile up copies.
        Copy-Item $installed (Join-Path $backups ("{0}-{1:yyyyMMdd-HHmmss}.geode" -f $mod.BaseName, (Get-Item $installed).LastWriteTime)) -Force
    }
    Move-Item $mod.FullName $installed -Force
    # The mod's id before 1.0. With both installed, everything would be logged twice.
    $before = Join-Path $ModsDir 'clipdeck.attempt_log_test.geode'
    if ($mod.Name -eq 'bry400.newbest.geode' -and (Test-Path $before)) {
        New-Item -ItemType Directory -Force (Join-Path $Root 'gd-mod\backups') | Out-Null
        Move-Item $before (Join-Path $Root 'gd-mod\backups\clipdeck.attempt_log_test.geode') -Force
    }
    if ($Queue) { "Installed $($mod.Name)." }
}
