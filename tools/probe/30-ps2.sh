#!/bin/sh
# What ps2-idrive still needs to know of the head unit:
#   - the Mesa version and which GL libraries are there (halflife-idrive's 03-gfx-libs.sh skipped symbolic
#     links, and every library on the unit is reached through one);
#   - what the kernel lets a program do with memory (an emulator's recompiler wants pages it may write and run,
#     and reserves gigabytes of address space);
#   - the versions of the Store's parts today;
#   - what the user "nobody" already keeps under /var/opt (the disk lets that user hold about 390 MB in all);
#   - what the PS1 loader's emulator said when it checked itself on this car.
# Read-only. External commands: only cat ls dmesg zcat grep readlink uname lsmod head hexdump.
# Run: ssh <head-unit> sh -s < tools/probe/30-ps2.sh

PATH=/usr/sbin:/usr/bin:/sbin:/bin
sec()  { echo; echo "=== $* ==="; }
val()  { cat "$1" 2>/dev/null || echo "?"; }

# The file a name leads to, through at most eight links. readlink gives one step; a target without a leading
# slash is beside the link.
real() {
  f=$1; n=0
  while [ -L "$f" ] && [ "$n" -lt 8 ]; do
    t=$(readlink "$f")
    case "$t" in /*) f=$t ;; *) f=${f%/*}/$t ;; esac
    n=$((n + 1))
  done
  echo "$f"
}

sec gl-libraries
for d in /usr/lib /lib /usr/lib/dri /etc/alternatives; do
  [ -d "$d" ] || continue
  echo "--- $d"
  ls -l "$d" | grep -E 'libGL|libOpenGL|libEGL|libGLES|libglapi|libgbm|libdrm|_dri|libvulkan|libwayland-egl|libva'
done

sec mesa-version
for f in /usr/lib/dri/i965_dri.so /usr/lib/dri/iris_dri.so /usr/lib/dri/swrast_dri.so /usr/lib/dri/kms_swrast_dri.so \
         /usr/lib/libEGL.so.1 /usr/lib/libEGL.so /usr/lib/libGLESv2.so.2 /usr/lib/libgbm.so.1 /usr/lib/libglapi.so.0 \
         /usr/lib/libGL.so.1 /usr/lib/libOpenGL.so.0; do
  [ -e "$f" ] || continue
  r=$(real "$f")
  echo "--- $f is $r"
  [ -f "$r" ] || { echo "(no such file)"; continue; }
  ls -l "$r"
  grep -a -o -E 'Mesa [0-9]+\.[0-9]+(\.[0-9]+)?(-[a-z0-9.]+)?' "$r" | head -3
  grep -a -o -E '(OpenGL ES |OpenGL )?[1-4]\.[0-9] \(Core Profile\)|GLSL ES [0-9]\.[0-9]+|#version [0-9]+( es| core)?' "$r" | head -6
  echo "mentions: GL_ARB_clip_control=$(grep -a -c 'GL_ARB_clip_control' "$r") GL_ARB_copy_image=$(grep -a -c 'GL_ARB_copy_image' "$r") GL_ARB_shading_language_420pack=$(grep -a -c 'GL_ARB_shading_language_420pack' "$r") GL_EXT_blend_func_extended=$(grep -a -c 'GL_EXT_blend_func_extended' "$r") EGL_KHR_create_context=$(grep -a -c 'EGL_KHR_create_context' "$r") EGL_KHR_surfaceless_context=$(grep -a -c 'EGL_KHR_surfaceless_context' "$r") EGL_MESA_platform_gbm=$(grep -a -c 'EGL_MESA_platform_gbm' "$r") EGL_KHR_platform_gbm=$(grep -a -c 'EGL_KHR_platform_gbm' "$r")"
done

sec cpu
grep -m 1 -E '^model name' /proc/cpuinfo
grep -m 1 -E '^flags' /proc/cpuinfo
grep -E '^cpu MHz' /proc/cpuinfo
echo "no_turbo: $(val /sys/devices/system/cpu/intel_pstate/no_turbo)  governor: $(val /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor)  max: $(val /sys/devices/system/cpu/cpu0/cpufreq/scaling_max_freq)"
for c in /sys/devices/system/cpu/cpu0/cache/index*; do
  [ -d "$c" ] && echo "cache L$(val "$c/level") $(val "$c/type"): $(val "$c/size"), shared with cpus $(val "$c/shared_cpu_list")"
done
cat /proc/loadavg

sec memory-rules
for f in /proc/sys/vm/overcommit_memory /proc/sys/vm/overcommit_ratio /proc/sys/vm/max_map_count /proc/sys/vm/mmap_min_addr \
         /proc/sys/vm/swappiness /proc/sys/kernel/randomize_va_space /proc/sys/kernel/yama/ptrace_scope \
         /proc/sys/kernel/threads-max /proc/sys/fs/suid_dumpable /proc/sys/kernel/core_pattern; do
  echo "$f: $(val "$f")"
done
echo "lsm: $(val /sys/kernel/security/lsm)"
grep -E 'MemTotal|MemAvailable|SwapTotal|SwapFree|CommitLimit|Committed_AS|Shmem:|VmallocTotal' /proc/meminfo
echo "--- memory file systems, and whether a program may be run from them"
grep -E ' (/dev/shm|/tmp|/run|/var/opt|/media[^ ]*) ' /proc/mounts

sec temperature
for h in /sys/class/hwmon/hwmon*; do
  [ -d "$h" ] || continue
  echo "--- $h: $(val "$h/name")"
  for t in "$h"/temp*_input; do
    [ -r "$t" ] && echo "${t##*/}: $(val "$t")  label: $(val "${t%_input}_label")  max: $(val "${t%_input}_max")  crit: $(val "${t%_input}_crit")"
  done
done
for c in /sys/class/thermal/cooling_device*; do
  [ -d "$c" ] && echo "${c##*/}: $(val "$c/type") state $(val "$c/cur_state") of $(val "$c/max_state")"
done

sec store-parts
for l in /var/opt/*/current; do
  [ -L "$l" ] && echo "$l is at $(readlink "$l")"
done
echo "--- renderer and controller gate"
ls -l /run/mgu-render /run/mgu-renderd 2>&1 | head -12

sec games-user
echo "--- the data disk, and its limits for users"
grep -E ' /var/opt ' /proc/mounts
ls -ln /var/opt/aquota.user /var/opt/aquota.group 2>&1
echo "--- what the loaders keep (sizes in bytes; the owner is a number, 65534 is nobody)"
for l in /var/opt/clucraft-nes-loader/library /var/opt/clucraft-snes-loader/library /var/opt/clucraft-ps1-loader/library /var/opt/clucraft-halflife/state; do
  [ -d "$l" ] || continue
  echo "--- $l"
  ls -lnR "$l" 2>&1 | grep -v -E '^total|^$' | head -120
done

sec ps1-on-this-car
for f in /var/opt/public/oap/oap_*/data/clucraft_ps1.log; do
  [ -r "$f" ] || continue
  echo "--- $f"
  echo "lines: $(grep -c '' "$f")"
  grep -E 'checked itself|self-check' "$f" | head -20
  grep -E 'a second|of 60|of 50' "$f" | head -40
done
echo "(end)"
