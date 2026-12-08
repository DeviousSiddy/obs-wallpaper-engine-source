# Research findings

All results below were produced on this machine and are reproducible with the scripts in `tools/`.

## Environment

| Thing | Value |
|---|---|
| OS | Windows 11 (SDK 10.0.26100), 3 monitors: 1920x1080 primary, 1366x768, 1920x1080 |
| GPU | NVIDIA GeForce RTX 3060 |
| OBS | 33.0.1 (Steam), `C:\Program Files (x86)\Steam\steamapps\common\OBS Studio` |
| obs-websocket | 5.7.6, port 4455, auth disabled (used to drive tests) |
| Wallpaper Engine | 2.8.52, `D:\Games\steamapps\common\wallpaper_engine` |
| Toolchain | MSVC 14.44 (VS 2022 Build Tools) + Windows SDK 10.0.26100 → native plugin is buildable |

## 1. Where the desktop wallpaper actually lives

`tools/probe-we-windows.ps1` + `tools/Enum2.cs` enumerate the desktop window tree:

```
Progman  "Program Manager"   explorer.exe  3286x2160 @ -1366,-1080   NOREDIRECT|TOOL
└─ SHELLDLL_DefView                                          LAYERED
   └─ SysListView32 "FolderView"  (the desktop icons)
└─ WorkerW                                                   CLICKTHRU|TOOL
   ├─ WPEDesktopDX11Window "WPELiveWallpaper"  1920x1080 @ 0,-1080  LAYERED|NOREDIRECT
   ├─ WPEVideoWallpaper                        1920x1080 @ 0,0     LAYERED|NOREDIRECT
   └─ WPECloneView "Wallpaper Engine Clone View" 1366x768          LAYERED|NOREDIRECT
```

Wallpaper Engine owns **no visible top-level render window** — only `WPETrayWindow` and
`WPEEventWindow` (both invisible message windows). The actual wallpaper surfaces are **child windows**
of explorer's `WorkerW`.

Consequence: `Windows.Graphics.Capture::CreateForWindow` targets top-level windows; a child HWND using
a DirectComposition swapchain with `WS_EX_NOREDIRECTIONBITMAP` has no DWM redirection surface, so
WGC / BitBlt / DXGI-hook capture all yield black.

## 2. Capture matrix (measured through OBS, `tools/obs-matrix.mjs`, `tools/obs-try-capture.mjs`)

Image verdicts from `tools/image-stats.ps1` (mean colour + distinct colour count).

| Source | Method | Result |
|---|---|---|
| `WPELiveWallpaper` | BitBlt | black, 1 colour |
| `WPELiveWallpaper` | WGC | black, 1 colour |
| `WPELiveWallpaper` | Game Capture | black, 1 colour |
| `Progman` | BitBlt / WGC | black, 1 colour |
| `WPEOverlappedWallpaper` (pop-out) | BitBlt | black, 1 colour |
| **`WPEOverlappedWallpaper` (pop-out)** | **WGC** | **real content, animated** 1003 KB, `moving=YES` |
| `WPEOverlappedWallpaper` (pop-out) | Game Capture | black |
| Control: Discord window | WGC | real content (sanity check that the harness works) |

OBS's own window list (`evidence/obs-window-list.txt`) does expose
`WPELiveWallpaper:WPEDesktopDX11Window:wallpaper64.exe`, so it is *selectable* — it just renders black.

## 3. The pop-out window

`-control openWallpaper ... -playInWindow "<name>"` creates a **top-level** window:

```
WPEOverlappedWallpaper  title="<name>"   (normal ex-style: no LAYERED / NOREDIRECT)
└─ WPEVideoWallpaper                     (LAYERED|NOREDIRECT, the actual render surface)
```

Because the *top-level* window is normally composited by DWM, WGC can capture the composed result.
This is the only capture route that works.

### Rendering / lifecycle behaviour (measured)

| State | Animates? | WGC works? |
|---|---|---|
| On screen, unobstructed | yes | yes |
| On screen but **fully covered** by other windows | yes | yes |
| Positioned **off-screen** (`-2500,0`) | **no — paused** | yes, but frozen frame |
| Minimised (rect `-32000,-32000`) | no | frozen frame |

→ Keep the pop-out window **on screen** (park it at the bottom of the Z-order or on a spare monitor).
Do not try to hide it off-screen.

## 4. Wallpaper Engine CLI (official, see help.wallpaperengine.io/en/functionality/cli.html)

```
-control pause | stop | play | mute | unmute
-control openWallpaper -file <path> [-monitor N] [-location <id>] [-preset P]
                       [-playInWindow <name> [-width W] [-height H] [-x X] [-y Y]
                                            [-activate] [-borderless]]
-control closeWallpaper [-location <name>] [-monitor N]
-control nextWallpaper [-location <name>] [-monitor N]
-control openPlaylist -playlist <name> [-monitor N]
-control openProfile -profile <name>
-control applyProperties -properties RAW~({...})~END [-location <name>] [-monitor N]
-control hideIcons | showIcons
-control getWallpaper [-location <name>] [-monitor N]
```

`-file` accepts `project.json` (scene), `.mp4`/`.webm` (video), `index.html` (web), or a `.pkg`.

## 5. Discovering the current wallpaper

`-control getWallpaper` documents that it prints to stdout, but it writes through the **console API**,
so `>` redirection, pipes and `Start-Process -RedirectStandardOutput` all produce empty output
(tested three ways). Use `config.json` instead:

```
D:\Games\steamapps\common\wallpaper_engine\config.json
  └─ <username>            e.g. "sidki_laz7l96"
     └─ general
        └─ wallpaperconfig
           └─ selectedwallpapers
              ├─ "Monitor0" {"file": "D:/.../3599219850/Neuro_Animation_…mp4"}
              ├─ "Monitor2" {"file": "D:/.../3410710937/project.json"}
              └─ "group_1098911341" {"file": "D:/.../3821265137/Long Drive Marathon.mp4"}
```

Notes:

* Keys are `MonitorN` (WE's own monitor numbering) **or** `group_<id>` when a wallpaper spans
  several monitors (a `group_` entry's monitor list is under
  `wallpaperconfig.profile.groups.<id>.monitors`).
* Each entry also carries its playlist; `file` is the currently selected item.
* Watching `config.json`'s mtime is a cheap way to detect "user changed wallpaper".

Fallback / override: let the user point the source at an explicit wallpaper file.

## 6. Reproducing

```powershell
powershell -File tools/probe-windows.ps1        # desktop window tree
powershell -File tools/probe-we-windows.ps1     # Wallpaper Engine windows
node tools/obs-probe.mjs                        # what OBS can see
node tools/obs-capture-test.mjs                 # capture matrix (creates + removes a scratch scene)
node tools/obs-try-capture.mjs "<Title:Class:Exe>" tag
powershell -File tools/image-stats.ps1 -Path evidence\*.png
```

The OBS scripts create a temporary scene `ZZ_*`, add their sources there, screenshot, then delete
everything and restore the previously active scene. Verified: no leftover inputs, original scene list
intact.
