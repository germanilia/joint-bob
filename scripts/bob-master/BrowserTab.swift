import AppKit
import ApplicationServices

// The tab Bob opens pages in. Bob takes a tab as its own when it steers that tab to an address or opens it, and from
// then on opens the next page there, whatever site the tab shows.
@MainActor final class OwnTab {
    // The button of the tab in its window's tab strip, or the window where it shows no tab strip. It stays the same
    // while the tab lives.
    var mark: AXUIElement?
    // The address Bob opened in a new tab and when, until Bob has seen that tab.
    var opened: (address: URL, at: Date)?
    // The address Bob last put into its tab, and the browser that tab is in.
    var address: URL?
    var browser: Step.Browser?

    // For this long after Bob opened a page in a new tab, the tab in front that shows its site is taken for that tab.
    // Later the person may have opened the site themselves, so only a tab that still shows the very address is.
    nonisolated static let recent: TimeInterval = 600

    nonisolated static func shows(_ shown: URL, opened: URL, age: TimeInterval) -> Bool {
        shown == opened || age <= recent && Desktop.sameHost(opened, shown)
    }
}

// A browser lets the links and buttons of a page be pressed only once something asks it to serve assistive software, and
// a large page then takes a while to be ready. Bob leaves that on for two minutes after work in a page, so that what the
// person asks next starts at once. Where something else had asked, such as VoiceOver, Bob changes nothing.
// While it is on, the browser moves its windows in steps, so Bob ends it before it places one.
@MainActor final class PageAccess {
    private var asked = Set<pid_t>(), endings: [pid_t: Task<Void, Never>] = [:]
    private static let kept = Duration.seconds(120)

    init() {
        NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.asked.forEach { self?.withdraw($0) } }
        }
    }

    // Work in a page of this browser begins.
    func begin(_ browser: pid_t) { endings.removeValue(forKey: browser)?.cancel() }

    // Asks a browser that serves none yet, and says whether it did.
    func ask(_ browser: pid_t) -> Bool {
        let root = AXUIElementCreateApplication(browser)
        var on: CFTypeRef?
        if AXUIElementCopyAttributeValue(root, Self.name, &on) == .success, on as? Bool == true { return false }
        _ = AXUIElementSetAttributeValue(root, Self.name, kCFBooleanTrue)
        asked.insert(browser)
        return true
    }

    func end(_ browser: pid_t) {
        guard asked.contains(browser) else { return }
        begin(browser)
        endings[browser] = Task {
            try? await Task.sleep(for: Self.kept)
            if !Task.isCancelled { withdraw(browser) }
        }
    }

    private static let name = "AXEnhancedUserInterface" as CFString
    func withdraw(_ browser: pid_t) {
        begin(browser)
        if asked.remove(browser) != nil { _ = AXUIElementSetAttributeValue(AXUIElementCreateApplication(browser), Self.name, kCFBooleanFalse) }
    }
}

// The tab in front of a browser window, read and steered through Accessibility alone. It needs no macOS Automation
// access, so no system prompt can come up. Other tabs are never looked at here. Chrome, Edge and Brave name the page of
// the tab in front on their window, Safari on the page's own part. Firefox is not read: there a page opens the way it
// did before.
extension Desktop {
    // The browser a page opens in: the one the step names, else the one the person works in, else the one Bob's own
    // tab is in, else this Mac's own.
    private func tabBrowser(_ step: Step, for url: URL) -> (Step.Browser, NSRunningApplication)? {
        let workspace = NSWorkspace.shared
        let front = (workspace.menuBarOwningApplication ?? workspace.frontmostApplication)?.bundleIdentifier
        let usual = workspace.urlForApplication(toOpen: url).flatMap { Bundle(url: $0)?.bundleIdentifier }
        let known = { (id: String?) in Step.Browser.allCases.first { $0.bundleID == id } }
        guard let browser = step.browser ?? known(front) ?? ownTab.browser ?? known(usual), browser != .firefox,
              permits(browser.bundleID) else { return nil }
        return Self.running(browser.bundleID).map { (browser, $0) }
    }

    // The window a browser has in front and the address of the page it shows.
    func frontTab(of app: NSRunningApplication) throws -> (window: AXUIElement, address: URL?)? {
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.15)
        guard let focused = try attribute(root, kAXFocusedWindowAttribute) ?? attribute(root, kAXMainWindowAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let window = unsafeBitCast(focused, to: AXUIElement.self)
        return (window, try shownAddress(in: window, safari: app.bundleIdentifier == Step.Browser.safari.bundleID))
    }

    // The address of the page a window shows. Safari names it on the page's own part. Its start page has no such part
    // and an empty address field, and is told here by the name Safari itself has for that page.
    private func shownAddress(in window: AXUIElement, safari: Bool) throws -> URL? {
        guard safari else { return (try attribute(window, kAXDocumentAttribute) as? String).flatMap { URL(string: $0) } }
        var field: AXUIElement?
        var queue = [(window, false)], index = 0
        while index < queue.count, index < 400 {
            let (item, inToolbar) = queue[index]
            index += 1
            let role = try attribute(item, kAXRoleAttribute) as? String
            if role == "AXWebArea" {
                let address = try attribute(item, kAXURLAttribute)
                return address as? URL ?? (address as? String).flatMap { URL(string: $0) }
            }
            if inToolbar, role == "AXTextField", field == nil { field = item }
            let children = try attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? []
            queue.append(contentsOf: children.prefix(400 - queue.count).map { ($0, inToolbar || role == "AXToolbar") })
        }
        guard let field, (try attribute(field, kAXValueAttribute) as? String)?.isEmpty == true else { return nil }
        return URL(string: "favorites://")
    }

    // The field a browser shows its address in: the first text field of its toolbar. The page itself is not searched,
    // and a page that gives no answer does not hide the browser's own field.
    private func addressField(in window: AXUIElement) throws -> AXUIElement? {
        var queue = [(window, false)], index = 0
        while index < queue.count, index < 400 {
            let (item, inToolbar) = queue[index]
            index += 1
            guard let role = (try? attribute(item, kAXRoleAttribute)) as? String, role != "AXWebArea" else { continue }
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
        let safari = app.bundleIdentifier == Step.Browser.safari.bundleID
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
                if let now = try? shownAddress(in: window, safari: safari), now != shown, !Self.blankTab(now) { return true }
            }
        }
        if let before { _ = AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, before as CFString) }
        return false
    }

    // Opens a tab in one copy of a browser with the browser's own keys, which also give a browser without a window one,
    // and takes it to an address. Says whether the tab went there.
    func openTab(_ url: URL, in app: NSRunningApplication) async throws -> Bool {
        guard AXIsProcessTrusted() else { return false }
        try await Self.activate(app)
        _ = try await pressKeys("cmd+t", in: app)
        for _ in 0..<20 {
            try await Task.sleep(for: .milliseconds(100))
            guard let tab = try? frontTab(of: app), Self.blankTab(tab.address) else { continue }
            return try await go(app, window: tab.window, from: tab.address, to: url)
        }
        return false
    }

    // A tab that has been open for long can show a page that gives no answer any more: nothing can be read or pressed
    // there. Says whether the page of the tab a browser has in front answers. One that has just come forward gets a
    // moment.
    func pageAnswers(in app: NSRunningApplication) async throws -> Bool {
        for wait in [0, 300, 600, 900] {
            try await Task.sleep(for: .milliseconds(wait))
            do {
                _ = try frontTab(of: app)
                return true
            } catch is AppUnreadable {}
        }
        return false
    }

    // Loads an address again in the tab a browser has in front, and says whether its page answers after that. A
    // browser that gives no answer itself counts as a tab that stays silent.
    func reload(_ url: URL, in app: NSRunningApplication) async throws -> Bool {
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.15)
        do {
            guard let focused = try attribute(root, kAXFocusedWindowAttribute), CFGetTypeID(focused) == AXUIElementGetTypeID() else { return false }
            try await checkpoint()
            guard try await go(app, window: unsafeBitCast(focused, to: AXUIElement.self), from: nil, to: url) else { return false }
        } catch is AppUnreadable { return false }
        return try await pageAnswers(in: app)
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
        // Safari shows no tab strip for a window with one tab. That window then stands for its tab.
        let button = try tabButton(in: tab.window) ?? tab.window
        // The tab Bob steered last, or the one that shows what Bob opened in a new tab.
        let mine = ownTab.mark.map { CFEqual($0, button) } == true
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
        ownTab.address = url
        ownTab.browser = browser
        return (browser, true)
    }
}
