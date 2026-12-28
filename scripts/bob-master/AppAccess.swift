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

    // Whether an app was started a moment ago, by Bob or by another app that hands it a document. Word needs seconds until that is there.
    nonisolated static func starting(_ app: NSRunningApplication) -> Bool { !app.isFinishedLaunching || app.launchDate.map { -$0.timeIntervalSinceNow < 20 } == true }

    func openForTask(_ id: String) async throws {
        let started = Self.running(id).map(Self.starting) ?? true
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

    // The app that Bob's last action brought up: a file opens in Word, a link in the browser. It was started since, or it is in front now, and no hand clicked, typed or swiped to
    // another desktop meanwhile. Nor is it what a step of its own opens beside the work.
    func cameUp(over target: String) -> NSRunningApplication? {
        guard Self.stepping == 0, let sent = Self.sent, case let ago = -sent.at.timeIntervalSinceNow, ago < 30 else { return nil }
        let swipe = CGEventType(rawValue: 30)!
        let since = { (state: CGEventSourceStateID, types: [CGEventType]) in types.contains { CGEventSource.secondsSinceLastEventType(state, eventType: $0) <= ago } }
        guard !since(.hidSystemState, [.leftMouseDown, .keyDown, .flagsChanged, swipe]) else { return nil }
        let others = NSWorkspace.shared.runningApplications.filter {
            $0.activationPolicy == .regular && $0.bundleIdentifier != target && $0.processIdentifier != getpid() && !sent.starting.contains($0.processIdentifier)
        }
        if let started = others.first(where: { $0.launchDate.map { $0 > sent.at } == true }) { return started }
        guard let front = others.first(where: \.isActive), let own = Self.running(target), !own.isHidden,
              sent.brought(front.processIdentifier, over: own.processIdentifier, among: Sent.windows(), keys: since(.combinedSessionState, [.keyDown, .flagsChanged, swipe])) else { return nil }
        return front
    }

    // The same once it is in front, which takes an app that was started some seconds. One that stays behind was not brought up for the person.
    func cameForward(over target: String, progress: (String) -> Void) async throws -> NSRunningApplication? {
        guard let app = cameUp(over: target) else { return nil }
        progress("\(app.localizedName ?? "Another app") is opening…")
        var quiet = 0
        for _ in 0..<400 where quiet < 40 && !app.isTerminated {
            if app.isActive { return app }
            if app.isFinishedLaunching { quiet += 1 }
            try await checkpoint()
            try await Task.sleep(for: .milliseconds(50))
        }
        Self.sent?.starting.insert(app.processIdentifier)
        return nil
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
