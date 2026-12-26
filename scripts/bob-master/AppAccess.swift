import AppKit
import ApplicationServices

extension Desktop {
    // The app a step names: allowed, checked and in front.
    func front(_ id: String) async throws -> NSRunningApplication {
        // Of two copies of an app, such as two versions, the one that is open counts.
        guard permits(id), let url = Self.running(id)?.bundleURL ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else {
            throw MasterError("Could not find the requested app. Check its name and desktop permissions.")
        }
        try Self.checkApp(id, url: url)
        guard AXIsProcessTrusted() else { throw MasterError("Grant Bob Master Accessibility access in System Settings.") }
        try Task.checkCancellation()
        let app = try await Self.bringForward(url)
        guard app.bundleIdentifier == id else { throw MasterError("The opened app did not match the request.") }
        return app
    }

    func openForTask(_ id: String) async throws {
        let started = Self.running(id) == nil
        let app = try await front(id)
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.15)
        // An app that has just come forward may give no answer for a moment, and one that was just started can take many
        // seconds to show a window. An app that is open without one is opened again, which a click on its icon does too.
        var busy = false
        for turn in 0..<(started ? 200 : 60) {
            try Task.checkCancellation()
            if turn == 10, !started, let url = app.bundleURL { _ = try? await NSWorkspace.shared.openApplication(at: url, configuration: .init()) }
            do {
                if try attribute(root, kAXFocusedWindowAttribute) != nil {
                    if id == MacSettings.app { try await settingsArrive(root) }
                    return
                }
                busy = false
            } catch is AppUnreadable { busy = true }
            try await Task.sleep(for: .milliseconds(100))
        }
        if busy { throw AppUnreadable() }
        throw MasterError("Open a window in \(app.localizedName ?? id) and try again.")
    }

    func window(for bundleID: String) throws -> AXUIElement {
        guard permits(bundleID) else { throw MasterError("Allow \(bundleID) in Settings → Bob Master first.") }
        guard AXIsProcessTrusted() else { throw MasterError("Grant Bob Master Accessibility access in System Settings.") }
        guard let application = Self.running(bundleID) else { throw MasterError("Open \(bundleID) first.") }
        try Self.checkApp(bundleID, url: application.bundleURL)
        let app = AXUIElementCreateApplication(application.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.15)
        // With a menu of its toolbar open, Finder has no focused window, only a main one.
        guard let window = try attribute(app, kAXFocusedWindowAttribute) ?? attribute(app, kAXMainWindowAttribute), CFGetTypeID(window) == AXUIElementGetTypeID() else {
            throw MasterError("No focused window found in \(bundleID).")
        }
        if bundleID == MacSettings.app { try checkSettings(unsafeBitCast(window, to: AXUIElement.self)) }
        return unsafeBitCast(window, to: AXUIElement.self)
    }

    // What is on the screen at a point, whichever app it belongs to.
    func onScreen(at point: CGPoint) -> AXUIElement? {
        var hit: AXUIElement?
        return AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit) == .success ? hit : nil
    }

    // Hands a key to one app, never to the whole session, where it would land wherever the keyboard focus is. A click
    // goes through the screen to the window at its place: handed to one app it names no window and reaches no view
    // there (measured on macOS 26, with and without the window fields set). So the caller checks first that the
    // window at that place is the one it means.
    func post(_ event: CGEvent, to pid: pid_t) {
        if [.keyDown, .keyUp, .flagsChanged].contains(event.type) { event.postToPid(pid) } else { event.post(tap: .cgSessionEventTap) }
    }

    // A picture of one window of an app. Fails on a Mac that has not allowed Bob to take pictures of windows.
    func capture(pid: pid_t, frame: CGRect, title: String? = nil) async throws -> CGImage {
        try await VisualLabel.capture(pid: pid, frame: frame, title: title)
    }

    // The same with the menus and lists that the app opened over it in windows of their own.
    func captureApp(pid: pid_t, frame: CGRect) async throws -> CGImage {
        try await VisualLabel.captureApp(pid: pid, frame: frame)
    }
}
