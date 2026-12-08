using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;

public class Enum2
{
    public delegate bool EnumProc(IntPtr h, IntPtr l);

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);

    public struct RECT { public int L, T, R, B; }

    const int GWL_EXSTYLE = -20;
    const int WS_EX_LAYERED = 0x80000;
    const int WS_EX_TRANSPARENT = 0x20;
    const int WS_EX_NOREDIRECTIONBITMAP = 0x200000;
    const int WS_EX_TOOLWINDOW = 0x80;
    const int WS_EX_NOACTIVATE = 0x08000000;

    public static string Cls(IntPtr h) { var c = new StringBuilder(512); GetClassName(h, c, 512); return c.ToString(); }
    public static string Txt(IntPtr h) { var t = new StringBuilder(512); GetWindowText(h, t, 512); return t.ToString(); }

    public static string Info(IntPtr h, string indent)
    {
        RECT r; GetWindowRect(h, out r);
        uint pid; GetWindowThreadProcessId(h, out pid);
        int ex = GetWindowLong(h, GWL_EXSTYLE);
        var flags = new List<string>();
        if ((ex & WS_EX_LAYERED) != 0) flags.Add("LAYERED");
        if ((ex & WS_EX_NOREDIRECTIONBITMAP) != 0) flags.Add("NOREDIRECT");
        if ((ex & WS_EX_TRANSPARENT) != 0) flags.Add("CLICKTHRU");
        if ((ex & WS_EX_TOOLWINDOW) != 0) flags.Add("TOOL");
        return string.Format("{0}0x{1:X8} {2,-32} title='{3}' pid={4} vis={5} {6}x{7} @{8},{9} [{10}]",
            indent, h.ToInt64(), Cls(h), Txt(h), pid, IsWindowVisible(h),
            r.R - r.L, r.B - r.T, r.L, r.T, string.Join("|", flags));
    }

    public static List<string> AllWindowsOfPid(uint target)
    {
        var outp = new List<string>();
        EnumWindows((h, l) =>
        {
            uint pid; GetWindowThreadProcessId(h, out pid);
            if (pid == target)
            {
                outp.Add(Info(h, ""));
                EnumChildWindows(h, (c, l2) =>
                {
                    uint cp; GetWindowThreadProcessId(c, out cp);
                    outp.Add(Info(c, "    child "));
                    return true;
                }, IntPtr.Zero);
            }
            return true;
        }, IntPtr.Zero);
        return outp;
    }

    public static List<string> NamedHosts()
    {
        var outp = new List<string>();
        EnumWindows((h, l) =>
        {
            var cls = Cls(h);
            if (cls == "Progman" || cls == "WorkerW" || cls == "SHELLDLL_DefView" || cls == "SysListView32" || cls.IndexOf("WPE", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                outp.Add(Info(h, ""));
                EnumChildWindows(h, (c, l2) =>
                {
                    outp.Add(Info(c, "    child "));
                    EnumChildWindows(c, (c2, l3) => { outp.Add(Info(c2, "        gc ")); return true; }, IntPtr.Zero);
                    return true;
                }, IntPtr.Zero);
            }
            return true;
        }, IntPtr.Zero);
        return outp;
    }

    public static List<string> BigVisible()
    {
        var outp = new List<string>();
        EnumWindows((h, l) =>
        {
            RECT r; GetWindowRect(h, out r);
            if (IsWindowVisible(h) && (r.B - r.T) >= 700) outp.Add(Info(h, ""));
            return true;
        }, IntPtr.Zero);
        return outp;
    }
}
