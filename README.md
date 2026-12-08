# OBS × Wallpaper Engine — capture the wallpaper only

Goal: get **just the animated wallpaper** (no desktop icons, no windows, no taskbar) into OBS.

Status: **built, installed and verified live on this machine.** The working capture path is proven with
screenshots in [`evidence/`](evidence), the native plugin in [`plugin/`](plugin) is compiled and loaded
by OBS as a **Wallpaper Engine** source, and a lightweight Lua version is in [`scripts/`](scripts).

> **Installed now:** `C:\ProgramData\obs-studio\plugins\obs-wallpaper-engine-source\` — restart OBS,
> then **Add → Wallpaper Engine**. (OBS on Windows only scans `%ProgramData%`, not `%APPDATA%`.)

---

## TL;DR — the verified answer

You do **not** need to capture the desktop. Wallpaper Engine can render any wallpaper into a
**normal window**, and OBS can capture that window with **Windows Graphics Capture (WGC)**:

```powershell
# 1) Ask Wallpaper Engine to render the wallpaper into a normal, borderless window
& "D:\Games\steamapps\common\wallpaper_engine\wallpaper64.exe" `
  -control openWallpaper `
  -file "D:\...\431960\819065361\Bright Burning ... Fireplace ... Recording in Full HD.mp4" `
  -playInWindow "OBS Wallpaper Source" -width 1920 -height 1080 -borderless
```

Then in OBS: **+ → Window Capture → Window: `[wallpaper64.exe]: OBS Wallpaper Source` →
Capture Method: `Modern (WGC)`** → cursor off.

Result: clean, animated, wallpaper-only video. Verified: real content, animating
(`evidence/popout_wgc.png`, mean RGB `(72,40,20)`, 151 distinct colours; second capture differed →
moving). Tear down with:

```powershell
& "...\wallpaper64.exe" -control closeWallpaper -location "OBS Wallpaper Source"
```

---

## Why the obvious approaches fail (measured, not guessed)

Wallpaper Engine does **not** draw the desktop wallpaper into a capturable window. It builds this tree:

```
Progman                       (explorer.exe, 3286x2160, NOREDIRECT|TOOL)
└─ WorkerW                    (CLICKTHRU|TOOL)
   ├─ WPEDesktopDX11Window    "WPELiveWallpaper"   1920x1080  LAYERED|NOREDIRECT   (scene/web wallpapers)
   ├─ WPEVideoWallpaper                             1920x1080  LAYERED|NOREDIRECT   (video wallpapers)
   └─ WPECloneView            "Wallpaper Engine Clone View"            LAYERED|NOREDIRECT
```

Those are **child windows** presenting via DirectComposition/`WS_EX_NOREDIRECTIONBITMAP`, so DWM keeps
no redirection surface for them. Capture results, measured through OBS itself:

| Target | BitBlt (Legacy) | WGC (Modern) | Game Capture |
|---|---|---|---|
| `WPELiveWallpaper` (the real desktop wallpaper) | black | **black** | black |
| `Progman` ("Program Manager") | black | **black** | — |
| `WPEOverlappedWallpaper` (the pop-out window) | black | **works, animates** | black |
| Control: a normal Discord window | black | works | — |

`GetWindowDisplayAffinity` fails with `ERROR_INVALID_PARAMETER` on those windows — consistent with
them being child windows, not because WE blocks capture.

---

## Project layout

| Path | What it is |
|---|---|
| `docs/research.md` | Full findings: window tree, CLI surface, capture matrix, constraints, evidence |
| `docs/design.md` | Plugin architecture, the three implementation options, risks |
| `scripts/we-source.lua` | Lightweight OBS script: auto-opens the pop-out and keeps a Window Capture bound to it |
| `plugin/` | Native plugin: **Wallpaper Engine** source with a wallpaper playlist + cycling |
| `tools/` | The probes used to prove all of this (reusable) |
| `evidence/` | Captured PNGs + OBS's window list |

## The plugin at a glance

Add source → **Wallpaper Engine**. Properties:

* **Wallpapers to cycle** — an editable list; add `.json` / `scene.pkg` / `.mp4` / `.webm` / `.html`
* **Seconds between wallpapers** — `0` stays on one
* **Shuffle order**
* **Fallback** — a single file, or "monitor N's current wallpaper" when the list is empty
* **Pop-out width/height** — the render resolution (match your canvas)
* **Wallpaper Engine executable** — defaults to the Steam path

The source opens the pop-out itself, cycles the list, and closes the pop-out when you delete the
source. No manual Window Capture juggling.

### Build + install

```powershell
powershell -ExecutionPolicy Bypass -File tools\build-plugin.ps1
```

Builds against the OBS plugin template in `build-env\` and installs to
`C:\ProgramData\obs-studio\plugins\obs-wallpaper-engine-source\`. Restart OBS afterwards.

### Verified

Live test through obs-websocket (`tools/obs-plugin-test.mjs`): a 2-wallpaper playlist opened, the
source rendered at 980 KB with real content (mean RGB `(77,44,22)`, 151 colours), two frames 1.5 s
apart differed (animating), and after one interval the wallpaper switched. No warnings logged, no
leftover pop-out, scene collection untouched. Evidence: `evidence/plugin_wallpaper_*.png`.


---

## Hard-won constraints

1. **Capture method must be `Modern (WGC)`.** BitBlt and Game Capture return black for every WE window.
2. **The pop-out window must stay on screen.** If it is off-screen or minimised, WE pauses rendering
   and you get a frozen frame (measured: off-screen → `moving=no`). It may be *fully occluded* by other
   windows and still animates — so park it behind your scene, not off-screen.
3. **`-control getWallpaper` is not script-friendly.** It writes via the console API, so redirects and
   pipes come back empty. Read the current wallpaper from `config.json` instead (see `docs/research.md`
   → "Discovering the current wallpaper").
4. **`playInWindow` names are unique keys** — use one unique name per window and
   `closeWallpaper -location <name>` to clean up.
