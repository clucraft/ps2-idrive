/* padtest.c - "Pad Test", a PlayStation 2 program written for this project.
 *
 * The one game the project may carry: it is ours. It shows every button and both sticks of the gamepad in port 1,
 * and how hard the two triggers are pressed; plays a tone while a face button is held; and counts frames, with two
 * bars that run across evenly, so a stutter can be seen. It is the loader's self-check, the gamepad's test and
 * the lightest thing the benchmark runs: what the emulator costs when the console has next to nothing to do.
 *
 * The screen is ps1-idrive's Pad Test (padtest/padtest.c there), laid out again for 640 x 448. What a PlayStation 2
 * changes: a program cannot reach the gamepad or the sound chip itself. They hang off the console's second
 * processor, and that one is spoken to through modules. So this uses the PS2SDK: the gamepad and sound modules
 * that are in every console's own ROM (rom0:SIO2MAN, rom0:PADMAN, rom0:LIBSD), and the SDK's audsrv module, which
 * the build puts into the program. The picture goes through gsKit. Which means it needs a BIOS to run, like every
 * PlayStation 2 program.
 *
 * Nothing here waits for anything: a gamepad that is not there, or a module that did not load, is a line on the
 * screen and the frames keep counting.
 *
 * Built by tools/build-padtest.js with the PS2SDK in a container. MIT, see ../LICENSE; the SDK's parts that end up
 * in the program are under the Academic Free License 2.0 (../NOTICE).
 */
#include <string.h>
#include <tamtypes.h>
#include <kernel.h>
#include <sifrpc.h>
#include <loadfile.h>
#include <iopcontrol.h>
#include <iopheap.h>
#include <sbv_patches.h>
#include <libpad.h>
#include <audsrv.h>
#include <gsKit.h>
#include <dmaKit.h>

/* The SDK's start-up would ask the console for its clock and time zone. Nothing here wants the time. */
void _libcglue_timezone_update(void) {}
void _libcglue_rtc_update(void) {}

/* the SDK's sound module, put into the program by the build (bin2c) */
extern unsigned char audsrv_irx[];
extern unsigned int size_audsrv_irx;

/* ------------------------------------------------------------------ picture */

static GSGLOBAL *gs;

/* Everything is laid out on 320 x 224 and drawn twice the size. Colours are written blue-green-red, as in the
 * PlayStation 1 program this comes from. */
static void rect(int x, int y, int w, int h, u32 bgr)
{
    gsKit_prim_sprite(gs, (float)(x * 2), (float)(y * 2), (float)((x + w) * 2), (float)((y + h) * 2), 0,
        GS_SETREG_RGBAQ(bgr & 0xff, (bgr >> 8) & 0xff, (bgr >> 16) & 0xff, 0x80, 0x00));
}

static void video_init(void)
{
    gs = gsKit_init_global();
    gs->Mode = GS_MODE_NTSC;                    /* 60 pictures a second on every console, whatever its region */
    gs->Interlace = GS_INTERLACED;
    gs->Field = GS_FIELD;
    gs->Width = 640;
    gs->Height = 448;
    gs->PSM = GS_PSM_CT24;
    gs->PSMZ = GS_PSMZ_16S;
    gs->ZBuffering = GS_SETTING_OFF;
    gs->DoubleBuffering = GS_SETTING_ON;
    gs->PrimAlphaEnable = GS_SETTING_OFF;
    dmaKit_init(D_CTRL_RELE_OFF, D_CTRL_MFD_OFF, D_CTRL_STS_UNSPEC, D_CTRL_STD_OFF, D_CTRL_RCYC_8, 1 << DMA_CHANNEL_GIF);
    dmaKit_chan_init(DMA_CHANNEL_GIF);
    gsKit_init_screen(gs);
    gsKit_mode_switch(gs, GS_ONESHOT);
}

static void frame_begin(void) { gsKit_clear(gs, GS_SETREG_RGBAQ(0x08, 0x10, 0x18, 0x80, 0x00)); }

static void frame_end(void)
{
    gsKit_queue_exec(gs);
    gsKit_sync_flip(gs);                        /* waits for the next picture, then shows this one */
}

/* A 3x5 letter is five rows of three dots, top row first. */
#define G(a, b, c, d, e) (u16)(((a) << 12) | ((b) << 9) | ((c) << 6) | ((d) << 3) | (e))
static const u16 digits[10] = {
    G(7,5,5,5,7), G(2,6,2,2,7), G(7,1,7,4,7), G(7,1,7,1,7), G(5,5,7,1,1),
    G(7,4,7,1,7), G(7,4,7,5,7), G(7,1,1,1,1), G(7,5,7,5,7), G(7,5,7,1,7),
};
static const u16 letters[26] = {
    G(7,5,7,5,5), G(6,5,6,5,6), G(7,4,4,4,7), G(6,5,5,5,6), G(7,4,7,4,7), G(7,4,7,4,4), G(7,4,5,5,7),
    G(5,5,7,5,5), G(7,2,2,2,7), G(1,1,1,5,7), G(5,5,6,5,5), G(4,4,4,4,7), G(5,7,7,5,5), G(6,5,5,5,5),
    G(7,5,5,5,7), G(7,5,7,4,4), G(7,5,5,7,1), G(7,5,6,5,5), G(7,4,7,1,7), G(7,2,2,2,2), G(5,5,5,5,7),
    G(5,5,5,5,2), G(5,5,7,7,5), G(5,5,2,5,5), G(5,5,2,2,2), G(7,1,2,4,7),
};

static void text(int x, int y, int s, u32 bgr, const char *t)
{
    for (; *t; t++, x += 4 * s) {
        u16 g = 0;
        int row, col;
        if (*t >= '0' && *t <= '9') g = digits[*t - '0'];
        else if (*t >= 'A' && *t <= 'Z') g = letters[*t - 'A'];
        else if (*t == '-') g = G(0,0,7,0,0);
        for (row = 0; row < 5; row++)
            for (col = 0; col < 3; col++)
                if (g & (1u << (14 - row * 3 - col))) rect(x + col * s, y + row * s, s, s, bgr);
    }
}

static void number(int x, int y, int s, u32 bgr, u32 v, int places)
{
    char b[12];
    int i;
    for (i = places - 1; i >= 0; i--) { b[i] = (char)('0' + v % 10); v /= 10; }
    b[places] = 0;
    text(x, y, s, bgr, b);
}

static void hex2(int x, int y, int s, u32 bgr, u32 v)
{
    static const char h[] = "0123456789ABCDEF";
    char b[3];
    b[0] = h[(v >> 4) & 15]; b[1] = h[v & 15]; b[2] = 0;
    text(x, y, s, bgr, b);
}

/* ------------------------------------------------------------------ the second processor and its modules */

static int have_pad_driver, have_sound;

static void modules(void)
{
    int result = 0;

    /* Start the second processor afresh with the ROM's own set of modules, so this begins the same way whatever
     * ran before it, and let it take a module out of this program's memory (the ROM's loader refuses otherwise). */
    sceSifInitRpc(0);
    while (!SifIopReset("", 0)) ;
    while (!SifIopSync()) ;
    sceSifInitRpc(0);
    SifLoadFileInit();
    SifInitIopHeap();
    sbv_patch_enable_lmb();

    have_pad_driver = SifLoadModule("rom0:SIO2MAN", 0, NULL) >= 0 && SifLoadModule("rom0:PADMAN", 0, NULL) >= 0;
    have_sound = SifLoadModule("rom0:LIBSD", 0, NULL) >= 0
        && SifExecModuleBuffer(audsrv_irx, size_audsrv_irx, 0, NULL, &result) >= 0 && result != 1;
}

/* ------------------------------------------------------------------ gamepad */

static char pad_area[256] __attribute__((aligned(64)));
static int pad_open, pad_step;

/* One look at the gamepad a frame. Switching the sticks on and asking for pressures is what a game does; each
 * takes the gamepad a few frames, so it is done a step at a time and never waited for. Returns 1 with st filled. */
static int pad_poll(struct padButtonStatus *st)
{
    int state, i, n;
    if (!pad_open) return 0;
    state = padGetState(0, 0);
    if (state == PAD_STATE_DISCONN) { pad_step = 0; return 0; }
    if (state != PAD_STATE_STABLE && state != PAD_STATE_FINDCTP1) return 0;
    if (pad_step < 3 && padGetReqState(0, 0) != PAD_RSTAT_BUSY) {
        if (pad_step == 0) {
            n = padInfoMode(0, 0, PAD_MODETABLE, -1);
            pad_step = 3;                                       /* a gamepad with buttons only stays as it is */
            for (i = 0; i < n; i++)
                if (padInfoMode(0, 0, PAD_MODETABLE, i) == PAD_TYPE_DUALSHOCK) {
                    padSetMainMode(0, 0, PAD_MMODE_DUALSHOCK, PAD_MMODE_LOCK);
                    pad_step = 1;
                    break;
                }
        } else if (pad_step == 1) {
            pad_step = 3;
            if (padInfoPressMode(0, 0) == 1) { padEnterPressMode(0, 0); pad_step = 2; }
        } else pad_step = 3;
    }
    return padRead(0, 0, st) != 0;
}

/* ------------------------------------------------------------------ sound */

#define RATE 48000
#define PER_FRAME (RATE / 60)                                   /* 800 samples, left and right */
static s16 wave[PER_FRAME * 2] __attribute__((aligned(64)));

static void sound_init(void)
{
    struct audsrv_fmt_t f;
    if (!have_sound) return;
    if (audsrv_init() != 0) { have_sound = 0; return; }
    f.bits = 16; f.freq = RATE; f.channels = 2;
    if (audsrv_set_format(&f) != 0) { have_sound = 0; return; }
    audsrv_set_volume(MAX_VOLUME);
}

static int sound_queued, sound_fed;                             /* bytes waiting (for the screen), and blocks handed over */

/* Keep three frames of sound waiting: a square wave of that many cycles a second, or silence. The first block goes
 * out whatever the module says is waiting: it starts playing only when it is given something, and until then it
 * counts half of its own buffer as waiting. */
static void sound_feed(int hz)
{
    static u32 phase;
    u32 step = hz ? (u32)(((u64)(u32)hz << 32) / RATE) : 0;
    int i, n;
    if (!have_sound) return;
    for (n = 0; n < 4 && (!sound_fed || (sound_queued = audsrv_queued()) < 3 * (int)sizeof(wave)); n++) {
        for (i = 0; i < PER_FRAME; i++) {
            s16 v = 0;
            if (hz) { phase += step; v = (phase & 0x80000000u) ? 3000 : -3000; }
            wave[2 * i] = v;
            wave[2 * i + 1] = v;
        }
        audsrv_play_audio((const char *)wave, (int)sizeof(wave));
        sound_fed = 1;
    }
}

/* ------------------------------------------------------------------ the screen */

#define GREY 0x00505050u
#define WHITE 0x00F0F0F0u
#define DIM 0x00909090u
#define AMBER 0x0000C0F0u
#define ORANGE 0x000080FFu
#define GREEN 0x0060E060u

static void key(int x, int y, int w, int h, int down, u32 lit, const char *label)
{
    rect(x, y, w, h, down ? lit : GREY);
    if (label) text(x + (w - (int)(label[1] ? 7 : 3) * 2) / 2 + 1, y + (h - 10) / 2, 2, down ? 0x00000000u : DIM, label);
}

/* a shoulder button, and under it how hard it is pressed */
static void shoulder(int x, int y, int w, int down, int pressure, int live, const char *label)
{
    key(x, y, w, 14, down, AMBER, label);
    rect(x, y + 16, w, 3, 0x00302010u);
    if (live) rect(x, y + 16, (w * pressure) / 255, 3, AMBER);
}

static void stick(int x, int y, int ax, int ay, int down, int live)
{
    rect(x, y, 48, 48, down ? AMBER : GREY);
    rect(x + 2, y + 2, 44, 44, 0x00302010u);
    rect(x + 23, y + 4, 2, 40, 0x00403020u);
    rect(x + 4, y + 23, 40, 2, 0x00403020u);
    if (live) rect(x + 2 + (ax * 40) / 255, y + 2 + (ay * 40) / 255, 4, 4, WHITE);
}

int main(void)
{
    struct padButtonStatus st;
    u32 frame = 0;

    memset(&st, 0, sizeof(st));
    modules();
    video_init();
    if (have_pad_driver) {
        padInit(0);
        pad_open = padPortOpen(0, 0, pad_area) != 0;
    }
    sound_init();

    for (;;) {
        u32 b = 0;
        int lx = 128, ly = 128, rx = 128, ry = 128, hz = 0, id = 0, analog = 0, pressure = 0;

        if (pad_poll(&st)) {
            id = st.mode;
            b = (u32)(~st.btns) & 0xffff;
            analog = (id >> 4) == 7 || (id >> 4) == 5;
            pressure = id == 0x79;
            if (analog) { rx = st.rjoy_h; ry = st.rjoy_v; lx = st.ljoy_h; ly = st.ljoy_v; }
        }

        frame_begin();
        text(16, 8, 3, WHITE, "PS2 PAD TEST");
        if (!have_pad_driver) text(16, 28, 2, ORANGE, "NO PAD MODULE");
        else if (!id) text(16, 28, 2, ORANGE, "NO PAD IN PORT 1");
        else {
            text(16, 28, 2, DIM, "PAD");
            hex2(48, 28, 2, WHITE, (u32)id);
            text(72, 28, 2, DIM, pressure ? "STICKS AND PRESSURE" : analog ? "STICKS ON" : "DIGITAL");
        }

        shoulder(24, 42, 44, (b >> 10) & 1, st.l1_p, pressure, "L1");
        shoulder(72, 42, 36, (b >> 8) & 1, st.l2_p, pressure, "L2");
        shoulder(212, 42, 36, (b >> 9) & 1, st.r2_p, pressure, "R2");
        shoulder(252, 42, 44, (b >> 11) & 1, st.r1_p, pressure, "R1");

        key(48, 66, 22, 22, (b >> 4) & 1, WHITE, "U");
        key(48, 114, 22, 22, (b >> 6) & 1, WHITE, "D");
        key(24, 90, 22, 22, (b >> 7) & 1, WHITE, "L");
        key(72, 90, 22, 22, (b >> 5) & 1, WHITE, "R");

        key(250, 66, 22, 22, (b >> 12) & 1, 0x0080E060u, "T");      /* triangle: green */
        key(250, 114, 22, 22, (b >> 14) & 1, 0x00F0A060u, "X");     /* cross: blue */
        key(226, 90, 22, 22, (b >> 15) & 1, 0x00C080F0u, "S");      /* square: pink */
        key(274, 90, 22, 22, (b >> 13) & 1, 0x004040F0u, "O");      /* circle: red */

        key(112, 72, 44, 14, b & 1, WHITE, "SE");
        key(164, 72, 44, 14, (b >> 3) & 1, WHITE, "ST");

        stick(104, 98, lx, ly, (b >> 1) & 1, analog);
        stick(168, 98, rx, ry, (b >> 2) & 1, analog);

        text(16, 156, 2, DIM, "FRAME");
        number(64, 156, 2, WHITE, frame, 6);
        text(16, 172, 2, DIM, "SOUND");
        if (have_sound) {
            text(64, 172, 2, GREEN, "ON");
            number(88, 172, 2, sound_queued < 0 ? ORANGE : DIM, (u32)(sound_queued < 0 ? -sound_queued : sound_queued), 5);
        } else text(64, 172, 2, ORANGE, "NONE");
        text(176, 156, 2, DIM, "T X S O");
        text(176, 172, 2, DIM, "PLAY A TONE");
        rect((int)(frame % 304), 194, 16, 8, GREEN);                /* runs across in five seconds, evenly */
        rect((int)((frame * 4) % 304), 206, 16, 4, 0x00F0A060u);
        frame_end();

        if (b & (1u << 14)) hz = 262;
        else if (b & (1u << 13)) hz = 330;
        else if (b & (1u << 15)) hz = 392;
        else if (b & (1u << 12)) hz = 523;
        sound_feed(hz);
        frame++;
    }
    return 0;
}
