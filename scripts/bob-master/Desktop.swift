import AppKit
import ApplicationServices

struct Step: Codable {
    let kind, target: String
    let control, value, ifMissing: String?
    enum Browser: String, Codable {
        case safari, chrome, firefox, edge, brave

        var bundleID: String {
            switch self {
            case .safari: return "com.apple.Safari"
            case .chrome: return "com.google.Chrome"
            case .firefox: return "org.mozilla.firefox"
            case .edge: return "com.microsoft.edgemac"
            case .brave: return "com.brave.Browser"
            }
        }
    }
    var unread: Bool? = nil
    var browser: Browser? = nil

    var approvalQuestion: String {
        if kind == "shortcut" { return "Run Apple shortcut “\(target)”?" }
        if kind == "inbox" {
            return "Read senders and subjects across all \(target == "outlook" ? "Outlook" : "Apple Mail") inboxes?"
        }
        return "Allow this action in \(target)?"
    }

    var progress: String {
        if kind == "open" { return "Opening \(target)…" }
        if kind == "bob" { return "Opening Joint Bob…" }
        if kind == "shortcut" { return "Running shortcut “\(target)”…" }
        if kind == "inbox" { return "Checking \(target == "outlook" ? "Outlook" : "Apple Mail")…" }
        if kind == "browser" {
            if target == "default" { return "Opening \(browser?.rawValue.capitalized ?? "the browser")…" }
            let host = URL(string: target)?.host ?? target
            return browser.map { "Opening \(host) in \($0.rawValue.capitalized)…" } ?? "Opening \(host)…"
        }
        return "Running action in \(target)…"
    }
}

@MainActor struct Desktop {
    let bobURL: URL
    let allowedApps: [String]
    var readInbox = false

    func execute(_ step: Step, approve: @MainActor (Step) async -> Bool) async throws -> String {
        try Task.checkCancellation()
        switch step.kind {
        case "open":
            return try await open(step.target)
        case "browser":
            return try await openBrowser(step.target, browser: step.browser)
        case "shortcut":
            guard await approve(step) else { throw CancellationError() }
            return try await MacActions.shortcut(step.target)
        case "inbox":
            let id = step.target == "outlook" ? "com.microsoft.Outlook" : "com.apple.mail"
            if !readInbox {
                guard await approve(step) else { throw CancellationError() }
            }
            return try await MacActions.inbox(id, unread: step.unread == true)
        case "bob":
            guard ["home", "control-center", "new-conversation", "running-conversations", "bob-master-settings"].contains(step.target),
                  ["http", "https"].contains(bobURL.scheme ?? ""), bobURL.host != nil,
                  bobURL.user == nil, bobURL.password == nil else { throw MasterError("Choose a valid Joint Bob address.") }
            var address = URLComponents(url: bobURL, resolvingAgainstBaseURL: false)!
            if step.target != "home" { address.queryItems = [URLQueryItem(name: "action", value: step.target)] }
            guard let url = address.url, NSWorkspace.shared.open(url) else { throw MasterError("Could not open Joint Bob.") }
            return "Opened Joint Bob."
        case "press", "set", "expect":
            return try await accessibility(step, approve: approve)
        default:
            throw MasterError("Unknown desktop action.")
        }
    }

    static func matches(_ query: String, app: URL) -> Bool {
        let bundle = Bundle(url: app)
        let names = [app.deletingPathExtension().lastPathComponent,
                     bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String,
                     bundle?.object(forInfoDictionaryKey: "CFBundleName") as? String,
                     bundle?.bundleIdentifier].compactMap { $0 }
        return names.contains { $0.compare(query, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame }
    }

    private func openBrowser(_ target: String, browser: Step.Browser?) async throws -> String {
        let workspace = NSWorkspace.shared
        if target == "default" {
            let app: URL
            if let browser {
                app = try browserApplication(browser)
            } else {
                guard let address = URL(string: "https://example.com"), let handler = workspace.urlForApplication(toOpen: address) else {
                    throw MasterError("macOS has no default web browser.")
                }
                app = handler
            }
            let opened = try await workspace.openApplication(at: app, configuration: .init())
            try Task.checkCancellation()
            return "Opened \(opened.localizedName ?? "the browser")."
        }
        guard let url = URL(string: target), ["http", "https"].contains(url.scheme ?? ""),
              let host = url.host, url.user == nil, url.password == nil else {
            throw MasterError("Choose a valid web address.")
        }
        try Task.checkCancellation()
        if let browser {
            let app = try browserApplication(browser)
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.activates = true
            let opened = try await workspace.open([url], withApplicationAt: app, configuration: configuration)
            try Task.checkCancellation()
            guard opened.bundleIdentifier == browser.bundleID, !opened.isTerminated else {
                throw MasterError("Could not verify that \(browser.rawValue.capitalized) opened.")
            }
            return "Opened \(host) in \(browser.rawValue.capitalized)."
        }
        guard workspace.open(url) else { throw MasterError("Could not open \(host).") }
        return "Opened \(host)."
    }

    private func browserApplication(_ browser: Step.Browser) throws -> URL {
        guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundleID) else {
            throw MasterError("Could not find \(browser.rawValue.capitalized) on this Mac.")
        }
        return app
    }

    private func findApp(_ query: String) throws -> URL {
        let workspace = NSWorkspace.shared
        if let byID = workspace.urlForApplication(withBundleIdentifier: query) { return byID.resolvingSymlinksInPath() }
        let files = FileManager.default
        let directories = [files.homeDirectoryForCurrentUser.appendingPathComponent("Applications"),
                           URL(fileURLWithPath: "/Applications"), URL(fileURLWithPath: "/System/Applications"),
                           URL(fileURLWithPath: "/System/Library/CoreServices/Applications")]
        var matches = Set(workspace.runningApplications.compactMap(\.bundleURL)
            .filter { Self.matches(query, app: $0) }.map { $0.resolvingSymlinksInPath() })
        for directory in directories {
            guard let entries = files.enumerator(at: directory, includingPropertiesForKeys: nil,
                                                 options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { continue }
            for case let app as URL in entries where app.pathExtension.lowercased() == "app" {
                entries.skipDescendants()
                if Self.matches(query, app: app) { matches.insert(app.resolvingSymlinksInPath()) }
            }
        }
        guard !matches.isEmpty else { throw MasterError("Could not find an installed application named \(query).") }
        guard matches.count == 1, let match = matches.first else {
            throw MasterError("Several apps match \(query). Use its bundle identifier.")
        }
        return match
    }

    private func open(_ name: String) async throws -> String {
        let url = try findApp(name)
        try Task.checkCancellation()
        if NSWorkspace.shared.runningApplications.contains(where: { $0.bundleURL?.resolvingSymlinksInPath() == url }) {
            return "\(name) is already open."
        }
        let app = try await NSWorkspace.shared.openApplication(at: url, configuration: .init())
        try Task.checkCancellation()
        guard !app.isTerminated, app.bundleURL?.resolvingSymlinksInPath() == url else {
            throw MasterError("Could not verify that \(name) opened.")
        }
        return "Opened \(name)."
    }

    private func window(for bundleID: String) throws -> AXUIElement {
        guard allowedApps.contains(bundleID) else { throw MasterError("Allow \(bundleID) in Settings → Bob Master first.") }
        guard AXIsProcessTrusted() else { throw MasterError("Grant Bob Master Accessibility access in System Settings.") }
        let applications = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
        guard applications.count == 1, let application = applications.first else {
            throw MasterError("Open exactly one instance of \(bundleID) first.")
        }
        let bundle = application.bundleURL.flatMap { Bundle(url: $0) }
        let types = bundle?.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]] ?? []
        let schemes = types.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }
        guard !schemes.contains(where: { ["http", "https"].contains($0.lowercased()) }),
              !["com.apple.Safari", "com.google.Chrome", "org.mozilla.firefox", "com.apple.Terminal", "com.googlecode.iterm2", "com.apple.systempreferences"]
                .contains(where: { $0.caseInsensitiveCompare(bundleID) == .orderedSame }) else {
            throw MasterError("This app is outside Bob Master's desktop controls.")
        }
        let app = AXUIElementCreateApplication(application.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.15)
        guard let window = try attribute(app, kAXFocusedWindowAttribute), CFGetTypeID(window) == AXUIElementGetTypeID() else {
            throw MasterError("No focused window found in \(bundleID).")
        }
        return unsafeBitCast(window, to: AXUIElement.self)
    }

    private func attribute(_ element: AXUIElement, _ name: String) throws -> CFTypeRef? {
        var value: CFTypeRef?
        switch AXUIElementCopyAttributeValue(element, name as CFString, &value) {
        case .success: return value
        case .noValue, .attributeUnsupported: return nil
        default: throw MasterError("Could not verify the app’s accessibility state. No further action was taken.")
        }
    }

    private func controls(in window: AXUIElement, named names: [String]) throws -> [String: AXUIElement] {
        var pending = [window], visited: [AXUIElement] = []
        var matches: [String: AXUIElement] = [:]
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(1))
        while let element = pending.popLast() {
            try Task.checkCancellation()
            if visited.contains(where: { CFEqual($0, element) }) { continue }
            visited.append(element)
            guard visited.count <= 400, clock.now < deadline else {
                throw MasterError("Could not check every control in the active window.")
            }
            let role = try attribute(element, kAXRoleAttribute) as? String
            guard role != "AXWebArea" else { throw MasterError("Use Joint Bob's managed browser for website actions.") }
            let subrole = try attribute(element, kAXSubroleAttribute) as? String
            if subrole == "AXSecureTextField" || role == "AXSecureTextField" { continue }
            let labels = try [kAXTitleAttribute, kAXIdentifierAttribute, kAXDescriptionAttribute].compactMap { try attribute(element, $0) as? String }
            if labels.contains(where: { $0.localizedCaseInsensitiveContains("password") }) { continue }
            for name in names where labels.contains(name) {
                guard matches[name] == nil else { throw MasterError("More than one control is named \(name).") }
                matches[name] = element
            }
            if let children = try attribute(element, kAXChildrenAttribute) as? [AXUIElement] { pending.append(contentsOf: children) }
        }
        return matches
    }

    private func accessibility(_ step: Step, approve: @MainActor (Step) async -> Bool) async throws -> String {
        guard let control = step.control, !control.isEmpty else { throw MasterError("An exact control name is required.") }
        let window = try window(for: step.target)
        let names = Array(Set([control, step.ifMissing].compactMap { $0 }))
        let found = try controls(in: window, named: names)
        if let condition = step.ifMissing, found[condition] != nil { return "Skipped because \(condition) is already visible." }
        guard let element = found[control] else { throw MasterError("Could not find \(control) in the focused window.") }
        if step.kind == "expect" {
            if let expected = step.value, try attribute(element, kAXValueAttribute) as? String != expected {
                throw MasterError("\(control) did not contain the expected value.")
            }
            return "Verified \(control)."
        }
        guard await approve(step) else { throw CancellationError() }
        try Task.checkCancellation()
        let currentWindow = try self.window(for: step.target)
        guard CFEqual(window, currentWindow) else { throw MasterError("The target changed after approval. Ask again.") }
        let matches = try controls(in: currentWindow, named: names)
        if let condition = step.ifMissing, matches[condition] != nil { return "Skipped because \(condition) is already visible." }
        guard let current = matches[control], CFEqual(element, current) else {
            throw MasterError("The target changed after approval. Ask again.")
        }
        try Task.checkCancellation()
        if step.kind == "press" {
            guard AXUIElementPerformAction(current, kAXPressAction as CFString) == .success else { throw MasterError("Could not press \(control).") }
            return "Pressed \(control)."
        }
        guard let value = step.value, ["AXTextField", "AXTextArea", "AXComboBox"].contains(try attribute(current, kAXRoleAttribute) as? String ?? ""),
              AXUIElementSetAttributeValue(current, kAXValueAttribute as CFString, value as CFString) == .success else {
            throw MasterError("Could not set \(control).")
        }
        guard try attribute(current, kAXValueAttribute) as? String == value else { throw MasterError("Could not verify \(control).") }
        return "Verified \(control)."
    }
}
