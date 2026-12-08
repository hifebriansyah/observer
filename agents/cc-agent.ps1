# Command center agent for Windows (PowerShell 5.1+).
# Runs in the user's logged-in session so it can see the focused window and media.
# Syncs with cc.situs.id every 10 seconds: sends its report, receives commands (close/open app, media keys),
# runs them and sends the results back at once.
# WSL services and /var/www sites are added only if WSL is installed.
$ErrorActionPreference = 'Continue'
$AgentVersion = 'win-2.9'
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
  if ($scr) { $r.screen = $scr } else { $f = Get-Focus; if ($f) { $r.focus = $f } }
  $m = Get-Media; if ($m) { $r.media = $m }
  $rb = Get-Roblox; if ($rb -and -not $scr) { $r.roblox = $rb }   # still read, so the log position keeps up
  if ($script:RbxDbg) { $r.roblox_debug = $script:RbxDbg }
  $w = Get-WslStatus
  $r.services = @(Get-WinServices) + @($w.services)
  if (@($w.sites).Count) { $r.sites = @($w.sites) }
  return $r
}

Write-Log "agent started (wsl: $script:HasWsl)"
$script:Results = @()
$interval = 10
while ($true) {
  try {
    # Up to 5 rounds back to back while commands keep coming; otherwise one sync per interval.
    for ($round = 0; $round -lt 5; $round++) {
      $msg = @{ id = $Cfg.id; results = @($script:Results) }
      try { $msg.report = New-Report } catch { Write-Log "report error: $_" }
      if (((Get-Date) - $script:StartAt).TotalMinutes -ge 10) {
        try { $msg.start_apps = @(Get-StartMenuApps); $script:StartAt = Get-Date } catch { Write-Log "start apps: $_" }
      }
      $res = Send-Sync $msg
      if (-not $res) { if ($msg.start_apps) { $script:StartAt = [datetime]::MinValue }; break }
      $script:Results = @()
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
  if ($script:Restart) {
    # Run the new script as a child and wait, so this process (and the scheduled task around it) stays alive.
    $psExe = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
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
