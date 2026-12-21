import AppKit
import ApplicationServices
import Carbon.HIToolbox

struct DesktopApp: Encodable {
    let id, name: String
    let active: Bool
    let browser: Bool

    // An app of the built-in flows that this Mac has.
    struct Known: Encodable { let id, name: String }

    // The apps the built-in flows know that are installed here, so a flow can find its app by any name people use.
    static func known(_ config: MasterConfig?) -> [Known] {
        (config?.flowApps ?? []).compactMap { id in
            guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id), (try? Desktop.checkApp(id, url: url)) != nil else { return nil }
            return Known(id: id, name: url.deletingPathExtension().lastPathComponent)
        }
    }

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
    // request names, also the ones Bob does not work inside: their names only. `open` is the apps that are open and
    // that Bob can work inside, for the planning model: "put it in an email" names no app.
    static func available(_ config: MasterConfig?, text: String, lastApp: String?) async -> (apps: [DesktopApp], named: [String], open: [DesktopApp]) {
        let workspace = NSWorkspace.shared
        // The app the person works in. While they type to Bob, Bob is frontmost and that app still owns the menu bar.
        let front = workspace.menuBarOwningApplication?.bundleIdentifier
        let all = config?.allowAllApps ?? true
        let mentioned = installedApps(in: text)
        let running = workspace.runningApplications.filter { $0.activationPolicy == .regular }.compactMap(\.bundleURL)
        var urls = (config?.allowedApps ?? []).compactMap { workspace.urlForApplication(withBundleIdentifier: $0) }
        if all {
            for browser in Step.Browser.allCases where text.localizedCaseInsensitiveContains(browser.rawValue) {
                if let app = workspace.urlForApplication(withBundleIdentifier: browser.bundleID) { urls.append(app) }
            }
            urls += running
            if let lastApp, let url = workspace.urlForApplication(withBundleIdentifier: lastApp) { urls.append(url) }
            urls += mentioned
        }
        var seen = Set<String>()
        let names = mentioned.map { $0.deletingPathExtension().lastPathComponent }.filter { $0.utf16.count <= 160 && seen.insert($0).inserted }
        let apps = matching(urls, text: text, front: front, lastApp: lastApp, all: all)
        // Every open app Bob can work inside, without the ones already listed and without browsers.
        let open = all ? matching(running, text: text, front: front, lastApp: lastApp, all: false)
            .filter { app in !app.browser && !apps.contains { $0.id == app.id } } : []
        return (apps, Array(names.prefix(40)), open)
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

    // Native controls may advertise a search field only by its subrole, even under AXStaticText.
    static func effectiveRole(_ role: String, subrole: String?) -> String {
        if role == "AXSecureTextField" || subrole == "AXSecureTextField" { return "AXSecureTextField" }
        return subrole == "AXSearchField" ? "AXSearchField" : role
    }

    static let fields = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]
    static let unlabeledArea = "Unlabeled text area"
    // The most controls of one window that go to the planner.
    static let most = 160
    // A browser's own buttons and tabs take at most this many places. The page it shows gets the rest.
    static let browserOwn = 40
    // The controls at the top of a page stay listed wherever the page is scrolled to: a site keeps its search there.
    static let pageTop = 15
    // The most actions in one piece of work: in an app's window, and in a web page, where a form takes many.
    static let mostActions = 8, mostPageActions = 30
    static let moreBelow = "More of this page, further down", moreAbove = "More of this page, further up"
    // How another window of the app is listed, before its title.
    static let otherWindow = "Another window → "

    static let commands = ["press": "AXPress", "confirm": "AXConfirm", "showMenu": "AXShowMenu",
                           "increment": "AXIncrement", "decrement": "AXDecrement",
                           "scrollDown": "AXScrollDownByPage", "scrollUp": "AXScrollUpByPage"]

    // Dates are written and read the same way on every Mac, whatever calendar and language it is set to.
    static var dates: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar
    }

    // What a date or time area holds, written the way Bob takes it back: "2026-12-26 Saturday", "07:00", or both.
    // `parts` is what the area shows, as AppKit counts it: 0x0C the hour and minute, 0xE0 the year, month and day.
    static func shown(_ date: Date, parts: Int?, calendar: Calendar = dates) -> String {
        let day = parts.map { $0 & 0xE0 != 0 } ?? true, time = parts.map { $0 & 0x0E != 0 } ?? true
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.calendar = calendar
        format.timeZone = calendar.timeZone
        format.dateFormat = [day || !time ? "yyyy-MM-dd EEEE" : nil, time || !day ? "HH:mm" : nil].compactMap { $0 }.joined(separator: " ")
        return format.string(from: date)
    }

    // The date a text names for a date or time area: "2026-12-26", "14:30", or both, with or without the weekday the
    // area shows. The parts the text leaves out stay as they are in `held`. nil for any other text, and for a day or
    // a time that does not exist.
    static func date(from text: String, keeping held: Date, calendar: Calendar = dates) -> Date? {
        guard let match = text.wholeMatch(of: #/(?:(\d{4})-(\d{1,2})-(\d{1,2})(?: [A-Za-z]+day)?)?[ T]?(?:(\d{1,2}):(\d{2}))?/#),
              match.1 != nil || match.4 != nil else { return nil }
        var parts = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: held)
        if let year = match.1, let month = match.2, let day = match.3 { (parts.year, parts.month, parts.day) = (Int(year), Int(month), Int(day)) }
        if let hour = match.4, let minute = match.5 { (parts.hour, parts.minute) = (Int(hour), Int(minute)) }
        guard let date = calendar.date(from: parts) else { return nil }
        let made = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        return [made.year == parts.year, made.month == parts.month, made.day == parts.day, made.hour == parts.hour, made.minute == parts.minute]
            .allSatisfy { $0 } ? date : nil
    }

    static func sensitive(_ labels: [String]) -> Bool {
        labels.contains { $0.range(of: #"password|passcode|secret|api[_ -]?key|token|verification code|credit card|card number|security code|\bcvv\b|\bcvc\b"#,
                                   options: [.regularExpression, .caseInsensitive]) != nil }
    }
}

struct RouteAction: Codable, Equatable {
    let kind, role, label: String
    let state: String?
    // The planner's mark for the action, kept so that a replay asks the person again where the planner asked.
    var irreversible: Bool? = nil
    // The text a "set" or an "add" typed, where the task types more than the one text in its `value`.
    var value: String? = nil
    // The control is named after words of the request, which `label` holds: an event, a row, an option of a field.
    var named: Bool? = nil

    static let typing = ["set", "add"]

    func resolve(_ controls: [AppControl], value: String?) -> AppDecision? {
        // A route kept before the mark existed may hold a press that cannot be taken back. The planner decides it anew.
        guard irreversible != nil || !["press", "confirm", "returnKey"].contains(kind) else { return nil }
        // A control named after words of the request is the one control of its role whose name holds them.
        let matches = controls.indices.filter {
            controls[$0].role == role && (named == true ? Self.holds(controls[$0].label, words: label) : controls[$0].label == label)
        }
        let text = Self.typing.contains(kind) ? self.value ?? value : nil
        guard matches.count == 1, let index = matches.first, controls[index].state == state,
              controls[index].actions.contains(kind), !Self.typing.contains(kind) || text != nil else { return nil }
        return AppDecision(kind: kind, index: index, value: text, reply: nil, irreversible: irreversible)
    }

    // Whether a name holds words as whole words, whatever their case: "Al" is not in "All Files".
    static func holds(_ name: String, words: String) -> Bool {
        let inWord = { (character: Character?) in character.map { $0.isLetter || $0.isNumber } == true }
        var rest = name[...]
        while let found = rest.range(of: words, options: .caseInsensitive) {
            let before = found.lowerBound == name.startIndex ? nil : name[name.index(before: found.lowerBound)]
            if !inWord(before), !inWord(found.upperBound == name.endIndex ? nil : name[found.upperBound]) { return true }
            rest = name[name.index(after: found.lowerBound)...]
        }
        return false
    }
}

struct Interaction: Encodable {
    let visual: Bool
    // Jev may look at a picture of this window, so the model may ask for a control by a description of it.
    let sight: Bool?
    let appName: String?
    struct Attempt: Encodable {
        let kind, label: String
        let changed: Bool
        var newLabel: String? = nil
        var closedWindow: String? = nil
        var verifiedInput: String? = nil
        var appeared: [String]? = nil

        // The next screen may hide the result of an earlier action. Keep a few new labels and states for
        // this interaction only, using the same controls the planner can already see.
        mutating func recordChanges(from before: [AppControl], to after: [AppControl]) {
            let earlier = Set(before.map { [$0.role, $0.label, $0.state] })
            let changes = after.lazy.filter { !earlier.contains([$0.role, $0.label, $0.state]) }
                .prefix(4).map { control in
                    let text = control.label + (control.state.map { " (\($0))" } ?? "")
                    return String(decoding: text.utf16.prefix(120), as: UTF16.self)
                }
            if !changes.isEmpty { appeared = Array(changes) }
        }

        // What the planner is told about a text that was put into a field: all of it when it is short or the
        // person's own words, else its start and its length. Without it the planner cannot tell that links Bob
        // carried over are in a field whose text it does not see, and enters them again. The text Bob holds is
        // told the way the planner writes it: of a long text's start the planner read that only a part was in.
        // A short text Bob holds is no name for a part of what was typed: "OK" is in many words.
        static func entered(_ value: String, goal: String, holding: String = "") -> String {
            if goal.contains(value) || value.utf16.count <= 160 { return value }
            let named = holding.utf16.count > 80 ? value.replacingOccurrences(of: holding, with: "{{holding}}") : value
            return named.utf16.count <= 160 ? named
                : String(decoding: named.utf16.prefix(120), as: UTF16.self) + "… (\(value.utf16.count) characters in all, entered in full)"
        }
    }
    // Compare actions locally. Reports can be shortened in history, and a change on a retest
    // can differ from the first run even with identical actions.
    struct TestRun: Equatable {
        let target: String
        let site: String?
        let actions: [String]

        init(target: String, site: String?, completed: [Attempt]) {
            self.target = target
            self.site = site
            actions = completed.map { $0.kind + " " + $0.label }
        }
    }
    var repeatedTest: Bool? = nil
    var guidance: Bool? = nil
    var focus: Int? = nil
    let target, goal, plannerKey: String
    let history: [MasterRequest.Message]
    let controls: [AppControl]
    let completed: [Attempt]
    let replayed: Bool
    let newVisibleText: [String]
    // A picture of the window as it is now, a JPEG in base64, for a planner that reads pictures.
    var image: String? = nil
    // Text Bob holds from earlier, such as the links of a page, and what Bob already did for this request.
    var holding: String? = nil
    var before: [String]? = nil
    var searched: String? = nil
    // What Bob does for this request after the work in this window, in other places.
    var after: [String]? = nil
    // The site of the web page the controls are on, when the window is a browser's.
    var site: String? = nil
}

struct AppDecision: Decodable {
    let kind: String
    let index: Int?
    let value, reply: String?
    // The planner says the action sends, deletes, pays or submits for good.
    var irreversible: Bool? = nil
    // With "collect" on a web page: Bob keeps this many of the page's links, or with 0 every one the goal is about.
    var links: Int? = nil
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
    var windows: [AXUIElement] = []
    var labels: [VisualLabel] = []
    var visualAllowed = true
    var excluded: [CGRect] = []
    // The address of the web page a browser window shows, once Bob has read the page's controls.
    var page: URL?
    // Everything that page holds, also what the list leaves out: an action often shows far from where it was taken.
    var whole: [AppControl] = []

    // A new window or an inline composer must expose its own writable body.
    func newEditor(since old: AppWindow) -> Bool {
        let same = CFEqual(window, old.window)
        if !same && old.windows.contains(where: { CFEqual($0, window) }) { return false }
        return elements.indices.contains { index in
            let control = controls[index]
            return ["AXTextArea", "AXWebArea"].contains(control.role) &&
                (control.actions.contains("add") || control.actions.contains("set")) &&
                (!same || !old.elements.contains(where: { CFEqual($0, elements[index]) }))
        }
    }

    func canRaise(_ other: AXUIElement) -> Bool {
        controls.indices.contains { controls[$0].actions.contains("raise") && CFEqual(elements[$0], other) }
    }

    func visualLabel(_ index: Int) -> VisualLabel? {
        let offset = index - (controls.count - labels.count)
        return labels.indices.contains(offset) ? labels[offset] : nil
    }

    // A window moves its list between two looks: a banner turns, a result loads, a new window fills. The chosen control
    // only has to be listed still, as it was. Two controls may share a label, so the control itself is compared.
    func lists(_ control: AppControl, element: AXUIElement) -> Bool {
        elements.indices.contains { CFEqual(elements[$0], element) && controls[$0] == control }
    }
}

extension Desktop {
    private func writable(_ item: AXUIElement, _ name: String) -> Bool {
        var flag = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(item, name as CFString, &flag) == .success && flag.boolValue
    }

    // What a control goes by: its title, description, placeholder and identifier, and for a field the label linked to it.
    private func names(_ item: AXUIElement, role: String) throws -> [String] {
        var labels = try [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXIdentifierAttribute]
            .compactMap { try attribute(item, $0, optionalName: true) as? String }.filter { !$0.isEmpty }
        if AppControl.fields.contains(role),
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
        return labels
    }

    // `page` is set for a control of a web page: a site often leaves a field without a name, and a list to choose
    // from says what is chosen.
    private func describe(_ item: AXUIElement, role: String, section: String? = nil, page: Bool = false) throws -> AppControl? {
        var labels = try names(item, role: role)
        if role == "AXSearchField", labels.isEmpty { labels.append("Search") }
        if role == "AXStaticText", let text = try attribute(item, kAXValueAttribute) as? String, !text.isEmpty {
            labels.insert(text, at: 0)
        }
        // A page keeps its parts apart with text that holds only spaces.
        if page { labels.removeAll { $0.allSatisfy(\.isWhitespace) } }
        let unlabeled = (role == "AXTextArea" || page && ["AXTextField", "AXComboBox"].contains(role)) && labels.isEmpty
        if unlabeled { labels.append(AppControl.unlabeledArea) }
        guard var label = labels.first else { return nil }
        if AppControl.sensitive(labels) {
            // A search field can have a private internal identifier. Only its role and location are safe to show.
            return role == "AXSearchField" ? AppControl(role: role, label: "Search", actions: [], state: nil) : nil
        }
        var actions: [String] = []
        var state: String?
        if try attribute(item, kAXEnabledAttribute) as? Bool != false {
            var names: CFArray?
            if AXUIElementCopyActionNames(item, &names) == .success, let names = names as? [String] {
                actions = AppControl.commands.keys.filter { names.contains(AppControl.commands[$0]!) }.sorted()
                // A browser offers its own menu on every part of a page.
                if page { actions.removeAll { $0 == "showMenu" } }
            }
            if AppControl.fields.contains(role), writable(item, kAXValueAttribute) {
                if try !unlabeled || attribute(item, kAXValueAttribute) as? String == "" {
                    actions.append("set")
                }
                // Adding leaves the text that is there, so it is offered for a field that already holds some.
                if writable(item, kAXSelectedTextAttribute) { actions.append("add") }
            }
            if role == "AXDateTimeArea", writable(item, kAXValueAttribute) { actions.append("set") }
            if ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXList", "AXTable", "AXOutline"].contains(role),
               try attribute(item, kAXFocusedAttribute) as? Bool == true {
                actions += ["returnKey", "tabKey", "downKey", "upKey"]
            }
            // Every part of a page says that it is not selected, which tells nothing. A page's choices are pressed.
            if let selected = try attribute(item, kAXSelectedAttribute) as? Bool, selected || !page {
                state = selected ? "selected" : "unselected"
                if !selected, writable(item, kAXSelectedAttribute) { actions.append("select") }
            }
        } else { state = "disabled" }
        if ["AXCheckBox", "AXRadioButton", "AXSlider"].contains(role),
           let number = try attribute(item, kAXValueAttribute) as? NSNumber { state = number.stringValue }
        // A search with no matches can leave just the table. Count its rows without reading their contents.
        if !page, role == "AXTable", state == nil {
            var rows = 0
            if AXUIElementGetAttributeValueCount(item, kAXRowsAttribute as CFString, &rows) == .success {
                state = rows == 1 ? "1 row" : "\(rows) rows"
            }
        }
        // A date or time area says what it holds, the way Bob writes a date into it.
        if role == "AXDateTimeArea", state != "disabled", let held = try attribute(item, kAXValueAttribute) as? Date {
            state = AppControl.shown(held, parts: (try attribute(item, "AXDateTimeComponents") as? NSNumber)?.intValue)
        }
        if page, role == "AXPopUpButton", let chosen = try attribute(item, kAXValueAttribute) as? String, !chosen.isEmpty {
            state = String(decoding: chosen.utf16.prefix(80), as: UTF16.self)
        }
        guard !actions.isEmpty || state != nil || role == "AXStaticText" || role == "AXWindow" || role == "AXSearchField" else { return nil }
        if let section, !actions.isEmpty, section != label { label = "\(section) → \(label)" }
        if label.utf16.count > 320 {
            guard actions.isEmpty else { return nil }
            return AppControl(role: role, label: String(decoding: label.utf16.prefix(319), as: UTF16.self) + "…", actions: [], state: state)
        }
        return AppControl(role: role, label: label, actions: actions, state: state)
    }

    // The titles from the menu bar down to an entry that holds a menu: "File", or "File → New" for a menu in a menu.
    private func menuPath(_ item: AXUIElement, under menuBar: AXUIElement) throws -> String? {
        var titles: [String] = [], current = item
        for _ in 0..<5 {
            guard let title = try attribute(current, kAXTitleAttribute) as? String, !title.isEmpty, title.utf16.count <= 100,
                  let above = try attribute(current, kAXParentAttribute), CFGetTypeID(above) == AXUIElementGetTypeID() else { return nil }
            titles.insert(title, at: 0)
            let menu = unsafeBitCast(above, to: AXUIElement.self)
            if CFEqual(menu, menuBar) { return titles.joined(separator: " → ") }
            guard let owner = try attribute(menu, kAXParentAttribute), CFGetTypeID(owner) == AXUIElementGetTypeID() else { return nil }
            current = unsafeBitCast(owner, to: AXUIElement.self)
        }
        return nil
    }

    // What the menu of a menu bar title or of a menu entry holds. Nothing for an entry without a menu.
    private func menuEntries(of holder: AXUIElement) throws -> [AXUIElement] {
        guard let menu = (try attribute(holder, kAXChildrenAttribute) as? [AXUIElement])?.first else { return [] }
        return try attribute(menu, kAXChildrenAttribute) as? [AXUIElement] ?? []
    }

    // Inspect a menu's children without opening a modal menu tracking loop.
    private func menus(in snapshot: inout AppWindow, selected: AXUIElement?) throws {
        var pid: pid_t = 0
        guard AXUIElementGetPid(snapshot.window, &pid) == .success else { throw MasterError("The window closed.") }
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, 0.15)
        guard let bar = try attribute(root, kAXMenuBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID() else { return }
        let menuBar = unsafeBitCast(bar, to: AXUIElement.self)
        if let selected {
            guard let path = try menuPath(selected, under: menuBar) else { throw MasterError("The app menu changed.") }
            snapshot.menu = selected
            // An entry that holds a menu of its own does nothing when it is pressed. A short one gives way to what it
            // holds, so that "File → New → Mail" is there at once. A long one is looked into the way this menu is.
            func list(_ holder: AXUIElement, under path: String, inner: Bool) throws {
                for entry in try menuEntries(of: holder).prefix(60) where snapshot.controls.count < 90 {
                    try Task.checkCancellation()
                    guard let control = try describe(entry, role: "AXMenuItem"), control.actions.contains("press") else { continue }
                    let name = path + " → " + control.label
                    guard name.utf16.count <= 320 else { continue }
                    let held = try menuEntries(of: entry).count
                    if held > 0, held <= 12, !inner {
                        try list(entry, under: name, inner: true)
                        continue
                    }
                    snapshot.controls.append(.init(role: "AXMenuItem", label: name, actions: [held > 0 ? "inspectMenu" : "press"], state: control.state))
                    snapshot.elements.append(entry)
                }
            }
            try list(selected, under: path, inner: false)
            return
        }
        guard let items = try attribute(menuBar, kAXChildrenAttribute) as? [AXUIElement] else { return }
        for item in items.dropFirst().prefix(16) {
            try Task.checkCancellation()
            guard let title = try attribute(item, kAXTitleAttribute) as? String, !title.isEmpty, title.utf16.count <= 100 else { continue }
            snapshot.controls.append(.init(role: "AXMenuBarItem", label: title, actions: ["inspectMenu"], state: nil))
            snapshot.elements.append(item)
        }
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
        // While a browser has a list of choices open it answers for nothing else, so the choices are all there is.
        if browser, let choices = try openChoices(in: window) {
            result.controls = choices.map(\.control)
            result.elements = choices.map(\.element)
            result.page = (try attribute(window, kAXDocumentAttribute) as? String).flatMap { URL(string: $0) }
            return result
        }
        let clock = ContinuousClock(), deadline = clock.now.advanced(by: .seconds(3))
        // An app built on a web engine lists what is in its window only once it is asked to.
        if !browser {
            _ = AXUIElementSetAttributeValue(AXUIElementCreateApplication(try processID(window)), "AXManualAccessibility" as CFString, kCFBooleanTrue)
        }
        try menus(in: &result, selected: menu)
        let menuItems = result.controls.count
        var queue: [(AXUIElement, String?)] = [(window, nil)], index = 0
        // With its list full, Bob reads a little further, only for fields to type in: the text of a draft often lies
        // deeper in a window than the list reaches.
        var readOnUntil: Int?, lateFields = 0
        while index < queue.count, index < 1200 {
            try Task.checkCancellation()
            // A large window is read as far as the time allows.
            guard clock.now < deadline else {
                if result.controls.count > menuItems { break }
                throw MasterError("The app took too long to expose its controls.")
            }
            let full = result.controls.count >= (browser ? AppControl.browserOwn : AppControl.most)
            if full, !visual {
                readOnUntil = readOnUntil ?? index + 400
                guard !browser, index < readOnUntil! else { break }
            }
            let (item, section) = queue[index]
            index += 1
            if index.isMultiple(of: 8) { await Task.yield() }
            guard let raw = try attribute(item, kAXRoleAttribute) as? String,
                  try attribute(item, "AXHidden") as? Bool != true else { continue }
            // A browser's page is read after the browser's own controls, in the order of the page. An app that draws
            // its own window with a web engine is read like any other.
            if raw == "AXWebArea", browser { continue }
            // A button cannot be a secure field. Some native buttons return AXError.failure for their subrole,
            // which otherwise makes the entire window unreadable. Keep the strict check for fields.
            let role = AppControl.effectiveRole(raw, subrole: raw == "AXButton" ? nil : try attribute(item, kAXSubroleAttribute) as? String)
            if role == "AXSecureTextField" {
                // Past the list Bob looks only for fields it may type in, and a password field is never one.
                if full, !visual { continue }
                throw PasswordRequired(field: item)
            }
            if browser && ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXLink"].contains(role) { continue }
            if visual && AppControl.fields.contains(role) {
                result.excluded.append(try bounds(item))
            }
            let nativeButton = ["AXButton", "AXPopUpButton", "AXMenuButton", "AXMenuItem", "AXCheckBox", "AXRadioButton"].contains(role)
            let field = AppControl.fields.contains(role)
            if !full || field, !browser || nativeButton, let control = try describe(item, role: role, section: section) {
                if !full {
                    result.controls.append(control)
                    result.elements.append(item)
                } else if lateFields < 12, control.actions.contains(where: { ["set", "add"].contains($0) }),
                          let spare = result.controls.lastIndex(where: { $0.role == "AXStaticText" }) {
                    // A field to type in takes the place of a line of plain text.
                    result.controls.remove(at: spare)
                    result.elements.remove(at: spare)
                    result.controls.append(control)
                    result.elements.append(item)
                    lateFields += 1
                }
            }
            if queue.count < 1200, let children = try attribute(item, kAXVisibleChildrenAttribute) as? [AXUIElement]
                ?? attribute(item, kAXChildrenAttribute) as? [AXUIElement] {
                if children.count + queue.count >= 1200 { result.visualAllowed = false }
                let name = try sectionName(item, role: role, parent: section)
                queue.append(contentsOf: children.prefix(1200 - queue.count).map { ($0, name) })
            }
        }
        if browser, let area = try pageArea(in: window) { try await readPage(area, into: &result) }
        if !browser { try otherWindows(of: window, into: &result, at: menuItems) }
        nameDuplicates(in: &result)
        if visual { try await addVisualText(to: &result, target: target) }
        return result
    }

    // The app's other windows, by their titles. Bob reads the window that has the keyboard, and what a request needs
    // may be in another one: the calendar behind a small window of reminders, a draft beside the list of mail.
    // Keep the window choices together near the top. Inserting them after the scan leaves the same room for fields.
    private func otherWindows(of window: AXUIElement, into result: inout AppWindow, at start: Int) throws {
        var position = start
        let app = AXUIElementCreateApplication(try processID(window))
        guard let windows = try attribute(app, kAXWindowsAttribute) as? [AXUIElement] else { return }
        result.windows = windows
        for other in windows.prefix(12) where !CFEqual(other, window) {
            guard try attribute(other, kAXMinimizedAttribute) as? Bool != true,
                  let title = try attribute(other, kAXTitleAttribute, optionalName: true) as? String, !title.isEmpty,
                  !AppControl.sensitive([title]) else { continue }
            result.controls.insert(.init(role: "AXWindow", label: AppControl.otherWindow + String(decoding: title.utf16.prefix(200), as: UTF16.self),
                                         actions: ["raise"], state: nil), at: position)
            result.elements.insert(other, at: position)
            position += 1
        }
    }

    // Where work in an app begins. A window that came up by itself, such as a list of reminders, can hold the keyboard
    // while the person's work is in the app's main window. Bob begins in the main window, unless the window with the
    // keyboard asks for an answer, as a dialog does, or the person is typing in it.
    private func focusWorkWindow(_ target: String, returningTo source: AXUIElement? = nil) async throws {
        let app = AXUIElementCreateApplication(try processID(window(for: target)))
        func element(_ name: String) throws -> AXUIElement? {
            guard let found = try attribute(app, name), CFGetTypeID(found) == AXUIElementGetTypeID() else { return nil }
            return unsafeBitCast(found, to: AXUIElement.self)
        }
        guard let key = try element(kAXFocusedWindowAttribute), let main = try source ?? element(kAXMainWindowAttribute), !CFEqual(key, main),
              try attribute(key, kAXModalAttribute) as? Bool != true,
              try !["AXDialog", "AXSystemDialog", "AXSheet"].contains(attribute(key, kAXSubroleAttribute) as? String ?? "") else { return }
        if let typing = try element(kAXFocusedUIElementAttribute), let role = try attribute(typing, kAXRoleAttribute) as? String,
           try AppControl.fields.contains(role) || (role == "AXStaticText" && attribute(typing, kAXSubroleAttribute) as? String == "AXSearchField") { return }
        guard AXUIElementPerformAction(main, kAXRaiseAction as CFString) == .success else { return }
        _ = try await settles(page: true) { try element(kAXFocusedWindowAttribute).map { CFEqual($0, main) } == true }
    }

    // The choices of a list that a page has opened, such as the options of a select box, or nil when none is open.
    // The list is a menu of the browser's own and lies outside the window: the choice in focus leads to it.
    private func openChoices(in window: AXUIElement) throws -> [(control: AppControl, element: AXUIElement)]? {
        let app = AXUIElementCreateApplication(try processID(window))
        guard let focused = try attribute(app, kAXFocusedUIElementAttribute), CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let current = unsafeBitCast(focused, to: AXUIElement.self)
        guard try attribute(current, kAXRoleAttribute) as? String == "AXMenuItem",
              let parent = try attribute(current, kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { return nil }
        let menu = unsafeBitCast(parent, to: AXUIElement.self)
        guard try attribute(menu, kAXRoleAttribute) as? String == "AXMenu",
              let choices = try attribute(menu, kAXChildrenAttribute) as? [AXUIElement] else { return nil }
        return try choices.prefix(AppControl.most).compactMap { choice in
            let names = try [kAXTitleAttribute, kAXValueAttribute].compactMap { try attribute(choice, $0) as? String }
            guard let name = names.first(where: { !$0.allSatisfy(\.isWhitespace) }), name.utf16.count <= 320,
                  !AppControl.sensitive([name]) else { return nil }
            return (AppControl(role: "AXMenuItem", label: name, actions: ["press"], state: CFEqual(choice, current) ? "selected" : nil), choice)
        }
    }

    // The page a browser window shows: the first web area in the window.
    private func pageArea(in window: AXUIElement) throws -> AXUIElement? {
        var queue = [window], index = 0
        while index < queue.count, index < 1500 {
            let item = queue[index]
            index += 1
            if try attribute(item, kAXRoleAttribute) as? String == "AXWebArea" { return item }
            if let children = try attribute(item, kAXChildrenAttribute) as? [AXUIElement] {
                queue.append(contentsOf: children.prefix(1500 - queue.count))
            }
        }
        return nil
    }

    // Where a part of a page lies: in the part the window shows, above it, below it, or out of sight another way.
    enum PagePlace { case shown, above, below, aside }

    // A browser cuts what is outside the view down to a line at the view's edge, or reports it where it would be on
    // a taller screen. Either way its place says whether it is above or below.
    nonisolated static func place(_ frame: CGRect, in view: CGRect) -> PagePlace {
        if frame.width >= 2, frame.height >= 2, frame.intersects(view) { return .shown }
        if frame.maxY <= view.minY + 1 { return .above }
        if frame.minY >= view.maxY - 1 { return .below }
        return .aside
    }

    private struct PageControl {
        let control: AppControl
        let element: AXUIElement
        let place: PagePlace
        // Text or a picture that nothing can be done to: it says what the controls around it are about.
        let plain: Bool
    }

    // A guide may describe a control, never act on it. Use its current position, only in the original window.
    private func guidanceTarget(_ index: Int?, in snapshot: AppWindow, target: String) throws -> CGRect? {
        let current = try window(for: target)
        guard CFEqual(current, snapshot.window), try processID(current) == NSWorkspace.shared.frontmostApplication?.processIdentifier else {
            throw ObservationError.stale
        }
        guard let index else { return nil }
        guard snapshot.elements.indices.contains(index), !snapshot.controls[index].actions.contains("raise"),
              let rect = frame(snapshot.elements[index]), !rect.isEmpty,
              snapshot.controls[index].role == "AXMenuBarItem" || frame(current)?.contains(CGPoint(x: rect.midX, y: rect.midY)) == true else {
            throw MasterError("That control is no longer visible. Ask again with it in view.")
        }
        return rect
    }

    // Where a control is on the screen, also when it is cut down to a line.
    private func frame(_ item: AXUIElement) -> CGRect? {
        guard let origin = try? attribute(item, kAXPositionAttribute), let size = try? attribute(item, kAXSizeAttribute),
              CFGetTypeID(origin) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero, extent = CGSize.zero
        guard AXValueGetValue(origin as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
        return CGRect(origin: point, size: extent)
    }

    // A page often makes a button of its own out of a plain block: it takes a press, has no name, and holds nothing
    // but a little text or a picture, none of which takes a press itself. It goes by that text.
    private func ownButton(_ block: AXUIElement) -> String? {
        func pressable(_ part: AXUIElement) -> Bool {
            var actions: CFArray?
            return AXUIElementCopyActionNames(part, &actions) == .success && (actions as? [String])?.contains(kAXPressAction) == true
        }
        guard pressable(block) else { return nil }
        var parts = [block], index = 0, words: [String] = []
        while index < parts.count {
            let part = parts[index]
            index += 1
            if index > 1 {
                guard let role = (try? attribute(part, kAXRoleAttribute)) as? String, ["AXStaticText", "AXImage", "AXGroup"].contains(role),
                      !pressable(part) else { return nil }
                let text = (try? attribute(part, role == "AXStaticText" ? kAXValueAttribute : kAXDescriptionAttribute)) as? String ?? ""
                if !text.allSatisfy(\.isWhitespace) { words.append(text.trimmingCharacters(in: .whitespacesAndNewlines)) }
            }
            parts += ((try? attribute(part, kAXChildrenAttribute)) as? [AXUIElement]) ?? []
            guard parts.count <= 12 else { return nil }
        }
        let name = words.joined(separator: " ")
        return name.isEmpty || name.utf16.count > 120 || AppControl.sensitive([name]) ? nil : name
    }

    // The dialog a page has opened and put the keyboard in, such as the box of a new message or a question to
    // answer: the outermost part of the page around the keyboard focus that the page calls a dialog.
    private func openDialog(in area: AXUIElement) -> AXUIElement? {
        guard let pid = try? processID(area), let focused = try? attribute(AXUIElementCreateApplication(pid), kAXFocusedUIElementAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        var item = unsafeBitCast(focused, to: AXUIElement.self), dialog: AXUIElement?
        for _ in 0..<80 {
            if CFEqual(item, area) { return dialog }
            if ((try? attribute(item, kAXSubroleAttribute)) as? String)?.hasSuffix("Dialog") == true { dialog = item }
            guard let parent = try? attribute(item, kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { return nil }
            item = unsafeBitCast(parent, to: AXUIElement.self)
        }
        return nil
    }

    // Every control and line of text of a page in the order of the page, and whether its links still wait to be made pressable.
    // A frame inside the page holds another site, such as an advertisement or a payment form, and stays unread.
    // A dialog the page has opened comes first: a long page holds more than Bob reads, and a dialog stands at its end.
    private func pageControls(_ area: AXUIElement) async throws -> (items: [PageControl], unarmed: Bool) {
        let view = try bounds(area)
        let dialog = openDialog(in: area)
        var items: [PageControl] = [], stack: [(AXUIElement, String?)] = [(area, nil)], visited = 0, links = 0, pressable = 0
        if let dialog { stack.append((dialog, nil)) }
        let leaves: Set = ["AXLink", "AXButton", "AXTextField", "AXTextArea", "AXComboBox", "AXPopUpButton", "AXMenuButton", "AXCheckBox",
                           "AXRadioButton", "AXStaticText", "AXImage", "AXSlider", "AXIncrementor"]
        while let (item, section) = stack.popLast(), visited < 4000, items.count < 800 {
            try Task.checkCancellation()
            visited += 1
            if visited.isMultiple(of: 16) { await Task.yield() }
            // A part of the page that goes away while Bob reads it is left out.
            guard let role = (try? attribute(item, kAXRoleAttribute)) as? String,
                  (try? attribute(item, "AXHidden")) as? Bool != true, role != "AXWebArea" || CFEqual(item, area) else { continue }
            // The dialog was read first, so the page's own order passes it by.
            if let dialog, visited > 1, CFEqual(item, dialog) { continue }
            let place = frame(item).map { Self.place($0, in: view) } ?? .aside
            if role == "AXSecureTextField" || (try? attribute(item, kAXSubroleAttribute)) as? String == "AXSecureTextField" {
                // A password is the person's to type. Bob waits at a sign-in form that is in view.
                if place == .shown { throw PasswordRequired(field: item) }
                continue
            }
            if role == "AXLink" || role == "AXButton" { links += 1 }
            if let control = try? describe(item, role: role, section: section, page: true) {
                if control.actions.contains("press") { pressable += 1 }
                items.append(.init(control: control, element: item, place: place, plain: control.actions.isEmpty))
            } else if !leaves.contains(role), let name = ownButton(item) {
                pressable += 1
                items.append(.init(control: .init(role: role, label: name, actions: ["press"], state: nil), element: item, place: place, plain: false))
                continue
            }
            if !leaves.contains(role), let children = (try? attribute(item, kAXChildrenAttribute)) as? [AXUIElement] {
                let name = (try? sectionName(item, role: role, parent: section)) ?? section
                stack.append(contentsOf: children.reversed().map { ($0, name) })
            }
        }
        return (items, links > 0 && pressable == 0)
    }

    // Adds the controls of the page to the browser's own. When the page holds more than the list takes, what is in view
    // comes first, with the top of the page and what follows below; the rest can be asked for.
    private func readPage(_ area: AXUIElement, into result: inout AppWindow) async throws {
        let clock = ContinuousClock(), deadline = clock.now.advanced(by: .seconds(8))
        // A page that is still loading is read once it has loaded.
        while try attribute(area, "AXLoaded") as? Bool == false, clock.now < deadline {
            try await Task.sleep(for: .milliseconds(150))
        }
        var found = try await pageControls(area)
        // A browser lets a page's links and buttons be pressed only once it is asked to serve assistive software. One
        // that already does is not waited for: a page whose links take no press then stays that way.
        let browser = AXUIElementCreateApplication(try processID(area))
        if found.unarmed, (try? attribute(browser, "AXEnhancedUserInterface")) as? Bool != true {
            _ = AXUIElementSetAttributeValue(browser, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
            while found.unarmed, clock.now < deadline {
                try await Task.sleep(for: .milliseconds(250))
                found = try await pageControls(area)
            }
        }
        let items = found.items, room = AppControl.most - result.controls.count
        result.whole = items.map(\.control)
        var keep = Array(items.indices), above: Int?, below: Int?
        if items.count > room {
            let acting = items.indices.filter { !items[$0].plain }
            let lower = items.indices.filter { items[$0].place == .below }, upper = items.indices.filter { items[$0].place == .above }
            var chosen = Set(acting.prefix(AppControl.pageTop))
            // What is in view comes first, then what follows below it with its text, then what lies above.
            for index in items.indices.filter({ items[$0].place == .shown }) + lower + upper.reversed() + acting where chosen.count < room - 2 {
                chosen.insert(index)
            }
            keep = chosen.sorted()
            below = lower.first { !chosen.contains($0) }
            above = upper.last { !chosen.contains($0) }
        }
        for index in keep {
            result.controls.append(items[index].control)
            result.elements.append(items[index].element)
        }
        // Going to a control that was left out brings that part of the page into view.
        for (index, label, action) in [(above, AppControl.moreAbove, "scrollUp"), (below, AppControl.moreBelow, "scrollDown")] {
            guard let index else { continue }
            result.controls.append(.init(role: "AXWebArea", label: label, actions: [action], state: nil))
            result.elements.append(items[index].element)
        }
        let address = try attribute(area, kAXURLAttribute)
        result.page = address as? URL ?? (address as? String).flatMap { URL(string: $0) }
    }

    // Controls that share a role and a label get the part of the window they sit in added to the label, so the planner
    // can name the one it means: "Search · top right".
    private func nameDuplicates(in result: inout AppWindow) {
        guard let frame = try? bounds(result.window) else { return }
        let named = result.controls.indices.filter { index in
            let control = result.controls[index]
            return (!control.actions.isEmpty || AppControl.fields.contains(control.role))
                && !control.role.hasPrefix("AXMenu") && !control.label.hasSuffix(AppControl.unlabeledArea)
        }
        for indices in Dictionary(grouping: named, by: { result.controls[$0].role + "\n" + Self.plainTitle(result.controls[$0].label) }).values where indices.count > 1 {
            var used: [String: Int] = [:]
            for index in indices {
                guard let place = try? bounds(result.elements[index]) else { continue }
                let column = ["left", "center", "right"][min(2, max(0, Int((place.midX - frame.minX) / frame.width * 3)))]
                let row = ["top", "middle", "bottom"][min(2, max(0, Int((place.midY - frame.minY) / frame.height * 3)))]
                var part = row + " " + column
                used[part, default: 0] += 1
                if used[part]! > 1 { part += " \(used[part]!)" }
                let control = result.controls[index], label = control.label + " · " + part
                guard label.utf16.count <= 320 else { continue }
                result.controls[index] = AppControl(role: control.role, label: label, actions: control.actions, state: control.state)
            }
        }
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

    private func selectedRange(of field: AXUIElement) throws -> CFRange? {
        guard let value = try attribute(field, kAXSelectedTextRangeAttribute), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var range = CFRange()
        return AXValueGetValue(unsafeBitCast(value, to: AXValue.self), .cfRange, &range) ? range : nil
    }

    // Moves the caret to a place in a field's text, with nothing selected. Not every field takes it.
    private func moveCaret(in field: AXUIElement, to location: Int) {
        var caret = CFRange(location: location, length: 0)
        if let place = AXValueCreate(.cfRange, &caret) {
            _ = AXUIElementSetAttributeValue(field, kAXSelectedTextRangeAttribute as CFString, place)
        }
    }

    // Returns whether the app confirmed the action. A change of text or selection is read back here, or it throws.
    // A web page takes a change a moment after it is made, so what it holds is read again for a second and a half.
    private func settles(page: Bool, _ holds: () throws -> Bool) async throws -> Bool {
        for _ in 0..<(page ? 15 : 0) {
            if try holds() { return true }
            try await Task.sleep(for: .milliseconds(100))
        }
        return try holds()
    }

    // Whether a field holds the text it was given. An editor on a web page ends its text with a line break of its
    // own, so blank space at the ends does not count.
    nonisolated static func holds(_ held: String?, _ text: String) -> Bool {
        held?.trimmingCharacters(in: .whitespacesAndNewlines) == text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // Smart quotes, capitalization and line endings can change during typing. Require the entire
    // insertion and keep the surrounding text. A partial write must never trigger a second attempt.
    nonisolated static func added(_ text: String, to before: String, now after: String) -> Bool {
        func plain(_ value: String) -> String {
            value.lowercased().replacingOccurrences(of: "’", with: "'").replacingOccurrences(of: "‘", with: "'")
                .replacingOccurrences(of: "“", with: "\"").replacingOccurrences(of: "”", with: "\"")
                .filter { !$0.isWhitespace }
        }
        let prior = plain(before), final = plain(after), addition = plain(text)
        if addition.isEmpty { return after.utf16.count > before.utf16.count && after.contains(text) }
        guard final.count == prior.count + addition.count else { return false }
        return final.ranges(of: addition).contains { final.replacingCharacters(in: $0, with: "") == prior }
    }

    // Whether a selection takes in all of a field's text but the blank space at its end.
    nonisolated static func covers(_ selected: CFRange, _ text: String) -> Bool {
        let ending = String(text.reversed().prefix(while: \.isWhitespace)).utf16.count
        return selected.location == 0 && selected.length >= text.utf16.count - ending && selected.length <= text.utf16.count
    }

    // How typing as keys ends when the field does not go along.
    private static let noFocus = MasterError("The field did not take the keyboard focus. Click in it and ask again.")
    private static let notTyped = MasterError("Bob typed the text and the field does not show it. Check the field before retrying.")

    // Whether a field holds the keyboard focus of its app. That shows a moment after the focus is given.
    private func hasKeys(_ element: AXUIElement) async throws -> Bool {
        let app = AXUIElementCreateApplication(try processID(element))
        return try await settles(page: true) { try attribute(app, kAXFocusedUIElementAttribute).map { CFEqual($0, element) } == true }
    }

    // Gives a field the keyboard focus with a real click in it, for one that takes none through Accessibility.
    private func clickInto(_ element: AXUIElement) async throws -> Bool {
        guard let window = try attribute(element, kAXWindowAttribute), let place = frame(element) else { return false }
        try sendInput("click", window: window as! AXUIElement, element: element, visual: VisualLabel(text: "", frame: place))
        return try await hasKeys(element)
    }

    // Types `text` over what a field holds, as keys, for a field that takes no text through Accessibility.
    private func typeOver(_ element: AXUIElement, with text: String) async throws {
        let failed = MasterError("Could not verify the text change.")
        guard !text.isEmpty else { throw failed }
        _ = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        var ready = try await hasKeys(element)
        if !ready { ready = try await clickInto(element) }
        guard ready else { throw Self.noFocus }
        let held = { (try self.attribute(element, kAXValueAttribute) as? String) ?? "" }
        let existing = try held()
        if !existing.allSatisfy(\.isWhitespace) {
            // What the field holds is selected first, so that the keys take its place. An editor may leave the blank
            // space it ends with, such as its own last line break, out of the selection, and nothing else.
            var all = CFRange(location: 0, length: existing.utf16.count)
            guard let range = AXValueCreate(.cfRange, &all),
                  AXUIElementSetAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, range) == .success,
                  let selected = try selectedRange(of: element), Self.covers(selected, existing) else { throw failed }
        }
        try await typeText(text, into: element)
        // A field may correct what is typed, so it has to hold about as much as the text, and not what it held.
        let fits = { (now: String) in now != existing && abs(now.utf16.count - text.utf16.count) <= max(2, text.utf16.count / 4) }
        guard try await settles(page: true, { let now = try held(); return Self.holds(now, text) || fits(now) }) else { throw Self.notTyped }
    }

    private func perform(_ decision: AppDecision, on element: AXUIElement, page: Bool) async throws -> Bool {
        try Task.checkCancellation()
        switch decision.kind {
        case "set":
            guard let value = decision.value else { throw MasterError("Could not verify the text change.") }
            // A date or time area takes a date, and keeps the parts of its own that the text leaves out.
            if try attribute(element, kAXRoleAttribute) as? String == "AXDateTimeArea" {
                guard let held = try attribute(element, kAXValueAttribute) as? Date, let wanted = AppControl.date(from: value, keeping: held) else {
                    throw MasterError("Could not read “\(value.prefix(40))” as a date or a time.")
                }
                guard AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, wanted as CFDate) == .success,
                      try await settles(page: true, { try attribute(element, kAXValueAttribute) as? Date == wanted }) else {
                    throw MasterError("The app did not take the date. Check its window before retrying.")
                }
                break
            }
            // A page's field is given the focus as well: the page then takes Return in it.
            if try page || attribute(element, kAXRoleAttribute) as? String == "AXTextArea", writable(element, kAXFocusedAttribute) {
                guard AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success else {
                    throw MasterError("Could not focus the text area.")
                }
            }
            // A field that refuses the change, or says yes and shows none, gets the text typed as keys.
            var shows = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFString) == .success
            if shows { shows = try await settles(page: page, { try Self.holds(attribute(element, kAXValueAttribute) as? String, value) }) }
            if !shows { try await typeOver(element, with: value) }
            // The next look at the page then finds the field in focus and can offer Return in it.
            if page { _ = try await settles(page: true) { try attribute(element, kAXFocusedAttribute) as? Bool != false } }
        case "add":
            guard let value = decision.value, !value.isEmpty else { throw MasterError("Could not verify the text change.") }
            let existing = try attribute(element, kAXValueAttribute) as? String ?? ""
            // The person's own caret is kept. A field Bob has to focus first gets the text at its end, or at its top
            // when it starts with an empty line: a new message, with a signature or the mail it answers below.
            let own = try attribute(element, kAXFocusedAttribute) as? Bool == true
            let caret = own ? try selectedRange(of: element) : nil
            let place = caret.map { $0.location + $0.length } ?? (existing.hasPrefix("\n") ? 0 : existing.utf16.count)
            if !own {
                _ = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
                moveCaret(in: element, to: place)
            } else if let caret, caret.length > 0 {
                moveCaret(in: element, to: place)
            }
            // Text is added, never put in the place of what is selected: the field has to show a bare caret first.
            guard try existing.isEmpty || selectedRange(of: element)?.length == 0 else {
                throw MasterError("Could not place the caret in the text. Click where the text should go and ask again.")
            }
            let held = { (try self.attribute(element, kAXValueAttribute) as? String) ?? "" }
            _ = AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, value as CFString)
            let inserted = { try Self.added(value, to: existing, now: held()) }
            if try await settles(page: true, inserted) { break }
            // An editor can say yes to the change and show none. Only type if the field is still unchanged.
            guard try held() == existing else { throw Self.notTyped }
            if try await !hasKeys(element) {
                // A click gives the focus and leaves the caret where it landed: it goes back to where the text belongs.
                // The element's focused flag can be stale. Reacquire and verify the actual keyboard target.
                guard try await clickInto(element) else { throw Self.noFocus }
                moveCaret(in: element, to: place)
                guard try existing.isEmpty || selectedRange(of: element).map({ $0.location == place && $0.length == 0 }) == true else {
                    throw MasterError("Could not place the caret in the text. Click where the text should go and ask again.")
                }
            }
            guard try held() == existing else { throw Self.notTyped }
            try await typeText(value, into: element)
            guard try await settles(page: true, inserted) else { throw Self.notTyped }
        case "raise":
            // The window comes up in front of the app's other windows and takes the keyboard.
            return AXUIElementPerformAction(element, kAXRaiseAction as CFString) == .success
        case "select":
            guard AXUIElementSetAttributeValue(element, kAXSelectedAttribute as CFString, kCFBooleanTrue) == .success,
                  try attribute(element, kAXSelectedAttribute) as? Bool == true else {
                throw MasterError("Could not verify the selection.")
            }
        default:
            // A page shows another part of itself once a control of that part is brought into view. A browser
            // says yes to scrolling by pages and does nothing.
            if page, decision.kind.hasPrefix("scroll") {
                return AXUIElementPerformAction(element, "AXScrollToVisible" as CFString) == .success
            }
            guard let command = AppControl.commands[decision.kind] else { throw MasterError("Invalid app action.") }
            // An app that takes long over a press, such as one that opens a window, answers late or with an error
            // and still carries it out. What its window shows afterwards decides.
            return AXUIElementPerformAction(element, command as CFString) == .success
        }
        return true
    }

    private func apply(_ decision: AppDecision, in snapshot: AppWindow, visual: Bool, goal: String, target: String, holding: String,
                       approve: @MainActor (Step) async throws -> Bool) async throws -> (AppWindow, Interaction.Attempt) {
        guard let index = decision.index, snapshot.controls.indices.contains(index),
              snapshot.controls[index].actions.contains(decision.kind) else { throw MasterError("Invalid app action.") }
        let control = snapshot.controls[index], element = snapshot.elements[index]
        if decision.kind == "inspectMenu" {
            let next = try await observe(target, menu: element, visual: visual)
            guard next.menu != nil, CFEqual(snapshot.window, next.window) else { throw MasterError("The app menu changed.") }
            return (next, .init(kind: decision.kind, label: control.label, changed: true))
        }
        var action = Step(kind: decision.kind, target: target, control: "\(control.role) · \(control.label)",
                          value: decision.value, ifMissing: nil, goal: goal)
        action.irreversible = decision.irreversible
        if Step.pays(on: snapshot.page) { action.paying = true }
        if decision.kind == "set", try holdsText(element) { action.replaces = true }
        guard try await approve(action) else { throw CancellationError() }
        try Task.checkCancellation()
        let before = snapshot.menu != nil ? try await observe(target, visual: visual) : nil
        let current = try await observe(target, menu: snapshot.menu, visual: visual)
        // A page can go on to an address that takes an order without loading anew. Bob then looks again and asks.
        if action.paying != true, Step.pays(on: current.page) { throw ObservationError.stale }
        // The chosen control has to be listed still, as it was, in the same window. The rest of the list may have
        // moved: a window changes by itself as a web page does, and a new mail in Outlook goes on filling its window
        // for seconds after it opens.
        let page = snapshot.page != nil
        guard CFEqual(snapshot.window, current.window), current.lists(control, element: element) else { throw ObservationError.stale }
        // A button can keep its name and identity while the record it acts on changes. New labels may
        // arrive while the window fills, but a changed selection or existing caption needs a fresh decision.
        if action.asksFirst && (snapshot.page != current.page || snapshot.controls != current.controls) {
            throw ObservationError.stale
        }
        if !page && decision.kind == "press" {
            for i in snapshot.controls.indices {
                let old = snapshot.controls[i]
                guard old.role == "AXStaticText" || old.state == "selected" else { continue }
                if !current.lists(old, element: snapshot.elements[i]) { throw ObservationError.stale }
            }
        }
        let verified = ["select", "set", "add"].contains(decision.kind)
        let shot = verified ? nil : await picture(of: current.window, in: target)
        if control.label.hasSuffix(AppControl.unlabeledArea), decision.kind.hasSuffix("Key") {
            guard let text = try attribute(element, kAXValueAttribute) as? String, !text.isEmpty, goal.contains(text) else {
                throw MasterError("Review the draft before sending. The text does not match your request.")
            }
        }
        let label = snapshot.visualLabel(index)
        if decision.kind == "click", label?.matches(current.labels) != true {
            throw ObservationError.stale
        }
        var confirmed = true
        if decision.kind == "click" || decision.kind.hasSuffix("Key") {
            try sendInput(decision.kind, window: current.window, element: element, visual: label)
        } else {
            confirmed = try await perform(decision, on: element, page: page)
            // A press only marks a choice in a list the page opened. Return takes it and closes the list.
            if page, snapshot.menu == nil, control.role == "AXMenuItem", decision.kind == "press" {
                let app = AXUIElementCreateApplication(try processID(current.window))
                guard try await settles(page: true, { try attribute(app, kAXFocusedUIElementAttribute).map { CFEqual($0, element) } == true }) else {
                    throw MasterError("Could not mark that choice. Check the page before retrying.")
                }
                try sendInput("returnKey", window: current.window, element: element, visual: nil)
            }
        }
        // Whether a picture showed the window as it was before the action.
        var looksSame = false
        // A menu the app has open shows its chosen entry marked for a moment, then closes, and only then does the app
        // act: a sheet that asks to confirm comes up after that. Bob looks once more after the menu has closed.
        let fromOpenMenu = !page && snapshot.menu == nil && control.role == "AXMenuItem" && decision.kind == "press"
        var menuClosed = false
        // An app that is busy with the action may give no answer for a moment. Bob looks again, for six seconds at most.
        // An action the app did not confirm gets all of that time to show in the window.
        func shown(confirmed: Bool) async throws -> (AppWindow, Bool) {
            let waits = [80, 170, 350, 600, 900, 1500, 2500]
            for delay in waits {
                try await Task.sleep(for: .milliseconds(delay))
                let next: AppWindow
                do { next = try await observe(target, visual: visual) } catch is AppUnreadable where delay != waits.last { continue }
                if fromOpenMenu, delay != waits.last {
                    let open = next.elements.contains { CFEqual($0, element) }
                    if open || !menuClosed {
                        menuClosed = !open
                        continue
                    }
                }
                var changed = verified || !CFEqual(current.window, next.window) || next.controls != (before ?? current).controls
                    || next.whole != current.whole
                // A window can show something new without changing its list of controls.
                if !changed, let shot, let now = await picture(of: next.window, in: target) {
                    changed = Sight.difference(Sight.whole(shot), Sight.whole(now)) > Sight.noise
                    looksSame = !changed
                }
                if changed || delay >= (confirmed ? 900 : waits.last!) { return (next, changed) }
            }
            throw MasterError("Could not verify this action.")
        }
        var (next, changed) = try await shown(confirmed: confirmed)
        // A control that takes no notice of a press gets a real click at its place, once, and only when a picture shows
        // the window as it was: a press can go through and change nothing in the list of controls. Never a control
        // that sends, deletes or pays. Where no click can be sent, the press stands as it was.
        if !changed, looksSame, decision.kind == "press", !action.asksFirst, let place = frame(element),
           (try? sendInput("click", window: current.window, element: element, visual: VisualLabel(text: control.label, frame: place))) != nil {
            (next, changed) = try await shown(confirmed: true)
        }
        guard changed || confirmed else {
            throw MasterError("The app did not confirm the action. Check its window before retrying.")
        }
        var attempt = Interaction.Attempt(kind: decision.kind, label: control.label, changed: changed)
        if ["set", "add"].contains(decision.kind), let value = decision.value {
            attempt.verifiedInput = Interaction.Attempt.entered(value, goal: goal, holding: holding)
        }
        if decision.kind == "press", let i = next.elements.firstIndex(where: { CFEqual($0, element) }),
           next.controls[i].label != control.label {
            attempt.newLabel = next.controls[i].label
        }
        return (next, attempt)
    }

    // Where Jev sees `wanted` in the window. One answer lands on a neighbouring control too often, so Jev looks twice:
    // at the whole window, then at a close-up of the place it named. The second look has to agree with the first.
    private func locate(_ wanted: String, with sight: Sight, in window: AXUIElement, key: String,
                        bridge: MasterBridge) async throws -> (frame: CGRect, cut: Sight.Box, closeUp: CGImage, box: Sight.Box) {
        try bridge.prepare(warm: true)
        let frame = try bounds(window)
        let shot = try await sight.picture(processID(window), frame)
        let whole = Sight.whole(shot)
        guard Sight.sides.contains(whole.width), Sight.sides.contains(whole.height) else {
            throw MasterError("This window is too small or too narrow for Jev to look at.")
        }
        func ask(_ picture: CGImage, _ first: Sight.FirstLook?) async throws -> Sight.Place {
            guard let png = Sight.png(picture) else { throw MasterError("Could not encode the window picture.") }
            let image = png.base64EncodedString()
            let reply = try await bridge.request(.init(op: "locate", plannerKey: key, wanted: wanted, image: image, first: first))
            guard let place = reply.place else { throw MasterError("No place returned.") }
            return place
        }
        let rough = try await ask(whole, nil)
        guard rough.seen else { throw MasterError("Jev does not see “\(wanted)” in this window.") }
        let cut = Sight.cut(around: rough.box, in: frame.size)
        let closeUp = Sight.closeUp(shot, cut)
        let place = try await ask(closeUp, .init(box: rough.box, cut: cut, width: whole.width, height: whole.height))
        guard place.seen else { throw MasterError("Jev is not sure where “\(wanted)” is. Nothing was pressed.") }
        return (frame, cut, closeUp, place.box)
    }

    // Presses a control the app draws itself, at the place Jev finds for it in a picture of the window. The person sees
    // the place ringed on the screen and confirms it first.
    private func press(_ wanted: String, with sight: Sight, in snapshot: AppWindow, visual: Bool, goal: String, target: String,
                       key: String, bridge: MasterBridge,
                       approve: @MainActor (Step) async throws -> Bool) async throws -> (AppWindow, Interaction.Attempt) {
        let window = snapshot.window
        let (frame, cut, seen, box) = try await locate(wanted, with: sight, in: window, key: key, bridge: bridge)
        let spot = box.rect(in: frame)
        let action = Step(kind: "click", target: target, control: "Sight · \(wanted)", value: nil, ifMissing: nil, goal: goal)
        func confirmed() async throws -> Bool {
            sight.mark(spot)
            defer { sight.mark(nil) }
            return try await approve(action)
        }
        guard try await confirmed() else { throw CancellationError() }
        try Task.checkCancellation()
        // The window and the place in it have to be as they were when Jev looked.
        let current = try await observe(target, visual: visual)
        guard CFEqual(window, current.window), current.controls == snapshot.controls, try bounds(window) == frame else {
            throw ObservationError.stale
        }
        let before = try await sight.picture(processID(window), frame)
        guard Sight.difference(seen, Sight.closeUp(before, cut)) <= Sight.moved else { throw ObservationError.stale }
        try sendInput("click", window: window, element: window, visual: VisualLabel(text: wanted, frame: spot))
        for delay in [80, 170, 350, 600, 900] {
            try await Task.sleep(for: .milliseconds(delay))
            let next = try await observe(target, visual: visual)
            var changed = !CFEqual(window, next.window) || next.controls != current.controls
            if !changed { changed = try await Sight.changed(before, sight.picture(processID(window), bounds(window)), near: cut) }
            if changed || delay == 900 { return (next, .init(kind: "click", label: wanted, changed: changed)) }
        }
        throw MasterError("Could not verify this action.")
    }

    // A picture of a window for the planner, a browser's window too, or nil where Bob takes none: a planner that reads
    // no pictures, or a Mac that has not allowed Bob to take pictures of windows. `missing` hears why a picture the
    // planner should have had is not there.
    private func picture(of window: AXUIElement, in target: String, missing: ((String) -> Void)? = nil) async -> CGImage? {
        guard pictures else { return nil }
        do {
            let title = try attribute(window, kAXTitleAttribute, optionalName: true) as? String
            return try await capture(pid: processID(window), frame: bounds(window), title: title)
        } catch {
            missing?(error.localizedDescription)
            return nil
        }
    }

    // The text a window shows, for a later step in another app: what its controls hold, or what a picture of it reads.
    private func collectText(_ window: AXUIElement, in target: String) async throws -> String {
        var lines: [String] = [], seen = Set<String>(), queue = [window], index = 0
        let clock = ContinuousClock(), deadline = clock.now.advanced(by: .seconds(3))
        func keep(_ text: String?) {
            guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty, text.utf16.count <= 2000,
                  !AppControl.sensitive([text]), seen.insert(text).inserted else { return }
            lines.append(text)
        }
        while index < queue.count, index < 3000, lines.count < 400, clock.now < deadline {
            try Task.checkCancellation()
            let item = queue[index]
            index += 1
            if index.isMultiple(of: 8) { await Task.yield() }
            guard let role = try attribute(item, kAXRoleAttribute) as? String, role != "AXSecureTextField",
                  try attribute(item, kAXSubroleAttribute) as? String != "AXSecureTextField" else { continue }
            // What a field named as a password or a key holds is never taken along.
            if ["AXTextField", "AXTextArea"].contains(role), AppControl.sensitive(try names(item, role: role)) { continue }
            if ["AXStaticText", "AXTextField", "AXTextArea", "AXCell", "AXLink", "AXHeading"].contains(role) {
                keep(try attribute(item, kAXValueAttribute) as? String)
                if role == "AXLink" {
                    keep(try attribute(item, kAXTitleAttribute) as? String)
                    keep((try attribute(item, kAXURLAttribute) as? URL)?.absoluteString)
                }
            }
            if let children = try attribute(item, kAXVisibleChildrenAttribute) as? [AXUIElement] ?? attribute(item, kAXChildrenAttribute) as? [AXUIElement] {
                queue.append(contentsOf: children.prefix(3000 - queue.count))
            }
        }
        if lines.joined().count < 20, let shot = await picture(of: window, in: target), let frame = try? bounds(window) {
            for label in try VisualLabel.recognize(shot, window: frame) { keep(label.text) }
        }
        guard !lines.isEmpty else { throw MasterError("This window shows no text Bob can read.") }
        return Self.held(lines, separator: "\n").text
    }

    // What a web page gives a later step in another app: the links the planner asked for, each with its title and its
    // address, or else the text of the page. The page reader reads it, under its own rules.
    private func collectPage(_ shown: AppWindow, links: Int?, goal: String, key: String, bridge: MasterBridge) async throws -> String {
        guard let address = shown.page else { throw MasterError("This browser window shows no page Bob can read.") }
        let app = AXUIElementCreateApplication(try processID(shown.window))
        AXUIElementSetMessagingTimeout(app, 0.15)
        // Only a search of videos says how often each was watched and when it came out.
        let videos = links != nil && Self.searchSite(address) == "YouTube"
        guard let page = try await pageText(app, destination: address, includeViews: videos, collectDates: videos) else {
            throw MasterError("The page changed while Bob read it. Ask again once it has loaded.")
        }
        guard let links else { return Self.held(page.lines, separator: "\n").text }
        let chosen = try await page.selectLinks(goal: goal, count: links > 0 ? links : nil, key: key, bridge: bridge)
        let taken = Self.held(chosen.map(\.block), separator: "\n\n")
        guard taken.count > 0 else { throw MasterError("The first link is too long for Bob to carry over.") }
        return taken.text
    }

    // The text Bob holds for the planner: as many whole entries as fit, and how many those are. The helper takes 6,000
    // units and counts them as JavaScript does, in UTF-16.
    nonisolated static func held(_ entries: [String], separator: String) -> (text: String, count: Int) {
        var text = "", count = 0
        for entry in entries {
            let longer = count == 0 ? entry : text + separator + entry
            guard longer.utf16.count <= 6000 else { break }
            text = longer
            count += 1
        }
        return (text, count)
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

    // The task with the way through the window that worked, for Bob to keep. A task that typed the one text its goal
    // holds keeps that text as its value, and its route says where the text goes. Any other task keeps, with each
    // action, the text that action typed.
    // `site` is the website of the page the way goes through, where it goes through one.
    func learn(_ task: Step, route: [RouteAction], inputs: Set<String>, site: String? = nil) -> Step {
        // The way Bob keeps for this task was gone again in full. A way that is only a beginning stays as Bob keeps it,
        // whatever followed in the window. A whole way stays when nothing followed it: when more was needed, the
        // longer way is the new one.
        if let known = task.route, task.partial == true ? route.starts(with: known) : route == known { return task }
        var learned = task
        learned.route = nil
        learned.partial = nil
        learned.site = nil
        // A place read off a picture of the window is found anew each time.
        guard !route.isEmpty, !route.contains(where: {
            ["VisibleText", "Sight"].contains($0.role) || $0.label.hasSuffix(AppControl.unlabeledArea)
        }) else { return learned }
        if inputs.count <= 1, inputs.allSatisfy({ !$0.isEmpty && task.goal?.contains($0) == true }) {
            if let value = inputs.first {
                learned = Step(kind: task.kind, target: task.target, control: nil, value: value, ifMissing: nil, goal: task.goal)
            }
            learned.route = route.map { .init(kind: $0.kind, role: $0.role, label: $0.label, state: $0.state, irreversible: $0.irreversible, named: $0.named) }
            learned.site = site
            return learned
        }
        learned = Step(kind: task.kind, target: task.target, control: nil, value: nil, ifMissing: nil, goal: task.goal)
        learned.site = site
        learned.route = route.map {
            var action = $0
            // An action replayed from a route of the first kind typed the task's own value.
            if RouteAction.typing.contains(action.kind), action.value == nil { action.value = task.value }
            return action
        }
        return learned
    }

    // A successful menu command may leave the old window selected while the new one is loading.
    // Wait for a new editable surface, never issue the command twice or write into the old draft.
    private func openEditor(_ command: Step, from old: AppWindow, approve: @MainActor (Step) async -> Bool,
                            did: @MainActor (String) -> Void) async throws -> AppWindow {
        let target = command.target
        try await checkpoint()
        did(try await chooseMenu(command, approve: approve))
        var raised = false
        for delay in [80, 150, 250, 450, 700, 1000, 1500] {
            try await Task.sleep(for: .milliseconds(delay))
            try await checkpoint()
            let current: AppWindow
            do { current = try await observe(target) } catch is AppUnreadable { continue }
            if current.newEditor(since: old) { return current }
            let added = current.windows.filter { window in !old.windows.contains { CFEqual(window, $0) } }
            if !raised, added.count == 1, let draft = added.first, !CFEqual(draft, current.window),
               CFEqual(current.window, old.window), current.canRaise(draft) {
                raised = true
                try await focusWorkWindow(target, returningTo: draft)
            }
        }
        throw MasterError("I couldn't verify a new editor. Check the app before retrying.")
    }

    // `holding` is text Bob collected earlier, `before` what it already did for this request and `after` what it does
    // next elsewhere. `hold` keeps text this window gives for a later step, `decided` records each decision for
    // the flow view, and `did` gets each action once it is carried out, for work that is stopped and carried on.
    func operate(_ task: Step, config: MasterConfig?, history: [MasterRequest.Message], holding: String? = nil, before: [String] = [],
                 after: [String] = [], editor: Step? = nil, typed: String? = nil, bridge: MasterBridge, approve: @MainActor (Step) async -> Bool, hold: @MainActor (String) -> Void = { _ in },
                 previousTest: Interaction.TestRun? = nil, tested: @MainActor (Interaction.TestRun) -> Void = { _ in },
                 decided: @MainActor (String, String, Date) -> Void = { _, _, _ in }, did: @MainActor (String) -> Void = { _ in },
                 progress: (String) -> Void) async throws -> (String, Step) {
        guard let goal = task.goal, let key = config?.plannerKey, let planner = config?.planner else {
            throw MasterError("Choose a planning model in Settings → Bob Master.")
        }
        let target = task.target
        guard permits(target) else { throw MasterError("Choose Bob → Allow an app first.") }
        let models = [planner, config?.verifier].compactMap { $0 }.joined(separator: " + ")
        let consent = Step(kind: "inspect", target: target, control: models, value: nil, ifMissing: nil, goal: key)
        guard await approve(consent) else { throw CancellationError() }
        try Task.checkCancellation()
        try bridge.prepare(warm: true)
        defer { if !Task.isCancelled { bridge.discardPrepared() } }
        try await openForTask(target)
        let guiding = task.kind == "guide"
        if !guiding && !Step.Browser.supports(target) { try await focusWorkWindow(target) }
        // Bob asks a browser to let the page be pressed (see readPage) and takes that back when the work is done,
        // unless something else, such as VoiceOver, had asked before.
        let browser = Step.Browser.supports(target) ? AXUIElementCreateApplication(try processID(window(for: target))) : nil
        let assisted = browser.map { (try? attribute($0, "AXEnhancedUserInterface")) as? Bool == true } ?? true
        defer {
            if let browser, !assisted { _ = AXUIElementSetAttributeValue(browser, "AXEnhancedUserInterface" as CFString, kCFBooleanFalse) }
        }
        var snapshot = try await observe(target)
        var before = before
        if let editor, editor.kind == "menu", editor.target == target, browser == nil, !guiding {
            progress(editor.progress)
            do {
                snapshot = try await openEditor(editor, from: snapshot, approve: approve, did: did)
                before.append("A new editor is open. Use this editor for the requested text. Do not open another.")
            } catch let missing as FlowUnavailable {
                progress(missing.why)
            }
        }
        var sourceWindow: AXUIElement?
        // A tab that has just come forward shows its page a moment later, and until then the window holds only the
        // browser's own controls: nothing of what the person asked for. Bob looks again a few times.
        if browser != nil {
            for wait in [300, 600, 1000, 1500] where snapshot.page == nil {
                try await Task.sleep(for: .milliseconds(wait))
                snapshot = try await observe(target)
            }
        }
        // A menu Bob opened on an item stays on the screen when the work stops short of an answer. Bob closes it.
        var answered = false
        defer {
            if !guiding, !answered, browser == nil, snapshot.menu == nil, let entry = snapshot.controls.firstIndex(where: { $0.role == "AXMenuItem" }) {
                _ = AXUIElementPerformAction(snapshot.elements[entry], kAXCancelAction as CFString)
            }
        }
        let initialLabels = Set(snapshot.controls.map(\.label))
        var completed: [Interaction.Attempt] = [], route: [RouteAction] = []
        var inputs = Set<String>(), replay = guiding ? [] : task.route ?? []
        // The way through a web page belongs to its website: on a page of another site the work is decided anew.
        let site = snapshot.page?.host
        if browser != nil, task.site != site { replay.removeAll() }
        // The text Bob holds for the planner: what it came with, or what it collected in this window.
        var held = holding ?? ""
        let appName = NSWorkspace.shared.urlForApplication(withBundleIdentifier: target)?.deletingPathExtension().lastPathComponent
        var visual = false, refreshed = false, waits = 0
        // Jev never gets a picture of a browser window.
        let looks = sight != nil && !Step.Browser.supports(target)
        // The person's answer counts only while Bob may still work in the app with the same models.
        func confirm(_ action: Step) async throws -> Bool {
            guard await approve(action) else { return false }
            let latest = try await bridge.request(.init(op: "config")).config
            guard latest?.permits(target) == true, latest?.plannerKey == key else {
                throw MasterError("App access or planner changed. Stopped before acting.")
            }
            return true
        }
        while true {
            if try await checkpoint() {
                snapshot = try await observe(target, visual: visual)
                replay.removeAll()
            }
            let decision: AppDecision
            // The action of the kept route that this decision repeats.
            var kept: RouteAction? = nil
            if let action = replay.first?.resolve(snapshot.controls, value: task.value) {
                decision = action
                kept = replay.removeFirst()
            } else if !visual && snapshot.controls.isEmpty {
                decision = .init(kind: browser == nil ? "look" : "wait", index: nil, value: nil, reply: nil)
            } else {
                replay.removeAll()
                progress("Checking \(target) · \(snapshot.controls.count) controls…")
                let began = Date()
                var interaction = Interaction(visual: visual, sight: looks ? true : nil, appName: appName, target: target, goal: goal,
                                              plannerKey: key, history: history,
                                              controls: snapshot.controls, completed: completed,
                                              replayed: route == task.route && task.partial != true,
                                              newVisibleText: Array(snapshot.controls.filter {
                                                  $0.role == "AXStaticText" && !initialLabels.contains($0.label)
                                              }.map(\.label).prefix(120)))
                var unseen = "no picture"
                let shot = await picture(of: snapshot.window, in: target, missing: { unseen += ": " + $0 })
                interaction.image = shot.flatMap { Sight.jpeg(Sight.plannerImage($0))?.base64EncodedString() }
                if guiding {
                    interaction.guidance = true
                    let app = AXUIElementCreateApplication(try processID(snapshot.window))
                    if let focused = try attribute(app, kAXFocusedUIElementAttribute) {
                        interaction.focus = snapshot.elements.firstIndex { CFEqual($0, focused) }
                    }
                }
                interaction.site = snapshot.page?.host
                if let previousTest, !completed.isEmpty {
                    interaction.repeatedTest = previousTest == Interaction.TestRun(target: target, site: interaction.site, completed: completed)
                }
                interaction.holding = held.isEmpty ? nil : held
                // The helper counts in UTF-16 units.
                // A built-in search may lead into work in this window. Tell the planner only what Bob typed
                // and the app still confirms, never the contents of an unrelated search field.
                if let typed, completed.isEmpty {
                    for (control, field) in zip(snapshot.controls, snapshot.elements) where control.role == "AXSearchField" {
                        if try Self.holds(attribute(field, kAXValueAttribute) as? String, typed) {
                            interaction.searched = typed
                            break
                        }
                    }
                }
                interaction.before = before.isEmpty ? nil : before.suffix(16).map { String(decoding: $0.utf16.prefix(600), as: UTF16.self) }
                interaction.after = after.isEmpty ? nil : after.prefix(16).map { String(decoding: $0.utf16.prefix(600), as: UTF16.self) }
                let response = try await bridge.request(.init(op: "interact", interaction: interaction))
                if let choice = response.decision {
                    let what = [choice.kind, choice.index.flatMap { snapshot.controls.indices.contains($0) ? snapshot.controls[$0].label : nil },
                                choice.value.map { "“" + $0.prefix(80) + "”" }].compactMap { $0 }.joined(separator: " · ")
                    decided(what, "\(planner) · \(snapshot.controls.count) controls · \(shot == nil ? unseen : "with a picture")", began)
                }
                if try await checkpoint() {
                    snapshot = try await observe(target, visual: visual)
                    continue
                }
                guard var choice = response.decision else { throw MasterError("No action returned.") }
                // Every action the planner chose carries its mark, so the route Bob keeps says where to ask again.
                choice.irreversible = choice.irreversible ?? false
                decision = choice
            }
            if guiding {
                guard decision.kind == "guide", let reply = decision.reply, let guide else {
                    throw MasterError("No guidance available for this window.")
                }
                let rect = try guidanceTarget(decision.index, in: snapshot, target: target)
                guide.show(rect, title: "Bob Master · Guidance", text: reply)
                return (reply, task)
            }
            if decision.kind == "report", let reply = decision.reply {
                // A test has to look at the result again next time. Never turn its actions into a shortcut.
                tested(Interaction.TestRun(target: target, site: snapshot.page?.host, completed: completed))
                if !after.isEmpty { hold(reply) }
                return (reply, Step(kind: "operate", target: target, control: nil, value: nil, ifMissing: nil, goal: goal))
            }
            if decision.kind == "done", let reply = decision.reply {
                answered = true
                // A way through a browser window is kept only with the website it belongs to.
                return (reply, learn(task, route: browser != nil && site == nil ? [] : route, inputs: inputs, site: site))
            }
            if decision.kind == "look" {
                // A page is read from its own controls and, with a planner that reads pictures, seen in a picture.
                if browser != nil { throw MasterError("Nothing on this page or in the browser matches.") }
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
            if decision.kind == "blocked", let reply = decision.reply {
                // A form can outlive its submit button until results arrive. Recheck a changed page
                // without repeating the action. A native app needs a newly visible editor.
                if completed.last?.kind == "press", waits == 0 {
                    waits += 1
                    var ready = false
                    for delay in [150, 350, 700] {
                        try await Task.sleep(for: .milliseconds(delay))
                        try await checkpoint()
                        let next = try await observe(target, visual: visual)
                        let changed = browser == nil ? next.newEditor(since: snapshot)
                            : next.page != snapshot.page || next.controls != snapshot.controls
                        if changed { snapshot = next; ready = true; break }
                    }
                    if ready { continue }
                }
                if reply.utf16.count <= 240 { guide?.show(nil, title: "Bob Master · Paused", text: reply) }
                throw MasterError(reply)
            }
            if decision.kind == "wait" {
                // Wait without repeating an action. A native view can briefly lose its labels while it updates.
                guard waits < 3 else { throw MasterError("Still waiting for a result. Check the window before continuing.") }
                waits += 1
                progress(snapshot.page == nil ? "Waiting for the app…" : "Waiting for the page…")
                try await Task.sleep(for: .milliseconds(1500))
                let next = try await observe(target, visual: visual)
                if let last = completed.last, !last.changed, next.controls != snapshot.controls {
                    var updated = Interaction.Attempt(kind: last.kind, label: last.label, changed: true)
                    updated.recordChanges(from: snapshot.controls, to: next.controls)
                    completed[completed.count - 1] = updated
                }
                snapshot = next
                continue
            }
            let invalid = MasterError("Stopped before an invalid or excess action.")
            guard completed.count < (snapshot.page == nil ? AppControl.mostActions : AppControl.mostPageActions) else { throw invalid }
            if decision.kind == "collect" {
                progress(browser == nil ? "Reading this window…" : "Reading this page…")
                // A browser window gives its page alone, never its tabs or its address field.
                held = try await browser == nil ? collectText(snapshot.window, in: target)
                    : collectPage(snapshot, links: decision.links, goal: goal, key: key, bridge: bridge)
                hold(held)
                completed.append(.init(kind: "collect", label: browser == nil ? "Window text" : decision.links == nil ? "Page text" : "Page links",
                                       changed: true))
                continue
            }
            let control: AppControl
            var next: AppWindow
            var attempt: Interaction.Attempt
            do {
                if decision.kind == "find" {
                    guard looks, let sight, let wanted = decision.value else { throw invalid }
                    control = .init(role: "Sight", label: wanted, actions: [], state: nil)
                    progress("Looking for \(wanted)…")
                    (next, attempt) = try await press(wanted, with: sight, in: snapshot, visual: visual, goal: goal, target: target,
                                                      key: key, bridge: bridge, approve: confirm)
                } else {
                    guard let index = decision.index, snapshot.controls.indices.contains(index) else { throw invalid }
                    control = snapshot.controls[index]
                    progress("\(decision.kind.capitalized) · \(control.label)")
                    try bridge.prepare()
                    (next, attempt) = try await apply(decision, in: snapshot, visual: visual, goal: goal, target: target, holding: held, approve: confirm)
                }
            } catch ObservationError.stale where !refreshed {
                refreshed = true
                replay.removeAll()
                progress("The window changed. Checking again…")
                snapshot = try await observe(target, visual: visual)
                continue
            }
            // The planner sees that nothing changed and may choose another way, once.
            guard attempt.changed || completed.last?.changed != false else {
                throw MasterError("No change after \(control.label). Check the app before retrying.")
            }
            // The helper counts in UTF-16 units, and a text it typed can be longer than a kept action may hold.
            let typed = RouteAction.typing.contains(decision.kind) ? decision.value.map { String(decoding: $0.utf16.prefix(4000), as: UTF16.self) } : nil
            // A control that sends, deletes or pays by its own name is marked as one, whatever the planner said of it:
            // a kept route ends before such an action.
            var pressed = Step(kind: decision.kind, target: target, control: "\(control.role) · \(control.label)", value: nil, ifMissing: nil)
            if Step.pays(on: snapshot.page) { pressed.paying = true }
            route.append(kept ?? .init(kind: decision.kind, role: control.role, label: control.label, state: control.state,
                                       irreversible: pressed.approvalFamily == nil ? decision.irreversible : true, value: typed))
            if let value = decision.value { inputs.insert(value) }
            // Closing an editor can give the keyboard to a different background window. Verify the change
            // in the window that opened the editor. Never raise it over a new dialog or an explicit switch.
            if browser == nil, !CFEqual(snapshot.window, next.window) {
                let closed = next.windows.contains { CFEqual($0, next.window) } && !next.windows.contains { CFEqual($0, snapshot.window) }
                if closed, let index = snapshot.elements.firstIndex(where: { CFEqual($0, snapshot.window) }) {
                    attempt.closedWindow = snapshot.controls[index].label
                }
                if closed, let sourceWindow, decision.kind != "raise", snapshot.canRaise(next.window),
                   next.canRaise(sourceWindow), try await !checkpoint() {
                    try await focusWorkWindow(target, returningTo: sourceWindow)
                    next = try await observe(target, visual: visual)
                }
                sourceWindow = next.canRaise(snapshot.window) && !snapshot.canRaise(next.window) ? snapshot.window : nil
            }
            if attempt.changed { attempt.recordChanges(from: snapshot.controls, to: next.controls) }
            completed.append(attempt)
            did("Done in this app: " + [decision.kind, control.label, decision.value.map { "“" + $0.prefix(80) + "”" }].compactMap { $0 }
                .joined(separator: " · "))
            snapshot = next
            // A page may change under each action, so each one gets its own second look and its own waits.
            waits = 0
            if next.page != nil { refreshed = false }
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

    // A menu title without the dots that mark a dialog, without the invisible marks some apps put before it, and with
    // a plain apostrophe.
    nonisolated static func plainTitle(_ title: String) -> String {
        String(String.UnicodeScalarView(title.unicodeScalars.filter { $0.properties.generalCategory != .format }))
            .replacingOccurrences(of: #"\s*(?:…|\.\.\.)$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: "’", with: "'").trimmingCharacters(in: .whitespaces)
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
            let items = try attribute(holder, kAXChildrenAttribute) as? [AXUIElement] ?? []
            let exact = try items.filter { try attribute($0, kAXTitleAttribute) as? String == name }
            // A built-in flow names a command the way it is said: "Settings" for "Settings…", "Mute Audio" for "Mute audio".
            let said = Self.plainTitle(name).lowercased()
            let named = exact.isEmpty ? try items.filter {
                (try attribute($0, kAXTitleAttribute) as? String).map { Self.plainTitle($0).lowercased() } == said
            } : exact
            // A menu can list a command twice, once for each state of the Option key.
            guard let found = try named.first(where: { try attribute($0, kAXEnabledAttribute) as? Bool != false }) ?? named.first else { return nil }
            guard let inner = (try attribute(found, kAXChildrenAttribute) as? [AXUIElement])?.first else {
                return depth == names.count - 1 ? found : nil
            }
            holder = inner
        }
        return nil
    }

    // The running app a command reaches without coming forward.
    private func behind(_ id: String) throws -> NSRunningApplication? {
        guard permits(id) else { throw MasterError("Could not find the requested app. Check its name and desktop permissions.") }
        guard AXIsProcessTrusted() else { throw MasterError("Grant Bob Master Accessibility access in System Settings.") }
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: id).filter { !$0.isTerminated }
        guard running.count == 1 else { return nil }
        try Self.checkApp(id, url: running[0].bundleURL)
        return running[0]
    }

    // The app in front and ready for a command. One that had to be started is given time to show its window: keys
    // and menu commands sent before that are lost.
    func ready(_ id: String) async throws -> NSRunningApplication {
        let started = NSRunningApplication.runningApplications(withBundleIdentifier: id).allSatisfy(\.isTerminated)
        let app = try await front(id)
        guard started else { return app }
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.15)
        for _ in 0..<60 where (try? attribute(root, kAXFocusedWindowAttribute)) == nil {
            try Task.checkCancellation()
            try await Task.sleep(for: .milliseconds(100))
        }
        try await Task.sleep(for: .milliseconds(400))
        return app
    }

    // Chooses a command from an app's menus. A built-in flow may name it under several paths, one for each version
    // of the app, and the first one the app has counts. It may also name the shortcut to press when the menus hold
    // none of them, what to say then, and that the command works with the app behind the others.
    func chooseMenu(_ step: Step, approve: @MainActor (Step) async -> Bool) async throws -> String {
        guard let first = step.control else { throw MasterError("Name the menu command.") }
        let paths = [first] + (step.options ?? [])
        let waiting = step.stay == true ? try behind(step.target) : nil
        let app: NSRunningApplication
        if let waiting { app = waiting } else { app = try await ready(step.target) }
        let name = app.localizedName ?? step.target
        // A command that is switched off counts only when no other path has one that is on.
        func entry() throws -> (item: AXUIElement, path: String, enabled: Bool)? {
            var off: (item: AXUIElement, path: String, enabled: Bool)?
            for path in paths {
                guard let item = try menuEntry(path, pid: app.processIdentifier) else { continue }
                if try attribute(item, kAXEnabledAttribute) as? Bool != false { return (item, path, true) }
                off = off ?? (item, path, false)
            }
            return off
        }
        // An app that has just come forward enables its commands a moment later.
        if waiting == nil { for _ in 0..<8 where (try? entry())?.enabled != true { try await Task.sleep(for: .milliseconds(100)) } }
        guard let found = try entry() else {
            if let keys = step.value { return try await pressKeys(keys, in: waiting == nil ? app : try await front(step.target)) }
            if let missing = step.ifMissing { return missing }
            throw FlowUnavailable(why: "\(name) has no “\(step.commandName)” in its menus right now.")
        }
        let command = found.path.components(separatedBy: " → ").last!
        let off = MasterError("“\(command)” is not available in \(name) right now.")
        guard found.enabled else {
            if let missing = step.ifMissing { return missing }
            throw off
        }
        guard await approve(Step(kind: "menu", target: step.target, control: found.path, value: nil, ifMissing: nil)) else { throw CancellationError() }
        try Task.checkCancellation()
        // The menus may have changed while Bob waited for an answer.
        guard let now = try entry(), now.enabled else { throw off }
        var result = AXUIElementPerformAction(now.item, kAXPressAction as CFString)
        // An app that does not take the command from behind takes it in front.
        if waiting != nil, result != .success, result != .cannotComplete {
            _ = try await front(step.target)
            guard let again = try entry(), again.enabled else { throw off }
            result = AXUIElementPerformAction(again.item, kAXPressAction as CFString)
        }
        switch result {
        case .success: return "Chose \(command) in \(name)."
        // A command that opens a dialog answers only when the dialog closes.
        case .cannotComplete: return "Chose \(command) in \(name). \(name) has not finished it yet."
        default: throw MasterError("\(name) did not accept “\(command)”.")
        }
    }

    // Presses a shortcut in one app. The keys go to that app alone, and only while it is in front.
    func pressKeys(_ chord: String, in app: NSRunningApplication) async throws -> String {
        guard let keys = Shortcut.keys(chord) else { throw MasterError("Unknown shortcut.") }
        let name = app.localizedName ?? "the app"
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else {
            throw MasterError("Bring \(name) forward and ask again.")
        }
        try Task.checkCancellation()
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: keys.code, keyDown: down) else {
                throw MasterError("Could not create the key press.")
            }
            event.flags = keys.flags
            post(event, to: app.processIdentifier)
        }
        // Bob cannot see what a shortcut did, so it says what it pressed.
        return "Pressed \(Step.shortcutName(chord)) in \(name)."
    }

    // A command can toggle a second search bar while the first keeps the keyboard. Reuse the named
    // editable search field if present. Never type into a different field merely because it has focus.
    private func namedSearch(_ name: String, in target: String) async throws -> AXUIElement? {
        let window = try await observe(target)
        var match: AXUIElement?
        for (control, item) in zip(window.controls, window.elements) where control.role == "AXSearchField" && control.actions.contains("set") {
            guard let title = try names(item, role: control.role).first, Self.plainTitle(title) == name else { continue }
            guard match == nil else { throw MasterError("Several search fields have that name. No text was entered.") }
            match = item
        }
        return match
    }

    private func typeInFocusedField(_ text: String, field: AXUIElement, app: String) async throws {
        if let old = try attribute(field, kAXValueAttribute) as? String, !old.isEmpty {
            var all = CFRange(location: 0, length: old.utf16.count)
            guard let range = AXValueCreate(.cfRange, &all),
                  AXUIElementSetAttributeValue(field, kAXSelectedTextRangeAttribute as CFString, range) == .success else {
                throw FlowUnavailable(why: "Could not replace what the field in \(app) holds.")
            }
        }
        try await typeText(text, into: field)
    }

    // Types into the field a command puts the keyboard focus in: a search field, a quick switcher, a "go to" box.
    // Bob types only once the command has moved the focus into a field of one line, so the words never land in a
    // document or in a message. Return follows only where it looks something up.
    func typeInField(_ step: Step, approve: @MainActor (Step) async -> Bool) async throws -> String {
        guard let text = step.value, !text.isEmpty, let via = step.control else { throw MasterError("Nothing to type.") }
        let app = try await ready(step.target), name = app.localizedName ?? step.target
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.3)
        // An app built on a web engine says where the keyboard focus is only once it is asked to.
        _ = AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        func focused() -> AXUIElement? {
            guard let item = try? attribute(root, kAXFocusedUIElementAttribute), CFGetTypeID(item) == AXUIElementGetTypeID() else { return nil }
            return unsafeBitCast(item, to: AXUIElement.self)
        }
        let before = focused()
        var found: (field: AXUIElement, role: String)?
        if let label = step.searchField, let field = try await namedSearch(label, in: step.target) {
            found = (field, "AXSearchField")
        } else if Shortcut.keys(via) != nil {
            _ = try await pressKeys(via, in: app)
        } else {
            var command = Step(kind: "menu", target: step.target, control: via, value: nil, ifMissing: nil)
            command.options = step.options
            _ = try await chooseMenu(command, approve: approve)
        }
        for _ in 0..<(step.searchField == nil ? 20 : 4) where found == nil {
            try Task.checkCancellation()
            try await Task.sleep(for: .milliseconds(100))
            if let label = step.searchField {
                if let field = try await namedSearch(label, in: step.target) { found = (field, "AXSearchField") }
                continue
            }
            guard let now = focused(), let raw = try? attribute(now, kAXRoleAttribute) as? String else { continue }
            let role = AppControl.effectiveRole(raw, subrole: try attribute(now, kAXSubroleAttribute) as? String)
            guard ["AXTextField", "AXSearchField", "AXComboBox"].contains(role) else { continue }
            if role == "AXSearchField" || before.map({ !CFEqual($0, now) }) != false { found = (now, role) }
        }
        let shown = "“" + String(text.prefix(60)) + "”"
        guard let (field, role) = found else { throw FlowUnavailable(why: "\(name) showed no field to type \(shown) in.") }
        if step.searchField != nil {
            try await typeOver(field, with: text)
        } else {
            try await typeInFocusedField(text, field: field, app: name)
        }
        if role == "AXSearchField" {
            guard try await settles(page: true, { try Self.holds(attribute(field, kAXValueAttribute) as? String, text) }) else {
                throw Self.notTyped
            }
        }
        guard step.submit == true else { return "Typed \(shown) in \(name)." }
        let label = ((try? names(field, role: role)) ?? []).joined(separator: " ")
        guard !Step.sendsOnReturn(role: role, name: label) else {
            return "Typed \(shown) in \(name). Return there may send it, so pressing it is yours."
        }
        // A list of matches under the field fills in a moment after the last key.
        try await Task.sleep(for: .milliseconds(400))
        try sendInput("returnKey", window: try window(for: step.target), element: field, visual: nil)
        return "Entered \(shown) in \(name)."
    }

    // Opens a link in the app it belongs to: a search in Spotify, a meeting in Zoom, a place in Maps. Only the apps'
    // own links, never a web address or a file.
    func openLink(_ step: Step) async throws -> String {
        guard let text = step.value, let link = URL(string: text), let scheme = link.scheme?.lowercased(), Step.linkSchemes.contains(scheme) else {
            throw MasterError("Bob does not open that kind of link.")
        }
        guard permits(step.target), let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: step.target) else {
            throw MasterError("Could not find the requested app. Check its name and desktop permissions.")
        }
        try Self.checkApp(step.target, url: app)
        let name = app.deletingPathExtension().lastPathComponent
        let types = Bundle(url: app)?.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]] ?? []
        guard types.contains(where: { ($0["CFBundleURLSchemes"] as? [String] ?? []).contains { $0.lowercased() == scheme } }) else {
            throw FlowUnavailable(why: "\(name) on this Mac does not open such links.")
        }
        try Task.checkCancellation()
        _ = try await NSWorkspace.shared.open([link], withApplicationAt: app, configuration: .init())
        return "Opened it in \(name)."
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

// A shortcut of a built-in flow, such as "cmd+shift+p": the key to press and the keys to hold with it.
enum Shortcut {
    private static let modifiers: [String: CGEventFlags] = ["cmd": .maskCommand, "ctrl": .maskControl, "opt": .maskAlternate, "shift": .maskShift]
    // Keys that sit in the same place on every keyboard. Real arrow and function keys carry these marks too.
    private static let placed: [String: (code: Int, marks: CGEventFlags)] = [
        "space": (kVK_Space, []), "tab": (kVK_Tab, []), "escape": (kVK_Escape, []),
        "left": (kVK_LeftArrow, [.maskSecondaryFn, .maskNumericPad]), "right": (kVK_RightArrow, [.maskSecondaryFn, .maskNumericPad]),
        "up": (kVK_UpArrow, [.maskSecondaryFn, .maskNumericPad]), "down": (kVK_DownArrow, [.maskSecondaryFn, .maskNumericPad]),
        "f1": (kVK_F1, .maskSecondaryFn), "f2": (kVK_F2, .maskSecondaryFn), "f3": (kVK_F3, .maskSecondaryFn), "f4": (kVK_F4, .maskSecondaryFn),
        "f5": (kVK_F5, .maskSecondaryFn), "f6": (kVK_F6, .maskSecondaryFn), "f7": (kVK_F7, .maskSecondaryFn), "f8": (kVK_F8, .maskSecondaryFn),
        "f9": (kVK_F9, .maskSecondaryFn), "f10": (kVK_F10, .maskSecondaryFn), "f11": (kVK_F11, .maskSecondaryFn), "f12": (kVK_F12, .maskSecondaryFn),
    ]
    static let signs: [String: Character] = ["comma": ",", "period": ".", "slash": "/", "backslash": "\\", "minus": "-", "equal": "=",
                                             "semicolon": ";", "quote": "'", "leftbracket": "[", "rightbracket": "]", "grave": "`"]
    // Where a U.S. keyboard has each character, for a keyboard layout that cannot be read.
    private static let usual: [Character: Int] = [
        "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F, "g": kVK_ANSI_G,
        "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N,
        "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U,
        "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y, "z": kVK_ANSI_Z, "0": kVK_ANSI_0, "1": kVK_ANSI_1,
        "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4, "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8,
        "9": kVK_ANSI_9, ",": kVK_ANSI_Comma, ".": kVK_ANSI_Period, "/": kVK_ANSI_Slash, "\\": kVK_ANSI_Backslash,
        "-": kVK_ANSI_Minus, "=": kVK_ANSI_Equal, ";": kVK_ANSI_Semicolon, "'": kVK_ANSI_Quote, "[": kVK_ANSI_LeftBracket,
        "]": kVK_ANSI_RightBracket, "`": kVK_ANSI_Grave,
    ]

    // The key that gives a character while Command is held, on the keyboard layout in use: "z" sits elsewhere on a
    // German keyboard, and a Hebrew one gives Latin letters with Command.
    @MainActor static func key(for character: Character) -> CGKeyCode? {
        let usual = usual[character].map { CGKeyCode($0) }
        guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
              let property = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return usual }
        let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue() as Data
        let found = data.withUnsafeBytes { bytes -> CGKeyCode? in
            guard let layout = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return nil }
            for code in UInt16(0)..<51 {
                var dead: UInt32 = 0, length = 0
                var typed = [UniChar](repeating: 0, count: 4)
                guard UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), UInt32(cmdKey >> 8) & 0xFF, UInt32(LMGetKbdType()),
                                     OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, typed.count, &length, &typed) == noErr, length == 1 else { continue }
                if String(utf16CodeUnits: typed, count: 1).lowercased() == String(character) { return CGKeyCode(code) }
            }
            return nil
        }
        return found ?? usual
    }

    @MainActor static func keys(_ chord: String) -> (code: CGKeyCode, flags: CGEventFlags)? {
        let parts = chord.split(separator: "+", omittingEmptySubsequences: false).map(String.init)
        guard parts.count >= 2, let last = parts.last else { return nil }
        var flags: CGEventFlags = []
        for part in parts.dropLast() {
            guard let held = modifiers[part] else { return nil }
            flags.insert(held)
        }
        // With Command or Control a key is a command wherever the keyboard focus is, and never text.
        guard flags.contains(.maskCommand) || flags.contains(.maskControl) else { return nil }
        if let key = placed[last] { return (CGKeyCode(key.code), flags.union(key.marks)) }
        guard let character = signs[last] ?? (last.count == 1 ? last.first : nil), let code = key(for: character) else { return nil }
        return (code, flags)
    }
}
