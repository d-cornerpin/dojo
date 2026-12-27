import Cocoa
import Carbon

// Carbon passes a registered hot key to a C callback, which forwards it to the app.
private func quickChatHandler(_ call: EventHandlerCallRef?, _ event: EventRef?, _ userData: UnsafeMutableRawPointer?) -> OSStatus {
    (NSApp.delegate as? DojoMenuBarApp)?.quickChat()
    return noErr
}

@main
class DojoMenuBarApp: NSObject, NSApplicationDelegate, NSMenuDelegate {
    var statusItem: NSStatusItem!
    var statusMenuItem: NSMenuItem!
    var rollbackMenuItem: NSMenuItem!
    var healthTimer: Timer?
    var isRunning = false
    var hotKeyRef: EventHotKeyRef?

    static func main() {
        let app = NSApplication.shared
        let delegate = DojoMenuBarApp()
        app.delegate = delegate
        app.run()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Hide the dock icon: menu bar only
        NSApp.setActivationPolicy(.accessory)

        // Create status bar item
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)

        if let button = statusItem.button {
            // The DOJO logo (a monochrome silhouette), loaded from the app
            // bundle or ~/.dojo/. It's a template image so it adapts to the
            // light/dark menu bar.
            if let icon = loadIcon() {
                icon.isTemplate = true
                icon.size = NSSize(width: 18, height: 18)
                button.image = icon
            } else if let symbol = NSImage(systemSymbolName: "figure.martial.arts", accessibilityDescription: "DOJO") {
                // Fallback if the logo asset is missing: a monochrome SF Symbol
                // that also adapts to light/dark.
                symbol.isTemplate = true
                button.image = symbol
            } else {
                // Last resort, when neither icon can be loaded.
                button.title = "🥋"
            }
            button.toolTip = "Agent D.O.J.O."
        }

        // Build menu
        let menu = NSMenu()
        // We manage enablement ourselves (the rollback item disables when there
        // is no backup to restore), so don't let AppKit auto-toggle items.
        menu.autoenablesItems = false
        menu.delegate = self

        statusMenuItem = NSMenuItem(title: "Checking status...", action: nil, keyEquivalent: "")
        statusMenuItem.isEnabled = false
        menu.addItem(statusMenuItem)

        menu.addItem(NSMenuItem.separator())

        let enterItem = NSMenuItem(title: "Enter the Dojo", action: #selector(openDashboard), keyEquivalent: "d")
        enterItem.target = self
        menu.addItem(enterItem)

        // Quick Chat: same shortcut as the global hot key, shown in the menu so it is discoverable.
        let quickChatItem = NSMenuItem(title: "Quick Chat", action: #selector(quickChat), keyEquivalent: "d")
        quickChatItem.keyEquivalentModifierMask = [.control, .option]
        quickChatItem.target = self
        menu.addItem(quickChatItem)

        menu.addItem(NSMenuItem.separator())

        let startItem = NSMenuItem(title: "Start Server", action: #selector(startServer), keyEquivalent: "")
        startItem.target = self
        menu.addItem(startItem)

        let stopItem = NSMenuItem(title: "Stop Server", action: #selector(stopServer), keyEquivalent: "")
        stopItem.target = self
        menu.addItem(stopItem)

        // Roll back to the previous version, using the backup the updater saved.
        // Works even when the server won't boot (it shells out to a self-contained
        // script, not the API). Title/enabled state is refreshed on menu open.
        rollbackMenuItem = NSMenuItem(title: "Roll Back…", action: #selector(rollBack), keyEquivalent: "")
        rollbackMenuItem.target = self
        menu.addItem(rollbackMenuItem)
        refreshRollbackItem()

        menu.addItem(NSMenuItem.separator())

        let quitItem = NSMenuItem(title: "Quit Menu Bar", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu

        // Control-Option-D works from anywhere on the Mac, and needs no macOS permission.
        RegisterEventHotKey(UInt32(kVK_ANSI_D), UInt32(controlKey | optionKey),
                            EventHotKeyID(signature: 0x444F4A4F, id: 1),
                            GetApplicationEventTarget(), 0, &hotKeyRef)
        InstallEventHandler(GetApplicationEventTarget(), quickChatHandler, 1,
                            [EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))],
                            nil, nil)

        // Check health immediately and then every 10 seconds
        checkHealth()
        healthTimer = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in
            self?.checkHealth()
        }
    }

    func loadIcon() -> NSImage? {
        // The logo ships as a vector PDF (added to the bundle by build.sh and
        // dropped into ~/.dojo/ by the installer). A PNG is also accepted as a
        // fallback. Bundle copy wins; ~/.dojo/ is the runtime fallback.
        for ext in ["pdf", "png"] {
            if let bundlePath = Bundle.main.path(forResource: "dojologo", ofType: ext),
               let img = NSImage(contentsOfFile: bundlePath) {
                return img
            }
        }
        let homeDir = FileManager.default.homeDirectoryForCurrentUser
        for ext in ["pdf", "png"] {
            let p = homeDir.appendingPathComponent(".dojo/dojologo.\(ext)").path
            if FileManager.default.fileExists(atPath: p), let img = NSImage(contentsOfFile: p) {
                return img
            }
        }
        return nil
    }

    func checkHealth() {
        guard let url = URL(string: "http://localhost:3001/api/health") else { return }

        // Shorter than the 10 seconds between checks, so a server that stopped answering shows at the next one.
        let task = URLSession.shared.dataTask(with: URLRequest(url: url, timeoutInterval: 8)) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self = self else { return }

                if let data = data,
                   let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let ok = json["ok"] as? Bool, ok,
                   let info = json["data"] as? [String: Any] {

                    self.isRunning = true
                    let agents = info["agents"] as? Int ?? 0
                    let uptime = info["uptime"] as? Int ?? 0
                    let uptimeStr = self.formatUptime(uptime)

                    self.statusMenuItem.title = info["db"] as? String == "error"
                        ? "🟡 Running, but its database has an error"
                        : "🟢 Running: \(agents) agents, uptime \(uptimeStr)"

                    if let button = self.statusItem.button {
                        button.appearsDisabled = false
                    }
                } else {
                    self.isRunning = false
                    // Only a refused connection means nothing is there: a server busy with a long start does not answer.
                    self.statusMenuItem.title = (error as? URLError)?.code == .cannotConnectToHost
                        ? "🔴 Server not running"
                        : "🟡 Starting, or not answering"

                    if let button = self.statusItem.button {
                        button.appearsDisabled = true
                    }
                }
            }
        }
        task.resume()
    }

    func formatUptime(_ seconds: Int) -> String {
        if seconds < 60 { return "\(seconds)s" }
        if seconds < 3600 { return "\(seconds / 60)m" }
        if seconds < 86400 { return "\(seconds / 3600)h \((seconds % 3600) / 60)m" }
        return "\(seconds / 86400)d \((seconds % 86400) / 3600)h"
    }

    @objc func openDashboard() {
        if let url = URL(string: "http://localhost:3001") {
            NSWorkspace.shared.open(url)
        }
    }

    // Open the chat with a picture of the window the owner was looking at, so the
    // question can be about what is on screen. Falls back to the plain dashboard.
    @objc func quickChat() {
        var address = "http://localhost:3001"
        if let number = frontWindowNumber() {
            address += "/?window=\(number)"
        }
        if let url = URL(string: address) {
            NSWorkspace.shared.open(url)
        }
    }

    // The front-most ordinary window (layer 0) owned by another app: our own
    // windows and the desktop never count as what the owner was looking at.
    func frontWindowNumber() -> Int? {
        let mine = Int(ProcessInfo.processInfo.processIdentifier)
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        return windows.first {
            ($0[kCGWindowLayer as String] as? Int ?? -1) == 0 &&
            ($0[kCGWindowOwnerPID as String] as? Int ?? mine) != mine
        }?[kCGWindowNumber as String] as? Int
    }

    @objc func startServer() {
        runServerScript("start.sh", status: "🟡 Starting...", failed: "Dojo did not start", recheckAfter: 5)
    }

    @objc func stopServer() {
        runServerScript("stop.sh", status: "🔴 Stopping...", failed: "Dojo did not stop", recheckAfter: 3)
    }

    func runServerScript(_ name: String, status: String, failed: String, recheckAfter seconds: Double) {
        let scriptPath = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".dojo/scripts/\(name)").path
        guard FileManager.default.fileExists(atPath: scriptPath) else { return }

        statusMenuItem.title = status
        runScript(scriptPath) { [weak self] succeeded, output in
            if !succeeded { self?.showResult(title: failed, text: output) }
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { self?.checkHealth() }
        }
    }

    // Runs one maintenance script in the background; `done` gets its result and everything it printed, on the main thread.
    func runScript(_ path: String, done: @escaping (Bool, String) -> Void) {
        DispatchQueue.global().async {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/bin/bash")
            process.arguments = [path]
            let pipe = Pipe()
            process.standardOutput = pipe
            process.standardError = pipe

            var succeeded = false
            var output: String
            do {
                try process.run()
                output = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
                process.waitUntilExit()
                succeeded = process.terminationStatus == 0
            } catch {
                output = "Failed to launch \((path as NSString).lastPathComponent): \(error.localizedDescription)"
            }
            DispatchQueue.main.async { done(succeeded, output.isEmpty ? "(no output)" : output) }
        }
    }

    // Refresh the rollback item right before the menu is shown, so the version
    // shown (and whether it's available) is always current.
    func menuWillOpen(_ menu: NSMenu) {
        refreshRollbackItem()
    }

    let rollbackScript = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(".dojo/scripts/rollback.sh").path

    // The build rollback.sh would restore, asked of the script itself (--print-target), so the
    // menu names the same build the rollback picks. `data` is the time of the data copy that goes
    // back with it ("none" when there is no copy), or nil when the data stays as it is.
    func newestBackup() -> (path: String, version: String, data: String?)? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/bash")
        process.arguments = [rollbackScript, "--print-target"]
        let pipe = Pipe()
        process.standardOutput = pipe
        guard (try? process.run()) != nil else { return nil }
        let lines = (String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "")
            .split(separator: "\n").map { String($0) }
        process.waitUntilExit()
        guard let out = lines.first, !out.isEmpty else { return nil }
        let name = (out as NSString).lastPathComponent
        let data = lines.dropFirst().first.map { String($0.dropFirst("data ".count)) }
        return (out, name.hasPrefix("platform.backup-") ? String(name.dropFirst("platform.backup-".count)) : name, data)
    }

    func refreshRollbackItem() {
        guard rollbackMenuItem != nil else { return }
        if !FileManager.default.fileExists(atPath: rollbackScript) {
            rollbackMenuItem.title = "Roll Back…"
            rollbackMenuItem.isEnabled = true
        } else if let backup = newestBackup() {
            rollbackMenuItem.title = "Roll Back to \(backup.version)…"
            rollbackMenuItem.isEnabled = true
        } else {
            rollbackMenuItem.title = "Roll Back (no backup found)"
            rollbackMenuItem.isEnabled = false
        }
    }

    @objc func rollBack() {
        let scriptPath = rollbackScript
        guard FileManager.default.fileExists(atPath: scriptPath) else {
            showResult(title: "Rollback unavailable",
                       text: "rollback.sh was not found in ~/.dojo/scripts. Reinstall or update DOJO to get it.")
            return
        }
        guard let backup = newestBackup() else { return }

        var dataText = ""
        if backup.data == "none" {
            dataText = " The update changed your data and there is no copy of it from before the update, so Roll Back will stop and change nothing."
        } else if let when = backup.data {
            dataText = " Your data also goes back to the copy taken \(when). Everything since then is set aside in a dated copy, not deleted."
        }
        let confirm = NSAlert()
        confirm.messageText = "Roll back DOJO to \(backup.version)?"
        confirm.informativeText = "The current version will be set aside (kept for diagnosis) and the server restarted on \(backup.version).\(dataText) Use this if an update left the server unable to start."
        confirm.alertStyle = .warning
        confirm.addButton(withTitle: "Roll Back")
        confirm.addButton(withTitle: "Cancel")
        NSApp.activate(ignoringOtherApps: true)
        guard confirm.runModal() == .alertFirstButtonReturn else { return }

        statusMenuItem.title = "🟡 Rolling back to \(backup.version)..."

        runScript(scriptPath) { [weak self] succeeded, output in
            self?.showResult(title: succeeded ? "Rolled back to \(backup.version)" : "Rollback failed", text: output)
            // Give launchd a few seconds to bring the restored build up.
            DispatchQueue.main.asyncAfter(deadline: .now() + 6) { self?.checkHealth() }
        }
    }

    func showResult(title: String, text: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle: "OK")
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }

    @objc func quitApp() {
        NSApp.terminate(nil)
    }
}
