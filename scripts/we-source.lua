--[[
  we-source.lua — keep an OBS "Window Capture (WGC)" source bound to a Wallpaper Engine pop-out window.

  Why: Wallpaper Engine's desktop wallpaper surfaces are child windows with no DWM redirection
  surface, so they capture as black. The one working route is to have WE render the wallpaper into a
  normal top-level window (-playInWindow) and capture that with Windows Graphics Capture.

  This script automates the busywork: resolve the current wallpaper from WE's config, open the
  pop-out with a unique name, create/refresh a WGC window capture bound to it, and close the pop-out
  when the script unloads.

  Install: OBS → Tools → Scripts → + → select this file.
  NOTE: unload/reload the script (Scripts → Reload) after changing settings.
]]

local obs = obslua

-- ---------------------------------------------------------------------------
-- defaults / state
-- ---------------------------------------------------------------------------
local WE_EXE = [[D:\Games\steamapps\common\wallpaper_engine\wallpaper64.exe]]
local WE_CONFIG = [[D:\Games\steamapps\common\wallpaper_engine\config.json]]

local SOURCE_NAME = "Wallpaper Engine (script)"
local WINDOW_NAME = "OBSWE-script"   -- unique per running instance
local CHECK_MS = 5000

local enabled = true
local monitor = 0
local width, height = 1920, 1080
local manual_file = ""
local follow = true

local last_file = nil
local created = false

-- ---------------------------------------------------------------------------
-- helpers
-- ---------------------------------------------------------------------------

-- Reads the currently selected wallpaper for a WE monitor straight out of config.json.
-- config.json is large and nested, so we do a tolerant text scan instead of a full parse.
-- Shape: "<user>".general.wallpaperconfig.selectedwallpapers.<"MonitorN"|"group_...">{"file":"...","playlist":{...}}
local function resolve_wallpaper(mon)
  local f = io.open(WE_CONFIG, "rb")
  if not f then return nil end
  local data = f:read("*a")
  f:close()

  -- Find the object for this monitor key. Try "MonitorN" first, then any group_ that lists it.
  local keys = { "Monitor" .. mon }
  for group in data:gmatch('"(group_%d+)"%s*:%s*%b{}') do
    keys[#keys + 1] = group
  end

  for _, key in ipairs(keys) do
    -- match the monitor key and grab the first "file" that follows it
    local start = data:find('"' .. key .. '"%s*:%s*{')
    if start then
      -- Take a bounded slice and pull the first "file" inside it.
      local slice = data:sub(start, start + 4000)
      local file = slice:match('"file"%s*:%s*"([^"]+)"')
      if file and file ~= "" and not file:match("^%s*$") then
        return file
      end
    end
  end
  return nil
end

local function we_running()
  local p = io.popen('tasklist /FI "IMAGENAME eq wallpaper64.exe" /NH')
  if not p then return false end
  local out = p:read("*a") or ""
  p:close()
  return out:find("wallpaper64.exe") ~= nil
end

local function we_cmd(args)
  local cmd = string.format('start "" "%s" -control %s', WE_EXE, args)
  os.execute(cmd)
end

local function open_popout(path)
  we_cmd(string.format(
    'openWallpaper -file "%s" -playInWindow "%s" -width %d -height %d -borderless',
    path, WINDOW_NAME, width, height))
end

local function close_popout()
  we_cmd(string.format('closeWallpaper -location "%s"', WINDOW_NAME))
end

local function apply_capture_settings(src)
  local d = obs.obs_data_create()
  obs.obs_data_set_string(d, "window", WINDOW_NAME .. ":WPEOverlappedWallpaper:wallpaper64.exe")
  obs.obs_data_set_int(d, "method", 2)          -- 2 = Modern (WGC) — required, BitBlt is black
  obs.obs_data_set_bool(d, "cursor", false)
  obs.obs_source_update(src, d)
  obs.obs_data_release(d)
end

-- Creates (or refreshes) the WGC window capture in the current scene.
local function ensure_source()
  local src = obs.obs_get_source_by_name(SOURCE_NAME)
  if src then
    apply_capture_settings(src)
    obs.obs_source_release(src)
    return
  end

  local scene_source = obs.obs_frontend_get_current_scene()
  if not scene_source then return end
  local scene = obs.obs_scene_from_source(scene_source)

  local d = obs.obs_data_create()
  obs.obs_data_set_string(d, "window", WINDOW_NAME .. ":WPEOverlappedWallpaper:wallpaper64.exe")
  obs.obs_data_set_int(d, "method", 2)
  obs.obs_data_set_bool(d, "cursor", false)

  src = obs.obs_source_create("window_capture", SOURCE_NAME, d, nil)
  if src then
    obs.obs_scene_add(scene, src)
    obs.obs_source_release(src)
  end
  obs.obs_data_release(d)
  obs.obs_source_release(scene_source)
  created = true
end

-- ---------------------------------------------------------------------------
-- main loop
-- ---------------------------------------------------------------------------
local function tick()
  if not enabled then return end
  if not we_running() then return end

  local path = manual_file
  if path == "" then path = resolve_wallpaper(monitor) end
  if not path then return end

  if path ~= last_file then
    last_file = path
    if follow or not created then
      open_popout(path)
      ensure_source()
    end
  elseif not follow then
    ensure_source()
  end
end

-- ---------------------------------------------------------------------------
-- script interface
-- ---------------------------------------------------------------------------
function script_description()
  return "Captures the current Wallpaper Engine wallpaper (wallpaper only, no icons/windows) by "
      .. "opening it in a Wallpaper Engine pop-out window and binding a WGC Window Capture to it."
end

function script_properties()
  local props = obs.obs_properties_create()
  obs.obs_properties_add_bool(props, "enabled", "Enabled")
  obs.obs_properties_add_int(props, "monitor", "Wallpaper Engine monitor (0 = first)", 0, 15, 1)
  obs.obs_properties_add_int(props, "width", "Pop-out width", 320, 7680, 2)
  obs.obs_properties_add_int(props, "height", "Pop-out height", 240, 4320, 2)
  obs.obs_properties_add_text(props, "manual_file", "Wallpaper file (blank = use monitor)", obs.OBS_TEXT_DEFAULT)
  obs.obs_properties_add_bool(props, "follow", "Follow wallpaper changes")
  return props
end

function script_defaults(settings)
  obs.obs_data_set_default_bool(settings, "enabled", true)
  obs.obs_data_set_default_int(settings, "monitor", 0)
  obs.obs_data_set_default_int(settings, "width", 1920)
  obs.obs_data_set_default_int(settings, "height", 1080)
  obs.obs_data_set_default_bool(settings, "follow", true)
end

function script_update(settings)
  enabled = obs.obs_data_get_bool(settings, "enabled")
  monitor = obs.obs_data_get_int(settings, "monitor")
  width = obs.obs_data_get_int(settings, "width")
  height = obs.obs_data_get_int(settings, "height")
  manual_file = obs.obs_data_get_string(settings, "manual_file") or ""
  follow = obs.obs_data_get_bool(settings, "follow")
end

function script_load(settings)
  if not we_running() then
    obs.script_log(obs.LOG_WARNING, "Wallpaper Engine (wallpaper64.exe) is not running.")
    return
  end
  tick()
  obs.timer_add(tick, CHECK_MS)
end

function script_unload()
  obs.timer_remove(tick)
  close_popout()
  if created then
    local src = obs.obs_get_source_by_name(SOURCE_NAME)
    if src then
      obs.obs_source_remove(src)
      obs.obs_source_release(src)
    end
  end
end
