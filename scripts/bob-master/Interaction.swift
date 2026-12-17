import AppKit
import ApplicationServices

struct DesktopApp: Encodable {
    let id, name: String
    let active: Bool

    @MainActor static func available(_ allowed: [String]) -> [DesktopApp] {
        let workspace = NSWorkspace.shared
        let front = workspace.frontmostApplication?.bundleIdentifier
        return allowed.compactMap { id in
            guard let url = workspace.urlForApplication(withBundleIdentifier: id) else { return nil }
            let name = url.deletingPathExtension().lastPathComponent
            return DesktopApp(id: id, name: name, active: front == id)
        }
    }
}

struct AppControl: Encodable, Equatable {
    let role, label: String
    let actions: [String]
    let state: String?

    static let commands = ["press": "AXPress", "confirm": "AXConfirm", "showMenu": "AXShowMenu",
                           "increment": "AXIncrement", "decrement": "AXDecrement",
                           "scrollDown": "AXScrollDownByPage", "scrollUp": "AXScrollUpByPage"]

    static func sensitive(_ labels: [String]) -> Bool {
        labels.contains { $0.range(of: #"password|passcode|secret|api[_ -]?key|token|verification code|credit card|security code"#,
                                   options: [.regularExpression, .caseInsensitive]) != nil }
    }
}

struct Interaction: Encodable {
    struct Attempt: Encodable {
        let kind, label: String
        let changed: Bool
    }
    let target, goal, plannerKey: String
    let history: [MasterRequest.Message]
    let controls: [AppControl]
    let completed: [Attempt]
}

struct AppDecision: Decodable {
    let kind: String
    let index: Int?
    let value, reply: String?
}

private struct AppWindow {
    let window: AXUIElement
    var controls: [AppControl] = []
    var elements: [AXUIElement] = []
    var menu: AXUIElement?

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

    private func describe(_ item: AXUIElement, role: String) throws -> AppControl? {
        var labels = try [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXIdentifierAttribute]
            .compactMap { try attribute(item, $0) as? String }.filter { !$0.isEmpty }
        if role == "AXStaticText", let text = try attribute(item, kAXValueAttribute) as? String, !text.isEmpty {
            labels.insert(text, at: 0)
        }
        guard let label = labels.first, !AppControl.sensitive(labels) else { return nil }
        var actions: [String] = []
        var state: String?
        if try attribute(item, kAXEnabledAttribute) as? Bool != false {
            var names: CFArray?
            if AXUIElementCopyActionNames(item, &names) == .success, let names = names as? [String] {
                actions = AppControl.commands.keys.filter { names.contains(AppControl.commands[$0]!) }.sorted()
            }
            if ["AXTextField", "AXTextArea", "AXComboBox"].contains(role), writable(item, kAXValueAttribute) {
                actions.append("set")
            }
            if let selected = try attribute(item, kAXSelectedAttribute) as? Bool {
                state = selected ? "selected" : "unselected"
                if !selected, writable(item, kAXSelectedAttribute) { actions.append("select") }
            }
        } else { state = "disabled" }
        if ["AXCheckBox", "AXRadioButton", "AXSlider"].contains(role),
           let number = try attribute(item, kAXValueAttribute) as? NSNumber { state = number.stringValue }
        guard !actions.isEmpty || state != nil || role == "AXStaticText" || role == "AXWindow" else { return nil }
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

    private func observe(_ target: String, menu: AXUIElement? = nil) async throws -> AppWindow {
        let window = try window(for: target)
        var result = AppWindow(window: window, menu: nil)
        let clock = ContinuousClock(), deadline = clock.now.advanced(by: .seconds(2))
        try menus(in: &result, selected: menu)
        var queue = [window], index = 0
        while index < queue.count, index < 400, result.controls.count < 80 {
            try Task.checkCancellation()
            guard clock.now < deadline else { throw MasterError("The app took too long to expose its controls.") }
            let item = queue[index]
            index += 1
            if index.isMultiple(of: 8) { await Task.yield() }
            guard let role = try attribute(item, kAXRoleAttribute) as? String, role != "AXWebArea",
                  role != "AXSecureTextField", try attribute(item, kAXSubroleAttribute) as? String != "AXSecureTextField",
                  try attribute(item, "AXHidden") as? Bool != true else { continue }
            if let control = try describe(item, role: role) {
                result.controls.append(control)
                result.elements.append(item)
            }
            if queue.count < 400, let children = try attribute(item, kAXVisibleChildrenAttribute) as? [AXUIElement]
                ?? attribute(item, kAXChildrenAttribute) as? [AXUIElement] {
                queue.append(contentsOf: children.prefix(400 - queue.count))
            }
        }
        guard !result.controls.isEmpty else { throw MasterError("No readable native controls in this window.") }
        return result
    }

    private func perform(_ decision: AppDecision, on element: AXUIElement) throws {
        try Task.checkCancellation()
        switch decision.kind {
        case "set":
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

    private func apply(_ decision: AppDecision, in snapshot: AppWindow, goal: String, target: String,
                       approve: @MainActor (Step) async throws -> Bool) async throws -> (AppWindow, Interaction.Attempt) {
        guard let index = decision.index, snapshot.controls.indices.contains(index),
              snapshot.controls[index].actions.contains(decision.kind) else { throw MasterError("Invalid app action.") }
        let control = snapshot.controls[index], element = snapshot.elements[index]
        guard snapshot.match(control, element: element) else { throw MasterError("Multiple controls match \(control.label). Please narrow the request.") }
        if decision.kind == "inspectMenu" {
            let next = try await observe(target, menu: element)
            guard next.menu != nil, CFEqual(snapshot.window, next.window) else { throw MasterError("The app menu changed.") }
            return (next, .init(kind: decision.kind, label: control.label, changed: true))
        }
        let action = Step(kind: decision.kind, target: target, control: "\(control.role) · \(control.label)",
                          value: decision.value, ifMissing: nil, goal: goal)
        guard try await approve(action) else { throw CancellationError() }
        try Task.checkCancellation()
        let before = snapshot.menu != nil ? try await observe(target) : nil
        let current = try await observe(target, menu: snapshot.menu)
        guard CFEqual(snapshot.window, current.window), current.match(control, element: element) else {
            throw MasterError("The selected control changed. Stopped before acting.")
        }
        try perform(decision, on: element)
        let verified = ["select", "set"].contains(decision.kind)
        for delay in [80, 170, 350] {
            try await Task.sleep(for: .milliseconds(delay))
            let next = try await observe(target)
            let changed = verified || !CFEqual(current.window, next.window) || next.controls != (before ?? current).controls
            if changed || delay == 350 {
                return (next, .init(kind: decision.kind, label: control.label, changed: changed))
            }
        }
        throw MasterError("Could not verify this action.")
    }

    private func openForTask(_ id: String) async throws {
        guard allowedApps.contains(id), let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else {
            throw MasterError("Choose Bob → Allow an app first.")
        }
        try Self.checkApp(id, url: url)
        guard AXIsProcessTrusted() else { throw MasterError("Grant Bob Master Accessibility access in System Settings.") }
        try Task.checkCancellation()
        let app = try await NSWorkspace.shared.openApplication(at: url, configuration: .init())
        guard app.bundleIdentifier == id else { throw MasterError("The opened app did not match the request.") }
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.15)
        for _ in 0..<20 {
            try Task.checkCancellation()
            if try attribute(root, kAXFocusedWindowAttribute) != nil { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw MasterError("Open a window in \(id) and try again.")
    }

    func operate(_ task: Step, config: MasterConfig?, history: [MasterRequest.Message], bridge: MasterBridge,
                 approve: @MainActor (Step) async -> Bool, progress: (String) -> Void) async throws -> String {
        guard let goal = task.goal, let key = config?.plannerKey, let planner = config?.planner else {
            throw MasterError("Choose a planning model in Settings → Bob Master.")
        }
        let target = task.target
        guard allowedApps.contains(target) else { throw MasterError("Choose Bob → Allow an app first.") }
        let consent = Step(kind: "inspect", target: target, control: planner, value: nil, ifMissing: nil, goal: key)
        guard await approve(consent) else { throw CancellationError() }
        try await openForTask(target)
        var snapshot = try await observe(target)
        var completed: [Interaction.Attempt] = []
        while true {
            try Task.checkCancellation()
            progress("Checking \(target) · \(snapshot.controls.count) controls…")
            let interaction = Interaction(target: target, goal: goal, plannerKey: key, history: history,
                                          controls: snapshot.controls, completed: completed)
            let response = try await bridge.request(.init(op: "interact", interaction: interaction))
            try Task.checkCancellation()
            guard let decision = response.decision else { throw MasterError("No action returned.") }
            if decision.kind == "done", let reply = decision.reply { return reply }
            if decision.kind == "blocked", let reply = decision.reply { throw MasterError(reply) }
            guard completed.count < 8 else { throw MasterError("Stopped after eight actions.") }
            progress("\(decision.kind.capitalized) in \(target)…")
            let (next, attempt) = try await apply(decision, in: snapshot, goal: goal, target: target) { action in
                guard await approve(action) else { return false }
                let latest = try await bridge.request(.init(op: "config")).config
                guard latest?.allowedApps.contains(target) == true, latest?.plannerKey == key else {
                    throw MasterError("App access or planner changed. Stopped before acting.")
                }
                return true
            }
            completed.append(attempt)
            snapshot = next
        }
    }
}
