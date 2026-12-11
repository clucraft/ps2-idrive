/* mgvf.h - the frame file mgu-render shows as a video ("MGVF").
 *
 * The format is the renderer's (struct mgu_video_head in mgu-store's native/mgu-render/src/proto.h, and the
 * "video" part of its PROTOCOL.md): a file /dev/shm/mgu-video-<name> holds this header and then nslot pictures of
 * w * h * 3 / 2 bytes each, rows without padding. The writer fills slot (slot + 1) % nslot, then stores slot, then
 * seq + 1. The renderer reads seq and slot, then that slot. With three slots the writer is two pictures away from
 * the one being read, so nobody takes a lock.
 *
 * halflife-idrive writes the same file (port/engine/platform/mgu/mgvf.h, vid_mgu.c); that ran on the car on
 * 2026-11-20. This header is written for this project from the renderer's description.
 *
 * MIT (LICENSE at the repository's top).
 */
#ifndef MGVF_H
#define MGVF_H

#include <stdint.h>

#define MGVF_MAGIC     0x4656474du      /* "MGVF" */
#define MGVF_VERSION   1u
#define MGVF_MIN_SIDE  16u
#define MGVF_MAX_SIDE  2048u
#define MGVF_SLOTS     3u
#define MGVF_APP_LIMIT (12u << 20)      /* the renderer's limit on one app's frame files */

enum { MGVF_I420 = 0, MGVF_NV12 = 1 };  /* the Y plane, then U, then V; NV12 only where the renderer offers it */
enum { MGVF_BT601 = 0, MGVF_BT709 = 1 };

struct mgvf_head {
    uint32_t magic, version;            /* MGVF_MAGIC, MGVF_VERSION */
    uint32_t w, h;                      /* even, MGVF_MIN_SIDE..MGVF_MAX_SIDE */
    uint32_t seq, slot, nslot;          /* pictures written so far, the newest one's slot, slots (1..4) */
    uint32_t matrix, full;              /* MGVF_BT601 or MGVF_BT709; 0 limited (16-235), 1 full range */
    uint32_t format;                    /* MGVF_I420 or MGVF_NV12 */
    uint32_t pad[6];                    /* 64 bytes in all */
};

#endif
