/* gpu.h - a GPU for the emulator's OpenGL renderer. Only in ps2-core-gl (node core/build.js --gl); the static
 * loader/ps2-core has none of this and opens no GPU.
 *
 * Two ways to a display:
 *   --gl-device /dev/dri/renderD128   The head unit's way, and the only one allowed there: the render node is
 *                                     opened, a GBM device is made from it, and EGL is asked for a display on that.
 *                                     Anything that is not a render node is refused: /dev/dri/card0 is the
 *                                     compositor's and is never opened (CLAUDE.md, rule 5).
 *   without it                        "surfaceless": Mesa picks the driver. For trials on a PC, where there may be
 *                                     no render node at all (WSL).
 *
 * Either way there is no window and no surface. The emulator draws into a framebuffer of ours, and the finished
 * picture is read back into memory, where it goes the way the software renderer's pictures go.
 *
 * The context is made plainly: a version, and for desktop OpenGL the core profile. No priority and no other
 * parameter: one such parameter hung another owner's head unit.
 *
 * libEGL and libgbm are the machine's own, opened by name when the program runs; this project ships no graphics
 * library and no driver, and needs no header of theirs to build.
 *
 * ON THE CAR THIS HAS NOT RUN. The brief allows the hardware renderer there only after a plain context probe
 * (--gl-probe) has passed and the owner has said yes. */
#include <dlfcn.h>
#include <sys/sysmacros.h>

static void threads_look(int phase, int second);

static unsigned gl_want;                    /* --gl core | es: RETRO_HW_CONTEXT_OPENGL_CORE or .._OPENGLES_VERSION */
static const char *gl_device;               /* --gl-device: the render node; NULL: Mesa picks (a PC) */
static int gl_fd = -1;
static void *gl_gbm;
static void (*gbm_destroy)(void *);
static struct retro_hw_render_callback gl_hw;
static void *gl_dpy, *gl_ctx, *gl_cfg;
static unsigned gl_fbo, gl_tex, gl_rb;
static char gl_renderer[160], gl_version[160];

static void *(*e_GetPlatformDisplay)(unsigned, void *, const intptr_t *);
static void *(*e_GetDisplay)(void *);
static unsigned (*e_Initialize)(void *, int *, int *);
static unsigned (*e_Terminate)(void *);
static unsigned (*e_ChooseConfig)(void *, const int *, void **, int, int *);
static unsigned (*e_BindAPI)(unsigned);
static void *(*e_CreateContext)(void *, void *, void *, const int *);
static unsigned (*e_MakeCurrent)(void *, void *, void *, void *);
static unsigned (*e_DestroyContext)(void *, void *);
static void (*(*e_GetProcAddress)(const char *))(void);
static const char *(*e_QueryString)(void *, int);
static int (*e_GetError)(void);

static const unsigned char *(*g_GetString)(unsigned);
static void (*g_GetIntegerv)(unsigned, int *);
static void (*g_GenFramebuffers)(int, unsigned *);
static void (*g_BindFramebuffer)(unsigned, unsigned);
static void (*g_GenTextures)(int, unsigned *);
static void (*g_BindTexture)(unsigned, unsigned);
static void (*g_TexImage2D)(unsigned, int, int, int, int, int, unsigned, unsigned, const void *);
static void (*g_TexParameteri)(unsigned, unsigned, int);
static void (*g_FramebufferTexture2D)(unsigned, unsigned, unsigned, unsigned, int);
static void (*g_GenRenderbuffers)(int, unsigned *);
static void (*g_BindRenderbuffer)(unsigned, unsigned);
static void (*g_RenderbufferStorage)(unsigned, unsigned, int, int);
static void (*g_FramebufferRenderbuffer)(unsigned, unsigned, unsigned, unsigned);
static unsigned (*g_CheckFramebufferStatus)(unsigned);
static void (*g_ReadPixels)(int, int, int, int, unsigned, unsigned, void *);
static void (*g_BindBuffer)(unsigned, unsigned);
static void (*g_PixelStorei)(unsigned, int);
static void (*g_Finish)(void);
static const unsigned char *(*g_GetStringi)(unsigned, unsigned);

#define GL_FN(name) do { *(void **)&g_##name = (void *)e_GetProcAddress("gl" #name); if (!g_##name) { note("the GPU's library has no gl" #name); return 0; } } while (0)
#define EGL_FN(name) do { *(void **)&e_##name = dlsym(lib, "egl" #name); if (!e_##name) { note("libEGL has no egl" #name); return 0; } } while (0)

static uintptr_t gl_fbo_cb(void) { return gl_fbo; }
static retro_proc_address_t gl_proc_cb(const char *sym) { return (retro_proc_address_t)e_GetProcAddress(sym); }

static int gl_display(void)
{
    void *lib;
    int major = 0, minor = 0;
    if (gl_dpy) return 1;
    if (gl_device && !gl_gbm) {                         /* the render node, and a GBM device on it */
        struct stat st;
        void *g, *(*create)(int);
        /* looked at before it is opened: a card node (minor below 128) is the compositor's and is never opened */
        if (stat(gl_device, &st) != 0 || !S_ISCHR(st.st_mode) || major(st.st_rdev) != 226 || minor(st.st_rdev) < 128) {
            note("%s is not a GPU's render node: left alone", gl_device);
            return 0;
        }
        gl_fd = open(gl_device, O_RDWR | O_CLOEXEC | O_NOFOLLOW);
        if (gl_fd < 0) { note("cannot open %s: %s", gl_device, strerror(errno)); return 0; }
        if (fstat(gl_fd, &st) != 0 || !S_ISCHR(st.st_mode) || major(st.st_rdev) != 226 || minor(st.st_rdev) < 128) {
            note("%s is not a GPU's render node: left alone", gl_device);
            close(gl_fd); gl_fd = -1;
            return 0;
        }
        g = dlopen("libgbm.so.1", RTLD_NOW | RTLD_GLOBAL);
        if (!g) { note("no libgbm.so.1: %s", dlerror()); close(gl_fd); gl_fd = -1; return 0; }
        *(void **)&create = dlsym(g, "gbm_create_device");
        *(void **)&gbm_destroy = dlsym(g, "gbm_device_destroy");
        gl_gbm = create ? create(gl_fd) : NULL;
        if (!gl_gbm) { note("libgbm made no device of %s", gl_device); close(gl_fd); gl_fd = -1; return 0; }
    }
    lib = dlopen("libEGL.so.1", RTLD_NOW | RTLD_GLOBAL);
    if (!lib) { note("no libEGL.so.1: %s", dlerror()); return 0; }
    EGL_FN(GetDisplay); EGL_FN(Initialize); EGL_FN(Terminate); EGL_FN(BindAPI); EGL_FN(ChooseConfig); EGL_FN(CreateContext);
    EGL_FN(MakeCurrent); EGL_FN(DestroyContext); EGL_FN(GetProcAddress); EGL_FN(QueryString); EGL_FN(GetError);
    *(void **)&e_GetPlatformDisplay = dlsym(lib, "eglGetPlatformDisplay");                   /* EGL 1.5 */
    if (!e_GetPlatformDisplay) *(void **)&e_GetPlatformDisplay = (void *)e_GetProcAddress("eglGetPlatformDisplayEXT");
    if (e_GetPlatformDisplay) gl_dpy = gl_gbm ? e_GetPlatformDisplay(0x31D7 /* EGL_PLATFORM_GBM_KHR */, gl_gbm, NULL)
                                              : e_GetPlatformDisplay(0x31DD /* EGL_PLATFORM_SURFACELESS_MESA */, NULL, NULL);
    if (!gl_dpy) gl_dpy = e_GetDisplay(gl_gbm);         /* Mesa knows a GBM device when it is handed one */
    if (!gl_dpy || !e_Initialize(gl_dpy, &major, &minor)) { note("EGL gave no display (0x%x)", e_GetError()); gl_dpy = NULL; return 0; }
    note("EGL %d.%d, %s%s%s", major, minor, e_QueryString(gl_dpy, 0x3053 /* EGL_VENDOR */), gl_gbm ? ", on " : "", gl_gbm ? gl_device : "");
    return 1;
}

/* everything given back, in order: the display, the GBM device, the render node */
static void gl_close(void)
{
    if (gl_dpy) { e_Terminate(gl_dpy); gl_dpy = NULL; }
    if (gl_gbm) { if (gbm_destroy) gbm_destroy(gl_gbm); gl_gbm = NULL; }
    if (gl_fd >= 0) { close(gl_fd); gl_fd = -1; }
}

/* a context of this kind and version, made current with no surface; the picture goes into a framebuffer of ours */
static int gl_context(unsigned type, unsigned major, unsigned minor)
{
    int attr[8], n = 0;
    int es = type != RETRO_HW_CONTEXT_OPENGL_CORE && type != RETRO_HW_CONTEXT_OPENGL;
    if (!gl_display()) return 0;
    if (!e_BindAPI(es ? 0x30A0 /* EGL_OPENGL_ES_API */ : 0x30A2 /* EGL_OPENGL_API */)) { note("EGL has no %s here", es ? "OpenGL ES" : "OpenGL"); return 0; }
    attr[n++] = 0x3098; attr[n++] = (int)major;         /* EGL_CONTEXT_MAJOR_VERSION */
    attr[n++] = 0x30FB; attr[n++] = (int)minor;         /* EGL_CONTEXT_MINOR_VERSION */
    if (type == RETRO_HW_CONTEXT_OPENGL_CORE) { attr[n++] = 0x30FD; attr[n++] = 1; }    /* the core profile */
    attr[n] = 0x3038;                                   /* EGL_NONE */
    gl_ctx = e_CreateContext(gl_dpy, NULL /* no config */, NULL, attr);
    if (!gl_ctx) {                                      /* an EGL that wants a config named: any one that can do this API */
        int want[] = { 0x3040 /* EGL_RENDERABLE_TYPE */, es ? 0x0040 /* ES3 */ : 0x0008 /* OpenGL */, 0x3033 /* EGL_SURFACE_TYPE */, 0, 0x3038 }, got = 0;
        if (e_ChooseConfig(gl_dpy, want, &gl_cfg, 1, &got) && got > 0) gl_ctx = e_CreateContext(gl_dpy, gl_cfg, NULL, attr);
    }
    if (!gl_ctx) { note("EGL gave no %s %u.%u context (0x%x)", es ? "OpenGL ES" : "OpenGL", major, minor, e_GetError()); return 0; }
    if (!e_MakeCurrent(gl_dpy, NULL, NULL, gl_ctx)) {
        note("the context cannot be used without a surface (0x%x)", e_GetError());
        e_DestroyContext(gl_dpy, gl_ctx); gl_ctx = NULL;
        return 0;
    }
    GL_FN(GetString); GL_FN(GetIntegerv); GL_FN(GenFramebuffers); GL_FN(BindFramebuffer); GL_FN(GenTextures); GL_FN(BindTexture);
    GL_FN(TexImage2D); GL_FN(TexParameteri); GL_FN(FramebufferTexture2D); GL_FN(GenRenderbuffers); GL_FN(BindRenderbuffer);
    GL_FN(RenderbufferStorage); GL_FN(FramebufferRenderbuffer); GL_FN(CheckFramebufferStatus); GL_FN(ReadPixels); GL_FN(BindBuffer);
    GL_FN(PixelStorei); GL_FN(Finish); GL_FN(GetStringi);
    snprintf(gl_renderer, sizeof(gl_renderer), "%s", (const char *)g_GetString(0x1F01));
    snprintf(gl_version, sizeof(gl_version), "%s", (const char *)g_GetString(0x1F02));
    note("GPU: %s, %s", gl_renderer, gl_version);
    return 1;
}

static void gl_context_drop(void)
{
    if (!gl_ctx) return;
    e_MakeCurrent(gl_dpy, NULL, NULL, NULL);
    e_DestroyContext(gl_dpy, gl_ctx);
    gl_ctx = NULL;
    gl_fbo = gl_tex = gl_rb = 0;
}

/* the framebuffer the emulator shows its finished picture in */
static int gl_target(int depth)
{
    g_GenTextures(1, &gl_tex);
    g_BindTexture(0x0DE1, gl_tex);
    g_TexImage2D(0x0DE1, 0, 0x8058 /* RGBA8 */, MAX_W, MAX_H, 0, 0x1908, 0x1401, NULL);
    g_TexParameteri(0x0DE1, 0x2801, 0x2600);
    g_TexParameteri(0x0DE1, 0x2800, 0x2600);
    g_BindTexture(0x0DE1, 0);
    g_GenFramebuffers(1, &gl_fbo);
    g_BindFramebuffer(0x8D40, gl_fbo);
    g_FramebufferTexture2D(0x8D40, 0x8CE0, 0x0DE1, gl_tex, 0);
    if (depth) {
        g_GenRenderbuffers(1, &gl_rb);
        g_BindRenderbuffer(0x8D41, gl_rb);
        g_RenderbufferStorage(0x8D41, 0x88F0 /* DEPTH24_STENCIL8 */, MAX_W, MAX_H);
        g_BindRenderbuffer(0x8D41, 0);
        g_FramebufferRenderbuffer(0x8D40, 0x821A, 0x8D41, gl_rb);
    }
    if (g_CheckFramebufferStatus(0x8D40) != 0x8CD5) { note("the GPU refused the framebuffer for the picture"); return 0; }
    g_BindFramebuffer(0x8D40, 0);
    return 1;
}

/* RETRO_ENVIRONMENT_SET_HW_RENDER: the emulator asks for a context of one kind; yes only if it could be made */
static bool gl_set(struct retro_hw_render_callback *cb)
{
    unsigned t = cb->context_type;
    int es = t == RETRO_HW_CONTEXT_OPENGLES2 || t == RETRO_HW_CONTEXT_OPENGLES3 || t == RETRO_HW_CONTEXT_OPENGLES_VERSION;
    unsigned major = t == RETRO_HW_CONTEXT_OPENGLES2 ? 2 : t == RETRO_HW_CONTEXT_OPENGLES3 ? 3 : cb->version_major;
    unsigned minor = t == RETRO_HW_CONTEXT_OPENGLES2 || t == RETRO_HW_CONTEXT_OPENGLES3 ? 0 : cb->version_minor;
    if (t == RETRO_HW_CONTEXT_NONE) return true;
    if (gl_ctx) return false;
    if (gl_want == RETRO_HW_CONTEXT_OPENGL_CORE ? t != RETRO_HW_CONTEXT_OPENGL_CORE : !es) return false;
    threads_look(2, 0);                                 /* the emulator's own threads so far */
    if (!gl_context(t, major, minor) || !gl_target(cb->depth)) { gl_context_drop(); return false; }
    threads_look(4, 0);                                 /* and those the GPU's driver has just made */
    cb->get_current_framebuffer = gl_fbo_cb;
    cb->get_proc_address = gl_proc_cb;
    gl_hw = *cb;
    return true;
}

/* after the game is loaded: the emulator opens its renderer on the context */
static int gl_begin(void)
{
    if (!gl_ctx) { note("the emulator asked for no GPU context, or none could be made"); return -1; }
    if (gl_hw.context_reset) gl_hw.context_reset();
    return 0;
}

static void gl_end(void)
{
    if (gl_ctx && gl_hw.context_destroy) gl_hw.context_destroy();
}

/* the finished picture, read back from the GPU: w x h dots as 0x00RRGGBB, the top row first */
static int gl_read(unsigned w, unsigned h, uint32_t *out)
{
    static uint8_t *tmp;
    int was_fb = 0, was_pbo = 0, was_align = 4, was_row = 0;
    unsigned x, y;
    if (!tmp) tmp = malloc((size_t)MAX_W * MAX_H * 4);
    if (!tmp || !gl_ctx) return 0;
    g_GetIntegerv(0x8CAA, &was_fb);                     /* what the emulator had bound for reading, put back below */
    g_GetIntegerv(0x88ED, &was_pbo);
    g_GetIntegerv(0x0D05, &was_align);
    g_GetIntegerv(0x0D02, &was_row);
    g_BindFramebuffer(0x8CA8, gl_fbo);
    g_BindBuffer(0x88EB, 0);
    g_PixelStorei(0x0D05, 1);
    g_PixelStorei(0x0D02, 0);
    g_ReadPixels(0, 0, (int)w, (int)h, 0x1908, 0x1401, tmp);
    g_PixelStorei(0x0D02, was_row);
    g_PixelStorei(0x0D05, was_align);
    g_BindBuffer(0x88EB, (unsigned)was_pbo);
    g_BindFramebuffer(0x8CA8, (unsigned)was_fb);
    for (y = 0; y < h; y++) {
        const uint8_t *s = tmp + (size_t)(gl_hw.bottom_left_origin ? h - 1 - y : y) * w * 4;
        for (x = 0; x < w; x++) out[(size_t)y * w + x] = ((uint32_t)s[x * 4] << 16) | ((uint32_t)s[x * 4 + 1] << 8) | s[x * 4 + 2];
    }
    return 1;
}

/* does the context that is current name this extension */
static int gl_has(const char *name)
{
    int n = 0, i;
    g_GetIntegerv(0x821D /* GL_NUM_EXTENSIONS */, &n);
    for (i = 0; i < n; i++) {
        const char *e = (const char *)g_GetStringi(0x1F03, (unsigned)i);
        if (e && !strcmp(e, name)) return 1;
    }
    return 0;
}

/* --gl-probe [--gl-device NODE]: which contexts this machine gives, what they say they are, and which of the things
 * the emulator's renderer asks for are there. A context is made plainly, asked for its strings, and given back;
 * nothing is drawn. One line each. */
static int gl_probe(void)
{
    static const struct { unsigned type, major, minor; const char *name; } k[] = {
        { RETRO_HW_CONTEXT_OPENGLES_VERSION, 3, 1, "OpenGL ES 3.1" }, { RETRO_HW_CONTEXT_OPENGLES_VERSION, 3, 2, "OpenGL ES 3.2" },
        { RETRO_HW_CONTEXT_OPENGL_CORE, 3, 3, "OpenGL 3.3 core" }, { RETRO_HW_CONTEXT_OPENGL_CORE, 4, 5, "OpenGL 4.5 core" } };
    /* the first of each row is what the renderer cannot do without (on ES 3.2 the first three are part of it) */
    static const char *const es[] = { "GL_EXT_shader_io_blocks", "GL_OES_draw_elements_base_vertex", "GL_OES_draw_buffers_indexed",
        "GL_EXT_clip_control", "GL_EXT_blend_func_extended", "GL_EXT_buffer_storage", "GL_EXT_copy_image", "GL_OES_copy_image",
        "GL_EXT_shader_framebuffer_fetch", "GL_NV_texture_barrier", "GL_EXT_texture_norm16", "GL_EXT_color_buffer_float",
        "GL_KHR_parallel_shader_compile", NULL };
    static const char *const gl[] = { "GL_ARB_shading_language_420pack", "GL_ARB_clip_control", "GL_ARB_copy_image", "GL_ARB_texture_barrier",
        "GL_ARB_buffer_storage", "GL_ARB_direct_state_access", "GL_ARB_viewport_array", "GL_ARB_shader_storage_buffer_object",
        "GL_ARB_gpu_shader5", "GL_KHR_parallel_shader_compile", "GL_ARB_parallel_shader_compile", NULL };
    unsigned i;
    int any = 0;
    if (!gl_display()) { printf("no display: the GPU was not opened, or EGL refused\n"); gl_close(); return 1; }
    printf("EGL: %s - %s\n", e_QueryString(gl_dpy, 0x3054 /* EGL_VERSION */), e_QueryString(gl_dpy, 0x3053));
    for (i = 0; i < sizeof(k) / sizeof(k[0]); i++) {
        if (gl_context(k[i].type, k[i].major, k[i].minor)) {
            const char *const *x = k[i].type == RETRO_HW_CONTEXT_OPENGL_CORE ? gl : es;
            int size = 0;
            g_GetIntegerv(0x0D33 /* GL_MAX_TEXTURE_SIZE */, &size);
            printf("%s: yes - %s - %s - textures to %d\n", k[i].name, gl_renderer, gl_version, size);
            printf("%s: has", k[i].name);
            for (; *x; x++) if (gl_has(*x)) printf(" %s", *x + 3);
            x = k[i].type == RETRO_HW_CONTEXT_OPENGL_CORE ? gl : es;
            printf("\n%s: lacks", k[i].name);
            for (; *x; x++) if (!gl_has(*x)) printf(" %s", *x + 3);
            printf("\n");
            gl_context_drop();
            any = 1;
        } else printf("%s: no\n", k[i].name);
    }
    gl_close();
    return any ? 0 : 1;
}
