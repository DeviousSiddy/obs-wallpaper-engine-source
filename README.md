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

Add source → **Wallpaper Engine**. It scans your installed wallpapers and shows them as a
**checklist** — no file hunting:

* **Wallpapers** — every wallpaper found in your Wallpaper Engine library, tick the ones you want.
  They play in the order listed (alphabetical).
* **Seconds between wallpapers** — `0` stays on one
* **Shuffle order**
* **Extra wallpapers** — files outside the library, for anything unusual
* **Fallback** — a single file, or "monitor N's current wallpaper", used when nothing is ticked
* **Pop-out width/height** — the render resolution (match your canvas)
* **Wallpaper Engine executable** — defaults to the Steam path

The scan reads `D:\Games\steamapps\workshop\content\431960\<id>\project.json` (found automatically from
Wallpaper Engine's own `config.json`) plus `<wallpaper_engine>\projects\`. It re-scans when that folder
changes, so newly subscribed wallpapers appear without a restart.

The source opens the pop-out itself, cycles the list, and closes the pop-out when you delete the
source. No manual Window Capture juggling.

Ticked wallpapers are stored per source, so two sources can show different sets, and the list survives
restarts and re-scans. One quirk: switching closes the old pop-out before opening the next, so a
1–2 s gap appears while the next wallpaper loads. With **Seconds between wallpapers** at `0` there is
no gap at all.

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

Picker test (`tools/obs-checkbox-test.mjs`): the two wallpapers are selected by the exact settings keys
the checkboxes write (`w_819065361`, `w_1121623294`); frames one interval apart were 1304 KB and
971 KB and differed. Evidence: `evidence/plugin_checkbox_*.png`.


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
