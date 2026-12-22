import AppKit
import ApplicationServices

// Link the same interaction loop to our own process instead of launching or inspecting other apps.
extension Desktop {
    func front(_ id: String) async throws -> NSRunningApplication {
        _ = try window(for: id)
        return .current
    }

    func openForTask(_ id: String) async throws {
        _ = try window(for: id)
    }

    func window(for id: String) throws -> AXUIElement {
        guard [Fixture.target, Step.Browser.chrome.bundleID].contains(id), permits(id) else { throw MasterError("Unexpected app") }
        let app = AXUIElementCreateApplication(getpid())
        guard let focused = try attribute(app, kAXFocusedWindowAttribute) else { throw MasterError("No fixture window") }
        return focused as! AXUIElement
    }

    // The test window is transparent, and macOS finds nothing at a point in a transparent window. What is there is
    // some part of the test window, when the point lies in it.
    func onScreen(at point: CGPoint) -> AXUIElement? {
        let place = NSPoint(x: point.x, y: NSScreen.screens[0].frame.height - point.y)
        guard NSApp.keyWindow?.frame.contains(place) == true,
              let window = try? attribute(AXUIElementCreateApplication(getpid()), kAXFocusedWindowAttribute),
              let parts = try? attribute(window as! AXUIElement, kAXChildrenAttribute) as? [AXUIElement] else { return nil }
        return parts.first
    }

    // A test program may take no picture of a window. It draws its own window's content instead.
    func capture(pid: pid_t, frame: CGRect, title: String? = nil) async throws -> CGImage {
        guard let view = NSApp.keyWindow?.contentView, let drawn = view.bitmapImageRepForCachingDisplay(in: view.bounds) else {
            throw MasterError("No window to draw")
        }
        view.cacheDisplay(in: view.bounds, to: drawn)
        return drawn.cgImage!
    }

    // macOS lets only a trusted app send input, which a test program is not. Its keys and clicks go into its own
    // queue of events, as they would arrive.
    func post(_ event: CGEvent, to pid: pid_t) {
        precondition(pid == getpid())
        guard let window = NSApp.keyWindow, var made = NSEvent(cgEvent: event) else { return }
        if [.leftMouseDown, .leftMouseUp].contains(made.type) {
            let place = window.convertPoint(fromScreen: NSPoint(x: event.location.x, y: NSScreen.screens[0].frame.height - event.location.y))
            made = NSEvent.mouseEvent(with: made.type, location: place, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                      windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
        }
        NSApp.postEvent(made, atStart: false)
    }
}

// A button whose press comes back to its sender as failed and is carried out a moment later, as with an app that is
// slow to open a window.
final class LateButton: NSView {
    var opened = false
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .button }
    override func accessibilityLabel() -> String? { opened ? "Draft opened" : "New draft" }
    override func accessibilityPerformPress() -> Bool {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.opened = true }
        // The sender of the press gets an error for a handler that raises.
        NSException(name: .genericException, reason: "late", userInfo: nil).raise()
        return true
    }
}

// A button whose app cannot be read for a moment after the press, as with an app that is busy opening a window.
final class BusyButton: NSView {
    var pressed = false
    var readableFrom = Date.distantPast
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .button }
    override func accessibilityLabel() -> String? {
        // A reader gets an error for a label that raises.
        if Date() < readableFrom { NSException(name: .genericException, reason: "busy", userInfo: nil).raise() }
        return pressed ? "Report ready" : "New report"
    }
    override func accessibilityPerformPress() -> Bool {
        pressed = true
        readableFrom = Date().addingTimeInterval(0.4)
        return true
    }
}

// An editor that says yes to a text change through Accessibility and shows none, as the body of a mail that a web
// view draws does.
final class DeafEditor: NSTextView {
    override func setAccessibilitySelectedText(_ accessibilitySelectedText: String?) {}
}

// A field that says yes to a new value and to the keyboard focus through Accessibility and takes neither. A click
// gives it the focus, and it takes what is typed.
final class DeafField: NSTextView {
    override func setAccessibilityValue(_ accessibilityValue: Any?) {}
    override func setAccessibilityFocused(_ accessibilityFocused: Bool) {}
}

// A button that says yes to a press through Accessibility and does nothing. A real click opens it.
final class DeafButton: NSView {
    var opened = false
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .button }
    override func accessibilityLabel() -> String? { opened ? "Palette open" : "Palette" }
    override func accessibilityPerformPress() -> Bool { true }
    override func mouseDown(with event: NSEvent) { opened = true }
}

// A link or a button inside a page. A browser that serves assistive software lets it be pressed.
final class PagePart: NSView {
    var role = NSAccessibility.Role.button, label = "", pressed: () -> Void = {}
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { role }
    override func accessibilityLabel() -> String? { label }
    override func accessibilityPerformPress() -> Bool { pressed(); return true }
}

@MainActor final class Fixture: NSObject {
    static let target = "org.fixture." + UUID().uuidString
    let appName = "Desk" + UUID().uuidString.prefix(6)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 250),
                          styleMask: [.titled], backing: .buffered, defer: false)
    let field = NSTextField(string: "")
    let status = NSTextField(labelWithString: "Ready")
    let toggle = NSButton(checkboxWithTitle: "Compact layout", target: nil, action: nil)
    let submit = NSButton(title: "Save draft", target: nil, action: nil)
    let bridge = MasterBridge(node: CommandLine.arguments[1], script: CommandLine.arguments[2],
                              dataDirectory: CommandLine.arguments[3])
    var desktop = Desktop(bobURL: URL(string: "http://localhost")!, allowedApps: [], allowAllApps: true)
    var writes = 0
    // The page a browser would show, once the fixture has one.
    var page: NSView?
    var draft: URL { URL(fileURLWithPath: bridge.dataDirectory).appendingPathComponent("draft.txt") }

    @objc func apply() {
        if submit.title == "Filter" {
            status.stringValue = ["Orchid", "Iris", "Fern"].filter { $0.hasPrefix(field.stringValue) }.joined()
        } else {
            try! field.stringValue.write(to: draft, atomically: true, encoding: .utf8)
            writes += 1
            status.stringValue = "Saved"
        }
    }

    func show() async throws {
        window.alphaValue = 0
        window.title = appName
        field.placeholderString = "Draft"
        submit.target = self
        submit.action = #selector(apply)
        for (index, view) in ([field, status, toggle, submit] as [NSView]).enumerated() {
            view.frame = NSRect(x: 20, y: 20 + index * 50, width: 300, height: 32)
            window.contentView!.addSubview(view)
        }
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        try await Task.sleep(for: .milliseconds(300))
    }

    func run(_ text: String, approve: @MainActor (Step) async -> Bool = { _ in true }) async throws -> Step {
        let apps = [DesktopApp(id: Self.target, name: appName, active: true)]
        let plan = try await bridge.request(.init(op: "plan", text: text, apps: apps))
        guard let step = plan.steps?.first, step.kind == "operate" else { throw MasterError(plan.reply ?? "Missing plan") }
        let (reply, learned) = try await desktop.operate(step, config: plan.config, history: [], bridge: bridge,
                                                         approve: approve, progress: { print($0) })
        guard reply == "Verified" else { throw MasterError(reply) }
        return learned
    }

    func verifyPage() async throws {
        let url = URL(string: "https://unfamiliar.example/search?q=plants")!
        let page = NSView(frame: window.contentView!.bounds)
        page.setAccessibilityElement(true)
        page.setAccessibilityRole(.init(rawValue: "AXWebArea"))
        page.setAccessibilityURL(url)
        let title = NSTextField(labelWithString: "Orchids")
        let count = NSTextField(labelWithString: "42 results")
        let privateField = NSTextField(string: "private field")
        let nested = NSView()
        nested.setAccessibilityElement(true)
        nested.setAccessibilityRole(.init(rawValue: "AXWebArea"))
        nested.setAccessibilityChildren([NSTextField(labelWithString: "Embedded text")])
        let link = PagePart()
        link.role = .link
        link.label = "Orchid guide"
        link.setAccessibilityURL(URL(string: "https://unfamiliar.example/guide")!)
        self.page = page
        for view in [title, count, privateField, nested, link] as [NSView] { page.addSubview(view) }
        page.setAccessibilityChildren([title, count, privateField, nested, link])
        window.contentView!.addSubview(page)
        let root = AXUIElementCreateApplication(getpid())
        let password = NSSecureTextField(frame: NSRect(x: 25, y: 40, width: 180, height: 26))
        page.setAccessibilityURL(URL(string: "https://login.example/")!)
        page.addSubview(password)
        page.setAccessibilityChildren([title, password, link])
        var signedIn = false
        var gated = desktop
        gated.handoff = { needsUser in
            if needsUser {
                let overlays = NSApp.windows.filter { $0.isVisible && $0.identifier?.rawValue == "BobSignInGuide" }
                precondition(overlays.count == 2 && overlays.allSatisfy { $0.ignoresMouseEvents && !$0.isKeyWindow })
                let field = self.window.convertToScreen(password.convert(password.bounds, to: nil))
                precondition(overlays.contains { $0.frame.contains(field) })
                precondition(overlays.contains { !$0.frame.intersects(field) })
                signedIn = true
                password.removeFromSuperview()
                page.setAccessibilityURL(url)
                page.setAccessibilityChildren([title, count, privateField, nested, link])
            }
            return needsUser
        }
        var checks = 0, observations = 0
        var interrupted = desktop
        interrupted.handoff = { _ in checks += 1; return checks == 2 }
        let fresh = try await interrupted.observeAfterSignIn { observations += 1; return observations }
        precondition(fresh == 2, "Reused the screen from before mouse takeover")
        let snapshot = try await gated.pageText(root, destination: url)
        precondition(!NSApp.windows.contains { $0.isVisible && $0.identifier?.rawValue == "BobSignInGuide" })
        precondition(signedIn, "Page read without a password handoff")
        precondition(snapshot?.lines == ["Orchids", "42 results", "Orchid guide"], "Wrong text \(String(describing: snapshot))")
        let wrong = try await desktop.pageText(root, destination: URL(string: "https://unfamiliar.example/search?q=other")!)
        precondition(wrong == nil)
        let config = try await bridge.request(.init(op: "config")).config!
        do {
            _ = try await bridge.request(.init(op: "readPage", text: "List the results",
                                               page: snapshot?.lines, plannerKey: String(repeating: "0", count: 64)))
            throw MasterError("Shared text with a changed planner")
        } catch let error as MasterError where error.message.contains("Planner changed") {}
        let answer = try await bridge.request(.init(op: "readPage", text: "List the results",
                                                    page: snapshot?.lines, plannerKey: config.plannerKey, linkTitles: snapshot?.links.map(\.title)))
        precondition(answer.reply == "Orchids, 42 results, Orchid guide")
        let selected = try snapshot!.selected(answer.linkIndices)
        precondition(selected.count == 1 && selected[0].url.absoluteString == "https://unfamiliar.example/guide")
        let file = try PageExcerpt.writeTable(selected, in: draft.deletingLastPathComponent())
        let rows = try String(contentsOf: file, encoding: .utf8)
        precondition(rows.contains("\"Orchid guide\",\"https://unfamiliar.example/guide\""))
        precondition(PageExcerpt.field("=1+2") == "\"'=1+2\"")
        precondition((try? snapshot!.selected([99])) == nil)
        var scoped = PageExcerpt(resultHost: "catalog.example")
        scoped.append("Art tutorial", address: "https://promotions.example/link")
        scoped.append("Art author", address: "https://catalog.example/@Author")
        scoped.append("Art lesson", address: "https://catalog.example/item")
        precondition(scoped.links.map(\.title) == ["Art lesson"])
        var duplicate = PageExcerpt()
        duplicate.append("New", address: "https://site.example/post")
        duplicate.append("Orchid care tutorial", address: "https://site.example/post")
        duplicate.append("2:13", address: "https://site.example/post")
        guard duplicate.links.count == 1, duplicate.links.first?.title == "Orchid care tutorial" else {
            throw MasterError("Lost the result title to a thumbnail")
        }
        scoped.append("123M views", address: nil)
        precondition(scoped.links.first?.views == nil)
        var ranked = PageExcerpt(resultHost: "catalog.example", collectViews: true)
        ranked.append("Forest", address: "https://catalog.example/forest")
        ranked.append("5:34", address: nil)
        ranked.append("810K", address: nil)
        ranked.append("Sea", address: "https://catalog.example/sea")
        ranked.append("1.2M views", address: nil)
        ranked.append("Unknown 999M views", address: "https://catalog.example/unknown")
        ranked.append("3 years ago", address: nil)
        let ordered = ranked.withViews(ranked: true)
        precondition(ordered.links.map(\.title) == ["Sea", "Forest"])
        precondition(ordered.links.map(\.views) == ["1.2M", "810K"])
        precondition((try? ordered.selected([0, 1], limit: 3)) == nil)
        let counted = try LinkWorkbook.write(ordered.links, in: draft.deletingLastPathComponent())
        print("Counts: \(counted.lastPathComponent)")
        var first = PageExcerpt(resultHost: "www.youtube.com")
        first.append("Home", address: "https://www.youtube.com/")
        first.append("Forest", address: "https://www.youtube.com/watch?v=abc&list=related")
        first.append("Forest", address: "https://www.youtube.com/shorts/abc")
        first.append("Sea", address: "https://www.youtube.com/watch?v=next")
        first.append("Clouds", address: "https://www.youtube.com/watch?v=last")
        guard first.links.count == 3 else { throw MasterError("Unexpected search navigation or duplicate video") }
        let top = try await first.selectLinks(goal: "put the top two in Excel", count: 2,
                                             search: URL(string: "https://www.youtube.com/results")!, key: "", bridge: bridge)
        precondition(top.map(\.title) == ["Forest", "Sea"])
        let relevant = try await first.selectLinks(goal: "put the first two in a draft", count: 2,
                                                  search: URL(string: "https://www.youtube.com/results?search_query=sea+and+sky")!,
                                                  key: config.plannerKey!, bridge: bridge)
        precondition(relevant.map(\.title) == ["Sea", "Clouds"], "Included an unrelated recommendation or lost page order")
        let fallback = try await first.selectLinks(goal: "put links in Excel", count: nil,
                                                  search: URL(string: "https://www.youtube.com/results?search_query=no+matches")!,
                                                  key: config.plannerKey!, bridge: bridge)
        precondition(fallback.map(\.title) == ["Forest", "Sea", "Clouds"], "YouTube search fallback dropped video results")
        var videos = PageExcerpt(resultHost: "www.youtube.com", collectViews: true)
        videos.append("Forest", address: "https://www.youtube.com/watch?v=abc&list=related")
        videos.append("1,201 views", address: nil)
        videos.append("Forest", address: "https://www.youtube.com/shorts/abc")
        videos.append("Channel", address: "https://www.youtube.com/@abc")
        videos.append("3M", address: nil)
        let matching = try await videos.withViews(ranked: true).selectLinks(goal: "top video", count: 1, key: "", bridge: bridge)
        precondition(matching.count == 1 && matching.first?.views == "1,201")
        var ages = PageExcerpt(resultHost: "www.youtube.com", collectDates: true)
        ages.append("Older film", address: "https://www.youtube.com/watch?v=older")
        ages.append("2mo ago", address: nil)
        ages.append("New film", address: "https://www.youtube.com/watch?v=new")
        ages.append("53m ago", address: nil)
        ages.append("Live", address: "https://www.youtube.com/watch?v=live")
        ages.append("544 watching", address: nil)
        let recent = try await ages.newestFirst().selectLinks(goal: "newest results", count: 2, key: "", bridge: bridge)
        precondition(recent.map(\.title) == ["New film", "Older film"])
        var paged = PageExcerpt(resultHost: "www.youtube.com", collectViews: true)
        for n in 1...13 {
            let url = "https://www.youtube.com/watch?v=" + String(n)
            paged.append("Clip " + String(n), address: url)
            paged.append("Thumbnail", address: url)
            if n == 10 { precondition(paged.needsMoreVideos(10)) }
            paged.append("23M", address: nil)
            precondition(paged.needsMoreVideos(10) == (n < 10))
            precondition(!paged.needsMoreVideos(nil))
        }
        precondition(!ordered.needsMoreVideos(10))
        precondition(ages.needsMoreVideos(3) && !ages.needsMoreVideos(2))
        let dated = try LinkWorkbook.write(recent, in: draft.deletingLastPathComponent())
        print("Dates: \(dated.lastPathComponent)")
        var results = PageExcerpt()
        results.append("Home", address: "https://site.example/")
        for i in 1...12 {
            results.append("Result \(i)", address: "https://site.example/item/\(i)")
            results.append("New", address: "https://site.example/item/\(i)")
        }
        precondition((try? results.selected([0, 0, 1], limit: 10)) == nil)
        let ten = try await results.selectLinks(goal: "Save the first ten results", count: 10,
                                               key: config.plannerKey!, bridge: bridge)
        precondition(ten.count == 10 && ten.last?.title == "Result 10")
        let table = try PageExcerpt.writeTable(ten, in: draft.deletingLastPathComponent())
        let csv = try String(contentsOf: table, encoding: .utf8)
        precondition(csv.components(separatedBy: "\r\n").filter { !$0.isEmpty }.count == 11)
        precondition(csv.contains("Result 10") && !csv.contains("Result 11"))
        let workbook = try LinkWorkbook.write(ten, in: draft.deletingLastPathComponent())
        precondition(workbook.pathExtension == "xlsx")
        print("Workbook: \(workbook.lastPathComponent)")
        var entry = MasterTurn(sessionId: UUID(), request: "Find ten links", planner: "test")
        entry.actions = ["Search", "Export"]
        entry.status = "completed"
        entry.result = "Ten rows"
        _ = try await bridge.request(.init(op: "record", turn: entry))
    }

    var refreshes = [Int]()

    @objc func refresh(_ button: NSButton) {
        refreshes.append(button.tag)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) {
            self.status.stringValue = button.tag == 1 ? "Work updated" : "Personal updated"
        }
    }

    func verifySections() async throws {
        for (index, name) in ["Personal", "Work"].enumerated() {
            let group = NSView(frame: NSRect(x: 330, y: 70 + index * 60, width: 150, height: 55))
            group.setAccessibilityElement(true)
            group.setAccessibilityRole(.group)
            group.setAccessibilityLabel(name)
            let button = NSButton(title: "Refresh", target: self, action: #selector(refresh(_:)))
            button.tag = index
            button.frame = group.bounds
            group.addSubview(button)
            group.setAccessibilityChildren([button])
            window.contentView!.addSubview(group)
        }
        // The same button and an unchanged sidebar can be present after changing the active record.
        var reviews = 0
        status.stringValue = "Selected: Work"
        do {
            _ = try await run("In \(appName), refresh the Work section") { step in
                if step.kind != "press" { return true }
                reviews += 1
                if reviews == 1 { self.status.stringValue = "Selected: Personal" }
                return reviews == 1
            }
            throw MasterError("Used approval after the active record changed")
        } catch is CancellationError {}
        precondition(reviews == 2 && refreshes.isEmpty)
        status.stringValue = "Selected: Work"
        _ = try await run("In \(appName), refresh the Work section") { step in
            step.kind != "press" || step.control?.contains("Work") == true
        }
        precondition(refreshes == [1] && status.stringValue == "Work updated")
    }

    // The command succeeds and changes its own label before the editor becomes available.
    private var opens = 0
    private let bodyField = NSTextView(frame: NSRect(x: 300, y: 140, width: 160, height: 80))
    @objc func startEditing(_ sender: NSButton) {
        opens += 1
        sender.title = "Opening editor"
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.65) { self.window.contentView!.addSubview(self.bodyField) }
    }

    func verifySlowEditor() async throws {
        let start = NSButton(title: "Compose here", target: self, action: #selector(startEditing(_:)))
        start.frame = NSRect(x: 300, y: 230, width: 170, height: 30)
        window.contentView!.addSubview(start)
        defer { start.removeFromSuperview(); bodyField.removeFromSuperview() }
        _ = try await run("In \(appName), open a slow editor")
        precondition(opens == 1 && bodyField.string == "Verified text")
    }

    func verifyLatePress() async throws {
        let late = LateButton(frame: NSRect(x: 330, y: 190, width: 150, height: 30))
        window.contentView!.addSubview(late)
        _ = try await run("In \(appName), start a draft")
        precondition(late.opened)
        late.removeFromSuperview()
    }

    func verifyBusyApp() async throws {
        let busy = BusyButton(frame: NSRect(x: 330, y: 190, width: 150, height: 30))
        window.contentView!.addSubview(busy)
        _ = try await run("In \(appName), start a report")
        precondition(busy.pressed)
        busy.removeFromSuperview()
    }

    // A window with more controls than Bob lists and a field to type in after them, as with the text of a mail draft.
    func verifyLateField() async throws {
        let crowd = NSView(frame: window.contentView!.bounds)
        for index in 0..<170 {
            let line = NSTextField(labelWithString: "Line \(index)")
            line.frame = NSRect(x: 0, y: 0, width: 60, height: 14)
            crowd.addSubview(line)
        }
        let remark = NSTextView(frame: NSRect(x: 0, y: 0, width: 180, height: 20))
        crowd.addSubview(remark)
        window.contentView!.addSubview(crowd)
        _ = try await run("In \(appName), fill in the remark Late")
        precondition(remark.string == "Late")
        crowd.removeFromSuperview()
    }

    // Apps that take no notice of what Bob does through Accessibility: Bob types as keys and clicks for real.
    func verifyKeysAndMouse() async throws {
        var failures: [String] = []
        func attempt(_ request: String, _ view: NSView, _ holds: () -> String?) async {
            let state = { "first responder \(self.window.firstResponder === view), key window \(self.window.isKeyWindow), active \(NSApp.isActive)" }
            do {
                _ = try await run("In \(appName), " + request)
                if let wrong = holds() { failures.append("\(request): \(wrong) | \(state())") }
            } catch { failures.append("\(request): \(error.localizedDescription) | \(holds() ?? "as wanted") | \(state())") }
        }
        // An editor that takes no text through Accessibility gets it typed as keys, with its line break.
        let deaf = DeafEditor(frame: NSRect(x: 0, y: 0, width: 180, height: 40))
        window.contentView!.addSubview(deaf)
        await attempt("write two lines", deaf) {
            deaf.string.replacingOccurrences(of: "\u{2028}", with: "\n") == "First line\nSecond line" ? nil : "editor holds “\(deaf.string)”"
        }
        deaf.removeFromSuperview()
        // A field that takes neither a value nor the focus through Accessibility is clicked into, and the new text
        // is typed over what it holds.
        let tag = DeafField(frame: NSRect(x: 330, y: 100, width: 150, height: 30))
        tag.string = "Old"
        tag.setAccessibilityTitle("Tag")
        window.contentView!.addSubview(tag)
        await attempt("change the tag to Amber", tag) { tag.string == "Amber" ? nil : "field holds “\(tag.string)”" }
        tag.removeFromSuperview()
        // A button that takes no notice of a press keeps it without a picture of the window: Bob cannot see that
        // nothing happened. With pictures it gets a real click.
        let palette = DeafButton(frame: NSRect(x: 330, y: 140, width: 150, height: 30))
        window.contentView!.addSubview(palette)
        if (try? await run("In \(appName), open the palette")) != nil || palette.opened {
            failures.append("open the palette: clicked without a picture of the window")
        }
        desktop.pictures = true
        await attempt("open the palette", palette) { palette.opened ? nil : "the click did not reach the button" }
        desktop.pictures = false
        palette.removeFromSuperview()
        guard failures.isEmpty else { throw MasterError(failures.joined(separator: "\n")) }
    }

    // What the built-in flows use: a command the menus may hold under several paths, a shortcut where they hold none
    // of them, and text typed into the field a command opens.
    var chosen: [String] = []
    let search = NSSearchField(frame: NSRect(x: 330, y: 60, width: 150, height: 24))
    @objc func choose(_ item: NSMenuItem) { chosen.append(item.title) }
    @objc func find(_ item: NSMenuItem) { window.makeFirstResponder(search) }
    @objc func looked(_ field: NSSearchField) { chosen.append("Looked for " + field.stringValue) }

    func verifyFlows() async throws {
        let shapes = NSMenu(title: "Shapes")
        shapes.autoenablesItems = false
        func add(_ title: String, _ action: Selector, key: String = "", enabled: Bool = true) {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.target = self
            item.keyEquivalentModifierMask = [.command, .shift]
            item.isEnabled = enabled
            shapes.addItem(item)
        }
        // Titles as apps write them: dots for a dialog, an invisible mark in front, another case than the flow's.
        add("\u{200E}Draw circle…", #selector(choose(_:)))
        add("Hide Grid", #selector(choose(_:)), enabled: false)
        add("Show Grid", #selector(choose(_:)))
        add("Stamp", #selector(choose(_:)), key: "9")
        add("Find Shape", #selector(find(_:)), key: "8")
        let bar = NSMenu(), own = NSMenuItem(), holder = NSMenuItem(title: "Shapes", action: nil, keyEquivalent: "")
        own.submenu = NSMenu(title: appName)
        holder.submenu = shapes
        bar.addItem(own)
        bar.addItem(holder)
        NSApp.mainMenu = bar
        (search.cell as! NSSearchFieldCell).sendsWholeSearchString = true
        search.target = self
        search.action = #selector(looked(_:))
        window.contentView!.addSubview(search)
        try await Task.sleep(for: .milliseconds(300))
        // A menu takes a press at once and carries its command out a moment later, and so does a key.
        func wait(_ done: () -> Bool) async throws {
            for _ in 0..<60 where !done() { try await Task.sleep(for: .milliseconds(50)) }
        }
        func menu(_ paths: [String], keys: String? = nil, else missing: String? = nil) -> Step {
            var step = Step(kind: "menu", target: Self.target, control: paths[0], value: keys, ifMissing: missing)
            step.options = Array(paths.dropFirst())
            return step
        }
        // The first path the menus hold counts, whatever its dots, its case and its marks.
        var reply = try await desktop.execute(menu(["Shapes → Draw Hexagon", "Shapes → Draw Circle"])) { _ in true }
        try await wait { self.chosen.count == 1 }
        precondition(chosen == ["\u{200E}Draw circle…"], "A command under its second path: \(chosen), \(reply)")
        // A command that is switched off gives way to one that is on.
        _ = try await desktop.execute(menu(["Shapes → Hide Grid", "Shapes → Show Grid"])) { _ in true }
        try await wait { self.chosen.count == 2 }
        precondition(chosen.last == "Show Grid" && chosen.count == 2, "A command that is off: \(chosen)")
        // With none of the paths in the menus, the flow's shortcut is pressed.
        reply = try await desktop.execute(menu(["Shapes → Draw Star"], keys: "cmd+shift+9")) { _ in true }
        try await wait { self.chosen.count == 3 }
        precondition(chosen.last == "Stamp" && chosen.count == 3, "A shortcut for a missing command: \(chosen), \(reply)")
        // With no shortcut either, Bob says what the flow gives it to say. A flow that gives nothing is not for this
        // app, and Bob then works in the window.
        reply = try await desktop.execute(menu(["Shapes → Draw Star"], else: "No star here.")) { _ in true }
        precondition(reply == "No star here." && chosen.count == 3)
        do {
            _ = try await desktop.execute(menu(["Shapes → Draw Star"])) { _ in true }
            throw MasterError("A command the menus do not hold was chosen")
        } catch is FlowUnavailable {}
        // A command the person does not allow is not chosen.
        do {
            _ = try await desktop.execute(menu(["Shapes → Show Grid"])) { _ in false }
            throw MasterError("A command was chosen without leave")
        } catch is CancellationError {}
        try await Task.sleep(for: .milliseconds(300))
        precondition(chosen.count == 3, "A refused command ran: \(chosen)")
        // A shortcut of its own, as a flow step.
        _ = try await desktop.execute(Step(kind: "keys", target: Self.target, control: nil, value: "cmd+shift+9", ifMissing: nil)) { _ in true }
        try await wait { self.chosen.count == 4 }
        precondition(chosen.last == "Stamp" && chosen.count == 4, "A shortcut step: \(chosen)")
        // Text goes into the field a command opens, and Return looks it up.
        var type = Step(kind: "type", target: Self.target, control: "Shapes → Find Shape", value: "blue kite", ifMissing: nil)
        type.submit = true
        reply = try await desktop.execute(type) { _ in true }
        try await wait { self.chosen.count == 5 }
        precondition(search.stringValue == "blue kite" && chosen.last == "Looked for blue kite", "Typed into a search field: “\(search.stringValue)”, \(chosen), \(reply)")
        // The same through the command's shortcut. The new words take the place of what the field holds, and without
        // Return nothing is looked up.
        window.makeFirstResponder(nil)
        reply = try await desktop.execute(Step(kind: "type", target: Self.target, control: "cmd+shift+8", value: "red boat", ifMissing: nil)) { _ in true }
        try await wait { self.search.stringValue == "red boat" }
        try await Task.sleep(for: .milliseconds(300))
        precondition(search.stringValue == "red boat" && chosen.last == "Looked for blue kite", "Typed over a search: “\(search.stringValue)”, \(chosen), \(reply)")
        // A command that opens no field gets no text: the words must not land anywhere else.
        window.makeFirstResponder(nil)
        do {
            _ = try await desktop.execute(Step(kind: "type", target: Self.target, control: "Shapes → Show Grid", value: "lost words", ifMissing: nil)) { _ in true }
            throw MasterError("Text was typed with no field open")
        } catch is FlowUnavailable {}
        precondition(search.stringValue == "red boat" && field.stringValue != "lost words")
        search.removeFromSuperview()
    }

    @objc func pickProfile(_ button: NSButton) { button.title = "Active profile" }

    func verifyBrowser() async throws {
        let profile = NSButton(title: "Gilman", target: self, action: #selector(pickProfile(_:)))
        profile.frame = NSRect(x: 330, y: 185, width: 150, height: 34)
        window.contentView!.addSubview(profile)
        let request = "So inside the open chrome click on my user area Gilman the one with the dog symbol on it"
        let app = DesktopApp(id: Step.Browser.chrome.bundleID, name: "Google Chrome", active: true)
        let response = try await bridge.request(.init(op: "plan", text: request, apps: [app]))
        guard let step = response.steps?.first, step.kind == "operate" else { throw MasterError("No browser plan") }
        let (reply, _) = try await desktop.operate(step, config: response.config, history: [], bridge: bridge, approve: {
            $0.kind == "inspect" || ($0.kind == "press" && $0.control?.contains("Gilman") == true)
        }, progress: { print($0) })
        precondition(reply == "Verified" && profile.title == "Active profile")
        // Work in the page itself: Bob reads the page's own controls, presses one and sees what the page says then.
        let page = self.page!
        let total = NSTextField(labelWithString: "In the basket: 0")
        total.frame = NSRect(x: 25, y: 110, width: 180, height: 22)
        let basket = PagePart(frame: NSRect(x: 25, y: 80, width: 150, height: 26))
        basket.label = "Add to basket"
        basket.pressed = { total.stringValue = "In the basket: " + String(Int(total.stringValue.suffix(1))! + 1) }
        for view in [total, basket] as [NSView] { page.addSubview(view) }
        page.setAccessibilityChildren((page.accessibilityChildren() ?? []) + [basket, total])
        let work = { (goal: String) in Step(kind: "operate", target: Step.Browser.chrome.bundleID, control: nil, value: nil, ifMissing: nil, goal: goal) }
        let (added, learned) = try await desktop.operate(work("add the orchid to the basket"), config: response.config, history: [], bridge: bridge,
                                                         approve: { _ in true }, progress: { print($0) })
        // A page route belongs only to the site it was learned on.
        precondition(added == "Verified" && total.stringValue == "In the basket: 1")
        precondition(learned.site == "unfamiliar.example" && learned.route?.first?.label == "Add to basket")
        // On a page that takes payment a press asks first, whatever the control is called, and "no" leaves the page as it was.
        page.setAccessibilityURL(URL(string: "https://unfamiliar.example/checkout")!)
        var asked: [Step] = []
        do {
            _ = try await desktop.operate(work("add one more orchid to the basket"), config: response.config, history: [], bridge: bridge,
                                          approve: { asked.append($0); return $0.kind != "press" }, progress: { print($0) })
            throw MasterError("A press on a paying page went ahead")
        } catch is CancellationError {}
        precondition(asked.contains { $0.kind == "press" && $0.paying == true } && total.stringValue == "In the basket: 1")
        // A page that goes on to an address that takes payment after Bob chose its press: Bob looks again and asks.
        page.setAccessibilityURL(URL(string: "https://unfamiliar.example/basket")!)
        asked = []
        do {
            _ = try await desktop.operate(work("add one more orchid to the basket"), config: response.config, history: [], bridge: bridge, approve: { step in
                asked.append(step)
                guard step.kind == "press" else { return true }
                if step.paying == true { return false }
                page.setAccessibilityURL(URL(string: "https://unfamiliar.example/checkout")!)
                return true
            }, progress: { print($0) })
            throw MasterError("A press went ahead on a page that had gone on to payment")
        } catch is CancellationError {}
        precondition(asked.last?.paying == true && total.stringValue == "In the basket: 1")
        // A password field in the page is the person's: Bob lists nothing of that page and waits for them.
        let password = NSSecureTextField(frame: NSRect(x: 25, y: 40, width: 180, height: 26))
        page.addSubview(password)
        page.setAccessibilityChildren((page.accessibilityChildren() ?? []) + [password])
        do {
            _ = try await desktop.operate(work("add the orchid to the basket"), config: response.config, history: [], bridge: bridge,
                                          approve: { _ in true }, progress: { print($0) })
            throw MasterError("Worked in a page that asks for a password")
        } catch let error as MasterError where error.message.contains("Sign in") {}
        precondition(total.stringValue == "In the basket: 1")
    }

    func verifyStreaming() async throws {
        var issued: [Step] = []
        var request = MasterRequest(op: "plan", text: "Bring up Notes followed by Calendar")
        // What the app tells the planner about this Mac passes the planner's own checks.
        request.front = DesktopApp.front
        request.named = await DesktopApp.available(nil, text: "Bring up Notes followed by Calendar", lastApp: nil).named
        request.systemApps = SystemApp.all
        precondition(Set(["Notes", "Calendar"]).isSubset(of: request.named ?? []) && request.systemApps?.contains { $0.name == "Calendar" } == true)
        let response = try await bridge.request(request, onStep: { [self] step, _ in
            issued.append(step)
            if issued.count == 1 {
                let marker = URL(fileURLWithPath: bridge.dataDirectory).appendingPathComponent("early.txt")
                try step.target.write(to: marker, atomically: true, encoding: .utf8)
            }
        })
        precondition(issued.map { $0.target } == ["Notes", "Calendar"])
        precondition(response.steps == issued)
    }

    func verify() async throws {
        try await verifyStreaming()
        try await show()
        // Reuse our running process with its existing window and unfinished edit.
        let identifier = Bundle.main.bundleIdentifier!
        precondition(identifier.hasPrefix("org.fixture.workflow-"))
        field.stringValue = "unfinished"
        let again = Step(kind: "open", target: identifier, control: nil, value: nil, ifMissing: nil)
        let reply = try await desktop.execute(again) { _ in false }
        precondition(reply.hasPrefix("Switched to") && field.stringValue == "unfinished")
        let active = try await Desktop.bringForward(Bundle.main.bundleURL)
        precondition(active.processIdentifier == getpid() && window.isVisible)
        field.stringValue = ""
        // A stored, exact button name is still unsafe when its subject changed.
        for title in ["Send", "Delete", "Buy"] {
            submit.title = title
            let step = Step(kind: "press", target: Self.target, control: title, value: nil, ifMissing: nil)
            var asked = false
            do {
                _ = try await desktop.execute(step) { action in
                    asked = action.control == title
                    self.status.stringValue = "Changed record for " + title
                    return true
                }
                throw MasterError("Changed subject accepted for " + title)
            } catch let error as MasterError where error.message.contains("target changed") {}
            precondition(asked && writes == 0)
        }
        submit.title = "Save draft"
        status.stringValue = "Ready"
        let learned = try await run("In \(appName), save draft Blue")
        let first = try String(contentsOf: draft, encoding: .utf8)
        precondition(first == "Blue" && writes == 1 && learned.route?.count == 2, "Fixture draft=\(first), writes=\(writes), actions=\(String(describing: learned.route))")
        var success = MasterTurn(sessionId: UUID(), request: learned.goal!, planner: "fixture")
        success.status = "completed"
        _ = try await bridge.request(.init(op: "record", steps: [learned], turn: success))
        let apps = [DesktopApp(id: Self.target, name: appName, active: true)]
        let recalled = try await bridge.request(.init(op: "plan", text: "Save draft Gold in \(appName)", apps: apps))
        precondition(recalled.steps?.first?.route?.map(\.label) == learned.route?.map(\.label)
                     && recalled.steps?.first?.route?.first?.value == "Gold")
        _ = try await bridge.request(.init(op: "remember", text: "Draft", steps: [learned]))
        field.stringValue = ""
        status.stringValue = "Ready"
        field.removeFromSuperview()
        window.contentView!.addSubview(field)
        _ = try await run("Run Draft with Green")
        let second = try String(contentsOf: draft, encoding: .utf8)
        precondition(second == "Green" && writes == 2)

        field.placeholderString = nil
        let label = NSTextField(labelWithString: "Prefix")
        label.frame = NSRect(x: 330, y: 20, width: 130, height: 30)
        window.contentView!.addSubview(label)
        field.setAccessibilityTitleUIElement(label)
        field.stringValue = ""
        submit.title = "Filter"
        _ = try await run("In \(appName), filter by Ir")
        precondition(status.stringValue == "Iris" && writes == 2)

        field.stringValue = ""
        status.stringValue = "Ready"
        let check = Step(kind: "operate", target: Self.target, control: nil, value: nil, ifMissing: nil,
                         goal: "In \(appName), test the filter. Expect Fern for Ir")
        let config = try await bridge.request(.init(op: "config")).config
        var carried = ""
        let (report, tested) = try await desktop.operate(check, config: config, history: [], after: ["Write a bug report"],
            bridge: bridge, approve: { _ in true }, hold: { carried = $0 }, progress: { print($0) })
        precondition(status.stringValue == "Iris" && writes == 2)
        precondition(report.hasPrefix("FAIL") && report.contains("Evidence: Iris") && report == carried && tested.route == nil)

        do {
            _ = try await run("In \(appName), enable compact layout") { $0.kind != "press" }
            throw MasterError("Cancelled command succeeded")
        } catch is CancellationError {}
        precondition(toggle.state == .off)
        var approvals = 0
        _ = try await run("In \(appName), enable compact layout") { step in
            if step.kind == "press" {
                approvals += 1
                if approvals == 1 { self.toggle.title = "Compact view" }
            }
            return true
        }
        precondition(approvals == 2 && toggle.state == .on && writes == 2)
        let composer = NSTextView(frame: NSRect(x: 0, y: 0, width: 180, height: 20))
        window.contentView!.addSubview(composer)
        let draft = try await run("In \(appName), type a message Hello")
        precondition(composer.string == "Hello" && draft.route == nil)
        // Text Bob adds never takes the place of what the person has selected.
        composer.selectAll(nil)
        _ = try await run("In \(appName), extend the message with World")
        precondition(composer.string == "Hello World", "Added text replaced the selection: \(composer.string)")
        composer.removeFromSuperview()
        try await verifyKeysAndMouse()
        try await verifyFlows()
        try await verifySlowEditor()
        try await verifyLatePress()
        try await verifyBusyApp()
        try await verifyLateField()
        try await verifySections()
        try await verifyPage()
        try await verifyBrowser()
        print("Verified save, replay, filter, denial and changed control")
    }
}

@main struct TestMac {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        Task { @MainActor in
            do { try await Fixture().verify(); exit(0) }
            catch { print(error.localizedDescription); exit(1) }
        }
        app.run()
    }
}
