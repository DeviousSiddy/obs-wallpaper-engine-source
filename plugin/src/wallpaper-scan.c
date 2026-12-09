/*
 * Finds the Wallpaper Engine wallpapers installed on this machine so the source's properties can show
 * them as a checklist instead of making the user hunt for file paths.
 *
 * Two places hold wallpapers:
 *   <steam>\steamapps\workshop\content\431960\<appid>\project.json        (subscribed / downloaded)
 *   <wallpaper_engine>\projects\{myprojects,defaultprojects}\<name>\project.json
 *
 * The workshop root is not stored anywhere obvious, so it is inferred from the absolute wallpaper
 * paths Wallpaper Engine writes into its own config.json. If that fails, a few conventional Steam
 * locations on the same drive as wallpaper64.exe are probed.
 */

#include "wallpaper-scan.h"

#include <obs-module.h>
#include <util/bmem.h>
#include <util/platform.h>
#include <windows.h>

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#define MAXP 1024

static struct we_scan g_scan;
static bool g_scanned = false;
static uint64_t g_stamp = 0;
static char g_exe[MAXP];

/* ---------------------------------------------------------------------------------------------- */
/* small helpers                                                                                  */
/* ---------------------------------------------------------------------------------------------- */

static wchar_t *to_wide(const char *s)
{
	wchar_t *w = NULL;
	if (!s || !*s)
		return NULL;
	if (os_utf8_to_wcs_ptr(s, strlen(s), &w) == 0 || !w)
		return NULL;
	return w;
}

static char *to_utf8(const wchar_t *w)
{
	char *s = NULL;
	size_t len = wcslen(w);
	if (len == 0)
		return NULL;
	if (os_wcs_to_utf8_ptr(w, len, &s) == 0 || !s)
		return NULL;
	return s;
}

/* Last-write timestamp of a directory, used to notice newly subscribed wallpapers. */
static uint64_t dir_stamp(const char *path)
{
	wchar_t *w = to_wide(path);
	if (!w)
		return 0;

	WIN32_FILE_ATTRIBUTE_DATA fad;
	uint64_t stamp = 0;
	if (GetFileAttributesExW(w, GetFileExInfoStandard, &fad))
		stamp = ((uint64_t)fad.ftLastWriteTime.dwHighDateTime << 32) |
			(uint64_t)fad.ftLastWriteTime.dwLowDateTime;

	bfree(w);
	return stamp;
}

/* ---------------------------------------------------------------------------------------------- */
/* tolerant JSON string reading                                                                   */
/* ---------------------------------------------------------------------------------------------- */

static int hexval(char c)
{
	if (c >= '0' && c <= '9')
		return c - '0';
	if (c >= 'a' && c <= 'f')
		return c - 'a' + 10;
	if (c >= 'A' && c <= 'F')
		return c - 'A' + 10;
	return -1;
}

static size_t put_utf8(char *out, size_t n, size_t cap, unsigned code)
{
	if (code < 0x80) {
		if (n + 1 < cap)
			out[n++] = (char)code;
	} else if (code < 0x800) {
		if (n + 2 < cap) {
			out[n++] = (char)(0xC0 | (code >> 6));
			out[n++] = (char)(0x80 | (code & 0x3F));
		}
	} else if (code < 0x10000) {
		if (n + 3 < cap) {
			out[n++] = (char)(0xE0 | (code >> 12));
			out[n++] = (char)(0x80 | ((code >> 6) & 0x3F));
			out[n++] = (char)(0x80 | (code & 0x3F));
		}
	} else {
		if (n + 4 < cap) {
			out[n++] = (char)(0xF0 | (code >> 18));
			out[n++] = (char)(0x80 | ((code >> 12) & 0x3F));
			out[n++] = (char)(0x80 | ((code >> 6) & 0x3F));
			out[n++] = (char)(0x80 | (code & 0x3F));
		}
	}
	return n;
}

static bool read_u_escape(const char *p, unsigned *code)
{
	unsigned v = 0;
	for (int i = 0; i < 4; i++) {
		int h = hexval(p[i]);
		if (h < 0)
			return false;
		v = (v << 4) | (unsigned)h;
	}
	*code = v;
	return true;
}

/* Reads "key" : "value" out of a JSON document. Unescapes \uXXXX (incl. surrogate pairs). */
static bool json_get_string(const char *json, const char *key, char *out, size_t out_len)
{
	char needle[64];
	snprintf(needle, sizeof(needle), "\"%s\"", key);

	const char *p = strstr(json, needle);
	if (!p)
		return false;
	p = strchr(p + strlen(needle), ':');
	if (!p)
		return false;
	p++;
	while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')
		p++;
	if (*p != '"')
		return false;
	p++;

	size_t n = 0;
	while (*p && *p != '"' && n + 4 < out_len) {
		if (*p != '\\') {
			out[n++] = *p++;
			continue;
		}

		p++;
		if (!*p)
			break;

		if (*p == 'u') {
			unsigned code = 0;
			if (!read_u_escape(p + 1, &code))
				break;
			p += 5;
			/* combine a surrogate pair */
			if (code >= 0xD800 && code <= 0xDBFF && p[0] == '\\' && p[1] == 'u') {
				unsigned low = 0;
				if (read_u_escape(p + 2, &low) && low >= 0xDC00 && low <= 0xDFFF) {
					code = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
					p += 6;
				}
			}
			n = put_utf8(out, n, out_len, code);
			continue;
		}

		switch (*p) {
		case 'n':
		case 't':
		case 'r':
			out[n++] = ' ';
			break;
		default:
			out[n++] = *p;
			break;
		}
		p++;
	}

	out[n] = 0;
	return n > 0;
}

/* ---------------------------------------------------------------------------------------------- */
/* discovery                                                                                      */
/* ---------------------------------------------------------------------------------------------- */

static void scan_push(struct we_scan *scan, char *key, char *title, char *type, char *path)
{
	scan->items = brealloc(scan->items, sizeof(struct we_wallpaper) * (scan->count + 1));
	struct we_wallpaper *w = &scan->items[scan->count++];
	w->key = key;
	w->title = title;
	w->type = type;
	w->path = path;
}

static int cmp_title(const void *a, const void *b)
{
	const struct we_wallpaper *x = a;
	const struct we_wallpaper *y = b;
	return _stricmp(x->title, y->title);
}

/* Adds every immediate subfolder of `root` that contains a project.json. */
static void scan_root(struct we_scan *scan, const char *root, const char *key_prefix)
{
	wchar_t *wroot = to_wide(root);
	if (!wroot)
		return;

	wchar_t pattern[MAXP];
	_snwprintf(pattern, MAXP, L"%s\\*", wroot);
	bfree(wroot);

	WIN32_FIND_DATAW fd;
	HANDLE h = FindFirstFileW(pattern, &fd);
	if (h == INVALID_HANDLE_VALUE)
		return;

	do {
		if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
			continue;
		if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0)
			continue;

		char *folder = to_utf8(fd.cFileName);
		if (!folder)
			continue;

		char path[MAXP];
		snprintf(path, sizeof(path), "%s\\%s\\project.json", root, folder);
		if (!os_file_exists(path)) {
			bfree(folder);
			continue;
		}

		char *json = os_quick_read_utf8_file(path);
		if (!json) {
			bfree(folder);
			continue;
		}

		char title[256];
		char type[64];
		title[0] = 0;
		type[0] = 0;
		json_get_string(json, "title", title, sizeof(title));
		json_get_string(json, "type", type, sizeof(type));
		bfree(json);

		if (!title[0])
			snprintf(title, sizeof(title), "%s", folder);

		char key[160];
		snprintf(key, sizeof(key), "%s%s", key_prefix, folder);

		scan_push(scan, bstrdup(key), bstrdup(title), bstrdup(type), bstrdup(path));
		bfree(folder);
	} while (FindNextFileW(h, &fd));

	FindClose(h);
}

/* Infers the workshop wallpapers folder from the paths WE stores in its config.json. */
static bool find_workshop_root(const char *we_exe, char *out, size_t out_len)
{
	out[0] = 0;

	const char *slash = strrchr(we_exe, '\\');
	if (slash) {
		char cfg[MAXP];
		size_t dir_len = (size_t)(slash - we_exe) + 1;
		if (dir_len + 16 < sizeof(cfg)) {
			memcpy(cfg, we_exe, dir_len);
			cfg[dir_len] = 0;
			strcat(cfg, "config.json");

			char *data = os_quick_read_utf8_file(cfg);
			if (data) {
				const char *needle = "/431960/";
				const char *p = data;
				while ((p = strstr(p, needle)) != NULL) {
					size_t n = (size_t)(p - data) + strlen("/431960");
					if (n < out_len) {
						memcpy(out, data, n);
						out[n] = 0;
						for (size_t i = 0; i < n; i++) {
							if (out[i] == '/')
								out[i] = '\\';
						}
						if (os_file_exists(out)) {
							bfree(data);
							return true;
						}
					}
					p += strlen(needle);
				}
				bfree(data);
			}
		}
	}

	/* Fallback: conventional Steam layouts on the same drive as the executable. */
	static const char *rel[] = {
		"\\steamapps\\workshop\\content\\431960",
		"\\Games\\steamapps\\workshop\\content\\431960",
		"\\SteamLibrary\\steamapps\\workshop\\content\\431960",
		"\\Steam\\steamapps\\workshop\\content\\431960",
		"\\Steam2\\steamapps\\workshop\\content\\431960",
		"\\Program Files (x86)\\Steam\\steamapps\\workshop\\content\\431960",
	};

	if (we_exe[0] && we_exe[1] == ':') {
		char drive[4] = {we_exe[0], ':', 0, 0};
		for (size_t i = 0; i < sizeof(rel) / sizeof(rel[0]); i++) {
			char cand[MAXP];
			snprintf(cand, sizeof(cand), "%s%s", drive, rel[i]);
			if (os_file_exists(cand)) {
				snprintf(out, out_len, "%s", cand);
				return true;
			}
		}
	}

	out[0] = 0;
	return false;
}

static void scan_reset(struct we_scan *scan)
{
	for (size_t i = 0; i < scan->count; i++) {
		bfree(scan->items[i].key);
		bfree(scan->items[i].title);
		bfree(scan->items[i].type);
		bfree(scan->items[i].path);
	}
	bfree(scan->items);
	scan->items = NULL;
	scan->count = 0;
	scan->root[0] = 0;
	scan->valid = false;
}

static void scan_run(const char *we_exe)
{
	scan_reset(&g_scan);

	if (find_workshop_root(we_exe, g_scan.root, sizeof(g_scan.root)))
		scan_root(&g_scan, g_scan.root, "w_");

	/* Locally imported wallpapers live next to the executable. */
	const char *slash = strrchr(we_exe, '\\');
	if (slash) {
		char dir[MAXP];
		size_t n = (size_t)(slash - we_exe);
		if (n > 0 && n < sizeof(dir)) {
			memcpy(dir, we_exe, n);
			dir[n] = 0;

			char sub[MAXP];
			snprintf(sub, sizeof(sub), "%s\\projects\\myprojects", dir);
			scan_root(&g_scan, sub, "l_");
			snprintf(sub, sizeof(sub), "%s\\projects\\defaultprojects", dir);
			scan_root(&g_scan, sub, "l_");
		}
	}

	if (g_scan.count > 1)
		qsort(g_scan.items, g_scan.count, sizeof(struct we_wallpaper), cmp_title);

	g_stamp = dir_stamp(g_scan.root);
	g_scan.valid = true;
	g_scanned = true;
	snprintf(g_exe, sizeof(g_exe), "%s", we_exe ? we_exe : "");

	blog(LOG_INFO, "[wallpaper-engine] found %zu wallpapers in %s", g_scan.count,
	     g_scan.root[0] ? g_scan.root : "<none>");
}

const struct we_scan *we_scan_get(const char *we_exe, bool force)
{
	const char *exe = we_exe ? we_exe : "";

	if (force || !g_scanned || strcmp(g_exe, exe) != 0) {
		scan_run(exe);
	} else if (g_scan.root[0] && dir_stamp(g_scan.root) != g_stamp) {
		/* a wallpaper was subscribed or removed while OBS was running */
		scan_run(exe);
	}
	return &g_scan;
}

void we_scan_free_global(void)
{
	scan_reset(&g_scan);
	g_scanned = false;
	g_stamp = 0;
	g_exe[0] = 0;
}
