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

    // The texts in a picture of a window, line by line. It is read in columns side by side: read as a whole, a window as wide as a large screen gave
    // 22 of its 130 texts, and most of those were wrong. A text where two columns meet belongs to the one that holds its middle.
    static func recognize(_ image: CGImage, window: CGRect) async throws -> [VisualLabel] {
        let count = (image.width + 1199) / 1200, step = image.width / count, shared = 120
        let found = try await withThrowingTaskGroup(of: [VisualLabel].self) { columns in
            for turn in 0..<count {
                columns.addTask {
                    let column = CGRect(x: turn * step, y: 0, width: min(step + shared, image.width - turn * step), height: image.height)
                    let from = turn == 0 ? -1 : column.minX + CGFloat(shared) / 2, to = turn == count - 1 ? .infinity : column.maxX - CGFloat(shared) / 2
                    guard let part = image.cropping(to: column) else { return [] }
                    return try texts(in: part).filter { (from..<to).contains(column.minX + $0.box.midX) }.map { text, box in
                        let place = box.offsetBy(dx: column.minX, dy: 0)
                        let share = CGRect(x: place.minX / CGFloat(image.width), y: 1 - place.maxY / CGFloat(image.height),
                                           width: place.width / CGFloat(image.width), height: place.height / CGFloat(image.height))
                        return VisualLabel(text: text, frame: project(share, into: window))
                    }
                }
            }
            return try await columns.reduce(into: []) { $0 += $1 }
        }
        return found.sorted { (Int($0.frame.midY / 8), $0.frame.minX) < (Int($1.frame.midY / 8), $1.frame.minX) }
    }

    // What one picture says, each text with its place in pixels from the top left.
    private static func texts(in image: CGImage) throws -> [(text: String, box: CGRect)] {
        // The quick way takes a tenth of the time and reads “Print plate” as “Pwint plats” on a screen with one pixel a point.
        let request = VNRecognizeTextRequest(), size = CGSize(width: image.width, height: image.height)
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).flatMap { observation -> [(text: String, box: CGRect)] in
            guard let match = observation.topCandidates(1).first, match.confidence >= 0.5 else { return [] }
            return pieces(match, in: project(observation.boundingBox, into: CGRect(origin: .zero, size: size)), of: image)
                .filter { !$0.text.isEmpty && $0.text.utf16.count <= 160 && !AppControl.sensitive([$0.text]) }
        }
    }

    // A line as the texts it holds. The names in a row of menus are often read as one line. The boxes of its words touch each other whatever lies
    // between them, so the picture tells: a gap without ink that is almost as wide as the line is high parts two texts. The space between two words
    // of a text takes a third of that, and two thirds in the letters of an editor for code.
    private static func pieces(_ line: VNRecognizedText, in whole: CGRect, of image: CGImage) -> [(text: String, box: CGRect)] {
        let text = line.string, size = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        let words = text.split(whereSeparator: \.isWhitespace).compactMap { word in
            (try? line.boundingBox(for: word.startIndex..<word.endIndex)).map { (range: word.startIndex..<word.endIndex, box: project($0.boundingBox, into: size)) }
        }
        let area = whole.integral.intersection(size)
        guard let first = words.first, words.count > 1, let gaps = image.cropping(to: area).flatMap(Sight.gaps) else {
            return [(text.trimmingCharacters(in: .whitespacesAndNewlines), whole)]
        }
        var found = [first]
        for word in words.dropFirst() {
            // Words that run from right to left, or overlap, have no gap in this order.
            let last = found[found.count - 1], between = last.box.maxX - 8 ..< max(last.box.maxX - 8, word.box.minX + 8)
            let gap = gaps.map { (from: area.minX + CGFloat($0.lowerBound), to: area.minX + CGFloat($0.upperBound)) }
                .first { $0.to - $0.from >= whole.height * 0.8 && between.overlaps($0.from..<$0.to) }
            if let gap {
                found[found.count - 1].box.size.width = max(1, gap.from - last.box.minX)
                found.append((word.range, CGRect(x: gap.to, y: whole.minY, width: max(1, word.box.maxX - gap.to), height: whole.height)))
            } else {
                found[found.count - 1] = (last.range.lowerBound..<word.range.upperBound, last.box.union(word.box))
            }
        }
        return found.map { (String(text[$0.range]), $0.box) }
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

    // Pictures have the pixels the screen has, up to 2400 along the longer side but never fewer than one for each point, for small text to stay
    // readable in a window as wide as the screen. ScreenCaptureKit enlarges nothing: a picture of more pixels than the screen has there shows its
    // content in a corner, and all that is found in it lies somewhere else in the window.
    @available(macOS 14, *) private static func size(_ frame: CGRect, of filter: SCContentFilter, most: CGFloat? = nil) -> SCStreamConfiguration {
        let config = SCStreamConfiguration(), longer = max(frame.width, frame.height)
        let scale = min(CGFloat(filter.pointPixelScale), (most ?? max(2400, longer)) / longer)
        config.width = Int(frame.width * scale)
        config.height = Int(frame.height * scale)
        config.showsCursor = false
        return config
    }

    // A picture of one window, without its shadow or the pointer.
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
        // A dialog can stand in a layer of its own above the app's other windows.
        func place(_ window: SCWindow) -> (Int, Int) { (window.windowLayer == 0 ? 0 : 1, order.firstIndex(of: window.windowID) ?? order.count) }
        let windows = content.windows.filter { $0.owningApplication?.processID == pid }.sorted { place($0) < place($1) }
        guard let index = windowIndex(windows.map { ($0.frame, $0.title) }, frame: frame, title: title) else {
            throw MasterError("The window is not among the \(windows.count) windows of the app on the screen. Bring the app forward and try again.")
        }
        let filter = SCContentFilter(desktopIndependentWindow: windows[index]), config = size(frame, of: filter)
        config.ignoreShadowsSingleWindow = true
        try Task.checkCancellation()
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    }

    // A picture of all that an app shows in the rectangle of its window: a menu or a list it opened there has a window of its own.
    static func captureApp(pid: pid_t, frame: CGRect) async throws -> CGImage {
        guard #available(macOS 14, *), CGPreflightScreenCaptureAccess() else { throw MasterError("Bob may not take a picture of this window.") }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let windows = content.windows.filter { $0.owningApplication?.processID == pid && $0.frame.intersects(frame) }
        func shared(_ display: SCDisplay) -> CGFloat { let part = display.frame.intersection(frame); return part.isNull ? 0 : part.width * part.height }
        guard !windows.isEmpty, let display = content.displays.max(by: { shared($0) < shared($1) }) else { throw MasterError("The window is not on the screen.") }
        let filter = SCContentFilter(display: display, including: windows), config = size(frame, of: filter)
        config.sourceRect = frame.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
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
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: size(frame, of: filter, most: CGFloat(Sight.plannerLimit)))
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
        return try await recognize(image, window: frame)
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

    // The system finds no part at all in some small windows, such as the one where Outlook lists the places it can search. Whose window is in front there stands in
    // the window server's own list. A layer over the whole screen, such as the one for notifications, lets a click through where nothing is found.
    private func inFront(_ window: AXUIElement, at point: CGPoint, pid: pid_t) -> Bool {
        let shown = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let screens = NSScreen.screens.map(\.frame.size)
        for one in shown {
            guard let bounds = one[kCGWindowBounds as String] as? NSDictionary, let place = CGRect(dictionaryRepresentation: bounds), place.contains(point),
                  one[kCGWindowLayer as String] as? Int == 0 || !screens.contains(place.size) else { continue }
            return one[kCGWindowOwnerPID as String] as? pid_t == pid && place == frame(window)
        }
        return false
    }

    // A key goes to the app alone. A click goes through the screen, and only while its place belongs to this window or
    // to the element itself: a list of suggestions lies in a window of its own.
    // Stop if the window, focus or the hit-tested app has changed.
    // With a key held, such as Command, a click means something else in each place, so it has to land in the element itself. The same goes for two clicks.
    func sendInput(_ kind: String, window: AXUIElement, element: AXUIElement, visual: VisualLabel?, holding keys: CGEventFlags = [], twice: Bool = false) throws {
        let pid = try processID(window)
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
            throw MasterError("Bring the target app forward before using mouse or keyboard input.")
        }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.15)
        let down, up: CGEvent?
        if kind == "click", let visual {
            let point = CGPoint(x: visual.frame.midX, y: visual.frame.midY)
            let own: Bool, anywhere = keys.isEmpty && !twice
            if let hit = onScreen(at: point) {
                own = try processID(hit) == pid && (anywhere && attribute(hit, kAXWindowAttribute).map({ CFEqual($0, window) }) == true || lies(hit, in: element))
            } else { own = anywhere && inFront(window, at: point, pid: pid) }
            guard own else { throw MasterError("That place is covered or has moved. No click was sent.") }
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
        down.flags = keys
        up.flags = keys
        for click in 1...(twice ? 2 : 1) {
            if twice { [down, up].forEach { $0.setIntegerValueField(.mouseEventClickState, value: Int64(click)) } }
            post(down, to: pid)
            post(up, to: pid)
        }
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
            try await comeBack(to: pid)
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
