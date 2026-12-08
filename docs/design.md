# Design

## The one constraint that shapes everything

The desktop wallpaper surfaces cannot be captured (see `research.md` §1–2). The **only** working route
is: make Wallpaper Engine render the wallpaper into a normal top-level window (`-playInWindow`) and
capture *that* window with **WGC**.

So a "Wallpaper Engine source" for OBS is really an **orchestrator**:

```
resolve wallpaper path  →  launch WE pop-out window  →  capture it with WGC  →  clean up on teardown
   (config.json / manual)      (unique window name)        (window_capture)      (closeWallpaper)
```

## Implementation options

| Option | Effort | Gives you | Trade-off |
|---|---|---|---|
| **0. No code** | 0 | Manual pop-out + a Window Capture (WGC) source | Two things to babysit; no auto-follow |
| **1. OBS Lua script** | small | Auto-opens/refreshes the pop-out, keeps a Window Capture bound to it | Script must run; no real source UI |
| **2. Native plugin (recommended)** | medium | A real **`Wallpaper Engine`** source in the Add menu: monitor picker, auto-follow, teardown | Needs building/installing |
| 3. Native plugin + own WGC engine | large | No dependency on OBS's `window_capture` | Re-implements what OBS already does well |

**Recommendation: option 2.** Do *not* re-implement Windows Graphics Capture. Instead the plugin
creates a **private `window_capture` source** internally and renders it from its own `video_render`
callback. That reuses OBS's maintained WGC implementation and inherits its fixes.

## Plugin: `wallpaper_engine_source`

### Properties

| Key | Default | Notes |
|---|---|---|
| `monitor` | `0` | Which WE monitor to mirror (`Monitor0`, `Monitor1`, …) |
| `file` | `""` | Explicit wallpaper path; empty = use `monitor` from `config.json` |
| `width` / `height` | `1920` / `1080` | Pop-out render resolution (use the canvas size) |
| `follow` | `true` | Re-open when `config.json` reports a different wallpaper |
| `park_monitor` | `-1` | Where to sit the pop-out window; `-1` = same monitor, bottom of Z-order |

### Lifecycle

1. **create** — resolve wallpaper path (config.json lookup, else `file`), start a worker/timer.
2. **activate** — spawn `wallpaper64.exe -control openWallpaper -file <p> -playInWindow "OBSWE:<id>"
   -width W -height H -x X -y Y -borderless`; poll for the `WPEOverlappedWallpaper` HWND with the
   matching title; create the private `window_capture` with
   `{ window: "<title>:WPEOverlappedWallpaper:wallpaper64.exe", method: 2 /* WGC */, cursor: false }`.
3. **render** — `obs_source_video_render(ctx->capture)`.
4. **follow** — on `config.json` mtime change (and on a slow timer), re-read the path; if it differs,
   `closeWallpaper` and respawn.
5. **deactivate / destroy** — `-control closeWallpaper -location "OBSWE:<id>"`, release the nested
   source.

### Critical details

* **`method: 2`** — must be WGC. `1` (BitBlt) and Game Capture give black for every WE window.
* **Window must stay on screen** — WE pauses rendering when the pop-out is minimised or off-screen
  (measured). Position it at the bottom of the Z-order; it may be fully covered and still animates.
* **Unique window name per source instance** so multiple instances don't fight.
* **Wallpaper path discovery** — read `config.json` → `<user>.general.wallpaperconfig.selectedwallpapers`,
  keys `MonitorN` / `group_<id>` (see `research.md` §5). `getWallpaper` is not script-readable.
* The pop-out window has its own title, so `window_capture` binds to it deterministically even when
  several instances exist.

### Risks / open questions

| Risk | Mitigation |
|---|---|
| WE not installed / not running | Source shows an error; properties explain it |
| Wallpaper is a `group_` spanning monitors | Let the user pick a monitor explicitly; or mirror the group entry |
| WE version changes window class name | Match by our unique title first, class as fallback |
| Pop-out pauses anyway (future WE version) | Detect "frozen" frames and surface a warning |
| GPU cost of a second render | Document it; the pop-out is capped at the configured size |

## Deliverables in this repo

* `scripts/we-source.lua` — option 1, usable now.
* `plugin/` — option 2 scaffold (CMake + `src/plugin-main.c`), ready to build against libobs.
