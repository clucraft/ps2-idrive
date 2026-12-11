/*
 * cpu_model.c - does this processor have what the program was built for?
 *
 * Taken from ps1-idrive's core/cpu_model.c. That one also carries two symbols PCSX-ReARMed needs at link time
 * (__cpu_model, __cpu_indicator_init); LRPS2 asks the processor itself (libretro-common's features_cpu.c), so
 * they are gone here. What is left is the frontend's question, and it asks for more than the PS1 one did:
 * -march=silvermont lets the compiler use everything on the list below, not only SSE4.2 and POPCNT, so each is
 * looked for and the first one missing is named. The head unit's Atom A3960 has them all.
 *
 * MIT (LICENSE at the repository's top).
 */
#if defined(__x86_64__) || defined(__i386__)
#include <cpuid.h>
#include <stddef.h>

static const char *missing(void)
{
    static const struct { unsigned bit; const char *name; } ecx1[] = {
        { 0, "SSE3" }, { 1, "PCLMULQDQ" }, { 9, "SSSE3" }, { 13, "CMPXCHG16B" }, { 19, "SSE4.1" }, { 20, "SSE4.2" },
        { 22, "MOVBE" }, { 23, "POPCNT" }, { 30, "RDRAND" }
    };
    unsigned int a, b, c, d;
    size_t i;
    if (!__get_cpuid(1, &a, &b, &c, &d)) return "CPUID";
    if (!(d & (1u << 15))) return "CMOV";
    if (!(d & (1u << 24))) return "FXSR";
    if (!(d & (1u << 26))) return "SSE2";
    for (i = 0; i < sizeof(ecx1) / sizeof(ecx1[0]); i++) if (!(c & (1u << ecx1[i].bit))) return ecx1[i].name;
    if (!__get_cpuid(0x80000001u, &a, &b, &c, &d)) return "CPUID 80000001h";
    if (!(c & (1u << 0))) return "LAHF/SAHF";
    if (!(c & (1u << 8))) return "PREFETCHW";
    return NULL;
}

/* for the frontend: 1 when the processor has what this build uses (-march=silvermont) */
int mgu_cpu_ok(void) { return missing() == NULL; }
/* the first thing it lacks, or "nothing" */
const char *mgu_cpu_missing(void) { const char *m = missing(); return m ? m : "nothing"; }
#else
int mgu_cpu_ok(void) { return 1; }
const char *mgu_cpu_missing(void) { return "nothing"; }
#endif
