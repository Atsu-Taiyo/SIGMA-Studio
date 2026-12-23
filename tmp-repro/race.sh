#!/bin/bash
# $1=alone: one app makes the key first. $1=together: the two apps start on the empty keyring.
E="$ELECTRON"; a="$(mktemp -d)"; b="$(mktemp -d)"; c="$(mktemp -d)"
[ "$1" = alone ] && RACE="write $c" "$E" tmp-repro 2>/dev/null
RACE="write $a" "$E" tmp-repro 2>/dev/null & RACE="write $b" "$E" tmp-repro 2>/dev/null & wait
for d in "$a" "$b"; do RACE="read $d" "$E" tmp-repro 2>/dev/null | grep RACE; done
