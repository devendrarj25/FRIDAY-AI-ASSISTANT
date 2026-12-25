# FRIDAY - tools/media/media-control - ps/media.ps1
# Reads and commands the media sessions Windows knows (GlobalSystemMediaTransportControlsSessionManager, Windows 10
# 1809 and later): what plays in any app, and play, pause, next, previous, seek, shuffle, repeat and speed. Each
# command's own true or false is passed on. Parameters arrive only as -Json <base64 JSON>; one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 6 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

$epoch = New-Object System.DateTimeOffset(1970, 1, 1, 0, 0, 0, [System.TimeSpan]::Zero)
function NowMs { return [long]([System.DateTimeOffset]::UtcNow - $epoch).TotalMilliseconds }

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $mediaType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
  $repeatType = [Windows.Media.MediaPlaybackAutoRepeatMode, Windows.Media, ContentType = WindowsRuntime]
} catch {
  Send @{ ok = $false; unsupported = $true; error = 'This Windows does not offer its media controls to other programs (Windows 10 version 1809 or later does).' }
  exit 0
}

$asTask = @([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($operation, [Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  if (-not $task.Wait(6000)) { throw 'The player did not answer Windows in time.' }
  return $task.Result
}

function Read-Session($session, [int]$nth, [string]$currentId) {
  $row = @{ app = [string]$session.SourceAppUserModelId; nth = $nth; current = ([string]$session.SourceAppUserModelId -eq $currentId) }
  $info = $session.GetPlaybackInfo()
  if ($info) {
    $row.status = [string]$info.PlaybackStatus
    if ($null -ne $info.PlaybackRate) { $row.rate = [double]$info.PlaybackRate }
    if ($null -ne $info.IsShuffleActive) { $row.shuffle = [bool]$info.IsShuffleActive }
    if ($null -ne $info.AutoRepeatMode) { $row.repeat = [string]$info.AutoRepeatMode }
    $c = $info.Controls
    $can = @()
    if ($c) {
      if ($c.IsPlayEnabled -or $c.IsPlayPauseToggleEnabled) { $can += 'play' }
      if ($c.IsPauseEnabled -or $c.IsPlayPauseToggleEnabled) { $can += 'pause' }
      if ($c.IsNextEnabled) { $can += 'next' }
      if ($c.IsPreviousEnabled) { $can += 'previous' }
      if ($c.IsPlaybackPositionEnabled) { $can += 'seek' }
      if ($c.IsShuffleEnabled) { $can += 'shuffle' }
      if ($c.IsRepeatEnabled) { $can += 'repeat' }
      if ($c.IsPlaybackRateEnabled) { $can += 'speed' }
    }
    $row.can = $can
  }
  $line = $session.GetTimelineProperties()
  if ($line) {
    $row.startMs = [long]$line.StartTime.TotalMilliseconds
    $row.endMs = [long]$line.EndTime.TotalMilliseconds
    $row.positionMs = [long]$line.Position.TotalMilliseconds
    $row.updatedMs = [long]($line.LastUpdatedTime - $epoch).TotalMilliseconds
  }
  try {
    $media = Await ($session.TryGetMediaPropertiesAsync()) $mediaType
    if ($media) { $row.title = [string]$media.Title; $row.artist = [string]$media.Artist; $row.album = [string]$media.AlbumTitle }
  } catch { }
  return $row
}

function Is-Playing($session) { $i = $session.GetPlaybackInfo(); return ($i -and [string]$i.PlaybackStatus -eq 'Playing') }

function Invoke-Pause($session) {
  if (Await ($session.TryPauseAsync()) ([bool])) { return $true }
  if (Is-Playing $session) { return [bool](Await ($session.TryTogglePlayPauseAsync()) ([bool])) }
  return $false
}

try {
  $manager = Await ($managerType::RequestAsync()) $managerType
  $sessions = @($manager.GetSessions() | ForEach-Object { $_ })
  $current = $manager.GetCurrentSession()
  $currentId = ''
  if ($current) { $currentId = [string]$current.SourceAppUserModelId }
  # Two sessions of one app are told apart by their place among that app's sessions.
  $seen = @{}
  $list = @(foreach ($one in $sessions) {
    $id = [string]$one.SourceAppUserModelId
    if (-not $seen.ContainsKey($id)) { $seen[$id] = 0 }
    @{ session = $one; id = $id; nth = $seen[$id] }
    $seen[$id] += 1
  })

  switch ([string]$p.op) {
    'list' {
      $rows = @(foreach ($e in $list) { Read-Session $e.session $e.nth $currentId })
      Send @{ ok = $true; now = (NowMs); sessions = $rows }
    }
    'pause_all' {
      $results = @(foreach ($e in $list) {
        if (Is-Playing $e.session) {
          $row = Read-Session $e.session $e.nth $currentId
          $accepted = $false
          try { $accepted = [bool](Invoke-Pause $e.session) } catch { }
          @{ row = $row; accepted = $accepted; entry = $e }
        }
      })
      if ($results.Count) { Start-Sleep -Milliseconds 500 }
      $answer = @(foreach ($r in $results) { @{ row = $r.row; accepted = $r.accepted; state = [string]$r.entry.session.GetPlaybackInfo().PlaybackStatus } })
      Send @{ ok = $true; now = (NowMs); results = $answer }
    }
    'command' {
      $command = [string]$p.command
      $target = $null
      if ($p.app) {
        $target = @($list | Where-Object { $_.id -eq [string]$p.app -and $_.nth -eq [int]$p.nth })[0]
      } else {
        $playing = @($list | Where-Object { Is-Playing $_.session })
        $front = @($list | Where-Object { $_.id -eq $currentId })[0]
        if ($command -eq 'play') {
          $waiting = @($list | Where-Object { [string]$_.session.GetPlaybackInfo().PlaybackStatus -eq 'Paused' })
          if ($front) { $target = $front } elseif ($waiting.Count) { $target = $waiting[0] } elseif ($list.Count) { $target = $list[0] }
        } else {
          $target = @($playing | Where-Object { $_.id -eq $currentId })[0]
          if (-not $target -and $playing.Count) { $target = $playing[0] }
          if (-not $target -and $command -ne 'pause') { $target = $front }
        }
      }
      if (-not $target) { Send @{ ok = $true; nothing = $true }; exit 0 }
      $s = $target.session
      $before = Read-Session $s $target.nth $currentId
      $now = NowMs
      $accepted = $false
      switch ($command) {
        'play' {
          $accepted = [bool](Await ($s.TryPlayAsync()) ([bool]))
          if (-not $accepted -and -not (Is-Playing $s)) { $accepted = [bool](Await ($s.TryTogglePlayPauseAsync()) ([bool])) }
        }
        'pause' { $accepted = [bool](Invoke-Pause $s) }
        'next' { $accepted = [bool](Await ($s.TrySkipNextAsync()) ([bool])) }
        'previous' { $accepted = [bool](Await ($s.TrySkipPreviousAsync()) ([bool])) }
        'shuffle' { $accepted = [bool](Await ($s.TryChangeShuffleActiveAsync([bool]$p.on)) ([bool])) }
        'repeat' {
          $name = @{ off = 'None'; one = 'Track'; all = 'List' }[[string]$p.mode]
          if (-not $name) { throw 'repeat is off, one or all.' }
          $accepted = [bool](Await ($s.TryChangeAutoRepeatModeAsync([Enum]::Parse($repeatType, $name))) ([bool]))
        }
        'speed' { $accepted = [bool](Await ($s.TryChangePlaybackRateAsync([double]$p.rate)) ([bool])) }
        'seek' {
          if ($null -eq $before.endMs -or $before.endMs -le $before.startMs) { Send @{ ok = $false; error = 'What is playing has no time line (a live stream, or the app does not share it), so FRIDAY cannot jump in it.' }; exit 0 }
          if ($null -ne $p.toMs) { $wanted = $before.startMs + [long]$p.toMs } else {
            $wanted = $before.positionMs
            $since = $now - $before.updatedMs
            if ($before.status -eq 'Playing' -and $since -gt 0 -and $since -lt 86400000) {
              $speed = 1.0
              if ($before.rate) { $speed = [double]$before.rate }
              $wanted += [long]($since * $speed)
            }
            $wanted += [long]$p.byMs
          }
          if ($null -ne $p.toMs -and $wanted -gt $before.endMs) { Send @{ ok = $false; error = 'That time is past the end of what is playing.' }; exit 0 }
          $wanted = [Math]::Max([long]$before.startMs, [Math]::Min([long]$wanted, [long]$before.endMs))
          $accepted = [bool](Await ($s.TryChangePlaybackPositionAsync([long]$wanted * 10000)) ([bool]))
        }
        default { throw ('Unknown command: ' + $command) }
      }
      $after = $null
      if ($accepted) {
        # The app reports its new state a moment later: read it until it changed, at most about two seconds.
        for ($i = 0; $i -lt 8; $i++) {
          Start-Sleep -Milliseconds 250
          $after = Read-Session $s $target.nth $currentId
          $changed = switch ($command) {
            'play' { $after.status -eq 'Playing' }
            'pause' { $after.status -ne 'Playing' }
            'shuffle' { $after.shuffle -eq [bool]$p.on }
            'repeat' { $after.repeat -eq $name }
            'speed' { [Math]::Abs([double]$after.rate - [double]$p.rate) -lt 0.01 }
            'seek' { $after.updatedMs -ne $before.updatedMs }
            default { $after.title -and ($after.title -ne $before.title) }
          }
          if ($changed) { break }
        }
      }
      Send @{ ok = $true; now = $now; nowAfter = (NowMs); accepted = $accepted; before = $before; after = $after }
    }
    default { Send @{ ok = $false; error = ('Unknown op: ' + [string]$p.op) } }
  }
} catch {
  $why = $_.Exception
  while ($why.InnerException) { $why = $why.InnerException }
  Send @{ ok = $false; error = [string]$why.Message }
}
