# What the "New Best Dev" desktop shortcut runs: opens the dev version of New Best without a console
# window. Developer tool only; nothing in scripts\ goes into the installer.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

$root = Split-Path $PSScriptRoot -Parent
$log = Join-Path $env:TEMP 'clipdeck-dev.log'
$icon = Join-Path $root 'src-tauri\icons\icon.ico'

function Show-Message($text) {
    # An always-on-top owner, or the message can open behind other windows.
    $owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }
    [void][System.Windows.Forms.MessageBox]::Show($owner, $text, 'New Best Dev')
    $owner.Dispose()
}

function Get-App {
    Get-Process clipdeck -ErrorAction SilentlyContinue | Where-Object Path | Select-Object -First 1
}

# Running the program again makes ClipDeck's single-instance guard bring the open one to the front.
function Show-RunningApp {
    $app = Get-App
    if ($app) {
        if ($app.Path.StartsWith("$root\", [StringComparison]::OrdinalIgnoreCase)) { Start-Process $app.Path }
        else { Show-Message 'The installed New Best is running. Quit it from the tray, then open New Best Dev again.' }
    }
    [bool]$app
}

function Get-NodeProcess($pattern) {
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object CommandLine -Match $pattern
}

# Ends the build and web server this launcher started, including after a failure.
function Stop-Dev {
    if (-not $dev) { return }
    if (-not $dev.HasExited) { & taskkill.exe /PID $dev.Id /T /F | Out-Null }
    Get-NodeProcess "$([regex]::Escape($root))\\node_modules\\.*vite\.js" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    # Quitting ClipDeck closes its OBS itself. If it went away any other way (a build that was
    # never fixed, a crash), close it here: it has no tray icon to do it from.
    $exe = Join-Path $root 'src-tauri\target\debug\clipdeck.exe'
    if (-not (Get-App) -and (Test-Path $exe)) { Start-Process $exe '--close-own-obs' -Wait -WindowStyle Hidden }
}

$mutex = New-Object System.Threading.Mutex($false, 'ClipDeckDevLauncher')
$owned = $false
$tray = $null
$dev = $null
try {
    if (Show-RunningApp) { return }

    try { $owned = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
    # Also covers a dev version started by hand in a terminal that is still building.
    $folder = [regex]::Escape($root)
    if (-not $owned -or (Get-NodeProcess "$folder.*tauri(\.js)?`"?\s+dev")) {
        Show-Message 'New Best Dev is already starting or rebuilding. Give it a minute.'
        return
    }
    # A web server left over from an earlier run would keep port 1420 busy.
    Get-NodeProcess "$folder\\node_modules\\.*vite\.js" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

    # Opened by hand, so show the window, even if an OBS left running makes this a quiet takeover.
    Remove-Item (Join-Path $env:APPDATA 'com.bryson.clipdeck\window-hidden') -ErrorAction SilentlyContinue

    # Tells the app a person opened it, so this start comes to the front. Restarts after code changes don't.
    $byHand = Join-Path $env:APPDATA 'com.bryson.clipdeck\opened-by-hand'
    New-Item -ItemType File -Force -Path $byHand | Out-Null

    $tray = New-Object System.Windows.Forms.NotifyIcon
    $tray.Icon = New-Object System.Drawing.Icon($icon)
    $tray.Text = 'New Best Dev is starting'
    $tray.Visible = $true
    $tray.ShowBalloonTip(5000, 'New Best Dev', 'Starting. After code changes this can take a few minutes.', 'None')

    $dev = Start-Process cmd.exe -ArgumentList "/c npm run tauri dev > `"$log`" 2>&1" `
        -WorkingDirectory $root -NoNewWindow -PassThru

    # A code change closes ClipDeck, rebuilds it and opens it again. ClipDeck's OBS keeps recording
    # meanwhile. If it has not come back and nothing has been built for this long, stop waiting.
    $giveUpAfter = [TimeSpan]::FromMinutes(15)
    $opened = $false
    $failed = $false
    $failures = 0
    $lastSeen = Get-Date
    while (-not $dev.HasExited) {
        Start-Sleep -Seconds 1
        try { & "$PSScriptRoot\gd-mod-install.ps1" } catch { Write-Warning $_ }
        $count = @(Select-String -Path $log -Pattern 'could not compile' -ErrorAction SilentlyContinue).Count
        if (Get-App) {
            $opened = $true
            $lastSeen = Get-Date
            $failures = $count
            $tray.Visible = $false
        }
        # After a failed build, "tauri dev" stays open with no app, waiting for a fix.
        elseif ($count -gt $failures) {
            $failures = $count
            if (-not $opened) {
                $failed = $true
                break
            }
            $tray.Text = 'New Best Dev: waiting for a fix'
            # No balloon: it would pop up over a game.
            $tray.Visible = $true
        }
        elseif ($opened -and ((Get-Date) - $lastSeen) -gt $giveUpAfter -and
            ((Get-Date) - (Get-Item $log).LastWriteTime) -gt $giveUpAfter) {
            $failed = $true
            break
        }
    }

    if ($failed -or (-not $opened -and -not (Get-App))) {
        $lines = @(Get-Content $log -Encoding UTF8 -ErrorAction SilentlyContinue) -replace '\x1b\[[0-9;]*m', ''
        $first = ($lines | Select-String -Pattern '^\s*error' | Select-Object -Last 3 | Select-Object -First 1).LineNumber
        $shown = if ($first) { $lines | Select-Object -Skip ($first - 1) -First 15 } else { $lines | Select-Object -Last 15 }
        # Not over a game. OBS keeps recording until it is closed.
        while ($opened -and (Get-Process GeometryDash -ErrorAction SilentlyContinue)) { Start-Sleep -Seconds 5 }
        # Before the message, which waits for a click that may be hours away.
        Stop-Dev
        $what = if ($opened) { 'New Best Dev could not update and has stopped recording.' } else { 'New Best Dev did not start.' }
        Show-Message ("$what`n`n" + ($shown -join "`n") + "`n`nFull log: $log")
    }
}
catch {
    Show-Message "New Best Dev did not start.`n`n$_"
}
finally {
    if ($byHand) { Remove-Item $byHand -ErrorAction SilentlyContinue }
    if ($tray) { $tray.Dispose() }
    Stop-Dev
    if ($owned) { $mutex.ReleaseMutex() }
}
