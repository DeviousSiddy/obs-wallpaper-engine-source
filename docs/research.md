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

## 7. Native plugin: build + live verification

The plugin in `plugin/` is built with the OBS plugin template (`build-env/`, pinned to OBS 31.1.1 SDK)
and loaded successfully by the installed OBS 33.0.1.

### Gotcha: Windows plugin load path is `%ProgramData%`, not `%APPDATA%`

`frontend/widgets/OBSBasic.cpp` → `AddExtraModulePaths()` uses `GetProgramDataPath(...,
"obs-studio/plugins/%module%")` and adds exactly one search path:

```
C:\ProgramData\obs-studio\plugins\<module>\bin\64bit\<module>.dll
C:\ProgramData\obs-studio\plugins\<module>\data\
```

The directory name must equal the DLL basename. Installing to
`%APPDATA%\obs-studio\plugins\` silently does nothing (verified: the module never appears in the
log's "Loaded Modules" list and the input kind is absent from `GetInputKindList`). This applies to
non-portable installs; portable mode uses `OBS_PLUGINS_PATH` instead.

### Also required: Windows SDK version in the preset

`obs-plugintemplate` pins `architecture = x64,version=10.0.22621`. Only SDK 10.0.26100 is installed
here, so the preset was changed to `x64,version=10.0.26100`. CMake also refuses to reuse a
`build_x64/` whose cached generator platform differs — delete it after changing the preset.

### Live test result

`tools/obs-plugin-test.mjs` drives obs-websocket:

1. Scratch scene `ZZ_WPE_TEST`, program scene switched to it.
2. `CreateInput` with `inputKind = wallpaper_engine_source`, playlist = two `.mp4` wallpapers,
   `interval_sec = 10`, `width/height = 1280x720`.
3. Screenshot at t≈10 s and t≈11.5 s → different bytes (`animating = true`), 980 KB, mean RGB
   `(77,44,22)`, 151 distinct colours.
4. Wait past the interval → the pop-out is closed and re-opened with the next wallpaper; the frame
   changes.
5. Cleanup: input removed (which triggers `closeWallpaper`), program scene restored, scratch scene
   deleted.

Afterwards: zero `[wallpaper-engine]` warnings in the OBS log, no leftover `WPEOverlappedWallpaper`
window, original 5-scene collection and current scene (`Scene Twitch`) intact.

Evidence: `evidence/plugin_wallpaper_a.png`, `plugin_wallpaper_a2.png`, `plugin_wallpaper_b.png`.
