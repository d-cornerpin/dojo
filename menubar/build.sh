#!/bin/bash
set -e

# ════════════════════════════════════════
# Build DOJO Menu Bar App
# Compiles the Swift source into a macOS .app bundle
# ════════════════════════════════════════

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_NAME="DOJO"
BUNDLE_ID="com.dojo.menubar"
OUTPUT_DIR="$SCRIPT_DIR/build"
APP_DIR="$OUTPUT_DIR/$APP_NAME.app"

echo "🥋 Building DOJO Menu Bar app..."

rm -rf "$OUTPUT_DIR"
mkdir -p "$APP_DIR/Contents/MacOS"
mkdir -p "$APP_DIR/Contents/Resources"

# Compile Swift for Apple silicon and Intel, joined into one program
echo "   Compiling..."
for arch in arm64 x86_64; do
    swiftc "$SCRIPT_DIR/DojoMenuBar.swift" \
        -o "$OUTPUT_DIR/$APP_NAME-$arch" \
        -framework Cocoa \
        -framework Carbon \
        -parse-as-library \
        -O \
        -target "$arch-apple-macos13"
done
lipo -create -output "$APP_DIR/Contents/MacOS/$APP_NAME" "$OUTPUT_DIR/$APP_NAME"-{arm64,x86_64}
rm "$OUTPUT_DIR/$APP_NAME"-{arm64,x86_64}

# Copy the logo (a vector PDF) into the bundle, from beside this script or else from the folder
# above the repository.
ICON_PDF="$SCRIPT_DIR/dojologo.pdf"
[[ -f "$ICON_PDF" ]] || ICON_PDF="$PROJECT_ROOT/../dojologo.pdf"
if [[ -f "$ICON_PDF" ]]; then
    cp "$ICON_PDF" "$APP_DIR/Contents/Resources/dojologo.pdf"
    echo "   Icon included"
else
    echo "   ⚠️  dojologo.pdf not found, menu bar app will use the SF Symbol fallback"
fi

# Create Info.plist
cat > "$APP_DIR/Contents/Info.plist" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key>
    <string>$APP_NAME</string>
    <key>CFBundleDisplayName</key>
    <string>Agent D.O.J.O.</string>
    <key>CFBundleIdentifier</key>
    <string>$BUNDLE_ID</string>
    <key>CFBundleVersion</key>
    <string>1.0</string>
    <key>CFBundleShortVersionString</key>
    <string>1.0</string>
    <key>CFBundleExecutable</key>
    <string>$APP_NAME</string>
    <key>LSMinimumSystemVersion</key>
    <string>13.0</string>
    <key>LSUIElement</key>
    <true/>
    <key>NSHighResolutionCapable</key>
    <true/>
</dict>
</plist>
EOF

echo "✅ Built: $APP_DIR"
echo "   To install: cp -r \"$APP_DIR\" /Applications/"
echo "   To run: open \"$APP_DIR\""
