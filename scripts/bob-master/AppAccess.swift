import AppKit
import ApplicationServices

extension Desktop {
    // The app a step names: allowed, checked and in front.
    func front(_ id: String) async throws -> NSRunningApplication {
        guard permits(id), let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else {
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
        let app = try await front(id)
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.15)
        // An app that has just come forward may give no answer for a moment.
        var busy = false
        for _ in 0..<20 {
            try Task.checkCancellation()
            do {
                if try attribute(root, kAXFocusedWindowAttribute) != nil { return }
                busy = false
            } catch is AppUnreadable { busy = true }
            try await Task.sleep(for: .milliseconds(100))
        }
        if busy { throw AppUnreadable() }
        throw MasterError("Open a window in \(id) and try again.")
    }

    func window(for bundleID: String) throws -> AXUIElement {
        guard permits(bundleID) else { throw MasterError("Allow \(bundleID) in Settings → Bob Master first.") }
        guard AXIsProcessTrusted() else { throw MasterError("Grant Bob Master Accessibility access in System Settings.") }
        let applications = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
        guard applications.count == 1, let application = applications.first else {
            throw MasterError("Open exactly one instance of \(bundleID) first.")
        }
        try Self.checkApp(bundleID, url: application.bundleURL)
        let app = AXUIElementCreateApplication(application.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.15)
        guard let window = try attribute(app, kAXFocusedWindowAttribute), CFGetTypeID(window) == AXUIElementGetTypeID() else {
            throw MasterError("No focused window found in \(bundleID).")
        }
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
        if [.keyDown, .keyUp].contains(event.type) { event.postToPid(pid) } else { event.post(tap: .cgSessionEventTap) }
    }

    // A picture of one window of an app. Fails on a Mac that has not allowed Bob to take pictures of windows.
    func capture(pid: pid_t, frame: CGRect, title: String? = nil) async throws -> CGImage {
        try await VisualLabel.capture(pid: pid, frame: frame, title: title)
    }
}
