param(
  [string]$Proc = '',                    # process names, comma separated (no .exe); empty = match by -Name
  [Parameter(Mandatory)][string]$Launch, # what to run when the app has no window: an exe path or shell:AppsFolder\...
  [string]$Title = '',                   # optional window-title regex (for apps that live inside another process)
  [string]$Name = ''                     # the app's display name: with no -Proc, a window whose title or process carries it is the app's
)
# Tap once: open / bring to front. Tap again while it is in front: minimize.
Add-Type @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Win {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static List<IntPtr> All() {
    var l = new List<IntPtr>();
    EnumWindows((h, _) => {
      if (!IsWindowVisible(h)) return true;
      if (GetWindow(h, 4) != IntPtr.Zero) return true;            // owned popups
      if ((GetWindowLong(h, -20) & 0x80) != 0) return true;       // tool windows
      l.Add(h); return true; }, IntPtr.Zero);
    return l;
  }
  public static string Text(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  public static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
}
"@

$names = @($Proc -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$pids = if ($names.Count) { @(Get-Process -Name $names -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) } else { @() }
$byPid = @{}; if (-not $names.Count -and -not $Title -and $Name) { Get-Process | ForEach-Object { $byPid[$_.Id] = $_.ProcessName } }
$flat = ($Name -replace '[^A-Za-z0-9]', '').ToLowerInvariant()
$mine = @()
foreach ($h in [Win]::All()) {
  $t = [Win]::Text($h)
  if (-not $t) { continue }
  $isMine = $false
  if ($Title) { $isMine = $t -match $Title }
  elseif ($names.Count) { $isMine = $pids -contains [int][Win]::Pid($h) }
  elseif ($Name) {
    $pn = ($byPid[[int][Win]::Pid($h)] -replace '[^A-Za-z0-9]', '').ToLowerInvariant()
    $isMine = $t.IndexOf($Name, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or ($flat.Length -ge 3 -and $pn -eq $flat)
  }
  if ($isMine) { $mine += $h }
}

if (-not $mine.Count) {
  if ($Launch -like 'shell:*') { Start-Process explorer.exe $Launch } else { Start-Process $Launch }
  exit 0
}
$fg = [Win]::GetForegroundWindow()
if ($mine -contains $fg) { [void][Win]::ShowWindow($fg, 6); exit 0 }   # SW_MINIMIZE
$h = $mine[0]
if ([Win]::IsIconic($h)) { [void][Win]::ShowWindow($h, 9) } else { [void][Win]::ShowWindow($h, 5) }
[Win]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [Win]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)  # Alt tap lets us take focus
[void][Win]::SetForegroundWindow($h)
