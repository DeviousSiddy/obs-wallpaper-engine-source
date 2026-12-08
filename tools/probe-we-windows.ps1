# Finds the windows owned by wallpaper64.exe (Wallpaper Engine) so we know what
# surface the wallpaper is actually drawn into.
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class W2 {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  public struct RECT { public int L,T,R,B; }
  public static string Cls(IntPtr h){ var c=new StringBuilder(512); GetClassName(h,c,512); return c.ToString(); }
  public static string Txt(IntPtr h){ var t=new StringBuilder(512); GetWindowText(h,t,512); return t.ToString(); }
  public static string Info(IntPtr h, string indent) {
    RECT r; GetWindowRect(h, out r);
    uint pid; GetWindowThreadProcessId(h, out pid);
    IntPtr root = GetAncestor(h, 2); // GA_ROOT
    return string.Format("{0}0x{1:X8} {2,-34} title='{3}' pid={4} vis={5} {6}x{7} @{8},{9} root=0x{10:X8}",
      indent, h.ToInt64(), Cls(h), Txt(h), pid, IsWindowVisible(h), r.R-r.L, r.B-r.T, r.L, r.T, root.ToInt64());
  }
}
"@

$wePids = (Get-Process wallpaper64,wallpaper32,ui32 -ErrorAction SilentlyContinue).Id
Write-Output ("Wallpaper Engine PIDs: " + ($wePids -join ', '))

Write-Output ""
Write-Output "=== All top-level windows owned by Wallpaper Engine ==="
$found = New-Object System.Collections.ArrayList
[W2]::EnumWindows({ param($h,$l)
  $wpid = 0
  [void][W2]::GetWindowThreadProcessId($h, [ref]$wpid)
  if ($wePids -contains $wpid) { [void]$found.Add($h) }
  return $true
}, [IntPtr]::Zero) | Out-Null
if ($found.Count -eq 0) { Write-Output "  (none - WE may render via a child of Progman or is paused)" }
foreach ($h in $found) { Write-Output ([W2]::Info($h, '')) }

Write-Output ""
Write-Output "=== Top-level windows with non-empty titles or large client areas (Z-order) ==="
[W2]::EnumWindows({ param($h,$l)
  $r = New-Object W2+RECT
  [void][W2]::GetWindowRect($h, [ref]$r)
  $w = $r.R - $r.L; $hh = $r.B - $r.T
  if ($hh -gt 400 -and [W2]::IsWindowVisible($h)) { Write-Output ([W2]::Info($h, '')) }
  return $true
}, [IntPtr]::Zero) | Out-Null

Write-Output ""
Write-Output "=== Desktop-relevant classes anywhere in tree (desktop, wallpaper, WPE) ==="
[W2]::EnumWindows({ param($h,$l)
  $cls = [W2]::Cls($h)
  if ($cls -match 'Progman|WorkerW|SHELLDLL|Desktop|WPE') { Write-Output ("TOP  " + [W2]::Info($h, '')) }
  [W2]::EnumChildWindows($h, { param($c,$l2)
      $cc = [W2]::Cls($c)
      if ($cc -match 'Progman|WorkerW|SHELLDLL|SysListView32|Desktop|WPE') { Write-Output ("CHILD " + [W2]::Info($c, '')) }
      return $true }, [IntPtr]::Zero) | Out-Null
  return $true
}, [IntPtr]::Zero) | Out-Null

