import AppKit
import ApplicationServices
import ScreenCaptureKit
import Vision

struct VisualLabel {
    let text: String
    let frame: CGRect

    static func project(_ box: CGRect, into window: CGRect) -> CGRect {
        CGRect(x: window.minX + box.minX * window.width, y: window.minY + (1 - box.maxY) * window.height,
               width: box.width * window.width, height: box.height * window.height)
    }

    func matches(_ labels: [VisualLabel]) -> Bool {
        let candidates = labels.filter { $0.text == text }
        guard candidates.count == 1, let other = candidates.first else { return false }
        return abs(other.frame.midX - frame.midX) <= 3 && abs(other.frame.midY - frame.midY) <= 3
            && frame.contains(CGPoint(x: other.frame.midX, y: other.frame.midY))
    }

    static func recognize(_ image: CGImage, window: CGRect) throws -> [VisualLabel] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .fast
        request.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { observation in
            guard let match = observation.topCandidates(1).first, match.confidence >= 0.5 else { return nil }
            let text = match.string.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, text.utf16.count <= 160, !AppControl.sensitive([text]) else { return nil }
            return VisualLabel(text: text, frame: project(observation.boundingBox, into: window))
        }
    }

    // Several windows of one app can cover the same rectangle, such as two snapped to one half of the screen. The title
    // of the window Bob works in tells them apart. Where none carries it, the one in front counts, as Bob works in the
    // window in front of the others. `windows` run from front to back.
    static func windowIndex(_ windows: [(CGRect, String?)], frame: CGRect, title: String?) -> Int? {
        let matches = windows.indices.filter { index in
            let bounds = windows[index].0
            return abs(bounds.minX - frame.minX) <= 1 && abs(bounds.minY - frame.minY) <= 1
                && abs(bounds.width - frame.width) <= 1 && abs(bounds.height - frame.height) <= 1
        }
        return matches.first { title != nil && windows[$0].1 == title } ?? matches.first
    }

    // A picture of one window, without its shadow or the pointer, at up to two pixels a point.
    static func capture(pid: pid_t, frame: CGRect, title: String? = nil) async throws -> CGImage {
        guard #available(macOS 14, *) else { throw MasterError("Reading a window from a picture of it needs macOS 14 or later.") }
        // macOS would ask in the middle of the request. The person allows it from Bob → Permissions.
        guard CGPreflightScreenCaptureAccess() else {
            throw MasterError("Bob may not take a picture of this window yet. Choose Bob → Permissions → Let Bob read windows without labels, then ask again.")
        }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        // The window server's own list runs from front to back. The list of windows for pictures promises no order.
        let shown = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let order = shown.compactMap { $0[kCGWindowNumber as String] as? CGWindowID }
        let windows = content.windows.filter { $0.owningApplication?.processID == pid && $0.windowLayer == 0 }
            .sorted { (order.firstIndex(of: $0.windowID) ?? order.count) < (order.firstIndex(of: $1.windowID) ?? order.count) }
        guard let index = windowIndex(windows.map { ($0.frame, $0.title) }, frame: frame, title: title) else {
            throw MasterError("The window is not among the \(windows.count) windows of the app on the screen. Bring the app forward and try again.")
        }
        let filter = SCContentFilter(desktopIndependentWindow: windows[index])
        let config = SCStreamConfiguration()
        let scale = min(2, 2400 / max(frame.width, frame.height))
        config.width = Int(frame.width * scale)
        config.height = Int(frame.height * scale)
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        try Task.checkCancellation()
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    }

    // A picture of a whole screen as the person sees it, without what Bob shows there himself, no larger than the planner takes one.
    static func screen(_ frame: CGRect) async throws -> CGImage {
        guard #available(macOS 14, *) else { throw MasterError("Drawing around what is on the screen needs macOS 14 or later.") }
        guard CGPreflightScreenCaptureAccess() else {
            throw MasterError("Bob may not take a picture of the screen yet. Choose Bob → Permissions → Let Bob read windows without labels, then ask again.")
        }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let number = NSScreen.screens.first { $0.frame == frame }?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID
        guard let display = content.displays.first(where: { $0.displayID == number }) else { throw MasterError("The screen changed. Ask again.") }
        let filter = SCContentFilter(display: display, excludingApplications: content.applications.filter { $0.processID == getpid() }, exceptingWindows: [])
        let config = SCStreamConfiguration(), scale = CGFloat(Sight.plannerLimit) / max(frame.width, frame.height)
        config.width = Int(frame.width * scale)
        config.height = Int(frame.height * scale)
        config.showsCursor = false
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    }

    // macOS confirms an app that takes pictures of windows in a dialog of its own, with the first picture and from
    // time to time after it. This takes one and throws it away: eight dots a side of the desktop with every window
    // left out. A menu bar app has no window of its own to take, and macOS refuses a picture that names nothing.
    static func firstPicture() async {
        guard #available(macOS 14, *), CGPreflightScreenCaptureAccess(),
              let content = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true),
              let display = content.displays.first else { return }
        let config = SCStreamConfiguration()
        config.width = 8
        config.height = 8
        let empty = SCContentFilter(display: display, excludingWindows: content.windows)
        _ = try? await SCScreenshotManager.captureImage(contentFilter: empty, configuration: config)
    }

    static func read(pid: pid_t, frame: CGRect) async throws -> [VisualLabel] {
        let image = try await capture(pid: pid, frame: frame)
        try Task.checkCancellation()
        return try recognize(image, window: frame)
    }
}

extension Desktop {
    func processID(_ window: AXUIElement) throws -> pid_t {
        var pid: pid_t = 0
        guard AXUIElementGetPid(window, &pid) == .success, pid > 0 else { throw MasterError("The window closed.") }
        return pid
    }

    func bounds(_ item: AXUIElement) throws -> CGRect {
        guard let part = try part(item, Part.place), let place = frame(part) else { throw MasterError("Cannot locate the window.") }
        guard place.width >= 2, place.height >= 2 else { throw MasterError("Invalid window bounds.") }
        return place
    }

    // Where a part is on the screen, also when it is cut down to a line.
    func frame(_ part: Part) -> CGRect? {
        guard let origin = try? attribute(part, kAXPositionAttribute), let size = try? attribute(part, kAXSizeAttribute),
              CFGetTypeID(origin) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero, extent = CGSize.zero
        guard AXValueGetValue(origin as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
        return CGRect(origin: point, size: extent)
    }

    // Whether a part of the screen is this element or lies inside it.
    private func lies(_ part: AXUIElement, in element: AXUIElement) throws -> Bool {
        var one = part
        for _ in 0..<5 {
            if CFEqual(one, element) { return true }
            guard let above = try attribute(one, kAXParentAttribute), CFGetTypeID(above) == AXUIElementGetTypeID() else { return false }
            one = unsafeBitCast(above, to: AXUIElement.self)
        }
        return false
    }

    // A key goes to the app alone. A click goes through the screen, and only while its place belongs to this window or
    // to the element itself: a list of suggestions lies in a window of its own.
    // Stop if the window, focus or the hit-tested app has changed.
    func sendInput(_ kind: String, window: AXUIElement, element: AXUIElement, visual: VisualLabel?) throws {
        let pid = try processID(window)
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
            throw MasterError("Bring the target app forward before using mouse or keyboard input.")
        }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.15)
        let down, up: CGEvent?
        if kind == "click", let visual {
            let point = CGPoint(x: visual.frame.midX, y: visual.frame.midY)
            guard let hit = onScreen(at: point), try processID(hit) == pid,
                  try attribute(hit, kAXWindowAttribute).map({ CFEqual($0, window) }) == true || lies(hit, in: element) else {
                throw MasterError("That place is covered or has moved. No click was sent.")
            }
            down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)
            up = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)
        } else {
            let codes: [String: CGKeyCode] = ["returnKey": 36, "tabKey": 48, "downKey": 125, "upKey": 126, "escapeKey": 53, "deleteKey": 51]
            guard let code = codes[kind], let focused = try attribute(app, kAXFocusedUIElementAttribute),
                  CFEqual(focused, element) else { throw MasterError("Keyboard focus changed. No key was sent.") }
            down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true)
            up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
        }
        guard let down, let up else { throw MasterError("Could not create the requested input.") }
        try Task.checkCancellation()
        down.flags = []
        up.flags = []
        post(down, to: pid)
        post(up, to: pid)
    }

    // Types text as keys, for an editor that says yes to a text change and shows none. The keys go to the app only,
    // and only while it is in front with this field holding the keyboard focus. One key event carries twenty UTF-16
    // units at most. A line break is Shift+Return, which no message box takes for "send".
    // With `follows` Bob waits until each key shows in the field. An app that is busy can lose one, as Outlook did while a new
    // email filled its window, and a key that has not shown after most of a second is sent again.
    func typeText(_ text: String, into element: AXUIElement, follows: Bool = false) async throws {
        guard let part = try part(element, Part.kind), let role = try role(of: part) else { throw AppUnreadable() }
        guard role != "AXSecureTextField" else {
            throw MasterError("Bob types nothing into a password field. That part is yours.")
        }
        let pid = try processID(element)
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.15)
        let source = CGEventSource(stateID: .combinedSessionState)
        func key(_ code: CGKeyCode, _ flags: CGEventFlags, _ units: [UniChar]) throws {
            try Task.checkCancellation()
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
                throw MasterError("Bring the target app forward before using mouse or keyboard input.")
            }
            guard let focused = try attribute(app, kAXFocusedUIElementAttribute), CFEqual(focused, element) else {
                throw MasterError("Keyboard focus changed. Bob stopped typing.")
            }
            for down in [true, false] {
                guard let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else {
                    throw MasterError("Could not create the requested input.")
                }
                event.flags = flags
                if !units.isEmpty { event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
                post(event, to: pid)
            }
        }
        let held = { (try? self.attribute(element, kAXNumberOfCharactersAttribute)) as? Int }
        var follows = follows, shown = false
        func send(_ code: CGKeyCode, _ flags: CGEventFlags, _ units: [UniChar]) async throws {
            let before = follows ? held() : nil
            try key(code, flags, units)
            guard let before else {
                if !units.isEmpty { try await Task.sleep(for: .milliseconds(12)) }
                return
            }
            for turn in 1...300 {
                if let now = held(), now != before { shown = true; return }
                // Not every field says how much it holds. One that shows nothing of the first key gets the others at a steady pace.
                if turn == 50, !shown { follows = false; return }
                if turn == 140 { try key(code, flags, units) }
                try await Task.sleep(for: .milliseconds(5))
            }
        }
        for (index, line) in text.components(separatedBy: "\n").enumerated() {
            if index > 0 { try await send(36, .maskShift, []) }
            var units = Array(line.utf16)
            while !units.isEmpty {
                // A character of two units is never cut in half.
                var count = min(20, units.count)
                if count < units.count, UTF16.isLeadSurrogate(units[count - 1]) { count -= 1 }
                try await send(0, [], Array(units.prefix(count)))
                units.removeFirst(count)
            }
        }
    }
}
