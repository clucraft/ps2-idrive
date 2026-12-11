/* sys/cdefs.h - empty, and here on purpose.
 *
 * The core's libretro-common/include/compat/ifaddrs.h includes <sys/cdefs.h> and uses nothing of it. glibc and the
 * BSDs have that header; musl, which ps2-core is built with, does not. core/build.js puts this folder last on the
 * include path, so the core's own file stays as it is.
 *
 * MIT (LICENSE at the repository's top). */
