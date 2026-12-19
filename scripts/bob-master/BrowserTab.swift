import AppKit
import ApplicationServices

// The tab Bob opens pages in. Bob takes a tab as its own when it steers that tab to an address or opens it, and from
// then on opens the next page there, whatever site the tab shows.
@MainActor final class OwnTab {
    // The button of the tab in its window's tab strip. It stays the same while the tab lives.
    var mark: AXUIElement?
    // The address Bob opened in a new tab and when, until Bob has seen that tab.
    var opened: (address: URL, at: Date)?

    // For this long after Bob opened a page in a new tab, the tab in front that shows its site is taken for that tab.
    // Later the person may have opened the site themselves, so only a tab that still shows the very address is.
    nonisolated static let recent: TimeInterval = 600

    nonisolated static func shows(_ shown: URL, opened: URL, age: TimeInterval) -> Bool {
        shown == opened || age <= recent && Desktop.sameHost(opened, shown)
    }
}

// The tab in front of a browser window, read and steered through Accessibility alone. It needs no macOS Automation
// access, so no system prompt can come up. Other tabs are never looked at here. Chrome, Edge and Brave name the page of
// the tab in front on their window. Safari does not, so a page of the person's would pass for a tab with no page, and
// Firefox is not read: in both a page opens the way it did before.
extension Desktop {
    // The browser a page opens in: the one the step names, else the one the person works in, else this Mac's own.
    private func tabBrowser(_ step: Step, for url: URL) -> (Step.Browser, NSRunningApplication)? {
        let workspace = NSWorkspace.shared
        let front = (workspace.menuBarOwningApplication ?? workspace.frontmostApplication)?.bundleIdentifier
        let usual = workspace.urlForApplication(toOpen: url).flatMap { Bundle(url: $0)?.bundleIdentifier }
        let known = { (id: String?) in Step.Browser.allCases.first { $0.bundleID == id } }
        guard let browser = step.browser ?? known(front) ?? known(usual), ![.firefox, .safari].contains(browser),
              permits(browser.bundleID) else { return nil }
        let running = workspace.runningApplications.filter { $0.bundleIdentifier == browser.bundleID && !$0.isTerminated }
        return running.count == 1 ? (browser, running[0]) : nil
    }

    // The window a browser has in front and the address of the page it shows.
    func frontTab(of app: NSRunningApplication) throws -> (window: AXUIElement, address: URL?)? {
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.15)
        guard let focused = try attribute(root, kAXFocusedWindowAttribute) ?? attribute(root, kAXMainWindowAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let window = unsafeBitCast(focused, to: AXUIElement.self)
        return (window, (try attribute(window, kAXDocumentAttribute) as? String).flatMap { URL(string: $0) })
    }

    // The field a browser shows its address in: the first text field of its toolbar. The page itself is not searched.
    private func addressField(in window: AXUIElement) throws -> AXUIElement? {
        var queue = [(window, false)], index = 0
        while index < queue.count, index < 400 {
            let (item, inToolbar) = queue[index]
            index += 1
            guard let role = try attribute(item, kAXRoleAttribute) as? String, role != "AXWebArea" else { continue }
            if inToolbar, role == "AXTextField" { return item }
            let children = try attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? []
            queue.append(contentsOf: children.prefix(400 - queue.count).map { ($0, inToolbar || role == "AXToolbar") })
        }
        return nil
    }

    // The button of the tab in front, in the window's tab strip. The page itself is not searched.
    private func tabButton(in window: AXUIElement) throws -> AXUIElement? {
        var queue = [window], index = 0
        while index < queue.count, index < 400 {
            let item = queue[index]
            index += 1
            guard let role = try attribute(item, kAXRoleAttribute) as? String, role != "AXWebArea" else { continue }
            if role == "AXRadioButton", try attribute(item, kAXSubroleAttribute) as? String == "AXTabButton",
               (try attribute(item, kAXValueAttribute) as? NSNumber)?.boolValue == true { return item }
            let children = try attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? []
            queue.append(contentsOf: children.prefix(400 - queue.count))
        }
        return nil
    }

    // A tab that shows no page yet. A tab whose address the browser does not give may show anything, so it is not one.
    nonisolated static func blankTab(_ address: URL?) -> Bool {
        guard let address, let scheme = address.scheme, !["http", "https", "file"].contains(scheme) else { return false }
        return address.absoluteString == "about:blank" || scheme == "favorites"
            || address.host == "newtab" || address.host?.hasPrefix("new-tab-page") == true
    }

    // The website a page belongs to: the host of a web address, and nothing for a file, a settings page or a host
    // written in a way a name is not.
    nonisolated static func site(_ address: URL) -> String? {
        guard ["http", "https"].contains(address.scheme ?? ""), let host = address.host,
              host.range(of: "^[A-Za-z0-9.-]{1,253}$", options: .regularExpression) != nil else { return nil }
        return host
    }

    nonisolated static func sameHost(_ a: URL, _ b: URL) -> Bool {
        let bare = { (url: URL) in url.host.map { $0.hasPrefix("www.") ? String($0.dropFirst(4)) : $0 } }
        return bare(a) != nil && bare(a) == bare(b)
    }

    // Puts the address into the browser's own address field and sends it with Return, as a person would. Says whether
    // the tab went somewhere. A tab that stays where it was gets its address back.
    private func go(_ app: NSRunningApplication, window: AXUIElement, from shown: URL?, to url: URL) async throws -> Bool {
        guard let field = try addressField(in: window) else { return false }
        let before = try attribute(field, kAXValueAttribute) as? String
        try await Self.activate(app)
        guard AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success,
              AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, url.absoluteString as CFString) == .success else { return false }
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.15)
        // From here the field holds the new address. A browser that is slow to answer is asked again, so that the
        // field gets its address back when the tab stays where it was.
        var ready = false
        for _ in 0..<12 where !ready {
            try await Task.sleep(for: .milliseconds(50))
            let focused = try? attribute(root, kAXFocusedUIElementAttribute)
            ready = focused.map { CFEqual($0, field) } == true
                && (try? attribute(field, kAXValueAttribute)) as? String == url.absoluteString
        }
        if ready, (try? sendInput("returnKey", window: window, element: field, visual: nil)) != nil {
            for _ in 0..<50 {
                try await Task.sleep(for: .milliseconds(100))
                let now = ((try? attribute(window, kAXDocumentAttribute)) as? String).flatMap { URL(string: $0) }
                if let now, now != shown, !Self.blankTab(now) { return true }
            }
        }
        if let before { _ = AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, before as CFString) }
        return false
    }

    // Uses the tab in front when it already shows this site, shows no page yet, or is the tab Bob opens pages in.
    // Gives the browser and whether the tab went to a new address, or nil when the page has to open in a tab of its own.
    // A browser too busy to say what its tab shows is not waited for.
    func useFrontTab(_ url: URL, step: Step) async throws -> (Step.Browser, went: Bool)? {
        do { return try await steerFrontTab(url, step: step) } catch is AppUnreadable { return nil }
    }

    private func steerFrontTab(_ url: URL, step: Step) async throws -> (Step.Browser, went: Bool)? {
        guard AXIsProcessTrusted(), let (browser, app) = tabBrowser(step, for: url), let tab = try frontTab(of: app) else { return nil }
        if tab.address == url {
            try await Self.activate(app)
            return (browser, false)
        }
        let here = tab.address.map { Self.sameHost($0, url) } == true
        let button = try tabButton(in: tab.window)
        // The tab Bob steered last, or the one that shows what Bob opened in a new tab.
        let mine = button.flatMap { now in ownTab.mark.map { CFEqual($0, now) } } == true
            || tab.address.flatMap { shown in
                ownTab.opened.map { OwnTab.shows(shown, opened: $0.address, age: Date().timeIntervalSince($0.at)) }
            } == true
        guard here || mine || Self.blankTab(tab.address) else { return nil }
        // "Open YouTube" is answered by the tab that already shows YouTube.
        if here, step.goal == nil, Self.sameSite(url, destination: url) {
            try await Self.activate(app)
            return (browser, false)
        }
        try await checkpoint()
        guard try await go(app, window: tab.window, from: tab.address, to: url) else { return nil }
        ownTab.mark = button
        ownTab.opened = nil
        return (browser, true)
    }
}
