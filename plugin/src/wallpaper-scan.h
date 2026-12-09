#pragma once

#include <stdbool.h>
#include <stddef.h>

/* One wallpaper discovered on disk. */
struct we_wallpaper {
	char *key;   /* stable obs_data property name, e.g. "w_819065361" */
	char *title; /* display name, from project.json */
	char *type;  /* scene / video / web / application */
	char *path;  /* absolute path to project.json */
};

struct we_scan {
	struct we_wallpaper *items;
	size_t count;
	char root[1024]; /* Wallpaper Engine workshop wallpapers folder */
	bool valid;
};

/* Enumerates installed Wallpaper Engine wallpapers. Cached; rescans when the
 * workshop folder changes or when `force` is true. Returns a borrowed pointer. */
const struct we_scan *we_scan_get(const char *we_exe, bool force);

/* Frees the cache (call on module unload). */
void we_scan_free_global(void);
