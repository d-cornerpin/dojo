#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
dir=$(mktemp -d)
trap 'rm -f "$dir/bench"; rmdir "$dir"' EXIT
swiftc -D SIMULATED main.swift Input.swift bench/StandIn.swift -o "$dir/bench"
if { otool -L "$dir/bench"; nm -u "$dir/bench"; } | grep -E 'Accessibility|AXUIElement|AppKit|ScreenCaptureKit|CGEvent'; then exit 1; fi
echo 'Stand-in only. No native control symbols.'
python3 bench/check.py "$dir/bench"
