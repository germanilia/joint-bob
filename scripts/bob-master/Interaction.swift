import AppKit
import ApplicationServices

struct DesktopApp: Encodable {
    let id, name: String
    let active: Bool
    let browser: Bool

    init(id: String, name: String, active: Bool) {
        self.id = id
        self.name = name
        self.active = active
        browser = Step.Browser.supports(id)
    }

    static func mentioned(_ name: String, in text: String) -> Bool {
        if text.localizedCaseInsensitiveContains(name) { return true }
        guard let short = name.split(separator: " ").last, short.count >= 3 else { return false }
        if text.localizedCaseInsensitiveContains(String(short)) { return true }
        // Keep a candidate for export when typing doubled a letter in the app name.
        let compact = text.replacingOccurrences(of: #"(?i)(\p{L})\1+"#, with: "$1", options: .regularExpression)
        guard compact != text else { return false }
        let alias = String(short).replacingOccurrences(of: #"(?i)(\p{L})\1+"#, with: "$1", options: .regularExpression)
        return compact.localizedCaseInsensitiveContains(alias)
    }

    private static func installedApps(in text: String) -> [URL] {
        var urls: [URL] = []
        let files = FileManager.default
        let roots = [files.homeDirectoryForCurrentUser.appendingPathComponent("Applications"),
                     URL(fileURLWithPath: "/Applications"), URL(fileURLWithPath: "/System/Applications"),
                     URL(fileURLWithPath: "/System/Library/CoreServices/Applications")]
        for root in roots {
            guard let entries = files.enumerator(at: root, includingPropertiesForKeys: nil,
                                                options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { continue }
            for case let url as URL in entries where url.pathExtension.lowercased() == "app" {
                entries.skipDescendants()
                if mentioned(url.deletingPathExtension().lastPathComponent, in: text) { urls.append(url) }
            }
        }
        return urls
    }

    // Filter locally. A model never needs an inventory of installed software. `named` is every installed app the
    // request names, also the ones Bob does not work inside: their names only.
    static func available(_ config: MasterConfig?, text: String, lastApp: String?) async -> (apps: [DesktopApp], named: [String]) {
        let workspace = NSWorkspace.shared
        // The app the person works in. While they type to Bob, Bob is frontmost and that app still owns the menu bar.
        let front = workspace.menuBarOwningApplication?.bundleIdentifier
        let all = config?.allowAllApps ?? true
        let mentioned = installedApps(in: text)
        var urls = (config?.allowedApps ?? []).compactMap { workspace.urlForApplication(withBundleIdentifier: $0) }
        if all {
            for browser in Step.Browser.allCases where text.localizedCaseInsensitiveContains(browser.rawValue) {
                if let app = workspace.urlForApplication(withBundleIdentifier: browser.bundleID) { urls.append(app) }
            }
            urls += workspace.runningApplications.filter { $0.activationPolicy == .regular }.compactMap(\.bundleURL)
            if let lastApp, let url = workspace.urlForApplication(withBundleIdentifier: lastApp) { urls.append(url) }
            urls += mentioned
        }
        var seen = Set<String>()
        let names = mentioned.map { $0.deletingPathExtension().lastPathComponent }.filter { $0.utf16.count <= 160 && seen.insert($0).inserted }
        return (matching(urls, text: text, front: front, lastApp: lastApp, all: all), Array(names.prefix(40)))
    }

    static func matching(_ urls: [URL], text: String, front: String?, lastApp: String?, all: Bool) -> [DesktopApp] {
        var seen = Set<String>(), result: [DesktopApp] = []
        for url in urls {
            let name = url.deletingPathExtension().lastPathComponent
            guard name.utf16.count <= 160, let id = Bundle(url: url)?.bundleIdentifier, id.utf16.count <= 150,
                  id.wholeMatch(of: #/[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/#) != nil,
                  !all || id == front || id == lastApp || mentioned(name, in: text),
                  seen.insert(id).inserted, (try? Desktop.checkApp(id, url: url)) != nil else { continue }
            result.append(.init(id: id, name: name, active: id == front))
            if result.count == 40 { break }
        }
        return result
    }
}

struct AppControl: Encodable, Equatable {
    let role, label: String
    let actions: [String]
    let state: String?

    static let unlabeledArea = "Unlabeled text area"

    static let commands = ["press": "AXPress", "confirm": "AXConfirm", "showMenu": "AXShowMenu",
                           "increment": "AXIncrement", "decrement": "AXDecrement",
                           "scrollDown": "AXScrollDownByPage", "scrollUp": "AXScrollUpByPage"]

    static func sensitive(_ labels: [String]) -> Bool {
        labels.contains { $0.range(of: #"password|passcode|secret|api[_ -]?key|token|verification code|credit card|security code"#,
                                   options: [.regularExpression, .caseInsensitive]) != nil }
    }
}

struct RouteAction: Codable, Equatable {
    let kind, role, label: String
    let state: String?

    func resolve(_ controls: [AppControl], value: String?) -> AppDecision? {
        let matches = controls.indices.filter { controls[$0].role == role && controls[$0].label == label }
        guard matches.count == 1, let index = matches.first, controls[index].state == state,
              controls[index].actions.contains(kind), kind != "set" || value != nil else { return nil }
        return AppDecision(kind: kind, index: index, value: kind == "set" ? value : nil, reply: nil)
    }
}

struct Interaction: Encodable {
    let visual: Bool
    let appName: String?
    struct Attempt: Encodable {
        let kind, label: String
        let changed: Bool
        var newLabel: String? = nil
        var verifiedInput: String? = nil
    }
    let target, goal, plannerKey: String
    let history: [MasterRequest.Message]
    let controls: [AppControl]
    let completed: [Attempt]
    let replayed: Bool
    let newVisibleText: [String]
}

struct AppDecision: Decodable {
    let kind: String
    let index: Int?
    let value, reply: String?
}

private enum ObservationError: LocalizedError {
    case stale
    var errorDescription: String? { "The target changed again. Stopped before acting." }
}

private struct AppWindow {
    let window: AXUIElement
    var controls: [AppControl] = []
    var elements: [AXUIElement] = []
    var menu: AXUIElement?
    var labels: [VisualLabel] = []
    var visualAllowed = true
    var excluded: [CGRect] = []

    func visualLabel(_ index: Int) -> VisualLabel? {
        let offset = index - (controls.count - labels.count)
        return labels.indices.contains(offset) ? labels[offset] : nil
    }

    func match(_ control: AppControl, element: AXUIElement) -> Bool {
        let indices = controls.indices.filter { controls[$0].role == control.role && controls[$0].label == control.label }
        guard indices.count == 1, let index = indices.first else { return false }
        return controls[index] == control && CFEqual(elements[index], element)
    }
}

extension Desktop {
    private func writable(_ item: AXUIElement, _ name: String) -> Bool {
        var flag = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(item, name as CFString, &flag) == .success && flag.boolValue
    }

    private func describe(_ item: AXUIElement, role: String, section: String? = nil) throws -> AppControl? {
        var labels = try [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXIdentifierAttribute]
            .compactMap { key -> String? in
                let metadata = role == "AXTextArea" && [kAXDescriptionAttribute, kAXIdentifierAttribute].contains(key)
                return try attribute(item, key, textAreaMetadata: metadata) as? String
            }.filter { !$0.isEmpty }
        if ["AXTextField", "AXTextArea", "AXComboBox"].contains(role),
           let title = try attribute(item, kAXTitleUIElementAttribute), CFGetTypeID(title) == AXUIElementGetTypeID() {
            let linked = unsafeBitCast(title, to: AXUIElement.self)
            // AppKit may expose a linked title cell as AXUnknown instead of AXStaticText.
            if let role = try attribute(linked, kAXRoleAttribute) as? String,
               ["AXStaticText", "AXUnknown"].contains(role), !writable(linked, kAXValueAttribute),
               try attribute(linked, kAXSubroleAttribute) as? String != "AXSecureTextField",
               let text = try attribute(linked, kAXValueAttribute) as? String, !text.isEmpty {
                labels.insert(text, at: 0)
            }
        }
        if role == "AXStaticText", let text = try attribute(item, kAXValueAttribute) as? String, !text.isEmpty {
            labels.insert(text, at: 0)
        }
        let unlabeled = role == "AXTextArea" && labels.isEmpty
        if unlabeled { labels.append(AppControl.unlabeledArea) }
        guard var label = labels.first, !AppControl.sensitive(labels) else { return nil }
        var actions: [String] = []
        var state: String?
        if try attribute(item, kAXEnabledAttribute) as? Bool != false {
            var names: CFArray?
            if AXUIElementCopyActionNames(item, &names) == .success, let names = names as? [String] {
                actions = AppControl.commands.keys.filter { names.contains(AppControl.commands[$0]!) }.sorted()
            }
            if ["AXTextField", "AXTextArea", "AXComboBox"].contains(role), writable(item, kAXValueAttribute) {
                if try !unlabeled || attribute(item, kAXValueAttribute) as? String == "" {
                    actions.append("set")
                }
            }
            if ["AXTextField", "AXTextArea", "AXComboBox", "AXList", "AXTable", "AXOutline"].contains(role),
               try attribute(item, kAXFocusedAttribute) as? Bool == true {
                actions += ["returnKey", "tabKey", "downKey", "upKey"]
            }
            if let selected = try attribute(item, kAXSelectedAttribute) as? Bool {
                state = selected ? "selected" : "unselected"
                if !selected, writable(item, kAXSelectedAttribute) { actions.append("select") }
            }
        } else { state = "disabled" }
        if ["AXCheckBox", "AXRadioButton", "AXSlider"].contains(role),
           let number = try attribute(item, kAXValueAttribute) as? NSNumber { state = number.stringValue }
        guard !actions.isEmpty || state != nil || role == "AXStaticText" || role == "AXWindow" else { return nil }
        if let section, !actions.isEmpty, section != label { label = "\(section) → \(label)" }
        if label.utf16.count > 320 {
            guard actions.isEmpty else { return nil }
            return AppControl(role: role, label: String(decoding: label.utf16.prefix(319), as: UTF16.self) + "…", actions: [], state: state)
        }
        return AppControl(role: role, label: label, actions: actions, state: state)
    }

    // Inspect a menu's children without opening a modal menu tracking loop.
    private func menus(in snapshot: inout AppWindow, selected: AXUIElement?) throws {
        var pid: pid_t = 0
        guard AXUIElementGetPid(snapshot.window, &pid) == .success else { throw MasterError("The window closed.") }
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, 0.15)
        guard let bar = try attribute(root, kAXMenuBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID() else { return }
        let menuBar = unsafeBitCast(bar, to: AXUIElement.self)
        guard let items = try attribute(menuBar, kAXChildrenAttribute) as? [AXUIElement] else { return }
        for item in items.dropFirst().prefix(16) {
            try Task.checkCancellation()
            guard let title = try attribute(item, kAXTitleAttribute) as? String, !title.isEmpty, title.utf16.count <= 100 else { continue }
            if let selected {
                guard CFEqual(item, selected) else { continue }
                snapshot.menu = selected
                guard let menu = (try attribute(item, kAXChildrenAttribute) as? [AXUIElement])?.first,
                      let entries = try attribute(menu, kAXChildrenAttribute) as? [AXUIElement] else { break }
                for entry in entries.prefix(60) {
                    try Task.checkCancellation()
                    guard let control = try describe(entry, role: "AXMenuItem"), control.actions.contains("press") else { continue }
                    let name = title + " → " + control.label
                    guard name.utf16.count <= 320 else { continue }
                    snapshot.controls.append(.init(role: "AXMenuItem", label: name, actions: ["press"], state: control.state))
                    snapshot.elements.append(entry)
                }
                break
            }
            snapshot.controls.append(.init(role: "AXMenuBarItem", label: title, actions: ["inspectMenu"], state: nil))
            snapshot.elements.append(item)
        }
        if selected != nil, snapshot.menu == nil { throw MasterError("The app menu changed.") }
    }

    private func sectionName(_ item: AXUIElement, role: String, parent: String?) throws -> String? {
        guard ["AXGroup", "AXSheet", "AXDialog", "AXPopover", "AXToolbar", "AXRow"].contains(role) else { return parent }
        for key in [kAXTitleAttribute, kAXDescriptionAttribute] {
            if let name = try attribute(item, key) as? String, !name.isEmpty,
               name.utf16.count <= 120, !AppControl.sensitive([name]) { return name }
        }
        return parent
    }

    private func observe(_ target: String, menu: AXUIElement? = nil, visual: Bool = false) async throws -> AppWindow {
        try await observeAfterSignIn { try await snapshot(target, menu: menu, visual: visual) }
    }

    private func snapshot(_ target: String, menu: AXUIElement?, visual: Bool) async throws -> AppWindow {
        let browser = Step.Browser.supports(target)
        if browser && visual { throw MasterError("Use a native browser menu or toolbar label. Page clicks and screenshots are disabled.") }
        let window = try window(for: target)
        var result = AppWindow(window: window, menu: nil)
        let clock = ContinuousClock(), deadline = clock.now.advanced(by: .seconds(2))
        try menus(in: &result, selected: menu)
        var queue: [(AXUIElement, String?)] = [(window, nil)], index = 0
        while index < queue.count, index < 400, visual || result.controls.count < 80 {
            try Task.checkCancellation()
            guard clock.now < deadline else { throw MasterError("The app took too long to expose its controls.") }
            let (item, section) = queue[index]
            index += 1
            if index.isMultiple(of: 8) { await Task.yield() }
            guard let role = try attribute(item, kAXRoleAttribute) as? String,
                  try attribute(item, "AXHidden") as? Bool != true else { continue }
            if role == "AXWebArea" {
                if visual { result.excluded.append(try bounds(item)) }
                continue
            }
            if role == "AXSecureTextField" { throw PasswordRequired(field: item) }
            if try attribute(item, kAXSubroleAttribute) as? String == "AXSecureTextField" {
                throw PasswordRequired(field: item)
            }
            if browser && ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXLink"].contains(role) { continue }
            if visual && ["AXTextField", "AXTextArea", "AXComboBox"].contains(role) {
                result.excluded.append(try bounds(item))
            }
            let nativeButton = ["AXButton", "AXPopUpButton", "AXMenuButton", "AXMenuItem", "AXCheckBox", "AXRadioButton"].contains(role)
            if result.controls.count < 80, (!browser || nativeButton), let control = try describe(item, role: role, section: section) {
                result.controls.append(control)
                result.elements.append(item)
            }
            if queue.count < 400, let children = try attribute(item, kAXVisibleChildrenAttribute) as? [AXUIElement]
                ?? attribute(item, kAXChildrenAttribute) as? [AXUIElement] {
                if children.count + queue.count >= 400 { result.visualAllowed = false }
                let name = try sectionName(item, role: role, parent: section)
                queue.append(contentsOf: children.prefix(400 - queue.count).map { ($0, name) })
            }
        }
        if visual { try await addVisualText(to: &result, target: target) }
        return result
    }

    private func addVisualText(to result: inout AppWindow, target: String) async throws {
        guard result.visualAllowed else { throw MasterError("Window scanning stopped at protected or uninspected content.") }
        let window = result.window, frame = try bounds(window)
        let labels = try await VisualLabel.read(pid: processID(window), frame: frame)
        try Task.checkCancellation()
        guard CFEqual(window, try self.window(for: target)), try bounds(window) == frame else {
            throw MasterError("The window moved during text recognition.")
        }
        let visible = labels.filter { item in !result.excluded.contains { $0.intersects(item.frame) } }
        for item in visible.prefix(40) {
            let unique = item.matches(labels)
            let known = result.controls.contains { $0.label == item.text && !$0.actions.isEmpty }
            result.controls.append(.init(role: "VisibleText", label: item.text, actions: unique && !known ? ["click"] : [], state: nil))
            result.elements.append(window)
            result.labels.append(item)
        }
    }

    private func perform(_ decision: AppDecision, on element: AXUIElement) throws {
        try Task.checkCancellation()
        switch decision.kind {
        case "set":
            if try attribute(element, kAXRoleAttribute) as? String == "AXTextArea", writable(element, kAXFocusedAttribute) {
                guard AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success else {
                    throw MasterError("Could not focus the text area.")
                }
            }
            guard let value = decision.value,
                  AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFString) == .success,
                  try attribute(element, kAXValueAttribute) as? String == value else {
                throw MasterError("Could not verify the text change.")
            }
        case "select":
            guard AXUIElementSetAttributeValue(element, kAXSelectedAttribute as CFString, kCFBooleanTrue) == .success,
                  try attribute(element, kAXSelectedAttribute) as? Bool == true else {
                throw MasterError("Could not verify the selection.")
            }
        default:
            guard let command = AppControl.commands[decision.kind],
                  AXUIElementPerformAction(element, command as CFString) == .success else {
                throw MasterError("The app did not confirm the action. Check its window before retrying.")
            }
        }
    }

    private func apply(_ decision: AppDecision, in snapshot: AppWindow, visual: Bool, goal: String, target: String,
                       approve: @MainActor (Step) async throws -> Bool) async throws -> (AppWindow, Interaction.Attempt) {
        guard let index = decision.index, snapshot.controls.indices.contains(index),
              snapshot.controls[index].actions.contains(decision.kind) else { throw MasterError("Invalid app action.") }
        let control = snapshot.controls[index], element = snapshot.elements[index]
        guard snapshot.match(control, element: element) else { throw MasterError("Multiple controls match \(control.label). Please narrow the request.") }
        if decision.kind == "inspectMenu" {
            let next = try await observe(target, menu: element, visual: visual)
            guard next.menu != nil, CFEqual(snapshot.window, next.window) else { throw MasterError("The app menu changed.") }
            return (next, .init(kind: decision.kind, label: control.label, changed: true))
        }
        let action = Step(kind: decision.kind, target: target, control: "\(control.role) · \(control.label)",
                          value: decision.value, ifMissing: nil, goal: goal)
        guard try await approve(action) else { throw CancellationError() }
        try Task.checkCancellation()
        let before = snapshot.menu != nil ? try await observe(target, visual: visual) : nil
        let current = try await observe(target, menu: snapshot.menu, visual: visual)
        guard CFEqual(snapshot.window, current.window), current.controls == snapshot.controls,
              current.match(control, element: element) else {
            throw ObservationError.stale
        }
        if control.label.hasSuffix(AppControl.unlabeledArea), decision.kind.hasSuffix("Key") {
            guard let text = try attribute(element, kAXValueAttribute) as? String, !text.isEmpty, goal.contains(text) else {
                throw MasterError("Review the draft before sending. The text does not match your request.")
            }
        }
        let label = snapshot.visualLabel(index)
        if decision.kind == "click", label?.matches(current.labels) != true {
            throw ObservationError.stale
        }
        if decision.kind == "click" || decision.kind.hasSuffix("Key") {
            try sendInput(decision.kind, window: current.window, element: element, visual: label)
        } else {
            try perform(decision, on: element)
        }
        let verified = ["select", "set"].contains(decision.kind)
        for delay in [80, 170, 350, 600, 900] {
            try await Task.sleep(for: .milliseconds(delay))
            let next = try await observe(target, visual: visual)
            let changed = verified || !CFEqual(current.window, next.window) || next.controls != (before ?? current).controls
            if changed || delay == 900 {
                var attempt = Interaction.Attempt(kind: decision.kind, label: control.label, changed: changed)
                if decision.kind == "set", let value = decision.value, goal.contains(value) {
                    attempt.verifiedInput = value
                }
                if decision.kind == "press", let i = next.elements.firstIndex(where: { CFEqual($0, element) }),
                   next.controls[i].label != control.label {
                    attempt.newLabel = next.controls[i].label
                }
                return (next, attempt)
            }
        }
        throw MasterError("Could not verify this action.")
    }

    func readWindow(_ target: String, approve: @MainActor (Step) async -> Bool) async throws -> String {
        guard !Step.Browser.supports(target) else { throw MasterError("Ask to read the requested page instead of scanning a browser window.") }
        guard permits(target) else { throw MasterError("Choose Bob → Allow an app first.") }
        let request = Step(kind: "readWindow", target: target, control: nil, value: nil, ifMissing: nil)
        guard await approve(request) else { throw CancellationError() }
        try Task.checkCancellation()
        try await openForTask(target)
        let snapshot = try await observe(target, visual: true)
        let lines = snapshot.labels.map(\.text)
        guard !lines.isEmpty else { throw MasterError("Could not read visible text in this window.") }
        return "Visible window text only\n" + String(lines.joined(separator: "\n").prefix(2000))
    }

    private func learn(_ task: Step, route: [RouteAction], inputs: Set<String>) -> Step {
        var learned = task
        learned.route = nil
        guard !route.isEmpty, inputs.count <= 1, !route.contains(where: {
            $0.role == "VisibleText" || $0.label.hasSuffix(AppControl.unlabeledArea)
        }) else { return learned }
        if let value = inputs.first {
            guard !value.isEmpty, task.goal?.contains(value) == true else { return learned }
            learned = Step(kind: task.kind, target: task.target, control: nil, value: value, ifMissing: nil, goal: task.goal)
        }
        learned.route = route
        return learned
    }

    func operate(_ task: Step, config: MasterConfig?, history: [MasterRequest.Message], bridge: MasterBridge,
                 approve: @MainActor (Step) async -> Bool, progress: (String) -> Void) async throws -> (String, Step) {
        guard let goal = task.goal, let key = config?.plannerKey, let planner = config?.planner else {
            throw MasterError("Choose a planning model in Settings → Bob Master.")
        }
        let target = task.target
        guard permits(target) else { throw MasterError("Choose Bob → Allow an app first.") }
        let models = [planner, config?.verifier].compactMap { $0 }.joined(separator: " + ")
        let consent = Step(kind: "inspect", target: target, control: models, value: nil, ifMissing: nil, goal: key)
        guard await approve(consent) else { throw CancellationError() }
        try Task.checkCancellation()
        try bridge.prepare()
        defer { if !Task.isCancelled { bridge.discardPrepared() } }
        try await openForTask(target)
        var snapshot = try await observe(target)
        let initialLabels = Set(snapshot.controls.map(\.label))
        var completed: [Interaction.Attempt] = [], route: [RouteAction] = []
        var inputs = Set<String>(), replay = task.route ?? []
        let appName = NSWorkspace.shared.urlForApplication(withBundleIdentifier: target)?.deletingPathExtension().lastPathComponent
        var visual = false, refreshed = false
        while true {
            if try await checkpoint() {
                snapshot = try await observe(target, visual: visual)
                replay.removeAll()
            }
            let decision: AppDecision
            if let action = replay.first?.resolve(snapshot.controls, value: task.value) {
                decision = action
                replay.removeFirst()
            } else if !visual && snapshot.controls.isEmpty {
                decision = .init(kind: "look", index: nil, value: nil, reply: nil)
            } else {
                replay.removeAll()
                progress("Checking \(target) · \(snapshot.controls.count) controls…")
                let interaction = Interaction(visual: visual, appName: appName, target: target, goal: goal, plannerKey: key, history: history,
                                              controls: snapshot.controls, completed: completed, replayed: route == task.route,
                                              newVisibleText: snapshot.controls.filter {
                                                  $0.role == "AXStaticText" && !initialLabels.contains($0.label)
                                              }.map(\.label))
                let response = try await bridge.request(.init(op: "interact", interaction: interaction))
                if try await checkpoint() {
                    snapshot = try await observe(target, visual: visual)
                    continue
                }
                guard let choice = response.decision else { throw MasterError("No action returned.") }
                decision = choice
            }
            if decision.kind == "done", let reply = decision.reply {
                return (reply, learn(task, route: route, inputs: inputs))
            }
            if decision.kind == "look" {
                if Step.Browser.supports(target) { throw MasterError("No matching native browser control. Try the browser’s menu name. Page clicks and screenshots are disabled.") }
                guard !visual else { throw MasterError("Already checked the window visually.") }
                let scan = Step(kind: "look", target: target, control: models, value: nil, ifMissing: nil, goal: key)
                guard await approve(scan) else { throw CancellationError() }
                try Task.checkCancellation()
                progress("Reading this window on your Mac…")
                try bridge.prepare()
                snapshot = try await observe(target, visual: true)
                guard !snapshot.controls.isEmpty else { throw MasterError("No readable window text.") }
                visual = true
                continue
            }
            if decision.kind == "blocked", let reply = decision.reply { throw MasterError(reply) }
            guard completed.count < 8, let index = decision.index, snapshot.controls.indices.contains(index) else {
                throw MasterError("Stopped before an invalid or excess action.")
            }
            let control = snapshot.controls[index]
            progress("\(decision.kind.capitalized) · \(control.label)")
            try bridge.prepare()
            let next: AppWindow, attempt: Interaction.Attempt
            do {
                (next, attempt) = try await apply(decision, in: snapshot, visual: visual, goal: goal, target: target) { action in
                    guard await approve(action) else { return false }
                    let latest = try await bridge.request(.init(op: "config")).config
                    guard latest?.permits(target) == true, latest?.plannerKey == key else {
                        throw MasterError("App access or planner changed. Stopped before acting.")
                    }
                    try bridge.prepare()
                    return true
                }
            } catch ObservationError.stale where !refreshed {
                refreshed = true
                replay.removeAll()
                progress("The window changed. Checking again…")
                snapshot = try await observe(target, visual: visual)
                continue
            }
            guard attempt.changed else { throw MasterError("No change after \(control.label). Check the app before retrying.") }
            route.append(.init(kind: decision.kind, role: control.role, label: control.label, state: control.state))
            if let value = decision.value { inputs.insert(value) }
            completed.append(attempt)
            snapshot = next
        }
    }
}

// What the person names themselves: a command from the app's own menus, or scrolling. No model takes part.
extension Desktop {
    struct MenuEntry {
        let path, title, action: String
        let shortcut: Bool
    }

    // A command has an action of its own or a keyboard shortcut. Entries that share one action under different
    // names, none of them with a shortcut, are a list of pages, documents or windows: Safari lists its history so.
    nonisolated static func commands(_ entries: [MenuEntry]) -> [String] {
        let lists = Dictionary(grouping: entries.filter { !$0.action.isEmpty }, by: \.action).filter { _, group in
            group.count > 1 && Set(group.map(\.title)).count > 1 && !group.contains(where: \.shortcut)
        }
        return Array(entries.filter { lists[$0.action] == nil }.map(\.path).prefix(400))
    }

    // The commands in an app's menu bar as paths, "File → New Tab". A menu inside a menu adds one more name.
    nonisolated static func menuTitles(pid: pid_t) -> [String] {
        let root = AXUIElementCreateApplication(pid)
        // Safari takes most of a second to list its menus the first time.
        AXUIElementSetMessagingTimeout(root, 1.5)
        let wanted = [kAXTitleAttribute, kAXChildrenAttribute, "AXIdentifier", "AXMenuItemCmdChar", "AXMenuItemCmdVirtualKey", "AXMenuItemCmdGlyph"]
        // One round trip per entry gives its title, the menu inside it if it has one, its action and its shortcut.
        func entries(_ menu: AXUIElement, under name: String?) -> [(entry: MenuEntry, inner: AXUIElement?)] {
            var children: CFTypeRef?
            guard AXUIElementCopyAttributeValue(menu, kAXChildrenAttribute as CFString, &children) == .success,
                  let items = children as? [AXUIElement] else { return [] }
            return items.compactMap { item in
                var values: CFArray?
                guard AXUIElementCopyMultipleAttributeValues(item, wanted as CFArray, [], &values) == .success,
                      let read = values as? [Any], read.count == wanted.count, let title = read[0] as? String,
                      !title.isEmpty, title.utf16.count <= 200 else { return nil }
                let shortcut = (read[3] as? String)?.isEmpty == false || read[4] is NSNumber || read[5] is NSNumber
                return (MenuEntry(path: name.map { $0 + " → " + title } ?? title, title: title, action: read[2] as? String ?? "", shortcut: shortcut),
                        (read[1] as? [AXUIElement])?.first)
            }
        }
        var bar: CFTypeRef?
        guard AXUIElementCopyAttributeValue(root, kAXMenuBarAttribute as CFString, &bar) == .success, let bar,
              CFGetTypeID(bar) == AXUIElementGetTypeID() else { return [] }
        var found: [MenuEntry] = [], inside: [(String, AXUIElement)] = []
        // The Apple menu comes first and belongs to the system.
        for (top, menu) in entries(bar as! AXUIElement, under: nil).dropFirst() {
            guard let menu else { continue }
            for (entry, inner) in entries(menu, under: top.title) {
                if let inner { inside.append((entry.path, inner)) } else { found.append(entry) }
            }
        }
        // Reading stops at 1,200 entries, so very long lists do not hold a request up.
        for (name, menu) in inside where found.count < 1_200 {
            found += entries(menu, under: name).filter { $0.inner == nil }.map(\.entry)
        }
        return commands(found)
    }

    // The command at a path, read at the moment of use: menus change with what is selected.
    private func menuEntry(_ path: String, pid: pid_t) throws -> AXUIElement? {
        let root = AXUIElementCreateApplication(pid)
        // A command that opens a dialog answers late.
        AXUIElementSetMessagingTimeout(root, 2)
        guard let bar = try attribute(root, kAXMenuBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID() else { return nil }
        var holder = bar as! AXUIElement
        let names = path.components(separatedBy: " → ")
        for (depth, name) in names.enumerated() {
            let named = try (attribute(holder, kAXChildrenAttribute) as? [AXUIElement] ?? []).filter {
                try attribute($0, kAXTitleAttribute) as? String == name
            }
            // A menu can list a command twice, once for each state of the Option key.
            guard let found = try named.first(where: { try attribute($0, kAXEnabledAttribute) as? Bool != false }) ?? named.first else { return nil }
            guard let inner = (try attribute(found, kAXChildrenAttribute) as? [AXUIElement])?.first else {
                return depth == names.count - 1 ? found : nil
            }
            holder = inner
        }
        return nil
    }

    func chooseMenu(_ step: Step, approve: @MainActor (Step) async -> Bool) async throws -> String {
        guard let path = step.control else { throw MasterError("Name the menu command.") }
        let app = try await front(step.target), name = app.localizedName ?? step.target, command = step.commandName
        func entry() throws -> AXUIElement {
            guard let entry = try menuEntry(path, pid: app.processIdentifier) else {
                throw MasterError("\(name) has no “\(command)” in its menus right now.")
            }
            guard try attribute(entry, kAXEnabledAttribute) as? Bool != false else {
                throw MasterError("“\(command)” is not available in \(name) right now.")
            }
            return entry
        }
        // An app that has just come forward enables its commands a moment later.
        for _ in 0..<8 where (try? entry()) == nil { try await Task.sleep(for: .milliseconds(100)) }
        _ = try entry()
        guard await approve(step) else { throw CancellationError() }
        try Task.checkCancellation()
        // The menus may have changed while Bob waited for an answer.
        switch AXUIElementPerformAction(try entry(), kAXPressAction as CFString) {
        case .success: return "Chose \(command) in \(name)."
        // A command that opens a dialog answers only when the dialog closes.
        case .cannotComplete: return "Chose \(command) in \(name). \(name) has not finished it yet."
        default: throw MasterError("\(name) did not accept “\(command)”.")
        }
    }

    // The part of a window the person works in, when it has a scroll bar Bob can move, or else the largest such part.
    private func scrollArea(_ window: AXUIElement, pid: pid_t) throws -> (area: AXUIElement, bar: AXUIElement)? {
        func scrolling(_ item: AXUIElement) throws -> AXUIElement? {
            guard try attribute(item, kAXRoleAttribute) as? String == "AXScrollArea",
                  let bar = try attribute(item, kAXVerticalScrollBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID(),
                  try attribute(bar as! AXUIElement, kAXEnabledAttribute) as? Bool == true else { return nil }
            return (bar as! AXUIElement)
        }
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, 0.3)
        var focused = try attribute(root, kAXFocusedUIElementAttribute)
        for _ in 0..<12 {
            guard let item = focused, CFGetTypeID(item) == AXUIElementGetTypeID() else { break }
            if let bar = try scrolling(item as! AXUIElement) { return (item as! AXUIElement, bar) }
            focused = try attribute(item as! AXUIElement, kAXParentAttribute)
        }
        var largest: (area: AXUIElement, bar: AXUIElement)?, size: CGFloat = 0
        var queue = [window], index = 0
        while index < queue.count, index < 300 {
            let item = queue[index]
            index += 1
            if let bar = try scrolling(item), let frame = try? bounds(item), frame.width * frame.height > size {
                largest = (item, bar)
                size = frame.width * frame.height
            }
            // A page in a browser has thousands of parts and no scroll bar Bob can move.
            if try attribute(item, kAXRoleAttribute) as? String != "AXWebArea",
               let children = try attribute(item, kAXChildrenAttribute) as? [AXUIElement] { queue += children.prefix(40) }
        }
        return largest
    }

    func scroll(_ step: Step) async throws -> String {
        let app = try await front(step.target), name = app.localizedName ?? step.target
        let way = step.value ?? "down", pages = Double(step.limit ?? 1)
        let window = try self.window(for: step.target)
        guard let (area, bar) = try scrollArea(window, pid: app.processIdentifier) else {
            return try await scrollWithKeys(way, pages: Int(pages), in: app)
        }
        // The bar runs from 0 at the top to 1 at the bottom, over what the area cannot show at once.
        guard let content = (try attribute(area, kAXChildrenAttribute) as? [AXUIElement])?.first,
              let before = (try attribute(bar, kAXValueAttribute) as? NSNumber)?.doubleValue else {
            throw MasterError("Could not read how far \(name) is scrolled.")
        }
        let visible = try bounds(area).height, hidden = try bounds(content).height - visible
        let page = hidden > 1 ? 0.9 * visible / hidden : 1
        let target = way == "top" ? 0 : way == "bottom" ? 1 : min(1, max(0, before + (way == "up" ? -1 : 1) * page * pages))
        let end = target > before || way == "bottom" || way == "down" ? "bottom" : "top"
        guard abs(target - before) > 0.0005 else { return "\(name) is already at the \(end)." }
        guard AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, NSNumber(value: target)) == .success else {
            throw MasterError("\(name) did not scroll.")
        }
        return way == "top" || way == "bottom" ? "Scrolled to the \(way) in \(name)." : "Scrolled \(way) in \(name)."
    }

    // A page in a browser has no scroll bar Bob can move. It scrolls with the keys every app scrolls with.
    private func scrollWithKeys(_ way: String, pages: Int, in app: NSRunningApplication) async throws -> String {
        let name = app.localizedName ?? "the app"
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else {
            throw MasterError("Bring \(name) forward and ask again.")
        }
        let keys: [String: (code: CGKeyCode, name: String)] = ["down": (121, "Page Down"), "up": (116, "Page Up"), "top": (115, "Home"), "bottom": (119, "End")]
        guard let key = keys[way] else { throw MasterError("Unknown direction.") }
        let presses = way == "down" || way == "up" ? pages : 1
        for press in 0..<presses {
            try Task.checkCancellation()
            if press > 0 { try await Task.sleep(for: .milliseconds(120)) }
            for down in [true, false] {
                guard let event = CGEvent(keyboardEventSource: nil, virtualKey: key.code, keyDown: down) else {
                    throw MasterError("Could not create the key press.")
                }
                event.flags = []
                event.postToPid(app.processIdentifier)
            }
        }
        // Bob cannot see whether a page moved, so it says what it pressed.
        return "Pressed \(key.name)\(presses > 1 ? " \(presses) times" : "") in \(name)."
    }
}
