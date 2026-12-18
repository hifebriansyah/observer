$ErrorActionPreference = 'Stop'
$path = Join-Path $PSScriptRoot '../agents/cc-agent.ps1'
$source = Get-Content $path -Raw -Encoding UTF8
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors -join "`n") }

# Compile the window-message declarations used during agent updates.
$windowSource = [regex]::Match($source, '(?ms)^Add-Type @"\r?\n(?<code>using System; using System.Runtime.InteropServices; using System.Text;.+?)^"@').Groups['code'].Value
if (-not $windowSource) { throw 'Could not find the window-message declarations' }
Add-Type -TypeDefinition $windowSource

# Compile the real audio code separately from the Windows-only debug UI.
$audioSource = [regex]::Match($source, '(?ms)^  Add-Type -TypeDefinition @"\r?\n(?<code>using System;\r?\nusing System.Collections.Concurrent;.+?)^// The mic debug window:').Groups['code'].Value
if (-not $audioSource) { throw 'Could not find the audio code' }
Add-Type -TypeDefinition ($audioSource -creplace '\bCCVoiceDetector\b', 'CCCompiledVoiceDetector')

foreach ($samples in @(@(-3277, 3277), @(-2277, 4277))) {
  $db = [CCCompiledVoiceDetector]::MicrophoneFrameDb([int16[]]$samples, $samples.Count)
  if ([math]::Abs($db - (-20)) -gt 0.01) { throw 'Microphone peak should exclude DC offset' }
}
if ([CCCompiledVoiceDetector]::MicrophoneFrameDb([int16[]]@(0, 0), 2) -ne -100) { throw 'Microphone silence should be below the threshold' }

$windowType = [CCCompiledVoiceDetector].GetNestedType('LoudFrameWindow', [Reflection.BindingFlags]::NonPublic)
$window = [Activator]::CreateInstance($windowType, $true)
$hits = foreach ($frame in $true, $false, $true, $false, $true, $true, $false) { $window.Push($frame, 4) }
if (($hits -join ',') -ne '1,1,2,2,3,4,3') { throw 'Default threshold should count hits in the latest six frames' }
$hits = foreach ($frame in 1..8) { $window.Push($true, 8) }
if (($hits -join ',') -ne '1,2,3,4,5,6,7,8') { throw 'Changing the threshold should start a new window with the requested frame count' }
$window.Clear()
if ($window.Push($false, 8) -ne 0) { throw 'Finishing a burst should clear old hits' }
if ([CCCompiledVoiceDetector+DebugStatus]::new(1, 2, $false, 0).Text(100) -ne '1/2 loud in latest 4') {
  throw 'Debugger should report the current rolling window'
}
$cooldown = [CCCompiledVoiceDetector].GetField('AlertCooldownSeconds', [Reflection.BindingFlags]'NonPublic, Static').GetRawConstantValue()
if ([CCCompiledVoiceDetector+DebugStatus]::new(2, 2, $false, 100 + $cooldown).Text(101) -ne 'Cooldown 9s') {
  throw 'Debugger should explain why qualifying frames cannot trigger a repeat alert'
}

Add-Type -TypeDefinition @'
public static class CCVoiceDetector {
  public static int Volume;
  public static int Reads;
  public static int MinimumLoudFrames;
  public static int LoudThresholdDb;
  public static bool LoudPending;
  public static string State = "off";
  public static int OutputVolumePercent() { Reads++; return Volume; }
  public static void Stop(string state) { State = state; }
  public static bool TakeLoudAlert() { bool pending = LoudPending; LoudPending = false; return pending; }
  public static void ClearFrames() {}
}
public static class CCVoiceScope {
  public static int AlertOffset = 0;
  public static bool VisibleRequested;
  public static bool UserClosed;
  public static void SetVisible(bool visible) { VisibleRequested = visible; }
}
'@

foreach ($name in 'Step-AudioAlerts', 'Step-Voice', 'Set-VoiceDebug') {
  $func = $ast.Find({ param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
  }, $true)
  . ([scriptblock]::Create($func.Extent.Text))
}

function Get-ScreenState { $script:TestScreen }
function Show-Popup([string]$title, [string]$body, [int]$bottomOffset) { $script:Alerts += $body }
$alertSettings = [hashtable]::Synchronized(@{ VolumeLimit = 90; LoudEnabled = $false })
$alertState = @{ WarnedLimit = 0 }
$script:Limits = @{}
$script:VoiceCapable = $true
$script:Alerts = @()

[CCVoiceDetector]::Volume = 95
$script:TestScreen = 'locked'
Step-AudioAlerts $alertSettings $alertState
if ([CCVoiceDetector]::Reads -ne 0) { throw 'Should skip volume reads while locked' }

$script:TestScreen = $null
foreach ($volume in 90, 95, 99, -1, 95, 90, 91) {
  [CCVoiceDetector]::Volume = $volume
  Step-AudioAlerts $alertSettings $alertState
}
if (($script:Alerts -join '|') -ne 'Windows volume is 95%. Please lower it to 90% or less.|Windows volume is 91%. Please lower it to 90% or less.') {
  throw 'Should alert only once above the limit, ignore failed reads and re-arm at the limit'
}

$alertSettings.VolumeLimit = 0
Step-AudioAlerts $alertSettings $alertState
if ([CCVoiceDetector]::Reads -ne 7 -or $script:Alerts.Count -ne 2) { throw 'Should skip volume reads when disabled' }

$alertSettings.VolumeLimit = 85
Step-AudioAlerts $alertSettings $alertState
if ($script:Alerts.Count -ne 3 -or $script:Alerts[-1] -notlike '*85%*') { throw 'Should check the new threshold' }

$loop = $ast.Find({ param($node)
  $node -is [System.Management.Automation.Language.AssignmentStatementAst] -and $node.Left.Extent.Text -eq '$audioAlertLoop'
}, $true)
. ([scriptblock]::Create($loop.Extent.Text))
$alertsFromWorker = [Collections.Concurrent.ConcurrentQueue[string]]::new()
$functions = @{
  'Step-AudioAlerts' = (Get-Command Step-AudioAlerts).Definition
  'Get-ScreenState' = 'return $null'
  'Show-Popup' = 'param($title, $body, $bottomOffset) $Log.Enqueue($title)'
  'Write-Log' = 'param($message) $Log.Enqueue($message)'
}
$stop = [Threading.ManualResetEvent]::new($false)
$worker = [powershell]::Create()
try {
  $alertSettings.LoudEnabled = $true
  [void]$worker.AddScript($audioAlertLoop.ToString())
  foreach ($value in @($alertSettings, @{ WarnedLimit = 0 }, 1000, $stop, $functions, 0, '', '', $alertsFromWorker)) {
    [void]$worker.AddArgument($value)
  }
  $task = $worker.BeginInvoke()
  $deadline = [datetime]::UtcNow.AddSeconds(5)
  while ($alertsFromWorker.Count -eq 0 -and [datetime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 50 }
  if ($alertsFromWorker.Count -eq 0 -or $alertsFromWorker.ToArray()[0] -ne 'Audio level above limit') {
    throw "The separate runspace should use the slider limit: $($alertsFromWorker.ToArray() -join ', ')"
  }
  [CCVoiceDetector]::LoudPending = $true
  $deadline = [datetime]::UtcNow.AddSeconds(2)
  while ($alertsFromWorker.Count -lt 2 -and [datetime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 50 }
  if ($alertsFromWorker.Count -ne 2 -or $alertsFromWorker.ToArray()[1] -ne 'Loud sound detected') {
    throw 'The next alert poll should send the loud-sound popup without repeating the slider warning'
  }
} finally {
  [void]$stop.Set()
  if ($task) { [void]$worker.EndInvoke($task) }
  $worker.Dispose()
  $stop.Dispose()
}

$script:Limits.scream_frames = @{ limit = 4 }
$script:Limits.scream_db = @{ limit = -24 }
$script:VoiceOn = $true
$script:VoiceDebug = $false
$script:VoiceDebugAt = ''
$locked = @{ screen = 'locked' }
Set-VoiceDebug $true 100
Step-Voice $locked
if (-not [CCVoiceScope]::VisibleRequested -or [CCVoiceDetector]::LoudThresholdDb -ne -24) { throw 'Debug should request the window and use the configured dB levels' }
Set-VoiceDebug $false 0
Step-Voice $locked
if ([CCVoiceScope]::VisibleRequested -or -not $script:VoiceOn) { throw 'Selecting On should hide the window and leave detection enabled' }
Set-VoiceDebug $true 200
Step-Voice $locked
$script:VoiceOn = $false
Step-Voice $locked
if ([CCVoiceScope]::VisibleRequested -or [CCVoiceDetector]::State -ne 'off') { throw 'Selecting Off should hide the window and stop detection' }
'Audio alert and debugger checks passed.'
