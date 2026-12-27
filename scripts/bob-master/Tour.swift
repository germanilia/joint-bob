import AppKit
import ApplicationServices

// The way to a control that comes into view only behind others: what leads to it, in its order, and the control itself. Bob knows it from an earlier job or a tour.
struct Way: Codable, Equatable {
    struct Part: Codable, Equatable { let role, label: String }
    let parts: [Part]
    // What stands at the end is pressed as well. A field, a box to tick and what does something for good only come into view.
    let press: Bool
}

// How such a way was gone: the window at its end and before the last press, whether the control is there, and what Bob pressed, for the way it keeps of this work.
struct Walk {
    var window: AppWindow, last: AppWindow
    var there = false
    var path: [RouteAction] = []
}

extension Desktop {
    // Goes to such a control, from the last part of the way that is in view.
    func walk(_ way: Way, from start: AppWindow, in target: String, visual: Bool) async throws -> Walk {
        var walk = Walk(window: start, last: start), pressed: [Int] = []
        func place(_ part: Way.Part) -> Int? { walk.window.controls.firstIndex { $0.role == part.role && $0.label == part.label } }
        while true {
            walk.there = !way.press && place(way.parts.last!) != nil
            if walk.there { return walk }
            // A command of the menus is never in view and can be chosen all the same. A button can close the panel it opened: each is pressed twice at most.
            guard let depth = way.parts.lastIndex(where: { part in
                place(part).map { walk.window.controls[$0].actions.contains("press") } ?? (part.role == "AXMenuItem" && part.label.contains(" → "))
            }), pressed.filter({ $0 == depth }).count < 2 else { return walk }
            pressed.append(depth)
            let part = way.parts[depth]
            var at = place(part)
            if at == nil {
                let found = try await reach(part.label, from: walk.window, in: target, visual: visual)
                walk.path += found.through.map { .init(kind: "inspectMenu", role: $0.role, label: $0.label, state: $0.condition) }
                (walk.window, at) = (found.window, found.at)
            }
            // What Bob asks about first is never pressed on the way to something.
            let window = walk.window, decision = AppDecision(kind: "press", index: at, value: nil, reply: nil)
            guard let at, try !step(for: decision, on: window.controls[at], window.elements[at], in: window, target: target, goal: "").asksFirst else { return walk }
            let control = window.controls[at]
            (walk.window, walk.last) = (try await apply(decision, in: window, visual: visual, goal: "", target: target, holding: "") { !$0.asksFirst }.0, window)
            walk.path.append(.init(kind: "press", role: control.role, label: control.label, state: control.condition, irreversible: false))
            walk.there = depth == way.parts.count - 1
            if walk.there { return walk }
            // A panel that slides in shows what it holds a moment later.
            for _ in 0..<4 where !way.parts[(depth + 1)...].contains(where: { place($0) != nil }) {
                try await Task.sleep(for: .milliseconds(150))
                walk.window = try await observe(target, visual: visual)
            }
        }
    }

    // A step of a plan that goes to such a control.
    func go(_ way: Way, for step: Step) async throws -> String {
        let name = try await ready(step.target).localizedName ?? step.target
        guard try await walk(way, from: observe(step.target), in: step.target, visual: false).there else {
            throw FlowUnavailable(why: "“\(step.commandName)” is not where it was in \(name).")
        }
        // What is chosen in a box counts only once its OK is pressed. The menu it was chosen from takes a moment to go.
        if way.press, way.parts.last?.role == "AXMenuItem" {
            try await Task.sleep(for: .milliseconds(200))
            let now = try await observe(step.target), box = now.dialog ?? now.window
            if [kAXDefaultButtonAttribute, kAXCancelButtonAttribute].allSatisfy({ Desktop.value(box, $0) != nil }) {
                throw FlowUnavailable(why: "“\(step.commandName)” is chosen in \(name). The box it stands in is still open.", reached: true)
            }
        }
        return "\(way.press ? "Chose" : "Went to") \(step.commandName) in \(name)."
    }
}

// Bob learns an app: it opens one panel, tab, menu and box after the other and closes it again, as the helper decides from what is listed (`tour.ts`). No planning model
// and no picture takes part. Bob types nothing, presses nothing that it would ask the person about, and stops where the person takes the mouse. However a tour ends, it
// closes what it opened.
@MainActor struct Tour {
    private let bob: Desktop, target: String, pid: pid_t
    // The windows that were open before, of which Bob closes none, and those that are open now. A look at an open menu lists no windows.
    private let before: [AXUIElement]
    private var open: [AXUIElement], shown: AppWindow
    // The window the tour is in, and the empty document of Bob's own. `left`: the app put that into the person's window, where it stays.
    private var home: AXUIElement, own: AXUIElement?, left = false
    // The app has been told to close that document, and the next press answers what it asks about it.
    private var closing = false
    // The app's own menu, which stands first, and its help, which stands last and opens web pages.
    private let ownMenu, help: String?

    @MainActor private final class Halt { var called = false }

    static func run(_ target: String, on desktop: Desktop, config: MasterConfig?, bridge: MasterBridge, progress: @escaping (String) -> Void) async throws -> String {
        guard desktop.permits(target) else { throw MasterError("Choose Bob → Allow an app first.") }
        // In a browser Bob would open what stands in the person's own pages.
        guard !Step.Browser.supports(target) else { throw MasterError("I learn a website while I work on it. A tour is for the other apps.") }
        guard config?.jev == true, let key = config?.plannerKey else { throw MasterError("Bob needs Jev to learn an app. Choose it in Settings → Bob Master.") }
        try await desktop.openForTask(target)
        try await desktop.focusWorkWindow(target)
        let halt = Halt(), takenOver = desktop.takeovers()
        // A task of its own goes on where the person stops the request.
        let work = Task {
            var tour = try await Tour(target, on: desktop)
            return try await tour.go(key, name: Desktop.running(target)?.localizedName ?? target, bridge: bridge, halted: { halt.called || desktop.takeovers() != takenOver }, progress: progress)
        }
        return try await withTaskCancellationHandler { try await work.value } onCancel: { Task { @MainActor in halt.called = true } }
    }

    private init(_ target: String, on desktop: Desktop) async throws {
        var bob = desktop
        (bob.handoff, bob.pictures, bob.sight, bob.touring) = (nil, false, nil, true)
        shown = try await bob.observe(target)
        // What an app asks is for the person to answer.
        if let box = try bob.question(in: shown) { throw MasterError("The app asks “\(shown.controls[box.question].label)” Answer that, and then ask me again to learn it.") }
        (self.bob, self.target, home, before, open, pid) = (bob, target, shown.window, shown.windows, shown.windows, try bob.processID(shown.window))
        let menus = shown.controls.filter { $0.role == "AXMenuBarItem" }.map(\.label)
        (ownMenu, help) = (menus.first, menus.count > 2 ? menus.last : nil)
    }

    private mutating func go(_ key: String, name: String, bridge: MasterBridge, halted: () -> Bool, progress: (String) -> Void) async throws -> String {
        let id = UUID().uuidString
        progress("Learning \(name)…")
        var failed: Error?
        while true {
            do {
                let decision = try await decide(id, key, name: name, bridge: bridge, handsOff: failed != nil || halted())
                if decision.kind == "done" {
                    let early = failed?.localizedDescription ?? (halted() ? "You took over, so I stopped early." : nil)
                    return [decision.reply, stillOpen, early].compactMap { $0 }.joined(separator: " ")
                }
                if decision.kind != "close", !halted() {
                    progress("Learning \(name) · " + (decision.value ?? decision.index.flatMap { shown.controls.indices.contains($0) ? shown.controls[$0].label : nil } ?? ""))
                }
                try await carryOut(decision)
            } catch {
                // The tour ends there and closes what it opened. When that fails as well, the person hears what is left.
                guard failed == nil else { throw MasterError([error.localizedDescription, stillOpen].compactMap { $0 }.joined(separator: " ")) }
                failed = error
            }
        }
    }

    private var stillOpen: String? {
        if own != nil || left { return "An empty document of mine is still open there." }
        guard let box = over.first else { return nil }
        let title = Desktop.value(box, kAXTitleAttribute) as? String ?? ""
        return "I could not close \(title.isEmpty ? "a box" : "“\(title)”") there."
    }

    // macOS puts commands of its own into the menus of every app, such as the services, “Show All” and the person's passwords. By their action they begin with an underscore,
    // or they stand in the app's own menu, where only a command that opens a box is the app's.
    private func isOfApp(_ command: Desktop.MenuEntry) -> Bool {
        if command.action.hasPrefix("_"), !command.action.hasPrefix("_NS:") { return false }
        let names = command.path.components(separatedBy: " → ")
        return names[0] == ownMenu ? names.count == 2 && (command.title.hasSuffix("…") || command.title.hasSuffix("...")) : names[0] != help
    }

    // What the helper makes of what is listed now.
    private func decide(_ tour: String, _ key: String, name: String, bridge: MasterBridge, handsOff: Bool) async throws -> AppDecision {
        var look = Interaction(visual: false, sight: nil, appName: name, target: target, goal: "Learn this app", plannerKey: key, history: [], controls: shown.controls, completed: [],
                               replayed: false, newVisibleText: [])
        look.learns = tour
        let commands = await Task.detached { [pid] in Desktop.menuCommands(pid: pid) }.value.filter { isOfApp($0) && $0.path.utf16.count <= 320 }
        (look.commands, look.ticked) = (commands.map(\.path), commands.filter(\.ticked).map(\.path))
        look.box = try? bob.question(in: shown)
        look.over = over.isEmpty ? nil : over.count
        look.ownWindow = own.map(isMain) == true ? true : nil
        look.handsOff = handsOff ? true : nil
        guard let decision = try await bridge.request(.init(op: "interact", interaction: look)).decision else { throw MasterError("No action returned.") }
        return decision
    }

    private mutating func carryOut(_ decision: AppDecision) async throws {
        let title = Desktop.value(home, kAXTitleAttribute) as? String
        switch decision.kind {
        case "close":
            if let box = over.first { try await close(box) }
            else if let own { closing = try await gone(own) { Desktop.press(kAXCloseButtonAttribute, of: own) } }
        case "press", "command": try await press(decision)
        default: throw MasterError("Unknown step of a tour.")
        }
        try await settle()
        if decision.settles == true { try await takeDocument(after: title) }
        func isGone() -> Bool { !open.contains { CFEqual($0, home) } }
        // A press can put a view of its own in the place of the document, such as a slide show. Escape leads back.
        let replaced = own != nil && !closing && isGone() && !wasOpen(shown.window)
        if replaced, try escape() { try await settle() }
        // Its own document is gone, or an app has put another window in the place of this one.
        if isGone() { (home, own) = (shown.window, replaced && !wasOpen(shown.window) ? shown.window : nil) }
    }

    private func wasOpen(_ window: AXUIElement) -> Bool { before.contains { CFEqual($0, window) } }

    // What came up over the window of the tour, the topmost first: a menu, a box that hangs in it, other windows. A floating panel does not come to the front.
    private var over: [AXUIElement] {
        let came = open.filter { !CFEqual($0, home) && !wasOpen($0) }
        return ([shown.dialog].compactMap { $0 } + (CFEqual(shown.window, home) ? [] : [shown.window]) + came).reduce(into: []) { all, one in
            if !all.contains(where: { CFEqual($0, one) }) { all.append(one) }
        }
    }

    // Closes the topmost of these.
    private mutating func close(_ box: AXUIElement) async throws {
        if wasOpen(box) {
            AXUIElementPerformAction(home, kAXRaiseAction as CFString)
            return
        }
        let tour = self
        let ways: [() throws -> Bool] = [
            { Desktop.press(kAXCancelButtonAttribute, of: box) },
            { AXUIElementPerformAction(box, kAXCancelAction as CFString) == .success },
            { Desktop.press(kAXCloseButtonAttribute, of: box) },
            { try tour.escape() },
        ]
        for way in ways { if try await gone(box, after: way) { return } }
        // A notice has one button and nothing to cancel.
        let buttons = shown.controls.indices.filter { shown.controls[$0].role == "AXButton" }
        if buttons.count == 1 { try await press(AppDecision(kind: "press", index: buttons[0], value: nil, reply: nil)) }
    }

    private func escape() throws -> Bool {
        guard let focused = try bob.attribute(AXUIElementCreateApplication(pid), kAXFocusedUIElementAttribute), CFGetTypeID(focused) == AXUIElementGetTypeID() else { return false }
        try bob.sendInput("escapeKey", window: shown.window, element: unsafeBitCast(focused, to: AXUIElement.self), visual: nil)
        return true
    }

    // Whether a window goes away with this, or brings up a box that asks something first. Either takes a moment.
    private mutating func gone(_ window: AXUIElement, after press: () throws -> Bool) async throws -> Bool {
        let boxes = over.count
        guard (try? press()) == true else { return false }
        for _ in 0..<8 {
            try await settle()
            if over.count > boxes || !(over + open).contains(where: { CFEqual($0, window) }) { return true }
        }
        return false
    }

    private mutating func press(_ decision: AppDecision) async throws {
        var (window, at) = (shown, decision.index)
        if let command = decision.value {
            let found = try await bob.reach(command, from: shown, in: target, visual: false)
            (window, at) = (found.window, found.at)
        }
        guard let at, window.controls.indices.contains(at) else { return }
        var press = AppDecision(kind: "press", index: at, value: nil, reply: nil)
        // Whether to keep the empty document is Bob's to say. Any other question is the person's.
        if closing { press.answered = decision.answered }
        guard try !bob.step(for: press, on: window.controls[at], window.elements[at], in: window, target: target, goal: "").asksFirst else { return }
        do { shown = try await bob.apply(press, in: window, visual: false, goal: "", target: target, holding: "") { !$0.asksFirst }.0 }
        // An app that did not take the press, or changed meanwhile, shows what there is now.
        catch {}
    }

    // What a press brings comes in steps, as a box does that slides in.
    private mutating func settle() async throws {
        for _ in 0..<8 {
            let last = shown
            try await Task.sleep(for: .milliseconds(100))
            open = Desktop.value(AXUIElementCreateApplication(pid), kAXWindowsAttribute) as? [AXUIElement] ?? open
            // With its last window closed an app has nothing to list.
            shown = open.isEmpty ? AppWindow(window: home) : try await bob.observe(target)
            if CFEqual(last.window, shown.window), last.controls == shown.controls { return }
        }
    }

    // What the menus of an app do goes into its main window, also while a panel lies over that.
    private func isMain(_ window: AXUIElement) -> Bool {
        Desktop.value(AXUIElementCreateApplication(pid), kAXMainWindowAttribute).map { CFEqual($0, window) } == true
    }

    // The document that a command such as "New" made. Some apps first ask what kind it is to be, and what they have chosen already is an empty one. Anything else that
    // comes up is none: a table meant for it would go into the person's own document.
    private mutating func takeDocument(after title: String?) async throws {
        // An app that works in one window puts it there, beside what is the person's.
        left = CFEqual(shown.window, home) && Desktop.value(home, kAXTitleAttribute) as? String != title
        for _ in 0..<2 where !wasOpen(shown.window) {
            let window = shown.window
            guard Desktop.value(window, kAXDefaultButtonAttribute) != nil, Desktop.value(window, kAXCancelButtonAttribute) != nil else {
                if isMain(window), Desktop.value(window, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole { (home, own) = (window, window) }
                return
            }
            // One that asks for a name keeps what it makes.
            guard !shown.controls.contains(where: { $0.role == "AXTextField" && $0.actions.contains("set") }), Desktop.press(kAXDefaultButtonAttribute, of: window) else { return }
            try await settle()
        }
    }
}
