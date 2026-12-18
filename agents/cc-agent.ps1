# Command center agent for Windows (PowerShell 5.1+).
# Runs in the user's logged-in session so it can see the focused window and media.
# Looks every 10 seconds and keeps what was in front, the tracks and the Roblox games as runs (the backlog). A light ping every
# 10 seconds carries the live part (app in front, media, open apps, Roblox game) only when it changed, and fetches commands
# (close/open app, media keys), which it runs and answers at once. Once a minute a full sync sends the whole report and the runs.
# WSL services and /var/www sites are added only if WSL is installed.
$ErrorActionPreference = 'Continue'
$AgentVersion = 'win-3.30'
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
  delegate bool WindowCallback(IntPtr h, IntPtr unused);
  [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr unused);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool PostMessage(IntPtr h, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void CloseOldDebugWindows(uint[] parentIds) {
    const string DebugTitle = "cc mic debug";
    const uint WM_CLOSE = 0x0010;
    var title = new StringBuilder(DebugTitle.Length + 2);
    EnumWindows((h, unused) => {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (Array.IndexOf(parentIds, pid) >= 0 && GetWindowText(h, title, title.Capacity) == DebugTitle.Length && title.ToString() == DebugTitle)
        PostMessage(h, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
  }
  public static void SendCtrlW() {
    keybd_event(0x11, 0, 0, UIntPtr.Zero);
    keybd_event(0x57, 0, 0, UIntPtr.Zero);
    keybd_event(0x57, 0, 2, UIntPtr.Zero);
    keybd_event(0x11, 0, 2, UIntPtr.Zero);
  }
}
"@

if ($env:CC_AGENT_RESTART) {
  try {
    # Earlier versions left their debugger open in the parent that waits for the updated agent.
    $processes = @{}
    foreach ($p in Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'") {
      $processes[[uint32]$p.ProcessId] = $p
    }
    $parentIds = [Collections.Generic.List[uint32]]::new()
    $child = $processes[[uint32]$PID]
    while ($child -and ($parent = $processes[[uint32]$child.ParentProcessId]) -and $parent.CreationDate -lt $child.CreationDate) {
      if (-not $parent.CommandLine -or $parent.CommandLine.IndexOf($PSCommandPath, [StringComparison]::OrdinalIgnoreCase) -lt 0) { break }
      $parentIds.Add([uint32]$parent.ProcessId)
      $child = $parent
    }
    if ($parentIds.Count) { [CCWin]::CloseOldDebugWindows($parentIds.ToArray()) }
  } catch { Write-Log "old debug windows: $_" }
}

# Screen off: Windows tells a hidden window when the display turns off, dims or comes back
# (GUID_SESSION_DISPLAY_STATUS for the user session, with GUID_CONSOLE_DISPLAY_STATE fallback).
# State 0 = off, 1 = on, 2 = dimmed. Recent keyboard/mouse input (GetLastInputInfo) clears stale state-0 reports
# (e.g. Modern Standby or lid-closed external-monitor quirks). If this cannot start, the screen counts as on.
try {
  Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Threading; using System.Windows.Forms;
public class CCDisplay : NativeWindow {
  [DllImport("user32.dll")] static extern IntPtr RegisterPowerSettingNotification(IntPtr h, ref Guid g, int flags);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  static Guid ConsoleDisplay = new Guid("6FE69556-704A-47A0-8F24-C28D936FDA47");
  static Guid SessionDisplay = new Guid("2B84C20E-AD23-4DDF-93DB-05FFBD7EFCA5");
  public static volatile int State = 1;
  public static volatile bool Known = false;
  public static volatile int StateZeroTick = 0;
  public static volatile int SessionState = 1;
  public static volatile bool SessionKnown = false;
  public static volatile int SessionZeroTick = 0;
  [StructLayout(LayoutKind.Sequential, Pack = 4)] struct Setting { public Guid PowerSetting; public int DataLength; public int Data; }
  public static void Start() {
    var t = new Thread(() => {
      var w = new CCDisplay();
      w.CreateHandle(new CreateParams());
      RegisterPowerSettingNotification(w.Handle, ref ConsoleDisplay, 0);
      RegisterPowerSettingNotification(w.Handle, ref SessionDisplay, 0);
      Application.Run();
    });
    t.IsBackground = true; t.SetApartmentState(ApartmentState.STA); t.Start();
  }
  public static bool IsScreenOff() {
    LASTINPUTINFO li = new LASTINPUTINFO();
    li.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    if (GetLastInputInfo(ref li)) {
      int tick = Environment.TickCount;
      int inputTick = unchecked((int)li.dwTime);
      if (SessionKnown && SessionState == 0 && unchecked(inputTick - SessionZeroTick) > 1000) SessionState = 1;
      if (Known && State == 0 && unchecked(inputTick - StateZeroTick) > 1000) State = 1;
      int idleMs = unchecked(tick - inputTick);
      if (idleMs >= 0 && idleMs < 45000) return false;
    }
    if (SessionKnown) return SessionState == 0;
    return Known && State == 0;
  }
  protected override void WndProc(ref Message m) {
    if (m.Msg == 0x218 && m.WParam.ToInt64() == 0x8013) {
      var st = (Setting)Marshal.PtrToStructure(m.LParam, typeof(Setting));
      int v = st.Data & 0xFF;
      if (st.PowerSetting == ConsoleDisplay) { State = v; Known = true; if (v == 0) StateZeroTick = Environment.TickCount; }
      else if (st.PowerSetting == SessionDisplay) { SessionState = v; SessionKnown = true; if (v == 0) SessionZeroTick = Environment.TickCount; }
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
  try { if ([CCDisplay]::IsScreenOff()) { return 'off' } } catch {}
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
function Get-BrowserUrl($h, $title, [switch]$Fresh) {
  $key = "$h|$title"
  if (-not $Fresh -and $key -eq $script:UrlKey) { return $script:UrlVal }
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
  $f = @{ app = (Get-AppName $p); title = $sb.ToString(); proc = $p.ProcessName.ToLower() }
  if ($BrowserProcs -contains $f.proc) { $u = Get-BrowserUrl $h $f.title; if ($u) { $f.url = $u } }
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
      'alert' { return Invoke-TestAlert $c.arg }
      'checkin' { return Invoke-TestCheckin }
      'message' { return Invoke-CustomMessage $c.arg }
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
# Full screen, always in front, no close button: shows yesterday's summary + warm greeting, dynamic scrollable achievements, mood, school note.
# Writes the result as JSON to -Out; the agent queues it for the server. Alt+F4 does nothing; ending the process counts as a skip.
param([string]$Day, [string]$Out, [string]$Context, [string]$AvatarDir, [switch]$Test)
$ErrorActionPreference = 'Stop'
trap { try { $d = if ($Out) { Split-Path $Out } else { $PSScriptRoot }; Add-Content -Path (Join-Path $d 'agent.log') -Value "$(Get-Date -Format s) check-in window error: $_" } catch {}; exit 1 }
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
                    CornerRadius="18" Padding="14,8">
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
    <Style x:Key="Label" TargetType="TextBlock">
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Margin" Value="0,0,0,8"/>
    </Style>
  </Window.Resources>

  <Grid>
    <Grid HorizontalAlignment="Center" VerticalAlignment="Stretch">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="Auto"/>
        <ColumnDefinition Width="660"/>
      </Grid.ColumnDefinitions>
      <Image x:Name="Avatar" Grid.Column="0" Height="680" Stretch="Uniform" VerticalAlignment="Bottom" Margin="0,0,28,0"
             RenderOptions.BitmapScalingMode="HighQuality" Visibility="Collapsed"/>
      <Border Grid.Column="1" Width="660" MaxHeight="760" VerticalAlignment="Center" Margin="0,24,0,24" Background="#FAF1E2" BorderBrush="#CFC5B6"
              BorderThickness="1" CornerRadius="10">
      <Grid>
        <DockPanel x:Name="Form" LastChildFill="True">
          <Border DockPanel.Dock="Top" BorderBrush="#CFC5B6" BorderThickness="0,0,0,1" Padding="32,22">
            <StackPanel>
              <DockPanel>
                <TextBlock x:Name="Hello" Text="Hello!" FontFamily="Crimson Pro, Georgia" FontSize="28" FontWeight="Bold"/>
                <Border x:Name="TestBadge" DockPanel.Dock="Right" HorizontalAlignment="Right" VerticalAlignment="Center" Visibility="Collapsed"
                        Background="#FFDDB9" CornerRadius="10" Padding="10,3">
                  <TextBlock Text="Test preview · not saved" FontSize="11" FontWeight="SemiBold" Foreground="#2B1700"/>
                </Border>
              </DockPanel>
              <TextBlock x:Name="Greeting" Text="Take a quick moment to check in before starting your day." FontSize="14" Foreground="#5F584C" Margin="0,4,0,0" TextWrapping="Wrap"/>
            </StackPanel>
          </Border>
          <Border DockPanel.Dock="Bottom" BorderBrush="#CFC5B6" BorderThickness="0,1,0,0" Padding="32,18">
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
          <ScrollViewer VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled" Padding="32,20,32,20">
            <StackPanel>
              <Border x:Name="YestBox" Background="#F4E9D6" BorderBrush="#CFC5B6" BorderThickness="1" CornerRadius="8" Padding="16,12" Margin="0,0,0,20">
                <StackPanel>
                  <DockPanel Margin="0,0,0,8">
                    <TextBlock Text="Yesterday on this PC" FontSize="12" FontWeight="SemiBold" Foreground="#5F584C"/>
                    <TextBlock x:Name="YestTotal" DockPanel.Dock="Right" HorizontalAlignment="Right" FontSize="12" FontWeight="SemiBold" Foreground="#201B11"/>
                  </DockPanel>
                  <TextBlock x:Name="YestEmpty" Text="No computer time recorded yesterday." FontSize="13" Foreground="#5F584C" Visibility="Collapsed"/>
                  <UniformGrid x:Name="YestGrid" Columns="4">
                    <StackPanel Margin="0,0,8,0"><TextBlock Text="Short form" FontSize="11" Foreground="#5F584C"/><TextBlock x:Name="YestRot" FontSize="15" FontWeight="SemiBold" Foreground="#B4501A"/></StackPanel>
                    <StackPanel Margin="0,0,8,0"><TextBlock Text="Games" FontSize="11" Foreground="#5F584C"/><TextBlock x:Name="YestGames" FontSize="15" FontWeight="SemiBold" Foreground="#865300"/></StackPanel>
                    <StackPanel Margin="0,0,8,0"><TextBlock Text="Productivity" FontSize="11" Foreground="#5F584C"/><TextBlock x:Name="YestProd" FontSize="15" FontWeight="SemiBold" Foreground="#036D37"/></StackPanel>
                    <StackPanel><TextBlock Text="Other things" FontSize="11" Foreground="#5F584C"/><TextBlock x:Name="YestOther" FontSize="15" FontWeight="SemiBold" Foreground="#5F584C"/></StackPanel>
                  </UniformGrid>
                  <StackPanel x:Name="RotProgress" Margin="0,12,0,0" Visibility="Collapsed">
                    <TextBlock x:Name="RotScore" FontSize="14" FontWeight="SemiBold" Foreground="#201B11"/>
                    <TextBlock x:Name="RotEarned" FontSize="13" FontWeight="SemiBold" Foreground="#036D37" TextWrapping="Wrap" Visibility="Collapsed"/>
                    <TextBlock x:Name="RotGoal" FontSize="13" Foreground="#5F584C" TextWrapping="Wrap"/>
                  </StackPanel>
                  <Expander x:Name="RotMedals" Header="View all medals" FontSize="13" FontWeight="SemiBold"
                            Foreground="#201B11" Margin="0,12,0,0" Visibility="Collapsed">
                    <StackPanel Margin="0,6,0,0">
                      <StackPanel x:Name="RotMedalList"/>
                      <TextBlock x:Name="RotMedalRequirement" FontWeight="Normal" Foreground="#5F584C" TextWrapping="Wrap"/>
                    </StackPanel>
                  </Expander>
                </StackPanel>
              </Border>
              <TextBlock Style="{StaticResource Label}" Text="What did you achieve yesterday?"/>
              <WrapPanel x:Name="Chips" Margin="0,0,0,16"/>
              <TextBlock Style="{StaticResource Label}" Text="How do you feel today?"/>
              <StackPanel Orientation="Horizontal" Margin="0,0,0,20">
                <RadioButton Style="{StaticResource Mood}" x:Name="m1" Content="1" Tag="sick"/>
                <RadioButton Style="{StaticResource Mood}" x:Name="m2" Content="2" Tag="tired"/>
                <RadioButton Style="{StaticResource Mood}" x:Name="m3" Content="3" Tag="okay"/>
                <RadioButton Style="{StaticResource Mood}" x:Name="m4" Content="4" Tag="good"/>
                <RadioButton Style="{StaticResource Mood}" x:Name="m5" Content="5" Tag="great"/>
              </StackPanel>
              <TextBlock Style="{StaticResource Label}"><Run Text="How was school?"/><Run Text=" (optional)" Foreground="#5F584C" FontWeight="Normal"/></TextBlock>
              <Grid>
                <TextBox x:Name="School" Height="68" MaxLength="500" AcceptsReturn="True" TextWrapping="Wrap" VerticalScrollBarVisibility="Auto"
                         Padding="12,10" FontSize="14" Background="#FAF1E2" BorderBrush="#CFC5B6" BorderThickness="1"/>
                <TextBlock x:Name="Hint" Text="Something fun, tricky, or interesting from school&#x2026;" FontSize="14" Foreground="#989082"
                           Margin="16,11,16,0" IsHitTestVisible="False"/>
              </Grid>
            </StackPanel>
          </ScrollViewer>
        </DockPanel>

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
  </Grid>
</Window>
"@

$IconPaths = @{
  'sparkles'        = 'M 9.937 15.5 A 2 2 0 0 0 8.5 14.063 l -6.135 -1.582 a .5 .5 0 0 1 0 -.962 L 8.5 9.936 A 2 2 0 0 0 9.937 8.5 l 1.582 -6.135 a .5 .5 0 0 1 .963 0 L 14.063 8.5 A 2 2 0 0 0 15.5 9.937 l 6.135 1.581 a .5 .5 0 0 1 0 .964 L 15.5 14.063 a 2 2 0 0 0 -1.437 1.437 l -1.582 6.135 a .5 .5 0 0 1 -.963 0 z'
  'heart-handshake' = 'M 11 12 h 2 a 2 2 0 1 0 0 -4 h -3 c -.6 0 -1.1 .2 -1.4 .6 L 3 14 M 7 18 l 1.6 -1.4 c .3 -.4 .8 -.6 1.4 -.6 h 4 c 1.1 0 2.1 -.4 2.8 -1.2 l 4.6 -4.4 a 2 2 0 0 0 -2.75 -2.91 l -4.2 3.9 M 2 13 l 6 6'
  'check'           = 'M 20 6 9 17 l -5 -5'
  'book-open'       = 'M 12 7 v 14 M 3 18 a 1 1 0 0 1 -1 -1 V 4 a 1 1 0 0 1 1 -1 h 5 a 4 4 0 0 1 4 4 4 4 0 0 1 4 -4 h 5 a 1 1 0 0 1 1 1 v 13 a 1 1 0 0 1 -1 1 h -6 a 3 3 0 0 0 -3 3 3 3 0 0 0 -3 -3 z'
  'dumbbell'        = 'M 14.4 14.4 9.6 9.6 M 18.657 21.485 a 2 2 0 1 1 -2.829 -2.828 l -1.767 1.768 a 2 2 0 1 1 -2.829 -2.829 l 6.364 -6.364 a 2 2 0 1 1 2.829 2.829 l -1.768 1.767 a 2 2 0 1 1 2.828 2.829 z M 21.5 21.5 l -1.4 -1.4 M 3.9 3.9 2.5 2.5 M 6.404 12.768 a 2 2 0 1 1 -2.829 -2.829 l 1.768 -1.767 a 2 2 0 1 1 -2.828 -2.829 l 2.828 -2.828 a 2 2 0 1 1 2.829 2.828 l 1.767 -1.768 a 2 2 0 1 1 2.829 2.829 z'
  'star'            = 'M 12 2 l 3.09 6.26 L 22 9.27 l -5 4.87 1.18 6.88 L 12 17.77 l -6.18 3.25 L 7 14.14 2 9.27 l 6.91 -1.01 z'
  'music'           = 'M 9 18 V 5 l 12 -2 v 13 M 6 18 a 3 3 0 1 0 3 0 M 18 16 a 3 3 0 1 0 3 0'
  'palette'         = 'M 12 2 a 10 10 0 0 0 0 20 a 2 2 0 0 0 2 -2 c 0 -.5 -.2 -1 -.5 -1.3 c -.3 -.3 -.5 -.8 -.5 -1.3 a 2 2 0 0 1 2 -2 h 2 a 5 5 0 0 0 5 -5 c 0 -4.4 -4.5 -8 -10 -8 z'
  'code'            = 'M 16 18 l 6 -6 -6 -6 M 8 6 l -6 6 6 6'
  'bike'            = 'M 5.5 17.5 a 3.5 3.5 0 1 0 0 -7 3.5 3.5 0 0 0 0 7 z M 18.5 17.5 a 3.5 3.5 0 1 0 0 -7 3.5 3.5 0 0 0 0 7 z M 15 6 h 2 l 2 8 M 5.5 14 L 10 9 h 4 l -2 5 H 5.5'
}

function Format-Mins([int]$m) {
  if ($m -lt 60) { return "${m}m" }
  $h = [math]::Floor($m / 60); $r = $m % 60
  if ($r -gt 0) { return "${h}h ${r}m" }
  return "${h}h"
}

$w = [Windows.Markup.XamlReader]::Parse($xaml)
$get = { param($n) $w.FindName($n) }
$name = ''
try { $name = "$(([adsi]"WinNT://$env:USERDOMAIN/$env:USERNAME,user").FullName)".Trim() } catch {}
if (-not $name) { $name = "$env:USERNAME" }
$name = ($name -split '\s+')[0]
if ($name) { (& $get 'Hello').Text = "Hello, $name!" }
if ($Test) { (& $get 'TestBadge').Visibility = 'Visible' }

$avatarEl = & $get 'Avatar'
function Set-Avatar([string]$pose) {
  if (-not $AvatarDir -or -not $pose) { return }
  $fp = Join-Path $AvatarDir "$pose.png"
  if (-not (Test-Path $fp)) { return }
  try {
    $bi = New-Object Windows.Media.Imaging.BitmapImage
    $bi.BeginInit()
    $bi.UriSource = New-Object Uri($fp)
    $bi.CacheOption = [Windows.Media.Imaging.BitmapCacheOption]::OnLoad
    $bi.EndInit()
    $bi.Freeze()
    $avatarEl.Source = $bi
    $avatarEl.Visibility = 'Visible'
  } catch {}
}

$ctx = $null
if ($Context -and (Test-Path $Context)) {
  try { $ctx = Get-Content $Context -Raw -Encoding UTF8 | ConvertFrom-Json } catch {}
}

# Yesterday's report + warm greeting (daily check-in opens with hand-waist pose).
$yest = if ($ctx -and $ctx.yesterday) { $ctx.yesterday } else { $null }
if ($yest -and "$($yest.greeting)".Trim()) {
  (& $get 'Greeting').Text = "$($yest.greeting)".Trim()
}
if ($yest -and [int]$yest.total_min -gt 0) {
  $yt = [int]$yest.total_min; $yr = [int]$yest.rot_min; $yg = [int]$yest.games_min; $yp = [int]$yest.prod_min; $yo = [int]$yest.other_min
  (& $get 'YestTotal').Text = "Total: $(Format-Mins $yt)"
  (& $get 'YestRot').Text = Format-Mins $yr
  (& $get 'YestGames').Text = Format-Mins $yg
  (& $get 'YestProd').Text = Format-Mins $yp
  (& $get 'YestOther').Text = Format-Mins $yo
} else {
  (& $get 'YestTotal').Text = ''
  (& $get 'YestGrid').Visibility = 'Collapsed'
  (& $get 'YestEmpty').Visibility = 'Visible'
}
$progress = if ($Day -and $yest -and $yest.day -eq (Get-Date $Day).AddDays(-1).ToString('yyyy-MM-dd')) { $yest.rot_progress }
if ($progress) {
  (& $get 'RotScore').Text = "Rot points: $($progress.score) / 100"
  if ($progress.earned) {
    (& $get 'RotEarned').Text = "Earned: $($progress.earned -join ' · ')"
    (& $get 'RotEarned').Visibility = 'Visible'
  }
  (& $get 'RotGoal').Text = "$($progress.goal) Try swapping a short-form break for something you want to learn."
  (& $get 'RotProgress').Visibility = 'Visible'
}
if ($yest -and $yest.rot_medals.items) {
  $medalList = & $get 'RotMedalList'
  foreach ($medal in $yest.rot_medals.items) {
    $row = New-Object Windows.Controls.TextBlock
    $row.Text = "$($medal.label): $($medal.description)"
    if ($progress -and $progress.earned -contains $medal.label) { $row.Text += ' Earned yesterday.' }
    $row.FontWeight = 'Normal'
    $row.TextWrapping = 'Wrap'
    $row.Margin = New-Object Windows.Thickness(0, 0, 0, 8)
    [void]$medalList.Children.Add($row)
  }
  (& $get 'RotMedalRequirement').Text = "$($yest.rot_medals.requirement)"
  (& $get 'RotMedals').Visibility = 'Visible'
}
Set-Avatar 'hand-waist'

# Dynamic achievement chips (defaults if offline/missing).
$defaultItems = @(
  @{ key = 'learned'; label = 'Learned something new'; icon = 'sparkles' },
  @{ key = 'helped'; label = 'Helped parents'; icon = 'heart-handshake' },
  @{ key = 'chore'; label = 'Did a chore'; icon = 'check' },
  @{ key = 'homework'; label = 'Finished homework'; icon = 'book-open' },
  @{ key = 'practised'; label = 'Practised a skill'; icon = 'dumbbell' }
)
$achList = if ($ctx -and $ctx.achievements) { @($ctx.achievements | Where-Object { $_ }) } else { @() }
if (-not $achList.Count) { $achList = $defaultItems }
$chipPanel = & $get 'Chips'
$chipStyle = $w.Resources['Chip']
$chipObjs = @()
foreach ($it in $achList) {
  $k = "$($it.key)".Trim(); $lbl = "$($it.label)".Trim(); $ic = "$($it.icon)".Trim()
  if (-not $k -or -not $lbl) { continue }
  $btn = New-Object Windows.Controls.Primitives.ToggleButton
  $btn.Style = $chipStyle
  $btn.Tag = $k
  $sp = New-Object Windows.Controls.StackPanel
  $sp.Orientation = 'Horizontal'
  $vb = New-Object Windows.Controls.Viewbox; $vb.Width = 16; $vb.Height = 16; $vb.Margin = New-Object Windows.Thickness(0, 0, 8, 0)
  $cv = New-Object Windows.Controls.Canvas; $cv.Width = 24; $cv.Height = 24
  $path = New-Object Windows.Shapes.Path
  $dStr = if ($IconPaths.ContainsKey($ic)) { $IconPaths[$ic] } else { $IconPaths['check'] }
  $path.Data = [Windows.Media.Geometry]::Parse($dStr)
  $path.StrokeThickness = 1.75; $path.StrokeStartLineCap = 'Round'; $path.StrokeEndLineCap = 'Round'; $path.StrokeLineJoin = 'Round'
  $bind = New-Object Windows.Data.Binding('Foreground'); $bind.Source = $btn
  [void]$path.SetBinding([Windows.Shapes.Path]::StrokeProperty, $bind)
  [void]$cv.Children.Add($path); $vb.Child = $cv; [void]$sp.Children.Add($vb)
  $tb = New-Object Windows.Controls.TextBlock; $tb.Text = $lbl; $tb.VerticalAlignment = 'Center'
  [void]$sp.Children.Add($tb)
  $btn.Content = $sp
  [void]$chipPanel.Children.Add($btn)
  $chipObjs += @{ key = $k; label = $lbl; btn = $btn }
}

$moods = 1..5 | ForEach-Object { & $get "m$_" }
$submit = & $get 'Submit'; $need = & $get 'Need'; $school = & $get 'School'; $hint = & $get 'Hint'

$script:Allowed = $false
function Save-Result($obj) {
  if ($Test -or -not $Out) { return }
  $obj.day = $Day
  $obj.ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  [IO.File]::WriteAllText($Out, ($obj | ConvertTo-Json -Depth 4 -Compress), (New-Object Text.UTF8Encoding $false))
}
$update = {
  $ok = @($chipObjs | Where-Object { $_.btn.IsChecked }).Count -gt 0 -and @($moods | Where-Object { $_.IsChecked }).Count -gt 0
  $submit.IsEnabled = $ok
  $need.Visibility = if ($ok) { 'Collapsed' } else { 'Visible' }
}
$moodPoseMap = @{ m1 = 'cry'; m2 = 'sad'; m3 = 'neutral'; m4 = 'ok'; m5 = 'great' }
foreach ($c in $chipObjs) { $c.btn.Add_Checked($update); $c.btn.Add_Unchecked($update) }
foreach ($m in $moods) {
  $m.Add_Checked($update)
  $m.Add_Checked({ param($s, $e) if ($moodPoseMap.ContainsKey($s.Name)) { Set-Avatar $moodPoseMap[$s.Name] } })
}
$school.Add_TextChanged({ $hint.Visibility = if ($school.Text) { 'Collapsed' } else { 'Visible' } })

(& $get 'Skip').Add_Click({
  Save-Result @{ status = 'skipped' }
  $script:Allowed = $true; $w.Close()
})
$submit.Add_Click({
  $mood = 0; for ($i = 0; $i -lt 5; $i++) { if ($moods[$i].IsChecked) { $mood = $i + 1 } }
  $selKeys = @(); $selLabels = @{}
  foreach ($c in $chipObjs) { if ($c.btn.IsChecked) { $selKeys += $c.key; $selLabels[$c.key] = $c.label } }
  Save-Result @{ status = 'done'; chips = $selKeys; chip_labels = $selLabels; mood = $mood; school = $school.Text.Trim() }
  Set-Avatar 'ok'
  (& $get 'Form').Visibility = 'Collapsed'; (& $get 'Done').Visibility = 'Visible'
  $script:Timer = New-Object Windows.Threading.DispatcherTimer
  $script:Timer.Interval = [TimeSpan]::FromSeconds(1.5)
  $script:Timer.Add_Tick({ $script:Timer.Stop(); $script:Allowed = $true; $w.Close() })
  $script:Timer.Start()
})

# No closing except by Skip or Submit (Alt+F4 included); stay in front when something else takes the focus.
$w.Add_Closing({ param($s, $e) if (-not $script:Allowed) { $e.Cancel = $true } })
$w.Add_Deactivated({ if (-not $script:Allowed) { [void]$w.Dispatcher.BeginInvoke([Windows.Threading.DispatcherPriority]::ApplicationIdle, [Action]{ $w.Topmost = $true; [void]$w.Activate() }) } })
$sizeAvatar = {
  if ($w.ActualHeight -gt 200) {
    $avatarEl.Height = [math]::Round([math]::Min(780, [math]::Max(520, $w.ActualHeight * 0.80)))
  }
}
$w.Add_SizeChanged($sizeAvatar)
$w.Add_ContentRendered({ & $sizeAvatar; [void]$w.Activate(); if ($chipObjs.Count -gt 0) { [void]$chipObjs[0].btn.Focus() } })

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
$CheckinContextFile = Join-Path $Dir 'checkin-context.json'
$CheckinOnFile = Join-Path $Dir 'checkin-on.txt'      # the owner's setting, kept for when the server cannot be reached
$CheckinDoneFile = Join-Path $Dir 'checkin-done.txt'  # the day the check-in was last answered
$CheckinQueueFile = Join-Path $Dir 'checkin-queue.json'
$CheckinResultFile = Join-Path $Dir 'checkin-result.json'
try { [IO.File]::WriteAllText($CheckinFile, $CheckinWindow, (New-Object Text.UTF8Encoding $true)) } catch { Write-Log "check-in window: $_" }
$script:CheckinOn = (Test-Path $CheckinOnFile) -and ("$(Get-Content $CheckinOnFile -Raw -ErrorAction SilentlyContinue)".Trim() -eq '1')
# A login asks; a restart after a self-update does not (the old agent sets CC_AGENT_RESTART for the new one).
$script:CheckinWanted = -not $env:CC_AGENT_RESTART
$script:CheckinProc = $null
$script:TestCheckinProc = $null
$script:PrevScreen = $null; $script:ScreenNow = $null
$script:CheckinQueue = @()
# (ConvertFrom-Json in PowerShell 5 hands a JSON array over as one object: the ForEach-Object unrolls it.)
try { if (Test-Path $CheckinQueueFile) { $script:CheckinQueue = @(Get-Content $CheckinQueueFile -Raw | ConvertFrom-Json | ForEach-Object { $_ }) } } catch { Write-Log "check-in queue: $_" }

function Get-CheckinDay { (Get-Date).AddHours(-5).ToString('yyyy-MM-dd') }
function Save-CheckinQueue {
  try { [IO.File]::WriteAllText($CheckinQueueFile, (ConvertTo-Json @($script:CheckinQueue) -Depth 5 -Compress), (New-Object Text.UTF8Encoding $false)) } catch { Write-Log "check-in queue: $_" }
}
function Save-CheckinContext($ach, $yest) {
  try {
    $aList = if ($ach) { @($ach | Where-Object { $_ }) } else { @() }
    $obj = @{ achievements = $aList; yesterday = $yest }
    [IO.File]::WriteAllText($CheckinContextFile, (ConvertTo-Json $obj -Depth 5 -Compress), (New-Object Text.UTF8Encoding $false))
  } catch { Write-Log "check-in context: $_" }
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
    Sync-Avatars
    $script:CheckinProc = Start-Process -PassThru -WindowStyle Hidden -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
      -ArgumentList @('-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', "`"$CheckinFile`"", '-Day', $day, '-Out', "`"$CheckinResultFile`"", '-Context', "`"$CheckinContextFile`"", '-AvatarDir', "`"$AvatarDir`"")
    Write-Log "check-in window opened for $day"
  } catch { Write-Log "check-in window: $_" }
}
function Invoke-TestCheckin {
  if ($script:CheckinProc -and -not $script:CheckinProc.HasExited) { return @{ ok = $false; message = 'Check-in window is already open' } }
  if ($script:TestCheckinProc -and -not $script:TestCheckinProc.HasExited) { return @{ ok = $false; message = 'Test check-in window is already open' } }
  $day = Get-CheckinDay
  try {
    Sync-Avatars
    $script:TestCheckinProc = Start-Process -PassThru -WindowStyle Hidden -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
      -ArgumentList @('-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', "`"$CheckinFile`"", '-Day', $day, '-Context', "`"$CheckinContextFile`"", '-AvatarDir', "`"$AvatarDir`"", '-Test')
    Write-Log "test check-in window opened for $day"
    return @{ ok = $true; message = 'Opened' }
  } catch { return @{ ok = $false; message = "Could not open check-in: $_" } }
}

# ---- loud sound detector (local microphone peak in each 100 ms frame).
try {
  Add-Type -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;

public class CCVoiceEvent {
  public long Ts;
  public double PeakDb;
  public int DurationMs;
}

public static class CCVoiceDetector {
  [StructLayout(LayoutKind.Sequential, Pack = 2)]
  struct WAVEFORMATEX {
    public ushort wFormatTag;
    public ushort nChannels;
    public uint nSamplesPerSec;
    public uint nAvgBytesPerSec;
    public ushort nBlockAlign;
    public ushort wBitsPerSample;
    public ushort cbSize;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct WAVEHDR {
    public IntPtr lpData;
    public uint dwBufferLength;
    public uint dwBytesRecorded;
    public IntPtr dwUser;
    public uint dwFlags;
    public uint dwLoops;
    public IntPtr lpNext;
    public IntPtr reserved;
  }

  [StructLayout(LayoutKind.Sequential, Pack = 1, CharSet = CharSet.Unicode)]
  struct WAVEINCAPSW {
    public ushort wMid;
    public ushort wPid;
    public uint vDriverVersion;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
    public string szPname;
    public uint dwFormats;
    public ushort wChannels;
    public ushort wReserved1;
  }

  [DllImport("winmm.dll")] static extern uint waveInGetNumDevs();
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern uint waveInGetDevCapsW(UIntPtr uDeviceID, ref WAVEINCAPSW pwic, uint cbwic);
  [DllImport("winmm.dll")] static extern uint waveInOpen(out IntPtr phwi, uint uDeviceID, ref WAVEFORMATEX lpFormat, IntPtr dwCallback, IntPtr dwInstance, uint fdwOpen);
  [DllImport("winmm.dll")] static extern uint waveInPrepareHeader(IntPtr hwi, IntPtr pwh, uint cbwh);
  [DllImport("winmm.dll")] static extern uint waveInUnprepareHeader(IntPtr hwi, IntPtr pwh, uint cbwh);
  [DllImport("winmm.dll")] static extern uint waveInAddBuffer(IntPtr hwi, IntPtr pwh, uint cbwh);
  [DllImport("winmm.dll")] static extern uint waveInStart(IntPtr hwi);
  [DllImport("winmm.dll")] static extern uint waveInStop(IntPtr hwi);
  [DllImport("winmm.dll")] static extern uint waveInReset(IntPtr hwi);
  [DllImport("winmm.dll")] static extern uint waveInClose(IntPtr hwi);

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, uint dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
  }
  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    // The methods before GetMasterVolumeLevelScalar keep the Windows SDK vtable order.
    [PreserveSig] int RegisterControlChangeNotify(IntPtr callback);
    [PreserveSig] int UnregisterControlChangeNotify(IntPtr callback);
    [PreserveSig] int GetChannelCount(out uint count);
    [PreserveSig] int SetMasterVolumeLevel(float level, IntPtr context);
    [PreserveSig] int SetMasterVolumeLevelScalar(float level, IntPtr context);
    [PreserveSig] int GetMasterVolumeLevel(out float level);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
  }

  static readonly object _lock = new object();
  static volatile bool _running = false;
  static volatile bool _stop = false;
  static Thread _thread = null;
  static AutoResetEvent _evt = null;
  static readonly ConcurrentQueue<CCVoiceEvent> _events = new ConcurrentQueue<CCVoiceEvent>();

  public static volatile string State = "off";
  public static volatile string MicName = "";
  public static volatile string LastError = "";
  public static volatile int MinimumLoudFrames = 4;
  public static volatile int LoudThresholdDb = -18;
  static int _alertPending;

  const uint CALLBACK_EVENT = 0x00050000;
  const uint WHDR_DONE = 0x00000001;
  const int SAMPLE_RATE = 16000;
  const int FrameMs = 100;
  const int CHUNK_SAMPLES = SAMPLE_RATE * FrameMs / 1000;
  const int NUM_BUFS = 3;
  const int AllowedQuietFrames = 2;
  const int AlertCooldownSeconds = 10;

  sealed class LoudFrameWindow {
    bool[] _frames = new bool[0];
    int _next;
    int _hits;

    public int Push(bool hit, int required) {
      if (_frames.Length != required + AllowedQuietFrames) {
        _frames = new bool[required + AllowedQuietFrames];
        _next = 0;
        _hits = 0;
      }
      if (_frames[_next]) _hits--;
      if (hit) _hits++;
      _frames[_next] = hit;
      _next = (_next + 1) % _frames.Length;
      return _hits;
    }

    public void Clear() {
      Array.Clear(_frames, 0, _frames.Length);
      _hits = 0;
    }
  }

  public struct DebugStatus {
    readonly int _hits, _required;
    readonly bool _inBurst;
    readonly long _cooldownUntil;

    public DebugStatus(int hits, int required, bool inBurst, long cooldownUntil) {
      _hits = hits; _required = required; _inBurst = inBurst; _cooldownUntil = cooldownUntil;
    }

    public string Text(long now) {
      if (_inBurst) return "Loud burst detected";
      if (_cooldownUntil > now) return string.Format("Cooldown {0}s", _cooldownUntil - now);
      return string.Format("{0}/{1} loud in latest {2}", _hits, _required, _required + AllowedQuietFrames);
    }
  }

  public static double MicrophoneFrameDb(short[] samples, int count) {
    int low = samples[0], high = samples[0], sum = 0;
    for (int i = 0; i < count; i++) {
      int value = samples[i];
      low = Math.Min(low, value); high = Math.Max(high, value); sum += value;
    }
    double mean = (double)sum / count;
    double peak = Math.Max(high - mean, mean - low) / 32768.0;
    return 20.0 * Math.Log10(Math.Max(1e-5, Math.Min(1.0, peak)));
  }

  public static bool TakeLoudAlert() { return Interlocked.Exchange(ref _alertPending, 0) != 0; }

  static int PickDevice(out string micName) {
    micName = "";
    uint n = waveInGetNumDevs();
    int capsSize = Marshal.SizeOf(typeof(WAVEINCAPSW));
    int fallback = -1;
    string fallbackName = "";
    for (uint i = 0; i < n; i++) {
      WAVEINCAPSW caps = new WAVEINCAPSW();
      if (waveInGetDevCapsW((UIntPtr)i, ref caps, (uint)capsSize) != 0) continue;
      string name = (caps.szPname ?? "").Trim();
      if (Regex.IsMatch(name, @"Hands-Free|HFP|AG Audio|Stereo Mix|What U Hear|Wave Out|Line In|VB-Audio|CABLE Output|Voicemeeter", RegexOptions.IgnoreCase)) continue;
      if (Regex.IsMatch(name, @"Array|Internal|Realtek|Webcam|Mic", RegexOptions.IgnoreCase)) {
        micName = name;
        return (int)i;
      }
      if (fallback < 0) { fallback = (int)i; fallbackName = name; }
    }
    micName = fallbackName;
    return fallback;
  }

  static T OpenRenderInterface<T>() where T : class {
    IMMDeviceEnumerator en = null;
    IMMDevice dev = null;
    try {
      Type t = Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"));
      if (t == null) return null;
      en = (IMMDeviceEnumerator)Activator.CreateInstance(t);
      if (en.GetDefaultAudioEndpoint(0, 1, out dev) != 0 || dev == null) return null; // eRender, eMultimedia
      Guid iid = typeof(T).GUID;
      object activated;
      return dev.Activate(ref iid, 23, IntPtr.Zero, out activated) == 0 ? activated as T : null; // CLSCTX_ALL
    } catch {
      return null;
    } finally {
      if (dev != null) Marshal.ReleaseComObject(dev);
      if (en != null) Marshal.ReleaseComObject(en);
    }
  }

  public static int OutputVolumePercent() {
    var endpoint = OpenRenderInterface<IAudioEndpointVolume>();
    if (endpoint == null) return -1;
    try {
      float level;
      if (endpoint.GetMasterVolumeLevelScalar(out level) != 0 || float.IsNaN(level) || level < 0f || level > 1f) return -1;
      return (int)Math.Round(level * 100f, MidpointRounding.AwayFromZero);
    } catch {
      return -1;
    } finally {
      Marshal.ReleaseComObject(endpoint);
    }
  }

  public static void Start() {
    lock (_lock) {
      if (_running) return;
      string mic;
      int devId = PickDevice(out mic);
      MicName = mic;
      if (devId < 0) { State = "no-mic"; return; }
      LastError = "";
      Interlocked.Exchange(ref _alertPending, 0);
      _stop = false;
      _running = true;
      if (_evt != null) _evt.Close();
      _evt = new AutoResetEvent(false);
      _thread = new Thread(() => RunLoop(devId));
      _thread.IsBackground = true;
      _thread.SetApartmentState(ApartmentState.MTA);
      _thread.Start();
    }
  }

  public static void Stop(string nextState) {
    Interlocked.Exchange(ref _alertPending, 0);
    Thread th = null;
    AutoResetEvent ev = null;
    lock (_lock) {
      if (!_running) {
        State = nextState;
        return;
      }
      _stop = true;
      th = _thread;
      ev = _evt;
      if (ev != null) ev.Set();
    }
    if (th != null) {
      try { th.Join(2000); } catch {}
    }
    Interlocked.Exchange(ref _alertPending, 0);
    lock (_lock) {
      _running = false;
      _thread = null;
      if (_evt != null) { try { _evt.Close(); } catch {} _evt = null; }
      State = nextState;
    }
  }

  // The last 10 seconds of peak levels for the debug window on this PC (CCVoiceScope). In memory only:
  // never written to disk and never sent.
  public const int FRAMES = 100;
  static readonly double[] _frameDb = new double[FRAMES];
  static readonly bool[] _frameHit = new bool[FRAMES];
  static int _frameIdx = 0;
  static double _noiseDb = -50.0;
  static DebugStatus _debugStatus;
  static void Record(double db, bool hit, double noiseDb, DebugStatus status) {
    lock (_frameDb) {
      _frameDb[_frameIdx % FRAMES] = db; _frameHit[_frameIdx % FRAMES] = hit; _frameIdx++;
      _noiseDb = noiseDb;
      _debugStatus = status;
    }
  }
  /** Copies the frames oldest first (-90 where none yet) and returns how many are real. */
  public static int Frames(double[] db, bool[] hit, out double noiseDb, out DebugStatus status) {
    lock (_frameDb) {
      int n = Math.Min(_frameIdx, FRAMES);
      for (int k = 0; k < FRAMES; k++) {
        int age = FRAMES - k;              // 100 = oldest, 1 = newest
        if (age > n) { db[k] = -90.0; hit[k] = false; continue; }
        int j = (_frameIdx - age) % FRAMES;
        db[k] = _frameDb[j]; hit[k] = _frameHit[j];
      }
      noiseDb = _noiseDb;
      status = _debugStatus;
      return n;
    }
  }
  public static void ClearFrames() { lock (_frameDb) { _frameIdx = 0; } }

  public static CCVoiceEvent[] DrainEvents() {
    var list = new System.Collections.Generic.List<CCVoiceEvent>();
    CCVoiceEvent ev;
    while (_events.TryDequeue(out ev)) list.Add(ev);
    return list.ToArray();
  }

  static void RunLoop(int devId) {
    IntPtr hwi = IntPtr.Zero;
    GCHandle[] pcmPins = new GCHandle[NUM_BUFS];
    GCHandle[] hdrPins = new GCHandle[NUM_BUFS];
    short[][] bufs = new short[NUM_BUFS][];
    bool[] prepared = new bool[NUM_BUFS];
    int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));
    var window = new LoudFrameWindow();
    bool inBurst = false;
    long burstStartTs = 0;
    double burstPeakDb = -100.0;
    int burstFrames = 0;
    int quietFrames = 0;
    long cooldownUntil = 0;
    double noiseDb = -50.0;

    try {
      var fmt = new WAVEFORMATEX();
      fmt.wFormatTag = 1;
      fmt.nChannels = 1;
      fmt.nSamplesPerSec = SAMPLE_RATE;
      fmt.wBitsPerSample = 16;
      fmt.nBlockAlign = 2;
      fmt.nAvgBytesPerSec = SAMPLE_RATE * 2;

      uint rc = waveInOpen(out hwi, (uint)devId, ref fmt, _evt.SafeWaitHandle.DangerousGetHandle(), IntPtr.Zero, CALLBACK_EVENT);
      if (rc != 0 || hwi == IntPtr.Zero) {
        LastError = "waveInOpen=" + rc;
        State = "error";
        return;
      }
      for (int i = 0; i < NUM_BUFS; i++) {
        bufs[i] = new short[CHUNK_SAMPLES];
        pcmPins[i] = GCHandle.Alloc(bufs[i], GCHandleType.Pinned);
        var header = new WAVEHDR();
        header.lpData = pcmPins[i].AddrOfPinnedObject();
        header.dwBufferLength = CHUNK_SAMPLES * 2;
        hdrPins[i] = GCHandle.Alloc(header, GCHandleType.Pinned);
        if (waveInPrepareHeader(hwi, hdrPins[i].AddrOfPinnedObject(), (uint)hdrSize) == 0) {
          prepared[i] = true;
          waveInAddBuffer(hwi, hdrPins[i].AddrOfPinnedObject(), (uint)hdrSize);
        }
      }
      if (waveInStart(hwi) != 0) {
        LastError = "waveInStart failed";
        State = "error";
        return;
      }
      State = "listening";

      while (!_stop) {
        _evt.WaitOne(500);
        if (_stop) break;
        for (int i = 0; i < NUM_BUFS; i++) {
          if (!prepared[i]) continue;
          WAVEHDR cur = (WAVEHDR)Marshal.PtrToStructure(hdrPins[i].AddrOfPinnedObject(), typeof(WAVEHDR));
          if ((cur.dwFlags & WHDR_DONE) == 0) continue;
          int count = Math.Min((int)(cur.dwBytesRecorded / 2), CHUNK_SAMPLES);
          if (count <= 0) {
            if (!_stop) waveInAddBuffer(hwi, hdrPins[i].AddrOfPinnedObject(), (uint)hdrSize);
            continue;
          }

          double db = MicrophoneFrameDb(bufs[i], count);
          bool hit = db >= LoudThresholdDb;
          if (!hit) noiseDb = 0.96 * noiseDb + 0.04 * Math.Max(-70.0, db);
          int required = Math.Max(1, Math.Min(FRAMES, MinimumLoudFrames));
          int hits = window.Push(hit, required);
          long nowSec = DateTimeOffset.UtcNow.ToUnixTimeSeconds();

          if (!inBurst) {
            if (nowSec >= cooldownUntil && hits >= required) {
              inBurst = true;
              burstStartTs = nowSec;
              burstPeakDb = db;
              burstFrames = hits;
              quietFrames = 0;
              Interlocked.Exchange(ref _alertPending, 1);
            }
          } else {
            burstPeakDb = Math.Max(burstPeakDb, db);
            if (hit) { burstFrames++; quietFrames = 0; }
            else { quietFrames++; }
            if (quietFrames >= 3 || burstFrames >= 150) {
              _events.Enqueue(new CCVoiceEvent { Ts = burstStartTs, PeakDb = Math.Round(burstPeakDb, 1), DurationMs = burstFrames * FrameMs });
              cooldownUntil = nowSec + AlertCooldownSeconds;
              inBurst = false;
              window.Clear();
            }
          }
          Record(db, hit, noiseDb, new DebugStatus(hits, required, inBurst, cooldownUntil));
          if (!_stop) waveInAddBuffer(hwi, hdrPins[i].AddrOfPinnedObject(), (uint)hdrSize);
        }
      }
    } catch (Exception ex) {
      LastError = ex.Message;
      State = "error";
    } finally {
      if (inBurst) {
        _events.Enqueue(new CCVoiceEvent { Ts = burstStartTs, PeakDb = Math.Round(burstPeakDb, 1), DurationMs = burstFrames * FrameMs });
      }
      if (hwi != IntPtr.Zero) {
        try { waveInStop(hwi); } catch {}
        try { waveInReset(hwi); } catch {}
        for (int i = 0; i < NUM_BUFS; i++) {
          if (prepared[i] && hdrPins[i].IsAllocated) {
            try { waveInUnprepareHeader(hwi, hdrPins[i].AddrOfPinnedObject(), (uint)hdrSize); } catch {}
          }
        }
        try { waveInClose(hwi); } catch {}
      }
      for (int i = 0; i < NUM_BUFS; i++) {
        if (hdrPins[i].IsAllocated) hdrPins[i].Free();
        if (pcmPins[i].IsAllocated) pcmPins[i].Free();
      }
      _running = false;
    }
  }
}

// The mic debug window: a small always-on-top window on this PC with the last 10 seconds of microphone peak levels, read from
// CCVoiceDetector's memory 10 times a second. Opened and closed by the Debug switch on the Limits page.
public static class CCVoiceScope {
  static readonly object _lock = new object();
  static volatile Thread _thread = null;
  public static volatile bool VisibleRequested = false;
  public static volatile bool UserClosed = false;   // closed by hand: stays closed until Debug is switched off and on
  public static bool IsOpen { get { return _thread != null; } }
  public static int AlertOffset { get { return IsOpen ? ScopeForm.AlertOffset : 0; } }
  public static void SetVisible(bool visible) {
    lock (_lock) {
      VisibleRequested = visible;
      if (!visible || _thread != null || UserClosed) return;
      _thread = new Thread(() => {
        try {
          using (var f = new ScopeForm()) {
            if (VisibleRequested) System.Windows.Forms.Application.Run(f);
          }
        } catch {}
        finally { lock (_lock) { _thread = null; } }
      });
      _thread.IsBackground = true;
      _thread.SetApartmentState(ApartmentState.STA);
      _thread.Start();
    }
  }
}

class ScopeForm : System.Windows.Forms.Form {
  [DllImport("user32.dll")]
  static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y, int width, int height, uint flags);

  const uint SWP_NOSIZE = 0x0001, SWP_NOACTIVATE = 0x0010;
  const int WaveRefreshMs = 100, LayerRefreshMs = 500, ScreenMargin = 16;
  const int CornerRadius = 12, PanelHeight = 140, AlertGap = 8;
  internal const int AlertOffset = PanelHeight + ScreenMargin + AlertGap;
  readonly double[] _db = new double[CCVoiceDetector.FRAMES];
  readonly bool[] _hit = new bool[CCVoiceDetector.FRAMES];
  readonly System.Windows.Forms.Timer _timer = new System.Windows.Forms.Timer();
  int _waveTicks;
  protected override bool ShowWithoutActivation { get { return true; } }

  public ScopeForm() {
    Text = "cc mic debug";
    FormBorderStyle = System.Windows.Forms.FormBorderStyle.None;
    TopMost = true; ShowInTaskbar = false; DoubleBuffered = true;
    ClientSize = new System.Drawing.Size(420, PanelHeight);
    StartPosition = System.Windows.Forms.FormStartPosition.Manual;
    Location = OverlayLocation();
    BackColor = System.Drawing.Color.FromArgb(250, 241, 226);
    _timer.Interval = WaveRefreshMs;
    _timer.Tick += (s, e) => {
      if (!CCVoiceScope.VisibleRequested) { Tag = "code"; Close(); return; }
      Invalidate();
      if (++_waveTicks < LayerRefreshMs / WaveRefreshMs) return;
      _waveTicks = 0;
      var location = OverlayLocation();
      // HWND_TOP raises this topmost window above other topmost desktop windows.
      SetWindowPos(Handle, IntPtr.Zero, location.X, location.Y, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE);
    };
    _timer.Start();
    KeyDown += (s, e) => { if (e.KeyCode == System.Windows.Forms.Keys.Escape) Close(); };
    FormClosing += (s, e) => { if ((Tag as string) != "code") CCVoiceScope.UserClosed = true; _timer.Stop(); };
  }
  System.Drawing.Point OverlayLocation() {
    var area = System.Windows.Forms.Screen.PrimaryScreen.WorkingArea;
    return new System.Drawing.Point(area.Right - Width - ScreenMargin, area.Bottom - Height - ScreenMargin);
  }
  protected override void OnResize(EventArgs e) {
    base.OnResize(e);
    int diameter = Math.Min(2 * CornerRadius, Math.Min(Width, Height));
    if (diameter <= 0) return;
    using (var shape = new System.Drawing.Drawing2D.GraphicsPath()) {
      shape.AddArc(0, 0, diameter, diameter, 180, 90);
      shape.AddArc(Width - diameter, 0, diameter, diameter, 270, 90);
      shape.AddArc(Width - diameter, Height - diameter, diameter, diameter, 0, 90);
      shape.AddArc(0, Height - diameter, diameter, diameter, 90, 90);
      shape.CloseFigure();
      Region = new System.Drawing.Region(shape);
    }
  }
  const double LO = -70.0, HI = 0.0;
  float WaveAmplitude(double db, float available) {
    return (float)Math.Max(0.0, Math.Min(1.0, (db - LO) / (HI - LO))) * available;
  }
  static void DrawMirroredGuide(System.Drawing.Graphics g, System.Drawing.Pen pen, int width, float middle, float offset) {
    g.DrawLine(pen, 0, middle - offset, width, middle - offset);
    if (offset > 0f) g.DrawLine(pen, 0, middle + offset, width, middle + offset);
  }
  protected override void OnPaint(System.Windows.Forms.PaintEventArgs e) {
    var g = e.Graphics;
    g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
    double noise;
    CCVoiceDetector.DebugStatus status;
    int n = CCVoiceDetector.Frames(_db, _hit, out noise, out status);
    int min = CCVoiceDetector.LoudThresholdDb;
    int top = 26, w = ClientSize.Width, h = ClientSize.Height - top;
    float pitch = (float)w / CCVoiceDetector.FRAMES;
    float stroke = Math.Max(1f, pitch * 0.55f);
    float middle = top + h / 2f;
    float available = Math.Max(0f, (h - stroke) / 2f);
    using (var line = new System.Drawing.Pen(System.Drawing.Color.FromArgb(207, 197, 182))) {
      DrawMirroredGuide(g, line, w, middle, WaveAmplitude(noise, available));
    }
    using (var dash = new System.Drawing.Pen(System.Drawing.Color.FromArgb(175, 47, 37))) {
      dash.DashStyle = System.Drawing.Drawing2D.DashStyle.Dash;
      DrawMirroredGuide(g, dash, w, middle, WaveAmplitude(min, available));
    }
    using (var gray = new System.Drawing.Pen(System.Drawing.Color.FromArgb(152, 144, 130), stroke))
    using (var red = new System.Drawing.Pen(System.Drawing.Color.FromArgb(175, 47, 37), stroke)) {
      gray.StartCap = gray.EndCap = red.StartCap = red.EndCap = System.Drawing.Drawing2D.LineCap.Round;
      for (int k = CCVoiceDetector.FRAMES - n; k < CCVoiceDetector.FRAMES; k++) {
        float x = (k + 0.5f) * pitch;
        float amplitude = Math.Max(1f, WaveAmplitude(_db[k], available));
        g.DrawLine(_hit[k] ? red : gray, x, middle - amplitude, x, middle + amplitude);
      }
    }
    double now = n > 0 ? _db[CCVoiceDetector.FRAMES - 1] : -90.0;
    string head = CCVoiceDetector.State != "listening" ? "Detector " + CCVoiceDetector.State
      : string.Format("{0:0} dBFS   limit {1}   {2}", now, min, n > 0 ? status.Text(DateTimeOffset.UtcNow.ToUnixTimeSeconds()) : "Waiting for frames");
    using (var font = new System.Drawing.Font("Segoe UI", 9f))
    using (var ink = new System.Drawing.SolidBrush(System.Drawing.Color.FromArgb(32, 27, 17)))
      g.DrawString(head, font, ink, 8, 5);
  }
}
"@ -ReferencedAssemblies System.Windows.Forms, System.Drawing
  $script:VoiceCapable = $true
} catch {
  $script:VoiceCapable = $false
  Write-Log "voice detector compile: $_"
}

$VoiceOnFile = Join-Path $Dir 'voice-on.txt'
$VoiceQueueFile = Join-Path $Dir 'voice-queue.json'
$script:VoiceDebug = $false; $script:VoiceDebugAt = ''
$script:VoiceOn = (Test-Path $VoiceOnFile) -and ("$(Get-Content $VoiceOnFile -Raw -ErrorAction SilentlyContinue)".Trim() -eq '1')
$script:VoiceQueue = @()
try { if (Test-Path $VoiceQueueFile) { $script:VoiceQueue = @(Get-Content $VoiceQueueFile -Raw | ConvertFrom-Json | ForEach-Object { $_ }) } } catch { Write-Log "voice queue: $_" }
$script:VoiceRetryAt = [datetime]::MinValue

function Save-VoiceQueue {
  try { [IO.File]::WriteAllText($VoiceQueueFile, (ConvertTo-Json @($script:VoiceQueue) -Depth 4 -Compress), (New-Object Text.UTF8Encoding $false)) } catch { Write-Log "voice queue: $_" }
}
function Set-VoiceOn($on) {
  if ([bool]$on -eq $script:VoiceOn) { return }
  $script:VoiceOn = [bool]$on
  try { Set-Content -Path $VoiceOnFile -Value $(if ($on) { '1' } else { '0' }) } catch {}
  Write-Log "voice detector $(if ($on) { 'on' } else { 'off' })"
}
# The mic debug window on this PC (Limits page, Debug): opens while Debug and the detector are on. Its wave lives in memory only.
function Set-VoiceDebug($on, $at) {
  if (-not $script:VoiceCapable) { return }
  # Debug picked again on the Limits page (a new time): a window closed by hand opens again.
  if (-not $on -or ($at -and "$at" -ne "$script:VoiceDebugAt")) { [CCVoiceScope]::UserClosed = $false }
  if (-not $on -and $script:VoiceDebug) { [CCVoiceDetector]::ClearFrames() }
  if ($at) { $script:VoiceDebugAt = "$at" }
  $script:VoiceDebug = [bool]$on
}
function Step-Voice($rep) {
  if (-not $script:VoiceCapable) { return }
  [CCVoiceScope]::SetVisible($script:VoiceOn -and $script:VoiceDebug)
  $scr = if ($rep) { $rep.screen } else { $script:ScreenNow }
  if (-not $script:VoiceOn) {
    if ([CCVoiceDetector]::State -ne 'off') { [CCVoiceDetector]::Stop('off') }
    return
  }
  [CCVoiceDetector]::MinimumLoudFrames = [int]$script:Limits.scream_frames.limit
  [CCVoiceDetector]::LoudThresholdDb = [int]$script:Limits.scream_db.limit
  if ($scr) {
    if ([CCVoiceDetector]::State -ne 'paused') { [CCVoiceDetector]::Stop('paused') }
    return
  }
  $st = [CCVoiceDetector]::State
  if ($st -eq 'off' -or $st -eq 'paused' -or (($st -eq 'no-mic' -or $st -eq 'error') -and (Get-Date) -ge $script:VoiceRetryAt)) {
    $script:VoiceRetryAt = (Get-Date).AddMinutes(2)
    [CCVoiceDetector]::Start()
  }
  $evs = @([CCVoiceDetector]::DrainEvents())
  if ($evs.Count) {
    $app = if ($rep -and $rep.focus) { "$($rep.focus.app)" } else { '' }
    $detail = if ($rep -and $rep.focus) { "$($rep.focus.title)" } else { '' }
    foreach ($e in $evs) {
      $script:VoiceQueue = @(@($script:VoiceQueue) + @([pscustomobject]@{
        ts = [long]$e.Ts; peak_db = [double]$e.PeakDb; duration_ms = [int]$e.DurationMs; app = $app; detail = $detail
      }) | Select-Object -Last 50)
      Write-Log "loud sound: $($e.PeakDb) dBFS for $($e.DurationMs)ms ($app)"
    }
    Save-VoiceQueue
  }
}

# ---- avatar sprites cached locally so alert popups and morning check-in work offline
$AvatarDir = Join-Path $Dir 'avatars'
$AvatarVer = 'v3'
$AvatarNames = 'neutral', 'ok', 'great', 'hand-waist', 'prevent', 'sad', 'cry', 'dont-know'
function Sync-Avatars {
  try {
    $server = "$(@($Cfg.servers)[0])"
    if ($server -notmatch '^https://') { return }
    if (-not (Test-Path $AvatarDir)) { New-Item -ItemType Directory -Force -Path $AvatarDir | Out-Null }
    $verFile = Join-Path $AvatarDir '.ver'
    $fresh = ("$(Get-Content $verFile -Raw -ErrorAction SilentlyContinue)".Trim() -ne $AvatarVer)
    $allOk = $true
    foreach ($n in $AvatarNames) {
      $fp = Join-Path $AvatarDir "$n.png"
      if (-not $fresh -and (Test-Path $fp) -and (Get-Item $fp).Length -gt 1024) { continue }
      try { Invoke-WebRequest -UseBasicParsing "$server/avatars/$n.png" -OutFile $fp -TimeoutSec 10 } catch { $allOk = $false }
    }
    if ($allOk -and $fresh) { Set-Content -Path $verFile -Value $AvatarVer -ErrorAction SilentlyContinue }
  } catch { Write-Log "avatars: $_" }
}
Sync-Avatars

# ---- non-intrusive transparent WPF toast popup with avatar (never steals focus, auto-closes after ~10 seconds)
$NotifyWindow = @'
param([string]$Data)
$ErrorActionPreference = 'SilentlyContinue'
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Data)) | ConvertFrom-Json
$Title = "$($p.title)"; $Body = "$($p.body)"
$Tone = if ($p.tone) { "$($p.tone)" } else { 'warn' }
$Pose = if ($p.pose) { "$($p.pose)" } else { 'hand-waist' }
$AvatarDir = "$($p.avatar_dir)"
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class CCToastWin {
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int idx, int val);
}
"@

$accentHex = if ($Tone -eq 'lock' -or $Tone -eq 'limit') { '#AF2F25' } elseif ($Tone -eq 'ok') { '#036D37' } else { '#C88117' }
$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        ResizeMode="NoResize" Topmost="True" ShowInTaskbar="False" ShowActivated="False"
        Width="460" Height="168" FontFamily="Commissioner, Segoe UI" Cursor="Hand">
  <Grid>
    <Grid.ColumnDefinitions>
      <ColumnDefinition x:Name="AvatarCol" Width="126"/>
      <ColumnDefinition Width="*"/>
    </Grid.ColumnDefinitions>
    <Image x:Name="Avatar" Grid.Column="0" Height="164" Stretch="Uniform" VerticalAlignment="Bottom"
           HorizontalAlignment="Right" Margin="0,0,-8,0" RenderOptions.BitmapScalingMode="HighQuality"/>
    <Border Grid.Column="1" VerticalAlignment="Bottom" Margin="0,0,4,8" Background="#FAF1E2"
            BorderBrush="#CFC5B6" BorderThickness="1" CornerRadius="12">
      <Border.Effect>
        <DropShadowEffect Color="#201B11" BlurRadius="14" ShadowDepth="3" Opacity="0.18"/>
      </Border.Effect>
      <DockPanel>
        <Border x:Name="Stripe" DockPanel.Dock="Left" Width="6" Background="$accentHex" CornerRadius="11,0,0,11"/>
        <StackPanel Margin="14,12,14,12">
          <TextBlock x:Name="TitleText" FontFamily="Crimson Pro, Georgia" FontSize="17" FontWeight="Bold"
                     Foreground="#201B11" TextTrimming="CharacterEllipsis"/>
          <TextBlock x:Name="BodyText" FontSize="12.5" Foreground="#5F584C" TextWrapping="Wrap" Margin="0,4,0,0"/>
        </StackPanel>
      </DockPanel>
    </Border>
  </Grid>
</Window>
"@

$w = [Windows.Markup.XamlReader]::Parse($xaml)
$w.FindName('TitleText').Text = $Title
$w.FindName('BodyText').Text = $Body
$imgPath = if ($AvatarDir) { Join-Path $AvatarDir "$Pose.png" } else { '' }
if ($imgPath -and (Test-Path $imgPath)) {
  try {
    $bi = New-Object Windows.Media.Imaging.BitmapImage
    $bi.BeginInit()
    $bi.UriSource = New-Object Uri($imgPath)
    $bi.CacheOption = [Windows.Media.Imaging.BitmapCacheOption]::OnLoad
    $bi.EndInit()
    $bi.Freeze()
    $w.FindName('Avatar').Source = $bi
  } catch { $w.FindName('AvatarCol').Width = [Windows.GridLength]::new(0) }
} else {
  $w.FindName('AvatarCol').Width = [Windows.GridLength]::new(0)
}

$w.Add_SourceInitialized({
  $h = (New-Object Windows.Interop.WindowInteropHelper($w)).Handle
  $ex = [CCToastWin]::GetWindowLong($h, -20)
  [void][CCToastWin]::SetWindowLong($h, -20, ($ex -bor 0x08000000 -bor 0x00000080 -bor 0x00000008))
  $src = [Windows.PresentationSource]::FromVisual($w)
  $sx = if ($src -and $src.CompositionTarget) { $src.CompositionTarget.TransformFromDevice.M11 } else { 1.0 }
  $sy = if ($src -and $src.CompositionTarget) { $src.CompositionTarget.TransformFromDevice.M22 } else { 1.0 }
  $wa = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  $w.Left = ($wa.Right * $sx) - $w.Width - 14
  $w.Top = [math]::Max($wa.Top * $sy, (($wa.Bottom - [int]$p.bottom_offset) * $sy) - $w.Height)
})
$w.Add_MouseLeftButtonUp({ $w.Close() })
$tmr = New-Object Windows.Threading.DispatcherTimer
$tmr.Interval = [TimeSpan]::FromSeconds(10)
$tmr.Add_Tick({ $tmr.Stop(); $w.Close() })
$tmr.Start()
[void]$w.ShowDialog()
'@
$NotifyFile = Join-Path $Dir 'notify.ps1'
try { [IO.File]::WriteAllText($NotifyFile, $NotifyWindow, (New-Object Text.UTF8Encoding $true)) } catch { Write-Log "notify window: $_" }

function Show-Popup([string]$title, [string]$body, [string]$tone = 'warn', [string]$pose = 'prevent', [int]$bottomOffset = 0) {
  try {
    $json = (@{ title = $title; body = $body; tone = $tone; pose = $pose; avatar_dir = $AvatarDir; bottom_offset = $bottomOffset } | ConvertTo-Json -Compress)
    $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
    Start-Process -WindowStyle Hidden -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
      -ArgumentList @('-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', "`"$NotifyFile`"", '-Data', $b64)
  } catch { Write-Log "popup error: $_" }
}

function Step-AudioAlerts($settings, $state) {
  $limit = [int]$settings.VolumeLimit
  if ($limit -eq 0) { $state.WarnedLimit = 0 }
  $loud = $settings.LoudEnabled -and [CCVoiceDetector]::TakeLoudAlert()
  if (($limit -le 0 -and -not $loud) -or (Get-ScreenState)) { return }
  $offset = [CCVoiceScope]::AlertOffset
  if ($loud) {
    Show-Popup 'Loud sound detected' 'Please keep the room quieter.' -bottomOffset $offset
  }
  if ($limit -le 0) { return }
  $volume = [CCVoiceDetector]::OutputVolumePercent()
  if ($volume -ge 0 -and $volume -le $limit) {
    $state.WarnedLimit = 0
  } elseif ($volume -gt $limit -and $state.WarnedLimit -ne $limit) {
    $state.WarnedLimit = $limit
    Show-Popup 'Audio level above limit' "Windows volume is ${volume}%. Please lower it to ${limit}% or less." -bottomOffset $offset
  }
}

function Invoke-TestAlert([string]$kind) {
  Sync-Avatars
  switch ($kind) {
    '5m'     { Show-Popup 'Test · 5 minutes left' 'Short form: 5 minutes left for today (resets at 05:00).' 'warn' 'prevent' }
    '1m'     { Show-Popup 'Test · 1 minute left' 'Short form: 1 minute left for today (resets at 05:00).' 'warn' 'prevent' }
    'limit'  { Show-Popup 'Test · Limit reached' 'Short form: daily limit reached for today.' 'limit' 'prevent' }
    'locked' { Show-Popup 'Test · Short form locked' 'Short form is locked until 05:00. (Test only: no tab closed.)' 'lock' 'prevent' }
    default  { return @{ ok = $false; message = "Unknown alert kind $kind" } }
  }
  return @{ ok = $true; message = 'Shown' }
}

function Invoke-CustomMessage([string]$raw) {
  try {
    $m = $raw | ConvertFrom-Json
    $title = if ("$($m.title)".Trim()) { "$($m.title)".Trim() } else { 'Message' }
    $body = "$($m.body)".Trim()
    if (-not $body) { return @{ ok = $false; message = 'Empty message' } }
    $pose = if ($AvatarNames -contains "$($m.pose)") { "$($m.pose)" } else { 'neutral' }
    $tone = if ('ok', 'warn', 'limit' -contains "$($m.tone)") { "$($m.tone)" } else { 'ok' }
    Sync-Avatars
    Show-Popup $title $body $tone $pose
    return @{ ok = $true; message = 'Shown' }
  } catch { return @{ ok = $false; message = "Invalid message: $_" } }
}

# ---- limits & short-form lock (works offline; day resets at 05:00 like morning check-in)
$LimitsCfgFile = Join-Path $Dir 'limits-cfg.json'
$LimitsStateFile = Join-Path $Dir 'limits-state.json'
$script:Limits = @{
  rot      = @{ limit = 60; lock = $false }
  focus    = @{ limit = 5;  lock = $false }
  bedtime  = @{ limit = 20; lock = $false }
  negative = @{ limit = 1;  lock = $false }
  games    = @{ limit = 90; lock = $false }
  audio    = @{ limit = 0;  lock = $false }
  scream_frames = @{ limit = 4; lock = $false }
  scream_db = @{ limit = -18; lock = $false }
}
try {
  if (Test-Path $LimitsCfgFile) {
    $lc = Get-Content $LimitsCfgFile -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($k in @($script:Limits.Keys)) {
      if ($lc.$k) { $script:Limits[$k] = @{ limit = [int]$lc.$k.limit; lock = ($k -eq 'rot' -and $lc.$k.lock -eq $true) } }
    }
  }
} catch { Write-Log "limits cfg: $_" }

function Save-LimitsConfig($raw) {
  if (-not $raw) { return }
  foreach ($k in @($script:Limits.Keys)) {
    if ($raw.$k) { $script:Limits[$k] = @{ limit = [int]$raw.$k.limit; lock = ($k -eq 'rot' -and $raw.$k.lock -eq $true) } }
  }
  try { [IO.File]::WriteAllText($LimitsCfgFile, (ConvertTo-Json $script:Limits -Depth 4 -Compress), (New-Object Text.UTF8Encoding $false)) } catch {}
}

function New-LimitsState([string]$day) {
  return @{
    day = $day; rot_secs = 0; games_secs = 0; bedtime_secs = 0; neg_searches = 0; total_secs = 0
    stretches = @(); cur_key = ''; cur_start = [long]0; cur_seen = [long]0
    last_neg_q = ''; last_neg_ts = [long]0; warned = @{}
  }
}
$script:LimState = New-LimitsState (Get-CheckinDay)
try {
  if (Test-Path $LimitsStateFile) {
    $ls = Get-Content $LimitsStateFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ("$($ls.day)" -eq (Get-CheckinDay)) {
      $wMap = @{}
      if ($ls.warned) { foreach ($p in $ls.warned.PSObject.Properties) { $wMap[$p.Name] = [int]$p.Value } }
      $script:LimState = @{
        day = "$($ls.day)"; rot_secs = [int]$ls.rot_secs; games_secs = [int]$ls.games_secs
        bedtime_secs = [int]$ls.bedtime_secs; neg_searches = [int]$ls.neg_searches; total_secs = [int]$ls.total_secs
        stretches = @($ls.stretches | Where-Object { $null -ne $_ } | ForEach-Object { [int]$_ })
        cur_key = "$($ls.cur_key)"; cur_start = [long]$ls.cur_start; cur_seen = [long]$ls.cur_seen
        last_neg_q = "$($ls.last_neg_q)"; last_neg_ts = [long]$ls.last_neg_ts; warned = $wMap
      }
    }
  }
} catch { Write-Log "limits state: $_" }

function Save-LimitsState {
  try { [IO.File]::WriteAllText($LimitsStateFile, (ConvertTo-Json $script:LimState -Depth 4 -Compress), (New-Object Text.UTF8Encoding $false)) } catch {}
}

# Classification helpers (kept in step with web/rules.js).
$GameAppsRe = 'roblox|steam|epic games|minecraft|valorant|genshin|honkai|zenless|fortnite|league of legends|riot client|battle\.net|osu!?|pubg|counter-strike|cs2|dota|among us|stumble guys|rocket league|apex|overwatch|gta|grand theft|terraria|stardew|hoyoplay|xbox|game ?bar|bluestacks|mobile legends|free fire|clash'
$GameHostsRe = '(^|\.)(roblox\.com|poki\.com|crazygames\.com|miniclip\.com|itch\.io|chess\.com|lichess\.org|y8\.com|friv\.com|krunker\.io|slither\.io|agar\.io|steampowered\.com|epicgames\.com)$'
$NegSearchRe = '\b(skibidi|rizz|sigma|gyatt|fanum|mewing|mogg?(ing|ed)?|ohio|brain ?rot|tralalero|tralala|bombardiro|crocodilo|tung tung|sahur|ballerina cappuccina|chimpanzini|lirili|aura farming|delulu|npc|sus|grimace shake|porn\w*|sex|sexy|nude\w*|naked|nsfw|hentai|xxx|onlyfans|boobs?|r34|rule ?34|bokep|ngentot|telanjang|bugil|mesum|fuck\w*|shit\w*|bitch\w*|dick|pussy|asshole|bastard|kontol|memek|bangsat|goblok|tolol|judi|slot ?gacor|gacor|togel|casino|betting|suicide|kill myself|self ?harm|bunuh diri)\b'

function Parse-UrlParts([string]$raw) {
  $v = "$raw".Trim()
  if (-not $v -or $v -match '\s') { return $null }
  try {
    $u = New-Object Uri($(if ($v -match '^[a-z][a-z0-9+.-]*://') { $v } else { "https://$v" }))
    $h = ($u.Host.ToLower() -replace '^(www|m|web)\.', '')
    return @{ host = $h; path = $u.AbsolutePath.ToLower() }
  } catch { return $null }
}

# Address-based short-form check only (no title words, no TikTok desktop app).
function Test-ShortFormUrl([string]$url) {
  $p = Parse-UrlParts $url
  if (-not $p) { return $false }
  if ($p.host -match '(^|\.)(tiktok\.com|likee\.video|kwai\.com)$') { return $true }
  if ($p.host -match '(^|\.)youtube\.com$' -and $p.path -match '^/shorts(/|$)') { return $true }
  if ($p.host -match '(^|\.)instagram\.com$' -and $p.path -match '^/reels?(/|$)') { return $true }
  if ($p.host -match '(^|\.)(facebook\.com|fb\.com)$' -and $p.path -match '^/reels?(/|$)') { return $true }
  return $false
}

function Test-GameActivity([string]$app, [string]$url, [bool]$hasRoblox) {
  if ($hasRoblox) { return $true }
  if ($app -match $GameAppsRe) { return $true }
  $p = Parse-UrlParts $url
  if ($p -and $p.host -match $GameHostsRe) { return $true }
  return $false
}

function Get-NegativeSearch([string]$title, [string]$url) {
  $p = Parse-UrlParts $url
  if (-not $p) { return '' }
  $clean = ("$title" -replace '\s-\s(Google Chrome|Microsoft.{0,2}Edge|Brave|Opera|Vivaldi)$', '' -replace '\s[-—]\sMozilla Firefox$', '' -replace '\sand \d+ more pages?(\s-\s(Personal|Work|Profile \d+))?$', '' -replace '\s-\s(Personal|Work|Profile \d+)$', '' -replace '^\(\d+\+?\)\s*', '').Trim()
  $q = ''
  if ($p.host -match '(^|\.)google\.[a-z.]+$' -and $p.path -eq '/search' -and $clean -match '^(.+) - (?:Google Search|Penelusuran Google)$') { $q = $Matches[1].Trim() }
  elseif ($p.host -match '(^|\.)youtube\.com$' -and $p.path -eq '/results' -and $clean -match '^(.+) - YouTube$') { $q = $Matches[1].Trim() }
  elseif ($p.host -match '(^|\.)bing\.com$' -and $p.path -eq '/search' -and $clean -match '^(.+) - (?:Search|Bing|Telusuri)$') { $q = $Matches[1].Trim() }
  elseif ($p.host -match '(^|\.)duckduckgo\.com$' -and $p.path -eq '/' -and $clean -match '^(.+) at DuckDuckGo$') { $q = $Matches[1].Trim() }
  elseif ($p.host -match '(^|\.)tokopedia\.com$' -and $p.path -eq '/search' -and $clean -match '^Jual (.+) \| Tokopedia$') { $q = $Matches[1].Trim() }
  if (-not $q -or $q -match '^\d{1,2}(:\d{2}){1,2}$') { return '' }
  if ($q -match $NegSearchRe) { return $q }
  return ''
}

function Get-FocusMedian($stretches, [int]$curDur) {
  $all = @($stretches | Where-Object { $_ -gt 0 })
  if ($curDur -gt 0) { $all += $curDur }
  if (-not $all.Count) { return 0 }
  $sorted = @($all | Sort-Object)
  $sum = 0; foreach ($x in $sorted) { $sum += $x }
  $half = $sum / 2.0; $acc = 0
  foreach ($x in $sorted) { $acc += $x; if ($acc -ge $half) { return $x } }
  return $sorted[-1]
}

function Send-LimitOnce([string]$key, [int]$limVal, [string]$title, [string]$body, [string]$tone, [string]$pose = 'prevent') {
  if ($script:LimState.warned.ContainsKey($key) -and [int]$script:LimState.warned[$key] -eq $limVal) { return }
  $script:LimState.warned[$key] = $limVal
  Save-LimitsState
  Show-Popup $title $body $tone $pose
  Write-Log "limit alert ${key} (limit=${limVal}): ${title}"
}

function Test-CurrentShortFormTab {
  try {
    $h = [CCWin]::GetForegroundWindow()
    if ($h -eq [IntPtr]::Zero) { return @{ isShort = $false } }
    $procId = 0; [void][CCWin]::GetWindowThreadProcessId($h, [ref]$procId)
    $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if (-not $p -or ($BrowserProcs -notcontains $p.ProcessName.ToLower())) { return @{ isShort = $false } }
    $sb = New-Object System.Text.StringBuilder 512
    [void][CCWin]::GetWindowText($h, $sb, 512)
    $u = Get-BrowserUrl $h $sb.ToString() -Fresh
    return @{ isShort = (Test-ShortFormUrl "$u"); hwnd = $h; url = "$u"; proc = $p.ProcessName.ToLower() }
  } catch { return @{ isShort = $false } }
}

$script:LastLockNoticeAt = [datetime]::MinValue
$script:CloseStreak = 0; $script:CloseStreakAt = [datetime]::MinValue
function Is-ShortFormLockedNow {
  $lim = [int]$script:Limits.rot.limit
  return ($lim -gt 0 -and $script:Limits.rot.lock -eq $true -and $script:LimState.rot_secs -ge ($lim * 60) -and -not $script:ScreenNow)
}
function Invoke-ShortFormLockCheck {
  if (-not (Is-ShortFormLockedNow)) { $script:CloseStreak = 0; return }
  if (Get-ScreenState) { return }
  $chk = Test-CurrentShortFormTab
  if (-not $chk.isShort) { $script:CloseStreak = 0; return }
  if (((Get-Date) - $script:CloseStreakAt).TotalSeconds -gt 10) { $script:CloseStreak = 0 }
  if ($script:CloseStreak -ge 3) { return }   # guard against a runaway close loop
  # Re-check window handle and fresh URL right before sending Ctrl+W.
  $re = Test-CurrentShortFormTab
  if (-not $re.isShort -or $re.hwnd -ne $chk.hwnd) { return }
  [CCWin]::SendCtrlW()
  $script:CloseStreak++; $script:CloseStreakAt = Get-Date
  Write-Log "short-form lock closed tab ($($re.proc): $($re.url))"
  if (((Get-Date) - $script:LastLockNoticeAt).TotalSeconds -ge 30) {
    $script:LastLockNoticeAt = Get-Date
    Show-Popup 'Short form locked' 'Daily short-form limit reached. Locked until 05:00.' 'lock' 'prevent'
  }
  Start-Sleep -Milliseconds 250
}

$script:LastTickTs = [long]0
function Update-Limits($rep, [long]$ts) {
  $day = Get-CheckinDay
  if ($script:LimState.day -ne $day) {
    $script:LimState = New-LimitsState $day
    Save-LimitsState
  }
  $dt = if ($script:LastTickTs -gt 0 -and ($ts - $script:LastTickTs) -gt 0 -and ($ts - $script:LastTickTs) -le 120) { [int]($ts - $script:LastTickTs) } else { 10 }
  $script:LastTickTs = $ts
  if (-not $rep -or $rep.screen -or -not $rep.focus -or -not $rep.focus.app) { return }

  $f = $rep.focus
  $app = "$($f.app)"; $title = "$($f.title)"; $url = "$($f.url)"; $proc = "$($f.proc)"
  $hasRbx = [bool]($rep.roblox -and $rep.roblox.place_id)
  $isBrowser = $BrowserProcs -contains $proc
  $isShort = $isBrowser -and (Test-ShortFormUrl $url)
  $isGame = (-not $isShort) -and (Test-GameActivity $app $url $hasRbx)
  $hour = (Get-Date).Hour
  $isBedtime = ($hour -ge 23 -or $hour -lt 5)

  $script:LimState.total_secs += $dt
  if ($isShort) { $script:LimState.rot_secs += $dt }
  if ($isGame) { $script:LimState.games_secs += $dt }
  if ($isBedtime) { $script:LimState.bedtime_secs += $dt }

  # Track stretches for focus span (same 120s stretch rule as backlog).
  $sKey = "$app|$title|$url|$(if ($hasRbx) { $rep.roblox.place_id } else { '' })"
  if ($script:LimState.cur_key -ceq $sKey -and ($ts - [long]$script:LimState.cur_seen) -le 120) {
    $script:LimState.cur_seen = $ts
  } else {
    if ($script:LimState.cur_key -and $script:LimState.cur_start -gt 0) {
      $dur = [math]::Max(10, [int]([long]$script:LimState.cur_seen - [long]$script:LimState.cur_start))
      $script:LimState.stretches = @(@($script:LimState.stretches) + @($dur) | Select-Object -Last 2000)
    }
    $script:LimState.cur_key = $sKey; $script:LimState.cur_start = $ts; $script:LimState.cur_seen = $ts
  }

  # 1. Short form warnings (only while a short-form tab is in front) & lock.
  $rotLim = [int]$script:Limits.rot.limit
  if ($rotLim -gt 0 -and $isShort) {
    $rotBudget = $rotLim * 60
    $rem = $rotBudget - $script:LimState.rot_secs
    if ($rem -le 300 -and $rem -gt 60 -and $rotBudget -gt 300) {
      Send-LimitOnce 'rot:5m' $rotLim 'Short form · 5 minutes left' '5 minutes of short-form time left for today (resets at 05:00).' 'warn' 'prevent'
    } elseif ($rem -le 60 -and $rem -gt 0 -and $rotBudget -gt 60) {
      Send-LimitOnce 'rot:1m' $rotLim 'Short form · 1 minute left' '1 minute of short-form time left for today (resets at 05:00).' 'warn' 'prevent'
    } elseif ($rem -le 0) {
      if ($script:Limits.rot.lock -eq $true) {
        Invoke-ShortFormLockCheck
      } else {
        Send-LimitOnce 'rot:limit' $rotLim 'Short form · Limit reached' 'Daily short-form limit reached (resets at 05:00).' 'limit' 'prevent'
      }
    }
  }

  # 2. Games alerts (alerts only, while a game is in front).
  $gameLim = [int]$script:Limits.games.limit
  if ($gameLim -gt 0 -and $isGame) {
    $gBudget = $gameLim * 60
    $rem = $gBudget - $script:LimState.games_secs
    if ($rem -le 300 -and $rem -gt 60 -and $gBudget -gt 300) {
      Send-LimitOnce 'games:5m' $gameLim 'Games · 5 minutes left' '5 minutes of gaming time left for today (resets at 05:00).' 'warn' 'prevent'
    } elseif ($rem -le 60 -and $rem -gt 0 -and $gBudget -gt 60) {
      Send-LimitOnce 'games:1m' $gameLim 'Games · 1 minute left' '1 minute of gaming time left for today (resets at 05:00).' 'warn' 'prevent'
    } elseif ($rem -le 0) {
      Send-LimitOnce 'games:limit' $gameLim 'Games · Limit reached' 'Daily gaming limit reached for today.' 'limit' 'prevent'
    }
  }

  # 3. After bedtime alerts (23:00-05:00, alerts only).
  $bedLim = [int]$script:Limits.bedtime.limit
  if ($bedLim -gt 0 -and $isBedtime) {
    $bBudget = $bedLim * 60
    $rem = $bBudget - $script:LimState.bedtime_secs
    if ($rem -le 300 -and $rem -gt 60 -and $bBudget -gt 300) {
      Send-LimitOnce 'bedtime:5m' $bedLim 'After bedtime · 5 minutes left' '5 minutes left past bedtime (23:00–05:00).' 'warn' 'prevent'
    } elseif ($rem -le 60 -and $rem -gt 0 -and $bBudget -gt 60) {
      Send-LimitOnce 'bedtime:1m' $bedLim 'After bedtime · 1 minute left' '1 minute left past bedtime — time to wrap up.' 'warn' 'prevent'
    } elseif ($rem -le 0) {
      Send-LimitOnce 'bedtime:limit' $bedLim 'After bedtime · Limit reached' 'After-bedtime screen limit reached.' 'limit' 'prevent'
    }
  }

  # 4. Negative searches (alerts only).
  $negLim = [int]$script:Limits.negative.limit
  if ($negLim -gt 0 -and $isBrowser -and $url) {
    $negQ = Get-NegativeSearch $title $url
    if ($negQ -and (-not ($script:LimState.last_neg_q.ToLower() -eq $negQ.ToLower() -and ($ts - [long]$script:LimState.last_neg_ts) -lt 120))) {
      $script:LimState.last_neg_q = $negQ; $script:LimState.last_neg_ts = $ts
      $script:LimState.neg_searches++
      if ($negLim -gt 1 -and $script:LimState.neg_searches -eq ($negLim - 1)) {
        Send-LimitOnce 'negative:1left' $negLim 'Negative searches · 1 left' '1 flagged search left before today''s limit.' 'warn' 'prevent'
      } elseif ($script:LimState.neg_searches -ge $negLim) {
        Send-LimitOnce 'negative:limit' $negLim 'Negative searches · Limit reached' 'Daily flagged-search limit reached.' 'limit' 'prevent'
      }
    }
  }

  # 5. Tab hopping / focus span (alerts only, checked once at least 15m of screen time today).
  $focLim = [int]$script:Limits.focus.limit
  if ($focLim -gt 0 -and $script:LimState.total_secs -ge 900) {
    $curDur = [math]::Max(10, [int]($ts - [long]$script:LimState.cur_start))
    $med = Get-FocusMedian $script:LimState.stretches $curDur
    if ($med -gt 0 -and $med -lt ($focLim * 60)) {
      Send-LimitOnce 'focus:limit' $focLim 'Tab hopping · Focus span low' "Average focus span dropped under ${focLim} minutes today. Try staying on one thing longer." 'warn' 'prevent'
    }
  }

  Save-LimitsState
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
  if ($script:VoiceCapable) {
    $r.voice = @{ on = $script:VoiceOn; state = [CCVoiceDetector]::State; mic = [CCVoiceDetector]::MicName }
    $r.voice.debug = [CCVoiceScope]::IsOpen
  } elseif ($script:VoiceOn) {
    $r.voice = @{ on = $true; state = 'error'; mic = '' }
  }
  return $r
}

Write-Log "agent started (wsl: $script:HasWsl)"
# Run the two audio popup checks independently of reports and network requests.
$audioAlertSettings = [hashtable]::Synchronized(@{
  VolumeLimit = [int]$script:Limits.audio.limit
  LoudEnabled = $script:VoiceOn
})
$audioAlertState = @{ WarnedLimit = 0 }
$audioAlertPollMs = 1000
$audioAlertStop = [Threading.ManualResetEvent]::new($false)
$audioAlertWorker = $null; $audioAlertTask = $null
$audioAlertLoop = {
  param($settings, $state, $periodMs, $stop, $functions, $MySession, $AvatarDir, $NotifyFile, $Log)
  foreach ($entry in $functions.GetEnumerator()) {
    Set-Item -Path "Function:\$($entry.Key)" -Value ([scriptblock]::Create($entry.Value))
  }
  $clock = [Diagnostics.Stopwatch]::StartNew()
  while (-not $stop.WaitOne(0)) {
    try { Step-AudioAlerts $settings $state } catch { Write-Log "audio alert: $_" }
    if ($stop.WaitOne([int]($periodMs - ($clock.ElapsedMilliseconds % $periodMs)))) { break }
  }
}
if ($script:VoiceCapable) {
  try {
    $alertFunctions = @{}
    foreach ($name in 'Show-Popup', 'Get-ScreenState', 'Write-Log', 'Step-AudioAlerts') {
      $alertFunctions[$name] = (Get-Command $name -CommandType Function).Definition
    }
    $audioAlertWorker = [powershell]::Create()
    [void]$audioAlertWorker.AddScript($audioAlertLoop.ToString())
    foreach ($value in @($audioAlertSettings, $audioAlertState, $audioAlertPollMs, $audioAlertStop, $alertFunctions,
        $MySession, $AvatarDir, $NotifyFile, $Log)) {
      [void]$audioAlertWorker.AddArgument($value)
    }
    $audioAlertTask = $audioAlertWorker.BeginInvoke()
  } catch { Write-Log "start audio alerts: $_" }
}
$script:Results = @()
$interval = 10; $FullEvery = 60
$script:LastFull = [datetime]::MinValue; $script:LastLive = $null; $script:LastSyncAt = [datetime]::MinValue
while ($true) {
  $audioAlertFallback = $script:VoiceCapable -and (-not $audioAlertTask -or $audioAlertTask.IsCompleted)
  if ($audioAlertFallback) {
    try { Step-AudioAlerts $audioAlertSettings $audioAlertState } catch { Write-Log "audio alert: $_" }
  }
  $doSync = (((Get-Date) - $script:LastSyncAt).TotalSeconds -ge ($interval - 0.5)) -or (@($script:Results).Count -gt 0)
  if ($doSync) {
    $script:LastSyncAt = Get-Date
    try {
      # Up to 5 rounds back to back while commands keep coming; otherwise one sync per interval.
      for ($round = 0; $round -lt 5; $round++) {
        $msg = @{ v = 2; id = $Cfg.id; results = @($script:Results) }
        $sentCheckins = @($script:CheckinQueue)
        if ($sentCheckins.Count) { $msg.checkins = $sentCheckins }
        $rep = $null
        try { $rep = New-Report } catch { Write-Log "report error: $_" }
        $ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        if ($rep -and $round -eq 0) {
          try { Add-Backlog $rep $ts } catch { Write-Log "backlog: $_" }
          try { Update-Limits $rep $ts } catch { Write-Log "limits: $_" }
          try { Step-Voice $rep } catch { Write-Log "voice: $_" }
        }
        $sentVoice = @($script:VoiceQueue)
        if ($sentVoice.Count) { $msg.voice_events = $sentVoice }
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
        if ($res.limits) {
          Save-LimitsConfig $res.limits
          $audioAlertSettings.VolumeLimit = [int]$script:Limits.audio.limit
        }
        if ($null -ne $res.voice_detect) {
          Set-VoiceOn ($res.voice_detect -eq $true)
          $audioAlertSettings.LoudEnabled = $script:VoiceOn
        }
        if ($null -ne $res.voice_debug) { Set-VoiceDebug ($res.voice_debug -eq $true) $res.voice_debug_at }
        if ($null -ne $res.voice_detect -or $null -ne $res.voice_debug) { try { Step-Voice $rep } catch { Write-Log "voice: $_" } }
        if ($res.achievements -or $res.yesterday) { Save-CheckinContext $res.achievements $res.yesterday }
        if ($sentCheckins.Count -and $res.checkins_ok -eq $true) {
          $script:CheckinQueue = @($script:CheckinQueue | Select-Object -Skip $sentCheckins.Count)
          Save-CheckinQueue
        }
        if ($sentVoice.Count -and $res.voice_ok -eq $true) {
          $script:VoiceQueue = @($script:VoiceQueue | Select-Object -Skip $sentVoice.Count)
          Save-VoiceQueue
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
  } else {
    # Fast 2-second poll while short-form is locked, without extra server requests.
    try { Invoke-ShortFormLockCheck } catch { Write-Log "lock check: $_" }
  }
  if ($script:Restart) {
    [void]$audioAlertStop.Set()
    if (-not $audioAlertTask -or $audioAlertTask.AsyncWaitHandle.WaitOne(1500)) {
      if ($audioAlertWorker) { $audioAlertWorker.Dispose() }
      $audioAlertStop.Dispose()
    }
    if ($script:VoiceCapable) { try { [CCVoiceScope]::SetVisible($false); [CCVoiceDetector]::Stop('off') } catch {} }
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
  $sleepSec = if ($audioAlertFallback) { $audioAlertPollMs / 1000 } elseif (Is-ShortFormLockedNow) { 2 } else { $interval }
  Start-Sleep -Seconds $sleepSec
}
