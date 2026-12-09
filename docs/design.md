# Design

## The one constraint that shapes everything

The desktop wallpaper surfaces cannot be captured (see `research.md` §1–2). The **only** working route
is: make Wallpaper Engine render the wallpaper into a normal top-level window (`-playInWindow`) and
capture *that* window with **WGC** (Windows Graphics Capture).

So a "Wallpaper Engine source" for OBS is really an **orchestrator**:

```
playlist  →  open WE pop-out  →  internal WGC window_capture  →  cycle on a timer  →  close on destroy
```

## Why this shape

OBS already has a good, maintained `window_capture` implementation with a WGC backend. Re-implementing
Windows Graphics Capture would mean carrying a lot of subtle code for no benefit. The plugin therefore
creates a **private** `window_capture` source internally and renders it from its own `video_render`
callback. That means OBS's fixes to WGC reach this plugin for free.

## Source: `wallpaper_engine_source`

### Properties

| Key | Default | Meaning |
|---|---|---|
| `w_<workshop id>` | `false` | One checkbox per installed Workshop wallpaper; ticked entries are the playlist |
| `l_<folder>` | `false` | Same, for wallpapers in `wallpaper_engine\projects\` |
| `playlist` | empty | Editable list of extra files outside the library (`.json`, `.mp4`, `.webm`, `.html`, `.pkg`) |
| `interval_sec` | `0` | Seconds between wallpapers; `0` = stay on the current one |
| `shuffle` | `false` | Random order instead of sequential |
| `manual_file` | empty | Fallback single file, used when nothing is ticked |
| `monitor` | `0` | Fallback: mirror `MonitorN`'s current wallpaper from WE's config |
| `width` / `height` | `1920` / `1080` | Pop-out render resolution |
| `we_exe` | Steam path | `wallpaper64.exe` (also selects which library to scan) |

Resolution order: **ticked wallpapers → extra files → manual file → monitor's current wallpaper →
nothing** (source stays blank and logs a warning).

### Lifecycle

1. **create** — allocate state, unique window name (`OBSWE-XXXXXXXX`), init the lock, start the worker.
2. **worker thread** — for each entry: `closeWallpaper` any previous pop-out, then
   `openWallpaper -file <p> -playInWindow "OBSWE-XXXXXXXX" -width W -height H -borderless`,
   wait for the `WPEOverlappedWallpaper` HWND (up to 8 s), park it at the bottom of the Z-order,
   then create the internal `window_capture` with `{ window: "<name>:WPEOverlappedWallpaper:wallpaper64.exe",
   method: 2 /* WGC */, cursor: false }`.
3. **render** — `obs_source_video_render(ctx->capture)`.
4. **cycle** — on `interval_sec`, advance the index (or pick a different random entry), repeat step 2.
5. **update** — `build_playlist()` reads the ticked keys + extra files, sets `restart`, wakes the
   worker; it re-opens from the first entry. This is what a checkbox click in the properties does.
6. **destroy** — stop the worker, release the capture, `closeWallpaper -location <name>`.


### Critical details

* **`method: 2` (WGC) is mandatory.** BitBlt and Game Capture produce black frames for every WE
  window (measured).
* **The pop-out must stay on screen.** WE pauses rendering when it is minimised or positioned
  off-screen (measured: frozen frame). It may be fully occluded and still animates, so the plugin
  pushes it to `HWND_BOTTOM` rather than hiding it.
* **Unique window name per instance** so two sources don't fight over one pop-out.
* **Wallpaper path discovery** — `-control getWallpaper` writes through the console API and is not
  readable via pipes/redirection (verified), so the fallback reads
  `config.json → <user>.general.wallpaperconfig.selectedwallpapers.MonitorN.file`.
* **Playlist entries are stored as an `obs_data_array` of `{value: "<path>"}`** — that is the layout
  `OBS_EDITABLE_LIST_TYPE_FILES` produces, so the UI and the code agree.
* **Switching shows a short gap.** The old pop-out is closed before the new one opens, so for the
  1–2 s a wallpaper takes to load, the source renders nothing. `interval_sec: 0` avoids it entirely.

### Wallpaper library scan (`src/wallpaper-scan.c`)

The properties list every installed wallpaper instead of asking for paths:

* `<steam>\steamapps\workshop\content\431960\<id>\project.json` — subscribed wallpapers.
  The workshop root is not recorded anywhere convenient, so it is inferred from absolute wallpaper
  paths inside Wallpaper Engine's own `config.json` (`…/431960/<id>/…`), with conventional Steam
  layouts on the executable's drive as a fallback.
* `<wallpaper_engine>\projects\{myprojects,defaultprojects}\<folder>\project.json` — local imports.

Each entry's display name is `title` from `project.json`; the type (`scene`, `video`, `web` …) becomes
the property's tooltip. `\uXXXX` escapes (incl. surrogate pairs) are decoded, because Steam wallpapers
use them for non-ASCII titles. A folder without a readable title falls back to its folder name.
The list is sorted case-insensitively, so the play order is stable and predictable.

Settings keys are derived from the folder (`w_<id>` / `l_<folder>`), which is stable across restarts
and re-scans. The scan is cached and invalidated when the workshop folder's mtime changes, so newly
subscribed wallpapers show up the next time the properties are opened, without restarting OBS.


### Risks / open questions

| Risk | Mitigation |
|---|---|
| WE not installed / not running | Every CLI call is fire-and-forget; missing pop-out logs a warning, source stays blank |
| Wallpaper is a `group_` spanning monitors | Fallback resolution only handles `MonitorN`; use the explicit playlist for group wallpapers |
| `closeWallpaper` is slow, so cycling stalls | Waits are bounded (2 s close, 8 s open) and happen on a worker thread, never the render thread |
| GPU cost of a second render | Pop-out is capped at `width`×`height` |
| WE changes the window class | Match by our unique title first; class is only a fallback |
| Creating an obs_source from a non-render thread | `window_capture`'s create path does no graphics work; it spawns its own capture thread |
| 100+ wallpapers make a very long checklist | Grouped under **Wallpapers**, alphabetical by title; the scan is cached and reads ~180 `project.json` files in milliseconds |
| A switch renders nothing for 1–2 s while the next wallpaper loads | Documented; use `interval_sec: 0`, or shorten by pre-loading in a second pop-out (not implemented) |

## Implementation options (context for why we built this)

| Option | Effort | Gives you | Trade-off |
|---|---|---|---|
| 0. No code | 0 | Manual pop-out + a Window Capture (WGC) source | Two things to babysit; no cycling |
| 1. OBS Lua script (`scripts/we-source.lua`) | small | Auto-open + bind, no playlist UI | Script must be running; no native source |
| **2. Native plugin (`plugin/`)** | medium | A real **Wallpaper Engine** source with a playlist and cycling | Needs building |
| 3. Native plugin + own WGC engine | large | No dependency on OBS's `window_capture` | Re-implements what OBS already does well |

Option 2 is what `plugin/` implements.
