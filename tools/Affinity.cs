// Checks whether Wallpaper Engine's wallpaper windows opt out of capture.
// If GetWindowDisplayAffinity returns WDA_EXCLUDEFROMCAPTURE (0x11), that is the
// root cause of black frames in OBS and in any WGC/duplication-based plugin.
using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;

public class Affinity
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr h, StringBuilder s, int n);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowDisplayAffinity(IntPtr h, out uint affinity);

    [DllImport("dwmapi.dll")]
    static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);

    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);

    const int DWMWA_CLOAKED = 14;

    public static string Cls(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }

    public static List<IntPtr> FindByClass(string wanted)
    {
        var hits = new List<IntPtr>();
        EnumWindows((h, l) =>
        {
            if (Cls(h) == wanted) hits.Add(h);
            EnumChildWindows(h, (c, l2) => { if (Cls(c) == wanted) hits.Add(c); return true; }, IntPtr.Zero);
            return true;
        }, IntPtr.Zero);
        return hits;
    }

    public static string Describe(IntPtr h)
    {
        uint aff;
        bool ok = GetWindowDisplayAffinity(h, out aff);
        int err = Marshal.GetLastWin32Error();
        int cloaked = -1;
        DwmGetWindowAttribute(h, DWMWA_CLOAKED, out cloaked, 4);

        string affName = !ok ? $"GetWindowDisplayAffinity FAILED (err={err})" :
            aff switch
            {
                0x00 => "WDA_NONE (capturable)",
                0x01 => "WDA_MONITOR (black on screen only)",
                0x11 => "WDA_EXCLUDEFROMCAPTURE (HIDDEN FROM CAPTURE!)",
                _ => $"0x{aff:X2}"
            };

        return $"0x{h.ToInt64():X8} {Cls(h),-28} affinity={affName}  cloaked={cloaked}";
    }
}
