import AppKit
import ApplicationServices

// An app that draws its window itself, such as a 3D program or a film editor, tells Accessibility nothing of what it shows. The planning model then
// works from the picture alone (`src/bob-master/sight.ts`), and Bob carries out what it decided on: several moves at a time.

// A place is given from the top left corner of the picture, from 0 to 1000 across it and down.
struct Move: Decodable {
    let kind, what: String
    var x: Double? = nil, y: Double? = nil, toX: Double? = nil, toY: Double? = nil
    // The text to type, the direction to scroll in or the path of a menu command.
    var value: String? = nil
    var keys: [String]? = nil
    var irreversible: Bool? = nil, answered: Bool? = nil
    // How it stands in the list of what was done, where it is a part of something larger: the last part names all of it, and the others are "".
    var says: String? = nil

    enum CodingKeys: String, CodingKey { case kind = "do", what, x, y, toX, toY, value, keys, irreversible, answered, says }

    // How it stands in the list of what was done. The model sees by the place whether it aimed right.
    var told: String {
        if let says { return says }
        switch kind {
        case "keys": return "keys \(value ?? "") (\(what))"
        case "type": return "type “\((value ?? "").prefix(80))”"
        case "fill": return "fill \(what) at \(Int(x ?? 0)), \(Int(y ?? 0)) with “\((value ?? "").prefix(80))”"
        case "menu": return "menu \(value ?? "")"
        case "scroll": return "scroll \(value ?? "") on \(what)"
        default: return "\(kind) \(what) at \(Int(x ?? 0)), \(Int(y ?? 0))"
        }
    }

    // The same in a message of its own, where every part needs a name.
    var name: String { told.isEmpty ? what : told }

    // Whether it does the same at the same place, whatever the model calls it.
    func repeats(_ other: Move) -> Bool {
        kind == other.kind && value == other.value && hypot((x ?? 0) - (other.x ?? 0), (y ?? 0) - (other.y ?? 0)) < 12
            && hypot((toX ?? 0) - (other.toX ?? 0), (toY ?? 0) - (other.toY ?? 0)) < 12
    }

    static func point(_ x: Double?, _ y: Double?, in frame: CGRect) -> CGPoint? {
        guard let x, let y else { return nil }
        return CGPoint(x: frame.minX + x / 1000 * frame.width, y: frame.minY + y / 1000 * frame.height)
    }
}

// The picture the planning model decides on, where the window was then and which windows the app had, with the texts Bob read in the picture.
struct Seen {
    let shot: CGImage
    let frame: CGRect
    let windows: Set<Int>
    var texts: [VisualLabel] = []

    // The model gets the picture small, and these at full size from the top left on, each with the middle of its place as in a move.
    var readings: [Interaction.Reading] {
        texts.map { .init(text: $0.text, x: Int((($0.frame.midX - frame.minX) / frame.width * 1000).rounded()), y: Int((($0.frame.midY - frame.minY) / frame.height * 1000).rounded())) }
            .sorted { ($0.y / 8, $0.x) < ($1.y / 8, $1.x) }
    }

    // The texts that came in since an earlier look, by their words alone: one that stayed is read with another sign before it at times.
    func appeared(since earlier: Seen) -> [String] {
        func words(_ text: String) -> String { text.lowercased().filter { $0.isLetter || $0.isNumber } }
        let known = Set(earlier.texts.map { words($0.text) })
        return readings.map(\.text).filter { words($0).count > 2 && !known.contains(words($0)) }.prefix(12).map { String($0.prefix(120)) }
    }

    // What the thing at a place says, such as the name on a button.
    func text(at place: CGPoint) -> String? {
        texts.filter { $0.frame.insetBy(dx: -24, dy: -10).contains(place) }
            .min { hypot($0.frame.midX - place.x, $0.frame.midY - place.y) < hypot($1.frame.midX - place.x, $1.frame.midY - place.y) }?.text
    }
}

extension Desktop {
    // Whether the app draws most of its window itself: it lists nothing to press or fill there, as in a dialog that names only its text and a tick
    // for “Remember my choice”, or what it lists covers less than a tenth of it. Measured: nothing in an editor that draws its own text and 4 % in a slicer for 3D printing, against 27 %
    // in Finder and more than half in other apps.
    func drawn(_ window: AppWindow) -> Bool {
        let parts = zip(window.controls, window.elements).filter { !$0.0.role.hasPrefix("AXMenu") && $0.0.role != "AXWindow" }
        guard parts.contains(where: { part, _ in part.role != kAXCheckBoxRole && part.actions.contains { $0 != "showMenu" } }) else { return true }
        guard parts.count < 60, let whole = try? bounds(window.window) else { return false }
        var listed = 0.0
        for case let part? in parts.map({ (try? self.part($0.1, Part.place)).flatMap { $0 }.flatMap(frame) }) {
            let inside = part.intersection(whole)
            if !inside.isNull { listed += inside.width * inside.height }
        }
        return listed < whole.width * whole.height / 10
    }

    // Returns what was done as one entry of the list, with whether the window shows something else after it. Where it does not, the place of the last
    // move comes along, enlarged, for the model to see why. A place counts only while the window still shows there what the model saw, so what a move
    // opened ends the row and is looked at first.
    func carryOut(_ moves: [Move], decidedOn seen: Seen, in window: AXUIElement, of target: String, goal: String,
                  approve: @MainActor (Step) async throws -> Bool) async throws -> (attempt: Interaction.Attempt, detail: Interaction.Detail?) {
        let pid = try processID(window), takenOver = takeovers()
        try await comeBack(to: pid)
        Self.sent = Sent()
        let before = try await captureApp(pid: pid, frame: seen.frame)
        // `left` is what a change of the window cut off. Not told of it, the model took a wing whose walls had moved for the whole wing.
        var done: [Move] = [], left: ArraySlice<Move> = [], problem: String?, last: CGPoint?
        for (turn, move) in moves.enumerated() {
            try await checkpoint()
            guard takeovers() == takenOver, try bounds(window) == seen.frame else { break }
            let place = Move.point(move.x, move.y, in: seen.frame)
            if move.kind != "keys", let place, try await !stands(seen, at: place, in: turn == 0 ? before : captureApp(pid: pid, frame: seen.frame)) {
                left = moves[turn...]
                break
            }
            var action = Step(kind: "click", target: target, control: "Place · \(move.what)", value: nil, ifMissing: nil, goal: goal)
            action.irreversible = move.irreversible
            action.answered = move.answered
            // What the button itself says counts, whatever the model calls it.
            if ["click", "doubleClick"].contains(move.kind), let place, let says = seen.text(at: place) {
                var pressed = Step(kind: "click", target: target, control: "Place · \(says)", value: nil, ifMissing: nil, goal: goal)
                pressed.answered = move.answered
                if pressed.approvalFamily != nil { action = pressed }
            }
            if move.kind != "menu", action.asksFirst {
                guard try await approve(action) else { throw CancellationError() }
                guard takeovers() == takenOver else { break }
            }
            defer { lookThrough(false) }
            if let place { try await reach(place, for: move.what, pid: pid) }
            do {
                try await perform(move, at: place, frame: seen.frame, pid: pid, target: target, approve: approve)
                done.append(move)
                last = place ?? last
            } catch let failed as MasterError {
                problem = move.name + ": " + failed.message
                break
            } catch let missing as FlowUnavailable {
                problem = move.name + ": " + missing.why
                break
            }
        }
        var after = try await settled(pid: pid, frame: seen.frame)
        if !done.isEmpty, try await stepAside(from: seen, in: window) { after = try await settled(pid: pid, frame: seen.frame) }
        let changed = !done.isEmpty && Sight.altered(before, after)
        let detail = changed ? nil : last.flatMap { place in
            let cut = Sight.cut(around: box(place, in: seen.frame), in: seen.frame.size, of: CGSize(width: 300, height: 100))
            return Sight.jpeg(Sight.closeUp(after, cut)).map { image in
                Interaction.Detail(image: image.base64EncodedString(), part: [cut.left, cut.top, cut.right, cut.bottom].map { Int(($0 * 1000).rounded()) })
            }
        }
        if let cut = left.first { problem = "The window looked different there by then, so this was not done: \(cut.what)" + (left.contains { $0.what != cut.what } ? " and what follows it." : ".") }
        let told = done.map(\.told).filter { !$0.isEmpty }, label = told.isEmpty ? moves.first?.name ?? "nothing" : told.joined(separator: "; ")
        return (.init(kind: "moves", label: String(decoding: label.utf16.prefix(1_200), as: UTF16.self), changed: changed,
                      problem: problem.map { String(decoding: $0.utf16.prefix(320), as: UTF16.self) }), detail)
    }

    // A place on the screen as a box of the window's picture.
    private func box(_ place: CGPoint, in frame: CGRect) -> Sight.Box {
        let (x, y) = ((place.x - frame.minX) / frame.width, (place.y - frame.minY) / frame.height)
        return .init(left: x, top: y, right: x, bottom: y)
    }

    // Whether the window still shows around a place what the model saw there.
    private func stands(_ seen: Seen, at place: CGPoint, in now: CGImage) -> Bool {
        Sight.stands(box(place, in: seen.frame), of: seen.frame.size, in: seen.shot, and: now)
    }

    // A pointer that rests on a button opens a hint or a list over what the model has to see, in an app that is at work a while after the click.
    // It passes over what opened and goes to the edge of the window. A button that has gone grey meanwhile tells its list nothing, and the list
    // closes only once the pointer has left the list itself. A menu that a click opened stays without the pointer.
    func stepAside(from seen: Seen, in window: AXUIElement) async throws -> Bool {
        let pid = try processID(window), opened = windows(of: pid).filter { !seen.windows.contains($0.key) }
        guard !opened.isEmpty else { return false }
        for place in opened.values.map({ CGPoint(x: $0.midX, y: $0.midY) }) + [CGPoint(x: seen.frame.minX + 3, y: seen.frame.midY)] {
            try mouse(.mouseMoved, at: place, pid: pid)
            try await Task.sleep(for: .milliseconds(60))
        }
        for _ in 0..<5 where !windows(of: pid).keys.allSatisfy(seen.windows.contains) { try await Task.sleep(for: .milliseconds(100)) }
        return true
    }

    // The windows an app has on the screen, its menus, lists and hints among them, and where they are.
    func windows(of pid: pid_t) -> [Int: CGRect] {
        let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        return all.filter { $0[kCGWindowOwnerPID as String] as? pid_t == pid }.reduce(into: [:]) { found, one in
            guard let number = one[kCGWindowNumber as String] as? Int, let bounds = one[kCGWindowBounds as String] as? NSDictionary else { return }
            found[number] = CGRect(dictionaryRepresentation: bounds)
        }
    }

    // Waits up to five seconds for an app that is at work to show something else.
    func looksNew(since seen: Seen, in window: AXUIElement) async throws {
        let pid = try processID(window), before = try await captureApp(pid: pid, frame: seen.frame)
        for _ in 0..<20 {
            try await checkpoint()
            try await Task.sleep(for: .milliseconds(250))
            if try await Sight.altered(before, captureApp(pid: pid, frame: seen.frame)) { break }
        }
        _ = try await settled(pid: pid, frame: seen.frame)
    }

    // The window once it stands still: an app draws a change over several frames, and a view can glide to its new place.
    private func settled(pid: pid_t, frame: CGRect) async throws -> CGImage {
        var last = try await captureApp(pid: pid, frame: frame)
        for _ in 0..<8 {
            try await Task.sleep(for: .milliseconds(120))
            let now = try await captureApp(pid: pid, frame: frame)
            if !Sight.differs(last, now) { return now }
            last = now
        }
        return last
    }

    private func perform(_ move: Move, at place: CGPoint?, frame: CGRect, pid: pid_t, target: String, approve: @MainActor (Step) async throws -> Bool) async throws {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { throw MasterError("The app is no longer in front.") }
        switch move.kind {
        case "menu":
            _ = try await chooseMenu(Step(kind: "menu", target: target, control: move.value, value: nil, ifMissing: nil)) { (try? await approve($0)) == true }
        case "type":
            try await typeAnywhere(move.value ?? "", pid: pid)
        case "fill":
            guard let place, let all = Shortcut.key("cmd+a") else { return }
            try await arrive(at: place, pid: pid)
            // Three clicks choose what a field holds. One that the app draws itself takes ⌘A.
            for click in 1...3 {
                try mouse(.leftMouseDown, at: place, clicks: click, pid: pid)
                try mouse(.leftMouseUp, at: place, clicks: click, pid: pid)
            }
            try await Task.sleep(for: .milliseconds(80))
            if !hasSelectAll(pid) {
                try press(all, pid: pid)
                try await Task.sleep(for: .milliseconds(30))
            }
            try await typeAnywhere(move.value ?? "", pid: pid)
        case "keys":
            if let place { try mouse(.mouseMoved, at: place, pid: pid) }
            for chord in move.keys ?? [] {
                guard let key = Shortcut.key(chord) else { throw MasterError("Unknown key.") }
                try press(key, pid: pid)
                try await Task.sleep(for: .milliseconds(30))
            }
        case "scroll":
            guard let place else { return }
            try mouse(.mouseMoved, at: place, pid: pid)
            let (across, down): (Int32, Int32) = ["up": (0, 4), "down": (0, -4), "left": (4, 0), "right": (-4, 0)][move.value ?? ""] ?? (0, 0)
            for _ in 0..<4 {
                guard let event = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: down, wheel2: across, wheel3: 0) else { return }
                post(event, to: pid)
                try await Task.sleep(for: .milliseconds(20))
            }
        case "drag":
            guard let place, let end = Move.point(move.toX, move.toY, in: frame) else { return }
            try await arrive(at: place, pid: pid)
            try mouse(.leftMouseDown, at: place, pid: pid)
            for part in 1...12 {
                let share = Double(part) / 12
                try mouse(.leftMouseDragged, at: CGPoint(x: place.x + (end.x - place.x) * share, y: place.y + (end.y - place.y) * share), pid: pid)
                try await Task.sleep(for: .milliseconds(12))
            }
            try mouse(.leftMouseUp, at: end, pid: pid)
        default:
            guard let place else { return }
            try await arrive(at: place, pid: pid)
            let right = move.kind == "rightClick"
            for click in 1...(move.kind == "doubleClick" ? 2 : 1) {
                try mouse(right ? .rightMouseDown : .leftMouseDown, at: place, clicks: click, pid: pid)
                try mouse(right ? .rightMouseUp : .leftMouseUp, at: place, clicks: click, pid: pid)
            }
        }
        // The app takes in one move before the next.
        try await Task.sleep(for: .milliseconds(80))
    }

    // Whether the app's menus hold a command for ⌘A. In a drawing it chooses every shape and leaves the text of a field as it is.
    private func hasSelectAll(_ pid: pid_t) -> Bool {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.5)
        func inside(_ item: AXUIElement) -> [AXUIElement] { (try? attribute(item, kAXChildrenAttribute)) as? [AXUIElement] ?? [] }
        guard let bar = (try? attribute(app, kAXMenuBarAttribute)) ?? nil, CFGetTypeID(bar) == AXUIElementGetTypeID() else { return false }
        return inside(bar as! AXUIElement).dropFirst().flatMap(inside).flatMap(inside).contains {
            (try? attribute($0, "AXMenuItemCmdChar")) as? String == "A" && (try? attribute($0, "AXMenuItemCmdModifiers")) as? Int == 0
        }
    }

    // A click goes through the screen to whatever lies at its place. Bob's own panel lets it through, and a notification can go by itself within a few
    // seconds. What stays there is named: the model cannot see it, and told to take another way it made up a shortcut that saves.
    private func reach(_ place: CGPoint, for what: String, pid: pid_t) async throws {
        var owner: pid_t?
        for _ in 0..<12 {
            owner = onScreen(at: place).flatMap { try? processID($0) }
            if owner == pid { return }
            if owner == getpid() { lookThrough(true) }
            try await Task.sleep(for: .milliseconds(owner == getpid() ? 50 : 500))
            try await checkpoint()
        }
        let app = owner.flatMap { NSRunningApplication(processIdentifier: $0) }
        let cover = app?.bundleIdentifier == "com.apple.notificationcenterui" ? "A notification" : app?.localizedName.map { $0 + "’s window" } ?? "Another window"
        throw MasterError("\(cover) lies over “\(what)”. Move it out of the way and say “go on”.")
    }

    // The pointer comes to a place before it clicks there, as a person's does. Blender gives a click to the button that the pointer has moved onto, and
    // its box "Save changes?" took none without that.
    private func arrive(at place: CGPoint, pid: pid_t) async throws {
        try mouse(.mouseMoved, at: place, pid: pid)
        try await Task.sleep(for: .milliseconds(40))
    }

    private func mouse(_ type: CGEventType, at place: CGPoint, clicks: Int = 1, pid: pid_t) throws {
        try Task.checkCancellation()
        let right = [.rightMouseDown, .rightMouseUp].contains(type)
        guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: place, mouseButton: right ? .right : .left) else {
            throw MasterError("Could not create the requested input.")
        }
        event.flags = []
        event.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
        post(event, to: pid)
    }

    // Presses a key together with the ones held for it, each as a key of its own, the way a keyboard does. Blender learns of Shift from Shift's own key
    // alone: with nothing but the mark on the A, Shift+A, which adds a shape, was a plain A, which chooses all of them.
    func pressKey(_ code: CGKeyCode, _ flags: CGEventFlags, writing units: [UniChar] = [], to pid: pid_t) throws {
        func send(_ code: CGKeyCode, down: Bool, _ flags: CGEventFlags, _ units: [UniChar] = []) throws {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { throw MasterError("Could not create the key press.") }
            event.flags = flags
            if !units.isEmpty { event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
            post(event, to: pid)
        }
        let held = ([(55, .maskCommand), (59, .maskControl), (58, .maskAlternate), (56, .maskShift)] as [(CGKeyCode, CGEventFlags)]).filter { flags.contains($0.1) }
        var marks: CGEventFlags = []
        for (key, mark) in held { marks.insert(mark); try send(key, down: true, marks) }
        try send(code, down: true, flags, units)
        try send(code, down: false, flags, units)
        for (key, mark) in held.reversed() { marks.remove(mark); try send(key, down: false, marks) }
    }

    private func press(_ key: (code: CGKeyCode, flags: CGEventFlags, character: Character?), pid: pid_t) throws {
        try Task.checkCancellation()
        // A plain letter is that letter, whichever keyboard layout is on.
        let letter = key.flags.isSubset(of: .maskShift) ? key.character.flatMap { key.flags.isEmpty ? String($0) : $0.isLetter ? $0.uppercased() : nil } : nil
        try pressKey(key.code, key.flags, writing: Array((letter ?? "").utf16), to: pid)
    }

    // Types where the text cursor is. Bob cannot ask such an app which field that is. Every character gets a key of its own: Blender takes only the first
    // one of a key, and for "cube" it found the cone.
    private func typeAnywhere(_ text: String, pid: pid_t) async throws {
        for part in text.map({ Array(String($0).utf16) }) {
            for down in [true, false] {
                try Task.checkCancellation()
                guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) else { throw MasterError("Could not create the key press.") }
                event.flags = []
                event.keyboardSetUnicodeString(stringLength: part.count, unicodeString: part)
                post(event, to: pid)
            }
            try await Task.sleep(for: .milliseconds(5))
        }
    }
}
