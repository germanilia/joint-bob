import AppKit
import AVFoundation

// A live test: written requests go through the whole of Bob Master on this Mac, in the real apps and with the real
// models, and what happened is written down. Built only with -D LIVE_TEST by test/bob-master-live/run.sh, never into
// a release. A person starts it on purpose. It says yes only to reading a page or a window when the scenario allows
// it, says no to sending and buying always, and allows a delete only of the item the scenario's marker names.
struct LiveStep: Decodable {
    struct Heard: Decodable {
        let at: Double
        let words: String
        let final: Bool
        // An interruption can arrive during the actual window decision, regardless of network latency.
        var whenChecking: String?
    }
    // Words typed to Bob.
    var say: String?
    // A recorded call, played at its original speed through the configured recognizer or the one of this Mac.
    var recording: String?
    // Words as the recognizer hands them over during a call, each at its time in seconds from the start of the step.
    var hear: [Heard]?
    var approve: Bool?
    // Seconds the step may take.
    var limit: Double?
    // An app, by its identifier: which of its windows takes the keyboard when Bob brings the app forward.
    var probe: String?
    // With `probe`: the window to bring to the front of the app's own windows, by its place in the app's list.
    var raise: Int?
    // Apps, by their identifiers: how long Bob takes to read the window each has in front.
    var measure: [String]?
    // Words only the test's own item carries. A delete is allowed when the item it touches carries them.
    var marker: String?
    enum Guide: String, Decodable { case message, highlight, focus }
    var expectGuide: Guide?
    struct WindowCheck: Decodable { let app: String; let includes: [String] }
    var requireWindow: WindowCheck?
    var expectWindow: WindowCheck?
    var expectMemory: Bool?
    var expectHolding: [String]?
}

@MainActor final class LiveTest {
    private let model: MasterModel
    private let voice: StepVoice
    private let out: FileHandle
    private let began = ContinuousClock.now
    private var shown = ""
    private var front = ""
    private var ticks = 0
    // The programs macOS shows its own questions with. One that already has a window when the test begins is left out.
    private static let askers = ["com.apple.UserNotificationCenter", "com.apple.coreservices.uiagent", "com.apple.SecurityAgent",
                                 "com.apple.accessibility.universalAccessAuthWarn", "com.apple.systempreferences"]
    // Accessibility lists the windows of the Space in view. System Settings left open on another one comes into view with an
    // app beside it, and runs only while its window is open.
    private lazy var asking = Set(Self.askers.filter { id in
        Self.hasWindow(id) || id == "com.apple.systempreferences" && !NSRunningApplication.runningApplications(withBundleIdentifier: id).isEmpty
    })

    private static func hasWindow(_ id: String) -> Bool {
        NSRunningApplication.runningApplications(withBundleIdentifier: id).contains { app in
            var windows: CFTypeRef?
            AXUIElementCopyAttributeValue(AXUIElementCreateApplication(app.processIdentifier), kAXWindowsAttribute as CFString, &windows)
            return (windows as? [AXUIElement])?.isEmpty == false
        }
    }

    init(model: MasterModel, voice: StepVoice, out: URL) {
        self.model = model
        self.voice = voice
        FileManager.default.createFile(atPath: out.path, contents: nil)
        self.out = try! FileHandle(forWritingTo: out)
    }

    private static func seconds(_ from: ContinuousClock.Instant, _ to: ContinuousClock.Instant) -> Double {
        let passed = from.duration(to: to).components
        return Double(passed.seconds) + Double(passed.attoseconds) / 1e18
    }

    private func log(_ event: String, _ detail: String = "") {
        let t = (Self.seconds(began, .now) * 100).rounded() / 100
        out.write(try! JSONSerialization.data(withJSONObject: ["t": t, "at": Date().timeIntervalSince1970, "event": event, "detail": detail]) + Data("\n".utf8))
    }

    func run(_ steps: [LiveStep], scenario: URL) async {
        var loaded = false
        model.onConfig = { _ in loaded = true }
        model.refresh()
        for _ in 0..<200 where !loaded { try? await Task.sleep(for: .milliseconds(50)) }
        log("config", loaded ? "loaded" : "not loaded: " + model.status)
        guard loaded else { log("done"); return }
        log("asking-before", asking.sorted().joined(separator: " "))
        // A click or a drag of the person pauses Bob's work in a window, as in the app.
        let mouse = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .leftMouseDragged]) { [model] event in
            if event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) != Int64(getpid()) { Task { @MainActor in model.mouseTakeover() } }
        }
        defer { if let mouse { NSEvent.removeMonitor(mouse) } }
        // The app the person had in front comes back when the test ends.
        let before = NSWorkspace.shared.frontmostApplication
        for step in steps {
            if let window = step.requireWindow {
                guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: window.app).first,
                      checkWindow(window, app: app) else { log("window-mismatch"); break }
                log("verified-before", window.app)
            }
            if let recording = step.recording { await call(step, URL(fileURLWithPath: recording, relativeTo: scenario.deletingLastPathComponent())) }
            else if let text = step.say { await type(step, text) }
            else if let phrases = step.hear { await speak(step, phrases) }
            else if let app = step.probe { await probeWindows(app, raise: step.raise) }
            else if let apps = step.measure { await measure(apps) }
            if step.expectMemory == true {
                for _ in 0..<300 where model.learning.isEmpty { try? await Task.sleep(for: .milliseconds(100)) }
                guard model.learning.contains("Memory updated.") else { log("missing-memory"); break }
            }
            if let held = step.expectHolding {
                guard held.allSatisfy({ model.holding.contains($0) }) else { log("missing-holding"); break }
                log("verified-holding", String(held.count))
            }
            if let window = step.expectWindow {
                guard checkWindow(window) else { log("window-mismatch"); break }
                log("verified-window", window.app)
            }
            if let guide = step.expectGuide {
                guard checkGuide(guide) else { log("missing-guide"); break }
                log("guide", guide.rawValue)
            }
            if model.status == "Stopped" { break }
        }
        model.kill()
        if let before, !before.isTerminated, !before.isActive {
            try? await Desktop.activate(before)
            log("front-again", before.localizedName ?? "")
        }
        log("done")
    }

    // Read the focused document, including fields whose values Bob leaves out of its model input.
    // Report only the indices of missing expectations. No window text is written to the event log.
    private func checkWindow(_ check: LiveStep.WindowCheck, app: NSRunningApplication? = NSWorkspace.shared.frontmostApplication) -> Bool {
        guard let app, app.bundleIdentifier == check.app,
              let raw = Self.read(AXUIElementCreateApplication(app.processIdentifier), kAXFocusedWindowAttribute),
              CFGetTypeID(raw) == AXUIElementGetTypeID() else { return false }
        var pending = [raw as! AXUIElement], count = 0
        var missing = Set(check.includes.indices)
        while let next = pending.popLast(), count < 3000, !missing.isEmpty {
            count += 1
            if Self.read(next, kAXSubroleAttribute) as? String == "AXSecureTextField" { continue }
            for text in Self.texts(next) {
                missing = missing.filter { !text.contains(check.includes[$0]) }
            }
            pending += (Self.read(next, kAXChildrenAttribute) as? [AXUIElement]) ?? []
        }
        if !missing.isEmpty { log("missing-values", String(describing: missing.sorted())) }
        return missing.isEmpty
    }

    // Check the actual AppKit windows without a screenshot or a second copy of the result in the log.
    private func checkGuide(_ expected: LiveStep.Guide) -> Bool {
        let panels = NSApp.windows.filter { $0.identifier?.rawValue == "BobScreenGuide" && $0.isVisible }
        guard !model.result.isEmpty, panels.count == (expected == .message ? 1 : 2),
              panels.allSatisfy({ !$0.isKeyWindow && $0.ignoresMouseEvents && $0.styleMask.contains(.nonactivatingPanel) }),
              let card = panels.first(where: { $0.contentView?.subviews.isEmpty == false }),
              card.screen?.visibleFrame.contains(card.frame) == true,
              let body = card.contentView?.subviews.compactMap({ $0 as? NSTextField }).last,
              body.stringValue == model.result, body.bounds.height >= body.fittingSize.height else { return false }
        guard let ring = panels.first(where: { $0 !== card }) else { return expected == .message }
        guard !ring.frame.intersects(card.frame), (ring.contentView?.layer?.borderWidth ?? 0) > 0 else { return false }
        guard expected == .focus else { return true }
        guard let app = NSWorkspace.shared.frontmostApplication, let screen = NSScreen.screens.first,
              let focused = Self.read(AXUIElementCreateApplication(app.processIdentifier), kAXFocusedUIElementAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID(),
              let position = Self.read(focused as! AXUIElement, kAXPositionAttribute),
              let size = Self.read(focused as! AXUIElement, kAXSizeAttribute),
              CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return false }
        var field = CGRect.zero
        guard AXValueGetValue(position as! AXValue, .cgPoint, &field.origin),
              AXValueGetValue(size as! AXValue, .cgSize, &field.size) else { return false }
        return abs(ring.frame.midX - field.midX) <= 1 && abs(ring.frame.midY - (screen.frame.maxY - field.midY)) <= 1
    }

    private var deletedAt: ContinuousClock.Instant?

    private static func texts(_ element: AXUIElement) -> [String] {
        [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXHelpAttribute].compactMap { read(element, $0) as? String }
    }

    // Whether what the app is about to delete is the test's own item: says how it knows, or nothing when it does not.
    // The item's window is in front, the item has the keyboard or is selected, a popover of the item is open, or the
    // app asks to confirm the delete this test allowed a moment ago.
    private func ownItem(_ marker: String, in target: String) -> String {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: target).first else { return "" }
        let root = AXUIElementCreateApplication(app.processIdentifier)
        func element(_ name: String, of parent: AXUIElement) -> AXUIElement? {
            guard let raw = Self.read(parent, name), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
            return (raw as! AXUIElement)
        }
        let window = element(kAXFocusedWindowAttribute, of: root)
        if let window, (Self.read(window, kAXTitleAttribute) as? String)?.contains(marker) == true { return "the window in front is the test item's" }
        var holder = element(kAXFocusedUIElementAttribute, of: root)
        for _ in 0..<8 {
            guard let current = holder else { break }
            if Self.texts(current).contains(where: { $0.contains(marker) }) { return "the test item has the keyboard" }
            holder = element(kAXParentAttribute, of: current)
        }
        var pending = window.map { [$0] } ?? [], seen = 0, nodes = 0
        while let current = pending.popLast(), seen < 6000 {
            seen += 1
            nodes += 1
            let role = Self.read(current, kAXRoleAttribute) as? String ?? ""
            let chosen = (Self.read(current, kAXSelectedAttribute) as? Bool) == true
            if chosen || role == "AXPopover" {
                // A selected day or list holds many items. Only a small part of the window is one item.
                let most = chosen ? 40 : 200
                var inside = [current], looked = 0, found = false
                while let part = inside.popLast(), looked <= most {
                    looked += 1
                    found = found || Self.texts(part).contains(where: { $0.contains(marker) })
                    inside += (Self.read(part, kAXChildrenAttribute) as? [AXUIElement]) ?? []
                }
                if found, looked <= most { return chosen ? "the test item is selected" : "a popover of the test item is open" }
            }
            pending += (Self.read(current, kAXChildrenAttribute) as? [AXUIElement]) ?? []
        }
        if let deletedAt, Self.seconds(deletedAt, .now) < 30, nodes < 80 { return "the app asks to confirm the delete of the test item" }
        return ""
    }

    private static func read(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var result: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success ? result : nil
    }

    // Which window of an app takes the keyboard when Bob brings the app forward, and what gives the keyboard back to
    // the app's main window. Sizes only: no titles and no text.
    private func probeWindows(_ id: String, raise: Int?) async {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: id).first else { log("probe", "not running"); return }
        let root = AXUIElementCreateApplication(app.processIdentifier)
        func size(_ window: CFTypeRef?) -> String {
            guard let window, CFGetTypeID(window) == AXUIElementGetTypeID() else { return "none" }
            var size = CGSize.zero
            if let raw = Self.read(window as! AXUIElement, kAXSizeAttribute) { AXValueGetValue(raw as! AXValue, .cgSize, &size) }
            return "\(Int(size.width))x\(Int(size.height))"
        }
        func state(_ label: String) -> Bool {
            let focused = Self.read(root, kAXFocusedWindowAttribute), main = Self.read(root, kAXMainWindowAttribute)
            let same = focused != nil && main != nil && CFEqual(focused, main)
            log("probe", "\(label): active \(app.isActive) | focused \(size(focused)) | main \(size(main)) | same \(same)")
            return same
        }
        _ = state("in the background")
        do { try await Desktop.activate(app) } catch { log("probe", "not brought forward: " + error.localizedDescription); return }
        var same = false
        for delay in [0, 100, 300, 600] {
            try? await Task.sleep(for: .milliseconds(delay))
            same = state("forward +\(delay) ms")
        }
        if let raise {
            // Whether asking a window to come up also gives it the keyboard, which is what Bob reads and types into.
            func listed() -> String {
                let focused = Self.read(root, kAXFocusedWindowAttribute)
                return ((Self.read(root, kAXWindowsAttribute) as? [AXUIElement]) ?? []).enumerated().map { index, window in
                    "\(index):\(size(window))/title \((Self.read(window, kAXTitleAttribute) as? String ?? "").count)" + (focused != nil && CFEqual(focused, window) ? "*" : "")
                }.joined(separator: " ")
            }
            log("probe", "windows (* has the keyboard): " + listed())
            guard let windows = Self.read(root, kAXWindowsAttribute) as? [AXUIElement], windows.indices.contains(raise) else { return }
            let wanted = windows[raise]
            log("probe", "raise \(raise): accepted \(AXUIElementPerformAction(wanted, kAXRaiseAction as CFString) == .success)")
            try? await Task.sleep(for: .milliseconds(400))
            let focused = Self.read(root, kAXFocusedWindowAttribute)
            log("probe", "after raise: wanted window has the keyboard \(focused != nil && CFEqual(focused, wanted)) | " + listed())
            return
        }
        guard !same, let main = Self.read(root, kAXMainWindowAttribute), CFGetTypeID(main) == AXUIElementGetTypeID() else { return }
        let window = main as! AXUIElement
        let ways: [(String, () -> Bool)] = [
            ("raise main", { AXUIElementPerformAction(window, kAXRaiseAction as CFString) == .success }),
            ("set main", { AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue) == .success }),
            ("set focused", { AXUIElementSetAttributeValue(window, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success }),
            ("set the app's focused window", { AXUIElementSetAttributeValue(root, kAXFocusedWindowAttribute as CFString, window) == .success }),
        ]
        for (name, way) in ways {
            log("probe", name + ": accepted \(way())")
            try? await Task.sleep(for: .milliseconds(300))
            if state("after " + name) { return }
        }
    }

    private func measure(_ apps: [String]) async {
        let desktop = Desktop(bobURL: URL(string: "http://localhost")!, allowedApps: [], allowAllApps: true)
        for app in apps where !NSRunningApplication.runningApplications(withBundleIdentifier: app).isEmpty {
            do { for line in try await desktop.readingTimes(app) { log("measure", app + ": " + line) } }
            catch { log("measure", app + ": " + error.localizedDescription) }
        }
    }

    // Record the panel, answer approval requests and stop on human takeover.
    private var acted: [String] = []
    private func tend(_ step: LiveStep) -> Bool {
        let state = (model.busy ? "busy" : "idle") + " | " + model.status
        if state != shown {
            shown = state
            log("panel", state)
            // The actions Bob takes in a window, in order: "Showmenu · the item", "Press · Delete".
            if model.status.contains(" · "), !model.status.hasPrefix("Checking ") { acted.append(model.status) }
        }
        // What stands in front, written down when it changes: a question of macOS comes to the front.
        let ahead = NSWorkspace.shared.frontmostApplication?.localizedName ?? "none"
        if ahead != front {
            front = ahead
            log("front", ahead)
        }
        // No request may raise a question of macOS. One that appears ends the test.
        ticks += 1
        if ticks % 10 == 0, let asker = Self.askers.first(where: { !asking.contains($0) && Self.hasWindow($0) }) {
            log("system-dialog", asker)
            model.kill()
            return true
        }
        if let asked = model.pending {
            var allowed = step.approve == true && ["readPage", "exportLinks", "readWindow"].contains(asked.kind)
            var why = ""
            if !allowed, step.approve == true, let marker = step.marker, asked.approvalFamily == "delete", asked.kind != "allow" {
                why = ownItem(marker, in: asked.target)
                // A command of the menu Bob opened on the test item a moment ago acts on that item.
                if why.isEmpty, asked.control?.hasPrefix("AXMenuItem") == true, let opened = acted.dropLast().last,
                   opened.hasPrefix("Showmenu · "), opened.contains(marker) { why = "the menu was opened on the test item" }
                allowed = !why.isEmpty
                if allowed { deletedAt = .now }
            }
            log("ask", asked.approvalQuestion + (allowed ? " → yes" : " → no") + (why.isEmpty ? "" : " [" + why + "]"))
            model.resolveApproval(allowed)
        }
        guard let reason = model.pauseReason else { return false }
        log("pause", reason)
        model.kill()
        return true
    }

    private func call(_ step: LiveStep, _ recording: URL) async {
        let file = try! AVAudioFile(forReading: recording)
        log("audio-duration", String(Double(file.length) / file.processingFormat.sampleRate))
        if model.conversation { model.kill() }
        voice.source = RecordedVoice(recording)
        voice.played = { [weak self] in self?.log("audio-start") }
        // Starting the clock before microphone setup gives a conservative bound on when speech ends.
        log("call-start")
        model.toggleConversation()
        let start = ContinuousClock.now
        // Everything can be done by the time the person stops, and then Bob is busy for a moment only.
        var worked = false
        let watching = model.$busy.sink { if $0 { worked = true } }
        defer { watching.cancel() }
        while Self.seconds(start, .now) < (step.limit ?? 90) {
            try? await Task.sleep(for: .milliseconds(50))
            if tend(step) { return }
            if worked && !model.busy {
                log("result", model.result)
                return
            }
            if !model.conversation { break }
        }
        log("timeout")
        model.kill()
    }

    private func type(_ step: LiveStep, _ text: String) async {
        log("say", text)
        model.typing = true
        model.draft = text
        model.send()
        let start = ContinuousClock.now
        while model.busy {
            try? await Task.sleep(for: .milliseconds(50))
            if tend(step) { break }
            if Self.seconds(start, .now) > (step.limit ?? 150) {
                log("timeout")
                model.kill()
                break
            }
        }
        _ = tend(step)
        log("result", model.result)
    }

    private func speak(_ step: LiveStep, _ phrases: [LiveStep.Heard]) async {
        model.typing = false
        model.conversation = true
        let start = ContinuousClock.now
        var next = 0, last = start, lastHeard = start
        while true {
            try? await Task.sleep(for: .milliseconds(50))
            let now = ContinuousClock.now
            model.trackTurn((level: 0, seconds: Self.seconds(last, now)))
            last = now
            while next < phrases.count, Self.seconds(start, now) >= phrases[next].at {
                if let target = phrases[next].whenChecking, !model.status.hasPrefix("Checking \(target) ·") { break }
                log("hear", phrases[next].words + (phrases[next].final ? " ⏎" : " …"))
                model.hear(phrases[next].words, final: phrases[next].final)
                next += 1
                lastHeard = now
            }
            if tend(step) { break }
            // The request ends after the pause Bob waits out, and then Bob works.
            if Self.seconds(lastHeard, now) > 5, !model.busy {
                if next == phrases.count { break }
                if phrases[next].whenChecking != nil && Self.seconds(start, now) >= phrases[next].at { log("no-interruption"); break }
            }
            if Self.seconds(start, now) > (step.limit ?? 180) {
                log("timeout")
                model.kill()
                break
            }
        }
        log("result", model.result)
    }
}

// No microphone: the words of a live test are typed, handed over the way the recognizer hands them over, or spoken in
// the recording of the step.
final class StepVoice: VoiceSource {
    let needsPermission = false
    var source: RecordedVoice?
    var played: @MainActor () -> Void = {}
    func start(feed: VoiceFeed, cancelEcho: Bool, sample: @escaping (Float, Double) -> Void, failed: @escaping (String) -> Void) {
        Task { @MainActor in played() }
        source?.start(feed: feed, cancelEcho: cancelEcho, sample: sample, failed: failed)
    }
    func stop() { source?.stop() }
}

extension BobMaster {
    // Arguments: node, helper script, Joint Bob's address, data folder, scenario file, output file.
    @MainActor static func liveTest(_ args: [String]) {
        let bridge = MasterBridge(node: args[0], script: args[1], dataDirectory: args[3])
        let scenario = URL(fileURLWithPath: args[4])
        let steps = try! JSONDecoder().decode([LiveStep].self, from: Data(contentsOf: scenario))
        let voice = StepVoice()
        let model = MasterModel(bridge: bridge, bobURL: URL(string: args[2])!, microphone: voice)
        let test = LiveTest(model: model, voice: voice, out: URL(fileURLWithPath: args[5]))
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            await test.run(steps, scenario: scenario)
            exit(0)
        }
        app.run()
    }
}
