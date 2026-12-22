# What the "ClipDeck Dev" desktop shortcut runs: opens the dev version of ClipDeck without a console
# window. Developer tool only; nothing in scripts\ goes into the installer.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

$root = Split-Path $PSScriptRoot -Parent
$log = Join-Path $env:TEMP 'clipdeck-dev.log'
$icon = Join-Path $root 'src-tauri\icons\icon.ico'

function Show-Message($text) {
    # An always-on-top owner, or the message can open behind other windows.
    $owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }
    [void][System.Windows.Forms.MessageBox]::Show($owner, $text, 'ClipDeck Dev')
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
        else { Show-Message 'The installed ClipDeck is running. Quit it from the tray, then open ClipDeck Dev again.' }
    }
    [bool]$app
}

function Get-NodeProcess($pattern) {
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object CommandLine -Match $pattern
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
        Show-Message 'ClipDeck Dev is already starting. Give it a minute.'
        return
    }
    # A web server left over from an earlier run would keep port 1420 busy.
    Get-NodeProcess "$folder\\node_modules\\.*vite\.js" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

    $tray = New-Object System.Windows.Forms.NotifyIcon
    $tray.Icon = New-Object System.Drawing.Icon($icon)
    $tray.Text = 'ClipDeck Dev is starting'
    $tray.Visible = $true
    $tray.ShowBalloonTip(5000, 'ClipDeck Dev', 'Starting. After code changes this can take a few minutes.', 'None')

    $dev = Start-Process cmd.exe -ArgumentList "/c npm run tauri dev > `"$log`" 2>&1" `
        -WorkingDirectory $root -NoNewWindow -PassThru

    $opened = $false
    $failed = $false
    $failures = 0
    while (-not $dev.HasExited) {
        Start-Sleep -Seconds 1
        $count = @(Select-String -Path $log -Pattern 'could not compile' -ErrorAction SilentlyContinue).Count
        if (Get-App) {
            $opened = $true
            $failures = $count
            $tray.Dispose()
        }
        # After a failed build, "tauri dev" stays open with no app, waiting for a fix. That also
        # happens when a later code change does not compile.
        elseif ($count -gt $failures) {
            $failed = $true
            break
        }
    }

    if ($failed -or (-not $opened -and -not (Get-App))) {
        $lines = @(Get-Content $log -Encoding UTF8 -ErrorAction SilentlyContinue) -replace '\x1b\[[0-9;]*m', ''
        $first = ($lines | Select-String -Pattern '^\s*error' | Select-Object -Last 3 | Select-Object -First 1).LineNumber
        $shown = if ($first) { $lines | Select-Object -Skip ($first - 1) -First 15 } else { $lines | Select-Object -Last 15 }
        Show-Message ("ClipDeck Dev did not start.`n`n" + ($shown -join "`n") + "`n`nFull log: $log")
    }
}
catch {
    Show-Message "ClipDeck Dev did not start.`n`n$_"
}
finally {
    if ($tray) { $tray.Dispose() }
    # Ends the build and web server this launcher started, including after a failure.
    if ($dev -and -not $dev.HasExited) { & taskkill.exe /PID $dev.Id /T /F | Out-Null }
    if ($dev) {
        Get-NodeProcess "$([regex]::Escape($root))\\node_modules\\.*vite\.js" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    }
    if ($owned) { $mutex.ReleaseMutex() }
}
