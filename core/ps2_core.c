/* ps2_core.c - the PlayStation 2 emulator as a program of its own.
 *
 * LRPS2 is built as a libretro core and linked into this file, which is everything around it: it loads one game,
 * runs it at the console's own speed, and talks to the app in packets over the connection it was started with
 * (standard input and output - the game loader hands over the app's own connection).
 *
 *   ps2-core --version                 what was built
 *   ps2-core --options                 every option the emulator has: its key, its default, its values
 *   ps2-core --check                   the processor has what the build uses and the emulator starts: "ok". Light:
 *                                      no game, no BIOS, nothing reserved. For the Store's own check of the tool
 *   ps2-core --check memory            what a recompiler needs of this machine, each step named, without a BIOS:
 *                                      code written and run, the console's memory out of /dev/shm, 4 GB of
 *                                      addresses reserved, a page fault taken on purpose and handed back, a real
 *                                      fault ending the program plainly (in a child), and then the emulator's
 *                                      own start, as far as it gets without a BIOS
 *   ps2-core --check --system DIR [--game FILE]
 *                                      with a BIOS: two seconds of the game (or of the BIOS's own screen) as fast
 *                                      as they go, and how long that took
 *   ps2-core --bench N [--skip M] --system DIR [--game FILE] [--saves DIR] [--state FILE [--resume]] [--frames FILE]
 *            [--shot FILE] [--pad SCRIPT] [--keep FILE] [--clock SECONDS] [--var key=value]...
 *                                      the timed run: M frames to get going, then N as fast as they go. One line
 *                                      of JSON: the time, and what each thread used of a processor for a frame.
 *                                      --pad is the gamepad in port 1 with nobody at it: "frame:buttons" or
 *                                      "frame:buttons:lx:ly:rx:ry", joined by commas, frames counted from the
 *                                      start of the run, each held until the next. --keep writes the place the
 *                                      run ended at, for a later run to --resume from (with --state). --clock
 *                                      sets the console's own clock to that moment (seconds since 1970) when
 *                                      the game starts, and not to this computer's: a game that takes its chance
 *                                      from the clock then plays the same way every time
 *   ps2-core --free DIR                the room in a folder (Node 8 cannot ask): the bytes free on its disk, then the
 *                                      bytes the folder's owner may still store there, -1 where the disk sets no limit
 *   ps2-core --system DIR [--game FILE] [--saves DIR] [--state FILE] [--resume] [--frames FILE] [--var key=value]...
 *
 * --system DIR is where the BIOS is: DIR/pcsx2/bios/<the BIOS file>. Without --game the BIOS's own screen starts.
 * --saves DIR is where the emulator keeps its memory cards, as files it writes itself.
 * --frames FILE is the renderer's frame file (mgvf.h): the pictures go there and not through the app.
 *
 * A packet is one byte of type, four bytes of length (little endian), then that many bytes.
 *
 *   to the core                                    from the core
 *   T  the app is still there                      h  hello          JSON
 *   R  u8 1 run, 0 hold                            g  game loaded    JSON (or why it did not load)
 *   P  u8 port, u8 kind (0 none, 1 or 2 a          f  picture        u16 w, u16 h, u32 number, then RGBA
 *      DualShock 2), u16 buttons, i16 lx ly rx ry,                   (only without --frames)
 *      then, if there, u8 L2 and u8 R2: how far    a  sound          S16LE stereo, 48000 Hz
 *      each trigger is pressed (0 to 255)          t  figures        JSON, once a second
 *   S  save the state now                          s  state saved    JSON
 *   X  reset the console                           d  disc changed   JSON
 *   C  u8 change to disc N                         l  a line for the log
 *   A  u8 1 sound wanted, 0 not                    e  ended          JSON
 *   V  "key=value", an emulator option
 *   Q  u8 1 save the state first; then leave
 *
 * Rules it keeps, because the head unit is a car part:
 *  - It never blocks on the app. Sound and log lines wait in a queue with a ceiling; a picture is only queued when the
 *    one before it has gone out, otherwise it is dropped (and counted).
 *  - It stops by itself when the app goes quiet for three seconds, and leaves when the connection closes.
 *  - It never opens a GPU: the emulator is asked for its software renderer and told there is no other.
 *  - It never uses AVX, on any processor: the head unit has none, and a figure from the PC should be of the code
 *    the head unit would run (see cpu_features_get below).
 *  - A crash here must not look like a crash to the head unit: no core dump, fatal signals end the program plainly.
 *    The emulator takes page faults on purpose and has a handler of its own for them; be_careful() says how the two
 *    live together.
 *
 * Taken from ps1-idrive's core/ps1_core.c, changed where a PlayStation 2 differs; docs/STATUS.md lists what and why.
 *
 * MIT, see ../LICENSE. LRPS2, which it is linked with, is GPL: see ../NOTICE.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/quota.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/sysmacros.h>
#include <sys/wait.h>

#include "libretro.h"
#include "faulthandler.h"
#include "revision.h"
#include "mgvf.h"

#define PROTO 1
#define CORE_NAME "LRPS2"
#define MAX_W 1280                        /* the software renderer draws at up to twice 640 x 512 */
#define MAX_H 1024
#define STATE_MAGIC 0x53325350u          /* "PS2S" */
#define SILENCE_NS (3000LL * 1000000LL)   /* the app says T twice a second */
#define QUEUE_MAX (1 << 20)               /* sound and log lines waiting to go out */
#define PAD_PORTS 2

int mgu_cpu_ok(void);
const char *mgu_cpu_missing(void);

/* ------------------------------------------------------------------ no AVX, on any processor */

/* Everything in the emulator that chooses code by the processor - its recompilers, the software renderer's code
 * generator - asks libretro-common's cpu_features_get() (common/CpuFeatures.h). core/build.js compiles every such
 * question as a call to this function instead, and it leaves out what the head unit's Atom does not have. So a PC
 * with AVX2 runs the same SSE4 code the head unit would, and nothing in the program can choose AVX anywhere. */
uint64_t cpu_features_get(void);

uint64_t mgu_cpu_features(void)
{
    uint64_t f = cpu_features_get();
    /* what an Atom A3960 (Goldmont) has not: AVX of any kind, FMA, LZCNT, SHA-512. BMI has no flag here; the build
     * leaves those paths out (core/build.js) and tools/check-elf.sh looks for what is left. */
    f &= ~(uint64_t)(RETRO_SIMD_AVX | RETRO_SIMD_AVX2 | RETRO_SIMD_AVX512 | RETRO_SIMD_LZCNT | RETRO_SIMD_SHA512
        | RETRO_SIMD_FMA3 | RETRO_SIMD_FMA4);
    return f;
}

/* ------------------------------------------------------------------ the console's clock */

/* The console has a clock with a battery, and the emulator sets it from this computer's when a game starts
 * (pcsx2/CDVD/CDVD.c asks time(), and nothing else in the emulator does). A game that takes its chance from that
 * clock - Grand Theft Auto III does - then plays differently at every start: the same button presses at the same
 * frames end in another street. core/build.js compiles that file's question as a call to this function. With
 * --clock SECONDS (since 1970) the answer is always that moment, and a run can be made again; without it, the
 * answer is the real time, as before. */
static time_t fixed_clock;

time_t mgu_time(time_t *t)
{
    time_t now = fixed_clock ? fixed_clock : time(NULL);
    if (t) *t = now;
    return now;
}

/* ------------------------------------------------------------------ time */

static int64_t now_ns(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000000000LL + t.tv_nsec;
}

/* what every thread of the program has used of a processor so far */
static int64_t cpu_ns(void)
{
    struct timespec t;
    clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &t);
    return (int64_t)t.tv_sec * 1000000000LL + t.tv_nsec;
}

/* ------------------------------------------------------------------ the way out */

struct chunk {
    struct chunk *next;
    size_t len, off;
    uint8_t *data;
    int fixed;                              /* the picture: one buffer, used again and again */
};

static int out_fd = -1;
static struct chunk *q_head, *q_tail;
static size_t q_bytes;                      /* without the picture */
static pthread_mutex_t q_lock = PTHREAD_MUTEX_INITIALIZER;
static unsigned long lost_sound, lost_lines;

static uint8_t *frame_mem;                  /* 64-byte aligned; the packet starts at +3 so the pixels start at +16 */
static struct chunk frame_chunk;
static int frame_queued;

static void q_push(struct chunk *c)
{
    c->next = NULL;
    if (q_tail) q_tail->next = c; else q_head = c;
    q_tail = c;
}

/* One packet. `droppable` packets are thrown away when the app is not taking them. */
static void q_add(char type, const void *data, size_t len, int droppable)
{
    struct chunk *c;
    if (out_fd < 0) return;
    pthread_mutex_lock(&q_lock);
    if (droppable && q_bytes + len > QUEUE_MAX) {
        if (type == 'a') lost_sound++; else lost_lines++;
        pthread_mutex_unlock(&q_lock);
        return;
    }
    c = malloc(sizeof(*c) + 5 + len);
    if (c) {
        c->data = (uint8_t *)(c + 1);
        c->len = 5 + len;
        c->off = 0;
        c->fixed = 0;
        c->data[0] = (uint8_t)type;
        c->data[1] = (uint8_t)len; c->data[2] = (uint8_t)(len >> 8);
        c->data[3] = (uint8_t)(len >> 16); c->data[4] = (uint8_t)(len >> 24);
        if (len) memcpy(c->data + 5, data, len);
        q_bytes += c->len;
        q_push(c);
    }
    pthread_mutex_unlock(&q_lock);
}

static void q_text(char type, const char *fmt, ...)
{
    char buf[1024];
    va_list ap;
    int n;
    va_start(ap, fmt);
    n = vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    if (n < 0) return;
    if (n >= (int)sizeof(buf)) n = sizeof(buf) - 1;
    q_add(type, buf, (size_t)n, type == 'l');
}

/* Write what fits. Returns 0, or -1 when the app is gone. */
static int q_flush(void)
{
    int gone = 0;
    pthread_mutex_lock(&q_lock);
    while (q_head) {
        struct chunk *c = q_head;
        ssize_t n = write(out_fd, c->data + c->off, c->len - c->off);
        if (n < 0) {
            if (errno == EINTR) continue;
            if (errno != EAGAIN && errno != EWOULDBLOCK) gone = 1;
            break;
        }
        c->off += (size_t)n;
        if (c->off < c->len) break;
        q_head = c->next;
        if (!q_head) q_tail = NULL;
        if (c->fixed) frame_queued = 0;
        else { q_bytes -= c->len; free(c); }
    }
    pthread_mutex_unlock(&q_lock);
    return gone ? -1 : 0;
}

/* At the end: give what is waiting up to `ms` to leave. */
static void q_drain(int ms)
{
    int64_t until = now_ns() + (int64_t)ms * 1000000LL;
    while (q_head && now_ns() < until) {
        struct pollfd p = { out_fd, POLLOUT, 0 };
        if (q_flush() < 0) return;
        if (q_head) poll(&p, 1, 50);
    }
}

/* ------------------------------------------------------------------ text helpers */

static void jstr(char *out, size_t cap, const char *s)
{
    size_t o = 0;
    for (; s && *s && o + 7 < cap; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"' || c == '\\') { out[o++] = '\\'; out[o++] = (char)c; }
        else if (c < 0x20) o += (size_t)snprintf(out + o, cap - o, "\\u%04x", c);
        else out[o++] = (char)c;
    }
    out[o] = 0;
}

static char last_err[256];
static int quiet;                           /* --options: only the list goes out */

static void note(const char *fmt, ...)
{
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    fprintf(stderr, "ps2-core: %s\n", buf);
    q_add('l', buf, strlen(buf), 1);
}

static void core_log(enum retro_log_level level, const char *fmt, ...)
{
    char buf[1024];
    va_list ap;
    size_t n;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    n = strlen(buf);
    while (n && (buf[n - 1] == '\n' || buf[n - 1] == '\r')) buf[--n] = 0;
    if (!n) return;
    if (!quiet) fprintf(stderr, "%s\n", buf);
    if (level >= RETRO_LOG_WARN) q_add('l', buf, n, 1);
    if (level >= RETRO_LOG_ERROR) snprintf(last_err, sizeof(last_err), "%s", buf);
}

/* ------------------------------------------------------------------ emulator options */

struct var { char key[64]; char value[128]; int set; };
static struct var vars[512];
static int n_vars;
static bool vars_updated;
static int print_options;

static struct var *var_find(const char *key)
{
    int i;
    for (i = 0; i < n_vars; i++) if (!strcmp(vars[i].key, key)) return &vars[i];
    return NULL;
}

/* `set` 1: asked for by the app, wins. `set` 0: the emulator's own default, only when nothing was asked. */
static void var_put(const char *key, const char *value, int set)
{
    struct var *v = var_find(key);
    if (!key[0] || strlen(key) >= sizeof(v->key) || strlen(value) >= sizeof(v->value)) return;
    if (!v) {
        if (n_vars >= (int)(sizeof(vars) / sizeof(vars[0]))) return;
        v = &vars[n_vars++];
        snprintf(v->key, sizeof(v->key), "%s", key);
        v->set = 0;
        v->value[0] = 0;
    } else if (!set && (v->set || v->value[0])) return;
    snprintf(v->value, sizeof(v->value), "%s", value);
    if (set) v->set = 1;
}

/* The shape the frame file's pictures are made in: 0 x 0 leaves them as the console drew them. */
static unsigned shape_w, shape_h;

static void var_line(const char *kv, int set)
{
    char key[64];
    const char *eq = strchr(kv, '=');
    size_t n;
    if (!eq) return;
    if (!strncmp(kv, "ps2_shape=", 10)) {               /* ours, not the emulator's: "960x720", or "0x0" */
        unsigned a = 0, b = 0;
        if (sscanf(eq + 1, "%ux%u", &a, &b) == 2 && a <= 8192 && b <= 8192) { shape_w = a; shape_h = b; }
        return;
    }
    n = (size_t)(eq - kv);
    if (n >= sizeof(key)) return;
    memcpy(key, kv, n);
    key[n] = 0;
    var_put(key, eq + 1, set);
}

static void vars_defaults(const struct retro_core_options_v2 *o)
{
    const struct retro_core_option_v2_definition *d;
    if (!o || !o->definitions) return;
    for (d = o->definitions; d->key; d++) {
        if (d->default_value) var_put(d->key, d->default_value, 0);
        if (print_options) {
            const struct var *v = var_find(d->key);         /* (what this program starts with, where that differs) */
            int i;
            dprintf(out_fd, "%s\t%s\t", d->key, v ? v->value : d->default_value ? d->default_value : "");
            for (i = 0; i < RETRO_NUM_CORE_OPTION_VALUES_MAX && d->values[i].value; i++)
                dprintf(out_fd, "%s%s", i ? "|" : "", d->values[i].value);
            dprintf(out_fd, "\t%s\n", d->desc ? d->desc : "");
        }
    }
}

/* ------------------------------------------------------------------ what the emulator asks of us */

static const char *system_dir = ".";
static char save_dir[1024] = ".";
static enum retro_pixel_format pix_fmt = RETRO_PIXEL_FORMAT_0RGB1555;
static double core_fps = 60.0;
static int fps_changed;
static struct retro_disk_control_ext_callback dc;
static int have_dc;
static retro_audio_buffer_status_callback_t buf_status;

#ifdef PS2_CORE_GL
#include "gpu.h"                        /* a GPU for the emulator: only in ps2-core-gl, never in the static ps2-core */
#endif

static bool env_cb(unsigned cmd, void *data)
{
    switch (cmd) {
    case RETRO_ENVIRONMENT_GET_LOG_INTERFACE:
        ((struct retro_log_callback *)data)->log = core_log;
        return true;
    case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
        *(const char **)data = system_dir;
        return true;
    case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY:
        *(const char **)data = save_dir;
        return true;
    case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT: {
        enum retro_pixel_format f = *(const enum retro_pixel_format *)data;
        if (f != RETRO_PIXEL_FORMAT_XRGB8888 && f != RETRO_PIXEL_FORMAT_RGB565) return false;
        pix_fmt = f;
        return true;
    }
    case RETRO_ENVIRONMENT_GET_CAN_DUPE:
        *(bool *)data = true;
        return true;
    case RETRO_ENVIRONMENT_GET_INPUT_BITMASKS:
        return true;
    case RETRO_ENVIRONMENT_SET_SUPPORT_NO_GAME:
        return true;
    /* The GPU. There is none for the emulator here, whatever it would like: it is told so when it asks what the
     * frontend prefers, and refused when it asks for a context anyway. Its software renderer then draws into
     * plain memory and hands the picture to video_cb. */
    case RETRO_ENVIRONMENT_GET_PREFERRED_HW_RENDER:
#ifdef PS2_CORE_GL
        if (gl_want) { *(unsigned *)data = gl_want; return true; }
#endif
        *(unsigned *)data = RETRO_HW_CONTEXT_NONE;
        return true;
    case RETRO_ENVIRONMENT_SET_HW_RENDER:
#ifdef PS2_CORE_GL
        if (gl_want) return gl_set((struct retro_hw_render_callback *)data);
#endif
        return false;
#ifdef PS2_CORE_GL
    case RETRO_ENVIRONMENT_SET_HW_SHARED_CONTEXT:       /* one context here, and this program draws nothing in it */
        return gl_want != 0;
#endif
    case RETRO_ENVIRONMENT_GET_SAVESTATE_CONTEXT:
        *(int *)data = RETRO_SAVESTATE_CONTEXT_NORMAL;
        return true;
    case RETRO_ENVIRONMENT_GET_VARIABLE: {
        struct retro_variable *rv = data;
        struct var *v = rv && rv->key ? var_find(rv->key) : NULL;
        if (!v || !v->value[0]) { if (rv) rv->value = NULL; return false; }
        rv->value = v->value;
        return true;
    }
    case RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE:
        *(bool *)data = vars_updated;
        vars_updated = false;
        return true;
    case RETRO_ENVIRONMENT_GET_CORE_OPTIONS_VERSION:
        *(unsigned *)data = 2;
        return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2:
        vars_defaults(data);
        return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2_INTL:
        if (data) vars_defaults(((const struct retro_core_options_v2_intl *)data)->us);
        return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_DISPLAY:
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_UPDATE_DISPLAY_CALLBACK:
    case RETRO_ENVIRONMENT_SET_CONTROLLER_INFO:
    case RETRO_ENVIRONMENT_SET_INPUT_DESCRIPTORS:
    case RETRO_ENVIRONMENT_SET_MEMORY_MAPS:
    case RETRO_ENVIRONMENT_SET_PERFORMANCE_LEVEL:
    case RETRO_ENVIRONMENT_SET_GEOMETRY:
    case RETRO_ENVIRONMENT_SET_MINIMUM_AUDIO_LATENCY:
        return true;
    case RETRO_ENVIRONMENT_SET_SYSTEM_AV_INFO: {
        const struct retro_system_av_info *av = data;
        if (av && av->timing.fps > 20.0 && av->timing.fps < 80.0 && av->timing.fps != core_fps) {
            core_fps = av->timing.fps;
            fps_changed = 1;
        }
        return true;
    }
    case RETRO_ENVIRONMENT_GET_MESSAGE_INTERFACE_VERSION:
        *(unsigned *)data = 1;
        return true;
    case RETRO_ENVIRONMENT_SET_MESSAGE: {
        const struct retro_message *m = data;
        if (m && m->msg) note("emulator: %s", m->msg);
        return true;
    }
    case RETRO_ENVIRONMENT_SET_MESSAGE_EXT: {
        const struct retro_message_ext *m = data;
        if (m && m->msg && m->type != RETRO_MESSAGE_TYPE_STATUS) note("emulator: %s", m->msg);
        return true;
    }
    case RETRO_ENVIRONMENT_GET_DISK_CONTROL_INTERFACE_VERSION:
        *(unsigned *)data = 1;
        return true;
    case RETRO_ENVIRONMENT_SET_DISK_CONTROL_EXT_INTERFACE:
        if (data) { dc = *(const struct retro_disk_control_ext_callback *)data; have_dc = 1; }
        return true;
    case RETRO_ENVIRONMENT_SET_AUDIO_BUFFER_STATUS_CALLBACK:
        buf_status = data ? ((const struct retro_audio_buffer_status_callback *)data)->callback : NULL;
        return true;
    default:
        return false;
    }
}

/* ------------------------------------------------------------------ picture */

static unsigned long frames_run, frames_out, frames_lost, frames_same, frames_seen, frames_odd;
static unsigned last_w, last_h;
static int64_t convert_ns;                  /* spent turning pictures into the frame file's kind */

/* The frame file (mgvf.h). The renderer shows what is in it; the app only names it. */
static const char *ff_path;
static int ff_fd = -1;
static struct mgvf_head *ff_head;
static size_t ff_map, ff_frame;
static unsigned ff_w, ff_h;
static int ff_failed;

static void ff_close(int gone)
{
    if (ff_head) {
        /* a reader that still has the file must not take it for a picture */
        __atomic_store_n(&ff_head->magic, 0, __ATOMIC_RELEASE);
        munmap(ff_head, ff_map);
        ff_head = NULL;
    }
    if (ff_fd >= 0) {
        close(ff_fd);
        ff_fd = -1;
        if (gone) unlink(ff_path);
    }
    ff_map = 0;
}

/* A new size is a new file: the renderer keeps the file it opened, and the app names it again when it sees
 * another file under the name. */
static int ff_open(unsigned w, unsigned h)
{
    size_t frame = (size_t)w * h * 3 / 2, map = sizeof(struct mgvf_head) + frame * MGVF_SLOTS;
    struct stat st;
    unsigned i;
    void *m;

    if (w < MGVF_MIN_SIDE || h < MGVF_MIN_SIDE || w > MGVF_MAX_SIDE || h > MGVF_MAX_SIDE || (size_t)w * h * 3 > MGVF_APP_LIMIT) {
        note("a picture of %ux%u does not fit the frame file", w, h);
        return -1;
    }
    ff_close(1);
    /* /dev/shm is everybody's: never follow a link, and take only a plain file of our own, made here */
    unlink(ff_path);
    ff_fd = open(ff_path, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (ff_fd < 0) { note("cannot make the frame file %s: %s", ff_path, strerror(errno)); return -1; }
    if (fstat(ff_fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_uid != geteuid() || st.st_nlink != 1) {
        note("the frame file %s is not a plain file of ours", ff_path);
        close(ff_fd);
        ff_fd = -1;
        return -1;
    }
    /* the renderer is root and reads what it likes; the app, another user, only has to see that the file is there */
    if (ftruncate(ff_fd, (off_t)map) != 0) {
        note("cannot size the frame file %s: %s", ff_path, strerror(errno));
        ff_close(1);
        return -1;
    }
    m = mmap(NULL, map, PROT_READ | PROT_WRITE, MAP_SHARED, ff_fd, 0);
    if (m == MAP_FAILED) {
        note("cannot map the frame file %s: %s", ff_path, strerror(errno));
        ff_close(1);
        return -1;
    }
    ff_head = m;
    ff_map = map;
    ff_frame = frame;
    ff_w = w;
    ff_h = h;
    for (i = 0; i < MGVF_SLOTS; i++) {                  /* black, not green, until the first picture */
        uint8_t *slot = (uint8_t *)(ff_head + 1) + frame * i;
        memset(slot, 0, (size_t)w * h);
        memset(slot + (size_t)w * h, 128, frame - (size_t)w * h);
    }
    ff_head->version = MGVF_VERSION;
    ff_head->w = w;
    ff_head->h = h;
    ff_head->seq = 0;
    ff_head->slot = 0;
    ff_head->nslot = MGVF_SLOTS;
    ff_head->matrix = MGVF_BT601;
    ff_head->full = 1;
    ff_head->format = MGVF_I420;
    __atomic_store_n(&ff_head->magic, MGVF_MAGIC, __ATOMIC_RELEASE);    /* last: now it is a picture */
    return 0;
}

/* One row of the emulator's picture as 0x00RRGGBB, whichever of the two kinds it comes in. */
static const uint32_t *row_xrgb(const void *data, size_t pitch, unsigned y, unsigned w, uint32_t *tmp)
{
    const uint8_t *s = (const uint8_t *)data + (size_t)y * pitch;
    unsigned x;
    if (pix_fmt == RETRO_PIXEL_FORMAT_XRGB8888) return (const uint32_t *)s;
    for (x = 0; x < w; x++) {
        uint32_t p = ((const uint16_t *)s)[x];
        uint32_t r = (p >> 11) & 31, g = (p >> 5) & 63, b = p & 31;
        tmp[x] = (((r << 3) | (r >> 2)) << 16) | (((g << 2) | (g >> 4)) << 8) | ((b << 3) | (b >> 2));
    }
    return tmp;
}

/* BT.601, full range, in whole numbers of 1/256: Y = 77 R + 150 G + 29 B; U and V from the mean of four pixels.
 * w and h even; the three planes one after the other at py. */
static void to_i420(const void *data, unsigned w, unsigned h, size_t pitch, uint8_t *py)
{
    static uint32_t tmp[2][MAX_W];
    uint8_t *pu = py + (size_t)w * h, *pv = pu + (size_t)(w / 2) * (h / 2);
    unsigned x, y;
    for (y = 0; y < h; y += 2) {
        const uint32_t *s0 = row_xrgb(data, pitch, y, w, tmp[0]);
        const uint32_t *s1 = row_xrgb(data, pitch, y + 1, w, tmp[1]);
        uint8_t *y0 = py + (size_t)y * w, *y1 = y0 + w;
        for (x = 0; x < w; x++) {
            uint32_t p = s0[x], q = s1[x];
            y0[x] = (uint8_t)((77u * ((p >> 16) & 255u) + 150u * ((p >> 8) & 255u) + 29u * (p & 255u) + 128u) >> 8);
            y1[x] = (uint8_t)((77u * ((q >> 16) & 255u) + 150u * ((q >> 8) & 255u) + 29u * (q & 255u) + 128u) >> 8);
        }
        for (x = 0; x < w; x += 2) {
            uint32_t a = s0[x], b = s0[x + 1], c = s1[x], d = s1[x + 1];
            int r = (int)((((a >> 16) & 255u) + ((b >> 16) & 255u) + ((c >> 16) & 255u) + ((d >> 16) & 255u) + 2u) >> 2);
            int g = (int)((((a >> 8) & 255u) + ((b >> 8) & 255u) + ((c >> 8) & 255u) + ((d >> 8) & 255u) + 2u) >> 2);
            int bl = (int)(((a & 255u) + (b & 255u) + (c & 255u) + (d & 255u) + 2u) >> 2);
            *pu++ = (uint8_t)(((-43 * r - 85 * g + 128 * bl + 128) >> 8) + 128);
            *pv++ = (uint8_t)(((128 * r - 107 * g - 21 * bl + 128) >> 8) + 128);
        }
    }
}

/* One plane of bytes made wider or higher (never both, never smaller): each new byte is the two old ones it lies
 * between, mixed by how near it is to each. */
static void plane_stretch(const uint8_t *src, unsigned sw, unsigned sh, uint8_t *dst, unsigned dw, unsigned dh)
{
    unsigned x, y;
    if (dw == sw && dh == sh) { memcpy(dst, src, (size_t)sw * sh); return; }
    if (dh != sh) {                                     /* higher: rows mixed, a run of bytes at a time */
        for (y = 0; y < dh; y++) {
            uint32_t at = dh > 1 ? (uint32_t)(((uint64_t)y * (sh - 1) << 8) / (dh - 1)) : 0;
            unsigned r0 = at >> 8, f = at & 255u, r1 = r0 + 1 < sh ? r0 + 1 : r0;
            const uint8_t *a = src + (size_t)r0 * sw, *b = src + (size_t)r1 * sw;
            uint8_t *d = dst + (size_t)y * dw;
            if (!f) memcpy(d, a, sw);
            else for (x = 0; x < sw; x++) d[x] = (uint8_t)((a[x] * (256u - f) + b[x] * f + 128u) >> 8);
        }
        return;
    }
    {                                                   /* wider: where each new byte comes from, worked out once a row width */
        static uint16_t from[MGVF_MAX_SIDE], mix[MGVF_MAX_SIDE];
        static unsigned for_sw, for_dw;
        if (for_sw != sw || for_dw != dw) {
            for (x = 0; x < dw; x++) {
                uint32_t at = dw > 1 ? (uint32_t)(((uint64_t)x * (sw - 1) << 8) / (dw - 1)) : 0;
                from[x] = (uint16_t)(at >> 8);
                mix[x] = (uint16_t)(at & 255u);
            }
            for_sw = sw;
            for_dw = dw;
        }
        for (y = 0; y < sh; y++) {
            const uint8_t *a = src + (size_t)y * sw;
            uint8_t *d = dst + (size_t)y * dw;
            for (x = 0; x < dw; x++) {
                unsigned i = from[x], f = mix[x], j = i + 1 < sw ? i + 1 : i;
                d[x] = (uint8_t)((a[i] * (256u - f) + a[j] * f + 128u) >> 8);
            }
        }
    }
}

/* The size the frame file's pictures get. The renderer keeps a picture's shape when it fits it into its place, so
 * a picture that is to fill a place of another shape (a TV's four to three, or wider: the setting "Picture width")
 * has to be made in that shape here. Only ever wider or higher than the console drew it, so nothing is lost. */
static void ff_size(unsigned w, unsigned h, unsigned *ow, unsigned *oh)
{
    *ow = w;
    *oh = h;
    if (!shape_w || !shape_h) return;
    if ((uint64_t)h * shape_w >= (uint64_t)w * shape_h) *ow = (unsigned)(((uint64_t)h * shape_w + shape_h / 2) / shape_h);
    else *oh = (unsigned)(((uint64_t)w * shape_h + shape_w / 2) / shape_w);
    *ow = (*ow + 1) & ~1u;
    *oh = (*oh + 1) & ~1u;
    /* too wide for the frame file (a very wide place for a high picture): as wide as it may be; the shape gives way */
    if (*ow > MGVF_MAX_SIDE) *ow = MGVF_MAX_SIDE;
    if (*oh > MGVF_MAX_SIDE) *oh = MGVF_MAX_SIDE;
    while ((size_t)*ow * *oh * 3 > MGVF_APP_LIMIT && *ow > w) *ow -= 2;
}

static void ff_write(const void *data, unsigned w, unsigned h, size_t pitch)
{
    static uint8_t *own;                                /* the picture as the console drew it, when it is stretched */
    unsigned next, ow, oh;
    uint8_t *slot;

    w &= ~1u;
    h &= ~1u;
    if (ff_failed) return;
    ff_size(w, h, &ow, &oh);
    if ((!ff_head || ow != ff_w || oh != ff_h) && ff_open(ow, oh) != 0) { ff_failed = 1; return; }
    next = (ff_head->slot + 1) % MGVF_SLOTS;
    slot = (uint8_t *)(ff_head + 1) + ff_frame * next;
    if (ow == w && oh == h) to_i420(data, w, h, pitch, slot);
    else {
        if (!own && !(own = malloc((size_t)MAX_W * MAX_H * 3 / 2))) { ff_failed = 1; return; }
        to_i420(data, w, h, pitch, own);
        plane_stretch(own, w, h, slot, ow, oh);
        plane_stretch(own + (size_t)w * h, w / 2, h / 2, slot + (size_t)ow * oh, ow / 2, oh / 2);
        plane_stretch(own + (size_t)w * h + (size_t)(w / 2) * (h / 2), w / 2, h / 2,
                      slot + (size_t)ow * oh + (size_t)(ow / 2) * (oh / 2), ow / 2, oh / 2);
    }
    __atomic_store_n(&ff_head->slot, next, __ATOMIC_RELEASE);
    __atomic_store_n(&ff_head->seq, ff_head->seq + 1, __ATOMIC_RELEASE);
}

/* --bench and --shot: the newest picture, kept as 0x00RRGGBB, to tell whether two runs drew the same */
static uint32_t *shot_buf;
static unsigned shot_w, shot_h;
static int shot_keep;

/* --bench: how many pictures differ from the one before. A game that draws 30 times a second shows each of its
 * pictures twice, and one that cannot keep up shows them three or four times: the emulator's own frame rate does
 * not tell. Told from one dot in 64, which costs nothing to speak of. */
static int count_new;
static unsigned long frames_new;
static uint64_t last_print;

#ifdef PS2_CORE_GL
static void video_put(const void *data, unsigned w, unsigned h, size_t pitch);

/* With the GPU drawing, the finished picture is on the GPU. It is fetched back into memory, and from there on it is
 * a picture like the software renderer's: into the renderer's frame file, or to the app, or kept. */
static void video_cb(const void *data, unsigned w, unsigned h, size_t pitch)
{
    static uint32_t *gpu_px;
    enum retro_pixel_format was = pix_fmt;
    if (data != RETRO_HW_FRAME_BUFFER_VALID) { video_put(data, w, h, pitch); return; }
    if (!w || !h || w > MAX_W || h > MAX_H) { frames_odd++; return; }
    if (!ff_path && !frame_mem && !(shot_keep && shot_buf)) {     /* a timed run that shows nobody its pictures: counted only */
        last_w = w;
        last_h = h;
        frames_seen++;
        return;
    }
    if (!gpu_px) gpu_px = malloc((size_t)MAX_W * MAX_H * 4);
    if (!gpu_px || !gl_read(w, h, gpu_px)) { frames_odd++; return; }
    pix_fmt = RETRO_PIXEL_FORMAT_XRGB8888;
    video_put(gpu_px, w, h, (size_t)w * 4);
    pix_fmt = was;
}
#else
#define video_put video_cb
#endif

static void video_put(const void *data, unsigned w, unsigned h, size_t pitch)
{
    uint8_t *px;
    uint32_t len;
    unsigned x, y;
    if (!data) { frames_same++; return; }               /* nothing changed on the console's screen */
    if (!w || !h || w > MAX_W || h > MAX_H) { frames_odd++; return; }
    last_w = w;
    last_h = h;
    frames_seen++;
    if (count_new) {
        static uint32_t row[MAX_W];
        uint64_t print = 0xcbf29ce484222325ULL;
        for (y = 0; y < h; y += 8) {
            const uint32_t *s = row_xrgb(data, pitch, y, w, row);
            for (x = 0; x < w; x += 8) { print ^= s[x] & 0xffffffu; print *= 0x100000001b3ULL; }
        }
        if (print != last_print) frames_new++;
        last_print = print;
    }
    if (shot_keep && shot_buf) {
        static uint32_t tmp[MAX_W];
        for (y = 0; y < h; y++) {
            const uint32_t *s = row_xrgb(data, pitch, y, w, tmp);
            for (x = 0; x < w; x++) shot_buf[(size_t)y * w + x] = s[x] & 0xffffffu;
        }
        shot_w = w;
        shot_h = h;
    }
    if (ff_path) {                                      /* into the renderer's file; nothing goes through the app */
        int64_t t = now_ns();
        ff_write(data, w, h, pitch);
        convert_ns += now_ns() - t;
        if (!ff_failed) frames_out++;
        return;
    }
    if (!frame_mem) return;                             /* --check, --bench: the pictures are counted, not sent */
    pthread_mutex_lock(&q_lock);
    if (frame_queued && frame_chunk.off) {              /* the one before is still on its way */
        frames_lost++;
        pthread_mutex_unlock(&q_lock);
        return;
    }
    px = frame_mem + 16;
    if (pix_fmt == RETRO_PIXEL_FORMAT_XRGB8888) {
        for (y = 0; y < h; y++) {
            const uint32_t *s = (const uint32_t *)((const uint8_t *)data + (size_t)y * pitch);
            uint32_t *d = (uint32_t *)(px + (size_t)y * w * 4);
            for (x = 0; x < w; x++) {
                uint32_t p = s[x];
                d[x] = 0xff000000u | ((p & 0xffu) << 16) | (p & 0xff00u) | ((p >> 16) & 0xffu);
            }
        }
    } else {
        for (y = 0; y < h; y++) {
            const uint16_t *s = (const uint16_t *)((const uint8_t *)data + (size_t)y * pitch);
            uint32_t *d = (uint32_t *)(px + (size_t)y * w * 4);
            for (x = 0; x < w; x++) {
                uint32_t p = s[x];
                uint32_t r = (p >> 11) & 31, g = (p >> 5) & 63, b = p & 31;
                d[x] = 0xff000000u | (((b << 3) | (b >> 2)) << 16) | (((g << 2) | (g >> 4)) << 8) | ((r << 3) | (r >> 2));
            }
        }
    }
    len = 8 + w * h * 4;
    frame_mem[3] = 'f';
    frame_mem[4] = (uint8_t)len; frame_mem[5] = (uint8_t)(len >> 8);
    frame_mem[6] = (uint8_t)(len >> 16); frame_mem[7] = (uint8_t)(len >> 24);
    frame_mem[8] = (uint8_t)w; frame_mem[9] = (uint8_t)(w >> 8);
    frame_mem[10] = (uint8_t)h; frame_mem[11] = (uint8_t)(h >> 8);
    frame_mem[12] = (uint8_t)frames_run; frame_mem[13] = (uint8_t)(frames_run >> 8);
    frame_mem[14] = (uint8_t)(frames_run >> 16); frame_mem[15] = (uint8_t)(frames_run >> 24);
    frame_chunk.data = frame_mem + 3;
    frame_chunk.len = 5 + len;
    frame_chunk.off = 0;
    frame_chunk.fixed = 1;
    if (frame_queued) frames_lost++;                    /* waiting but not begun: the newer picture takes its place */
    else { q_push(&frame_chunk); frame_queued = 1; }
    frames_out++;
    pthread_mutex_unlock(&q_lock);
}

/* ------------------------------------------------------------------ sound */

static int16_t sound_buf[2 * 8192];
static size_t sound_n;                                  /* frames (pairs) */
static int sound_on = 1;
static pthread_mutex_t sound_lock = PTHREAD_MUTEX_INITIALIZER;

static size_t audio_batch_cb(const int16_t *data, size_t frames)
{
    size_t room;
    pthread_mutex_lock(&sound_lock);
    room = sizeof(sound_buf) / 4 - sound_n;
    if (frames > room) frames = room;
    memcpy(sound_buf + sound_n * 2, data, frames * 4);
    sound_n += frames;
    pthread_mutex_unlock(&sound_lock);
    return frames;
}

static void audio_cb(int16_t l, int16_t r)
{
    int16_t s[2];
    s[0] = l; s[1] = r;
    audio_batch_cb(s, 1);
}

static void sound_send(void)
{
    pthread_mutex_lock(&sound_lock);
    if (sound_n && sound_on) q_add('a', sound_buf, sound_n * 4, 1);
    sound_n = 0;
    pthread_mutex_unlock(&sound_lock);
}

/* ------------------------------------------------------------------ gamepads */

/* A DualShock 2 feels how hard most of its buttons are pressed. The pads this project reads (Xbox, PS5) feel that
 * only for their two triggers, so those two come with the packet; every other button is all or nothing. */
struct pad { unsigned kind; uint16_t buttons; int16_t axis[4]; uint8_t l2, r2; int has_triggers; };
static struct pad pads[PAD_PORTS];
static unsigned pad_kind_now[PAD_PORTS];

static void input_poll_cb(void) {}

static int16_t input_state_cb(unsigned port, unsigned device, unsigned index, unsigned id)
{
    const struct pad *p;
    if (port >= PAD_PORTS) return 0;
    p = &pads[port];
    switch (device & RETRO_DEVICE_MASK) {
    case RETRO_DEVICE_JOYPAD:
        if (id == RETRO_DEVICE_ID_JOYPAD_MASK) return (int16_t)p->buttons;
        return id < 16 ? (int16_t)((p->buttons >> id) & 1) : 0;
    case RETRO_DEVICE_ANALOG:
        if (index == RETRO_DEVICE_INDEX_ANALOG_LEFT && id < 2) return p->axis[id];
        if (index == RETRO_DEVICE_INDEX_ANALOG_RIGHT && id < 2) return p->axis[2 + id];
        if (index == RETRO_DEVICE_INDEX_ANALOG_BUTTON && id < 16) {
            /* (0 here means "not analog" to the emulator: it then takes the button's bit, all or nothing) */
            if (p->has_triggers && id == RETRO_DEVICE_ID_JOYPAD_L2) return (int16_t)(p->l2 * 0x7fff / 255);
            if (p->has_triggers && id == RETRO_DEVICE_ID_JOYPAD_R2) return (int16_t)(p->r2 * 0x7fff / 255);
            return 0;
        }
        return 0;
    default:
        return 0;
    }
}

static void pads_apply(void)
{
    unsigned i;
    for (i = 0; i < PAD_PORTS; i++) {
        if (pads[i].kind == pad_kind_now[i]) continue;
        pad_kind_now[i] = pads[i].kind;
        /* (to this emulator a joypad is a DualShock 2, sticks and pressure and all) */
        retro_set_controller_port_device(i, pads[i].kind ? RETRO_DEVICE_JOYPAD : RETRO_DEVICE_NONE);
    }
}

/* --pad: what the gamepad in port 1 does in a timed run, where nobody is at it. Frames count from the start of the
 * run and rise; a step holds until the next. */
struct pad_step { long frame; unsigned buttons; int axis[4]; };
static struct pad_step pad_steps[512];
static int n_pad_steps, pad_step_next;

static int pad_script(const char *s)
{
    while (*s) {
        struct pad_step *p;
        char *end;
        int k;
        if (n_pad_steps == (int)(sizeof(pad_steps) / sizeof(pad_steps[0]))) return -1;
        p = &pad_steps[n_pad_steps];
        memset(p, 0, sizeof(*p));
        p->frame = strtol(s, &end, 10);
        if (end == s || *end != ':' || p->frame < 0 || (n_pad_steps && p->frame <= p[-1].frame)) return -1;
        s = end + 1;
        p->buttons = (unsigned)strtoul(s, &end, 0) & 0xffffu;
        if (end == s) return -1;
        for (k = 0; k < 4 && *end == ':'; k++) {
            long v;
            s = end + 1;
            v = strtol(s, &end, 10);
            if (end == s || v < -32768 || v > 32767) return -1;
            p->axis[k] = (int)v;
        }
        if (k != 0 && k != 4) return -1;
        if (*end == ',') end++;
        else if (*end) return -1;
        s = end;
        n_pad_steps++;
    }
    return 0;
}

static void pad_script_at(long frame)
{
    while (pad_step_next < n_pad_steps && pad_steps[pad_step_next].frame <= frame) {
        const struct pad_step *p = &pad_steps[pad_step_next++];
        int k;
        pads[0].buttons = (uint16_t)p->buttons;
        for (k = 0; k < 4; k++) pads[0].axis[k] = (int16_t)p->axis[k];
        pads[0].has_triggers = 0;
    }
}

/* ------------------------------------------------------------------ files: the state */

static int write_whole(const char *path, const void *a, size_t an, const void *b, size_t bn)
{
    char tmp[1100];
    int fd, ok;
    if (snprintf(tmp, sizeof(tmp), "%s.tmp", path) >= (int)sizeof(tmp)) return -1;
    fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    if (fd < 0) return -1;
    ok = (!an || write(fd, a, an) == (ssize_t)an) && (!bn || write(fd, b, bn) == (ssize_t)bn);
    if (ok && fsync(fd) != 0) ok = 0;
    if (close(fd) != 0) ok = 0;
    if (!ok || rename(tmp, path) != 0) { unlink(tmp); return -1; }
    return 0;
}

static const char *state_path;

static unsigned disc_now(void) { return have_dc && dc.get_image_index ? dc.get_image_index() : 0; }
static unsigned disc_count(void) { return have_dc && dc.get_num_images ? dc.get_num_images() : 1; }

static int disc_set(unsigned i)
{
    if (!have_dc || !dc.set_eject_state || !dc.set_image_index || i >= disc_count()) return -1;
    dc.set_eject_state(true);
    if (!dc.set_image_index(i)) { dc.set_eject_state(false); return -1; }
    dc.set_eject_state(false);
    return 0;
}

static uint8_t *state_buf;
static size_t state_len;

/* A state is some 50 MB (the console's memory, as it is), and writing that many bytes for good takes storage a
 * moment: longer than a frame. So while the game runs a state is made here (a copy: quick) and written by a
 * thread. */
static uint32_t state_head[4];
static pthread_t state_thread;
static int state_thread_on;                 /* a writer was started and has not been waited for yet */
static int state_writing;                   /* ... and it is still at it */
static int state_write_err;                 /* what it failed with, 0 when it went well */
static unsigned long state_frame = ~0UL;    /* frames_run when the state on the disk was made */

static void *state_writer(void *arg)
{
    (void)arg;
    state_write_err = write_whole(state_path, state_head, sizeof(state_head), state_buf, state_len) == 0 ? 0
        : errno ? errno : EIO;
    __atomic_store_n(&state_writing, 0, __ATOMIC_SEQ_CST);
    return NULL;
}

/* The writer, when it is done (or, with wait, once it is): 1 and how it went in *ok; 0 when there is none to hear of. */
static int state_reap(int wait, int *ok)
{
    if (!state_thread_on) return 0;
    if (!wait && __atomic_load_n(&state_writing, __ATOMIC_SEQ_CST)) return 0;
    pthread_join(state_thread, NULL);
    state_thread_on = 0;
    if (state_write_err) {
        note("cannot write the state %s: %s", state_path, strerror(state_write_err));
        state_frame = ~0UL;
    }
    *ok = !state_write_err;
    return 1;
}

/* Saves where the game is. background: a thread writes it while the game goes on, and state_reap() tells the end
 * of it. Returns 0: written (or, in the background, being written); 1: the state on the disk is this one already,
 * or the one before is still being written; -1: it could not be made or written. */
static int state_save(int background)
{
    int ok;
    if (!state_path || !state_buf) return -1;
    if (state_thread_on) {
        if (background && __atomic_load_n(&state_writing, __ATOMIC_SEQ_CST)) return 1;
        state_reap(1, &ok);
    }
    if (frames_run == state_frame) return 1;
    memset(state_buf, 0, state_len);
    if (!retro_serialize(state_buf, state_len)) { note("the emulator could not make a state"); return -1; }
    state_head[0] = STATE_MAGIC; state_head[1] = 1; state_head[2] = disc_now(); state_head[3] = (uint32_t)state_len;
    state_frame = frames_run;
    if (background) {
        state_write_err = 0;
        __atomic_store_n(&state_writing, 1, __ATOMIC_SEQ_CST);
        if (pthread_create(&state_thread, NULL, state_writer, NULL) == 0) { state_thread_on = 1; return 0; }
        __atomic_store_n(&state_writing, 0, __ATOMIC_SEQ_CST);     /* no thread to be had: written here */
    }
    if (write_whole(state_path, state_head, sizeof(state_head), state_buf, state_len) != 0) {
        note("cannot write the state %s: %s", state_path, strerror(errno));
        state_frame = ~0UL;
        return -1;
    }
    return 0;
}

static int state_load(void)
{
    uint32_t head[4];
    FILE *f;
    int ok = 0;
    if (!state_path || !state_buf) return 0;
    f = fopen(state_path, "rb");
    if (!f) return 0;
    if (fread(head, 1, sizeof(head), f) == sizeof(head) && head[0] == STATE_MAGIC && head[1] == 1
        && head[3] == state_len && fread(state_buf, 1, state_len, f) == state_len) {
        if (head[2] != disc_now()) disc_set(head[2]);
        ok = retro_unserialize(state_buf, state_len) ? 1 : 0;
        if (ok) state_frame = frames_run;               /* the state on the disk is where the game stands */
        else note("the saved state did not load: starting the game from the beginning");
    } else note("the saved state is of another kind: starting the game from the beginning");
    fclose(f);
    return ok;
}

/* The emulator sizes a state, and takes one, with its picture side running: that begins with the first frame.
 * So one frame is run before either. */
static void state_ready(void)
{
    retro_run();
    frames_run++;
    sound_n = 0;
    state_len = retro_serialize_size();
    state_buf = state_len ? malloc(state_len) : NULL;
}

/* ------------------------------------------------------------------ packets from the app */

static int running, want_exit, save_on_exit = 1, app_gone;
static int64_t last_heard, next_frame, frame_ns;
static int swap_to = -1, swap_in;

static void send_disc(void)
{
    q_text('d', "{\"disc\":%u,\"discs\":%u}", disc_now(), disc_count());
}

static void packet(int type, const uint8_t *p, size_t n)
{
    switch (type) {
    case 'T':
        break;
    case 'R':
        if (n < 1) break;
        if (p[0] && !running) { running = 1; next_frame = now_ns(); }
        else if (!p[0] && running) running = 0;
        break;
    case 'P':
        if (n >= 12 && p[0] < PAD_PORTS) {
            struct pad *d = &pads[p[0]];
            int i;
            d->kind = p[1] > 2 ? 0 : p[1];
            d->buttons = (uint16_t)(p[2] | (p[3] << 8));
            for (i = 0; i < 4; i++) d->axis[i] = (int16_t)(p[4 + i * 2] | (p[5 + i * 2] << 8));
            d->has_triggers = n >= 14;
            if (d->has_triggers) { d->l2 = p[12]; d->r2 = p[13]; }
        }
        break;
    case 'S': {
        /* (the answer to one written in the background comes when it is written: the main loop) */
        int r = state_save(1);
        if (r) q_text('s', "{\"ok\":%s,\"bytes\":%lu}", r > 0 ? "true" : "false", (unsigned long)(r > 0 ? state_len + 16 : 0));
        break;
    }
    case 'X':
        retro_reset();
        break;
    case 'C':
        if (n >= 1 && p[0] < disc_count() && have_dc && dc.set_eject_state) {
            dc.set_eject_state(true);                   /* the lid stays open for a second, as a hand would do it */
            swap_to = p[0];
            swap_in = 60;
        }
        break;
    case 'A':
        if (n >= 1) sound_on = p[0] ? 1 : 0;
        break;
    case 'V': {
        char kv[200];
        if (!n || n >= sizeof(kv)) break;
        memcpy(kv, p, n);
        kv[n] = 0;
        var_line(kv, 1);
        vars_updated = true;
        break;
    }
    case 'Q':
        save_on_exit = n >= 1 ? p[0] : 1;
        want_exit = 1;
        break;
    default:
        break;
    }
}

static uint8_t in_buf[8192];
static size_t in_n;

static void read_input(void)
{
    for (;;) {
        ssize_t r = read(0, in_buf + in_n, sizeof(in_buf) - in_n);
        size_t at = 0;
        if (r < 0) {
            if (errno == EINTR) continue;
            if (errno != EAGAIN && errno != EWOULDBLOCK) app_gone = 1;
            return;
        }
        if (r == 0) { app_gone = 1; return; }
        in_n += (size_t)r;
        last_heard = now_ns();
        while (in_n - at >= 5) {
            size_t len = (size_t)in_buf[at + 1] | ((size_t)in_buf[at + 2] << 8) | ((size_t)in_buf[at + 3] << 16)
                | ((size_t)in_buf[at + 4] << 24);
            if (len > sizeof(in_buf) - 5) { note("a packet of %lu bytes: not ours", (unsigned long)len); app_gone = 1; return; }
            if (in_n - at < 5 + len) break;
            packet(in_buf[at], in_buf + at + 5, len);
            at += 5 + len;
        }
        if (at) { memmove(in_buf, in_buf + at, in_n - at); in_n -= at; }
    }
}

/* ------------------------------------------------------------------ staying out of trouble */

static void on_fatal(int sig)
{
    static const char msg[] = "ps2-core: fatal signal, leaving\n";
    ssize_t r = write(2, msg, sizeof(msg) - 1);
    (void)r;
    _exit(100 + (sig & 31));
}

static void on_term(int sig) { (void)sig; want_exit = 1; }
/* The loader watches the head unit's temperature. Too hot, it says so (SIGUSR1) and the game is held here, with
 * a line for the app, until the loader says it has cooled (SIGUSR2). */
static volatile sig_atomic_t too_hot;
static void on_heat(int sig) { too_hot = sig == SIGUSR1; }
static void on_alarm(int sig) { (void)sig; _exit(0); }

/* No core dump, and a fatal signal ends the program plainly.
 *
 * The emulator and this live together like so. The emulator maps the console's memory with holes in it and takes
 * the page faults (SIGSEGV) on purpose; libretro-common's faulthandler.c is its handler. It installs that when a
 * game is loaded - after this function has run - and it remembers the handler that was there: ours. A fault on one
 * of the emulator's threads that the emulator knows what to do with is handled and the game goes on. Every other
 * fault - on a thread that is not the emulator's, or one its handler does not want - it passes to the one it
 * remembered, which is on_fatal(): a plain exit, code 100 + the signal. So this must run before a game is loaded,
 * and nothing here may set SIGSEGV again afterwards. `--check memory` tries both ways.
 *
 * (The limit on a core file is set to 1, not 0: the head unit hands core dumps to a program, and for that the
 * kernel takes 1 as "none" and 0 as no limit at all. The unit file says the same, LimitCORE=1. The program is not
 * dumpable anyway; this is the second lock.) */
static void be_careful(void)
{
    static uint8_t alt[65536];
    static const int fatal[] = { SIGSEGV, SIGBUS, SIGILL, SIGFPE, SIGABRT, SIGSYS, SIGTRAP };
    struct rlimit one = { 1, 1 };
    struct sigaction sa;
    stack_t ss;
    size_t i;
    setrlimit(RLIMIT_CORE, &one);
    prctl(PR_SET_DUMPABLE, 0, 0, 0, 0);
    memset(&ss, 0, sizeof(ss));
    ss.ss_sp = alt;
    ss.ss_size = sizeof(alt);
    sigaltstack(&ss, NULL);
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_fatal;
    sa.sa_flags = SA_ONSTACK;
    for (i = 0; i < sizeof(fatal) / sizeof(fatal[0]); i++) sigaction(fatal[i], &sa, NULL);
    sa.sa_handler = on_term;
    sa.sa_flags = 0;
    sigaction(SIGTERM, &sa, NULL);
    sa.sa_handler = on_heat;
    sigaction(SIGUSR1, &sa, NULL);
    sigaction(SIGUSR2, &sa, NULL);
    sa.sa_handler = on_term;
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGHUP, &sa, NULL);
    sa.sa_handler = on_alarm;
    sigaction(SIGALRM, &sa, NULL);
    signal(SIGPIPE, SIG_IGN);
}

static void nonblock(int fd)
{
    int fl = fcntl(fd, F_GETFL);
    if (fl >= 0) fcntl(fd, F_SETFL, fl | O_NONBLOCK);
}

/* The emulator prints to standard output; that is our line to the app. Move the line away first. */
static void take_stdout(void)
{
    out_fd = fcntl(1, F_DUPFD_CLOEXEC, 10);
    dup2(2, 1);
    setvbuf(stdout, NULL, _IOLBF, 0);
}

static void core_start(void)
{
    /* Ours, not the emulator's to choose: the renderer that draws with the processor into plain memory. "Auto"
     * would ask for a GPU first (and be refused, see env_cb); this does not ask. */
#ifdef PS2_CORE_GL
    if (gl_want) var_put("pcsx2_renderer", "OpenGL", 1); else
#endif
    var_put("pcsx2_renderer", "Software (SW)", 1);
    /* A DualShock 2 has a button that turns its sticks on, and the pads this project reads have none. A game that
     * does not turn them on itself (Grand Theft Auto III is one) would never see a stick. So the pads start with
     * their sticks on, unless the app asks otherwise. */
    var_put("pcsx2_analog_mode1", "enabled", 0);
    var_put("pcsx2_analog_mode2", "enabled", 0);
    retro_set_environment(env_cb);
    retro_set_video_refresh(video_cb);
    retro_set_audio_sample(audio_cb);
    retro_set_audio_sample_batch(audio_batch_cb);
    retro_set_input_poll(input_poll_cb);
    retro_set_input_state(input_state_cb);
    retro_init();
}

/* The way out of a game: the emulator closes what it has open (the memory cards are files it writes itself) and
 * its threads end. Given five seconds; a program that hangs here is ended by the alarm, plainly. */
static void core_stop(void)
{
    alarm(5);
#ifdef PS2_CORE_GL
    gl_end();
#endif
    retro_unload_game();
    retro_deinit();
#ifdef PS2_CORE_GL
    gl_context_drop();                                  /* the GPU given back in order, before the program ends */
    gl_close();
#endif
    alarm(0);
}

/* ------------------------------------------------------------------ the room in a folder */

/* What the owner of a folder may still store on its disk, in bytes; -1 when the disk sets them no limit, or it
 * cannot be told.
 *
 * A head unit's data disk has a limit for every user (ext4's quota: 400000 KiB for "nobody", as whom the games
 * are kept), and the free bytes of the disk (statvfs) know nothing of it: a game was begun that the disk then
 * refused half way (EDQUOT). The kernel is asked for the folder's owner and for its group; who asks for their own
 * needs no privilege. The disk is named by its device, which /proc/self/mountinfo has:
 *   "id parent major:minor root mountpoint options... - type source options" */
static long long allowance_left(const char *dir)
{
    struct stat st;
    char line[4096], dev[256];
    long long left = -1;
    FILE *f;
    int type;

    if (stat(dir, &st) != 0) return -1;
    f = fopen("/proc/self/mountinfo", "r");
    if (!f) return -1;
    dev[0] = 0;
    while (fgets(line, sizeof(line), f)) {
        unsigned maj, min;
        char *sep;
        if (sscanf(line, "%*d %*d %u:%u ", &maj, &min) != 2 || maj != major(st.st_dev) || min != minor(st.st_dev)) continue;
        sep = strstr(line, " - ");
        if (sep && sscanf(sep + 3, "%*s %255s", dev) == 1 && dev[0] == '/') break;
        dev[0] = 0;
    }
    fclose(f);
    if (!dev[0]) return -1;
    for (type = USRQUOTA; type <= GRPQUOTA; type++) {
        struct dqblk q;
        unsigned long long cap, used;
        memset(&q, 0, sizeof(q));
        if (quotactl(QCMD(Q_GETQUOTA, type), dev, type == USRQUOTA ? (int)st.st_uid : (int)st.st_gid, (char *)&q) != 0) continue;
        /* (the limits are in blocks of 1024 bytes, what is used in bytes; a soft limit holds once its time is up) */
        cap = (unsigned long long)q.dqb_bhardlimit * 1024ULL;
        if (q.dqb_bsoftlimit && q.dqb_btime && (unsigned long long)time(NULL) >= (unsigned long long)q.dqb_btime
            && (!cap || (unsigned long long)q.dqb_bsoftlimit * 1024ULL < cap)) cap = (unsigned long long)q.dqb_bsoftlimit * 1024ULL;
        if (!cap) continue;
        used = (unsigned long long)q.dqb_curspace;
        if (left < 0 || (long long)(cap > used ? cap - used : 0) < left) left = (long long)(cap > used ? cap - used : 0);
    }
    return left;
}

/* ------------------------------------------------------------------ what each thread used */

/* The emulator runs on several threads and the head unit has four cores, one and a half of them busy before a
 * game starts: so what counts is not only how long a frame takes but what each thread needs for it. The kernel
 * keeps that per thread. The threads have no names of their own, so each is called by when it first appeared:
 * "main" (this program's: it runs the emulator's picture side), "start" (made when the emulator started),
 * "load" (made when the game was loaded: the console's processor is one of these) and "run" (made once frames
 * ran: the software renderer's helpers are among these). */
struct thread { int tid, phase; int64_t ns0, ns1; int here; };
static struct thread threads[64];
static int n_threads;
#ifdef PS2_CORE_GL
static const char *const phase_name[] = { "main", "start", "load", "run", "gpu" };     /* "gpu": the driver's own */
#else
static const char *const phase_name[] = { "main", "start", "load", "run" };
#endif

/* on a processor so far, in nanoseconds: the scheduler's own count, or the clock ticks where the kernel has not that */
static int64_t thread_ns(int tid)
{
    char path[64], buf[512], *p;
    unsigned long long a = 0, ut = 0, st = 0;
    FILE *f;
    snprintf(path, sizeof(path), "/proc/self/task/%d/schedstat", tid);
    f = fopen(path, "r");
    if (f) {
        int got = fscanf(f, "%llu", &a);
        fclose(f);
        if (got == 1 && a) return (int64_t)a;
    }
    snprintf(path, sizeof(path), "/proc/self/task/%d/stat", tid);
    f = fopen(path, "r");
    if (!f) return -1;
    p = fgets(buf, sizeof(buf), f) ? strrchr(buf, ')') : NULL;
    fclose(f);
    /* after the name: state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime */
    if (!p || sscanf(p + 1, " %*c %*d %*d %*d %*d %*d %*u %*u %*u %*u %*u %llu %llu", &ut, &st) != 2) return -1;
    return (int64_t)((ut + st) * (1000000000ULL / (unsigned long long)sysconf(_SC_CLK_TCK)));
}

/* Look at the threads there are. New ones get `phase`; with `second`, the count goes to ns1, else to ns0. */
static void threads_look(int phase, int second)
{
    DIR *d = opendir("/proc/self/task");
    struct dirent *e;
    int i;
    for (i = 0; i < n_threads; i++) threads[i].here = 0;
    while (d && (e = readdir(d))) {
        int tid = atoi(e->d_name);
        struct thread *t = NULL;
        int64_t ns;
        if (tid <= 0) continue;
        for (i = 0; i < n_threads; i++) if (threads[i].tid == tid) t = &threads[i];
        if (!t) {
            if (n_threads >= (int)(sizeof(threads) / sizeof(threads[0]))) continue;
            t = &threads[n_threads++];
            t->tid = tid;
            t->phase = tid == getpid() ? 0 : phase;
            t->ns0 = t->ns1 = 0;                        /* new since the first look: all it used counts */
        }
        t->here = 1;
        ns = thread_ns(tid);
        if (ns < 0) continue;
        if (second) t->ns1 = ns; else t->ns0 = t->ns1 = ns;
    }
    if (d) closedir(d);
}

/* Each thread's share of the time since this was last asked, in hundredths of one processor, for the app's panel:
 * [["main",35],["load",62],...], those of 2 and more, by when the thread first appeared (see above). */
static void threads_json(char *buf, size_t size, int64_t span_ns)
{
    static int64_t prev[sizeof(threads) / sizeof(threads[0])];
    int i, o = 0, any = 0;
    for (i = 0; i < (int)(sizeof(threads) / sizeof(threads[0])); i++) prev[i] = i < n_threads ? threads[i].ns1 : 0;
    threads_look(3, 1);
    o += snprintf(buf + o, size - (size_t)o, "[");
    for (i = 0; i < n_threads && o < (int)size - 24; i++) {
        int pct = span_ns > 0 ? (int)((double)(threads[i].ns1 - prev[i]) * 100.0 / (double)span_ns) : 0;
        if (!threads[i].here || pct < 2) continue;
        if (pct > 100) pct = 100;                       /* (a thread's first second counts all it used before) */
        o += snprintf(buf + o, size - (size_t)o, "%s[\"%s\",%d]", any++ ? "," : "", phase_name[threads[i].phase], pct);
    }
    snprintf(buf + o, size - (size_t)o, "]");
}

static long mem_kb(const char *what)
{
    char line[256];
    long kb = -1;
    size_t n = strlen(what);
    FILE *f = fopen("/proc/self/status", "r");
    if (!f) return -1;
    while (fgets(line, sizeof(line), f))
        if (!strncmp(line, what, n) && line[n] == ':') { kb = atol(line + n + 1); break; }
    fclose(f);
    return kb;
}

/* ------------------------------------------------------------------ --check memory */

static uint8_t *volatile fault_page;
static volatile int fault_count;

static bool fault_mine(const retro_fault_info_t *info)
{
    if (!fault_page || info->addr != (uintptr_t)fault_page) return false;
    fault_count++;
    return mprotect(fault_page, 4096, PROT_READ | PROT_WRITE) == 0;
}

static bool fault_not_mine(const retro_fault_info_t *info) { (void)info; return false; }

static int say(const char *what, int ok, const char *why)
{
    fprintf(stderr, "ps2-core: memory: %s: %s%s%s\n", what, ok ? "ok" : "FAILED", why && why[0] ? ": " : "", why ? why : "");
    return ok;
}

/* Returns NULL when all is well, else the name of the step that failed. */
static const char *check_memory(void)
{
    static const uint8_t code[] = { 0xb8, 0x2a, 0x00, 0x00, 0x00, 0xc3 };   /* mov eax, 42; ret */
    char name[64];
    uint8_t *p, *a, *b;
    void *big;
    int fd, ok;
    pid_t child;

    /* 1. memory that may be written and run at once, as the emulator asks for its recompilers' */
    p = mmap(NULL, 65536, PROT_READ | PROT_WRITE | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) { say("code written and run", 0, strerror(errno)); return "code written and run"; }
    memcpy(p, code, sizeof(code));
    ok = ((int (*)(void))p)() == 42;
    munmap(p, 65536);
    if (!say("code written and run", ok, ok ? "" : "the code gave a wrong answer")) return "code written and run";

    /* 2. the console's memory: a piece of /dev/shm, seen at two addresses */
    snprintf(name, sizeof(name), "/ps2-core-check-%d", (int)getpid());
    fd = shm_open(name, O_CREAT | O_EXCL | O_RDWR, 0600);
    if (fd < 0) { say("the console's memory", 0, strerror(errno)); return "the console's memory"; }
    shm_unlink(name);
    ok = ftruncate(fd, 1 << 20) == 0;
    a = ok ? mmap(NULL, 1 << 20, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0) : MAP_FAILED;
    b = ok ? mmap(NULL, 1 << 20, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0) : MAP_FAILED;
    ok = ok && a != MAP_FAILED && b != MAP_FAILED;
    if (ok) { a[12345] = 0x5a; ok = b[12345] == 0x5a; }
    if (a != MAP_FAILED) munmap(a, 1 << 20);
    if (b != MAP_FAILED) munmap(b, 1 << 20);
    close(fd);
    if (!say("the console's memory, out of /dev/shm", ok, ok ? "" : strerror(errno))) return "the console's memory";

    /* 3. four gigabytes of addresses with nothing behind them, as the emulator's map of the console's memory is */
    big = mmap(NULL, (size_t)4 << 30, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    ok = big != MAP_FAILED;
    if (ok) munmap(big, (size_t)4 << 30);
    if (!say("4 GB of addresses reserved", ok, ok ? "" : strerror(errno))) return "4 GB of addresses reserved";

    /* 4. a page fault taken on purpose and handed back, by the emulator's own handler */
    fault_page = mmap(NULL, 4096, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    ok = fault_page != MAP_FAILED && retro_faulthandler_register_thread() && retro_faulthandler_install(fault_mine);
    if (ok) {
        fault_page[7] = 0x77;                           /* faults; the handler opens the page; the write happens */
        ok = fault_count == 1 && fault_page[7] == 0x77;
        retro_faulthandler_remove(fault_mine);
    }
    retro_faulthandler_unregister_thread();
    if (fault_page != MAP_FAILED) munmap(fault_page, 4096);
    fault_page = NULL;
    if (!say("a page fault taken and handed back", ok, ok ? "" : "the handler did not get it")) return "a page fault handed back";

    /* 5. a fault that is nobody's, with the emulator's handler in place: the program has to end plainly, with
     *    code 100 + 11. In a child, so this one lives to tell. */
    fflush(NULL);
    child = fork();
    if (child == 0) {
        retro_faulthandler_register_thread();
        retro_faulthandler_install(fault_not_mine);
        *(volatile uint8_t *)16 = 1;
        _exit(0);                                       /* not reached */
    }
    ok = 0;
    if (child > 0) {
        int st = 0;
        while (waitpid(child, &st, 0) < 0 && errno == EINTR) {}
        ok = WIFEXITED(st) && WEXITSTATUS(st) == 100 + SIGSEGV;
        snprintf(name, sizeof(name), WIFSIGNALED(st) ? "it was killed by signal %d" : "it left with code %d",
                 WIFSIGNALED(st) ? WTERMSIG(st) : WEXITSTATUS(st));
    } else snprintf(name, sizeof(name), "no child: %s", strerror(errno));
    if (!say("a real fault ends the program plainly", ok, ok ? "" : name)) return "a real fault ends plainly";
    return NULL;
}

/* ------------------------------------------------------------------ main */

#define CHECK_FRAMES 120
#define NO_BIOS "Could not find any valid PS2 BIOS"

static int usage(void)
{
    fprintf(stderr, "ps2-core --version | --options | --check [memory] [--system DIR] [--game FILE] | --free DIR |"
                    " [--bench N [--skip M] [--shot FILE] [--pad SCRIPT] [--keep FILE] [--clock SECONDS]] --system DIR [--game FILE] [--saves DIR] [--state FILE] [--resume]"
                    " [--frames FILE] [--var key=value]...\n");
    return 64;
}

static void fnv(uint64_t *h, const void *data, size_t n)
{
    const uint8_t *p = data;
    size_t i;
    for (i = 0; i < n; i++) { *h ^= p[i]; *h *= 0x100000001b3ULL; }
}

static int by_size(const void *a, const void *b)
{
    uint32_t x = *(const uint32_t *)a, y = *(const uint32_t *)b;
    return x < y ? -1 : x > y;
}

/* --bench: `skip` frames to get going, `n` frames timed, as fast as they go. One line of JSON to the caller. */
static int bench(long n, long skip, int resume, const char *shot_path, const char *keep_path)
{
    char buf[4096];
    int64_t t0, t1, c0, c1, ta, tb;
    unsigned long seen0, same0, new0;
    uint64_t h = 0xcbf29ce484222325ULL;
    uint32_t *each = n > 0 ? malloc((size_t)n * sizeof(uint32_t)) : NULL;      /* every timed frame, in microseconds */
    double p99 = 0.0, slowest = 0.0;
    int resumed = 0, i, o;
    long f, at = 0;

    state_ready();
    if (resume) resumed = state_load();
    threads_look(3, 0);
    for (f = 0; f < skip; f++) { pad_script_at(at++); retro_run(); frames_run++; sound_n = 0; }
    threads_look(3, 0);
    count_new = 1;
    seen0 = frames_seen; same0 = frames_same; new0 = frames_new;
    convert_ns = 0;
    c0 = cpu_ns();
    t0 = ta = now_ns();
    for (f = 0; f < n; f++) {
        pad_script_at(at++);
        retro_run();
        frames_run++;
        sound_n = 0;
        tb = now_ns();
        if (each) each[f] = (uint32_t)((tb - ta) / 1000);
        ta = tb;
    }
#ifdef PS2_CORE_GL
    if (gl_ctx) { g_Finish(); ta = now_ns(); }          /* what the GPU still had to draw belongs to the time */
#endif
    t1 = ta;
    c1 = cpu_ns();
    count_new = 0;
    threads_look(3, 1);
    if (each) {
        qsort(each, (size_t)n, sizeof(uint32_t), by_size);
        p99 = each[(size_t)(n - 1) * 99 / 100] / 1000.0;
        slowest = each[n - 1] / 1000.0;
    }

    /* two more, untimed, to keep a picture of where the run ended */
    shot_buf = malloc((size_t)MAX_W * MAX_H * 4);
    shot_keep = 1;
    for (f = 0; f < 2; f++) { pad_script_at(at++); retro_run(); frames_run++; sound_n = 0; }
    shot_keep = 0;
    if (shot_buf && shot_w) {
        fnv(&h, shot_buf, (size_t)shot_w * shot_h * 4);
        if (shot_path) {
            FILE *s = fopen(shot_path, "wb");
            if (s) {
                size_t k;
                fprintf(s, "P6\n%u %u\n255\n", shot_w, shot_h);
                for (k = 0; k < (size_t)shot_w * shot_h; k++) {
                    uint8_t rgb[3] = { (uint8_t)(shot_buf[k] >> 16), (uint8_t)(shot_buf[k] >> 8), (uint8_t)shot_buf[k] };
                    fwrite(rgb, 1, 3, s);
                }
                fclose(s);
            } else note("cannot write the picture %s: %s", shot_path, strerror(errno));
        }
    }
    if (state_path && !resume) {                        /* a place to start the next run from */
        state_frame = ~0UL;
        if (state_save(0) != 0) note("no state was written");
    }
    if (keep_path) {                                    /* the same, also after a run that began at a saved place */
        state_path = keep_path;
        state_frame = ~0UL;
        if (state_save(0) != 0) { note("no state was written to %s", keep_path); return 1; }
    }

    o = snprintf(buf, sizeof(buf), "{\"ok\":true,\"core\":\"%s\",\"rev\":\"%s\",\"frames\":%ld,\"skipped\":%ld,\"resumed\":%s,"
                 "\"ms\":%.1f,\"fps\":%.2f,\"ms_frame\":%.3f,\"ms_frame_p99\":%.3f,\"ms_frame_max\":%.3f,"
                 "\"cpu_ms_frame\":%.3f,\"pictures\":%lu,\"same\":%lu,\"new\":%lu,\"w\":%u,\"h\":%u,"
                 "\"console_fps\":%.3f,\"convert_ms_frame\":%.3f,\"peak_kb\":%ld,\"now_kb\":%ld,\"state_bytes\":%lu,\"picture\":\"%016llx\","
                 "\"threads\":[",
                 CORE_NAME, REV, n, skip, resumed ? "true" : "false",
                 (double)(t1 - t0) / 1e6, n ? (double)n * 1e9 / (double)(t1 - t0) : 0.0, n ? (double)(t1 - t0) / 1e6 / (double)n : 0.0,
                 p99, slowest, n ? (double)(c1 - c0) / 1e6 / (double)n : 0.0, frames_seen - seen0, frames_same - same0,
                 frames_new - new0, last_w, last_h,
                 core_fps, n ? (double)convert_ns / 1e6 / (double)n : 0.0, mem_kb("VmHWM"), mem_kb("VmRSS"),
                 (unsigned long)state_len, shot_w ? (unsigned long long)h : 0ULL);
    for (i = 0; i < n_threads && o < (int)sizeof(buf) - 96; i++) {
        struct thread *t = &threads[i];
#ifdef PS2_CORE_GL
        if (gl_ctx) {                                   /* with a driver's threads among them, their names too */
            char path[64], name[32] = "", esc[80];
            FILE *c;
            snprintf(path, sizeof(path), "/proc/self/task/%d/comm", t->tid);
            c = fopen(path, "r");
            if (c) { if (fgets(name, sizeof(name), c)) name[strcspn(name, "\n")] = 0; fclose(c); }
            jstr(esc, sizeof(esc), name);
            o += snprintf(buf + o, sizeof(buf) - (size_t)o, "%s{\"when\":\"%s\",\"name\":\"%s\",\"tid\":%d,\"ms_frame\":%.3f}", i ? "," : "",
                          phase_name[t->phase], esc, t->tid, n ? (double)(t->ns1 - t->ns0) / 1e6 / (double)n : 0.0);
            continue;
        }
#endif
        o += snprintf(buf + o, sizeof(buf) - (size_t)o, "%s{\"when\":\"%s\",\"tid\":%d,\"ms_frame\":%.3f}", i ? "," : "",
                      phase_name[t->phase], t->tid, n ? (double)(t->ns1 - t->ns0) / 1e6 / (double)n : 0.0);
    }
#ifdef PS2_CORE_GL
    if (gl_ctx) {
        char a[200], b[200];
        jstr(a, sizeof(a), gl_renderer);
        jstr(b, sizeof(b), gl_version);
        o += snprintf(buf + o, sizeof(buf) - (size_t)o, "],\"gpu\":\"%s\",\"gl\":\"%s\"}\n", a, b);
    } else
#endif
    o += snprintf(buf + o, sizeof(buf) - (size_t)o, "]}\n");
    if (write(out_fd, buf, (size_t)o) != o) return 1;
    return 0;
}

int main(int argc, char **argv)
{
    const char *game = NULL, *shot_path = NULL, *keep_path = NULL;
    struct retro_game_info info;
    struct retro_system_av_info av;
    char esc[1200];
    int resume = 0, resumed = 0, i;
    long bench_n = -1, bench_skip = 0;
    int64_t stat_at, run_ns = 0, cpu_at;
    unsigned long f0 = 0, o0 = 0, l0 = 0, late = 0, slips = 0;
    unsigned long pace_run = 0, pace_out = 0, pace_late = 0;
    int64_t pace_ns = 0, pace_cpu = 0;
    int hot_said = 0;

    if (argc >= 2 && !strcmp(argv[1], "--version")) {
        printf("ps2-core %d %s %s\n", PROTO, CORE_NAME, REV);
        return 0;
    }
    if (argc >= 3 && !strcmp(argv[1], "--free")) {
        struct statvfs s;
        if (statvfs(argv[2], &s) != 0) { fprintf(stderr, "ps2-core: %s: %s\n", argv[2], strerror(errno)); return 1; }
        printf("%llu %lld\n", (unsigned long long)s.f_bavail * (unsigned long long)s.f_frsize, allowance_left(argv[2]));
        return 0;
    }
    if (!mgu_cpu_ok()) {
        fprintf(stderr, "ps2-core: this processor lacks %s, which the program was built for\n", mgu_cpu_missing());
        return 65;
    }
#ifdef PS2_CORE_GL
    if (argc >= 2 && !strcmp(argv[1], "--gl-probe")) {  /* [--gl-device NODE]: contexts made, asked what they are, given back */
        int r;
        if (argc >= 4 && !strcmp(argv[2], "--gl-device")) gl_device = argv[3];
        else if (argc != 2) return usage();
        be_careful();
        alarm(20);                                      /* a driver that never answers does not keep this program */
        r = gl_probe();
        fflush(stdout);
        _exit(r);
    }
#endif
    if (argc >= 2 && !strcmp(argv[1], "--options")) {
        take_stdout();
        quiet = 1;
        print_options = 1;
        core_start();
        _exit(0);
    }
    if (argc >= 2 && !strcmp(argv[1], "--check")) {
        char line[256];
        int n, memory = argc >= 3 && !strcmp(argv[2], "memory");
        be_careful();
        take_stdout();
        for (i = memory ? 3 : 2; i + 1 < argc; i += 2) {
            if (!strcmp(argv[i], "--system")) system_dir = argv[i + 1];
            else if (!strcmp(argv[i], "--game")) game = argv[i + 1];
            else return usage();
        }
        /* The emulator makes its folders (bios, memcards, cheats...) under the system folder when it loads a game.
         * A check that was given no folder must leave nothing behind: under /dev/null no folder can be made. */
        if (memory && !strcmp(system_dir, ".")) system_dir = "/dev/null";
        if (memory) {
            const char *failed = check_memory();
            if (failed) {
                n = snprintf(line, sizeof(line), "FAILED ps2-core %d %s %s: memory: %s\n", PROTO, CORE_NAME, REV, failed);
                if (write(out_fd, line, (size_t)n) != n) return 1;
                _exit(5);
            }
        }
        core_start();
        n = snprintf(line, sizeof(line), "ok ps2-core %d %s %s\n", PROTO, CORE_NAME, REV);
        if (memory) {
            /* and the emulator's own start: it gets its memory, makes its recompilers and installs its handler
             * before it looks for a BIOS. With none, it says so and undoes it all: that message is the good end. */
            bool loaded;
            memset(&info, 0, sizeof(info));
            info.path = game;
            last_err[0] = 0;
            loaded = retro_load_game(game ? &info : NULL);
            if (!loaded && !strstr(last_err, NO_BIOS)) {
                say("the emulator's own start", 0, last_err);
                n = snprintf(line, sizeof(line), "FAILED ps2-core %d %s %s: memory: the emulator's own start\n", PROTO, CORE_NAME, REV);
                if (write(out_fd, line, (size_t)n) != n) return 1;
                _exit(5);
            }
            say(loaded ? "the emulator's own start, with a BIOS" : "the emulator's own start, as far as it goes without a BIOS", 1, "");
            n = snprintf(line, sizeof(line), "ok ps2-core %d %s %s: memory ok\n", PROTO, CORE_NAME, REV);
        } else if (game || strcmp(system_dir, ".")) {
            /* with a BIOS: two seconds as fast as they go, which tells that the recompilers' code runs here, that
             * pictures come of it, and how fast this machine is at it */
            int64_t t0;
            memset(&info, 0, sizeof(info));
            info.path = game;
            if (!retro_load_game(game ? &info : NULL)) {
                fprintf(stderr, "ps2-core: check: %s did not load%s%s\n", game ? game : "the BIOS", last_err[0] ? ": " : "", last_err);
                _exit(3);
            }
            pads[0].kind = 2;
            pads_apply();
            t0 = now_ns();
            for (i = 0; i < CHECK_FRAMES; i++) { retro_run(); sound_n = 0; }
            n = snprintf(line, sizeof(line), "ok ps2-core %d %s %s: %d frames in %ld ms, %lu pictures of %ux%u\n",
                         PROTO, CORE_NAME, REV, CHECK_FRAMES, (long)((now_ns() - t0) / 1000000), frames_seen, last_w, last_h);
            if (!frames_seen) {
                fprintf(stderr, "ps2-core: check: %d frames of %s gave no picture\n", CHECK_FRAMES, game ? game : "the BIOS");
                _exit(4);
            }
        }
        if (write(out_fd, line, (size_t)n) != n) return 1;
        _exit(0);
    }

    for (i = 1; i < argc; i++) {
        const char *a = argv[i], *v = i + 1 < argc ? argv[i + 1] : NULL;
        if (!strcmp(a, "--resume")) resume = 1;
        else if (!v) return usage();
        else if (!strcmp(a, "--system")) { system_dir = v; i++; }
        else if (!strcmp(a, "--game")) { game = v; i++; }
        else if (!strcmp(a, "--saves")) { snprintf(save_dir, sizeof(save_dir), "%s", v); i++; }
        else if (!strcmp(a, "--state")) { state_path = v; i++; }
        else if (!strcmp(a, "--frames")) { ff_path = v; i++; }
        else if (!strcmp(a, "--shot")) { shot_path = v; i++; }
        else if (!strcmp(a, "--keep")) { keep_path = v; i++; }
        else if (!strcmp(a, "--pad")) {
            if (pad_script(v) != 0) { fprintf(stderr, "ps2-core: --pad: \"frame:buttons[:lx:ly:rx:ry],...\", frames rising\n"); return 64; }
            i++;
        }
        else if (!strcmp(a, "--bench")) { bench_n = atol(v); i++; }
        else if (!strcmp(a, "--skip")) { bench_skip = atol(v); i++; }
        else if (!strcmp(a, "--clock")) { fixed_clock = (time_t)atoll(v); i++; }
        else if (!strcmp(a, "--var")) { var_line(v, 1); i++; }
#ifdef PS2_CORE_GL
        else if (!strcmp(a, "--gl")) { gl_want = !strcmp(v, "es") ? RETRO_HW_CONTEXT_OPENGLES_VERSION : RETRO_HW_CONTEXT_OPENGL_CORE; i++; }
        else if (!strcmp(a, "--gl-device")) { gl_device = v; i++; }
#endif
        else return usage();
    }
    if (!strcmp(system_dir, ".") && !game) return usage();
    if (geteuid() == 0 && !getenv("PS2_CORE_ALLOW_ROOT")) {
        fprintf(stderr, "ps2-core: will not run a game as root\n");
        return 77;
    }

    be_careful();
    take_stdout();
    if (bench_n < 0) {
        nonblock(0);
        nonblock(out_fd);
        if (!ff_path && posix_memalign((void **)&frame_mem, 64, 16 + (size_t)MAX_W * MAX_H * 4) != 0) frame_mem = NULL;
    }

    threads_look(0, 0);
    core_start();
    threads_look(1, 0);
    if (bench_n < 0) {
        q_text('h', "{\"proto\":%d,\"core\":\"%s\",\"rev\":\"%s\",\"cpu\":\"recompiler\"}", PROTO, CORE_NAME, REV);
        q_flush();
    }

    memset(&info, 0, sizeof(info));
    info.path = game;
    last_err[0] = 0;
    if (!retro_load_game(game ? &info : NULL)) {
        jstr(esc, sizeof(esc), last_err[0] ? last_err : "the emulator could not load this game");
        if (bench_n >= 0) {
            dprintf(out_fd, "{\"ok\":false,\"error\":\"%s\"}\n", esc);
            _exit(3);
        }
        q_text('g', "{\"ok\":false,\"error\":\"%s\"}", esc);
        q_drain(2000);
        return 3;
    }
#ifdef PS2_CORE_GL
    if (gl_want && gl_begin() != 0) {
        if (bench_n >= 0) {
            dprintf(out_fd, "{\"ok\":false,\"error\":\"no GPU context for the emulator\"}\n");
            _exit(3);
        }
        /* (4: the loader takes it to mean that this GPU does not serve, and has the processor draw from then on) */
        note("no GPU context for the emulator");
        q_text('g', "{\"ok\":false,\"error\":\"The GPU gave the emulator nothing to draw with. Start the game again: the processor draws it then\"}");
        q_drain(2000);
        _exit(4);
    }
#endif
    threads_look(2, 0);
    pads[0].kind = 2;
    pads_apply();

    if (bench_n >= 0) {
        int r = bench(bench_n, bench_skip, resume, shot_path, keep_path);
        ff_close(1);
        core_stop();
        _exit(r);
    }

    state_ready();
    if (resume) resumed = state_load();
    retro_get_system_av_info(&av);
    if (av.timing.fps > 20.0 && av.timing.fps < 80.0) core_fps = av.timing.fps;
    frame_ns = (int64_t)(1e9 / core_fps);
    jstr(esc, sizeof(esc), ff_path ? ff_path : "");
    q_text('g', "{\"ok\":true,\"fps\":%.3f,\"rate\":%d,\"w\":%u,\"h\":%u,\"discs\":%u,\"disc\":%u,\"pal\":%s,"
                "\"resumed\":%s,\"state\":%lu,\"frames\":\"%s\",\"rgb32\":%s}",
           core_fps, (int)av.timing.sample_rate, av.geometry.base_width, av.geometry.base_height, disc_count(), disc_now(),
           retro_get_region() == RETRO_REGION_PAL ? "true" : "false", resumed ? "true" : "false",
           (unsigned long)state_len, esc, pix_fmt == RETRO_PIXEL_FORMAT_XRGB8888 ? "true" : "false");

    last_heard = stat_at = now_ns();
    cpu_at = cpu_ns();
    while (!want_exit && !app_gone) {
        struct pollfd p[2];
        int64_t t, wait;

        read_input();
        if (app_gone || want_exit) break;
        t = now_ns();
        if (running && t - last_heard > SILENCE_NS) {       /* the app was put away, or is stuck */
            running = 0;
            note("the app has gone quiet: holding the game");
            state_save(1);
        }
        {
            int ok;
            if (state_reap(0, &ok))
                q_text('s', "{\"ok\":%s,\"bytes\":%lu}", ok ? "true" : "false", (unsigned long)(ok ? state_len + 16 : 0));
        }
        if ((int)too_hot != hot_said) {
            hot_said = (int)too_hot;
            note(hot_said ? "the head unit is too hot: the game is held until it has cooled" : "cooled: the game goes on");
            next_frame = t;
        }
        if (running && !hot_said && t >= next_frame) {
            int64_t a, behind = t - next_frame;
            if (swap_to >= 0 && --swap_in <= 0) {
                if (dc.set_image_index) dc.set_image_index((unsigned)swap_to);
                dc.set_eject_state(false);
                swap_to = -1;
                send_disc();
            }
            pads_apply();
            if (behind > frame_ns) late++;
            if (buf_status) buf_status(true, behind > frame_ns ? 0 : 50, behind > frame_ns);
            a = now_ns();
            retro_run();
            run_ns += now_ns() - a;
            frames_run++;
            sound_send();
            if (fps_changed) { fps_changed = 0; frame_ns = (int64_t)(1e9 / core_fps); }
            next_frame += frame_ns;
            t = now_ns();
            if (t - next_frame > 8 * frame_ns) { next_frame = t; slips++; }  /* too far behind to catch up: run slow */
        }
        if (t - stat_at >= 1000000000LL) {
            double sec = (double)(t - stat_at) / 1e9;
            int64_t c = cpu_ns();
            char th[400];
            threads_json(th, sizeof(th), t - stat_at);
            fflush(NULL);                               /* what the emulator wrote to a memory card reaches its file */
            /* busy: the share of the second this thread spent in the emulator. cpu: what all the threads together
             * used, in hundredths of one processor (the head unit has four) */
            q_text('t', "{\"run\":%d,\"fps\":%.1f,\"shown\":%.1f,\"lost\":%lu,\"busy\":%d,\"cpu\":%d,\"late\":%lu,\"slips\":%lu,"
                        "\"w\":%u,\"h\":%u,\"queue\":%lu,\"nosound\":%lu,\"want\":%.2f,\"kb\":%ld,\"hot\":%d,\"th\":%s}",
                   running, (double)(frames_run - f0) / sec, (double)(frames_out - o0) / sec, frames_lost - l0,
                   (int)((double)run_ns * 100.0 / (double)(t - stat_at)), (int)((double)(c - cpu_at) * 100.0 / (double)(t - stat_at)),
                   late, slips, last_w, last_h, (unsigned long)q_bytes, lost_sound, core_fps, mem_kb("VmRSS"), hot_said, th);
            /* every fifteen seconds a line for the loader's log, which puts the head unit's temperature beside it */
            pace_run += frames_run - f0; pace_out += frames_out - o0; pace_late += late; pace_ns += t - stat_at; pace_cpu += c - cpu_at;
            if (pace_ns >= 15000000000LL) {
                if (pace_run)
                    fprintf(stderr, "ps2-core: pace %.1f of %.2f a second, %.1f shown, %lu late, all threads %d, %ld MB, last second %s\n",
                            (double)pace_run * 1e9 / (double)pace_ns, core_fps, (double)pace_out * 1e9 / (double)pace_ns, pace_late,
                            (int)((double)pace_cpu * 100.0 / (double)pace_ns), mem_kb("VmRSS") / 1024, th);
                pace_run = pace_out = pace_late = 0; pace_ns = pace_cpu = 0;
            }
            f0 = frames_run; o0 = frames_out; l0 = frames_lost;
            late = 0; slips = 0; run_ns = 0;
            stat_at = t;
            cpu_at = c;
        }
        if (q_flush() < 0) { app_gone = 1; break; }

        t = now_ns();
        wait = running && !hot_said ? next_frame - t : 200LL * 1000000LL;
        if (wait > 200LL * 1000000LL) wait = 200LL * 1000000LL;
        if (wait < 0) wait = 0;
        p[0].fd = 0; p[0].events = POLLIN; p[0].revents = 0;
        p[1].fd = out_fd; p[1].events = q_head ? POLLOUT : 0; p[1].revents = 0;
        {
            struct timespec ts;
            ts.tv_sec = (time_t)(wait / 1000000000LL);
            ts.tv_nsec = (long)(wait % 1000000000LL);
            ppoll(p, 2, &ts, NULL);
        }
    }

    {
        /* a state on its way to the disk gets there first; then the last one, when the game has run on since */
        int ok;
        state_reap(1, &ok);
        if (save_on_exit) state_save(0);
    }
    ff_close(1);
    if (!app_gone) {
        q_text('e', "{\"why\":\"%s\"}", "quit");
        q_drain(1000);
    }
    core_stop();
    _exit(0);
}
