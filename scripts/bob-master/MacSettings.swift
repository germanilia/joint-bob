import AppKit
import ApplicationServices

// Work in System Settings. Bob reads and changes only the pages named here, and asks before the first change. The others have to do with passwords,
// privacy, users and the Apple Account, or can lock the person out of this Mac or let others in. Those are theirs (`theirPanes` in
// `src/bob-master/driver-questions.ts`).
enum MacSettings {
    static var app = "com.apple.systempreferences"
    static let general = "com.apple.systempreferences.GeneralSettings"
    static let open: Set<String> = [
        "com.apple.wifi-settings-extension", "com.apple.BluetoothSettings", "com.apple.NetworkExtensionSettingsUI.NESettingsUIExtension",
        "com.apple.Battery-Settings.extension", "com.apple.SystemProfiler.AboutExtension", "com.apple.settings.Storage",
        "com.apple.AirDrop-Handoff-Settings.extension", "com.apple.Localization-Settings.extension", "com.apple.Date-Time-Settings.extension",
        "com.apple.Time-Machine-Settings.extension", "com.apple.Accessibility-Settings.extension", "com.apple.Appearance-Settings.extension",
        "com.apple.ControlCenter-Settings.extension", "com.apple.Desktop-Settings.extension", "com.apple.Displays-Settings.extension",
        "com.apple.Siri-Settings.extension", "com.apple.Spotlight-Settings.extension", "com.apple.Wallpaper-Settings.extension",
        "com.apple.Notifications-Settings.extension", "com.apple.Sound-Settings.extension", "com.apple.Focus-Settings.extension",
        "com.apple.Keyboard-Settings.extension", "com.apple.Mouse-Settings.extension", "com.apple.Trackpad-Settings.extension",
        "com.apple.Print-Scan-Settings.extension",
    ]
    // The pages below General by the titles of their window. The list of pages calls all of them General.
    static let belowGeneral = [
        "About": "com.apple.SystemProfiler.AboutExtension", "Storage": "com.apple.settings.Storage",
        "AirDrop & Handoff": "com.apple.AirDrop-Handoff-Settings.extension", "AirDrop & Continuity": "com.apple.AirDrop-Handoff-Settings.extension",
        "Language & Region": "com.apple.Localization-Settings.extension", "Date & Time": "com.apple.Date-Time-Settings.extension",
        "Time Machine": "com.apple.Time-Machine-Settings.extension",
    ]
    // The page Bob opened last, whether it is a page below that one, when, and what the window was called then.
    static var asked: (page: String, below: Bool, at: Date, title: String?)?
}

extension Desktop {
    // The page the window shows, by the identifier it opens with. Its list of pages names the chosen one. After a search the entries of that list
    // name what was found, with more behind an “&”.
    func settingsPage(in window: AXUIElement) throws -> String? {
        func identifier(_ item: AXUIElement) throws -> String? {
            (try attribute(item, kAXIdentifierAttribute) as? String).flatMap { $0.hasPrefix("com.apple.") ? $0 : nil }
        }
        guard let list = try first("AXOutline", in: window), let row = (try attribute(list, kAXSelectedRowsAttribute) as? [AXUIElement])?.first,
              let page = try first(in: row, within: 12, where: { try identifier($0) != nil }).flatMap(identifier) else { return nil }
        guard page == MacSettings.general else { return page }
        return (try attribute(window, kAXTitleAttribute) as? String).flatMap { MacSettings.belowGeneral[$0] } ?? page
    }

    // Everything Bob reads or does in System Settings passes here. A box that hangs in its window belongs to the page behind it.
    func checkSettings(_ focused: AXUIElement) throws {
        var window = focused
        if try attribute(focused, kAXRoleAttribute) as? String != "AXWindow", let around = try attribute(focused, kAXWindowAttribute) ?? attribute(focused, kAXParentAttribute) {
            window = around as! AXUIElement
        }
        guard let page = try settingsPage(in: window), MacSettings.open.contains(page) else {
            throw MasterError("This part of System Settings is yours. Bob works on no page about passwords, privacy, users or your Apple Account.")
        }
    }

    // What the open window of System Settings is called.
    func settingsTitle() -> String? {
        guard let app = Self.running(MacSettings.app), let window = try? attribute(AXUIElementCreateApplication(app.processIdentifier), kAXFocusedWindowAttribute) else { return nil }
        return try? attribute(window as! AXUIElement, kAXTitleAttribute) as? String
    }

    // A page shows a moment after it was asked for. What is left of a search in the list of pages goes first: it hides which one is chosen.
    func settingsArrive(_ app: AXUIElement) async throws {
        let asked = MacSettings.asked.flatMap { $0.at.timeIntervalSinceNow > -15 ? $0 : nil }
        MacSettings.asked = nil
        for _ in 0..<60 {
            try Task.checkCancellation()
            if let window = try? attribute(app, kAXFocusedWindowAttribute), let page = try? settingsPage(in: window as! AXUIElement) {
                if page.contains("&") {
                    if let field = try? first("AXSearchField", in: window as! AXUIElement), let clear = try? attribute(field, "AXClearButton") {
                        AXUIElementPerformAction(clear as! AXUIElement, kAXPressAction as CFString)
                    }
                } else if asked == nil || page == asked!.page {
                    // The list names a page and the one below it alike. The title tells when that one shows, unless it was open before.
                    guard let asked, asked.below, settingsTitle() == asked.title, asked.at.timeIntervalSinceNow > -1.5 else { return }
                }
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw MasterError("System Settings did not show that page.")
    }

    // What stands beside the list of pages.
    func settingsContent(_ parts: [AXUIElement]) throws -> [AXUIElement] {
        let edge = try parts.firstIndex { try attribute($0, kAXRoleAttribute) as? String == "AXSplitter" }
        return edge.map { Array(parts[($0 + 1)...]) } ?? parts
    }

    private func first(_ role: String, in window: AXUIElement) throws -> AXUIElement? {
        try first(in: window, within: 60) { item in try [kAXRoleAttribute, kAXSubroleAttribute].contains { try attribute(item, $0) as? String == role } }
    }

    // The first part that fits, level by level.
    private func first(in root: AXUIElement, within most: Int, where fits: (AXUIElement) throws -> Bool) throws -> AXUIElement? {
        var queue = [root], index = 0
        while index < queue.count, index < most {
            if try fits(queue[index]) { return queue[index] }
            queue += try attribute(queue[index], kAXChildrenAttribute) as? [AXUIElement] ?? []
            index += 1
        }
        return nil
    }
}
