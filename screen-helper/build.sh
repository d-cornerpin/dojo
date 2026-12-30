#!/bin/bash
set -eu
cd "$(dirname "$0")"
mkdir -p build
for cpu in arm64 x86_64;do
  xcrun swiftc -target "$cpu-apple-macosx13.0" -O main.swift Input.swift Native.swift -o "build/$cpu"
done
xcrun lipo -create build/arm64 build/x86_64 -output build/dojo-screen
codesign -f -s - --identifier com.dojo.screen build/dojo-screen
