/*
 * obs-wallpaper-engine-source
 *
 * An OBS source that shows Wallpaper Engine wallpapers with no desktop icons and no other windows,
 * and cycles through a list of wallpapers you pick.
 *
 * Why it works this way (see docs/research.md):
 *   Wallpaper Engine's real wallpaper surfaces are child HWNDs inside explorer's WorkerW, presented
 *   via DirectComposition + WS_EX_NOREDIRECTIONBITMAP. BitBlt, WGC and Game Capture all return black
 *   for them (measured). The only working route is WE's own CLI, which renders a wallpaper into a
 *   normal top-level window:
 *
 *       wallpaper64.exe -control openWallpaper -file <path> -playInWindow <name> -width W -height H
 *
 *   ...and THAT window is capturable with Windows Graphics Capture.
 *
 * So this plugin orchestrates the pop-out window (open / cycle / close) and delegates capture to an
 * internal, private `window_capture` source, reusing OBS's maintained WGC implementation.
 */

#include <obs-module.h>
#include <util/bmem.h>
#include <util/platform.h>
#include <util/threading.h>
#include <windows.h>

#include "wallpaper-scan.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SETTING_PLAYLIST "playlist"
#define SETTING_MANUAL_FILE "manual_file"
#define SETTING_MONITOR "monitor"
#define SETTING_WIDTH "width"
#define SETTING_HEIGHT "height"
#define SETTING_INTERVAL "interval_sec"
#define SETTING_SHUFFLE "shuffle"
#define SETTING_WE_EXE "we_exe"

#define WE_EXE_DEFAULT "D:\\Games\\steamapps\\common\\wallpaper_engine\\wallpaper64.exe"
#define WPE_CLASS "WPEOverlappedWallpaper"
#define MAX_PATH_LEN 1024
#define TICK_MS 120

struct we_source {
	obs_source_t *source;
	obs_source_t *capture; /* private window_capture */

	char exe[MAX_PATH_LEN];
	char window_name[96];

	/* playlist */
	char **items;
	size_t item_count;
	size_t item_index;
	bool shuffle;
	int interval_sec;

	int monitor;
	int width;
	int height;

	/* worker */
	pthread_t worker;
	pthread_mutex_t lock;
	bool stop;
	bool restart;
	bool running;
};

/* ---------------------------------------------------------------------------------------------- */
/* Wallpaper Engine process helpers                                                               */
/* ---------------------------------------------------------------------------------------------- */

static void run_we_control(const char *exe, const char *fmt, ...)
{
	char args[2048];
	va_list ap;
	va_start(ap, fmt);
	vsnprintf(args, sizeof(args), fmt, ap);
	va_end(ap);

	wchar_t wexe[MAX_PATH_LEN];
	wchar_t wargs[2048];
	MultiByteToWideChar(CP_UTF8, 0, exe, -1, wexe, MAX_PATH_LEN);
	MultiByteToWideChar(CP_UTF8, 0, args, -1, wargs, 2048);

	wchar_t cmdline[4096];
	_snwprintf(cmdline, 4096, L"\"%s\" -control %s", wexe, wargs);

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
 * `wallpaper64.exe -control getWallpaper` writes through the console API and is not readable via
 * pipes/redirection (verified), so we read the config instead.
 */
static bool we_resolve_wallpaper(const char *exe, int monitor, char *out, size_t out_len)
{
	const char *slash = strrchr(exe, '\\');
	if (!slash)
		return false;

	size_t dir_len = (size_t)(slash - exe) + 1;
	char *cfg_path = bzalloc(dir_len + 16);
	memcpy(cfg_path, exe, dir_len);
	strcat(cfg_path, "config.json");

	char *data = os_quick_read_utf8_file(cfg_path);
	bfree(cfg_path);
	if (!data)
		return false;

	char key[32];
	snprintf(key, sizeof(key), "\"Monitor%d\"", monitor);

	bool ok = false;
	char *pos = strstr(data, key);
	if (pos) {
		char *file_pos = strstr(pos, "\"file\"");
		if (file_pos) {
			char *colon = strchr(file_pos, ':');
			char *q1 = colon ? strchr(colon, '"') : NULL;
			if (q1) {
				char *q2 = strchr(q1 + 1, '"');
				if (q2) {
					size_t n = (size_t)(q2 - q1 - 1);
					if (n > 0 && n < out_len) {
						memcpy(out, q1 + 1, n);
						out[n] = 0;
						ok = true;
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
	wchar_t wtitle[256];
	MultiByteToWideChar(CP_UTF8, 0, title, -1, wtitle, 256);

	HWND hwnd = FindWindowW(NULL, wtitle);
	if (hwnd)
		return hwnd;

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

static bool we_wait_for_close(const char *title, int timeout_ms)
{
	for (int waited = 0; waited < timeout_ms; waited += 50) {
		if (!we_find_popout(title))
			return true;
		os_sleep_ms(50);
	}
	return false;
}

/* WE pauses rendering when the pop-out is minimised or off-screen, so keep it on screen but flush. */
static void we_park_window(HWND hwnd)
{
	SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
}

/* ---------------------------------------------------------------------------------------------- */
/* nested capture                                                                                 */
/* ---------------------------------------------------------------------------------------------- */

static void destroy_capture(struct we_source *ctx)
{
	obs_source_t *cap = NULL;

	/* The render thread may be drawing the capture right now; it holds its own reference. */
	pthread_mutex_lock(&ctx->lock);
	cap = ctx->capture;
	ctx->capture = NULL;
	pthread_mutex_unlock(&ctx->lock);

	if (cap) {
		obs_source_dec_active(cap);
		obs_source_dec_showing(cap);
		obs_source_release(cap);
	}
}

static void create_capture(struct we_source *ctx)
{
	char window[512];
	snprintf(window, sizeof(window), "%s:%s:wallpaper64.exe", ctx->window_name, WPE_CLASS);

	obs_data_t *settings = obs_data_create();
	obs_data_set_string(settings, "window", window);
	obs_data_set_int(settings, "method", 2); /* Modern (WGC). BitBlt / game capture are black. */
	obs_data_set_bool(settings, "cursor", false);

	obs_source_t *cap = obs_source_create_private("window_capture", "we_capture_internal", settings);
	obs_data_release(settings);

	if (!cap) {
		blog(LOG_ERROR, "[wallpaper-engine] could not create internal window_capture");
		return;
	}

	obs_source_inc_showing(cap);
	obs_source_inc_active(cap);

	pthread_mutex_lock(&ctx->lock);
	obs_source_t *prev = ctx->capture;
	ctx->capture = cap;
	pthread_mutex_unlock(&ctx->lock);

	if (prev) {
		obs_source_dec_active(prev);
		obs_source_dec_showing(prev);
		obs_source_release(prev);
	}
}

/* ---------------------------------------------------------------------------------------------- */
/* playlist                                                                                       */
/* ---------------------------------------------------------------------------------------------- */

static void clear_playlist(struct we_source *ctx)
{
	for (size_t i = 0; i < ctx->item_count; i++)
		bfree(ctx->items[i]);
	bfree(ctx->items);
	ctx->items = NULL;
	ctx->item_count = 0;
	ctx->item_index = 0;
}

static void playlist_push(struct we_source *ctx, const char *value)
{
	ctx->items = brealloc(ctx->items, sizeof(char *) * (ctx->item_count + 1));
	ctx->items[ctx->item_count++] = bstrdup(value);
}

static bool playlist_has(struct we_source *ctx, const char *value)
{
	for (size_t i = 0; i < ctx->item_count; i++) {
		if (_stricmp(ctx->items[i], value) == 0)
			return true;
	}
	return false;
}

/*
 * Builds the playlist from, in order:
 *   1. wallpapers ticked in the library checklist (alphabetical, as listed)
 *   2. extra files added to the editable list
 *   3. the single fallback file, or the monitor's current wallpaper
 */
static void build_playlist(struct we_source *ctx, obs_data_t *settings)
{
	clear_playlist(ctx);

	const struct we_scan *scan = we_scan_get(ctx->exe, false);
	for (size_t i = 0; i < scan->count; i++) {
		const struct we_wallpaper *w = &scan->items[i];
		if (obs_data_get_bool(settings, w->key) && !playlist_has(ctx, w->path))
			playlist_push(ctx, w->path);
	}

	obs_data_array_t *arr = obs_data_get_array(settings, SETTING_PLAYLIST);
	if (arr) {
		size_t count = obs_data_array_count(arr);
		for (size_t i = 0; i < count; i++) {
			obs_data_t *item = obs_data_array_item(arr, i);
			const char *value = obs_data_get_string(item, "value");
			if (value && *value && !playlist_has(ctx, value))
				playlist_push(ctx, value);
			obs_data_release(item);
		}
		obs_data_array_release(arr);
	}

	if (ctx->item_count > 0)
		return;

	const char *manual = obs_data_get_string(settings, SETTING_MANUAL_FILE);
	if (manual && *manual) {
		playlist_push(ctx, manual);
		return;
	}

	char resolved[MAX_PATH_LEN];
	resolved[0] = 0;
	if (we_resolve_wallpaper(ctx->exe, ctx->monitor, resolved, sizeof(resolved)))
		playlist_push(ctx, resolved);
}

/* Next entry: sequential, or a random one that is not the current entry. */
static const char *pick_next(struct we_source *ctx, bool advance)
{
	if (ctx->item_count == 0)
		return NULL;

	if (!advance || ctx->item_count == 1)
		return ctx->items[ctx->item_index];

	if (ctx->shuffle) {
		size_t candidate;
		do {
			candidate = (size_t)rand() % ctx->item_count;
		} while (candidate == ctx->item_index);
		ctx->item_index = candidate;
	} else {
		ctx->item_index = (ctx->item_index + 1) % ctx->item_count;
	}
	return ctx->items[ctx->item_index];
}

/* ---------------------------------------------------------------------------------------------- */
/* pop-out swap                                                                                   */
/* ---------------------------------------------------------------------------------------------- */

static void swap_wallpaper(struct we_source *ctx, const char *path)
{
	/* Snapshot the settings: the properties dialog can change them while the worker runs. */
	char exe[sizeof(ctx->exe)];
	char window[sizeof(ctx->window_name)];
	int width, height;

	pthread_mutex_lock(&ctx->lock);
	memcpy(exe, ctx->exe, sizeof(exe));
	memcpy(window, ctx->window_name, sizeof(window));
	width = ctx->width;
	height = ctx->height;
	pthread_mutex_unlock(&ctx->lock);

	destroy_capture(ctx);

	/* Only pay the teardown wait when a pop-out is actually up (it can take ~2 s). */
	if (we_find_popout(window)) {
		run_we_control(exe, "closeWallpaper -location \"%s\"", window);
		we_wait_for_close(window, 2000);
	}

	run_we_control(exe,
		       "openWallpaper -file \"%s\" -playInWindow \"%s\" -width %d -height %d -borderless",
		       path, window, width, height);

	if (!we_wait_for_popout(window, 8000)) {
		blog(LOG_WARNING, "[wallpaper-engine] pop-out '%s' did not appear for %s", window, path);
		return;
	}

	HWND hwnd = we_find_popout(window);
	if (hwnd)
		we_park_window(hwnd);

	create_capture(ctx);
}

/* ---------------------------------------------------------------------------------------------- */
/* worker: owns the pop-out and cycles the playlist                                               */
/* ---------------------------------------------------------------------------------------------- */

static void *worker_main(void *data)
{
	struct we_source *ctx = data;
	bool first = true;
	uint64_t next_switch_ns = 0;

	for (;;) {
		pthread_mutex_lock(&ctx->lock);

		if (ctx->stop) {
			pthread_mutex_unlock(&ctx->lock);
			break;
		}

		if (ctx->restart) {
			ctx->restart = false;
			first = true;
		}

		bool due = false;
		if (ctx->item_count > 0) {
			if (first)
				due = true;
			else if (ctx->interval_sec > 0 && os_gettime_ns() >= next_switch_ns)
				due = true;
		}

		char *path = NULL;
		if (due) {
			const char *chosen = pick_next(ctx, !first);
			if (chosen)
				path = bstrdup(chosen);
			first = false;
			next_switch_ns = os_gettime_ns() + (uint64_t)ctx->interval_sec * 1000000000ULL;
		}

		pthread_mutex_unlock(&ctx->lock);

		if (path) {
			swap_wallpaper(ctx, path);
			bfree(path);
		} else {
			os_sleep_ms(TICK_MS);
		}
	}
	return NULL;
}

static void start_worker(struct we_source *ctx)
{
	if (ctx->running)
		return;

	ctx->stop = false;
	ctx->restart = true;

	if (pthread_create(&ctx->worker, NULL, worker_main, ctx) == 0)
		ctx->running = true;
	else
		blog(LOG_ERROR, "[wallpaper-engine] failed to start worker thread");
}

static void stop_worker(struct we_source *ctx)
{
	if (!ctx->running)
		return;

	pthread_mutex_lock(&ctx->lock);
	ctx->stop = true;
	pthread_mutex_unlock(&ctx->lock);

	pthread_join(ctx->worker, NULL);
	ctx->running = false;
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

static void *we_create(obs_data_t *settings, obs_source_t *source)
{
	struct we_source *ctx = bzalloc(sizeof(*ctx));
	ctx->source = source;

	/* unique window name per source instance */
	snprintf(ctx->window_name, sizeof(ctx->window_name), "OBSWE-%08x", (unsigned)GetTickCount());

	pthread_mutex_init(&ctx->lock, NULL);
	srand((unsigned)GetTickCount());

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
	ctx->exe[sizeof(ctx->exe) - 1] = 0;

	int width = (int)obs_data_get_int(settings, SETTING_WIDTH);
	int height = (int)obs_data_get_int(settings, SETTING_HEIGHT);

	pthread_mutex_lock(&ctx->lock);
	ctx->monitor = (int)obs_data_get_int(settings, SETTING_MONITOR);
	ctx->width = width > 0 ? width : 1920;
	ctx->height = height > 0 ? height : 1080;
	ctx->interval_sec = (int)obs_data_get_int(settings, SETTING_INTERVAL);
	ctx->shuffle = obs_data_get_bool(settings, SETTING_SHUFFLE);

	build_playlist(ctx, settings);
	ctx->restart = true;
	pthread_mutex_unlock(&ctx->lock);

	start_worker(ctx);
}

static void we_destroy(void *data)
{
	struct we_source *ctx = data;

	stop_worker(ctx);
	destroy_capture(ctx);
	run_we_control(ctx->exe, "closeWallpaper -location \"%s\"", ctx->window_name);
	clear_playlist(ctx);
	pthread_mutex_destroy(&ctx->lock);
	bfree(ctx);
}

static void we_render(void *data, gs_effect_t *effect)
{
	struct we_source *ctx = data;
	obs_source_t *cap = NULL;
	UNUSED_PARAMETER(effect);

	/* A swap on the worker thread can release the capture mid-frame; take a reference first. */
	pthread_mutex_lock(&ctx->lock);
	if (ctx->capture)
		cap = obs_source_get_ref(ctx->capture);
	pthread_mutex_unlock(&ctx->lock);

	if (cap) {
		obs_source_video_render(cap);
		obs_source_release(cap);
	}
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
	obs_data_set_default_int(settings, SETTING_INTERVAL, 0);
	obs_data_set_default_bool(settings, SETTING_SHUFFLE, false);
}

static obs_properties_t *we_get_properties(void *data)
{
	struct we_source *ctx = data;
	const char *exe = (ctx && ctx->exe[0]) ? ctx->exe : WE_EXE_DEFAULT;

	const struct we_scan *scan = we_scan_get(exe, false);

	obs_properties_t *props = obs_properties_create();

	/* Discovered wallpapers, as a checklist. Ticked entries make up the playlist. */
	obs_properties_t *library = obs_properties_create();
	if (scan->count == 0) {
		obs_properties_add_text(library, "library_none", obs_module_text("NoWallpapers"),
					OBS_TEXT_INFO);
	} else {
		for (size_t i = 0; i < scan->count; i++) {
			const struct we_wallpaper *w = &scan->items[i];
			obs_property_t *p = obs_properties_add_bool(library, w->key, w->title);
			if (w->type[0])
				obs_property_set_long_description(p, w->type);
		}
	}
	obs_properties_add_group(props, "library", obs_module_text("Library"), OBS_GROUP_NORMAL,
				 library);

	char info[1200];
	if (scan->count > 0 && scan->root[0]) {
		snprintf(info, sizeof(info), "%zu %s\n%s", scan->count,
			 obs_module_text("WallpapersFound"), scan->root);
	} else {
		snprintf(info, sizeof(info), "%s", obs_module_text("WallpapersFoundNone"));
	}
	obs_properties_add_text(props, "library_info", info, OBS_TEXT_INFO);

	obs_properties_add_int(props, SETTING_INTERVAL, obs_module_text("Interval"), 0, 86400, 1);
	obs_properties_add_bool(props, SETTING_SHUFFLE, obs_module_text("Shuffle"));

	obs_property_t *playlist = obs_properties_add_editable_list(
		props, SETTING_PLAYLIST, obs_module_text("Playlist"), OBS_EDITABLE_LIST_TYPE_FILES,
		"*.json *.mp4 *.webm *.html *.pkg", NULL);
	obs_property_set_long_description(playlist, obs_module_text("PlaylistHint"));

	obs_properties_t *fallback = obs_properties_create();
	obs_properties_add_text(fallback, SETTING_MANUAL_FILE, obs_module_text("WallpaperFile"),
				OBS_TEXT_DEFAULT);
	obs_properties_add_int(fallback, SETTING_MONITOR, obs_module_text("Monitor"), 0, 15, 1);
	obs_properties_add_group(props, "fallback", obs_module_text("Fallback"),
				 OBS_GROUP_NORMAL, fallback);

	obs_properties_add_int(props, SETTING_WIDTH, obs_module_text("Width"), 320, 7680, 2);
	obs_properties_add_int(props, SETTING_HEIGHT, obs_module_text("Height"), 240, 4320, 2);
	obs_properties_add_path(props, SETTING_WE_EXE, obs_module_text("WallpaperEngineExe"),
				OBS_PATH_FILE, "wallpaper64.exe", NULL);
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

void obs_module_unload(void)
{
	we_scan_free_global();
}
