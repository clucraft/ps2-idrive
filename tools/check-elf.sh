#!/bin/bash
# check-elf.sh - could this program load and run on the head unit?
#
#     bash tools/check-elf.sh loader/ps2-core [more files]
#     bash tools/check-elf.sh --dynamic loader/ps2-core-gl
#
# --dynamic: the files that follow may ask for libraries, as the emulator with the GPU renderer must (it opens the
# head unit's own graphics library). Then the loader has to be named where the head unit has it, the libraries
# asked for have to be glibc's own, and nothing newer than glibc 2.27 may be wanted.
#
# The head unit has glibc 2.27, no /lib64, and an Atom A3960 (Goldmont): SSE4.2, AES, SHA, MOVBE, POPCNT,
# PCLMULQDQ, and no AVX, AVX2, AVX-512, FMA, BMI or LZCNT. halflife-idrive's check of the same name looks at
# which libraries a program asks for; the programs here ask for none, so this one checks that, and then reads
# every instruction in the file. Needs readelf and objdump (Linux, or WSL).
#
# What it cannot see is code the emulator writes while it runs (its recompilers). That is held by the frontend:
# every question about the processor goes through mgu_cpu_features() in core/ps2_core.c, which leaves out what
# the Atom has not.
set -u
fail=0
# instructions an Atom A3960 does not have (AVX and FMA are caught by their registers and their v- names)
bad='andn|bextr|blsi|blsr|blsmsk|pdep|pext|bzhi|mulx|rorx|sarx|shlx|shrx|adcx|adox|rdpid|clwb|clzero|gf2p8[a-z]*|movdiri|movdir64b|sha512[a-z0-9]*|kmov[bwdq]|xop|tzmsk|blcfill'
# LZCNT: the FLAC decoder (libretro-common, formats/flac/rflac.c) carries a hand-written LZCNT for processors that
# have one, and takes it only when asked-for features say so - which the frontend never lets them. This many
# are in the file; one more would be somebody else's.
known_lzcnt=${KNOWN_LZCNT:-23}

dynamic=0
allowed="libc.so.6 libm.so.6 libdl.so.2 libpthread.so.0 librt.so.1 ld-linux-x86-64.so.2"
for f in "$@"; do
  if [ "$f" = "--dynamic" ]; then dynamic=1; continue; fi
  problems=""
  head=$(readelf -hW "$f" 2>/dev/null)
  echo "$head" | grep -q 'Class:.*ELF64' || problems="$problems not-64-bit"
  echo "$head" | grep -q 'Machine:.*X86-64' || problems="$problems not-x86-64"
  segs=$(readelf -lW "$f" 2>/dev/null)
  what="static, no loader"
  if [ "$dynamic" -eq 1 ]; then
    echo "$head" | grep -q -E 'Type:.*(EXEC|DYN)' || problems="$problems not-a-program"
    interp=$(echo "$segs" | sed -n 's/.*Requesting program interpreter: \(.*\)\]/\1/p')
    [ "$interp" = "/lib/ld-linux-x86-64.so.2" ] || problems="$problems loader=${interp:-none}"
    for n in $(readelf -dW "$f" 2>/dev/null | sed -n 's/.*(NEEDED).*\[\(.*\)\]/\1/p'); do
      case " $allowed " in *" $n "*) ;; *) problems="$problems needs=$n";; esac
    done
    top=$(objdump -T "$f" 2>/dev/null | grep -o 'GLIBC_[0-9.]*' | sed 's/GLIBC_//' | sort -uV | tail -1)
    [ -n "$top" ] && [ "$(printf '%s\n2.27\n' "$top" | sort -V | tail -1)" = "2.27" ] || problems="$problems glibc=${top:-unknown}"
    what="glibc <= $top, loader $interp, no library but glibc's"
  else
    echo "$head" | grep -q 'Type:.*EXEC' || problems="$problems not-a-plain-program"
    echo "$segs" | grep -q 'INTERP' && problems="$problems wants-a-loader"
    echo "$segs" | grep -q 'DYNAMIC' && problems="$problems wants-libraries"
  fi
  echo "$segs" | grep 'GNU_STACK' | grep -q 'RWE' && problems="$problems stack-is-executable"

  dis=$(mktemp)
  objdump -d --no-show-raw-insn "$f" > "$dis" 2>/dev/null
  lines=$(wc -l < "$dis")
  [ "$lines" -gt 1000 ] || problems="$problems could-not-read-its-code"
  wide=$(grep -c -E '%[yz]mm[0-9]|%k[0-7]' "$dis")
  vex=$(grep -c -E '^\s+[0-9a-f]+:\s+v[a-z0-9]+\s' "$dis")
  other=$(grep -o -E "^\s+[0-9a-f]+:\s+($bad)\s" "$dis" | awk '{print $2}' | sort | uniq -c | tr -s ' \n' ' ')
  lz=$(grep -c -E '^\s+[0-9a-f]+:\s+lzcnt\s' "$dis")
  rm -f "$dis"
  [ "$wide" -eq 0 ] || problems="$problems avx-registers=$wide"
  [ "$vex" -eq 0 ] || problems="$problems avx-instructions=$vex"
  [ -z "$other" ] || problems="$problems not-on-this-atom:[$other]"
  [ "$lz" -le "$known_lzcnt" ] || problems="$problems lzcnt=$lz(known:$known_lzcnt)"

  if [ -n "$problems" ]; then
    echo "FAIL $f:$problems"
    fail=1
  else
    echo "ok   $f ($what, $lines lines of code read: no AVX, FMA or BMI; $lz LZCNT, the FLAC decoder's, never taken)"
  fi
done
exit $fail
