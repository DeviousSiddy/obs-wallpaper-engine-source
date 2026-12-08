/*
 * obs-wallpaper-engine-source
 *
 * An OBS source that shows the current Wallpaper Engine wallpaper with no desktop icons and no
 * other windows.
 *
 * Why it is built this way (see docs/research.md):
 *   Wallpaper Engine's real wallpaper surfaces are child HWNDs inside explorer's WorkerW, using
 *   DirectComposition + WS_EX_NOREDIRECTIONBITMAP. BitBlt, WGC and Game Capture all return black for
 *   them. The only working route is WE's own CLI, which can render a wallpaper into a normal
 *   top-level window:
 *
 *       wallpaper64.exe -control openWallpaper -file <path> -playInWindow <name> -width W -height H
 *
 *   ...and THAT window is capturable with WGC.
 *
 * This plugin therefore orchestrates the pop-out window and delegates capture to an internal,
 * private `window_capture` source (so we reuse OBS's maintained WGC implementation instead of
 * re-implementing Windows Graphics Capture).
 *
 * STATUS: scaffold. Compiles in principle against libobs but has not been built/tested yet.
 */

#include <obs-module.h>
#include <util/platform.h>
#include <windows.h>

#include <stdio.h>
#include <string.h>

#define SETTING_MONITOR "monitor"
#define SETTING_FILE "file"
#define SETTING_WIDTH "width"
#define SETTING_HEIGHT "height"
#define SETTING_FOLLOW "follow"
#define SETTING_WE_EXE "we_exe"

#define WE_EXE_DEFAULT "D:\\Games\\steamapps\\common\\wallpaper_engine\\wallpaper64.exe"
#define WPE_CLASS "WPEOverlappedWallpaper"

struct we_source {
	obs_source_t *source;
	obs_source_t *capture; /* private window_capture */

	char exe[MAX_PATH];
	char file[MAX_PATH]; /* resolved wallpaper path */
	char window_name[96];

	int monitor;
	int width;
	int height;
	bool follow;

	uint64_t cfg_mtime;
	bool started;
};

/* ---------------------------------------------------------------------------------------------- */
/* Wallpaper Engine helpers                                                                       */
/* ---------------------------------------------------------------------------------------------- */

/* Runs `wallpaper64.exe -control <args>` without waiting for it. */
static void we_control(const char *exe, const char *args)
{
	wchar_t wexe[MAX_PATH];
	wchar_t wargs[1024];
	MultiByteToWideChar(CP_UTF8, 0, exe, -1, wexe, MAX_PATH);
	MultiByteToWideChar(CP_UTF8, 0, args, -1, wargs, 1024);

	wchar_t cmdline[1400];
	_snwprintf(cmdline, 1400, L"\"%s\" -control %s", wexe, wargs);

	STARTUPINFOW si = {0};
	PROCESS_INFORMATION pi = {0};
	si.cb = sizeof(si);
	if (CreateProcessW(NULL, cmdline, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, NULL, &si, &pi)) {
		CloseHandle(pi.hProcess);
		CloseHandle(pi.hThread);
	}
}

/*
 * Reads the selected wallpaper for a WE monitor out of config.json.
 *
 * Shape:
 *   <user>.general.wallpaperconfig.selectedwallpapers.<"MonitorN"|"group_...">.file
 *
 * `wallpaper64.exe -control getWallpaper` would be nicer, but it writes through the console API and
 * is not readable through pipes or redirection (verified), so we read the config instead.
 */
static bool we_resolve_wallpaper(const char *exe, int monitor, char *out, size_t out_len)
{
	char *cfg_path = NULL;
	char *slash = strrchr(exe, '\\');
	if (!slash)
		return false;
	size_t dir_len = (size_t)(slash - exe) + 1;
	cfg_path = bzalloc(dir_len + 16);
	memcpy(cfg_path, exe, dir_len);
	strcat(cfg_path, "config.json");

	char *data = os_quick_read_utf8_file(cfg_path);
	bfree(cfg_path);
	if (!data)
		return false;

	char key[32];
	snprintf(key, sizeof(key), "\"Monitor%d\"", monitor);

	char *pos = strstr(data, key);
	bool ok = false;
	if (pos) {
		char *file_pos = strstr(pos, "\"file\"");
		if (file_pos) {
			char *q1 = strchr(file_pos, ':');
			if (q1) {
				q1 = strchr(q1, '"');
				if (q1) {
					char *q2 = strchr(q1 + 1, '"');
					if (q2 && (size_t)(q2 - q1 - 1) < out_len) {
						size_t n = (size_t)(q2 - q1 - 1);
						memcpy(out, q1 + 1, n);
						out[n] = 0;
						ok = n > 0;
					}
				}
			}
		}
	}

	bfree(data);
	return ok;
}

static HWND we_find_popout(const char *title)
{
	wchar_t wtitle[128];
	MultiByteToWideChar(CP_UTF8, 0, title, -1, wtitle, 128);
	HWND hwnd = FindWindowW(NULL, wtitle);
	if (hwnd)
		return hwnd;

	/* fall back: any WPEOverlappedWallpaper window with our title */
	wchar_t wclass[64];
	MultiByteToWideChar(CP_UTF8, 0, WPE_CLASS, -1, wclass, 64);
	return FindWindowW(wclass, wtitle);
}

static bool we_wait_for_popout(const char *title, int timeout_ms)
{
	for (int waited = 0; waited < timeout_ms; waited += 50) {
		if (we_find_popout(title))
			return true;
		os_sleep_ms(50);
	}
	return false;
}

/* Keeps the pop-out on screen (WE pauses when it is minimised/off-screen) but out of the way. */
static void we_park_window(HWND hwnd)
{
	SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
}

/* ---------------------------------------------------------------------------------------------- */
/* nested capture management                                                                      */
/* ---------------------------------------------------------------------------------------------- */

static void we_destroy_capture(struct we_source *ctx)
{
	if (ctx->capture) {
		obs_source_dec_active(ctx->capture);
		obs_source_dec_showing(ctx->capture);
		obs_source_release(ctx->capture);
		ctx->capture = NULL;
	}
}

static void we_create_capture(struct we_source *ctx)
{
	char window[512];
	snprintf(window, sizeof(window), "%s:%s:wallpaper64.exe", ctx->window_name, WPE_CLASS);

	obs_data_t *settings = obs_data_create();
	obs_data_set_string(settings, "window", window);
	obs_data_set_int(settings, "method", 2); /* 2 = Modern (WGC). BitBlt and game capture are black. */
	obs_data_set_bool(settings, "cursor", false);

	ctx->capture = obs_source_create_private("window_capture", "we_capture_internal", settings);
	obs_data_release(settings);

	if (ctx->capture) {
		obs_source_inc_showing(ctx->capture);
		obs_source_inc_active(ctx->capture);
	}
}

static void we_stop(struct we_source *ctx)
{
	if (!ctx->started)
		return;

	we_destroy_capture(ctx);

	char args[256];
	snprintf(args, sizeof(args), "closeWallpaper -location \"%s\"", ctx->window_name);
	we_control(ctx->exe, args);
	ctx->started = false;
}

static void we_start(struct we_source *ctx)
{
	if (ctx->started)
		return;

	char path[MAX_PATH];
	path[0] = 0;
	if (ctx->file[0]) {
		snprintf(path, sizeof(path), "%s", ctx->file);
	} else if (!we_resolve_wallpaper(ctx->exe, ctx->monitor, path, sizeof(path))) {
		blog(LOG_WARNING, "[wallpaper-engine] could not resolve a wallpaper for monitor %d", ctx->monitor);
		return;
	}

	char args[1024];
	snprintf(args, sizeof(args),
		 "openWallpaper -file \"%s\" -playInWindow \"%s\" -width %d -height %d -borderless", path,
		 ctx->window_name, ctx->width, ctx->height);
	we_control(ctx->exe, args);

	if (!we_wait_for_popout(ctx->window_name, 5000)) {
		blog(LOG_WARNING, "[wallpaper-engine] pop-out window '%s' did not appear", ctx->window_name);
		return;
	}

	HWND hwnd = we_find_popout(ctx->window_name);
	if (hwnd)
		we_park_window(hwnd);

	we_create_capture(ctx);
	ctx->started = true;
}

/* ---------------------------------------------------------------------------------------------- */
/* obs_source_info                                                                                */
/* ---------------------------------------------------------------------------------------------- */

static void we_update(void *data, obs_data_t *settings);

static const char *we_get_name(void *unused)
{
	UNUSED_PARAMETER(unused);
	return obs_module_text("WallpaperEngineSource");
}

static void *we_create(obs_data_t *settings, obs_source_t *source){
	struct we_source *ctx = bzalloc(sizeof(*ctx));
	ctx->source = source;

	/* one unique window name per source instance */
	snprintf(ctx->window_name, sizeof(ctx->window_name), "OBSWE-%08x", (unsigned)GetTickCount());

	we_update(ctx, settings);
	return ctx;
}

static void we_update(void *data, obs_data_t *settings)
{
	struct we_source *ctx = data;

	const char *exe = obs_data_get_string(settings, SETTING_WE_EXE);
	if (!exe || !*exe)
		exe = WE_EXE_DEFAULT;
	strncpy(ctx->exe, exe, sizeof(ctx->exe) - 1);

	const char *file = obs_data_get_string(settings, SETTING_FILE);
	strncpy(ctx->file, file ? file : "", sizeof(ctx->file) - 1);

	ctx->monitor = (int)obs_data_get_int(settings, SETTING_MONITOR);
	ctx->width = (int)obs_data_get_int(settings, SETTING_WIDTH);
	ctx->height = (int)obs_data_get_int(settings, SETTING_HEIGHT);
	ctx->follow = obs_data_get_bool(settings, SETTING_FOLLOW);

	if (ctx->width <= 0)
		ctx->width = 1920;
	if (ctx->height <= 0)
		ctx->height = 1080;

	/* settings changed -> re-open the pop-out cleanly */
	we_stop(ctx);
}

static void we_destroy(void *data)
{
	struct we_source *ctx = data;
	we_stop(ctx);
	bfree(ctx);
}

static void we_render(void *data, gs_effect_t *effect)
{
	struct we_source *ctx = data;
	UNUSED_PARAMETER(effect);

	if (!ctx->started)
		we_start(ctx);

	if (ctx->capture)
		obs_source_video_render(ctx->capture);
}

static uint32_t we_get_width(void *data)
{
	struct we_source *ctx = data;
	return (uint32_t)ctx->width;
}

static uint32_t we_get_height(void *data)
{
	struct we_source *ctx = data;
	return (uint32_t)ctx->height;
}

static void we_get_defaults(obs_data_t *settings)
{
	obs_data_set_default_string(settings, SETTING_WE_EXE, WE_EXE_DEFAULT);
	obs_data_set_default_int(settings, SETTING_MONITOR, 0);
	obs_data_set_default_int(settings, SETTING_WIDTH, 1920);
	obs_data_set_default_int(settings, SETTING_HEIGHT, 1080);
	obs_data_set_default_bool(settings, SETTING_FOLLOW, true);
}

static obs_properties_t *we_get_properties(void *data)
{
	UNUSED_PARAMETER(data);
	obs_properties_t *props = obs_properties_create();

	obs_properties_add_path(props, SETTING_WE_EXE, obs_module_text("WallpaperEngineExe"),
				OBS_PATH_FILE, "wallpaper64.exe", NULL);
	obs_properties_add_int(props, SETTING_MONITOR, obs_module_text("Monitor"), 0, 15, 1);
	obs_properties_add_path(props, SETTING_FILE, obs_module_text("WallpaperFile"), OBS_PATH_FILE,
				"*.json;*.mp4;*.webm;*.html;*.pkg", NULL);
	obs_properties_add_int(props, SETTING_WIDTH, obs_module_text("Width"), 320, 7680, 2);
	obs_properties_add_int(props, SETTING_HEIGHT, obs_module_text("Height"), 240, 4320, 2);
	obs_properties_add_bool(props, SETTING_FOLLOW, obs_module_text("FollowWallpaperChanges"));
	return props;
}

struct obs_source_info wallpaper_engine_source_info = {
	.id = "wallpaper_engine_source",
	.type = OBS_SOURCE_TYPE_INPUT,
	.output_flags = OBS_SOURCE_VIDEO | OBS_SOURCE_CUSTOM_DRAW,
	.get_name = we_get_name,
	.create = we_create,
	.destroy = we_destroy,
	.update = we_update,
	.get_defaults = we_get_defaults,
	.get_properties = we_get_properties,
	.video_render = we_render,
	.get_width = we_get_width,
	.get_height = we_get_height,
};

OBS_DECLARE_MODULE()
OBS_MODULE_USE_DEFAULT_LOCALE("obs-wallpaper-engine-source", "en-US")

bool obs_module_load(void)
{
	obs_register_source(&wallpaper_engine_source_info);
	blog(LOG_INFO, "[wallpaper-engine] source registered");
	return true;
}
