# Command center agent for Windows (PowerShell 5.1+).
# Runs in the user's logged-in session so it can see the focused window and media.
# Looks every 10 seconds and keeps what was in front, the tracks and the Roblox games as runs (the backlog). A light ping every
# 10 seconds carries the live part (app in front, media, open apps, Roblox game) only when it changed, and fetches commands
# (close/open app, media keys), which it runs and answers at once. Once a minute a full sync sends the whole report and the runs.
# WSL services and /var/www sites are added only if WSL is installed.
$ErrorActionPreference = 'Continue'
$AgentVersion = 'win-3.3'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Cfg = Get-Content (Join-Path $Dir 'config.json') -Raw | ConvertFrom-Json
$Log = Join-Path $Dir 'agent.log'

function Write-Log($msg) {
  try {
    if ((Test-Path $Log) -and (Get-Item $Log).Length -gt 200KB) { Remove-Item $Log -Force }
    Add-Content -Path $Log -Value "$(Get-Date -Format s) $msg"
  } catch {}
}

Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class CCWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
}
"@

# Screen off: Windows tells a hidden window when the display turns off, dims or comes back (GUID_CONSOLE_DISPLAY_STATE).
# State 0 = off, 1 = on, 2 = dimmed. If this cannot start, the screen counts as on.
try {
  Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Threading; using System.Windows.Forms;
public class CCDisplay : NativeWindow {
  [DllImport("user32.dll")] static extern IntPtr RegisterPowerSettingNotification(IntPtr h, ref Guid g, int flags);
  static Guid ConsoleDisplay = new Guid("6FE69556-704A-47A0-8F24-C28D936FDA47");
  public static volatile int State = 1;
  public static volatile bool Known = false;
  [StructLayout(LayoutKind.Sequential, Pack = 4)] struct Setting { public Guid PowerSetting; public int DataLength; public int Data; }
  public static void Start() {
    var t = new Thread(() => {
      var w = new CCDisplay();
      w.CreateHandle(new CreateParams());
      RegisterPowerSettingNotification(w.Handle, ref ConsoleDisplay, 0);
      Application.Run();
    });
    t.IsBackground = true; t.SetApartmentState(ApartmentState.STA); t.Start();
  }
  protected override void WndProc(ref Message m) {
    if (m.Msg == 0x218 && m.WParam.ToInt64() == 0x8013) {
      var st = (Setting)Marshal.PtrToStructure(m.LParam, typeof(Setting));
      if (st.PowerSetting == ConsoleDisplay) { State = st.Data & 0xFF; Known = true; }
    }
    base.WndProc(ref m);
  }
}
"@
  [CCDisplay]::Start()
} catch { Write-Log "display state: $_" }

# 'locked' while the lock screen is up in this user's session, 'off' while the display is off, otherwise nothing.
# Either way nothing counts as in front, so that time is not activity (screen time, brain rot).
$MySession = (Get-Process -Id $PID).SessionId
function Get-ScreenState {
  try { if (@(Get-Process -Name LogonUI -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $MySession }).Count) { return 'locked' } } catch {}
  try {
    $h = [CCWin]::GetForegroundWindow(); $procId = 0
    if ($h -ne [IntPtr]::Zero) { [void][CCWin]::GetWindowThreadProcessId($h, [ref]$procId); if ((Get-Process -Id $procId -ErrorAction SilentlyContinue).ProcessName -eq 'LockApp') { return 'locked' } }
  } catch {}
  try { if ([CCDisplay]::Known -and [CCDisplay]::State -eq 0) { return 'off' } } catch {}
  return $null
}

function Get-AppName($p) {
  try { if ($p.MainModule.FileVersionInfo.FileDescription) { return $p.MainModule.FileVersionInfo.FileDescription.Trim() } } catch {}
  return $p.ProcessName
}

# The address of the browser tab in front, read from the browser's address bar through UI Automation (so a tab title can be a link).
# Only for browsers; cached while the window and title stay the same. The first value that looks like a URL wins, so a form field in the page is never read.
try { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes } catch {}
$BrowserProcs = 'chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi'
$script:UrlKey = ''; $script:UrlVal = $null
function Get-BrowserUrl($h, $title) {
  $key = "$h|$title"
  if ($key -eq $script:UrlKey) { return $script:UrlVal }
  $script:UrlKey = $key; $script:UrlVal = $null
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
    foreach ($e in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
      if ($e.Current.Name -notmatch 'address|url|search or enter|search with') { continue }
      $vp = $null
      if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
        $v = ([string]$vp.Current.Value).Trim()
        if ($v -match '^(https?://)?[\w.-]+\.[a-z]{2,}(:\d+)?([/?#]\S*)?$' -or $v -match '^(https?://)?localhost(:\d+)?([/?#]\S*)?$') { $script:UrlVal = $v; break }
      }
    }
  } catch { Write-Log "browser url: $_" }
  return $script:UrlVal
}

function Get-Focus {
  $h = [CCWin]::GetForegroundWindow()
  if ($h -eq [IntPtr]::Zero) { return $null }
  $procId = 0
  [void][CCWin]::GetWindowThreadProcessId($h, [ref]$procId)
  $sb = New-Object System.Text.StringBuilder 512
  [void][CCWin]::GetWindowText($h, $sb, 512)
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if (-not $p) { return $null }
  $f = @{ app = (Get-AppName $p); title = $sb.ToString() }
  if ($BrowserProcs -contains $p.ProcessName.ToLower()) { $u = Get-BrowserUrl $h $f.title; if ($u) { $f.url = $u } }
  return $f
}

$HiddenApps = 'TextInputHost', 'ApplicationFrameHost', 'SystemSettings', 'ShellExperienceHost', 'SearchHost', 'StartMenuExperienceHost', 'LockApp', 'conhost'
function Get-OpenApps {
  Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -and $HiddenApps -notcontains $_.ProcessName } |
    Group-Object ProcessName | ForEach-Object { @{ name = (Get-AppName $_.Group[0]); proc = $_.Name } } |
    Sort-Object { $_.name }
}

# Start menu apps, so the dashboard can offer them for "open". Sent every 10 minutes.
$script:StartAt = [datetime]::MinValue
function Get-StartMenuApps {
  @(Get-StartApps | Where-Object { $_.Name -and $_.AppID } | Sort-Object Name -Unique |
    ForEach-Object { @{ name = $_.Name; id = $_.AppID } })
}

# Now playing via the Windows media session API (same source as the volume flyout).
$script:MediaOk = $false
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $script:AsTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
  [void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $script:MediaOk = $true
} catch { Write-Log "media api unavailable: $_" }

function Await($op, [Type]$type) {
  $t = $script:AsTask.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $t.Wait(3000)) { return $null }
  return $t.Result
}

function Get-Media {
  if (-not $script:MediaOk) { return $null }
  try {
    $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    $s = $mgr.GetCurrentSession()
    if (-not $s) { return $null }
    $props = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    if (-not $props -or -not $props.Title) { return $null }
    $app = $s.SourceAppUserModelId -replace '\.exe$', '' -replace '^.*!', ''
    return @{ title = $props.Title; artist = $props.Artist; album = $props.AlbumTitle; app = $app
              playing = ($s.GetPlaybackInfo().PlaybackStatus.ToString() -eq 'Playing') }
  } catch { return $null }
}

# Roblox: which game is being played. The window title is only "Roblox", so read the place id from the client's own logs
# (the line "Joining game '<job>' place <id> at <ip>"). Only reported while the Roblox player is running.
# Windows keeps the size and last-write time of a file that is still open stale, so neither is used. Every log created since the
# player started is read incrementally from its open handle (whole file the first time, then only the new lines), because a newer
# Roblox may write the game's lines to another file than the newest one.
$script:RbxStart = $null; $script:RbxPos = @{}; $script:RbxCache = $null; $script:RbxJoins = 0; $script:RbxSample = ''; $script:RbxDbg = $null
function Read-RobloxLog($path) {
  $fs = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
  try {
    $len = $fs.Length
    $pos = [long]0; if ($script:RbxPos.ContainsKey($path)) { $pos = [long]$script:RbxPos[$path] }
    if ($len -lt $pos) { $pos = 0 }
    if ($len -eq $pos) { return '' }
    $n = [int][Math]::Min($len - $pos, 16MB)
    [void]$fs.Seek($pos, 'Begin')
    $buf = New-Object byte[] $n; $got = $fs.Read($buf, 0, $n)
    $txt = [Text.Encoding]::UTF8.GetString($buf, 0, $got)
  } finally { $fs.Dispose() }
  $cut = $txt.LastIndexOf("`n")
  if ($cut -lt 0) { return '' }                               # no complete line yet
  $txt = $txt.Substring(0, $cut + 1)
  $script:RbxPos[$path] = $pos + [Text.Encoding]::UTF8.GetByteCount($txt)
  return $txt
}
function Get-Roblox {
  try {
    $script:RbxDbg = @{ running = $false; joins = $script:RbxJoins }   # sent with the report so a miss can be diagnosed from the dashboard side
    if ($script:RbxSample) { $script:RbxDbg.sample = $script:RbxSample }
    $procs = @(Get-Process -Name 'RobloxPlayerBeta', 'Windows10Universal' -ErrorAction SilentlyContinue)
    if (-not $procs.Count) { return $null }
    $script:RbxDbg.running = $true
    $start = ($procs | ForEach-Object { try { $_.StartTime } catch { Get-Date } } | Sort-Object | Select-Object -First 1)
    if ($start -ne $script:RbxStart) { $script:RbxStart = $start; $script:RbxPos = @{}; $script:RbxCache = $null }   # a new launch
    $dirs = @((Join-Path $env:LOCALAPPDATA 'Roblox\logs')) + @(Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Packages') -Filter 'ROBLOXCORPORATION.ROBLOX_*' -Directory -ErrorAction SilentlyContinue |
      ForEach-Object { Join-Path $_.FullName 'LocalState\logs' })
    $logs = @($dirs | Where-Object { Test-Path $_ } | ForEach-Object { Get-ChildItem $_ -Filter '*.log' -File -ErrorAction SilentlyContinue })
    $script:RbxDbg.logs = $logs.Count
    if (-not $logs.Count) { return $null }
    $mine = @($logs | Where-Object { $_.CreationTime -ge $start.AddMinutes(-2) } | Sort-Object CreationTime)
    if (-not $mine.Count) { $mine = @($logs | Sort-Object CreationTime -Descending | Select-Object -First 1) }
    $script:RbxDbg.files = @($mine | Select-Object -Last 4 | ForEach-Object {
      $sz = $script:RbxPos[$_.FullName]; "$($_.Name -replace '^[\d.]+_', '')|$($_.CreationTime.ToString('HH:mm:ss'))|read=$sz" })
    foreach ($f in $mine) {
      $txt = Read-RobloxLog $f.FullName
      if (-not $txt) { continue }
      $pl = [regex]::Matches($txt, '(?im)^.*(joining|place ?id|teleport).*$')
      if ($pl.Count) { $v = $pl[$pl.Count - 1].Value; if ($v.Length -gt 220) { $v = $v.Substring(0, 220) }; $script:RbxSample = $v; $script:RbxDbg.sample = $v }
      $m = [regex]::Matches($txt, "Joining game '[^']*' place (\d+)")
      if (-not $m.Count) { continue }
      $script:RbxJoins += $m.Count; $script:RbxDbg.joins = $script:RbxJoins
      $last = $m[$m.Count - 1]
      $line = $last.Value; if ($line.Length -gt 200) { $line = $line.Substring(0, 200) }
      if (-not $script:RbxCache -or $script:RbxCache.place_id -ne $last.Groups[1].Value) { Write-Log "roblox place $($last.Groups[1].Value): $line" }
      $script:RbxCache = @{ place_id = $last.Groups[1].Value; line = $line }
    }
    return $script:RbxCache
  } catch { Write-Log "roblox: $_"; $script:RbxDbg.error = "$_"; return $null }
}

# Kodi: what it plays. Kodi does not tell Windows (the media session above), so ask Kodi itself: its JSON-RPC web API when
# "Allow remote control via HTTP" is on (Settings > Services > Control, port 8080: real titles and paused or playing), else its
# log, which names every file it opens (VideoPlayer::OpenFile) and closes; the title then comes from the file name.
# Only while Kodi runs. A failed web API call is tried again after 5 minutes, so a Kodi without it costs nothing.
$script:KodiPos = @{}; $script:KodiFile = $null; $script:KodiLog = $null; $script:KodiRpcAt = [datetime]::MinValue; $script:KodiDbg = $null
function Read-NewText($path, [hashtable]$posTable) {
  $fs = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
  try {
    $len = $fs.Length
    $pos = [long]0; if ($posTable.ContainsKey($path)) { $pos = [long]$posTable[$path] }
    if ($len -lt $pos) { $pos = 0 }
    if ($len -eq $pos) { return '' }
    $n = [int][Math]::Min($len - $pos, 16MB)
    [void]$fs.Seek($pos, 'Begin')
    $buf = New-Object byte[] $n; $got = $fs.Read($buf, 0, $n)
    $txt = [Text.Encoding]::UTF8.GetString($buf, 0, $got)
  } finally { $fs.Dispose() }
  $cut = $txt.LastIndexOf("`n")
  if ($cut -lt 0) { return '' }
  $txt = $txt.Substring(0, $cut + 1)
  $posTable[$path] = $pos + [Text.Encoding]::UTF8.GetByteCount($txt)
  return $txt
}
function Get-KodiTitle($file) {
  $f = "$file" -replace '[?#].*$', ''
  $name = ($f -split '[\\/]' | Where-Object { $_ } | Select-Object -Last 1)
  try { $name = [Uri]::UnescapeDataString($name) } catch {}
  if (-not $name -or $name -match '^(index|master|playlist|manifest|video|stream)?\.(m3u8|mpd|ts)$') {
    $h = if ($f -match '^\w+://([^/:]+)') { $Matches[1] } else { 'Kodi' }
    return "Stream ($h)"
  }
  $name = $name -replace '\.[A-Za-z0-9]{2,4}$', '' -replace '[._]+', ' '
  $name = $name -replace '(?i)\s*[\[(]?\b(2160p|1080p|720p|480p|4k|uhd|hdr|x26[45]|h ?26[45]|hevc|web[- ]?dl|webrip|bluray|brrip|dvdrip|hdtv|aac|ddp?5 1|10bit)\b.*$', ''
  $name = ($name -replace '\s+', ' ').Trim()
  if ($name -match '^(.*?)\s*[\[(]?((19|20)\d\d)[\])]?$' -and $Matches[1]) { $name = "$($Matches[1]) ($($Matches[2]))" }
  return $name
}
function Get-Kodi {
  try {
    $p = @(Get-Process -Name 'kodi' -ErrorAction SilentlyContinue)
    if (-not $p.Count) { $script:KodiFile = $null; $script:KodiDbg = $null; return $null }
    $script:KodiDbg = @{ running = $true }
    if ((Get-Date) -ge $script:KodiRpcAt) {
      try {
        $rpc = { param($method, $params) $b = @{ jsonrpc = '2.0'; id = 1; method = $method }; if ($params) { $b.params = $params }
          Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8080/jsonrpc' -Body ($b | ConvertTo-Json -Depth 4 -Compress) -ContentType 'application/json' -TimeoutSec 1 }
        $pl = @((& $rpc 'Player.GetActivePlayers' $null).result | Where-Object { $_ -and $_.type -ne 'picture' })
        $script:KodiDbg.rpc = 'ok'
        if (-not $pl.Count) { return $null }
        $pid0 = $pl[0].playerid
        $it = (& $rpc 'Player.GetItem' @{ playerid = $pid0; properties = @('title', 'showtitle', 'season', 'episode', 'year', 'artist', 'file') }).result.item
        $sp = (& $rpc 'Player.GetProperties' @{ playerid = $pid0; properties = @('speed') }).result.speed
        $title = if ($it.title) { "$($it.title)" } elseif ($it.label) { "$($it.label)" } else { Get-KodiTitle $it.file }
        $artist = ''
        if ($it.showtitle) { $artist = "$($it.showtitle)"; if ($it.season -ge 0 -and $it.episode -ge 0) { $artist += (' S{0:D2}E{1:D2}' -f [int]$it.season, [int]$it.episode) } }
        elseif (@($it.artist).Count) { $artist = (@($it.artist) -join ', ') }
        elseif ($it.year -gt 0) { $title = "$title ($($it.year))" }
        return @{ title = $title; artist = $artist; album = ''; app = 'Kodi'; playing = ($sp -ne 0) }
      } catch { $script:KodiRpcAt = (Get-Date).AddMinutes(5); $script:KodiDbg.rpc = 'off' }
    }
    if (-not $script:KodiLog -or -not (Test-Path $script:KodiLog)) {
      $script:KodiLog = @((Join-Path $env:APPDATA 'Kodi\kodi.log')) + @(Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Packages') -Filter 'XBMCFoundation.Kodi_*' -Directory -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName 'LocalCache\Roaming\Kodi\kodi.log' }) | Where-Object { Test-Path $_ } | Select-Object -First 1
      $script:KodiPos = @{}; $script:KodiFile = $null
    }
    $script:KodiDbg.log = [bool]$script:KodiLog
    if (-not $script:KodiLog) { return $null }
    $txt = Read-NewText $script:KodiLog $script:KodiPos
    foreach ($m in [regex]::Matches($txt, '(?m)^.*?(?:Video|PA)Player::(OpenFile|CloseFile)(?:\(\))?:?\s*(.*?)\s*$')) {
      if ($m.Groups[1].Value -eq 'OpenFile' -and $m.Groups[2].Value) { $script:KodiFile = $m.Groups[2].Value } else { $script:KodiFile = $null }
      $line = $m.Value; if ($line.Length -gt 220) { $line = $line.Substring(0, 220) }
      $script:KodiDbg.sample = $line -replace '(?i)([?&](token|key|auth|sig|signature|password|pass)=)[^&\s]+', '$1x'
    }
    if ($script:KodiFile) { $script:KodiDbg.file = [bool]$true; return @{ title = (Get-KodiTitle $script:KodiFile); artist = ''; album = ''; app = 'Kodi'; playing = $true } }
    return $null
  } catch { Write-Log "kodi: $_"; return $null }
}

function Invoke-MediaKey($what) {
  if (-not $script:MediaOk) { return @{ ok = $false; message = 'Media controls are not available on this PC' } }
  $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  $s = $mgr.GetCurrentSession()
  if (-not $s) { return @{ ok = $false; message = 'Nothing is playing' } }
  $op = switch ($what) { 'playpause' { $s.TryTogglePlayPauseAsync() } 'next' { $s.TrySkipNextAsync() } 'previous' { $s.TrySkipPreviousAsync() } }
  $done = Await $op ([bool])
  if ($done) { return @{ ok = $true; message = 'Done' } }
  return @{ ok = $false; message = 'The app did not accept it' }
}

# Runs one command from the dashboard. Only these fixed actions exist.
function Invoke-CcCommand($c) {
  try {
    switch ($c.action) {
      'close' {
        $ps = @(Get-Process -Name $c.arg -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
        if (-not $ps.Count) { return @{ ok = $false; message = 'Not running' } }
        foreach ($p in $ps) { [void]$p.CloseMainWindow() }
        Start-Sleep -Seconds 3
        $left = @(Get-Process -Name $c.arg -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
        if ($left.Count) { return @{ ok = $true; message = 'Asked to close; a window is still open (unsaved changes?)' } }
        return @{ ok = $true; message = 'Closed' }
      }
      'kill' {
        $ps = @(Get-Process -Name $c.arg -ErrorAction SilentlyContinue)
        if (-not $ps.Count) { return @{ ok = $false; message = 'Not running' } }
        # Never stop the agent itself: this process and every PowerShell running cc-agent.ps1 (an updated agent runs inside its parent).
        $own = @($PID)
        if ($c.arg -match '^(powershell|pwsh)$') {
          $own += @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -like '*cc-agent.ps1*' } | ForEach-Object { [int]$_.ProcessId })
        }
        $stopped = 0; $skipped = 0; $denied = 0; $failed = 0
        foreach ($p in $ps) {
          if ($own -contains $p.Id) { $skipped++; continue }
          try { Stop-Process -Id $p.Id -Force -ErrorAction Stop; $stopped++ }
          catch { if ("$_" -match 'denied') { $denied++ } else { $failed++ } }
        }
        $parts = @()
        if ($stopped) { $parts += "Force closed $stopped" }
        if ($denied) { $parts += "$denied could not be stopped (running as administrator?)" }
        if ($failed) { $parts += "$failed failed" }
        if ($skipped) { $parts += "left the agent's own process alone" }
        return @{ ok = ($stopped -gt 0); message = ($parts -join '; ') }
      }
      'open' {
        $app = Get-StartApps | Where-Object { $_.AppID -eq $c.arg } | Select-Object -First 1
        if (-not $app) { return @{ ok = $false; message = 'App not found on this PC' } }
        Start-Process "shell:AppsFolder\$($app.AppID)"
        return @{ ok = $true; message = "Opened $($app.Name)" }
      }
      'media' { return Invoke-MediaKey $c.arg }
      default { return @{ ok = $false; message = "Unknown action $($c.action)" } }
    }
  } catch { return @{ ok = $false; message = "$_" } }
}

$script:ZoneSeen = @{}
function Get-Health {
  $os = Get-CimInstance Win32_OperatingSystem
  $h = @{
    os     = "$($os.Caption -replace '^Microsoft ', '') ($($os.Version))"
    uptime = [int]((Get-Date) - $os.LastBootUpTime).TotalSeconds
    cpu    = [math]::Round((Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average, 1)
    mem    = @{ total = [int64]$os.TotalVisibleMemorySize * 1KB; used = ([int64]$os.TotalVisibleMemorySize - [int64]$os.FreePhysicalMemory) * 1KB }
    disks  = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Where-Object Size | ForEach-Object {
               @{ name = $_.DeviceID; total = [int64]$_.Size; used = [int64]$_.Size - [int64]$_.FreeSpace } })
  }
  # ACPI thermal zones, readable without admin. Zones that never change are firmware placeholders.
  $zones = @(Get-CimInstance Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue | ForEach-Object {
    $c = [math]::Round($_.HighPrecisionTemperature / 10 - 273.15, 1)
    $n = $_.Name -replace '^\\_TZ\.', ''
    if (-not $script:ZoneSeen.ContainsKey($n)) { $script:ZoneSeen[$n] = @{} }
    $script:ZoneSeen[$n][[string]$c] = $true
    if ($c -gt 0 -and $c -lt 150) { @{ name = $n; c = $c; live = ($script:ZoneSeen[$n].Count -gt 1) } }
  })
  if ($zones.Count) { $h.temps = $zones }
  $b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($b) { $h.battery = @{ pct = [int]$b.EstimatedChargeRemaining; ac = ($b.BatteryStatus -ne 1); charging = ($b.BatteryStatus -in 6, 7, 8, 9) } }
  $ip = Get-NetIPConfiguration -ErrorAction SilentlyContinue | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' -and $_.InterfaceAlias -notmatch 'WARP|vEthernet' } |
        Select-Object -First 1
  if ($ip) { $h.ip = $ip.IPv4Address.IPAddress | Select-Object -First 1 }
  # Feature version (22H2, 24H2…) and the full build with its update revision, for the System box on the dashboard.
  $cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue
  if ($cv) {
    $rel = if ($cv.DisplayVersion) { "$($cv.DisplayVersion)" } elseif ($cv.ReleaseId) { "$($cv.ReleaseId)" } else { '' }
    if ($rel) { $h.os_release = $rel }
    if ($null -ne $cv.UBR) { $h.os_build = "$($os.Version).$($cv.UBR)" }
  }
  return $h
}

# NVIDIA GPUs via nvidia-smi (ships with the driver, no admin needed). Polled every 60s:
# on laptops each query can wake the GPU from its power-saving state.
$script:Smi = @("$env:SystemRoot\System32\nvidia-smi.exe", "$env:ProgramFiles\NVIDIA Corporation\NVSMI\nvidia-smi.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
$script:GpuCache = @(); $script:GpuAt = [datetime]::MinValue
function Get-Gpus {
  if (-not $script:Smi) { return @() }
  if (((Get-Date) - $script:GpuAt).TotalSeconds -lt 60) { return $script:GpuCache }
  $script:GpuAt = Get-Date
  $out = & $script:Smi --query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>$null
  $script:GpuCache = @(foreach ($line in $out) {
    $f = $line -split ',\s*'
    if ($f.Count -ge 5 -and $f[1] -match '^\d') {
      @{ name = ($f[0] -replace '^NVIDIA (GeForce )?', ''); temp = [double]$f[1]; util = [double]$f[2]
         mem = @{ used = [int64]$f[3] * 1MB; total = [int64]$f[4] * 1MB } }
    }
  })
  return $script:GpuCache
}

function Get-WinServices {
  @(foreach ($n in 'sshd', 'W3SVC', 'MySQL80', 'MySQL', 'Apache2.4') {
    $s = Get-Service -Name $n -ErrorAction SilentlyContinue
    if ($s) { @{ name = $n; state = $s.Status.ToString().ToLower() } }
  })
}

# WSL: only if the real WSL is installed and has at least one distro.
$env:WSL_UTF8 = '1'
function Test-Wsl {
  if (-not (Test-Path "$env:ProgramFiles\WSL\wsl.exe")) { return $false }
  $list = & wsl.exe -l -q 2>$null
  return ($LASTEXITCODE -eq 0 -and ((($list -join '') -replace "`0", '').Trim()).Length -gt 0)
}
$script:HasWsl = Test-Wsl
$script:WslCache = @{ services = @(); sites = @() }
$script:WslAt = [datetime]::MinValue
function Get-WslStatus {
  if (-not $script:HasWsl) { return $script:WslCache }
  if (((Get-Date) - $script:WslAt).TotalSeconds -lt 60) { return $script:WslCache }
  $script:WslAt = Get-Date
  $sh = Join-Path $Dir 'wsl-status.sh'
  $linux = '/mnt/' + $sh.Substring(0, 1).ToLower() + ($sh.Substring(2) -replace '\\', '/')
  $svc = @(); $sites = @()
  foreach ($line in (& wsl.exe -e bash $linux 2>$null)) {
    $f = ($line -replace "`0", '').Trim() -split '\|'
    if ($f[0] -eq 'svc' -and $f.Count -ge 3) { $svc += @{ name = "wsl:$($f[1])"; state = $f[2] } }
    elseif ($f[0] -eq 'site' -and $f.Count -ge 5) { $sites += @{ name = $f[1]; url = $f[2]; commit = $f[3]; status = $f[4] } }
  }
  $script:WslCache = @{ services = $svc; sites = $sites }
  return $script:WslCache
}

# ---- morning check-in. When the owner turns it on for this PC (Report page), a full-screen window asks what was achieved
# yesterday and how the day feels, at login and at every unlock until it is answered for the day. The day starts at 05:00, so 01:00
# still belongs to yesterday. Skip lets the PC be used at once and the window comes back at the next login or unlock. The window
# runs as its own process (checkin.ps1, written from the script below), so this loop keeps reporting while it is up; if that process
# ends without an answer (ended from Task Manager), it counts as a skip. Answers and skips wait in checkin-queue.json until the
# server confirms them, so they survive being offline and restarts.
$CheckinWindow = @'
# Morning check-in window (written next to the agent as checkin.ps1 and run by it in its own STA process).
# Full screen, always in front, no close button: answer (at least one achievement and a mood) or Skip.
# Writes the result as JSON to -Out; the agent queues it for the server. Alt+F4 does nothing; ending the process counts as a skip.
param([string]$Day, [string]$Out)
$ErrorActionPreference = 'Stop'
trap { try { Add-Content -Path (Join-Path (Split-Path $Out) 'agent.log') -Value "$(Get-Date -Format s) check-in window error: $_" } catch {}; exit 1 }
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms

$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Morning check-in" WindowStartupLocation="CenterScreen" WindowStyle="None" ResizeMode="NoResize" WindowState="Maximized" Topmost="True"
        ShowInTaskbar="False" Background="#F4E9D6" FontFamily="Commissioner, Segoe UI" Foreground="#201B11">
  <Window.Resources>
    <Style x:Key="Chip" TargetType="ToggleButton">
      <Setter Property="Foreground" Value="#201B11"/>
      <Setter Property="Background" Value="#FAF1E2"/>
      <Setter Property="BorderBrush" Value="#CFC5B6"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Margin" Value="0,0,8,8"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ToggleButton">
            <Border x:Name="b" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="1"
                    CornerRadius="18" Padding="16,8">
              <ContentPresenter VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter Property="Background" Value="#F3E7D3"/></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="b" Property="BorderBrush" Value="#9A4525"/></Trigger>
              <Trigger Property="IsChecked" Value="True">
                <Setter Property="Background" Value="#3D3831"/><Setter Property="BorderBrush" Value="#3D3831"/><Setter Property="Foreground" Value="#FAF1E2"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="Mood" TargetType="RadioButton">
      <Setter Property="GroupName" Value="mood"/>
      <Setter Property="Foreground" Value="#201B11"/>
      <Setter Property="Background" Value="#FAF1E2"/>
      <Setter Property="BorderBrush" Value="#CFC5B6"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="RadioButton">
            <StackPanel Margin="0,0,8,0">
              <Border x:Name="b" Width="40" Height="40" CornerRadius="20" Background="{TemplateBinding Background}"
                      BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="1">
                <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <TextBlock Text="{Binding Tag, RelativeSource={RelativeSource TemplatedParent}}" FontSize="11" FontWeight="SemiBold" Foreground="#5F584C" HorizontalAlignment="Center" Margin="0,4,0,0"/>
            </StackPanel>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter Property="Background" Value="#F3E7D3"/></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="b" Property="BorderBrush" Value="#9A4525"/></Trigger>
              <Trigger Property="IsChecked" Value="True">
                <Setter Property="Background" Value="#3D3831"/><Setter Property="BorderBrush" Value="#3D3831"/><Setter Property="Foreground" Value="#FAF1E2"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="Icon" TargetType="Path">
      <Setter Property="Stroke" Value="{Binding Foreground, RelativeSource={RelativeSource AncestorType=ToggleButton}}"/>
      <Setter Property="StrokeThickness" Value="1.75"/>
      <Setter Property="StrokeStartLineCap" Value="Round"/>
      <Setter Property="StrokeEndLineCap" Value="Round"/>
      <Setter Property="StrokeLineJoin" Value="Round"/>
    </Style>
    <Style x:Key="Label" TargetType="TextBlock">
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Margin" Value="0,0,0,8"/>
    </Style>
  </Window.Resources>

  <Grid>
    <Border Width="640" HorizontalAlignment="Center" VerticalAlignment="Center" Background="#FAF1E2" BorderBrush="#CFC5B6"
            BorderThickness="1" CornerRadius="10">
      <Grid>
        <StackPanel x:Name="Form">
          <Border BorderBrush="#CFC5B6" BorderThickness="0,0,0,1" Padding="32,24">
            <StackPanel>
              <TextBlock x:Name="Hello" Text="Hello!" FontFamily="Crimson Pro, Georgia" FontSize="28" FontWeight="Bold"/>
              <TextBlock Text="Take a quick moment to check in before starting your day." FontSize="14" Foreground="#5F584C" Margin="0,4,0,0" TextWrapping="Wrap"/>
            </StackPanel>
          </Border>
          <StackPanel Margin="32,32,32,8">
            <TextBlock Style="{StaticResource Label}" Text="What did you achieve yesterday?"/>
            <WrapPanel x:Name="Chips" Margin="0,0,0,16">
              <ToggleButton Style="{StaticResource Chip}" x:Name="c_learned"><StackPanel Orientation="Horizontal">
                <Viewbox Width="16" Height="16" Margin="0,0,8,0"><Canvas Width="24" Height="24"><Path Data="M 9.937 15.5 A 2 2 0 0 0 8.5 14.063 l -6.135 -1.582 a .5 .5 0 0 1 0 -.962 L 8.5 9.936 A 2 2 0 0 0 9.937 8.5 l 1.582 -6.135 a .5 .5 0 0 1 .963 0 L 14.063 8.5 A 2 2 0 0 0 15.5 9.937 l 6.135 1.581 a .5 .5 0 0 1 0 .964 L 15.5 14.063 a 2 2 0 0 0 -1.437 1.437 l -1.582 6.135 a .5 .5 0 0 1 -.963 0 z" Style="{StaticResource Icon}"/></Canvas></Viewbox>
                <TextBlock Text="Learned something new" VerticalAlignment="Center"/></StackPanel></ToggleButton>
              <ToggleButton Style="{StaticResource Chip}" x:Name="c_helped"><StackPanel Orientation="Horizontal">
                <Viewbox Width="16" Height="16" Margin="0,0,8,0"><Canvas Width="24" Height="24"><Path Data="M 11 12 h 2 a 2 2 0 1 0 0 -4 h -3 c -.6 0 -1.1 .2 -1.4 .6 L 3 14 M 7 18 l 1.6 -1.4 c .3 -.4 .8 -.6 1.4 -.6 h 4 c 1.1 0 2.1 -.4 2.8 -1.2 l 4.6 -4.4 a 2 2 0 0 0 -2.75 -2.91 l -4.2 3.9 M 2 13 l 6 6" Style="{StaticResource Icon}"/></Canvas></Viewbox>
                <TextBlock Text="Helped parents" VerticalAlignment="Center"/></StackPanel></ToggleButton>
              <ToggleButton Style="{StaticResource Chip}" x:Name="c_chore"><StackPanel Orientation="Horizontal">
                <Viewbox Width="16" Height="16" Margin="0,0,8,0"><Canvas Width="24" Height="24"><Path Data="M 20 6 9 17 l -5 -5" Style="{StaticResource Icon}"/></Canvas></Viewbox>
                <TextBlock Text="Did a chore" VerticalAlignment="Center"/></StackPanel></ToggleButton>
              <ToggleButton Style="{StaticResource Chip}" x:Name="c_homework"><StackPanel Orientation="Horizontal">
                <Viewbox Width="16" Height="16" Margin="0,0,8,0"><Canvas Width="24" Height="24"><Path Data="M 12 7 v 14 M 3 18 a 1 1 0 0 1 -1 -1 V 4 a 1 1 0 0 1 1 -1 h 5 a 4 4 0 0 1 4 4 4 4 0 0 1 4 -4 h 5 a 1 1 0 0 1 1 1 v 13 a 1 1 0 0 1 -1 1 h -6 a 3 3 0 0 0 -3 3 3 3 0 0 0 -3 -3 z" Style="{StaticResource Icon}"/></Canvas></Viewbox>
                <TextBlock Text="Finished homework" VerticalAlignment="Center"/></StackPanel></ToggleButton>
              <ToggleButton Style="{StaticResource Chip}" x:Name="c_practised"><StackPanel Orientation="Horizontal">
                <Viewbox Width="16" Height="16" Margin="0,0,8,0"><Canvas Width="24" Height="24"><Path Data="M 14.4 14.4 9.6 9.6 M 18.657 21.485 a 2 2 0 1 1 -2.829 -2.828 l -1.767 1.768 a 2 2 0 1 1 -2.829 -2.829 l 6.364 -6.364 a 2 2 0 1 1 2.829 2.829 l -1.768 1.767 a 2 2 0 1 1 2.828 2.829 z M 21.5 21.5 l -1.4 -1.4 M 3.9 3.9 2.5 2.5 M 6.404 12.768 a 2 2 0 1 1 -2.829 -2.829 l 1.768 -1.767 a 2 2 0 1 1 -2.828 -2.829 l 2.828 -2.828 a 2 2 0 1 1 2.829 2.828 l 1.767 -1.768 a 2 2 0 1 1 2.829 2.829 z" Style="{StaticResource Icon}"/></Canvas></Viewbox>
                <TextBlock Text="Practised a skill" VerticalAlignment="Center"/></StackPanel></ToggleButton>
            </WrapPanel>
            <TextBlock Style="{StaticResource Label}" Text="How do you feel today?"/>
            <StackPanel Orientation="Horizontal" Margin="0,0,0,24">
              <RadioButton Style="{StaticResource Mood}" x:Name="m1" Content="1" Tag="sick"/>
              <RadioButton Style="{StaticResource Mood}" x:Name="m2" Content="2" Tag="tired"/>
              <RadioButton Style="{StaticResource Mood}" x:Name="m3" Content="3" Tag="okay"/>
              <RadioButton Style="{StaticResource Mood}" x:Name="m4" Content="4" Tag="good"/>
              <RadioButton Style="{StaticResource Mood}" x:Name="m5" Content="5" Tag="great"/>
            </StackPanel>
            <TextBlock Style="{StaticResource Label}"><Run Text="How was school?"/><Run Text=" (optional)" Foreground="#5F584C" FontWeight="Normal"/></TextBlock>
            <Grid>
              <TextBox x:Name="School" Height="72" MaxLength="500" AcceptsReturn="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto"
                       Padding="12,10" FontSize="14" Background="#FAF1E2" BorderBrush="#CFC5B6" BorderThickness="1"/>
              <TextBlock x:Name="Hint" Text="Something fun, tricky, or interesting from school&#x2026;" FontSize="14" Foreground="#989082"
                         Margin="16,11,16,0" IsHitTestVisible="False"/>
            </Grid>
          </StackPanel>
          <Border BorderBrush="#CFC5B6" BorderThickness="0,1,0,0" Padding="32,20" Margin="0,24,0,0">
            <DockPanel LastChildFill="False">
              <Button x:Name="Skip" DockPanel.Dock="Left" Content="Skip" Cursor="Hand" FontSize="12" FontWeight="SemiBold" Foreground="#5F584C"
                      Background="Transparent" BorderThickness="0" Padding="4" VerticalAlignment="Center">
                <Button.Template>
                  <ControlTemplate TargetType="Button">
                    <ContentPresenter Margin="{TemplateBinding Padding}"/>
                  </ControlTemplate>
                </Button.Template>
              </Button>
              <Button x:Name="Submit" DockPanel.Dock="Right" IsEnabled="False" Cursor="Hand" Height="44">
                <Button.Template>
                  <ControlTemplate TargetType="Button">
                    <Border x:Name="b" Background="#3D3831" CornerRadius="22" Padding="24,0">
                      <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
                        <TextBlock Text="Submit" Foreground="#FAF1E2" FontSize="14" FontWeight="SemiBold" VerticalAlignment="Center"/>
                        <Viewbox Width="16" Height="16" Margin="8,0,0,0">
                          <Canvas Width="24" Height="24">
                            <Path Data="M 5 12 h 14 M 12 5 l 7 7 -7 7" Stroke="#FAF1E2" StrokeThickness="1.75" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round"/>
                          </Canvas>
                        </Viewbox>
                      </StackPanel>
                    </Border>
                    <ControlTemplate.Triggers>
                      <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Background" Value="#4B463F"/></Trigger>
                      <Trigger Property="IsEnabled" Value="False"><Setter TargetName="b" Property="Opacity" Value="0.4"/></Trigger>
                    </ControlTemplate.Triggers>
                  </ControlTemplate>
                </Button.Template>
              </Button>
              <TextBlock x:Name="Need" DockPanel.Dock="Right" Text="Pick at least one and a mood" FontSize="12" Foreground="#5F584C"
                         VerticalAlignment="Center" Margin="0,0,16,0"/>
            </DockPanel>
          </Border>
        </StackPanel>

        <StackPanel x:Name="Done" Visibility="Collapsed" Margin="32,64" HorizontalAlignment="Center">
          <Border Width="56" Height="56" CornerRadius="28" Background="#9CF6B2" HorizontalAlignment="Center">
            <Viewbox Width="28" Height="28">
              <Canvas Width="24" Height="24">
                <Path Data="M 20 6 9 17 l -5 -5" Stroke="#036D37" StrokeThickness="2" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round"/>
              </Canvas>
            </Viewbox>
          </Border>
          <TextBlock Text="Nice work! Have a good day." FontFamily="Crimson Pro, Georgia" FontSize="28" FontWeight="Bold" Margin="0,16,0,0" HorizontalAlignment="Center"/>
        </StackPanel>
      </Grid>
    </Border>
  </Grid>
</Window>
"@


$w = [Windows.Markup.XamlReader]::Parse($xaml)
$get = { param($n) $w.FindName($n) }
# "Hello, <first name>!" from the Windows account's full name, else its user name.
$name = ''
try { $name = "$(([adsi]"WinNT://$env:USERDOMAIN/$env:USERNAME,user").FullName)".Trim() } catch {}
if (-not $name) { $name = "$env:USERNAME" }
$name = ($name -split '\s+')[0]
if ($name) { (& $get 'Hello').Text = "Hello, $name!" }
$chipKeys = 'learned', 'helped', 'chore', 'homework', 'practised'
$chips = @{}; foreach ($k in $chipKeys) { $chips[$k] = & $get "c_$k" }
$moods = 1..5 | ForEach-Object { & $get "m$_" }
$submit = & $get 'Submit'; $need = & $get 'Need'; $school = & $get 'School'; $hint = & $get 'Hint'

$script:Allowed = $false
function Save-Result($obj) {
  $obj.day = $Day
  $obj.ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  [IO.File]::WriteAllText($Out, ($obj | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding $false))
}
$update = {
  $ok = @($chipKeys | Where-Object { $chips[$_].IsChecked }).Count -gt 0 -and @($moods | Where-Object { $_.IsChecked }).Count -gt 0
  $submit.IsEnabled = $ok
  $need.Visibility = if ($ok) { 'Collapsed' } else { 'Visible' }
}
foreach ($c in $chips.Values) { $c.Add_Checked($update); $c.Add_Unchecked($update) }
foreach ($m in $moods) { $m.Add_Checked($update) }
$school.Add_TextChanged({ $hint.Visibility = if ($school.Text) { 'Collapsed' } else { 'Visible' } })

(& $get 'Skip').Add_Click({
  Save-Result @{ status = 'skipped' }
  $script:Allowed = $true; $w.Close()
})
$submit.Add_Click({
  $mood = 0; for ($i = 0; $i -lt 5; $i++) { if ($moods[$i].IsChecked) { $mood = $i + 1 } }
  Save-Result @{ status = 'done'; chips = @($chipKeys | Where-Object { $chips[$_].IsChecked }); mood = $mood; school = $school.Text.Trim() }
  (& $get 'Form').Visibility = 'Collapsed'; (& $get 'Done').Visibility = 'Visible'
  $script:Timer = New-Object Windows.Threading.DispatcherTimer
  $script:Timer.Interval = [TimeSpan]::FromSeconds(1.5)
  $script:Timer.Add_Tick({ $script:Timer.Stop(); $script:Allowed = $true; $w.Close() })
  $script:Timer.Start()
})

# No closing except by Skip or Submit (Alt+F4 included); stay in front when something else takes the focus.
$w.Add_Closing({ param($s, $e) if (-not $script:Allowed) { $e.Cancel = $true } })
$w.Add_Deactivated({ if (-not $script:Allowed) { [void]$w.Dispatcher.BeginInvoke([Windows.Threading.DispatcherPriority]::ApplicationIdle, [Action]{ $w.Topmost = $true; [void]$w.Activate() }) } })
$w.Add_ContentRendered({ [void]$w.Activate(); [void]$chips['learned'].Focus() })

# Other monitors: plain covers in the same color, closed with the window.
$covers = @()
foreach ($s in [Windows.Forms.Screen]::AllScreens) {
  if ($s.Primary) { continue }
  $f = New-Object Windows.Forms.Form
  $f.FormBorderStyle = 'None'; $f.StartPosition = 'Manual'; $f.Bounds = $s.Bounds; $f.TopMost = $true; $f.ShowInTaskbar = $false
  $f.BackColor = [Drawing.Color]::FromArgb(0xF4, 0xE9, 0xD6)
  $f.Show(); $covers += $f
}
[void]$w.ShowDialog()
foreach ($f in $covers) { $f.Close() }
'@
$CheckinFile = Join-Path $Dir 'checkin.ps1'
$CheckinOnFile = Join-Path $Dir 'checkin-on.txt'      # the owner's setting, kept for when the server cannot be reached
$CheckinDoneFile = Join-Path $Dir 'checkin-done.txt'  # the day the check-in was last answered
$CheckinQueueFile = Join-Path $Dir 'checkin-queue.json'
$CheckinResultFile = Join-Path $Dir 'checkin-result.json'
try { [IO.File]::WriteAllText($CheckinFile, $CheckinWindow, (New-Object Text.UTF8Encoding $true)) } catch { Write-Log "check-in window: $_" }
$script:CheckinOn = (Test-Path $CheckinOnFile) -and ("$(Get-Content $CheckinOnFile -Raw -ErrorAction SilentlyContinue)".Trim() -eq '1')
# A login asks; a restart after a self-update does not (the old agent sets CC_AGENT_RESTART for the new one).
$script:CheckinWanted = -not $env:CC_AGENT_RESTART
$script:CheckinProc = $null
$script:PrevScreen = $null; $script:ScreenNow = $null
$script:CheckinQueue = @()
# (ConvertFrom-Json in PowerShell 5 hands a JSON array over as one object: the ForEach-Object unrolls it.)
try { if (Test-Path $CheckinQueueFile) { $script:CheckinQueue = @(Get-Content $CheckinQueueFile -Raw | ConvertFrom-Json | ForEach-Object { $_ }) } } catch { Write-Log "check-in queue: $_" }

function Get-CheckinDay { (Get-Date).AddHours(-5).ToString('yyyy-MM-dd') }
function Save-CheckinQueue {
  try { [IO.File]::WriteAllText($CheckinQueueFile, (ConvertTo-Json @($script:CheckinQueue) -Depth 4 -Compress), (New-Object Text.UTF8Encoding $false)) } catch { Write-Log "check-in queue: $_" }
}
function Set-CheckinOn($on) {
  if ([bool]$on -eq $script:CheckinOn) { return }
  $script:CheckinOn = [bool]$on
  try { Set-Content -Path $CheckinOnFile -Value $(if ($on) { '1' } else { '0' }) } catch {}
  Write-Log "check-in $(if ($on) { 'on' } else { 'off' })"
}
# Called once per loop: notice unlocks, collect a finished window, and open the window when it is due.
function Step-Checkin {
  if ($script:PrevScreen -eq 'locked' -and -not $script:ScreenNow) { $script:CheckinWanted = $true }
  $script:PrevScreen = $script:ScreenNow
  $p = $script:CheckinProc
  if ($p) {
    if (-not $p.HasExited) { return }
    $script:CheckinProc = $null
    $r = $null
    try { if (Test-Path $CheckinResultFile) { $r = Get-Content $CheckinResultFile -Raw -Encoding UTF8 | ConvertFrom-Json } } catch { Write-Log "check-in result: $_" }
    Remove-Item $CheckinResultFile -Force -ErrorAction SilentlyContinue
    if (-not $r) { $r = [pscustomobject]@{ day = $script:CheckinDay; ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); status = 'skipped' } }
    if ($r.status -eq 'done') { Set-Content -Path $CheckinDoneFile -Value $r.day -ErrorAction SilentlyContinue }
    $script:CheckinQueue = @(@($script:CheckinQueue) + @($r) | Select-Object -Last 50)
    Save-CheckinQueue
    Write-Log "check-in $($r.day): $($r.status)"
    return
  }
  if (-not ($script:CheckinOn -and $script:CheckinWanted) -or $script:ScreenNow) { return }
  $day = Get-CheckinDay
  if ("$(Get-Content $CheckinDoneFile -Raw -ErrorAction SilentlyContinue)".Trim() -eq $day) { $script:CheckinWanted = $false; return }
  $script:CheckinWanted = $false
  $script:CheckinDay = $day
  Remove-Item $CheckinResultFile -Force -ErrorAction SilentlyContinue
  try {
    $script:CheckinProc = Start-Process -PassThru -WindowStyle Hidden -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
      -ArgumentList @('-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', "`"$CheckinFile`"", '-Day', $day, '-Out', "`"$CheckinResultFile`"")
    Write-Log "check-in window opened for $day"
  } catch { Write-Log "check-in window: $_" }
}

# ---- self-update. The sync reply carries the newest agent version; when it differs, download the script from the configured
# https server, check that it parses and carries that version, keep the old file as cc-agent.ps1.bak, and run the new one.
# If the new agent dies within a minute, put the old file back and remember the bad version (update-failed.txt) so it is not tried again.
$script:UpdateTryAt = [datetime]::MinValue
$script:Restart = $false; $script:WantVersion = ''
function Update-Agent($want) {
  if ("$want" -notmatch '^[\w.-]{1,32}$') { return $false }
  if (((Get-Date) - $script:UpdateTryAt).TotalMinutes -lt 10) { return $false }
  $script:UpdateTryAt = Get-Date
  $self = $PSCommandPath
  $failedFile = Join-Path $Dir 'update-failed.txt'
  if ((Test-Path $failedFile) -and (@(Get-Content $failedFile -ErrorAction SilentlyContinue) -contains $want)) { return $false }
  try {
    $server = "$(@($Cfg.servers)[0])"
    if ($server -notmatch '^https://') { return $false }
    $new = "$self.new"
    Invoke-WebRequest -UseBasicParsing "$server/agent/cc-agent.ps1" -OutFile $new -TimeoutSec 30
    $tokens = $null; $errs = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($new, [ref]$tokens, [ref]$errs)
    if ($errs -and $errs.Count) { Write-Log "update ${want}: new script does not parse, skipped"; Remove-Item $new -Force -ErrorAction SilentlyContinue; return $false }
    $pat = '\$AgentVersion = ''' + [regex]::Escape($want) + ''''
    if ((Get-Content $new -Raw) -notmatch $pat) { Write-Log "update ${want}: downloaded script is another version, skipped"; Remove-Item $new -Force -ErrorAction SilentlyContinue; return $false }
    $wsl = Join-Path $Dir 'wsl-status.sh'
    try { Invoke-WebRequest -UseBasicParsing "$server/agent/wsl-status.sh" -OutFile "$wsl.new" -TimeoutSec 30; Move-Item "$wsl.new" $wsl -Force } catch {}
    Copy-Item $self "$self.bak" -Force
    Move-Item $new $self -Force
    $script:WantVersion = "$want"
    Write-Log "updated $AgentVersion -> $want, restarting"
    return $true
  } catch { Write-Log "update failed: $_"; return $false }
}

# ---- backlog: what was in front, as runs of the same thing (from, to in unix seconds; the same thing again within 2 minutes
# extends the run, like a stretch on the server), the tracks that started, and the Roblox games (the same game within 5 minutes
# is one session). Every look joins it; the full sync each minute sends it in chunks of 100, oldest first, and the server writes
# each at its own time. While syncs fail (no internet, server down) it keeps growing and goes up once they work again.
# Kept in backlog.json so a restart keeps it. 7 days or 3000 runs at most.
$BacklogFile = Join-Path $Dir 'backlog.json'
$script:BlActs = @(); $script:BlTracks = @(); $script:BlRbx = @(); $script:LastTrack = $null
try {
  if (Test-Path $BacklogFile) {
    $j = Get-Content $BacklogFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $script:BlActs = @($j.acts | Where-Object { $_ } | ForEach-Object { $_ })
    $script:BlTracks = @($j.tracks | Where-Object { $_ } | ForEach-Object { $_ })
    $script:BlRbx = @($j.rbx | Where-Object { $_ } | ForEach-Object { $_ })
  }
} catch { Write-Log "backlog: $_" }
function Get-BacklogCount { @($script:BlActs).Count + @($script:BlTracks).Count + @($script:BlRbx).Count }
function Save-Backlog {
  try { [IO.File]::WriteAllText($BacklogFile, (ConvertTo-Json @{ acts = @($script:BlActs); tracks = @($script:BlTracks); rbx = @($script:BlRbx) } -Depth 4 -Compress), (New-Object Text.UTF8Encoding $false)) } catch { Write-Log "backlog: $_" }
}
function Add-Backlog($r, [long]$ts) {
  $f = $r.focus
  if ($f -and $f.app) {
    $app = "$($f.app)"; $title = "$($f.title)"; $url = "$($f.url)"
    $place = if ($r.roblox -and $r.roblox.place_id) { "$($r.roblox.place_id)" } else { '' }
    $last = if (@($script:BlActs).Count) { @($script:BlActs)[-1] } else { $null }
    if ($last -and "$($last.app)" -ceq $app -and "$($last.title)" -ceq $title -and "$($last.url)" -ceq $url -and "$($last.place)" -ceq $place -and ($ts - [long]$last.to) -le 120) {
      $last.to = $ts
    } else {
      $script:BlActs = @(@($script:BlActs) + @([pscustomobject]@{ from = $ts; to = $ts; app = $app; title = $title; url = $url; place = $place }))
    }
  }
  $m = $r.media
  if ($m -and $m.playing -and "$($m.title)".Trim()) {
    $lt = if (@($script:BlTracks).Count) { @($script:BlTracks)[-1] } else { $script:LastTrack }
    if (-not ($lt -and "$($lt.title)" -ceq "$($m.title)" -and "$($lt.artist)" -ceq "$($m.artist)" -and "$($lt.app)" -ceq "$($m.app)")) {
      $script:LastTrack = [pscustomobject]@{ ts = $ts; title = "$($m.title)"; artist = "$($m.artist)"; app = "$($m.app)" }
      $script:BlTracks = @(@($script:BlTracks) + @($script:LastTrack))
    }
  }
  if ($r.roblox -and $r.roblox.place_id) {
    $p = "$($r.roblox.place_id)"
    $lr = if (@($script:BlRbx).Count) { @($script:BlRbx)[-1] } else { $null }
    if ($lr -and "$($lr.place)" -ceq $p -and ($ts - [long]$lr.to) -le 300) { $lr.to = $ts }
    else { $script:BlRbx = @(@($script:BlRbx) + @([pscustomobject]@{ from = $ts; to = $ts; place = $p })) }
  }
  $old = $ts - 7 * 86400
  $script:BlActs = @($script:BlActs | Where-Object { [long]$_.to -ge $old } | Select-Object -Last 3000)
  $script:BlTracks = @($script:BlTracks | Where-Object { [long]$_.ts -ge $old } | Select-Object -Last 1000)
  $script:BlRbx = @($script:BlRbx | Where-Object { [long]$_.to -ge $old } | Select-Object -Last 1000)
  Save-Backlog
}

# The live part of a report, and the key that says whether it changed: the app in front (not the tab title, which a feed of
# Shorts changes every look; titles come with the full sync), the screen state, what is playing and whether it plays, the open
# apps and the Roblox game.
function Get-Live($r) { @{ focus = $r.focus; media = $r.media; apps = $r.apps; screen = $r.screen; roblox = $r.roblox } }
function Get-LiveKey($r) {
  $m = $r.media
  $mk = if ($m) { "$($m.title)|$($m.artist)|$($m.playing)" } else { '' }
  $apps = (@($r.apps) | ForEach-Object { "$($_.name)" }) -join ','
  $fa = if ($r.focus) { "$($r.focus.app)" } else { '' }
  $rp = if ($r.roblox) { "$($r.roblox.place_id)" } else { '' }
  return "$fa|$($r.screen)|$mk|$apps|$rp"
}

function Send-Sync($obj) {
  $body = [Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Depth 6 -Compress))
  try {
    return Invoke-RestMethod -Method Post -Uri "$(@($Cfg.servers)[0])/api/sync" -Headers @{ Authorization = "Bearer $($Cfg.key)" } `
      -Body $body -ContentType 'application/json; charset=utf-8' -TimeoutSec 15
  } catch { Write-Log "sync failed: $_"; return $null }
}

function New-Report {
  $r = Get-Health
  $r.id = $Cfg.id; $r.name = $Cfg.name; $r.hostname = $env:COMPUTERNAME; $r.agent = $AgentVersion
  $r.apps = @(Get-OpenApps)
  $g = @(Get-Gpus); if ($g.Count) { $r.gpus = $g }
  $scr = Get-ScreenState
  $script:ScreenNow = $scr
  if ($scr) { $r.screen = $scr } else { $f = Get-Focus; if ($f) { $r.focus = $f } }
  $k = Get-Kodi; if ($k) { $r.media = $k } else { $m = Get-Media; if ($m) { $r.media = $m } }
  if ($script:KodiDbg) { $r.kodi_debug = $script:KodiDbg }
  $rb = Get-Roblox; if ($rb -and -not $scr) { $r.roblox = $rb }   # still read, so the log position keeps up
  if ($script:RbxDbg) { $r.roblox_debug = $script:RbxDbg }
  $w = Get-WslStatus
  $r.services = @(Get-WinServices) + @($w.services)
  if (@($w.sites).Count) { $r.sites = @($w.sites) }
  return $r
}

Write-Log "agent started (wsl: $script:HasWsl)"
$script:Results = @()
$interval = 10; $FullEvery = 60
$script:LastFull = [datetime]::MinValue; $script:LastLive = $null
while ($true) {
  try {
    # Up to 5 rounds back to back while commands keep coming; otherwise one sync per interval.
    for ($round = 0; $round -lt 5; $round++) {
      $msg = @{ v = 2; id = $Cfg.id; results = @($script:Results) }
      $sentCheckins = @($script:CheckinQueue)
      if ($sentCheckins.Count) { $msg.checkins = $sentCheckins }
      $rep = $null
      try { $rep = New-Report } catch { Write-Log "report error: $_" }
      $ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
      if ($rep -and $round -eq 0) { try { Add-Backlog $rep $ts } catch { Write-Log "backlog: $_" } }
      $key = if ($rep) { Get-LiveKey $rep } else { $script:LastLive }
      # Full: once a minute, and at once while the backlog holds more than one chunk (catching up after an outage).
      $full = $rep -and ((((Get-Date) - $script:LastFull).TotalSeconds -ge $FullEvery - 2) -or
        @($script:BlActs).Count -gt 100 -or @($script:BlTracks).Count -gt 100 -or @($script:BlRbx).Count -gt 100)
      $nActs = 0; $nTracks = 0; $nRbx = 0
      if ($full) {
        $msg.report = $rep
        $acts = @($script:BlActs | Select-Object -First 100); $tracks = @($script:BlTracks | Select-Object -First 100); $rbx = @($script:BlRbx | Select-Object -First 100)
        $nActs = $acts.Count; $nTracks = $tracks.Count; $nRbx = $rbx.Count
        $msg.backlog = @{ acts = $acts; tracks = $tracks; rbx = $rbx }; $msg.now = $ts
        if (((Get-Date) - $script:StartAt).TotalMinutes -ge 10) {
          try { $msg.start_apps = @(Get-StartMenuApps); $script:StartAt = Get-Date } catch { Write-Log "start apps: $_" }
        }
      } elseif ($rep -and $key -cne $script:LastLive) {
        $msg.live = Get-Live $rep
      }
      $res = Send-Sync $msg
      if (-not $res) {
        if ($msg.start_apps) { $script:StartAt = [datetime]::MinValue }; break
      }
      if ($msg.report -or $msg.live) { $script:LastLive = $key }
      if ($full -and $res.backlog_ok -eq $true) {
        $script:LastFull = Get-Date
        $script:BlActs = @($script:BlActs | Select-Object -Skip $nActs)
        $script:BlTracks = @($script:BlTracks | Select-Object -Skip $nTracks)
        $script:BlRbx = @($script:BlRbx | Select-Object -Skip $nRbx)
        Save-Backlog
      }
      if ($res.full -ge 10) { $FullEvery = [int]$res.full }
      $script:Results = @()
      if ($null -ne $res.checkin) { Set-CheckinOn ($res.checkin -eq $true) }
      if ($sentCheckins.Count -and $res.checkins_ok -eq $true) {
        $script:CheckinQueue = @($script:CheckinQueue | Select-Object -Skip $sentCheckins.Count)
        Save-CheckinQueue
      }
      if ($res.agent -and "$($res.agent)" -ne $AgentVersion -and (Update-Agent $res.agent)) { $script:Restart = $true; break }
      if ($res.interval -ge 5) { $interval = [int]$res.interval }
      $cmds = @($res.commands | Where-Object { $_ })
      if (-not $cmds.Count) { break }
      foreach ($c in $cmds) {
        $out = Invoke-CcCommand $c
        Write-Log "command $($c.id) $($c.action) $($c.arg): $($out.message)"
        $script:Results += @{ id = $c.id; ok = $out.ok; message = $out.message }
      }
      Start-Sleep -Milliseconds 500   # let the app list settle before the next report
    }
  } catch { Write-Log "loop error: $_" }
  try { Step-Checkin } catch { Write-Log "check-in: $_" }
  if ($script:Restart) {
    # Run the new script as a child and wait, so this process (and the scheduled task around it) stays alive.
    $psExe = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $env:CC_AGENT_RESTART = '1'
    $t0 = Get-Date
    & $psExe -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath
    $code = $LASTEXITCODE
    if (((Get-Date) - $t0).TotalSeconds -lt 60 -and (Test-Path "$PSCommandPath.bak")) {
      Add-Content -Path (Join-Path $Dir 'update-failed.txt') -Value $script:WantVersion
      Copy-Item "$PSCommandPath.bak" $PSCommandPath -Force
      Write-Log "new agent $($script:WantVersion) died at once, put the old one back"
      & $psExe -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath
      $code = $LASTEXITCODE
    }
    exit $code
  }
  Start-Sleep -Seconds $interval
}
