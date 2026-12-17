import AppKit
import ApplicationServices

extension Desktop {
    private func pageAddress(_ area: AXUIElement) throws -> String? {
        let address = try attribute(area, kAXURLAttribute)
        return (address as? URL)?.absoluteString ?? address as? String
    }

    // Read one top-level document in tree order. Never inspect frames, field values or browser chrome.
    func pageText(_ app: AXUIElement, destination: URL) async throws -> [String]? {
        guard let focused = try attribute(app, kAXFocusedWindowAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let window = unsafeBitCast(focused, to: AXUIElement.self)
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        var stack = [window], document: AXUIElement?
        var lines = [String]()
        for index in 0..<800 {
            try Task.checkCancellation()
            guard let node = stack.popLast(), lines.count < 120, ContinuousClock.now < deadline else { break }
            if index.isMultiple(of: 12) { await Task.yield() }
            guard let role = try attribute(node, kAXRoleAttribute) as? String,
                  try attribute(node, "AXHidden") as? Bool != true else { continue }
            if role == "AXWebArea" {
                if document != nil { continue }
                guard try pageAddress(node) == destination.absoluteString,
                      try attribute(node, "AXLoaded") as? Bool != false else { return nil }
                document = node
                stack.removeAll()
            }
            if ["AXTextField", "AXTextArea", "AXComboBox", "AXSecureTextField", "AXSearchField"].contains(role) { continue }
            if document != nil && ["AXStaticText", "AXHeading", "AXLink"].contains(role) {
                let value = role == "AXStaticText" ? try attribute(node, kAXValueAttribute) as? String : nil
                let label = try value ?? attribute(node, kAXTitleAttribute) as? String ?? attribute(node, kAXDescriptionAttribute) as? String
                if let text = label?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
                   text.utf16.count <= 500, text != lines.last, !AppControl.sensitive([text]) {
                    lines.append(text)
                }
            }
            if let children = try attribute(node, kAXChildrenAttribute) as? [AXUIElement] {
                stack.append(contentsOf: children.prefix(800 - stack.count).reversed())
            }
        }
        guard let document, !lines.isEmpty, let current = try attribute(app, kAXFocusedWindowAttribute),
              CFEqual(current, window), try pageAddress(document) == destination.absoluteString else { return nil }
        return lines
    }

    func readPage(_ step: Step, config: MasterConfig?, bridge: MasterBridge,
                  approve: @MainActor (Step) async -> Bool) async throws -> String {
        guard let goal = step.goal, let url = URL(string: step.target), let host = url.host,
              let handler = NSWorkspace.shared.urlForApplication(toOpen: url),
              let id = step.browser?.bundleID ?? Bundle(url: handler)?.bundleIdentifier else {
            throw MasterError("Could not identify the requested browser.")
        }
        guard let planner = config?.planner, let key = config?.plannerKey else {
            throw MasterError("Choose a planning model in Settings → Bob Master to read page text.")
        }
        guard AXIsProcessTrusted() else { throw MasterError("Grant Bob Master Accessibility access to read page text.") }
        let consent = Step(kind: "readPage", target: host, control: planner, value: step.target, ifMissing: nil, goal: key)
        guard await approve(consent) else { throw CancellationError() }
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: id)
        guard running.count == 1, let browser = running.first else { throw MasterError("Open one instance of the requested browser.") }
        let app = AXUIElementCreateApplication(browser.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.15)
        for delay in [0, 200, 450, 800, 1200] {
            try await Task.sleep(for: .milliseconds(delay))
            if let lines = try await pageText(app, destination: url) {
                let response = try await bridge.request(.init(op: "readPage", text: goal, page: lines, plannerKey: key))
                guard let reply = response.reply else { throw MasterError("No page summary returned.") }
                return reply
            }
        }
        throw MasterError("Could not verify or read \(host). Keep the requested tab selected and check for redirects or sign-in.")
    }
}
