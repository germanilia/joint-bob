import AppKit
import ApplicationServices

// Scrolling. A part of a window that has a scroll bar goes to the very place its bar is set to, at once and whatever lies over it. Over the others Bob turns the wheel, as a
// person does, and every app takes that. What an app says of its own scrolling is less to be relied on: Word calls its bar switched off and goes to the top when it is
// asked for the next page, and Chrome has no bar.
extension Desktop {
    // The scroll bar of a list or a pane that holds more than it shows at once.
    func scrollBar(of area: AXUIElement) throws -> AXUIElement? {
        guard try attribute(area, kAXRoleAttribute) as? String == "AXScrollArea",
              let bar = try attribute(area, kAXVerticalScrollBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID(),
              try attribute(bar as! AXUIElement, kAXEnabledAttribute) as? Bool == true || hidden(in: area) > 1 else { return nil }
        return (bar as! AXUIElement)
    }

    // How many points of its content do not fit into view, where it has one piece for all of it. A settings form lists its parts one by one.
    private func hidden(in area: AXUIElement) -> Double {
        guard let content = content(of: area), let shown = frame(area) else { return 0 }
        return content.height - shown.height
    }

    private func content(of area: AXUIElement) -> CGRect? {
        (try? attribute(area, kAXChildrenAttribute) as? [AXUIElement])?.first.flatMap(frame)
    }

    // How far down a list or a pane stands, from 0 at the top to 1 at the bottom, when it has such a bar.
    func scrolled(_ area: AXUIElement) -> Double? {
        guard let bar = try? scrollBar(of: area) else { return nil }
        return (try? attribute(bar, kAXValueAttribute) as? NSNumber)?.doubleValue
    }

    // Moves a part of a window by its bar and says whether it moved. Nothing where that is no way: a settings form does not tell how much there is of it.
    private func moveBar(of area: AXUIElement, by points: Double) async throws -> Bool? {
        guard let bar = try scrollBar(of: area), let start = scrolled(area), let stood = content(of: area)?.minY, case let whole = hidden(in: area), whole > 1 else { return nil }
        let aim = min(1, max(0, start + points / whole))
        guard aim != start else { return false }
        AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, NSNumber(value: aim))
        for _ in 0..<10 {
            if content(of: area)?.minY != stood { return true }
            try await Task.sleep(for: .milliseconds(20))
        }
        return nil
    }

    private func inView(_ area: AXUIElement, of window: AXUIElement) -> CGRect? {
        guard let place = frame(area), let whole = frame(window) else { return nil }
        let shown = place.intersection(whole)
        return shown.width < 40 || shown.height < 40 ? nil : shown
    }

    // What lies at a place of a window, and how high it stands there.
    private struct Lying: Equatable {
        let part: AXUIElement, y: CGFloat
    }

    // Chrome answers from memory at first and right when it is asked again. A page, a window and whatever fills most of one, as the editor in VS Code does, stay where they are
    // while everything on them moves. So they say nothing, and neither does a cell of Excel that has just gone out of view.
    private func lying(at place: CGPoint, on shown: CGRect) async throws -> Lying? {
        _ = onScreen(at: place)
        try await Task.sleep(for: .milliseconds(20))
        guard let part = onScreen(at: place), let role = try? attribute(part, kAXRoleAttribute) as? String, !["AXScrollArea", "AXWebArea", "AXWindow"].contains(role),
              let own = frame(part), own.height < shown.height * 0.6 else { return nil }
        return .init(part: part, y: own.minY)
    }

    // Whether a window of another app lies over a place and would take the wheel. A new window of Excel does not tell yet what lies where.
    private func covered(_ place: CGPoint, for pid: pid_t) -> Bool {
        onScreen(at: place).flatMap { try? processID($0) }.map { $0 != pid } == true
    }

    // A place on this part where the wheel reaches it, if there is one with something on it: no other window lies over it, and Bob's own panel only where nothing else is free.
    private func spot(on shown: CGRect, pid: pid_t) async throws -> (place: CGPoint, lying: Lying?)? {
        func free() async throws -> (CGPoint, Lying?)? {
            var bare: CGPoint?
            // At uneven distances, or all of them fall between two paragraphs of a page with even ones.
            for (across, down) in [(0.5, 0.5), (0.5, 0.31), (0.5, 0.72), (0.35, 0.44), (0.65, 0.59)] {
                let place = CGPoint(x: shown.minX + shown.width * across, y: shown.minY + shown.height * down)
                if covered(place, for: pid) { continue }
                if let lying = try await lying(at: place, on: shown) { return (place, lying) }
                bare = bare ?? place
            }
            return bare.map { ($0, nil) }
        }
        if let found = try await free() { return found }
        lookThrough(true)
        try await Task.sleep(for: .milliseconds(50))
        return try await free()
    }

    // The event takes the pointer along, so Bob puts it back at once, and nobody sees it move.
    private func turnWheel(_ points: Double, at place: CGPoint, pid: pid_t) throws {
        guard let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(-points.rounded()), wheel2: 0, wheel3: 0) else {
            throw MasterError("Could not create the requested input.")
        }
        let now = { CGEvent(source: nil)?.location ?? place }, pointer = now()
        event.location = place
        event.flags = []
        post(event, to: pid)
        for _ in 0..<30 where abs(now().x - place.x) > 1 || abs(now().y - place.y) > 1 { usleep(1_000) }
        CGWarpMouseCursorPosition(pointer)
        // Without this the person's own mouse stands still for a quarter of a second.
        CGAssociateMouseAndMouseCursorPosition(1)
    }

    // What came of scrolling a part of a window. `unseen`: the app does not tell. `covered`: other windows lie over it.
    private enum Turn {
        case moved, still, unseen, covered
    }

    // Moves a part of a window by so many points, down or up.
    private func move(_ area: AXUIElement, of window: AXUIElement, by points: Double) async throws -> Turn {
        if let moved = try await moveBar(of: area, by: points) { return moved ? .moved : .still }
        return try await turn(area, of: window) { place, pid in try turnWheel(points, at: place, pid: pid) }
    }

    // Does something at a place on a part of a window and looks what comes of it.
    private func turn(_ area: AXUIElement, of window: AXUIElement, by act: (CGPoint, pid_t) throws -> Void) async throws -> Turn {
        let pid = try processID(area)
        defer { lookThrough(false) }
        guard let shown = inView(area, of: window), let (place, before) = try await spot(on: shown, pid: pid) else { return .covered }
        let bar = scrolled(area)
        try act(place, pid)
        guard before != nil || bar != nil else { return .unseen }
        let deadline = ContinuousClock.now + .milliseconds(800)
        while .now < deadline { if try await lying(at: place, on: shown) != before || scrolled(area) != bar { return .moved } }
        return .still
    }

    // How far a page goes: a little less than what is in view, so that nothing is left out. What scrolls in a part without a bar can be lower than the part itself, by its toolbars.
    private func page(of area: AXUIElement, in window: AXUIElement) -> Double {
        ((inView(area, of: window) ?? frame(area))?.height ?? 0) * (scrolled(area) == nil ? 0.7 : 0.9)
    }

    // Moves a list or a pane by a page.
    func turnPage(in area: AXUIElement, down: Bool) async throws -> Bool {
        guard let window = try attribute(area, kAXWindowAttribute), CFGetTypeID(window) == AXUIElementGetTypeID() else { return false }
        return try await move(area, of: window as! AXUIElement, by: page(of: area, in: window as! AXUIElement) * (down ? 1 : -1)) != .covered
    }

    // Whether a page shows all it has: nothing on it reaches the upper or the lower edge, where Chrome cuts off what is out of view.
    private func fits(_ page: AXUIElement, in shown: CGRect) throws -> Bool {
        let parts = try attribute(page, kAXChildrenAttribute) as? [AXUIElement] ?? []
        let places = (parts.prefix(20) + parts.dropFirst(20).suffix(20)).compactMap(frame)
        return !places.isEmpty && places.allSatisfy { $0.minY > shown.minY + 2 && $0.maxY < shown.maxY - 2 }
    }

    // The part of a window that is meant by scrolling: the largest of those that hold more than they show. Another one goes before it when the keyboard is in it, but no small one
    // and no list: in a mail app the list at the side mostly has the keyboard, also while the person reads an email. `lists`: they speak of a list.
    private func scrollPart(of window: AXUIElement, pid: pid_t, lists: Bool) throws -> AXUIElement? {
        let root = AXUIElementCreateApplication(pid), ofList = ["AXTable", "AXOutline", "AXList"]
        AXUIElementSetMessagingTimeout(root, 0.3)
        var found: [(part: AXUIElement, size: CGFloat, list: Bool)] = [], queue = [window], index = 0
        while index < queue.count, index < 400 {
            let item = queue[index], role = try attribute(item, kAXRoleAttribute) as? String ?? ""
            index += 1
            // A page has thousands of parts and a list as many entries, and none of them is the part that scrolls.
            let parts = ["AXWebArea", "AXMenuBar"].contains(role) || ofList.contains(role) ? [] : try attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? []
            let content = role == "AXScrollArea" ? try parts.first.flatMap { try attribute($0, kAXRoleAttribute) as? String } ?? "" : ""
            let page = role == "AXWebArea" ? item : content == "AXWebArea" ? parts.first : nil
            if !lists || ofList.contains(content), let shown = inView(item, of: window), try scrollBar(of: item) != nil || page.map({ try !fits($0, in: shown) }) == true {
                found.append((item, shown.width * shown.height, ofList.contains(content)))
            }
            if page == nil { queue += parts.prefix(40) }
        }
        guard let largest = found.max(by: { $0.size < $1.size }) else { return nil }
        var focused = try attribute(root, kAXFocusedUIElementAttribute)
        for _ in 0..<12 {
            guard let item = focused, CFGetTypeID(item) == AXUIElementGetTypeID() else { break }
            if let own = found.first(where: { CFEqual($0.part, item) }) { return !own.list && own.size * 3 > largest.size ? own.part : largest.part }
            focused = try attribute(item as! AXUIElement, kAXParentAttribute)
        }
        return largest.part
    }

    func scroll(_ step: Step) async throws -> String {
        try await openForTask(step.target)
        guard let app = Self.running(step.target) else { throw MasterError("The app closed. Try again.") }
        let name = app.localizedName ?? step.target, way = step.value ?? "down", down = way == "down" || way == "bottom", pid = app.processIdentifier
        var window = try self.window(for: step.target), part = try scrollPart(of: window, pid: pid, lists: step.control == "list")
        // A document that is on its way has nothing to scroll yet.
        for _ in 0..<40 where part == nil && Self.starting(app) {
            try await Task.sleep(for: .milliseconds(250))
            window = try self.window(for: step.target)
            part = try scrollPart(of: window, pid: pid, lists: step.control == "list")
        }
        // An app that draws its window itself tells of no parts, and takes the wheel all the same.
        let area = part ?? window, end = down ? "bottom" : "top", far = ["top", "bottom"].contains(way)
        if step.by == "steady" { return try rollOn(area, of: window, in: app, down: down, pace: step.limit ?? 3) }
        let points = far ? 1_000_000 : page(of: area, in: window) * (step.by == "bit" ? 1 / 3 : Double(step.limit ?? 1))
        // A sheet in Excel goes on far below what is on it. Only the app knows its last cell, and these are the keys for it.
        let key = far && step.target == "com.microsoft.Excel" ? Shortcut.key(down ? "ctrl+end" : "ctrl+home") : nil
        var came = Turn.covered
        // On the way to an app with a desktop of its own, the windows of this one are still there for a moment.
        for turn in 0..<8 where came == .covered {
            if turn > 0 { try await Task.sleep(for: .milliseconds(150)) }
            came = if let key { try await self.turn(area, of: window) { try pressKey(key.code, key.flags, to: $1) } }
                else { try await move(area, of: window, by: points * (down ? 1 : -1)) }
        }
        switch came {
        case .moved: return far ? "Scrolled to the \(way) in \(name)." : "Scrolled \(way) in \(name)."
        case .still: return "\(name) is already at the \(end)."
        case .unseen: return "Bob turned the wheel over \(name). The app does not tell whether anything moved."
        case .covered: throw MasterError("Another window lies over \(name). Move it out of the way and ask again.")
        }
    }

    // Scrolls on evenly and slowly, for reading: a screenful a minute at the usual pace, and half as fast again with each step of it.
    private func rollOn(_ part: AXUIElement, of window: AXUIElement, in app: NSRunningApplication, down: Bool, pace: Int) throws -> String {
        guard let shown = inView(part, of: window) else { throw MasterError("There is nothing to scroll in this window.") }
        let name = app.localizedName ?? "the app", speed = shown.height / 60 * pow(1.5, Double(pace - 3)) * (down ? 1 : -1)
        rolls { [self] in
            let ended = try await moveBar(of: part, by: speed / 4) == nil ? rollByWheel(over: part, shown, in: app, speed) : rollByBar(of: part, in: app, speed)
            return ended ? "That is the \(down ? "end" : "top") of it." : "Ready"
        }
        return "Scrolling slowly in \(name). Say “stop”, “faster” or “slower”."
    }

    // Both ways scroll on until the end, or until another app comes to the front, and say whether that was the end.
    private func rollByBar(of part: AXUIElement, in app: NSRunningApplication, _ speed: Double) async throws -> Bool {
        guard let bar = try scrollBar(of: part) else { return false }
        var last = ContinuousClock.now, looked = last, whole = hidden(in: part), place = (scrolled(part) ?? 0) * whole
        while app.isActive, !app.isTerminated {
            try await Task.sleep(for: .milliseconds(30))
            let now = ContinuousClock.now
            // Word goes on laying out its pages, and a page grows with its pictures.
            if now - looked > .seconds(2) { (looked, whole) = (now, max(1, hidden(in: part))) }
            place += speed * ((now - last) / .seconds(1))
            last = now
            AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, NSNumber(value: min(1, max(0, place / whole))))
            if place >= whole || place <= 0 { return true }
        }
        return false
    }

    // Five turns a second: a page takes turns that follow each other so closely for one, and a box that comes under the wheel gets none of them.
    private func rollByWheel(over part: AXUIElement, _ shown: CGRect, in app: NSRunningApplication, _ speed: Double) async throws -> Bool {
        defer { lookThrough(false) }
        let pid = try processID(part), step = max(1, (abs(speed) / 5).rounded()) * (speed > 0 ? 1 : -1)
        // `blind`: how often nothing told whether anything moved.
        var blind = 0
        rolling: while blind < 300, app.isActive, !app.isTerminated, let (place, before) = try await spot(on: shown, pid: pid) {
            for _ in 0..<10 {
                if covered(place, for: pid) { continue rolling }
                try turnWheel(step, at: place, pid: pid)
                try await Task.sleep(for: .seconds(step / speed))
            }
            blind = before == nil ? blind + 1 : 0
            // At the end of a page Chrome lets it swing by a few points.
            if let before, let now = try await lying(at: place, on: shown), now.part == before.part, abs(now.y - before.y) < 4 { return true }
        }
        return false
    }
}
