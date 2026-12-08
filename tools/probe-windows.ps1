# Enumerates desktop wallpaper host windows (Progman / WorkerW) and their children.
# Used to decide which capture backend can grab the live wallpaper layer.
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class Win {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  public struct RECT { public int L,T,R,B; }
  public static string Info(IntPtr h, string indent) {
    var c = new StringBuilder(512); GetClassName(h, c, 512);
    var t = new StringBuilder(512); GetWindowText(h, t, 512);
    uint pid; GetWindowThreadProcessId(h, out pid);
    RECT r; GetWindowRect(h, out r);
    string proc = "?";
    try { proc = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch {}
    return string.Format("{0}0x{1:X8} {2,-30} title='{3}' pid={4}({5}) vis={6} {7}x{8} @{9},{10}",
      indent, h.ToInt64(), c, t, pid, proc, IsWindowVisible(h), r.R-r.L, r.B-r.T, r.L, r.T);
  }
}
"@

$scanned = New-Object System.Collections.ArrayList

function Walk([IntPtr]$h, [string]$indent, [int]$depth) {
  if ($depth -gt 4) { return }
  [void]$scanned.Add([pscustomobject]@{
    Handle = $h; Depth = $depth; Class = (GetClass $h); Line = [Win]::Info($h, $indent)
  })
  [Win]::EnumChildWindows($h, { param($c,$l) Walk $c ($indent + '  ') ($depth + 1); return $true }, [IntPtr]::Zero) | Out-Null
}

function GetClass([IntPtr]$h) {
  $sb = New-Object Text.StringBuilder 512
  [Win]::GetClassName($h, $sb, 512) | Out-Null
  return $sb.ToString()
}

# Top-level pass: record every top-level window, then print the interesting ones.
$tops = New-Object System.Collections.ArrayList
[Win]::EnumWindows({ param($h,$l) [void]$tops.Add($h); return $true }, [IntPtr]::Zero) | Out-Null

Write-Output "=== Hosts: Progman / WorkerW (top level) ==="
$hosts = @()
foreach ($h in $tops) {
  $cls = GetClass $h
  if ($cls -in @('Progman','WorkerW')) {
    $hosts += $h
    Write-Output ([Win]::Info($h, ''))
  }
}
if ($hosts.Count -eq 0) {
  Write-Output "  (none found at top level)"
  Write-Output ""
  Write-Output "=== All top-level windows (first 40) ==="
  $i = 0
  foreach ($h in $tops) {
    if ($i -ge 40) { break }
    Write-Output ([Win]::Info($h, '')); $i++
  }
}

foreach ($h in $hosts) {
  Write-Output ""
  Write-Output ("=== Children of " + (GetClass $h) + " ===")
  [Win]::EnumChildWindows($h, { param($c,$l) Write-Output ([Win]::Info($c, '  ')); return $true }, [IntPtr]::Zero) | Out-Null
}

Write-Output ""
Write-Output "=== Display / DPI context ==="
foreach ($s in Get-CimInstance Win32_VideoController) { Write-Output ("  GPU: " + $s.Name + "  mode=" + $s.VideoModeDescription) }
Add-Type -AssemblyName System.Windows.Forms
foreach ($sc in [System.Windows.Forms.Screen]::AllScreens) {
  Write-Output ("  Screen: " + $sc.DeviceName + " " + $sc.Bounds.Width + "x" + $sc.Bounds.Height + " primary=" + $sc.Primary)
}
