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
        // A name begins a word: "email it" and "e-mail it" name no Mail, and "knowledge" no Edge.
        func said(_ name: String, in text: String) -> Bool {
            text.range(of: #"(?<![A-Za-z])(?<!\be-)"# + NSRegularExpression.escapedPattern(for: name), options: [.regularExpression, .caseInsensitive]) != nil
        }
        // A name written as one word is heard as two: "text edit" for TextEdit.
        let heard = name.replacingOccurrences(of: #"(\p{Ll})(\p{Lu})"#, with: "$1 $2", options: .regularExpression)
        if said(name, in: text) || said(heard, in: text) { return true }
        guard let short = name.split(separator: " ").last, short.count >= 3 else { return false }
        if said(String(short), in: text) { return true }
        // Keep a candidate for export when typing doubled a letter in the app name.
        let compact = text.replacingOccurrences(of: #"(?i)(\p{L})\1+"#, with: "$1", options: .regularExpression)
        guard compact != text else { return false }
        let alias = String(short).replacingOccurrences(of: #"(?i)(\p{L})\1+"#, with: "$1", options: .regularExpression)
        return said(alias, in: compact)
    }

    // The apps on this Mac's disk. Reading them takes a tenth of a second and more, and Bob asks for them several times
    // while the person speaks, so a list serves ten seconds.
    private actor Installed {
        private var urls: [URL] = []
        private var read = Date.distantPast

        func list() -> [URL] {
            guard -read.timeIntervalSinceNow > 10 else { return urls }
            urls = []
            let files = FileManager.default
            let roots = [files.homeDirectoryForCurrentUser.appendingPathComponent("Applications"),
                         URL(fileURLWithPath: "/Applications"), URL(fileURLWithPath: "/System/Applications"),
                         URL(fileURLWithPath: "/System/Library/CoreServices/Applications")]
            for root in roots {
                guard let entries = files.enumerator(at: root, includingPropertiesForKeys: nil,
                                                    options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { continue }
                for case let url as URL in entries where url.pathExtension.lowercased() == "app" {
                    entries.skipDescendants()
                    urls.append(url)
                }
            }
            read = Date()
            return urls
        }
    }

    private static let installed = Installed()

    // Filter locally. A model never needs an inventory of installed software. `named` is every installed app the
    // request names, also the ones Bob does not work inside: their names only. `open` is the apps that are open and
    // that Bob can work inside, for the planning model: "put it in an email" names no app.
    static func available(_ config: MasterConfig?, text: String, lastApp: String?) async -> (apps: [DesktopApp], named: [String], open: [DesktopApp]) {
        let workspace = NSWorkspace.shared
        // The app the person works in. While they type to Bob, Bob is frontmost and that app still owns the menu bar.
        let front = workspace.menuBarOwningApplication?.bundleIdentifier
        let all = config?.allowAllApps ?? true
        let mentioned = await installed.list().filter { Self.mentioned($0.deletingPathExtension().lastPathComponent, in: text) }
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
    // What else the row of an entry shows, such as the size and the date of a file, or that an editor holds a text.
    var more: String?
    // What its app does with this very part, under names of its own: "Open event" for a meeting, "Archive" for a chat.
    var named: [String]?
    // Which of the window's lists the row of an entry is in, counted from the first: beside a list of emails stands one of folders. Also with the note that a list goes on.
    var list: Int?
    // The tabs, the choices and the buttons of a toolbar that stand side by side have the same number.
    var group: Int?

    static let heldText = "holds text"
    // Of the field in which an entry of a list gets another name.
    static let naming = "being renamed: Return keeps the name"
    // What a kept route compares: a text goes where it went before only when the editor is as it was then, empty or not.
    var condition: String? { state ?? (more == Self.heldText ? more : nil) }

    // The rest of a row can change every second, as in a list of processes. The entry stays the same.
    static func == (one: AppControl, other: AppControl) -> Bool {
        one.role == other.role && one.label == other.label && one.actions == other.actions && one.state == other.state && one.named == other.named
    }

    // An app gives an action of its own a name in place of one of the Mac's: "Name:Archive", with two lines for itself after it.
    static func ownName(_ action: String) -> String? {
        guard action.hasPrefix("Name:"), let line = action.dropFirst(5).split(separator: "\n").first else { return nil }
        let name = Desktop.plainTitle(String(line))
        return name.isEmpty || name.utf16.count > 60 ? nil : name
    }

    // Native controls may advertise a search field only by its subrole, even under AXStaticText.
    static func effectiveRole(_ role: String, subrole: String?) -> String {
        if role == "AXSecureTextField" || subrole == "AXSecureTextField" { return "AXSecureTextField" }
        return subrole == "AXSearchField" ? "AXSearchField" : role
    }

    static let fields = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]
    static let tabs = ["AXRadioButton", "AXTab", "AXTabButton"]
    static let unlabeledArea = "Unlabeled text area"
    // Parts of a form an app often gives no name. A person reads the text beside them.
    static let formParts = ["AXTextField", "AXComboBox", "AXPopUpButton", "AXCheckBox", "AXRadioButton", "AXSlider", "AXDateTimeArea"]

    // This text as the name of an entry of a list: the entry is chosen where its row allows that, and opened where the
    // text can do that.
    func entry(_ row: Desktop.Row, more: [String]) -> AppControl {
        AppControl(role: "AXRow", label: label, actions: actions.filter { ["press", "showMenu", "act"].contains($0) } + (row.selectable && !row.selected ? ["select"] : []),
                   state: row.selected ? "selected" : "unselected", more: more.isEmpty ? nil : String(more.joined(separator: " · ").prefix(200)), named: named)
    }

    // A name as far as the helper takes one. Outlook calls a message by its sender, its subject and its first lines.
    static func short(_ name: String) -> String {
        name.utf16.count > 320 ? String(decoding: name.utf16.prefix(319), as: UTF16.self) + "…" : name
    }

    // How far a text stands from a part of a form that it names, or nil where it names nothing there: a text stands before
    // or above a field, and after a box to tick or before it.
    static func distance(from text: CGRect, to part: CGRect, box: Bool) -> CGFloat? {
        let sameRow = min(text.maxY, part.maxY) - max(text.minY, part.minY) > min(text.height, part.height) / 2
        let before = part.minX - text.maxX, after = text.minX - part.maxX, above = part.minY - text.maxY
        if box, sameRow, (-4...40).contains(after) { return after }
        if sameRow, (-4...160).contains(before) { return before + (box ? 40 : 0) }
        return !box && (-4...24).contains(above) && abs(text.minX - part.minX) < 30 ? above + 40 : nil
    }

    // The most controls of one window that go to the planner, and the most the helper takes with the other windows of the
    // app, the parts named by a text beside them and the text read off a picture.
    static let most = 200, mostSent = 240
    // A page of a browser is read further down than its window shows, so its list ends sooner.
    static let mostOfPage = 160
    // The most switched off parts that are listed side by side. The days of a small month calendar would take the room of the rest.
    static let mostOff = 8
    // A browser's own buttons and tabs take at most this many places. The page it shows gets the rest.
    static let browserOwn = 40
    // The controls at the top of a page stay listed wherever the page is scrolled to: a site keeps its search there.
    static let pageTop = 15
    // The most actions in one piece of work.
    static let mostActions = 40
    static let moreBelow = "More of this page, further down", moreAbove = "More of this page, further up"
    // How another window of the app is listed, before its title.
    static let otherWindow = "Another window → "
    // How a menu that is open is listed, before its entries. It can be closed.
    static let openMenu = "The open menu"
    // What a list or a pane goes by that scrolls and has no name of its own.
    static let scrollArea = "Scroll area"
    // A list is read as far as it is on the screen, and the planner is told so.
    static let moreEntries = "Not all entries of this window's lists are shown here. Scroll or search for the others."

    static let commands = ["press": "AXPress", "confirm": "AXConfirm", "showMenu": "AXShowMenu",
                           "increment": "AXIncrement", "decrement": "AXDecrement",
                           "scrollDown": "AXScrollDownByPage", "scrollUp": "AXScrollUpByPage"]
    static let open = "AXOpen"

    // These are asked of every part of a window, several times a look. A pattern that stands in its function is prepared anew at each use: that took 34 ms for the labels of
    // one look, for each of these questions, and takes less than one now.
    private static let goingOn = pattern(#"\d+(?::\d{2})+|\d+(?:[.,]\d+)*\s?(?:%|(?:[KMGTP]?i?B|bytes?)(?:/s)?\b)"#)
    private static let secrets = pattern(#"password|passcode|secret|api[_ -]?key|token|verification code|credit card|card number|security code|\bcvv\b|\bcvc\b"#)
    private static let place = #/ · (?:top|middle|bottom) (?:left|center|right)(?: \d+)?$/#
    private static let code = #/[A-Z0-9]+(?:_[A-Z0-9]+)+/#
    private static func pattern(_ text: String) -> NSRegularExpression { try! NSRegularExpression(pattern: text, options: .caseInsensitive) }

    // The label without what goes on by itself: a playing time, a clock, a percentage or an amount of data.
    var steady: String { Self.goingOn.stringByReplacingMatches(in: label, range: NSRange(location: 0, length: label.utf16.count), withTemplate: "") }

    // The label without its figures.
    var words: String { label.filter { !$0.isNumber } }

    // Whether this text says what the controls beside it act on. A figure alone does not, unless it is a price: a load or
    // a counter changes by itself, in some windows every second.
    var caption: Bool { role == "AXStaticText" && label != Self.moreEntries && steady.contains { $0.isLetter || $0.isCurrencySymbol } }

    // Whether only its place in the window tells this control from others of the same name, see `nameDuplicates`.
    var placed: Bool { label.contains(Self.place) }

    // Whether this control still goes by the name it has now. The list puts the section before a name, and the place
    // after one that several controls share.
    func goes(by name: String) -> Bool { (" → " + steady + " · ").contains(" → " + name + " · ") }

    // Whether this is the button `other` still, pressed another time. "Next month, May 2027" names another month after
    // each press. A "Next" that has become "Finish" does something else.
    func sameButton(as other: AppControl) -> Bool {
        func first(_ label: String) -> Substring? { label.components(separatedBy: " → ").last!.split { !$0.isLetter }.first }
        return role == other.role && first(label) == first(other.label)
    }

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

    // Whether a name is one that only the app's makers use, such as "AX_CURSOR_SIZE".
    static func coded(_ name: String) -> Bool { name.wholeMatch(of: code) != nil }

    static func sensitive(_ labels: [String]) -> Bool { labels.contains { secret(in: $0) != nil } }
    private static func secret(in text: String) -> Range<String.Index>? {
        secrets.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)).flatMap { Range($0.range, in: text) }
    }

    // The text of an entry of a list as far as Bob may read it: a receipt that says "credit card" in its first lines still has a sender, a subject and a day. A code can stand
    // right before its word, so the part before that one goes too. Of 1,496 emails about invoices Bob had left out 50 for such a word.
    static func open(_ text: String) -> String? {
        guard let word = secret(in: text) else { return text }
        let before = text[..<word.lowerBound].split(omittingEmptySubsequences: false) { ",\n".contains($0) }.dropLast(2).joined(separator: ",")
        return before.contains(where: \.isLetter) ? before : nil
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
    // The text names somebody in a field for people.
    var people: Bool? = nil

    static let typing = ["set", "add"], sliding = ["increment", "decrement"]

    func resolve(_ controls: [AppControl], value: String?) -> AppDecision? {
        // A route kept before the mark existed may hold a press that cannot be taken back. The planner decides it anew.
        guard irreversible != nil || !["press", "act", "confirm", "returnKey"].contains(kind) else { return nil }
        // A control named after words of the request is the one control of its role whose name holds them.
        let matches = controls.indices.filter {
            controls[$0].role == role && (named == true ? Self.holds(controls[$0].label, words: label) : controls[$0].label == label)
        }
        // An action of the app's own is kept by its name, and where a slider went by its number.
        let text = Self.typing.contains(kind) ? self.value ?? value : kind == "act" || Self.sliding.contains(kind) ? self.value : nil
        // Not every part that is not selected says so, and routes kept by earlier versions name them all "unselected".
        let told = { (state: String?) in state == "unselected" ? nil : state }
        guard matches.count == 1, let index = matches.first, told(controls[index].condition) == told(state),
              controls[index].actions.contains(kind), text != nil || !(Self.typing + ["act"]).contains(kind) else { return nil }
        return AppDecision(kind: kind, index: index, value: text, reply: nil, irreversible: irreversible, people: people)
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
    // The planning model may answer with moves by what it sees in the picture. `bySight`: only the picture shows what is in this window.
    var moves: Bool? = nil
    var bySight: Bool? = nil
    // The place of the last of them, enlarged, when they changed nothing, and which part of the picture it is: its left, top, right and bottom edge.
    struct Detail: Encodable {
        let image: String
        let part: [Int]
    }
    var detail: Detail? = nil
    // What Bob read in the picture himself. The helper takes a list for each: the text and the middle of its place, from 0 to 1000 across and down.
    struct Reading: Encodable {
        let text: String
        let x, y: Int
        func encode(to encoder: Encoder) throws {
            var list = encoder.unkeyedContainer()
            try list.encode(text)
            try list.encode(x)
            try list.encode(y)
        }
    }
    var texts: [Reading]? = nil
    // What a box over the window asks the person and the buttons that answer it, by their places in the list. `fills` takes what is in its fields.
    struct Box: Encodable {
        let question: Int
        let answers: [Int]
        let fills: Int?
    }
    var box: Box? = nil
    let appName: String?
    struct Attempt: Encodable {
        let kind, label: String
        var changed: Bool
        var newLabel: String? = nil
        var closedWindow: String? = nil
        var verifiedInput: String? = nil
        // Why the action did not work.
        var problem: String? = nil
        var appeared: [String]? = nil
        // What the window no longer shows since. Not told that anything had gone, no model saw that the search was closed.
        var gone: [String]? = nil
        // Who came up to choose from for a name that was typed into a field for people.
        var offered: [String]? = nil

        // The next screen may hide the result of an earlier action. Keep a few new labels and states for
        // this interaction only, using the same controls the planner can already see. A few of each kind: with the first four
        // alone, the rows of a list that moved were all the models heard of an email that had opened.
        mutating func recordChanges(from before: [AppControl], to after: [AppControl]) {
            let earlier = Set(before.map { [$0.role, $0.label, $0.state] })
            var texts = 3, rows = 2, others = 3
            let changes = after.filter { control in
                // How many entries a list has beyond the screen is Bob's own note.
                guard control.label != AppControl.moreEntries, !earlier.contains([control.role, control.label, control.state]) else { return false }
                switch control.role {
                case "AXStaticText", "AXHeading": texts -= 1; return texts >= 0
                case "AXRow": rows -= 1; return rows >= 0
                default: others -= 1; return others >= 0
                }
            }.map { control in
                let text = control.label + (control.state.map { " (\($0))" } ?? "")
                return String(decoding: text.utf16.prefix(120), as: UTF16.self)
            }
            if !changes.isEmpty { appeared = changes }
        }

        // The entries of a list and plain texts come and go with every action.
        mutating func recordChanges(from old: AppWindow, to new: AppWindow) {
            recordChanges(from: old.controls, to: new.controls)
            guard CFEqual(old.window, new.window) else { return }
            let still = Set(new.controls.map { [$0.role, $0.label] })
            let left = old.controls.filter { !still.contains([$0.role, $0.label]) && !["AXRow", "AXStaticText", "AXImage"].contains($0.role) }
            if !left.isEmpty { gone = left.prefix(4).map { String(decoding: $0.label.utf16.prefix(120), as: UTF16.self) } }
        }

        // What the planner is told about a text that was put into a field: all of it when it is short or the
        // person's own words, else its start and its length. Without it the planner cannot tell that links Bob
        // carried over are in a field whose text it does not see, and enters them again. The text Bob holds is
        // told the way the planner writes it: of a long text's start the planner read that only a part was in.
        // A short text Bob holds is no name for a part of what was typed: "OK" is in many words.
        static func entered(_ value: String, goal: String, holding: String = "") -> String {
            if goal.contains(value) || value.utf16.count <= 160 { return value }
            let named = holding.utf16.count > 80 ? value.replacingOccurrences(of: holding, with: "{{holding}}") : value
            guard named.utf16.count > 160 else { return named }
            let start = String(decoding: named.utf16.prefix(120), as: UTF16.self)
            return start + "… " + (named.contains("{{holding}}") && !start.contains("{{holding}}") ? "{{holding}} " : "")
                + "(\(value.utf16.count) characters in all, entered in full)"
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
    var completed: [Attempt]
    // How many entries of a list are marked together, also those out of view: an earlier request marked them, or the person.
    var marked: Int? = nil
    // The commands in the menus of the app, as paths: "File → Print…".
    var commands: [String]? = nil
    // This Mac writes the day of a date before its month. The helper compares the dates of a list.
    let dayFirst = DateFormatter.dateFormat(fromTemplate: "dM", options: 0, locale: .current).map { $0.prefix { $0 != "d" }.contains("M") } != true
    let replayed: Bool
    let newVisibleText: [String]
    // A picture of the window as it is now, a JPEG in base64, for a planner that reads pictures.
    var image: String? = nil
    // Text Bob holds from earlier, such as the links of a page, and what Bob already did for this request.
    var holding: String? = nil
    // That text is from an earlier request. A question about another page is not answered with it.
    var heldBefore: Bool? = nil
    var before: [String]? = nil
    var searched: String? = nil
    // That search is all the person wants, and the app may have looked in one folder alone.
    var everywhere: Bool? = nil
    // What Bob does for this request after the work in this window, in other places, and whether one of them works in a
    // window, where a text from this one can be used.
    var after: [String]? = nil
    var usedLater: Bool? = nil
    // The app opens table files, so Bob can give it a new table as a workbook.
    var tables: Bool? = nil
    // The work starts with a new email, and the app opens one that is written already.
    var mail: Bool? = nil
    // Such an email is open: the people it is for that the app has to look up by their names, and the addresses in it already.
    var people: [String]? = nil
    var addressed: [String]? = nil
    // Entering them is all there is to do: it is still empty, or the person dictates what it says.
    var onlyPeople: Bool? = nil
    // What Bob wrote in this window, as it stands there now.
    var written: String? = nil
    // Work that goes on with what the person said since: what Bob had asked them, or nothing where they spoke in the middle of it,
    // and how many of the actions in `completed` came before.
    // `words` counts the person's last words that nothing was done for yet, where that is more than one.
    struct Asked: Encodable { let question: String, after: Int, finished: Bool?, words: Int? }
    var asked: Asked? = nil
    // The site of the web page the controls are on, when the window is a browser's.
    var site: String? = nil
    // Bob goes by himself to a control he knows that is not in view, see `Way`.
    var goes: Bool? = nil
    // A tour of the app, by a name of its own, see `tour`. `over`: something came up over the window the tour is in. `ownWindow`: this window is Bob's, new and empty.
    // `handsOff`: the person has taken the mouse. `ticked`: which of the commands stand with a check mark.
    var learns: String? = nil
    var over: Int? = nil
    var ownWindow: Bool? = nil
    var handsOff: Bool? = nil
    var ticked: [String]? = nil
}

// Work in a window as it was when the person's words stopped it, or when it ended with a question to them. Words that carry
// the request on go on from there.
struct OpenWork {
    let target: String, window: AXUIElement
    let completed: [Interaction.Attempt], before: [String]
    let people, addressed: [String]?
    // What Bob asked, or nothing where the words came in the middle.
    let question: String
    // It has text that Bob collected.
    let held: Bool
    // The command for a new email, while that is still being written.
    let editor: Step?
    // The text Bob wrote in it, piece by piece.
    var wrote: [String] = []
    // Everything asked for so far was done.
    var finished = false
    // How many of the person's last words the next ones stopped before anything was done for them.
    var waiting = 0
    // The window of the app it came from.
    var from: AXUIElement? = nil
}

struct AppDecision: Decodable {
    let kind: String
    let index: Int?
    let value, reply: String?
    // The planner says the action sends, deletes, pays or submits for good.
    var irreversible: Bool? = nil
    // The app asked something, and the person's own words are this answer.
    var answered: Bool? = nil
    // With "collect" on a web page: Bob keeps this many of the page's links, or with 0 every one the goal is about.
    var links: Int? = nil
    // The actions that follow from the same list, in order.
    var then: [AppDecision]? = nil
    // With "set" and "add": the text names somebody in a field for people, such as the recipients of a message.
    var people: Bool? = nil
    // With "select": the other entries that are marked together with this one. `keep`: those marked before stay so.
    var also: [Int]? = nil
    var keep: Bool? = nil
    // With "scrollDown" on an entry of a list: the entries below it are read as far as the app tells them, without a look at each page. With "scrollUp" they are read once more
    // from the top of the list.
    var whole: Bool? = nil
    // With "table": the names of its columns, and the values of each row.
    var columns: [String]? = nil
    var rows: [[String]]? = nil
    // With "draft": the subject of an email and who it is for. Its text is the `value`.
    var subject: String? = nil
    var to: [String]? = nil
    // With "moves": what to do in a window that only its picture shows.
    var moves: [Move]? = nil
    // With "command": the way to a control that is not in view and that no menu has.
    var way: Way? = nil
    // On a tour: the window that this brings is the one the tour goes on in.
    var settles: Bool? = nil
}

enum ObservationError: LocalizedError {
    case stale
    var errorDescription: String? { "The target changed again. Stopped before acting." }
}

struct AppWindow {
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
    // The part of the window that shows the page.
    var area: AXUIElement?
    // How many of the controls are the browser's own. Those of the page come after them.
    var own = 0
    // The dialog the page has open, or the sheet, popover or menu that lies over an app's window.
    var dialog: AXUIElement?
    // The rows of its lists that go by a text in them, with the part that text stands in.
    var entries: [(row: AXUIElement, name: AXUIElement)] = []
    // Whether the app told what entries out of view are, see `further`.
    var tells = false
    // Whether what Bob just typed into the app's search field has already changed the rest of the list.
    var searched = false
    // The texts seen to change by themselves since the work began. They say nothing about what a button acts on, and where
    // Bob asks the person first only their words count.
    var restless = Set<AXUIElement>()
    // When Bob had read the window, and how long that took.
    var read = ContinuousClock.now, took = Duration.zero

    // What names an entry of a list, or nil for any other control.
    func name(of row: AXUIElement) -> AXUIElement? { entries.first { CFEqual($0.row, row) }?.name }

    // The window that was in front and has closed by the next look. The one in front can be a box that hangs in another window, and no window of
    // its own: "Delete" in it closes that window.
    func closed(in next: AppWindow) -> AXUIElement? {
        let hangs = !windows.contains { CFEqual($0, window) }
        return windows.first { one in (hangs || CFEqual(one, window)) && !next.windows.contains { CFEqual($0, one) } }
    }

    func title(of window: AXUIElement) -> String? {
        elements.firstIndex { CFEqual($0, window) }.map { controls[$0].label.replacingOccurrences(of: AppControl.otherWindow, with: "") }
    }

    // The look that followed Bob's last action, a moment ago.
    var fresh: Bool { read.duration(to: .now) < .milliseconds(400) }
    // Reading the window again would hold every action up.
    var slow: Bool { took > .milliseconds(250) }

    var holdsText: Bool { controls.contains { $0.more == AppControl.heldText } }

    // A page that has its address and shows nothing yet. Many shops first check the browser that asks, for some seconds.
    // Chrome never lists the text of a PDF, so there is nothing to wait for.
    var blank: Bool { area != nil && whole.isEmpty && page?.host != nil && page?.pathExtension.lowercased() != "pdf" }

    // Whether the page in this window has begun to make way for another one: the browser's Reload has turned into Stop. The
    // page that still shows is the one the press was in, whatever changes there meanwhile: the field lost the keyboard, or
    // its list of suggestions closed. The other way round, a page that was listed while it loaded has only finished.
    func isLeft(in now: AppWindow) -> Bool {
        guard own == now.own, page == now.page else { return false }
        let changed = (0..<own).filter { controls[$0] != now.controls[$0] }
        let stops = { (control: AppControl) in control.label.localizedCaseInsensitiveContains("stop") }
        return changed.allSatisfy { controls[$0].role == "AXButton" && now.controls[$0].role == "AXButton" }
            && changed.contains { stops(now.controls[$0]) && !stops(controls[$0]) }
    }

    // Whether a press in this page has opened a tab that does not show the next page yet: an empty one, or one with a small
    // page of the browser's own, as Chrome has in its new tabs. Many shops open each of their goods in a tab.
    func opensTab(in now: AppWindow) -> Bool {
        let website = { (page: URL) in ["http", "https"].contains(page.scheme?.lowercased()) }
        guard CFEqual(window, now.window), let page, website(page) else { return false }
        guard let next = now.page, next.host != nil else { return now.whole.isEmpty }
        return !website(next)
    }

    // A new window or an inline composer must expose its own writable body. Notes shows every note in the same one: it
    // held a text, and is empty now.
    func newEditor(since old: AppWindow) -> Bool {
        let same = CFEqual(window, old.window)
        if !same && old.windows.contains(where: { CFEqual($0, window) }) { return false }
        return elements.indices.contains { index in
            let control = controls[index]
            return ["AXTextArea", "AXWebArea"].contains(control.role) &&
                (control.actions.contains("add") || control.actions.contains("set")) &&
                (!same || !old.elements.contains(where: { CFEqual($0, elements[index]) }) || old.holdsText && !holdsText)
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

    // Whether a caption or a selected row still says what it did.
    func says(_ control: AppControl, element: AXUIElement) -> Bool {
        elements.indices.contains { CFEqual(elements[$0], element) && controls[$0].steady == control.steady && controls[$0].state == control.state }
    }

    // The list without what changes by itself: a clock, a load, a count. Of the texts in `restless` only the words count.
    func settled(_ restless: Set<AXUIElement>) -> [AppControl] {
        zip(controls, elements).filter { $0.0.role != "AXStaticText" || $0.0.caption }.map { control, element in
            .init(role: control.role, label: restless.contains(element) ? control.words : control.steady, actions: control.actions, state: control.state)
        }
    }

    // Whether this look shows something else than the one before, figures aside.
    func differs(from old: AppWindow) -> Bool {
        let told = { (window: AppWindow) in window.controls.map { AppControl(role: $0.role, label: $0.words, actions: $0.actions, state: $0.state) } }
        return !CFEqual(window, old.window) || told(self) != told(old)
    }

    // The captions that say something else in `next`, though Bob did nothing: the minutes left, a line of live subtitles.
    func restless(in next: AppWindow) -> [AXUIElement] {
        zip(controls, elements).filter { $0.0.caption && !next.says($0.0, element: $0.1) }.map(\.1)
    }

    // Whether the window lists something by this name that `known` did not. Speech and a planner write a name their own way.
    func shows(_ name: String, besides known: Set<String>) -> Bool {
        let plain = { (text: String) in text.lowercased().split { !$0.isLetter && !$0.isNumber }.joined(separator: " ") }
        return controls.contains { !known.contains($0.label) && plain([$0.label, $0.more ?? ""].joined(separator: " ")).contains(plain(name)) }
    }

    // The entries to choose from that `old` did not list and that hold this name. A list that came up for it holds what the
    // app found, however it writes the name.
    func offers(_ name: String, since old: AppWindow) -> [String] {
        let known = Set(old.controls.map(\.label))
        return controls.filter { control in
            !known.contains(control.label) && control.actions.contains { ["press", "select", "click"].contains($0) }
                && (control.role == "AXMenuItem" || RouteAction.holds([control.label, control.more ?? ""].joined(separator: " "), words: name))
        }.map(\.label)
    }

    // Whether a window has come up since `old` that is not in front yet. Outlook lists an email with many attachments a moment before it brings it to the front, and Bob went on
    // in the window behind it.
    func opens(since old: AppWindow) -> Bool { windows.contains { one in !CFEqual(one, window) && !old.windows.contains { CFEqual($0, one) } } }

    // Whether something to press came up that `old` did not list.
    func offersMore(than old: AppWindow) -> Bool {
        let known = Set(old.controls.map { $0.role + "\n" + $0.label })
        return controls.contains { $0.actions.contains("press") && !known.contains($0.role + "\n" + $0.label) }
    }
}

// An action the planner decided on together with the one before it, the control it meant and the list it saw.
struct FollowUp {
    let decision: AppDecision
    let control: AppControl
    let element: AXUIElement
    let listed: [AppControl]

    // The action in the window as it is now, or nil when its control is not there the way the planner saw it. A page
    // draws a control anew after a change: one that is listed as it was, once, is that control. A button that is
    // pressed several times may count or name something else after each press, and a field can go by the text it holds.
    // Text read off a picture has no element of its own to tell that by.
    func now(in window: AppWindow, after last: AXUIElement?) -> AppDecision? {
        let same = window.elements.indices.filter { CFEqual(window.elements[$0], element) }
        let again = !same.isEmpty && control.role != "VisibleText" && last.map { CFEqual($0, element) } == true
        // In a list of rows with the same button, the second row takes the place of a first one that is done, and its
        // element too. Such a button is the one the planner meant only while the list says all it said then.
        guard again || !control.placed || window.controls.map(\.steady) == listed.map(\.steady) else { return nil }
        let found = (same.isEmpty ? Array(window.controls.indices) : same).filter {
            let now = window.controls[$0]
            return now.actions.contains(decision.kind)
                && (again && (now.sameButton(as: control) || now.role == control.role && AppControl.fields.contains(now.role))
                    || now.role == control.role && now.label == control.label && now.state == control.state)
        }
        guard found.count == 1 else { return nil }
        return AppDecision(kind: decision.kind, index: found[0], value: decision.value, reply: nil, irreversible: false, people: decision.people)
    }
}

extension Desktop {
    private func writable(_ item: AXUIElement, _ name: String) -> Bool {
        var flag = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(item, name as CFString, &flag) == .success && flag.boolValue
    }

    // The names of the actions a control takes.
    private func offered(by item: AXUIElement) -> [String] {
        var names: CFArray?
        return AXUIElementCopyActionNames(item, &names) == .success ? names as? [String] ?? [] : []
    }

    // What a control goes by: its title, description, placeholder and identifier, for a field the label linked to it, and
    // for a button without any of these its tooltip.
    private func names(_ part: Part, role: String) throws -> [String] {
        // AppKit makes up an identifier such as "_NS:188" for a view that has none.
        var labels = try [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXIdentifierAttribute]
            .compactMap { try attribute(part, $0) as? String }.filter { !$0.isEmpty && !$0.hasPrefix("_NS:") }
        if AppControl.fields.contains(role),
           let title = try attribute(part, kAXTitleUIElementAttribute), CFGetTypeID(title) == AXUIElementGetTypeID() {
            let linked = unsafeBitCast(title, to: AXUIElement.self)
            // AppKit may expose a linked title cell as AXUnknown instead of AXStaticText.
            if let role = try attribute(linked, kAXRoleAttribute) as? String,
               ["AXStaticText", "AXUnknown"].contains(role), !writable(linked, kAXValueAttribute),
               try attribute(linked, kAXSubroleAttribute) as? String != "AXSecureTextField",
               let text = try attribute(linked, kAXValueAttribute) as? String, !text.isEmpty {
                labels.insert(text, at: 0)
            }
        }
        // A button with only a picture on it says in its tooltip what it does. The buttons that belong to a window or a
        // scroll bar have a subrole.
        if labels.isEmpty, role == "AXButton", try attribute(part, kAXSubroleAttribute) == nil,
           let tip = try attribute(part, kAXHelpAttribute) as? String, !tip.isEmpty { labels.append(tip) }
        return labels
    }

    // `page` is set for a control of a web page: a site often leaves a field without a name, and a list to choose
    // from says what is chosen.
    private func describe(_ part: Part, role: String, section: String? = nil, page: Bool = false, beside: String? = nil) throws -> AppControl? {
        var labels = try names(part, role: role)
        if let beside, labels.allSatisfy(AppControl.coded) { labels = [beside] }
        if role == "AXSearchField", labels.isEmpty { labels.append("Search") }
        if role == "AXStaticText", let text = try attribute(part, kAXValueAttribute) as? String, !text.isEmpty {
            labels.insert(text, at: 0)
        }
        // A page keeps its parts apart with text that holds only spaces.
        if page { labels.removeAll { $0.allSatisfy(\.isWhitespace) } }
        let unlabeled = (role == "AXTextArea" || page && ["AXTextField", "AXComboBox"].contains(role)) && labels.isEmpty
        if unlabeled { labels.append(AppControl.unlabeledArea) }
        // Many apps scroll a list or a pane that has no name. The list in it may have one.
        if labels.isEmpty, !page, ["AXScrollArea", "AXGroup"].contains(role), offered(by: part.item).contains(AppControl.commands["scrollDown"]!) {
            let list = try (attribute(part, kAXChildrenAttribute) as? [AXUIElement])?.first.flatMap { try self.part($0, Part.own) }
            let name = try list.flatMap { try names($0, role: "AXList").first }
            labels.append(AppControl.scrollArea + (name.map { " of " + $0 } ?? ""))
        }
        // An app built on a web engine says nothing of scrolling, and the wheel moves what lies in the middle of it.
        let rolls = !page && role == "AXWebArea"
        if rolls, labels.isEmpty { labels.append(AppControl.scrollArea) }
        guard var label = labels.first else { return nil }
        if AppControl.sensitive(labels) {
            // A search field can have a private internal identifier. Only its role and location are safe to show.
            if role == "AXSearchField" { return AppControl(role: role, label: "Search", actions: [], state: nil) }
            // An entry of a list goes by the part of its text that Bob may read, see `open`.
            guard ["AXRow", "AXCell", "AXStaticText"].contains(role), let told = role == "AXRow" ? AppControl.open(label) : beside else { return nil }
            label = told
        }
        var actions: [String] = [], named: [String] = []
        var state: String?
        if try attribute(part, kAXEnabledAttribute) as? Bool != false {
            let names = offered(by: part.item)
            actions = AppControl.commands.keys.filter { names.contains(AppControl.commands[$0]!) }.sorted() + (rolls ? ["scrollDown", "scrollUp"] : [])
            if !page {
                named = Array(names.compactMap(AppControl.ownName).prefix(12))
                if !named.isEmpty { actions.append("act") }
            }
            // A file in Finder takes no press: it is opened.
            if !page, names.contains(AppControl.open), !actions.contains("press") { actions.append("press") }
            // A browser offers its own menu on every part of a page.
            if page { actions.removeAll { $0 == "showMenu" } }
            if AppControl.fields.contains(role), writable(part.item, kAXValueAttribute) {
                if try !unlabeled || attribute(part, kAXValueAttribute) as? String == "" {
                    actions.append("set")
                }
                // Adding leaves the text that is there, so it is offered for a field that already holds some.
                if writable(part.item, kAXSelectedTextAttribute) { actions.append("add") }
            }
            if role == "AXDateTimeArea", writable(part.item, kAXValueAttribute) { actions.append("set") }
            // A window that is not wide enough folds its search field into a button. Bob opens it when he types into it.
            if !page, role == "AXSearchField", actions == ["press"] { actions.append("set") }
            if ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXList", "AXTable", "AXOutline"].contains(role),
               try attribute(part, kAXFocusedAttribute) as? Bool == true {
                actions += ["returnKey", "tabKey", "downKey", "upKey", "escapeKey"]
            }
            // Every part of a page says that it is not selected, which tells nothing. A page's choices are pressed, and so
            // are the entries of a menu.
            if role != "AXMenuItem", let selected = try attribute(part, kAXSelectedAttribute) as? Bool, selected || !page {
                state = selected ? "selected" : "unselected"
                // The text that names an entry of a list is not what is marked: its row is.
                if !selected, beside == nil || !["AXCell", "AXStaticText"].contains(role), writable(part.item, kAXSelectedAttribute) { actions.append("select") }
            }
        } else { state = "disabled" }
        if ["AXCheckBox", "AXRadioButton", "AXSlider", "AXIncrementor"].contains(role),
           let number = try attribute(part, kAXValueAttribute) as? NSNumber { state = number.stringValue }
        // A search with no matches can leave just the table. Count its rows without reading their contents.
        if !page, role == "AXTable", state == nil, let rows = rowCount(of: part.item) { state = rows == 1 ? "1 row" : "\(rows) rows" }
        // A date or time area says what it holds, the way Bob writes a date into it.
        if role == "AXDateTimeArea", state != "disabled", let held = try attribute(part, kAXValueAttribute) as? Date {
            state = AppControl.shown(held, parts: (try attribute(part, "AXDateTimeComponents") as? NSNumber)?.intValue)
        }
        if page, role == "AXPopUpButton", let chosen = try attribute(part, kAXValueAttribute) as? String, !chosen.isEmpty {
            state = String(decoding: chosen.utf16.prefix(80), as: UTF16.self)
        }
        guard !actions.isEmpty || state != nil || role == "AXStaticText" || role == "AXWindow" || role == "AXSearchField" else { return nil }
        if let section, !actions.isEmpty, section != label { label = "\(section) → \(label)" }
        // An empty editor can hold the end of one line.
        let written = try role == "AXTextArea" && !Set(actions).isDisjoint(with: RouteAction.typing)
            && (attribute(part, kAXNumberOfCharactersAttribute) as? Int ?? 0) > 1
        return try AppControl(role: role, label: AppControl.short(label), actions: actions, state: state, more: written ? AppControl.heldText : range(of: part, role),
                              named: named.isEmpty ? nil : named)
    }

    // How far a slider goes: a 10 is an hour on one, and next to nothing on another.
    private func range(of part: Part, _ role: String) throws -> String? {
        guard ["AXSlider", "AXIncrementor"].contains(role), let least = try attribute(part, kAXMinValueAttribute) as? NSNumber,
              let most = try attribute(part, kAXMaxValueAttribute) as? NSNumber, least.doubleValue < most.doubleValue else { return nil }
        return "\(least.stringValue) to \(most.stringValue)"
    }

    // The name of a button that has none, from a part of the same size around it that does nothing itself. Outlook builds the
    // meetings of its calendar so.
    private func nameAround(_ part: Part, role: String, _ outer: AXUIElement) throws -> String? {
        guard try names(part, role: role).isEmpty, !offered(by: part.item).isEmpty, let around = try self.part(outer, Part.own),
              let name = try [kAXTitleAttribute, kAXDescriptionAttribute].compactMap({ try attribute(around, $0) as? String })
                .first(where: { !$0.allSatisfy(\.isWhitespace) }), !AppControl.sensitive([name]), offered(by: outer).isEmpty,
              let own = frame(part.item), let whole = frame(outer) else { return nil }
        return abs(own.minX - whole.minX) < 4 && abs(own.minY - whole.minY) < 4 && abs(own.maxX - whole.maxX) < 4 && abs(own.maxY - whole.maxY) < 4 ? name : nil
    }

    // What a text, a field or a cell in the row of a list says, or nothing for what Bob must not read.
    private func words(of part: Part, role: String) throws -> String? {
        let told = try ((role == "AXCell" ? [] : [kAXValueAttribute]) + [kAXTitleAttribute, kAXDescriptionAttribute])
            .compactMap { try attribute(part, $0) as? String }.filter { !$0.allSatisfy(\.isWhitespace) }
        return AppControl.sensitive(Array(told.dropFirst())) ? nil : told.first.flatMap(AppControl.open)
    }

    // The parts of a part of a window, and whether they are only the rows of a list that are in view. A list can hold
    // thousands. The others would leave no room for the rest of the window, and an app needs many times as long for one of
    // them as for one in view.
    private func parts(of part: Part, role: String, browser: Bool) throws -> (parts: [AXUIElement], rowsLeftOut: Bool) {
        if !browser, ["AXTable", "AXOutline"].contains(role),
           let seen = try attribute(part.item, kAXVisibleRowsAttribute) as? [AXUIElement], !seen.isEmpty, seen.count < rowCount(of: part.item) ?? 0 {
            return try (seen + (attribute(part.item, kAXHeaderAttribute).map { [$0 as! AXUIElement] } ?? []), true)
        }
        var parts = try attribute(part, kAXVisibleChildrenAttribute) as? [AXUIElement] ?? attribute(part, kAXChildrenAttribute) as? [AXUIElement] ?? []
        // The magnifier in a search field of the Mac's own does what "confirm" on the field does.
        if !browser, role == "AXSearchField", let glass = try attribute(part.item, kAXSearchButtonAttribute) { parts.removeAll { CFEqual($0, glass) } }
        return try (parts, !browser && inSections(part, role: role) && parts.count < (attribute(part, kAXChildrenAttribute) as? [AXUIElement] ?? []).count)
    }

    // Whether this list is a section of a collection, as AppKit builds the files attached to an email, a grid of pictures or a choice of templates.
    private func inSections(_ part: Part, role: String) throws -> Bool { try role == "AXList" && attribute(part, kAXSubroleAttribute) as? String == "AXSectionList" }

    // The collection an entry belongs to, or nil for one of another list.
    private func collection(of entry: AXUIElement) throws -> AXUIElement? {
        guard let section = try attribute(entry, kAXParentAttribute).map({ $0 as! AXUIElement }), try attribute(section, kAXSubroleAttribute) as? String == "AXSectionList" else { return nil }
        return try attribute(section, kAXParentAttribute).map { $0 as! AXUIElement }
    }

    // Whether an entry of a list is marked. One of a collection does not say so, the collection does.
    private func isMarked(_ entry: AXUIElement) throws -> Bool {
        guard let collection = try collection(of: entry) else { return try attribute(entry, kAXSelectedAttribute) as? Bool == true }
        return try (attribute(collection, kAXSelectedChildrenAttribute) as? [AXUIElement])?.contains { CFEqual($0, entry) } == true
    }

    private func rowCount(of list: AXUIElement) -> Int? {
        var rows = 0
        return AXUIElementGetAttributeValueCount(list, kAXRowsAttribute as CFString, &rows) == .success ? rows : nil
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
        return try Self.entries(of: menu)
    }

    // The entries of a menu. One that is filled while it is read, such as the one with the recent documents, fails at the first try and gives them at the
    // next: Chess lost its whole Game menu at every second look.
    nonisolated static func entries(of menu: AXUIElement) throws -> [AXUIElement] {
        for _ in 0..<3 {
            var children: CFTypeRef?
            let error = AXUIElementCopyAttributeValue(menu, kAXChildrenAttribute as CFString, &children)
            guard error == .failure else { return try answer(error, children) as? [AXUIElement] ?? [] }
            usleep(10_000)
        }
        return []
    }

    // Lists the menus down to a command by its path, "Format → Font → Bold": its place in the list, and what it was reached through. No place where the
    // app does not offer it now.
    func reach(_ command: String, from snapshot: AppWindow, in target: String, visual: Bool) async throws -> (window: AppWindow, at: Int?, through: [AppControl]) {
        var window = snapshot, through: [AppControl] = []
        while true {
            if let at = window.controls.firstIndex(where: { $0.role == "AXMenuItem" && $0.actions.contains("press") && Self.oneName($0.label) == Self.oneName(command) }) {
                return (window, at, through)
            }
            let menus = window.controls.indices.filter { index in
                let menu = window.controls[index]
                return menu.actions.contains("inspectMenu") && command.hasPrefix(menu.label + " → ") && !through.contains(menu)
            }
            guard let next = menus.max(by: { window.controls[$0].label.count < window.controls[$1].label.count }) else { return (window, nil, through) }
            through.append(window.controls[next])
            window = try await observe(target, menu: window.elements[next], visual: visual)
        }
    }

    // Inspect a menu's children without opening a modal menu tracking loop.
    private func menus(in snapshot: inout AppWindow, selected: AXUIElement?) throws {
        var pid: pid_t = 0
        guard AXUIElementGetPid(snapshot.window, &pid) == .success else { throw MasterError("The window closed.") }
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, 0.15)
        guard let bar = try attribute(root, kAXMenuBarAttribute), CFGetTypeID(bar) == AXUIElementGetTypeID() else { return }
        let menuBar = unsafeBitCast(bar, to: AXUIElement.self)
        // The other menus stay listed: what the goal needs may not be in this one.
        if let selected {
            guard let path = try menuPath(selected, under: menuBar) else { throw MasterError("The app menu changed.") }
            snapshot.menu = selected
            // An entry that holds a menu of its own does nothing when it is pressed. A short one gives way to what it
            // holds, so that "File → New → Mail" is there at once. A long one is looked into the way this menu is.
            func list(_ holder: AXUIElement, under path: String, inner: Bool) throws {
                for entry in try menuEntries(of: holder).prefix(60) where snapshot.controls.count < 90 {
                    try Task.checkCancellation()
                    guard let part = try part(entry, Part.ofWindow), let control = try describe(part, role: "AXMenuItem"),
                          control.actions.contains("press") else { continue }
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
        }
        guard let items = try attribute(menuBar, kAXChildrenAttribute) as? [AXUIElement] else { return }
        for item in items.dropFirst().prefix(16) {
            try Task.checkCancellation()
            guard let title = try attribute(item, kAXTitleAttribute) as? String, !title.isEmpty, title.utf16.count <= 100 else { continue }
            snapshot.controls.append(.init(role: "AXMenuBarItem", label: title, actions: ["inspectMenu"], state: nil))
            snapshot.elements.append(item)
        }
    }

    private func sectionName(_ part: Part, role: String, parent: String?) throws -> String? {
        guard ["AXGroup", "AXSheet", "AXDialog", "AXPopover", "AXToolbar", "AXRow", "AXMenuItem"].contains(role) else { return parent }
        for key in [kAXTitleAttribute, kAXDescriptionAttribute] {
            if let name = try attribute(part, key) as? String, !name.isEmpty,
               name.utf16.count <= 120, !AppControl.sensitive([name]) { return name }
        }
        return parent
    }

    func observe(_ target: String, menu: AXUIElement? = nil, visual: Bool = false) async throws -> AppWindow {
        try await observeAfterSignIn {
            let began = ContinuousClock.now
            var window = try await snapshot(target, menu: menu, visual: visual)
            window.read = .now
            window.took = began.duration(to: window.read)
            return window
        }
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
        // In System Settings Bob stays on the page that is open. Its menus, its list of pages, its search and the way back lead away from it.
        let settings = target == MacSettings.app
        var pagesLeftOut = !settings
        if !settings { try menus(in: &result, selected: menu) }
        if let cameFrom, let title = Self.value(cameFrom, kAXTitleAttribute) as? String, let app = NSRunningApplication(processIdentifier: try processID(cameFrom))?.localizedName {
            result.controls.append(.init(role: "AXWindow", label: AppControl.otherWindow + String(decoding: title.utf16.prefix(200), as: UTF16.self) + " in " + app, actions: ["raise"], state: nil))
            result.elements.append(cameFrom)
        }
        let menuItems = result.controls.count
        var queue: [(item: AXUIElement, section: String?, parent: Int)] = [(window, nil, 0)], index = 0, area: AXUIElement?
        // The texts of the window, the parts of a form that go without a name, and the rows of its lists that do.
        var texts: [FormText] = [], unnamed: [Found] = [], coded: [Found] = [], rows: [Int: Row] = [:]
        // The rows that have a text so far: each takes one line of the list.
        var entries = Set<Int>(), cutShort: [(list: Int?, rows: Int?)] = []
        // Bob reads no part twice: the search field of Outlook holds itself.
        var known: Set<AXUIElement> = [window], scrollAreas = Set<Int>(), toolbars = Set<Int>(), menuOpen = false
        // How many parts of each part are listed though they are switched off.
        var off: [Int: Int] = [:]
        // The table each row is in, and how many cells of a table said nothing themselves.
        var tables: [Int: Int] = [:], silent: [Int: Int] = [:]
        // The sections of a collection, with the entries that are marked.
        var sections: [Int: [AXUIElement]] = [:]
        func row(of node: Int) -> Int? { Self.path(to: node, from: rows, above: { queue[$0].parent })?.row }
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
            let full = result.controls.count + entries.count >= (browser ? AppControl.browserOwn : AppControl.most)
            if full, !visual {
                readOnUntil = readOnUntil ?? index + 400
                guard !browser, index < readOnUntil! else { break }
            }
            let (item, section, parent) = queue[index]
            index += 1
            if index.isMultiple(of: 8) { await Task.yield() }
            // What a cell holds is out of reach once the list of parts is full. Nine hundred such cells of a sheet were three quarters of every look at Excel.
            if queue.count >= 1200, let table = tables[parent], silent[table, default: 0] >= 20 { continue }
            guard let part = try part(item, scrollAreas.contains(parent) ? Part.ofScrollArea : Part.ofWindow), let role = try role(of: part),
                  try attribute(part, "AXHidden") as? Bool != true else { continue }
            if settings, role == "AXToolbar" { continue }
            // A browser's page is read after the browser's own controls, in the order of the page. An app that draws
            // its own window with a web engine is read like any other.
            if role == "AXWebArea", browser {
                area = area ?? item
                continue
            }
            if !browser, ["AXSheet", "AXPopover", "AXMenu"].contains(role) { result.dialog = item }
            // With a menu open its app takes nothing else, so what the menu holds is all there is.
            if role == "AXMenu", !menuOpen, menu == nil, try isOpen(menu: item) {
                menuOpen = true
                let own = result.controls.first { $0.role == "AXWindow" && !$0.actions.contains("raise") }
                (result.controls, result.elements) = own.map { ([$0], [window]) } ?? ([], [])
                result.controls.append(.init(role: role, label: AppControl.openMenu, actions: ["escapeKey"], state: nil))
                result.elements.append(item)
                (texts, unnamed, coded, rows, entries, queue) = ([], [], [], [:], [], Array(queue[..<index]))
            }
            // An entry that holds a menu of its own gives way to what that one holds, as in `menus`.
            let held = menuOpen && role == "AXMenuItem" ? try menuEntries(of: item) : []
            if !held.isEmpty {
                let name = try sectionName(part, role: role, parent: section)
                queue.append(contentsOf: held.filter { known.insert($0).inserted }.prefix(1200 - queue.count).map { ($0, name, index - 1) })
                continue
            }
            if role == "AXSecureTextField" {
                // Past the list Bob looks only for fields it may type in, and a password field is never one.
                if touring || full && !visual { continue }
                throw PasswordRequired(field: item)
            }
            if browser && ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXLink"].contains(role) { continue }
            if visual && AppControl.fields.contains(role) {
                result.excluded.append(try bounds(item))
            }
            let nativeButton = ["AXButton", "AXPopUpButton", "AXMenuButton", "AXMenuItem", "AXCheckBox", "AXRadioButton"].contains(role)
            let field = AppControl.fields.contains(role), entry = browser ? nil : row(of: index - 1), listed = (result.controls.count, texts.count)
            let found = Found(part: part, role: role, section: section, node: index - 1, parent: parent, at: result.controls.count)
            // An entry that has its line already gets the rest of its row, however full the list is.
            let room = !full || entry.map(entries.contains) == true
            if room, let entry, ["AXStaticText", "AXCell"].contains(role), let text = try words(of: part, role: role) {
                entries.insert(entry)
                texts.append(.init(label: text, from: found))
            } else if room || field, !browser || nativeButton,
                      let control = try describe(part, role: role, section: section,
                                                 beside: nativeButton && !browser ? nameAround(part, role: role, queue[parent].item) : nil) {
                let dead = control.state == "disabled" && control.actions.isEmpty
                if dead { off[parent, default: 0] += 1 }
                if room, !dead || off[parent]! <= AppControl.mostOff {
                    if role == "AXStaticText", !control.label.allSatisfy(\.isWhitespace) { texts.append(.init(label: control.label, from: found)) }
                    if !browser, coded.count < 40, AppControl.formParts.contains(role), AppControl.coded(control.label) { coded.append(found) }
                    result.controls.append(control)
                    if role == "AXRow" { result.controls[result.controls.count - 1].list = parent }
                    if AppControl.tabs.contains(role) || role == "AXButton" && toolbars.contains(parent) { result.controls[result.controls.count - 1].group = parent }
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
            } else if room, let entry, rows[entry]!.collected, let name = try words(of: part, role: role) {
                entries.insert(entry)
                texts.append(.init(label: name, from: found))
            } else if !browser, !full, AppControl.formParts.contains(role), try names(part, role: role).isEmpty {
                let text = role == "AXTextField" ? try words(of: part, role: role) : nil
                // In Finder's columns a file has no row around its name.
                if text != nil, entry == nil, offered(by: item).contains(AppControl.open) {
                    rows[index - 1] = .init(item: item, selected: try attribute(part, kAXSelectedAttribute) as? Bool == true, selectable: false)
                }
                if let text, let row = row(of: index - 1) {
                    entries.insert(row)
                    texts.append(.init(label: text, from: found))
                } else if unnamed.count < 20 { unnamed.append(found) }
            }
            if !browser, role == "AXRow", try names(part, role: role).isEmpty, let selected = try attribute(part, kAXSelectedAttribute) as? Bool,
               writable(item, kAXSelectedAttribute) { rows[index - 1] = .init(item: item, selected: selected, selectable: true) }
            if !browser, try inSections(part, role: role) {
                sections[index - 1] = try attribute(queue[parent].item, kAXSelectedChildrenAttribute) as? [AXUIElement] ?? []
            }
            // The first part of a section is its heading.
            if let marked = sections[parent], role != "AXStaticText", try attribute(item, kAXIndexAttribute) as? Int ?? 0 > 0 {
                rows[index - 1] = .init(item: item, selected: marked.contains { CFEqual($0, item) }, selectable: true, collected: true)
            }
            if role == "AXScrollArea" { scrollAreas.insert(index - 1) }
            if role == "AXToolbar" { toolbars.insert(index - 1) }
            if role == "AXRow" { tables[index - 1] = parent }
            if role == "AXCell", let table = tables[parent], (result.controls.count, texts.count) == listed { silent[table, default: 0] += 1 }
            if queue.count < 1200 {
                var (parts, rowsLeftOut) = try parts(of: part, role: role, browser: browser)
                let name = try sectionName(part, role: role, parent: section)
                if !pagesLeftOut, role == "AXSplitGroup" { (parts, pagesLeftOut) = (try settingsContent(parts), true) }
                let new = parts.filter { known.insert($0).inserted }
                if rowsLeftOut { cutShort.append((index - 1, rowCount(of: item))) }
                if new.count + queue.count >= 1200 { result.visualAllowed = false }
                queue.append(contentsOf: new.prefix(1200 - queue.count).map { ($0, name, index - 1) })
            }
        }
        let parents = queue.map(\.parent)
        if cutShort.isEmpty, !entries.isEmpty, index < queue.count { cutShort = [(nil, nil)] }
        var late = try listEntries(rows, texts, parents: parents, unnamed: &unnamed, in: &result)
        if !unnamed.isEmpty { late += try nameByText(unnamed, texts, parents: parents) }
        for named in try nameByText(coded, texts, parents: parents) {
            if let place = result.elements.firstIndex(of: named.item) { result.controls[place] = named.control }
        }
        for part in late.sorted(by: { $0.node > $1.node }) {
            result.controls.insert(part.control, at: min(part.at, result.controls.count))
            result.elements.insert(part.item, at: min(part.at, result.elements.count))
        }
        for (list, rows) in cutShort {
            result.controls.append(.init(role: "AXStaticText", label: AppControl.moreEntries, actions: [], state: rows.map { "\($0) entries" }, list: list))
            result.elements.append(window)
        }
        if browser, let area = try area ?? pageArea(in: window) {
            result.area = area
            try await readPage(area, into: &result)
            // A press can bring up another tab while Bob still reads the page it was in.
            guard try shows(area, in: window) else { throw AppUnreadable() }
        }
        if !browser, !menuOpen {
            try otherWindows(of: window, into: &result, at: menuItems)
            if let name = try nameField(over: window) {
                result.controls.append(name.control)
                result.elements.append(name.item)
            }
        }
        let lists = Set(result.controls.compactMap(\.list)).sorted()
        for index in result.controls.indices { result.controls[index].list = result.controls[index].list.flatMap { lists.firstIndex(of: $0) } }
        nameDuplicates(in: &result)
        if visual { try await addVisualText(to: &result, target: target) }
        return result
    }

    // Whether this is a menu of the Mac's own that the app shows right now. The menus of a web page are always there.
    private func isOpen(menu: AXUIElement) throws -> Bool {
        try offered(by: menu).contains(kAXCancelAction)
            && (attribute(menu, kAXChildrenAttribute) as? [AXUIElement])?.first.map { offered(by: $0).contains(kAXPickAction) } == true
    }

    // `node` is a part's place in the walk, `at` the place in the list it takes once it has a name.
    private struct Found { let part: Part, role: String, section: String?, node: Int, parent: Int, at: Int }
    private struct FormText { let label: String, from: Found }
    private struct Late { let control: AppControl, item: AXUIElement, node: Int, at: Int }
    // `collected`: an entry of a collection, such as a file attached to an email. It offers nothing that can be done with it.
    struct Row {
        let item: AXUIElement, selected: Bool, selectable: Bool
        var collected = false
    }

    // The way from a row of a list down to a part in it, or nil for a part in no such row.
    private static func path(to node: Int, from rows: [Int: Row], above parent: (Int) -> Int) -> (row: Int, nodes: [Int])? {
        var nodes = [node]
        while nodes.count < 9 {
            if rows[nodes[0]] != nil { return (nodes[0], nodes) }
            guard nodes[0] > 0 else { return nil }
            nodes.insert(parent(nodes[0]), at: 0)
        }
        return nil
    }

    // Lists the entries of the window's lists, one line for each row. Most apps give an entry no name of its own: its row
    // takes the selection, and what it is stands in its first text, or in the name of its cell where it has no text, as
    // for a message in Outlook. In Finder that text is a field, to rename the file in, and it opens the file. Bob goes by
    // the text, chooses the row, and never types over the name unless the person is renaming the file. What else the row
    // shows goes with the entry.
    private func listEntries(_ rows: [Int: Row], _ texts: [FormText], parents: [Int], unnamed: inout [Found], in result: inout AppWindow) throws -> [Late] {
        var held: [Int: [(text: FormText, nodes: [Int])]] = [:], late: [Late] = []
        for text in texts {
            if let (row, nodes) = Self.path(to: text.from.node, from: rows, above: { parents[$0] }) { held[row, default: []].append((text, nodes)) }
        }
        for (node, parts) in held {
            let row = rows[node]!, texts = parts.sorted { $0.nodes.lexicographicallyPrecedes($1.nodes) }.map(\.text)
            // A number or a mark before the title, as in a list of songs, says nothing about the entry.
            let worded = texts.filter { $0.label.contains(where: \.isLetter) }
            let title = worded.first { $0.from.role != "AXCell" } ?? worded.first ?? texts[0], from = title.from
            let others = texts.filter { $0.from.node != from.node }
            // Another field of a row, such as the number beside a name, is a part of a form.
            unnamed += others.map(\.from).filter { $0.role == "AXTextField" }
            guard let own = try row.collected ? AppControl(role: "AXRow", label: AppControl.short(title.label), actions: ["press"], state: nil)
                : describe(from.part, role: from.role, beside: title.label) else { continue }
            // A name the person is changing right now is a field like any other.
            if from.role == "AXTextField", own.actions.contains("returnKey") {
                var field = own
                field.more = AppControl.naming
                late.append(.init(control: field, item: from.part.item, node: from.node, at: from.at))
                continue
            }
            let more = others.filter { $0.from.role != "AXTextField" && $0.label != title.label }.map(\.label)
            var line = own.entry(row, more: more)
            line.list = parents[node]
            late.append(.init(control: line, item: row.item, node: from.node, at: from.at))
            result.entries.append((row.item, from.part.item))
        }
        unnamed.sort { $0.node < $1.node }
        return late
    }

    // Many windows show the name of a field as a text of its own beside it, and tell nobody that the two belong together.
    // Bob reads it the way a person does: the nearest text names the part, when both lie in the same corner of the window's
    // structure, and each text names one. Text in a list beside a field, such as a message, is no name for it.
    private func nameByText(_ unnamed: [Found], _ texts: [FormText], parents: [Int]) throws -> [Late] {
        func together(_ one: Int, _ other: Int) -> Bool {
            one == other || parents[one] == other || parents[other] == one || parents[one] == parents[other]
        }
        var places: [Int: CGRect] = [:], used = Set<Int>(), found: [Late] = []
        for part in unnamed {
            guard let own = try? bounds(part.part.item) else { continue }
            let near = texts.indices.filter { !used.contains($0) && texts[$0].label.utf16.count <= 80 && together(texts[$0].from.parent, part.parent) }
            let far = near.compactMap { index -> (index: Int, distance: CGFloat)? in
                places[index] = places[index] ?? (try? bounds(texts[index].from.part.item))
                return places[index].flatMap { AppControl.distance(from: $0, to: own, box: ["AXCheckBox", "AXRadioButton"].contains(part.role)) }.map { (index, $0) }
            }
            let nearest = far.min { $0.distance < $1.distance }?.index
            // A menu without a text beside it goes by what is chosen in it.
            let chosen = part.role == "AXPopUpButton" ? try attribute(part.part, kAXValueAttribute) as? String : nil
            guard let name = nearest.map({ texts[$0].label }) ?? chosen, !name.allSatisfy(\.isWhitespace),
                  let control = try describe(part.part, role: part.role, section: part.section, beside: name) else { continue }
            if let nearest { used.insert(nearest) }
            found.append(.init(control: control, item: part.part.item, node: part.node, at: part.at))
        }
        return found
    }

    // The app's other windows, by their titles. Bob reads the window that has the keyboard, and what a request needs
    // may be in another one: the calendar behind a small window of reminders, a draft beside the list of mail.
    // Keep the window choices together near the top. Inserting them after the scan leaves the same room for fields.
    private func otherWindows(of window: AXUIElement, into result: inout AppWindow, at start: Int) throws {
        var position = start
        let app = AXUIElementCreateApplication(try processID(window))
        guard let windows = try attribute(app, kAXWindowsAttribute) as? [AXUIElement] else { return }
        result.windows = windows
        let deadline = ContinuousClock.now.advanced(by: .milliseconds(60)), here = Set(result.controls.map { $0.label.components(separatedBy: " → ").last! })
        for other in windows.prefix(12) where !CFEqual(other, window) {
            let choices = try suggestions(in: other)
            result.controls.insert(contentsOf: choices.map(\.control), at: position)
            result.elements.insert(contentsOf: choices.map(\.element), at: position)
            position += choices.count
            guard choices.isEmpty, try attribute(other, kAXMinimizedAttribute) as? Bool != true,
                  let title = try attribute(other, kAXTitleAttribute) as? String, !title.isEmpty,
                  !AppControl.sensitive([title]) else { continue }
            result.controls.insert(.init(role: "AXWindow", label: AppControl.otherWindow + String(decoding: title.utf16.prefix(200), as: UTF16.self),
                                         actions: ["raise"], state: nil, more: try names(in: other, besides: here, before: deadline)), at: position)
            result.elements.insert(other, at: position)
            position += 1
        }
    }

    // What another window of the app holds that the one Bob reads does not, by the first names in it. Its title alone does not say that the search the person wants closed
    // is in there.
    private func names(in window: AXUIElement, besides here: Set<String>, before deadline: ContinuousClock.Instant) throws -> String? {
        var queue = [window], index = 0, names: [String] = [], length = 0
        while index < queue.count, length < 400, ContinuousClock.now < deadline {
            try Task.checkCancellation()
            index += 1
            guard let part = try part(queue[index - 1], Part.ofWindow), let role = try role(of: part), role != "AXSecureTextField" else { continue }
            queue += try parts(of: part, role: role, browser: false).parts
            let name = try role == "AXStaticText" ? words(of: part, role: role)
                : [kAXTitleAttribute, kAXDescriptionAttribute].compactMap { try attribute(part, $0) as? String }.first { !$0.allSatisfy(\.isWhitespace) }
            guard index > 1, let name = name.map({ String($0.prefix(40)) }), !here.contains(name), !names.contains(name), !AppControl.sensitive([name]) else { continue }
            names.append(name)
            length += name.utf16.count + 3
        }
        return names.isEmpty ? nil : String(decoding: names.joined(separator: " · ").utf16.prefix(400), as: UTF16.self)
    }

    // The field a name is changed in, where the app lays it over its window and tells of it apart from that. In Finder a new folder waits for its name so, and its
    // row holds no name meanwhile.
    private func nameField(over window: AXUIElement) throws -> (control: AppControl, item: AXUIElement)? {
        let app = AXUIElementCreateApplication(try processID(window))
        guard let typing = try attribute(app, kAXFocusedUIElementAttribute), CFGetTypeID(typing) == AXUIElementGetTypeID() else { return nil }
        let field = unsafeBitCast(typing, to: AXUIElement.self)
        guard try attribute(field, kAXParentAttribute).map({ CFEqual($0, app) }) == true, let part = try part(field, Part.ofWindow), let role = try role(of: part),
              AppControl.fields.contains(role), let own = try describe(part, role: role) else { return nil }
        // Finder calls it "ShrinkToFit Text Field". It goes by the name it holds.
        return (.init(role: role, label: AppControl.short(try words(of: part, role: role) ?? own.label), actions: own.actions, state: own.state, more: AppControl.naming), field)
    }

    // What an app offers to choose from for what is typed, such as the people Outlook knows by a name: a small window without
    // a title bar, right beside the field. A part of a row takes the press, and its name says who or what it is.
    private func suggestions(in other: AXUIElement) throws -> [(control: AppControl, element: AXUIElement)] {
        let app = AXUIElementCreateApplication(try processID(other))
        guard try attribute(other, kAXSubroleAttribute) as? String == kAXUnknownSubrole,
              let typing = try attribute(app, kAXFocusedUIElementAttribute), CFGetTypeID(typing) == AXUIElementGetTypeID(),
              let field = frame(unsafeBitCast(typing, to: AXUIElement.self)),
              frame(other)?.intersects(field.insetBy(dx: -20, dy: -20)) == true else { return [] }
        var parts = [(item: other, inRow: false)], index = 0, found: [(control: AppControl, element: AXUIElement)] = []
        while index < parts.count, index < 200, found.count < 20 {
            try Task.checkCancellation()
            let item = parts[index].item
            index += 1
            guard let part = try part(item, Part.ofWindow), let role = try role(of: part) else { continue }
            let inRow = parts[index - 1].inRow || role == "AXRow"
            if inRow, let choice = try describe(part, role: "AXMenuItem"), choice.actions.contains("press") {
                found.append((.init(role: choice.role, label: choice.label, actions: ["press"], state: choice.state), item))
                continue
            }
            parts += try self.parts(of: part, role: role, browser: false).parts.map { ($0, inRow) }
        }
        return found
    }

    // A dialog, or a box that hangs in a window.
    func asksForAnswer(_ window: AXUIElement) throws -> Bool {
        if try attribute(window, kAXModalAttribute) as? Bool == true { return true }
        return try [kAXRoleAttribute, kAXSubroleAttribute].contains {
            try ["AXDialog", "AXSystemDialog", "AXSheet"].contains(attribute(window, $0) as? String ?? "")
        }
    }

    // The question of a box that is open, such as whether to save. A text of two words, such as “Need help?”, asks the person nothing.
    func question(in snapshot: AppWindow) throws -> Interaction.Box? {
        guard snapshot.menu == nil, snapshot.page == nil,
              let box = try [snapshot.window, snapshot.dialog].compactMap({ $0 }).first(where: asksForAnswer) else { return nil }
        let inside = snapshot.controls.indices.filter { index in
            ["AXStaticText", "AXButton", "AXTextField"].contains(snapshot.controls[index].role)
                && (CFEqual(box, snapshot.window) || leads(snapshot.elements[index], to: box, within: 12))
        }
        let asked = inside.first { index in
            let text = snapshot.controls[index].label.trimmingCharacters(in: .whitespaces)
            return snapshot.controls[index].role == "AXStaticText" && text.last.map({ "?？؟".contains($0) }) == true && text.split(separator: " ").count > 2
        }
        let answers = inside.filter { snapshot.controls[$0].role == "AXButton" && snapshot.controls[$0].actions.contains("press") }
        guard let asked, (2...8).contains(answers.count) else { return nil }
        let taker = inside.contains { snapshot.controls[$0].actions.contains("set") } ? try attribute(box, kAXDefaultButtonAttribute) : nil
        return .init(question: asked, answers: answers, fills: taker.flatMap { button in answers.first { CFEqual(snapshot.elements[$0], button) } })
    }

    // Where work in an app begins. A window that came up by itself, such as a list of reminders, can hold the keyboard
    // while the person's work is in the app's main window. Bob begins in the main window, unless the window with the
    // keyboard asks for an answer, as a dialog does, or the person is typing in it.
    func focusWorkWindow(_ target: String, returningTo source: AXUIElement? = nil) async throws {
        let app = AXUIElementCreateApplication(try processID(window(for: target)))
        func element(_ name: String) throws -> AXUIElement? {
            guard let found = try attribute(app, name), CFGetTypeID(found) == AXUIElementGetTypeID() else { return nil }
            return unsafeBitCast(found, to: AXUIElement.self)
        }
        guard let key = try element(kAXFocusedWindowAttribute), let main = try source ?? element(kAXMainWindowAttribute), !CFEqual(key, main),
              try !asksForAnswer(key) else { return }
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
    func pageArea(in window: AXUIElement) throws -> AXUIElement? {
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

    // Whether a window still shows this page. A page that another tab has taken the place of goes on answering as if it
    // were there, in Chrome with its old place and in Safari with its old window. Only its parents no longer lead there.
    private func shows(_ area: AXUIElement, in window: AXUIElement) throws -> Bool {
        try leads(area, to: window, within: 40) || pageArea(in: window).map { CFEqual($0, area) } == true
    }

    // Whether the parents of a part lead to this window.
    func leads(_ part: AXUIElement, to window: AXUIElement, within levels: Int) -> Bool {
        var item = part
        for _ in 0..<levels {
            guard let parent = try? attribute(item, kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { return false }
            item = unsafeBitCast(parent, to: AXUIElement.self)
            if CFEqual(item, window) { return true }
        }
        return false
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

    func frame(_ item: AXUIElement) -> CGRect? {
        (try? part(item, Part.place)).flatMap { frame($0) }
    }

    // A page often makes a button of its own out of a plain block: it takes a press, has no name, and holds nothing
    // but a little text or a picture, none of which takes a press itself. It goes by that text.
    private func ownButton(_ block: AXUIElement) -> String? {
        func pressable(_ part: AXUIElement) -> Bool { offered(by: part).contains(kAXPressAction) }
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
    private func pageControls(_ area: AXUIElement) async throws -> (items: [PageControl], unarmed: Bool, dialog: AXUIElement?) {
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
            guard let part = try? part(item, Part.ofPage), let role = (try? attribute(part, kAXRoleAttribute)) as? String,
                  (try? attribute(part, "AXHidden")) as? Bool != true, role != "AXWebArea" || CFEqual(item, area) else { continue }
            // The dialog was read first, so the page's own order passes it by.
            if let dialog, visited > 1, CFEqual(item, dialog) { continue }
            let place = frame(part).map { Self.place($0, in: view) } ?? .aside
            if role == "AXSecureTextField" || (try? attribute(part, kAXSubroleAttribute)) as? String == "AXSecureTextField" {
                // A password is the person's to type. Bob waits at a sign-in form that is in view.
                if place == .shown { throw PasswordRequired(field: item) }
                continue
            }
            if role == "AXLink" || role == "AXButton" { links += 1 }
            if let control = try? describe(part, role: role, section: section, page: true) {
                if control.actions.contains("press") { pressable += 1 }
                items.append(.init(control: control, element: item, place: place, plain: control.actions.isEmpty))
            } else if !leaves.contains(role), let name = ownButton(item) {
                pressable += 1
                items.append(.init(control: .init(role: role, label: name, actions: ["press"], state: nil), element: item, place: place, plain: false))
                continue
            }
            if !leaves.contains(role), let children = (try? attribute(part, kAXChildrenAttribute)) as? [AXUIElement] {
                let name = (try? sectionName(part, role: role, parent: section)) ?? section
                stack.append(contentsOf: children.reversed().map { ($0, name) })
            }
        }
        return (items, links > 0 && pressable == 0, dialog)
    }

    // The fields of the page in front, or of the message it shows in a dialog. A mail page takes a second and more to read in full, so nothing but its
    // kind is asked of any other part.
    func pageFields(in window: AXUIElement) async throws -> AppWindow {
        guard let area = try pageArea(in: window) else { throw AppUnreadable() }
        try await pageLoads(area)
        var result = AppWindow(window: window, menu: nil), stack = [area] + [openDialog(in: area)].compactMap { $0 }, visited = 0
        while let item = stack.popLast(), visited < 6000 {
            try Task.checkCancellation()
            if CFEqual(item, area), result.controls.contains(where: { $0.role == "AXTextArea" }) { break }
            visited += 1
            if visited.isMultiple(of: 64) { await Task.yield() }
            guard let kind = try? part(item, Part.kind + [kAXChildrenAttribute]), let role = try? role(of: kind), role != "AXWebArea" || CFEqual(item, area) else { continue }
            guard AppControl.fields.contains(role) else {
                stack += ((try? attribute(kind, kAXChildrenAttribute)) as? [AXUIElement] ?? []).reversed()
                continue
            }
            guard let field = try? part(item, Part.ofPage), let control = try? describe(field, role: role, page: true) else { continue }
            result.controls.append(control)
            result.elements.append(item)
        }
        return result
    }

    // Adds the controls of the page to the browser's own. When the page holds more than the list takes, what is in view
    // comes first, with the top of the page and what follows below; the rest can be asked for.
    private func readPage(_ area: AXUIElement, into result: inout AppWindow) async throws {
        try await pageLoads(area)
        var found = try await pageControls(area)
        // A browser lets a page's links and buttons be pressed only once it is asked to serve assistive software. One
        // that already does is not waited for: a page whose links take no press then stays that way.
        if found.unarmed, try pageAccess.ask(processID(area)) {
            let deadline = ContinuousClock.now.advanced(by: .seconds(8))
            while found.unarmed, ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(250))
                found = try await pageControls(area)
            }
        }
        result.own = result.controls.count
        let items = found.items, room = AppControl.mostOfPage - result.controls.count
        result.whole = items.map(\.control)
        result.dialog = found.dialog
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
        result.page = try address(of: area)
    }

    // The address of the page a web area shows.
    func address(of area: AXUIElement) throws -> URL? {
        let address = try attribute(area, kAXURLAttribute)
        return address as? URL ?? (address as? String).flatMap { URL(string: $0) }
    }

    // Whether the chosen control stands in its window as it was listed, asked of that control alone. A press in an app
    // also needs the captions and the selection to say what they did: a button can keep its name while the record it
    // acts on changes. Anything that looks different is read in full.
    private func stands(_ index: Int, for kind: String, in snapshot: AppWindow, target: String) throws -> Bool {
        guard try CFEqual(window(for: target), snapshot.window),
              try snapshot.area.map({ try address(of: $0) == snapshot.page && shows($0, in: snapshot.window) }) ?? true else { return false }
        let page = snapshot.page != nil
        var asked = [index]
        if !page, kind == "press" {
            asked += snapshot.controls.indices.filter {
                snapshot.controls[$0].caption && !snapshot.restless.contains(snapshot.elements[$0]) || snapshot.controls[$0].state == "selected"
            }
        }
        return try asked.allSatisfy { index in
            let control = snapshot.controls[index], element = snapshot.elements[index]
            guard let part = try part(element, page ? Part.ofPage : Part.own) else { return false }
            if let name = snapshot.name(of: element) {
                guard let named = try self.part(name, Part.own), let role = try role(of: named), let text = try words(of: named, role: role) else { return false }
                let now = AppControl(role: control.role, label: AppControl.short(text), actions: [], state: try isMarked(element) ? "selected" : "unselected")
                return control.goes(by: now.steady) && control.state == now.state
            }
            let outer = page ? nil : try attribute(element, kAXParentAttribute).map { $0 as! AXUIElement }
            guard let now = try describe(part, role: control.role, page: page, beside: outer.flatMap { try nameAround(part, role: control.role, $0) }) else {
                return page && ownButton(element).map(control.goes) == true
            }
            return control.goes(by: now.steady) && control.state == now.state
        }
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
        for indices in Dictionary(grouping: named, by: { result.controls[$0].role + "\n" + Self.oneName(result.controls[$0].label) }).values where indices.count > 1 {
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
                result.controls[index] = AppControl(role: control.role, label: label, actions: control.actions, state: control.state, more: control.more, named: control.named, list: control.list)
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
        for item in visible.prefix(min(40, AppControl.mostSent - result.controls.count)) {
            let unique = item.matches(labels)
            let known = result.controls.contains { $0.label == item.text && !$0.actions.isEmpty }
            result.controls.append(.init(role: "VisibleText", label: item.text, actions: unique && !known ? ["click"] : [], state: nil))
            result.elements.append(window)
            result.labels.append(item)
        }
    }

    func selectedRange(of field: AXUIElement) throws -> CFRange? {
        guard let value = try attribute(field, kAXSelectedTextRangeAttribute), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        var range = CFRange()
        return AXValueGetValue(unsafeBitCast(value, to: AXValue.self), .cfRange, &range) ? range : nil
    }

    // Selects a part of a field's text, and says whether the field did.
    func select(_ range: CFRange, in field: AXUIElement) async throws -> Bool {
        var range = range
        guard let place = AXValueCreate(.cfRange, &range), AXUIElementSetAttributeValue(field, kAXSelectedTextRangeAttribute as CFString, place) == .success else { return false }
        return try await settles(page: true) { try selectedRange(of: field).map { $0.location == range.location && $0.length == range.length } == true }
    }

    // Where a new text goes: to the person's own caret. A field Bob has to focus first gets it at its end, or at its top when it starts with an
    // empty line: a new message, with a signature or the mail it answers below.
    func placeForText(in field: AXUIElement, holding text: String) throws -> Int {
        let caret = try attribute(field, kAXFocusedAttribute) as? Bool == true ? selectedRange(of: field) : nil
        // No caret goes behind the line break that an editor of a web page ends with.
        return caret.map { $0.location + $0.length } ?? (text.hasPrefix("\n") ? 0 : text.utf16.count - (text.hasSuffix("\n") && inPage(field) ? 1 : 0))
    }

    // Moves the caret to a place in a field's text, with nothing selected. Not every field takes it.
    private func moveCaret(in field: AXUIElement, to location: Int) {
        var caret = CFRange(location: location, length: 0)
        if let place = AXValueCreate(.cfRange, &caret) {
            _ = AXUIElementSetAttributeValue(field, kAXSelectedTextRangeAttribute as CFString, place)
        }
    }

    // Where a new text ends: right before what stood below it. An empty editor of a web page counts a line of its own, which is gone once it
    // holds a text.
    nonisolated static func end(in held: String, above below: String) -> Int { held.utf16.count - (held.hasSuffix(below) ? below.utf16.count : 0) }

    // Whether a field is a part of a web page, in a browser or in an app that shows its texts with one, as Outlook does.
    private func inPage(_ field: AXUIElement) -> Bool {
        var names: CFArray?
        AXUIElementCopyAttributeNames(field, &names)
        return (names as? [String])?.contains("AXDOMIdentifier") == true
    }

    // Whether a field takes text without keys. One on a web page says yes to a new selected text and shows none. Where the page is WebKit's, such as
    // the editor of Outlook or a page in Safari, it takes text the way it takes typing, and elsewhere only as keys.
    private func takesText(_ field: AXUIElement) -> Bool {
        var names: CFArray?
        AXUIElementCopyParameterizedAttributeNames(field, &names)
        return (names as? [String])?.contains("AXTextOperation") == true || !inPage(field)
    }

    // Puts text where the caret is, or in the place of what is selected.
    private func enter(_ text: String, into field: AXUIElement) {
        var answer: CFTypeRef?
        if let place = try? attribute(field, "AXSelectedTextMarkerRange"),
           AXUIElementCopyParameterizedAttributeValue(field, "AXTextOperation" as CFString, [
               "AXTextOperationMarkerRanges": [place], "AXTextOperationType": "TextOperationReplacePreserveCase",
               "AXTextOperationReplacementString": text, "AXTextOperationSmartReplace": false,
           ] as CFDictionary, &answer) == .success { return }
        _ = AXUIElementSetAttributeValue(field, kAXSelectedTextAttribute as CFString, text as CFString)
        noticed(field)
    }

    // An app learns that a document changed when it handles an event, and text put in through Accessibility is none. TextEdit
    // closed a new document without asking, and its text was gone. This event says that no key such as Shift is held.
    private func noticed(_ field: AXUIElement) {
        guard let pid = try? processID(field), let event = CGEvent(keyboardEventSource: nil, virtualKey: 56, keyDown: false) else { return }
        event.type = .flagsChanged
        event.flags = []
        post(event, to: pid)
    }

    // The editor that holds what Bob wrote in this window, and that part of its text.
    private func ownText(_ pieces: [String], in window: AppWindow) -> (index: Int, range: CFRange, text: String)? {
        for (index, control) in window.controls.enumerated() where !pieces.isEmpty && control.more == AppControl.heldText && control.actions.contains("add") {
            guard let text = try? attribute(window.elements[index], kAXValueAttribute) as? String, let range = Self.part(of: text, written: pieces) else { continue }
            return (index, range, (text as NSString).substring(with: NSRange(location: range.location, length: range.length)))
        }
        return nil
    }

    // Puts a new text in the place of a part of the old one. The rest of the field stays as it is.
    func replace(_ range: CFRange, in field: AXUIElement, with text: String) async throws -> Bool {
        guard takesText(field) else { return false }
        let held = { try self.attribute(field, kAXValueAttribute) as? String ?? "" }, before = try held()
        var end = range.location + range.length
        let below = (before as NSString).substring(from: end)
        // The old text or the new one can stay selected, and the next key of the person must not take its place.
        defer { moveCaret(in: field, to: end) }
        guard try await select(range, in: field) else { return false }
        enter(text, into: field)
        // The new text can be a part of the old one, such as five links of ten, so all of the field has to be as it should.
        let wanted = Self.plain((before as NSString).replacingCharacters(in: NSRange(location: range.location, length: range.length), with: text))
        return try await settles(page: true) {
            let now = try held()
            guard now != before, Self.plain(now) == wanted else { return false }
            end = Self.end(in: now, above: below)
            return true
        }
    }

    // Writes a text of Bob's anew, in an email with the subject that goes with it. One that the person has changed stays theirs.
    private func rewrite(_ text: String, _ own: (index: Int, range: CFRange, text: String), then: [AppDecision], in snapshot: AppWindow,
                         completed: [Interaction.Attempt], told: String) async throws -> [Interaction.Attempt] {
        let editor = snapshot.elements[own.index], page = snapshot.page != nil, before = try held(by: editor)
        if try await !replace(own.range, in: editor, with: text) {
            guard try held(by: editor) == before else { throw MasterError("The window did not take the new text. Check it before you go on.") }
            try await type(text, over: own.range, in: editor, page: page)
        }
        var done = [Interaction.Attempt(kind: "set", label: snapshot.controls[own.index].label, changed: true, verifiedInput: told)]
        for change in then {
            guard let index = change.index, snapshot.controls.indices.contains(index), let value = change.value else { continue }
            let field = snapshot.elements[index], label = snapshot.controls[index].label
            guard let known = completed.last(where: { $0.label == label })?.verifiedInput, try Self.holds(attribute(field, kAXValueAttribute) as? String, known) else { continue }
            _ = try await perform(change, on: field, page: false)
            done.append(.init(kind: "set", label: label, changed: true, verifiedInput: value))
        }
        return done
    }

    // Returns whether the app confirmed the action. A change of text or selection is read back here, or it throws.
    // A web page takes a change a moment after it is made, so what it holds is read again for a second and a half.
    func settles(page: Bool, _ holds: () throws -> Bool) async throws -> Bool {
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
    // An app may put in more meanwhile, such as a signature.
    nonisolated static func added(_ text: String, to before: String, now after: String) -> Bool {
        let prior = plain(before), final = plain(after), addition = plain(text)
        if addition.isEmpty { return after.utf16.count > before.utf16.count && after.contains(text) }
        guard final.count >= prior.count + addition.count else { return false }
        return final.ranges(of: addition).contains { prior.isEmpty || final.replacingCharacters(in: $0, with: "").contains(prior) }
    }

    nonisolated static func plain(_ value: String) -> String {
        value.lowercased().replacingOccurrences(of: "’", with: "'").replacingOccurrences(of: "‘", with: "'")
            .replacingOccurrences(of: "“", with: "\"").replacingOccurrences(of: "”", with: "\"")
            .filter { !$0.isWhitespace }
    }

    // The part of a field's text that Bob wrote, in one piece or in several, or nothing once anything else stands in it.
    nonisolated static func part(of text: String, written pieces: [String]) -> CFRange? {
        var letters: [Character] = [], places: [Range<Int>] = [], at = 0
        for character in text {
            let end = at + character.utf16.count
            for letter in plain(String(character)) {
                letters.append(letter)
                places.append(at..<end)
            }
            at = end
        }
        let found = pieces.compactMap { letters.firstRange(of: Array(plain($0))) }
        guard found.count == pieces.count, let first = found.map(\.lowerBound).min(), let last = found.map(\.upperBound).max(),
              first < last, last - first == found.map(\.count).reduce(0, +) else { return nil }
        return CFRange(location: places[first].lowerBound, length: places[last - 1].upperBound - places[first].lowerBound)
    }

    // Whether a selection takes in all of a field's text but the blank space at its end.
    nonisolated static func covers(_ selected: CFRange, _ text: String) -> Bool {
        let ending = String(text.reversed().prefix(while: \.isWhitespace)).utf16.count
        return selected.location == 0 && selected.length >= text.utf16.count - ending && selected.length <= text.utf16.count
    }

    // How typing as keys ends when the field does not go along.
    static let noFocus = MasterError("The field did not take the keyboard focus. Click in it and ask again.", recoverable: true)
    // The text may be there all the same. Setting a field again replaces it, and adding it again would double it.
    static func notTyped(adding: Bool) -> MasterError {
        MasterError("Bob typed the text and the field does not show it. Check the field before retrying.", recoverable: !adding)
    }
    static let noCaret = MasterError("Could not place the caret in the text. Click where the text should go and ask again.", recoverable: true)
    private static let notSet = MasterError("Could not verify the text change.", recoverable: true)

    // Whether a field holds the keyboard focus of its app. That shows a moment after the focus is given, and a window that has
    // just opened can take it away again: `asking` gives it anew.
    func hasKeys(_ element: AXUIElement, asking: Bool = false) async throws -> Bool {
        let app = AXUIElementCreateApplication(try processID(element))
        return try await settles(page: true) {
            if try attribute(app, kAXFocusedUIElementAttribute).map({ CFEqual($0, element) }) == true { return true }
            if asking { _ = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue) }
            return false
        }
    }

    // Gives a field the keyboard focus with a real click in it, for one that takes none through Accessibility.
    func clickInto(_ element: AXUIElement) async throws -> Bool {
        guard let window = try attribute(element, kAXWindowAttribute), let place = frame(element) else { return false }
        try sendInput("click", window: window as! AXUIElement, element: element, visual: VisualLabel(text: "", frame: place))
        return try await hasKeys(element)
    }

    // Types `text` over what a field holds, as keys, for a field that takes no text through Accessibility. A field for people
    // goes on with the name it finds.
    private func typeOver(_ element: AXUIElement, with text: String, page: Bool, people: Bool = false) async throws {
        var ready = try await hasKeys(element, asking: true)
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
                  let selected = try selectedRange(of: element), Self.covers(selected, existing) else { throw Self.notSet }
        }
        if !text.isEmpty { try await typeText(text, into: element, follows: !page) } else if !existing.isEmpty {
            try sendInput("deleteKey", window: element, element: element, visual: nil)
        }
        // A field may correct what is typed, so it has to hold about as much as the text, and not what it held.
        let fits = { (now: String) in
            !text.isEmpty && now != existing && (abs(now.utf16.count - text.utf16.count) <= max(2, text.utf16.count / 4) || people && now.localizedCaseInsensitiveContains(text))
        }
        guard try await settles(page: true, { let now = try held(); return Self.holds(now, text) || fits(now) }) else { throw Self.notTyped(adding: false) }
    }

    // The field a search takes its words in. A window can fold it into a button: a press opens it, and the keyboard goes
    // to it.
    private func openSearch(_ item: AXUIElement) async throws -> AXUIElement {
        guard !writable(item, kAXValueAttribute), offered(by: item).contains(kAXPressAction) else { return item }
        _ = AXUIElementPerformAction(item, kAXPressAction as CFString)
        let app = AXUIElementCreateApplication(try processID(item))
        var field: AXUIElement?
        _ = try await settles(page: true) {
            guard let focused = try attribute(app, kAXFocusedUIElementAttribute), CFGetTypeID(focused) == AXUIElementGetTypeID() else { return false }
            field = try part(unsafeBitCast(focused, to: AXUIElement.self), Part.kind).flatMap { try role(of: $0) == "AXSearchField" ? $0.item : nil }
            return field != nil
        }
        guard let field else { throw MasterError("Could not open the search field.", recoverable: true) }
        return field
    }

    // What an app answered to an action, once it has.
    final class Answer: @unchecked Sendable {
        var value: AXError?
        init(_ value: AXError? = nil) { self.value = value }
    }

    // Asks for an action without waiting long for the answer: an app gives none before the menu or the dialog it opened is
    // closed again, or for two seconds and more. What its window shows meanwhile says more.
    private func send(_ command: String, to element: AXUIElement) async throws -> Answer {
        let answer = Answer()
        DispatchQueue.global(qos: .userInitiated).async {
            let value = AXUIElementPerformAction(element, command as CFString)
            DispatchQueue.main.async { answer.value = value }
        }
        for _ in 0..<20 where answer.value == nil { try await Task.sleep(for: .milliseconds(10)) }
        // A control that is gone took nothing.
        guard answer.value != .invalidUIElement else { throw ObservationError.stale }
        return answer
    }

    // Carries out an action and gives the app's own answer to it.
    @discardableResult func perform(_ decision: AppDecision, on element: AXUIElement, page: Bool) async throws -> Answer {
        try Task.checkCancellation()
        switch decision.kind {
        case "set":
            guard let value = decision.value else { throw Self.notSet }
            let element = try await page ? element : openSearch(element)
            // A date or time area takes a date, and keeps the parts of its own that the text leaves out.
            if try attribute(element, kAXRoleAttribute) as? String == "AXDateTimeArea" {
                guard let held = try attribute(element, kAXValueAttribute) as? Date, let wanted = AppControl.date(from: value, keeping: held) else {
                    throw MasterError("Could not read “\(value.prefix(40))” as a date or a time.", recoverable: true)
                }
                guard AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, wanted as CFDate) == .success,
                      try await settles(page: true, { try attribute(element, kAXValueAttribute) as? Date == wanted }) else {
                    throw MasterError("The app did not take the date. Check its window before retrying.", recoverable: true)
                }
                break
            }
            // A page's field is given the focus as well: the page then takes Return in it.
            if try page || attribute(element, kAXRoleAttribute) as? String == "AXTextArea", writable(element, kAXFocusedAttribute) {
                guard AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success else {
                    throw MasterError("Could not focus the text area.", recoverable: true)
                }
            }
            // Apps search for what is typed, and offer people for it. Some show a text that is only put into such a field and look for
            // nothing.
            var shows = false
            if try !page && (decision.people == true || part(element, Part.kind).flatMap({ try role(of: $0) }) == "AXSearchField") {
                do { try await typeOver(element, with: value, page: page, people: decision.people == true); shows = true } catch is MasterError {}
            }
            // A field that refuses the change, or says yes and shows none, gets the text typed as keys.
            if !shows, AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFString) == .success {
                noticed(element)
                shows = try await settles(page: page, { try Self.holds(attribute(element, kAXValueAttribute) as? String, value) })
            }
            if !shows { try await typeOver(element, with: value, page: page) }
            // The next look at the page then finds the field in focus and can offer Return in it.
            if page { _ = try await settles(page: true) { try attribute(element, kAXFocusedAttribute) as? Bool != false } }
        case "add":
            guard let value = decision.value, !value.isEmpty else { throw Self.notSet }
            let existing = try attribute(element, kAXValueAttribute) as? String ?? ""
            // Links that are asked for again after they went in would stand there twice.
            if value.utf16.count > 160, Self.added(value, to: "", now: existing) { break }
            let own = try attribute(element, kAXFocusedAttribute) as? Bool == true
            let caret = own ? try selectedRange(of: element) : nil, place = try placeForText(in: element, holding: existing)
            if !own {
                _ = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
                moveCaret(in: element, to: place)
            } else if let caret, caret.length > 0 {
                moveCaret(in: element, to: place)
            }
            // Text is added, never put in the place of what is selected: the field has to show a bare caret first.
            guard try existing.isEmpty || selectedRange(of: element)?.length == 0 else {
                throw Self.noCaret
            }
            let held = { (try self.attribute(element, kAXValueAttribute) as? String) ?? "" }, people = decision.people == true && !page
            let inserted = { try Self.added(value, to: existing, now: held()) || people && held() != existing && held().localizedCaseInsensitiveContains(value) }
            if !people, takesText(element) {
                enter(value, into: element)
                if try await settles(page: true, inserted) { break }
            }
            // An editor can say yes to the change and show none. Only type if the field is still unchanged.
            guard try held() == existing else { throw Self.notTyped(adding: true) }
            if try await !hasKeys(element) {
                // A click gives the focus and leaves the caret where it landed: it goes back to where the text belongs.
                // The element's focused flag can be stale. Reacquire and verify the actual keyboard target.
                guard try await clickInto(element) else { throw Self.noFocus }
                moveCaret(in: element, to: place)
                guard try existing.isEmpty || selectedRange(of: element).map({ $0.location == place && $0.length == 0 }) == true else {
                    throw Self.noCaret
                }
            }
            guard try held() == existing else { throw Self.notTyped(adding: true) }
            try await typeText(value, into: element, follows: !page)
            guard try await settles(page: true, inserted) else { throw Self.notTyped(adding: true) }
        case "raise":
            // The window comes up in front of the app's other windows and takes the keyboard.
            return Answer(AXUIElementPerformAction(element, kAXRaiseAction as CFString))
        case "act":
            guard let name = decision.value, let own = offered(by: element).first(where: { AppControl.ownName($0) == name }) else { throw ObservationError.stale }
            return try await send(own, to: element)
        case "increment" where decision.value != nil, "decrement" where decision.value != nil:
            return try await slide(element, decision)
        case "select":
            let answer = try collection(of: element).map { AXUIElementSetAttributeValue($0, kAXSelectedChildrenAttribute as CFString, [element] as CFArray) }
                ?? AXUIElementSetAttributeValue(element, kAXSelectedAttribute as CFString, kCFBooleanTrue)
            guard try answer == .success && isMarked(element) else {
                throw MasterError("Could not verify the selection.", recoverable: true)
            }
        default:
            // A page shows another part of itself once a control of that part is brought into view. A browser
            // says yes to scrolling by pages and does nothing.
            if decision.kind.hasPrefix("scroll") {
                return try await Answer(page ? AXUIElementPerformAction(element, "AXScrollToVisible" as CFString)
                    : turnPage(in: element, down: decision.kind == "scrollDown") ? .success : .failure)
            }
            guard var command = AppControl.commands[decision.kind] else { throw MasterError("Invalid app action.") }
            if decision.kind == "press", page, try clickSuggestion(element) { break }
            if decision.kind == "press", !page, !offered(by: element).contains(command) { command = AppControl.open }
            // An app that takes long over a press, such as one that opens a window, answers late or with an error
            // and still carries it out. What its window shows afterwards decides.
            return try await send(command, to: element)
        }
        return Answer(.success)
    }

    // Clicks an entry of the list a page opens under a field, such as "London" for "Lon", as a person does. A press through Accessibility takes the
    // keyboard out of the field first, and many pages close the list then and take nothing. False where this is no such entry or a click cannot reach it.
    private func clickSuggestion(_ entry: AXUIElement) throws -> Bool {
        guard try attribute(entry, kAXRoleAttribute) as? String == "AXStaticText", let place = frame(entry), let window = try attribute(entry, kAXWindowAttribute),
              let field = try attribute(AXUIElementCreateApplication(processID(entry)), kAXFocusedUIElementAttribute),
              let role = try attribute(field as! AXUIElement, kAXRoleAttribute) as? String, ["AXComboBox", "AXTextField", "AXSearchField"].contains(role) else { return false }
        do { try sendInput("click", window: window as! AXUIElement, element: entry, visual: VisualLabel(text: "", frame: place)) } catch is MasterError { return false }
        return true
    }

    // The closest part around a control that `fits`.
    private func around(_ element: AXUIElement, _ fits: (AXUIElement) throws -> Bool) throws -> AXUIElement? {
        var one = element
        for _ in 0..<8 {
            guard let above = try attribute(one, kAXParentAttribute), CFGetTypeID(above) == AXUIElementGetTypeID() else { return nil }
            one = unsafeBitCast(above, to: AXUIElement.self)
            if try fits(one) { return one }
        }
        return nil
    }

    // Marks several entries of a list together. Many lists take all of them at once, and Outlook's keeps only one. A click with the Command key held adds an entry,
    // or takes one away that is marked, as a person does it. `adding`: what is marked already stays so.
    func mark(_ rows: [AXUIElement], adding: Bool, in window: AppWindow, unless takenOver: Int) async throws {
        let failed = MasterError("Could not mark these entries together.", recoverable: true)
        guard let list = try around(rows[0], { rowCount(of: $0) != nil }), try rows.allSatisfy({ row in try around(row) { CFEqual($0, list) } != nil }) else { throw failed }
        let marked = { (row: AXUIElement) in try self.attribute(row, kAXSelectedAttribute) as? Bool == true }
        // A row shows its mark within a twentieth of a second.
        func shows(_ row: AXUIElement, _ mark: Bool) async throws -> Bool {
            for _ in 0..<60 where try marked(row) != mark { try await Task.sleep(for: .milliseconds(15)) }
            return try marked(row) == mark
        }
        let all = { try self.attribute(list, kAXSelectedRowsAttribute) as? [AXUIElement] }
        if !adding {
            _ = AXUIElementSetAttributeValue(list, kAXSelectedRowsAttribute as CFString, rows as CFArray)
            // All of them can be marked with others beside them.
            let done = { let now = try all()?.count; return try rows.allSatisfy(marked) && (now == nil || now == rows.count) }
            for _ in 0..<3 where try !done() { try await Task.sleep(for: .milliseconds(20)) }
            if try !done() {
                try await markAlone(rows[0], in: list)
                for _ in 0..<20 where try all().map({ $0.count > 1 }) == true { try await Task.sleep(for: .milliseconds(15)) }
            }
            guard try await shows(rows[0], true) else { throw failed }
        }
        let before = try adding ? all()?.count : 0, left = try rows.filter { try !marked($0) }
        let others = try adding ? [] : (all() ?? []).filter { one in !rows.contains { CFEqual($0, one) } }
        let area = try around(list) { try attribute($0, kAXRoleAttribute) as? String == "AXScrollArea" }
        for row in left + others {
            try await checkpoint()
            guard takeovers() == takenOver else { throw ObservationError.stale }
            let stood = try marked(row)
            if let area { try await bring(row, of: list, into: area) }
            // The first row of a page and its last one are often in view only in part.
            guard let whole = frame(window.name(of: row) ?? row) else { throw failed }
            do { try sendInput("click", window: window.window, element: row, visual: VisualLabel(text: "", frame: area.flatMap(frame).map(whole.intersection) ?? whole), holding: .maskCommand) }
            catch let covered as MasterError { throw MasterError(covered.message, recoverable: true) }
            guard try await shows(row, !stood) else { throw failed }
        }
        // What the next step does goes for everything that is marked.
        let wanted = adding ? before.map { $0 + left.count } : rows.count
        guard try rows.allSatisfy(marked), try all().flatMap({ now in wanted.map { now.count == $0 } }) != false else { throw failed }
    }

    // Marks one entry and lets go of the others. Outlook's list says yes to the first way and does nothing, and most others do nothing for a row that is told to be
    // marked and is so already, with others beside it.
    private func markAlone(_ row: AXUIElement, in list: AXUIElement) async throws {
        _ = AXUIElementSetAttributeValue(list, kAXSelectedRowsAttribute as CFString, [row] as CFArray)
        for _ in 0..<3 {
            if let marked = try attribute(list, kAXSelectedRowsAttribute) as? [AXUIElement], marked.count == 1, try attribute(row, kAXSelectedAttribute) as? Bool == true { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        _ = AXUIElementSetAttributeValue(row, kAXSelectedAttribute as CFString, kCFBooleanTrue)
    }

    // Moves a list until one of its rows is in view. A row that is not has its place all the same.
    private func bring(_ row: AXUIElement, of list: AXUIElement, into area: AXUIElement) async throws {
        guard let shown = frame(area), let whole = frame(list), let place = frame(row), !shown.contains(CGPoint(x: shown.midX, y: place.midY)),
              whole.height > shown.height, let bar = try scrollBar(of: area) else { return }
        let to = (place.midY - whole.minY - shown.height / 2) / (whole.height - shown.height)
        _ = AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, Double(min(max(to, 0), 1)) as CFNumber)
        for _ in 0..<20 where frame(row).map({ shown.contains(CGPoint(x: shown.midX, y: $0.midY)) }) != true { try await Task.sleep(for: .milliseconds(20)) }
    }

    // Adds the entries of a list below this one to what the window lists, whether they are in view or not. A page of a list takes a second to scroll, and in that time an
    // app tells what a hundred entries are. Many load more once the end of their list comes into view: Outlook found forty emails at first and a thousand in the end.
    // Nothing when no more come. `again`: that many entries from the top of the list on take the place of those the window lists.
    func further(below index: Int, in snapshot: AppWindow, of target: String, again: Int? = nil) async throws -> AppWindow? {
        let last = snapshot.elements[index], number = snapshot.controls[index].list, untold = MasterError("This list does not tell what its entries out of view are.", recoverable: true)
        guard let list = try around(last, { rowCount(of: $0) != nil }) else { throw untold }
        let all = { try self.attribute(list, kAXRowsAttribute) as? [AXUIElement] ?? [] }
        // `known`: the place in the list of the last entry that was read. An entry can be another element once it comes into view, but its place stays the same.
        // `filling`: how often a few entries that say nothing yet are waited for. Outlook had one at the end of its list, 0.4 seconds after a search.
        var next = snapshot, place = index + 1, known = -1, read = 0, filling = 10
        if again != nil {
            let old = snapshot.controls.indices.filter { snapshot.controls[$0].role == "AXRow" && snapshot.controls[$0].list == number }
            place = old[0]
            for at in old.reversed() { (next.controls.remove(at: at), next.elements.remove(at: at)) }
        } else if let at = try all().firstIndex(where: { CFEqual($0, last) }) { known = at } else { throw ObservationError.stale }
        // One that tells nothing of the others is read page by page from here on.
        if again != nil, let bar = try around(list, { try scrollBar(of: $0) != nil }).flatMap(scrollBar) { _ = AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, 0.0 as CFNumber) }
        while read == 0 {
            let rows = try all().dropFirst(known + 1).prefix(again ?? 300), before = known
            if rows.isEmpty {
                guard let count = rowCount(of: list), let bar = try around(list, { try scrollBar(of: $0) != nil }).flatMap(scrollBar) else { return nil }
                _ = AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, 1.0 as CFNumber)
                for _ in 0..<25 where rowCount(of: list) == count { try await Task.sleep(for: .milliseconds(40)) }
                guard rowCount(of: list) != count else { return nil }
                continue
            }
            let deadline = ContinuousClock.now.advanced(by: .seconds(1))
            for (at, row) in rows.enumerated() where .now < deadline {
                try Task.checkCancellation()
                // Some apps say nothing of any entry that is out of view. Else one without a word is a line between two others, or one that Bob may not read.
                if at == 6, read == 0, !snapshot.tells { break }
                known += 1
                guard var line = try entry(row) else { continue }
                line.control.list = number
                next.controls.insert(line.control, at: place + read)
                next.elements.insert(row, at: place + read)
                if let name = line.name { next.entries.append((row, name)) }
                read += 1
            }
            if read > 0 || snapshot.tells { continue }
            guard rows.count < 6, filling > 0 else { throw untold }
            (known, filling) = (before, filling - 1)
            try await Task.sleep(for: .milliseconds(100))
        }
        next.tells = true
        next.read = .now
        return next
    }

    // An entry of a list by itself, named as `snapshot` names it, in view or not. The app makes the view of one that is not anew for every question, and some keep it for a
    // moment only. So Bob asks for little, and reads one entry to its end before the next: Outlook took ten thousandths of a second for each when they were read as the window is.
    private func entry(_ row: AXUIElement) throws -> (control: AppControl, name: AXUIElement?)? {
        var parents: [Int] = [], rows: [Int: Row] = [:], texts: [FormText] = [], unnamed: [Found] = [], own: AppControl?
        func read(_ item: AXUIElement, under parent: Int, depth: Int) throws {
            guard depth < 8, let part = try part(item, Part.ofWindow), let role = try role(of: part) else { return }
            let node = parents.count
            parents.append(parent)
            if node == 0 {
                own = try describe(part, role: role)
                guard own == nil, let selected = try attribute(part, kAXSelectedAttribute) as? Bool, writable(item, kAXSelectedAttribute) else { return }
                rows[node] = .init(item: item, selected: selected, selectable: true)
            } else if ["AXStaticText", "AXCell", "AXTextField"].contains(role), let text = try words(of: part, role: role) {
                texts.append(.init(label: text, from: .init(part: part, role: role, section: nil, node: node, parent: parent, at: 0)))
            }
            for child in try attribute(part, kAXChildrenAttribute) as? [AXUIElement] ?? [] { try read(child, under: node, depth: depth + 1) }
        }
        try read(row, under: 0, depth: 0)
        if let own { return (own, nil) }
        var result = AppWindow(window: row, menu: nil)
        return try listEntries(rows, texts, parents: parents, unnamed: &unnamed, in: &result).first.map { ($0.control, result.entries.first?.name) }
    }

    // The entries of a list that are marked together, also those out of view. A row that went out of view can be gone from its list, so the next one is asked then.
    func marked(in window: AppWindow) throws -> [AXUIElement] {
        var known = Set<Int>()
        for (index, control) in window.controls.enumerated() {
            guard control.role == "AXRow", let number = control.list, !known.contains(number), let list = try around(window.elements[index], { rowCount(of: $0) != nil }) else { continue }
            known.insert(number)
            if let rows = try attribute(list, kAXSelectedRowsAttribute) as? [AXUIElement], rows.count > 1 { return rows }
        }
        return []
    }

    // A command can be off only because one of the marked entries is not on this Mac in full yet. Outlook forwards several emails together once it has loaded each of
    // them, and it begins to load one when that one alone has been marked for more than a fifth of a second. False: the command stays off.
    func wake(_ rows: [AXUIElement], for command: String, in window: AppWindow, unless takenOver: Int, progress: (String) -> Void) async throws -> Bool {
        let app = try processID(window.window)
        guard try menuEntry(command, pid: app) != nil, let list = try around(rows[0], { rowCount(of: $0) != nil }) else { return false }
        // The menus follow the marks a moment later: those of Finder up to a second.
        func comes(within tries: Int) async throws -> Bool {
            for _ in 0..<tries {
                if let entry = try menuEntry(command, pid: app), try attribute(entry, kAXEnabledAttribute) as? Bool != false { return true }
                try await Task.sleep(for: .milliseconds(100))
            }
            return false
        }
        if try await comes(within: 8) { return true }
        guard rows.count > 1 else { return false }
        progress("Loading the marked entries…")
        // A Mac or a network that is busy gets more time in the second round.
        for pause in [300, 700] {
            for row in rows {
                try await checkpoint()
                guard takeovers() == takenOver else { throw ObservationError.stale }
                try await markAlone(row, in: list)
                try await Task.sleep(for: .milliseconds(pause))
            }
            try await mark(rows, adding: false, in: window, unless: takenOver)
            if try await comes(within: 12) { return true }
        }
        return false
    }

    // Moves a slider until it shows the number it was given, or goes no further. Step by step, a picture and a decision went to each hour of a day.
    private func slide(_ element: AXUIElement, _ decision: AppDecision) async throws -> Answer {
        guard let wanted = decision.value.flatMap(Double.init), let command = AppControl.commands[decision.kind] else { throw MasterError("Invalid app action.") }
        let up = decision.kind == "increment", shown = { try (self.attribute(element, kAXValueAttribute) as? NSNumber)?.doubleValue }
        // Most sliders of an app take the number itself, and few of a page.
        if writable(element, kAXValueAttribute), AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, wanted as CFNumber) == .success,
           try await settles(page: false, { try shown() == wanted }) { return Answer(.success) }
        var answer = Answer(.success)
        let deadline = ContinuousClock.now.advanced(by: .seconds(8))
        while let stood = try shown(), up ? stood < wanted : stood > wanted, .now < deadline {
            try Task.checkCancellation()
            answer = try await send(command, to: element)
            for _ in 0..<30 where try shown() == stood { try await Task.sleep(for: .milliseconds(10)) }
            if try shown() == stood { break }
        }
        return answer
    }

    // What Bob asks about before it carries out an action on a control of a window.
    func step(for decision: AppDecision, on control: AppControl, _ element: AXUIElement, in snapshot: AppWindow, target: String,
                      goal: String) throws -> Step {
        var action = Step(kind: decision.kind, target: target, control: "\(control.role) · \(control.label)",
                          value: decision.value, ifMissing: nil, goal: goal)
        action.irreversible = decision.irreversible
        action.answered = decision.answered
        if Step.pays(on: snapshot.page) { action.paying = true }
        if decision.kind == "set", try holdsText(element) { action.replaces = true }
        return action
    }

    // How several entries that were marked together are told.
    private static func told(_ places: [Int], in window: AppWindow) -> String {
        "\(places.count) entries: " + places.prefix(4).map { String(window.controls[$0].label.prefix(70)) }.joined(separator: "; ") + (places.count > 4 ? "; …" : "")
    }

    func apply(_ decision: AppDecision, in snapshot: AppWindow, visual: Bool, goal: String, target: String, holding: String,
               approve: @MainActor (Step) async throws -> Bool) async throws -> (AppWindow, Interaction.Attempt) {
        // An entry that is marked offers no "select", and it can be one of those that are to be marked without others beside them.
        guard let index = decision.index, snapshot.controls.indices.contains(index),
              snapshot.controls[index].actions.contains(decision.kind) || decision.also != nil && snapshot.controls[index].state == "selected" else { throw MasterError("Invalid app action.") }
        let control = snapshot.controls[index], element = snapshot.elements[index]
        if decision.kind == "inspectMenu" {
            let next = try await observe(target, menu: element, visual: visual)
            guard next.menu != nil, CFEqual(snapshot.window, next.window) else { throw MasterError("The app menu changed.") }
            return (next, .init(kind: decision.kind, label: control.label, changed: true))
        }
        let action = try step(for: decision, on: control, element, in: snapshot, target: target, goal: goal), takenOver = takeovers()
        guard try await approve(action) else { throw CancellationError() }
        try Task.checkCancellation()
        let before = snapshot.menu != nil ? try await observe(target, visual: visual) : nil
        let others = decision.also ?? [], together = decision.also != nil
        // Right after a look, and in a window that takes long to read, Bob asks about the chosen control alone. What asks
        // the person first always gets a second look at the whole window. Entries that are marked together can be out of view, where no look lists them.
        let known = !visual && snapshot.menu == nil && !action.asksFirst && (together || snapshot.fresh || snapshot.slow) && !decision.kind.hasPrefix("scroll")
            && ([index] + others).allSatisfy { snapshot.controls.indices.contains($0) && (try? stands($0, for: decision.kind, in: snapshot, target: target)) == true }
        let current = known ? snapshot : try await observe(target, menu: snapshot.menu, visual: visual)
        // A page can go on to an address that takes an order without loading anew. Bob then looks again and asks.
        if action.paying != true, Step.pays(on: current.page) { throw ObservationError.stale }
        // The chosen control has to be listed still, as it was, in the same window. The rest of the list may have
        // moved: a window changes by itself as a web page does, and a new mail in Outlook goes on filling its window
        // for seconds after it opens.
        let page = snapshot.page != nil
        guard CFEqual(snapshot.window, current.window), current.lists(control, element: element),
              others.allSatisfy({ snapshot.controls.indices.contains($0) && current.lists(snapshot.controls[$0], element: snapshot.elements[$0]) }) else { throw ObservationError.stale }
        // A button can keep its name and identity while the record it acts on changes. New labels may
        // arrive while the window fills, but a changed selection or existing caption needs a fresh decision. An entry says itself what a press opens.
        // What costs money needs the very same window: a price can be a figure alone.
        let same = action.approvalFamily == "money" ? snapshot.controls == current.controls : snapshot.settled(snapshot.restless) == current.settled(snapshot.restless)
        if action.asksFirst && (snapshot.page != current.page || !same) {
            throw ObservationError.stale
        }
        if !page && decision.kind == "press" && control.role != "AXRow" {
            for i in snapshot.controls.indices {
                let old = snapshot.controls[i]
                guard old.caption && !snapshot.restless.contains(snapshot.elements[i]) || old.state == "selected" else { continue }
                if !current.says(old, element: snapshot.elements[i]) { throw ObservationError.stale }
            }
        }
        let verified = ["select", "set", "add"].contains(decision.kind)
        let shot = verified ? nil : await picture(of: current.window, in: target)
        // A list can move without a change in what the window lists.
        let scrolls = decision.kind.hasPrefix("scroll"), stood = scrolls ? scrolled(element) : nil
        if control.label.hasSuffix(AppControl.unlabeledArea), decision.kind.hasSuffix("Key") {
            guard let text = try attribute(element, kAXValueAttribute) as? String, !text.isEmpty, goal.contains(text) else {
                throw MasterError("Review the draft before sending. The text does not match your request.")
            }
        }
        let label = snapshot.visualLabel(index)
        if decision.kind == "click", label?.matches(current.labels) != true {
            throw ObservationError.stale
        }
        // The person may have done this by hand since the planner saw the window.
        try await checkpoint()
        guard takeovers() == takenOver else { throw ObservationError.stale }
        Self.sent = Sent()
        var answer = Answer(.success)
        let subrole = { (window: AXUIElement) in (try? self.attribute(window, kAXSubroleAttribute)) as? String }
        // An entry of a small window of choices, such as the places Outlook can search, takes no notice of a press and still says yes. Such a window lies in front of
        // everything else, so the entry gets a click, as from a person.
        let choice = !page && decision.kind == "press" && control.role == "AXRow" && !action.asksFirst && subrole(current.window) == kAXUnknownSubrole
        // An entry of a collection is opened as a person does it, with two clicks where it is in view.
        let twice = try !page && decision.kind == "press" && control.role == "AXRow" && collection(of: element) != nil
        if together {
            try await comeBack(to: processID(current.window))
            try await mark([element] + others.map { snapshot.elements[$0] }, adding: decision.keep == true, in: current, unless: takenOver)
        } else if control.role == "AXMenu" {
            _ = AXUIElementPerformAction(element, kAXCancelAction as CFString)
        } else if decision.kind == "click" || decision.kind.hasSuffix("Key") {
            try await comeBack(to: processID(current.window))
            try sendInput(decision.kind, window: current.window, element: element, visual: label)
        } else if twice, let whole = frame(element) {
            try await comeBack(to: processID(current.window))
            let area = try around(element) { try attribute($0, kAXRoleAttribute) as? String == "AXScrollArea" }
            do { try sendInput("click", window: current.window, element: element, visual: VisualLabel(text: "", frame: area.flatMap(frame).map(whole.intersection) ?? whole), twice: true) }
            catch let failed as MasterError { throw MasterError(failed.message, recoverable: !action.asksFirst) }
        } else if choice, let place = frame(element),
                  (try? sendInput("click", window: current.window, element: element, visual: VisualLabel(text: control.label, frame: place))) != nil {
        } else {
            // The row of an entry takes the selection, and what names it everything else. An action of the app's own can belong
            // to either.
            let name = current.name(of: element) ?? element
            let own = decision.kind == "act" && !offered(by: name).contains { AppControl.ownName($0) == decision.value }
            let part = decision.kind == "select" || own ? element : name
            do {
                answer = try await perform(decision, on: part, page: page)
                // Outlook takes an address for a recipient once Tab confirms it, and until then its suggestions lie over the email.
                if !page, decision.people == true, decision.value?.contains("@") == true { try? sendInput("tabKey", window: current.window, element: part, visual: nil) }
            }
            // Nothing that is final is tried another way, or again when its button is gone with the press.
            catch let failed as MasterError where action.asksFirst { throw MasterError(failed.message) }
            catch ObservationError.stale where action.asksFirst {
                throw MasterError("The app did not confirm the action. Check its window before retrying.")
            }
            // A press only marks a choice in a list the page opened. Return takes it and closes the list.
            if page, snapshot.menu == nil, control.role == "AXMenuItem", decision.kind == "press" {
                let app = AXUIElementCreateApplication(try processID(current.window))
                guard try await settles(page: true, { try attribute(app, kAXFocusedUIElementAttribute).map { CFEqual($0, element) } == true }) else {
                    throw MasterError("Could not mark that choice. Check the page before retrying.", recoverable: true)
                }
                try sendInput("returnKey", window: current.window, element: element, visual: nil)
            }
        }
        // Finder's sidebar marks the entry Bob selects and goes nowhere: it waits for a click. A click on a name that can be
        // typed into would start to change it, so only an entry with a plain text for a name gets one.
        let title = decision.kind == "select" && !together ? try current.name(of: element).flatMap { try attribute($0, kAXRoleAttribute) as? String == "AXStaticText" ? $0 : nil } : nil
        // A figure can change in the same moment, such as the free space Finder shows below its list.
        func unmarked(_ window: AppWindow) -> [AppControl] {
            window.controls.map { control in
                let row = control.role == "AXRow"
                return .init(role: control.role, label: control.words, actions: row ? [] : control.actions, state: row ? nil : control.state)
            }
        }
        // Whether a picture showed the window as it was before the action.
        var looksSame = false
        // A full address needs nobody to choose from.
        let name = decision.people == true ? decision.value.flatMap { $0.contains("@") ? nil : $0 } : nil
        // A page's field with a list, such as one for a city, takes only an entry of it. The page asks its server for them: that takes up to a second.
        let words = name ?? (page && decision.kind == "set" && control.role == "AXComboBox" ? decision.value : nil)
        // A menu the app has open shows its chosen entry marked for a moment, then closes, and only then does the app
        // act: a sheet that asks to confirm comes up after that. Bob looks once more after the menu has closed.
        let fromOpenMenu = !page && snapshot.menu == nil && control.role == "AXMenuItem" && decision.kind == "press"
        var menuClosed = false
        // An entry of a list of suggestions, such as the one below Finder's search field, can refuse the press at once.
        // The list then stays open.
        let confirmed = { answer.value == .success }, refused = fromOpenMenu && ![nil, .success, .cannotComplete].contains(answer.value)
        var staysOpen = false
        // An app that is busy with the action may give no answer for a moment. Bob looks again, for six seconds at most.
        // An action the app did not confirm gets all of that time to show in the window.
        func shown(until last: Int) async throws -> (AppWindow, Bool) {
            let waits = [80, 170, 350, 600, 900, 1500, 2500]
            for delay in waits {
                try await Task.sleep(for: .milliseconds(delay))
                var next: AppWindow
                do {
                    next = try await observe(target, visual: visual)
                    for _ in 0..<5 where next.opens(since: current) {
                        try await Task.sleep(for: .milliseconds(100))
                        next = try await observe(target, visual: visual)
                    }
                } catch is AppUnreadable where delay != waits.last { continue }
                if fromOpenMenu, delay != waits.last {
                    staysOpen = next.elements.contains { CFEqual($0, element) }
                    if staysOpen ? delay < last : !menuClosed {
                        menuClosed = !staysOpen
                        continue
                    }
                }
                var changed = verified && title == nil || !CFEqual(current.window, next.window)
                    || (title == nil ? next.controls != (before ?? current).controls : unmarked(next) != unmarked(before ?? current))
                    || next.whole != current.whole || scrolls && scrolled(element) != stood
                // A window can show something new without changing its list of controls.
                if !changed, let shot, let now = await picture(of: next.window, in: target) {
                    changed = Sight.difference(Sight.whole(shot), Sight.whole(now)) > Sight.noise
                    looksSame = !changed
                }
                // Who a name can mean, or what a page offers for the words, comes up a moment after it was typed.
                if let words, delay < (name == nil ? 900 : 600), next.offers(words, since: current).isEmpty { continue }
                // Read before the next page is there, the press looks as if it had done nothing, and Bob would press again.
                let onItsWay = next.blank && !current.blank || index >= snapshot.own && (current.isLeft(in: next) || current.opensTab(in: next))
                if onItsWay, delay != waits.last { continue }
                // A menu or a box that has just come up still grows: its last entries are not in view yet, and a click would miss. One that closes shrinks first.
                if changed, delay < last, choice || !CFEqual(current.window, next.window), subrole(next.window) != kAXStandardWindowSubrole {
                    let size = frame(next.window)
                    try await Task.sleep(for: .milliseconds(60))
                    if size == nil || frame(next.window) != size { continue }
                }
                if changed || delay >= last { return (next, changed) }
                // What it did shows in another app. A second try would open the same file twice.
                if cameUp(over: target) != nil { return (next, true) }
            }
            throw MasterError("Could not verify this action.")
        }
        // A list with a scroll bar has moved by now, or stands at its end. Where the app looked while Bob typed, there is
        // hardly anything left to come of confirming the search.
        let found = snapshot.searched && control.role == "AXSearchField"
        var (next, changed) = try await shown(until: stood != nil ? 170 : refused ? 350 : !confirmed() ? 2500 : found || title != nil ? 350 : 900)
        if let title {
            if !changed, let place = frame(title),
               (try? sendInput("click", window: current.window, element: element, visual: VisualLabel(text: control.label, frame: place))) != nil {
                (next, _) = try await shown(until: 600)
            }
            // The entry is selected, whatever the app makes of it.
            changed = true
        }
        // A control that takes no notice of a press gets a real click at its place, once, and only when a picture shows
        // the window as it was, or the list the control is an entry of stays open: a press can go through and change
        // nothing in the list of controls. Never a control that sends, deletes or pays. Where no click can be sent, the
        // press stands as it was.
        if !changed, looksSame || staysOpen, !twice, decision.kind == "press", !action.asksFirst, let place = frame(element),
           (try? sendInput("click", window: current.window, element: element, visual: VisualLabel(text: control.label, frame: place))) != nil {
            // A click that does something shows it at once.
            (next, changed) = try await shown(until: 600)
        }
        guard changed || confirmed() else {
            throw MasterError("The app did not confirm the action. Check its window before retrying.", recoverable: !action.asksFirst)
        }
        let rest = { (window: AppWindow) in window.controls.filter { $0.role != "AXSearchField" } }
        // A search that was folded into a button changes the window by opening, before the app looks for anything.
        next.searched = decision.kind == "set" && control.role == "AXSearchField" && !control.actions.contains("press") && rest(next) != rest(current)
        var attempt = Interaction.Attempt(kind: decision.kind, label: others.isEmpty ? control.label : Self.told([index] + others, in: snapshot), changed: changed)
        if scrolls, changed, let name = decision.value {
            (next, attempt.problem) = try await scrollOn(decision.kind, control, to: name, from: next, besides: snapshot, target: target)
        }
        if ["set", "add"].contains(decision.kind), let value = decision.value {
            attempt.verifiedInput = Interaction.Attempt.entered(value, goal: goal, holding: holding)
        }
        attempt.offered = name.map { Array(next.offers($0, since: current).prefix(12)) }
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
            throw MasterError("This window is too small or too narrow for Jev to look at.", recoverable: true)
        }
        func ask(_ picture: CGImage, _ first: Sight.FirstLook?) async throws -> Sight.Place {
            guard let png = Sight.png(picture) else { throw MasterError("Could not encode the window picture.") }
            let image = png.base64EncodedString()
            let reply = try await bridge.request(.init(op: "locate", plannerKey: key, wanted: wanted, image: image, first: first))
            guard let place = reply.place else { throw MasterError("No place returned.") }
            return place
        }
        let rough = try await ask(whole, nil)
        guard rough.seen else { throw MasterError("Jev does not see “\(wanted)” in this window.", recoverable: true) }
        let cut = Sight.cut(around: rough.box, in: frame.size)
        let closeUp = Sight.closeUp(shot, cut)
        let place = try await ask(closeUp, .init(box: rough.box, cut: cut, width: whole.width, height: whole.height))
        guard place.seen else { throw MasterError("Jev is not sure where “\(wanted)” is. Nothing was pressed.", recoverable: true) }
        return (frame, cut, closeUp, place.box)
    }

    // Presses a control the app draws itself, at the place Jev finds for it in a picture of the window. The person sees
    // the place ringed on the screen and confirms it first.
    private func press(_ wanted: String, with sight: Sight, in snapshot: AppWindow, visual: Bool, goal: String, target: String,
                       key: String, bridge: MasterBridge,
                       approve: @MainActor (Step) async throws -> Bool) async throws -> (AppWindow, Interaction.Attempt) {
        let window = snapshot.window, takenOver = takeovers()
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
        try await checkpoint()
        guard takeovers() == takenOver else { throw ObservationError.stale }
        Self.sent = Sent()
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
    private func picture(of window: AXUIElement, in target: String, withMenus: Bool = false, missing: ((String) -> Void)? = nil) async -> CGImage? {
        guard pictures else { return nil }
        do {
            if withMenus { return try await captureApp(pid: processID(window), frame: bounds(window)) }
            let title = try attribute(window, kAXTitleAttribute) as? String
            return try await capture(pid: processID(window), frame: bounds(window), title: title)
        } catch {
            missing?(error.localizedDescription)
            return nil
        }
    }

    // The text a window shows, for a later step in another app: what its controls hold, or what a picture of it reads.
    private func collectText(_ window: AXUIElement, in target: String) async throws -> String {
        var lines: [String] = [], seen = Set<String>(), queue = [window], known: Set<AXUIElement> = [window], index = 0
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
            guard let part = try part(item, Part.ofWindow), let role = try role(of: part), role != "AXSecureTextField" else { continue }
            // What a field named as a password or a key holds is never taken along.
            if ["AXTextField", "AXTextArea", "AXSearchField"].contains(role), AppControl.sensitive(try names(part, role: role)) { continue }
            if ["AXStaticText", "AXTextField", "AXTextArea", "AXSearchField", "AXCell", "AXLink", "AXHeading"].contains(role) {
                keep(try attribute(item, kAXValueAttribute) as? String ?? (role == "AXCell" ? words(of: part, role: role) : nil))
                if role == "AXLink" {
                    keep(try attribute(item, kAXTitleAttribute) as? String)
                    keep((try attribute(item, kAXURLAttribute) as? URL)?.absoluteString)
                }
            }
            if let children = try attribute(part, kAXVisibleChildrenAttribute) as? [AXUIElement] ?? attribute(part, kAXChildrenAttribute) as? [AXUIElement] {
                queue.append(contentsOf: children.filter { known.insert($0).inserted }.prefix(3000 - queue.count))
            }
        }
        if lines.joined().count < 20, let shot = await picture(of: window, in: target), let frame = try? bounds(window) {
            for label in try await VisualLabel.recognize(shot, window: frame) { keep(label.text) }
        }
        guard !lines.isEmpty else { throw MasterError("This window shows no text Bob can read.", recoverable: true) }
        return Self.held(lines, separator: "\n").text
    }

    // What a web page gives a later step in another app: the links the planner asked for, each with its title and its
    // address, or else the text of the page. The page reader reads it, under its own rules.
    private func collectPage(_ shown: AppWindow, links: Int?, goal: String, key: String, bridge: MasterBridge) async throws -> (text: String, what: String) {
        guard let address = shown.page else { throw MasterError("This browser window shows no page Bob can read.", recoverable: true) }
        let app = AXUIElementCreateApplication(try processID(shown.window))
        AXUIElementSetMessagingTimeout(app, 0.15)
        // Only a search of videos says how often each was watched and when it came out.
        let videos = links != nil && Self.searchSite(address) == "YouTube"
        guard let page = try await pageText(app, destination: address, includeViews: videos, collectDates: videos, textOnly: links == nil) else {
            throw MasterError("The page changed while Bob read it. Ask again once it has loaded.", recoverable: true)
        }
        guard let links else { return (Self.held(page.lines, separator: "\n").text, "Page text") }
        let chosen = try await page.selectLinks(goal: goal, count: links > 0 ? links : nil, key: key, bridge: bridge)
        guard !chosen.isEmpty else { throw MasterError("This page shows no link that fits.", recoverable: true) }
        let taken = Self.held(chosen.map(\.block), separator: "\n\n")
        guard taken.count > 0 else { throw MasterError("The first link is too long for Bob to carry over.") }
        return (taken.text, taken.count < links ? "Page links, \(taken.count) of \(links)" : "Page links")
    }

    // The most text Bob takes from one place, in UTF-16 units, as the helper counts. It takes twice as much in all.
    nonisolated static let mostHeld = 6000

    // The text Bob holds for the planner: as many whole entries as fit, and how many those are.
    nonisolated static func held(_ entries: [String], separator: String, most: Int = mostHeld) -> (text: String, count: Int) {
        var text = "", count = 0
        for entry in entries {
            let longer = count == 0 ? entry : text + separator + entry
            guard longer.utf16.count <= most else { break }
            text = longer
            count += 1
        }
        return (text, count)
    }

    // What Bob took from one place for the request in progress: a website or an app.
    struct Taken { let place, text: String }

    // One text stays as it is, for it may go into a document as a whole. Of several, each says where it is from and has
    // an equal part of the room.
    nonisolated static func together(_ taken: [Taken]) -> String {
        guard taken.count > 1 else { return taken.first?.text ?? "" }
        let room = min(mostHeld, 2 * mostHeld / taken.count)
        return taken.map { part in
            let from = "From \(part.place):\n"
            return from + held(part.text.components(separatedBy: "\n"), separator: "\n", most: room - from.utf16.count - 2).text
        }.joined(separator: "\n\n")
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
        guard !route.isEmpty else { return learned }
        if inputs.count <= 1, inputs.allSatisfy({ !$0.isEmpty && task.goal?.contains($0) == true }),
           route.allSatisfy({ $0.value == nil || RouteAction.typing.contains($0.kind) }) {
            if let value = inputs.first {
                learned = Step(kind: task.kind, target: task.target, control: nil, value: value, ifMissing: nil, goal: task.goal)
            }
            learned.route = route.map { .init(kind: $0.kind, role: $0.role, label: $0.label, state: $0.state, irreversible: $0.irreversible, named: $0.named, people: $0.people) }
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

    private func openEditor(_ command: Step, from old: AppWindow, approve: @MainActor (Step) async -> Bool,
                            did: @MainActor (String) -> Void) async throws -> AppWindow {
        try await checkpoint()
        did(try await chooseMenu(command, approve: approve))
        return try await newEditor(in: command.target, from: old)
    }

    // Whether an app opens a new email from an address, which holds its subject and its text.
    nonisolated static func opensMail(_ id: String) -> Bool {
        NSWorkspace.shared.urlsForApplications(toOpen: URL(string: "mailto:")!).contains { Bundle(url: $0)?.bundleIdentifier == id }
    }

    // That address for an email. It takes the people by their addresses alone.
    nonisolated static func mailAddress(_ subject: String, _ text: String, to addresses: [String]) -> URL? {
        var parts = URLComponents()
        parts.scheme = "mailto"
        parts.path = addresses.joined(separator: ",")
        parts.queryItems = [("subject", subject), ("body", text.replacingOccurrences(of: "\n", with: "\r\n"))].map { .init(name: $0, value: $1) }
        // A plus sign would arrive as a space.
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return parts.url
    }

    // Opens an email that is written already, and tells what of it stands in the new window, under the names the window gives
    // its parts.
    private func openEmail(_ subject: String, _ text: String, to addresses: [String], in target: String, from old: AppWindow,
                           told: (String) -> String) async throws -> (AppWindow, [Interaction.Attempt]) {
        guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: target), let url = Self.mailAddress(subject, text, to: addresses) else {
            throw MasterError("Could not open the email.")
        }
        try await checkpoint()
        _ = try await NSWorkspace.shared.open([url], withApplicationAt: app, configuration: .init())
        var window = try await newEditor(in: target, from: old), found: [Interaction.Attempt] = []
        for delay in [0, 100, 200, 400, 800] {
            if delay > 0 {
                try await Task.sleep(for: .milliseconds(delay))
                window = try await observe(target)
            }
            found = try zip(window.controls, window.elements).compactMap { control, element in
                guard AppControl.fields.contains(control.role), let held = try attribute(element, kAXValueAttribute) as? String else { return nil }
                if !subject.isEmpty, Self.holds(held, subject) { return .init(kind: "set", label: control.label, changed: true, verifiedInput: subject) }
                guard !text.isEmpty, Self.added(text, to: "", now: held) else { return nil }
                return .init(kind: "add", label: control.label, changed: true, verifiedInput: told(text))
            }
            if found.count == [subject, text].filter({ !$0.isEmpty }).count { break }
        }
        return (window, found)
    }

    // A command that opens a new window may leave the old one selected while the new one is loading.
    // Wait for a new editable surface, never issue the command twice or write into the old draft.
    private func newEditor(in target: String, from old: AppWindow) async throws -> AppWindow {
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

    // `holding` is text Bob collected earlier, `taken` what this request took from other places, `before` what it already
    // did for this request and `after` what it does next elsewhere. `hold` keeps text this window gives for a later step,
    // with what was `taken`, `decided` records each decision for the flow view, and `did` gets each action once it is
    // carried out, for work that is stopped and carried on. `going` is the work this one goes on with, and `keep` gets how
    // this one stands. `came` is what the work brings along that went on into this app, because its own press brought it up.
    // `chose` is the menu command that Bob chose right before it, in the same app.
    func operate(_ task: Step, config: MasterConfig?, history: [MasterRequest.Message], holding: String? = nil, taken: [Taken] = [], before: [String] = [],
                 after: [String] = [], usedLater: Bool = false, editor: Step? = nil, mail: Bool = false, overText: Bool = false, typed: String? = nil, chose: Step? = nil, bridge: MasterBridge, approve: @MainActor (Step) async -> Bool, hold: @MainActor ([Taken]) -> Void = { _ in },
                 previousTest: Interaction.TestRun? = nil, tested: @MainActor (Interaction.TestRun) -> Void = { _ in },
                 going: OpenWork? = nil, came: GoesOnIn? = nil, keep: @MainActor (OpenWork) -> Void = { _ in },
                 decided: @MainActor (String, String, Date) -> Void = { _, _, _ in }, did: @MainActor (String) -> Void = { _ in },
                 worked: @MainActor ([PlaceWork]) -> Void = { _ in }, progress: @escaping (String) -> Void) async throws -> (String, Step) {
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
        // The last action before the person's words can have brought up another app. The one it was in stays behind that.
        if let going, going.target == target, going.question.isEmpty, !going.finished, let app = try await cameForward(over: target, progress: progress), let on = goesOn(in: app, from: going.window, going.completed, learned: task) { throw on }
        Self.sent = nil
        try await openForTask(target)
        Self.leftInFront = nil
        let guiding = task.kind == "guide"
        if !guiding && !Step.Browser.supports(target) { try await focusWorkWindow(target) }
        let browser = Step.Browser.supports(target) ? try processID(window(for: target)) : nil
        if let browser { pageAccess.begin(browser) }
        defer { if let browser { pageAccess.end(browser) } }
        if browser != nil, let app = Self.running(target) { try await pageArrives(in: app) }
        var snapshot = try await observe(target)
        // The person can have gone to another window meanwhile, or closed that one. The work begins anew then.
        var earlier = going.flatMap { $0.target == target && CFEqual($0.window, snapshot.window) ? $0 : nil }
        var before = before, route: [RouteAction] = [], opens = editor ?? earlier?.editor
        if let earlier { before = earlier.before + before.filter { !earlier.before.contains($0) } }
        func openEmpty() async throws {
            let editor = opens
            opens = nil
            guard let editor, editor.kind == "menu", editor.target == target, browser == nil, !guiding, !overText || snapshot.holdsText else { return }
            progress(editor.progress)
            do {
                snapshot = try await openEditor(editor, from: snapshot, approve: approve, did: did)
                before.append("A new editor is open. Use this editor for the requested text. Do not open another.")
                // The way Bob keeps for this work begins with that command, as when the planner chooses it.
                if let command = editor.control, let menu = command.components(separatedBy: " → ").first {
                    route = [.init(kind: "inspectMenu", role: "AXMenuBarItem", label: menu, state: nil),
                             .init(kind: "press", role: "AXMenuItem", label: command, state: nil, irreversible: false)]
                }
            } catch let missing as FlowUnavailable {
                progress(missing.why)
            }
        }
        // A mail app opens an email that is written already, so the planning model writes it before a window opens. `people` are
        // those the email is for by name, once it is open.
        var mail = (mail || earlier?.editor != nil) && browser == nil && !guiding && Self.opensMail(target), people = task.people ?? earlier?.people, addressed = earlier?.addressed
        // The text of Bob's this work is about, also one from earlier in the call. `rewrote`: he put another in its place.
        var wrote = dictation.texts(in: snapshot.window).last { ownText($0, in: snapshot) != nil } ?? earlier?.wrote ?? [], rewrote = false
        if !mail { try await openEmpty() }
        var sourceWindow: AXUIElement?
        // A tab that has just come forward shows its page a moment later, and until then the window holds only the
        // browser's own controls: nothing of what the person asked for. Bob looks again a few times.
        if browser != nil {
            for wait in [300, 600, 1000, 1500, 2500] where snapshot.blank || snapshot.page == nil && wait < 2500 {
                try await Task.sleep(for: .milliseconds(wait))
                snapshot = try await observe(target)
            }
        }
        // `marks`: the entries of a list that were marked together. Which ones is decided anew each time. `reached`: how many entries of a list were read.
        var answered = false, completed = came?.completed ?? earlier?.completed ?? [], openedMenu = false, marks: [AXUIElement] = [], reached = 0
        var log = WorkLog(goal: goal)
        defer {
            if answered { log.finish() }
            worked(log.works)
        }
        // A menu Bob opened on an item stays on the screen when the work ends, and a browser with the menu of a tab open
        // opens no page. Bob closes it, unless opening it was what the person asked for.
        defer {
            if !guiding, !(answered && openedMenu), snapshot.menu == nil,
               let entry = snapshot.controls.firstIndex(where: { ["AXMenu", "AXMenuItem"].contains($0.role) }), browser == nil || entry < snapshot.own {
                _ = AXUIElementPerformAction(snapshot.elements[entry], kAXCancelAction as CFString)
            }
        }
        let initialLabels = Set(snapshot.controls.map(\.label))
        var inputs = Set<String>(), replay = guiding || mail ? [] : task.route ?? []
        // A way Bob learned can begin with the command for a new document, and the plan names it too.
        if let command = editor?.control, replay.count > 1, replay[1].label == command { replay.removeFirst(2) }
        // What is left of the actions the planner decided on together, and the control the last action was on.
        var follow: [FollowUp] = [], acted: AXUIElement?
        // The way through a web page belongs to its website: on a page of another site the work is decided anew.
        let site = snapshot.page?.host
        if browser != nil, task.site != site { replay.removeAll() }
        // The text Bob holds for the planner: what it came with, or what it collected in this window.
        var held = holding ?? ""
        let appName = NSWorkspace.shared.urlForApplication(withBundleIdentifier: target)?.deletingPathExtension().lastPathComponent
        // The menu command this work goes on from is its first action. Not told so, a planning model chose "New…" again and started a game twice.
        if let chose, let name = chose.control, chose.way?.press != false {
            let command = Interaction.Attempt(kind: "press", label: name, changed: true)
            completed.append(command)
            if let way = chose.way { log.add(command, by: way, in: (target, appName ?? target)) }
            else { log.add(command, role: "AXMenuItem", typed: nil, in: (target, appName ?? target)) }
        }
        // How often in a row the window moved under a decision, Bob waited for it, and an action changed nothing.
        // `takenOver` is how often the person had taken over before what is decided now.
        // `unreadable` says that Bob could not read the window in a picture, and does not try it again.
        var visual = false, unreadable = false, moved = 0, waits = 0, unchanged = 0, takenOver = takeovers()
        // The texts of the window that were seen to change by themselves.
        var restless = Set<AXUIElement>()
        // Every command in the menus of the app, read while the first picture is taken, and again once the app has other menus: Outlook has one for messages
        // only beside its list of them, and another while an email is being written.
        var listing: Task<[String], Never>?, menuBar: [String] = []
        // Jev never gets a picture of a browser window.
        let looks = sight != nil && !Step.Browser.supports(target) && target != MacSettings.app
        // What the planning model saw last, for an app that lists nothing of what it shows.
        // `decidedOn` is the look at the window that the last moves were decided on.
        var seen: Seen?, decidedOn: Seen?, bySight = false, detail: Interaction.Detail?, rounds: [(moves: [Move], shot: CGImage)] = [], circles = 0
        // What the planning model chose and Bob did, with the window as it was then.
        var trodden: [(kind: String, index: Int, value: String?, controls: [AppControl], shot: CGImage?)] = []
        // The same action from the same window leads to the same end. The model hears that twice, and then the person does.
        func wentAround(after what: String, _ told: String) throws {
            circles += 1
            guard circles < 3 else { throw MasterError("I keep coming back to the same place after “\(what)”. Look at the app and tell me how to go on.") }
            before.append(told + " What came up after that says why. Take another way, or tell the person what is in the way.")
        }
        // Where a control belongs: what is on a page to its website, and the rest of the window to the app.
        func placeOf(_ index: Int?) -> (id: String, name: String) {
            if let host = snapshot.page?.host, index.map({ $0 >= snapshot.own }) != false { return (host, host) }
            return (target, appName ?? target)
        }
        // The person's answer counts only while Bob may still work in the app with the same models.
        func confirm(_ action: Step) async throws -> Bool {
            guard await approve(action) else { return false }
            let latest = try await bridge.request(.init(op: "config")).config
            guard latest?.permits(target) == true, latest?.plannerKey == key else {
                throw MasterError("App access or planner changed. Stopped before acting.")
            }
            return true
        }
        // An action that failed is no part of it: what stood in its way can be gone when the work goes on.
        let words = (earlier?.waiting ?? 0) + 1
        func keepWork(asking question: String = "") {
            let done = completed.filter(\.changed), untouched = done.count == earlier?.completed.count
            keep(.init(target: target, window: snapshot.window, completed: done, before: before, people: people, addressed: addressed,
                       question: question, held: !held.isEmpty, editor: opens, wrote: wrote, finished: untouched && earlier?.finished == true,
                       waiting: untouched && question.isEmpty ? words : 0, from: cameFrom))
        }
        // Whether an addition stands in the text of the email Bob opened, and not in its subject.
        func addsToEmail(_ decision: AppDecision, in window: AppWindow) -> Bool {
            people != nil && decision.kind == "add" && decision.people != true && decision.value.map { ownText(wrote + [$0], in: window) != nil } == true
        }
        // Bob knows what he wrote by its words. What he adds to a text goes with it, and any other text he enters in an editor is a new one.
        func keepText(_ decision: AppDecision, in window: AppWindow) {
            guard let index = decision.index, let value = decision.value, RouteAction.typing.contains(decision.kind), decision.people != true, people == nil || decision.kind == "add" else { return }
            let known = [wrote + [value]] + (people == nil ? [[value]] : [])
            guard let pieces = known.first(where: { ownText($0, in: window).map { CFEqual(window.elements[$0.index], snapshot.elements[index]) } == true }) else { return }
            wrote = pieces
            dictation.keep(pieces, in: snapshot.window)
        }
        // Closing an editor can give the keyboard to a different background window. Bob goes on in the window that opened the editor.
        // Never raise it over a new dialog or an explicit switch.
        func backToOpener(from next: AppWindow) async throws -> AppWindow {
            guard let sourceWindow, snapshot.canRaise(next.window), next.canRaise(sourceWindow), try await !checkpoint() else { return next }
            try await focusWorkWindow(target, returningTo: sourceWindow)
            return try await observe(target, visual: visual)
        }
        // The window before the last action, with how many there were by then, and how often the window was still filling after it.
        var previous: (window: AppWindow, count: Int)?, filled = 0
        // Goes on from what the app shows now. What came up or closed since the last action is what that did.
        func takeIn(_ shown: AppWindow) async throws {
            var next = shown
            let from = previous?.count == completed.count ? previous?.window : nil
            if var last = completed.last, from != nil || !last.changed, last.problem == nil, next.controls != snapshot.controls {
                last.changed = true
                last.recordChanges(from: from ?? snapshot, to: next)
                completed[completed.count - 1] = last
            }
            log.brought(from: snapshot.controls, to: next.controls)
            // The window with the control Bob used last. Not told that it has closed, the model closes the one behind it as well.
            if browser == nil, let acted, snapshot.elements.contains(where: { CFEqual($0, acted) }), let closed = snapshot.closed(in: next), !completed.isEmpty {
                completed[completed.count - 1].closedWindow = snapshot.title(of: closed)
                next = try await backToOpener(from: next)
                sourceWindow = nil
            }
            snapshot = next
        }
        // What the last action did can show in another app: a file opens in Word, a link in the browser. The work goes on there, as a person would.
        func moveOn() async throws {
            guard !guiding, let app = try await cameForward(over: target, progress: progress) else { return }
            did("That brought up \(app.localizedName ?? "another app").")
            guard let on = goesOn(in: app, from: snapshot.window, completed, learned: learn(task, route: route, inputs: inputs, site: site)) else {
                // Where Bob may not work, he stays in this one and knows of it.
                (Self.sent, Self.leftInFront) = (nil, app.processIdentifier)
                completed = Self.told(completed, brought: app)
                return
            }
            answered = true
            throw on
        }
        while true {
            // Kept before Bob waits for words that began during the action: they can end the work.
            keepWork()
            try await checkpoint()
            try await moveOn()
            // What was decided before the person took over may be done by now, or no longer right.
            if takeovers() != takenOver {
                takenOver = takeovers()
                snapshot = try await observe(target, visual: visual)
                replay.removeAll()
                follow.removeAll()
                before.append("The person took over in this window for a while. What they entered or did there stands: go on from the window as it is now.")
            }
            var decision: AppDecision
            // The action of the kept route that this decision repeats, and whether the planning model chose it on this very look.
            var kept: RouteAction? = nil, chosen = false
            if let action = next(of: &follow, in: snapshot, after: acted, target: target, goal: goal) {
                decision = action
            } else if let action = replay.first?.resolve(snapshot.controls, value: task.value) {
                decision = action
                kept = replay.removeFirst()
            } else if !visual && snapshot.controls.isEmpty {
                decision = .init(kind: browser == nil ? "look" : "wait", index: nil, value: nil, reply: nil)
            } else {
                replay.removeAll()
                progress(mail ? "Writing the email…" : "Looking at \(appName ?? target) · \(snapshot.controls.count) controls…")
                let began = Date()
                var interaction = Interaction(visual: visual || unreadable, sight: looks ? true : nil, appName: appName, target: target, goal: goal,
                                              plannerKey: key, history: history,
                                              controls: snapshot.controls, completed: completed,
                                              replayed: route == task.route && task.partial != true,
                                              newVisibleText: Array(snapshot.controls.filter {
                                                  ["AXStaticText", "AXRow"].contains($0.role) && !initialLabels.contains($0.label)
                                              }.map(\.label).prefix(120)))
                var unseen = "no picture"
                // An app that draws its window itself is worked in by the picture, and in others what only the picture shows is.
                let ownWay = browser == nil && !guiding && snapshot.dialog == nil && target != MacSettings.app, draws = ownWay && pictures && drawn(snapshot), frame = try? bounds(snapshot.window)
                let aims = draws || ownWay && bySight
                let bar = snapshot.controls.filter { $0.role == "AXMenuBarItem" }.map(\.label)
                if listing == nil || bar != menuBar, !mail, !guiding, browser == nil, target != MacSettings.app {
                    let pid = try processID(snapshot.window)
                    menuBar = bar
                    listing = Task.detached { Self.menuTitles(pid: pid).filter { $0.utf16.count <= 320 } }
                }
                if aims, let seen { _ = try await stepAside(from: seen, in: snapshot.window) }
                let shot = mail ? nil : await picture(of: snapshot.window, in: target, withMenus: aims, missing: { unseen += ": " + $0 })
                interaction.image = shot.flatMap { Sight.jpeg(Sight.plannerImage($0))?.base64EncodedString() }
                interaction.commands = await listing?.value
                seen = nil
                if let shot, let frame {
                    var now = Seen(shot: shot, frame: frame, windows: Set(windows(of: try processID(snapshot.window)).keys))
                    if aims { now.texts = (try? await VisualLabel.recognize(shot, window: frame)) ?? [] }
                    // Not told that “Slicing Result” had come up, the model pressed “Slice plate” again beside it. In another window than before, such as
                    // the one under a box that closed, all of it would count as new.
                    if aims, let decidedOn, decidedOn.frame == frame, let last = completed.indices.last, completed[last].kind == "moves", completed[last].changed {
                        completed[last].appeared = now.appeared(since: decidedOn)
                        log.brought(completed[last].appeared!.map { .init(role: nil, label: $0) })
                        interaction.completed = completed
                    }
                    interaction.texts = aims ? Array(now.readings.prefix(300)) : nil
                    seen = now
                }
                interaction.moves = ownWay && seen != nil ? true : nil
                interaction.bySight = draws ? true : nil
                interaction.detail = detail
                detail = nil
                if guiding {
                    interaction.guidance = true
                    let app = AXUIElementCreateApplication(try processID(snapshot.window))
                    if let focused = try attribute(app, kAXFocusedUIElementAttribute) {
                        interaction.focus = snapshot.elements.firstIndex { CFEqual($0, focused) }
                    }
                }
                interaction.site = snapshot.page?.host
                interaction.marked = (try? marked(in: snapshot)).flatMap { $0.isEmpty ? nil : $0.count }
                // A window can close a moment after the button in it was pressed, as Outlook's search does once it has begun. Bob goes on from what is there then.
                do { interaction.box = try question(in: snapshot) } catch is AppUnreadable where waits < 8 {
                    waits += 1
                    try await takeIn(observe(target, visual: visual))
                    continue
                }
                if let previousTest, !completed.isEmpty {
                    interaction.repeatedTest = previousTest == Interaction.TestRun(target: target, site: interaction.site, completed: completed)
                }
                interaction.holding = held.isEmpty ? nil : held
                interaction.heldBefore = !held.isEmpty && taken.isEmpty && !completed.contains { $0.kind == "collect" && $0.changed } ? true : nil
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
                interaction.everywhere = task.everywhere
                interaction.goes = target != MacSettings.app
                interaction.before = before.isEmpty ? nil : before.suffix(16).map { String(decoding: $0.utf16.prefix(600), as: UTF16.self) }
                interaction.after = after.isEmpty ? nil : after.prefix(16).map { String(decoding: $0.utf16.prefix(600), as: UTF16.self) }
                interaction.usedLater = usedLater ? true : nil
                interaction.tables = browser == nil && Self.opensTables(target) ? true : nil
                interaction.mail = mail ? true : nil
                interaction.people = people
                interaction.addressed = addressed
                interaction.onlyPeople = task.people == nil ? nil : true
                // One longer than the helper takes stays as it is.
                interaction.written = ownText(wrote, in: snapshot).flatMap { $0.text.utf16.count <= 12000 ? $0.text : nil }
                interaction.asked = earlier.map { .init(question: $0.question, after: $0.completed.count, finished: $0.finished ? true : nil, words: words > 1 ? words : nil) }
                let question = MasterRequest(op: "interact", interaction: interaction)
                let fills = completed.last?.changed == true && filled < 3 && browser == nil && !guiding && !visual && !aims && snapshot.menu == nil
                let (answer, now) = fills ? try await self.answer(to: question, about: snapshot, in: target, bridge: bridge, progress: progress) : (try await bridge.request(question, onProgress: progress), nil)
                if let now {
                    filled += 1
                    try await takeIn(now)
                    continue
                }
                guard let response = answer else { throw MasterError("No action returned.") }
                if let choice = response.decision {
                    let named = choice.index.flatMap { snapshot.controls.indices.contains($0) ? snapshot.controls[$0].label : nil }
                    let others = choice.also.map { " and \($0.count) more" } ?? ""
                    let what: [String?] = [choice.kind, named.map { $0 + others }, choice.value.map { "“" + $0.prefix(80) + "”" },
                                           choice.then.map { "then \($0.count) more" }, choice.moves?.map(\.told).joined(separator: "; ")]
                    decided(what.compactMap { $0 }.joined(separator: " · "), "\(planner) · \(snapshot.controls.count) controls · \(shot == nil ? unseen : "with a picture")", began)
                }
                try await checkpoint()
                if takeovers() != takenOver { continue }
                try await moveOn()
                guard var choice = response.decision else { throw MasterError("No action returned.") }
                // Every action the planner chose carries its mark, so the route Bob keeps says where to ask again.
                choice.irreversible = choice.irreversible ?? false
                if !guiding { log.look(at: placeOf(choice.index)) }
                (decision, chosen) = (choice, true)
                follow = (choice.then ?? []).compactMap { then in
                    guard let index = then.index, snapshot.controls.indices.contains(index) else { return nil }
                    return FollowUp(decision: then, control: snapshot.controls[index], element: snapshot.elements[index], listed: snapshot.controls)
                }
            }
            if guiding {
                guard decision.kind == "guide", let reply = decision.reply, let guide else {
                    throw MasterError("No guidance available for this window.")
                }
                let rect = try guidanceTarget(decision.index, in: snapshot, target: target)
                guide.show(rect, title: "Bob Master · Guidance", text: reply)
                return (reply, task)
            }
            let place = snapshot.page?.host ?? appName ?? target
            // A way through a browser window is kept only with the website it belongs to.
            func finished(_ reply: String) -> (String, Step) {
                answered = true
                // An email that opened written needs no way through the window.
                return (reply, learn(task, route: people != nil || rewrote || bySight || !marks.isEmpty || browser != nil && site == nil ? [] : route, inputs: inputs, site: site))
            }
            if decision.kind == "report", let reply = decision.reply {
                // A test has to look at the result again next time. Never turn its actions into a shortcut.
                tested(Interaction.TestRun(target: target, site: snapshot.page?.host, completed: completed))
                if !after.isEmpty { hold(taken + [.init(place: place, text: reply)]) }
                return (reply, Step(kind: "operate", target: target, control: nil, value: nil, ifMissing: nil, goal: goal))
            }
            if decision.kind == "done", let reply = decision.reply { return finished(reply) }
            if decision.kind == "draft" {
                mail = false
                guard let subject = decision.subject, let text = decision.value, let to = decision.to else {
                    try await openEmpty()
                    continue
                }
                progress("Opening the email…")
                opens = nil
                keepWork()
                let addresses = to.filter { $0.wholeMatch(of: #/[^\s@,;<>]+@[^\s@,;<>]+/#) != nil }
                (snapshot, completed) = try await openEmail(subject, text, to: addresses, in: target, from: snapshot) {
                    Interaction.Attempt.entered($0, goal: goal, holding: held)
                }
                (people, addressed, wrote) = (to.filter { !addresses.contains($0) }, addresses, text.isEmpty ? [] : [text])
                dictation.keep(wrote, in: snapshot.window)
                earlier = nil
                before.append("A new email is open for this goal. Work in this one, and open no other.")
                did("Done in this app: opened a new email, “\(subject)”")
                for action in completed { did("Done in this app: " + action.kind + " · " + action.label + " · “" + (action.verifiedInput ?? "").prefix(80) + "”") }
                continue
            }
            // Bob's text says something else now. What the person added to it stays.
            if decision.kind == "rewrite", let text = decision.value {
                progress("Changing the text…")
                follow.removeAll()
                guard let own = ownText(wrote, in: snapshot) else { throw MasterError("The text changed meanwhile. Check it before you go on.") }
                let shown = Interaction.Attempt.entered(text, goal: goal, holding: held), (window, sofar) = (snapshot, completed)
                // Seen through when the person speaks meanwhile, and kept at once: Bob knows his own text by its words.
                completed += try await Task { try await rewrite(text, own, then: decision.then ?? [], in: window, completed: sofar, told: shown) }.value
                let old = wrote
                (wrote, rewrote) = ([text], true)
                dictation.keep(wrote, in: snapshot.window)
                keepWork()
                did("Done in this app: changed the text to “\(shown.prefix(80))”")
                (snapshot, acted) = (try await observe(target), nil)
                if let now = ownText(wrote, in: snapshot) { dictation.changed(from: old, to: now.text, at: now.range.location) }
                if let reply = decision.reply { return finished(reply) }
                continue
            }
            // No app offers the cells of a sheet as fields to type into. A table of its own opens beside the person's sheets.
            if decision.kind == "table", let columns = decision.columns, let rows = decision.rows {
                progress("Writing the table…")
                let lines = [columns] + rows
                return finished(try await save("a table with \(rows.count) rows", preview: lines.map { $0.joined(separator: " · ") }.joined(separator: "\n"),
                                               to: target, bridge: bridge, approve: approve) { workbook, folder in
                    try workbook ? LinkWorkbook.write(lines, in: folder) : PageExcerpt.writeTable(lines, in: folder)
                })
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
                do {
                    let read = try await observe(target, visual: true)
                    guard !read.controls.isEmpty else { throw MasterError("No readable window text.") }
                    (snapshot, visual) = (read, true)
                } catch where !unreadable && !snapshot.controls.isEmpty && !Task.isCancelled {
                    // What is listed may still lead on.
                    unreadable = true
                    before.append("Bob could not read the text of this window in a picture: \(error.localizedDescription) " +
                                  "Go on with the controls that are listed, or with the menus of the app.")
                }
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
                keepWork(asking: reply)
                throw MasterError(reply)
            }
            if decision.kind == "wait" {
                // Wait without repeating an action. A native view can briefly lose its labels while it updates.
                guard waits < 8 else { throw MasterError("Still waiting for a result. Check the window before continuing.") }
                waits += 1
                progress(snapshot.page == nil ? "Waiting for the app…" : "Waiting for the page…")
                if bySight, let seen {
                    try await looksNew(since: seen, in: snapshot.window)
                    snapshot = try await observe(target)
                    continue
                }
                try await takeIn(change(from: snapshot, in: target, visual: visual))
                continue
            }
            let invalid = MasterError("Stopped before an invalid or excess action.")
            guard completed.count < AppControl.mostActions else { throw invalid }
            if decision.kind == "collect" {
                progress(browser == nil ? "Reading this window…" : "Reading this page…")
                do {
                    // A browser window gives its page alone, never its tabs or its address field.
                    let new = try await browser == nil ? (text: collectText(snapshot.window, in: target), what: "Window text")
                        : collectPage(snapshot, links: decision.links, goal: goal, key: key, bridge: bridge)
                    let all = taken + [.init(place: place, text: new.text)]
                    held = Self.together(all)
                    hold(all)
                    completed.append(.init(kind: "collect", label: new.what, changed: true))
                    // The text was all this window had to give.
                    if let reply = decision.reply { return finished(reply) }
                } catch let failed as MasterError where failed.recoverable && completed.last?.problem == nil {
                    completed.append(.init(kind: "collect", label: browser == nil ? "Window text" : "Page", changed: false, problem: failed.message))
                }
                continue
            }
            if decision.kind == "moves" {
                guard let moves = decision.moves, let seen, let first = moves.first else { throw invalid }
                (bySight, acted) = (true, nil)
                if rounds.contains(where: { round in round.moves.count == moves.count && zip(round.moves, moves).allSatisfy { $0.repeats($1) } && !Sight.altered(round.shot, seen.shot) }) {
                    try wentAround(after: first.what, "These moves were made in this very window before and led back to it: \(moves.map(\.told).joined(separator: "; ")).")
                    continue
                }
                rounds.append((moves, seen.shot))
                progress(first.what.prefix(1).uppercased() + first.what.dropFirst() + "…")
                decidedOn = seen
                let (attempt, place) = try await carryOut(moves, decidedOn: seen, in: snapshot.window, of: target, goal: goal, approve: confirm)
                detail = place
                log.add(attempt, role: nil, typed: nil, in: (target, appName ?? target))
                unchanged = attempt.changed ? 0 : unchanged + 1
                guard unchanged < 3 else { throw MasterError(attempt.problem ?? "“\(first.what)” changed nothing here. Look at the app before you ask again.") }
                completed.append(attempt)
                if attempt.changed { did("Done in this app: " + attempt.label) }
                snapshot = try await observe(target)
                (waits, moved) = (0, 0)
                continue
            }
            // While a menu is open its app offers no other command, so that menu is closed first.
            if decision.kind == "command", let open = snapshot.controls.firstIndex(where: { $0.role == "AXMenu" }) {
                _ = AXUIElementPerformAction(snapshot.elements[open], kAXCancelAction as CFString)
                for _ in 0..<5 where snapshot.controls.contains(where: { $0.role == "AXMenu" }) {
                    try await Task.sleep(for: .milliseconds(80))
                    snapshot = try await observe(target, visual: visual)
                }
            }
            // What an earlier job or a tour showed of this app is not looked for again.
            if decision.kind == "command", let named = decision.value, let way = decision.way {
                progress("Going to \(named)…")
                let walk = try await walk(way, from: snapshot, in: target, visual: visual)
                var attempt = Interaction.Attempt(kind: walk.there && way.press ? "press" : "go", label: named, changed: walk.there,
                                                  problem: walk.there ? nil : "It is not there now. Something else may have to be open or selected first.")
                log.add(attempt, by: way, in: placeOf(nil))
                if walk.there {
                    log.brought(from: walk.last.controls, to: walk.window.controls)
                    attempt.recordChanges(from: snapshot.controls, to: walk.window.controls)
                    did("Done in this app: went to " + named)
                }
                unchanged = walk.there ? 0 : unchanged + 1
                guard unchanged < 3 else { throw MasterError(attempt.problem!) }
                completed.append(attempt)
                route += walk.path
                (snapshot, acted, waits, moved) = (walk.window, nil, 0, 0)
                continue
            }
            // Bob goes down the menus to a command by himself. The model would have to look at each of them.
            if decision.kind == "command", let named = decision.value {
                var command = try present(named, pid: processID(snapshot.window))
                progress("Choosing \(command)…")
                var (listed, at, through) = try await reach(command, from: snapshot, in: target, visual: visual)
                // Loading them one by one takes a third of a second each.
                if at == nil, marks.isEmpty, case let before = try marked(in: snapshot), before.count <= 40 { marks = before }
                if at == nil, !marks.isEmpty, try await wake(marks, for: command, in: snapshot, unless: takenOver, progress: progress) {
                    command = try present(command, pid: processID(snapshot.window))
                    (listed, at, through) = try await reach(command, from: observe(target, visual: visual), in: target, visual: visual)
                }
                guard let at else {
                    let attempt = Interaction.Attempt(kind: "press", label: command, changed: false, problem: "The app does not offer this command now: it is greyed out or gone from the menu.")
                    log.add(attempt, role: "AXMenuItem", typed: nil, in: (target, appName ?? target))
                    unchanged += 1
                    guard unchanged < 3 else { throw MasterError(attempt.problem!) }
                    completed.append(attempt)
                    snapshot = try await observe(target, visual: visual)
                    continue
                }
                route += through.map { .init(kind: "inspectMenu", role: $0.role, label: $0.label, state: $0.condition) }
                snapshot = listed
                decision = .init(kind: "press", index: at, value: nil, reply: nil, irreversible: decision.irreversible)
            }
            // A list goes on where the part of the window around it scrolls.
            if ["scrollDown", "scrollUp"].contains(decision.kind), let row = decision.index, snapshot.controls.indices.contains(row), snapshot.controls[row].role == "AXRow",
               decision.kind == "scrollDown" || decision.whole == true {
                if decision.whole == true {
                    progress("Reading the list…")
                    // A list that is read again can have grown by some entries.
                    let again = decision.kind == "scrollUp"
                    var next: AppWindow?, problem: String?
                    do { next = try await further(below: row, in: snapshot, of: target, again: again ? reached + 40 : nil) } catch ObservationError.stale where moved < 3 {
                        moved += 1
                        snapshot = try await observe(target, visual: visual)
                        continue
                    } catch let failed as MasterError where failed.recoverable { problem = failed.message }
                    if let next { reached = next.controls.filter { $0.role == "AXRow" && $0.list == snapshot.controls[row].list }.count }
                    completed.append(.init(kind: decision.kind, label: again ? "The list, from its top" : "The list, further down", changed: next != nil, problem: problem))
                    if let next { snapshot = next } else if again { snapshot = try await observe(target, visual: visual) }
                    (waits, moved) = (0, 0)
                    continue
                }
                let scrolls = { (area: AXUIElement) in snapshot.elements.firstIndex { CFEqual($0, area) }.flatMap { snapshot.controls[$0].actions.contains("scrollDown") ? $0 : nil } }
                guard let area = try around(snapshot.elements[row], { scrolls($0) != nil }).flatMap(scrolls) else {
                    completed.append(.init(kind: "scrollDown", label: snapshot.controls[row].label, changed: false, problem: "This list does not scroll."))
                    continue
                }
                decision = .init(kind: "scrollDown", index: area, value: nil, reply: nil, irreversible: false)
            }
            guard let index = decision.kind == "find" ? -1 : decision.index, index < 0 || snapshot.controls.indices.contains(index) else { throw invalid }
            let control = index < 0 ? .init(role: "Sight", label: decision.value ?? "", actions: [], state: nil) : snapshot.controls[index]
            if chosen, index >= 0 {
                let same = trodden.filter { $0.kind == decision.kind && $0.index == index && $0.value == decision.value && $0.controls == snapshot.controls }
                // A picture can change where the list does not, as with the next photo of an album. A page with moving pictures always does.
                if same.count > 7 || same.contains(where: { before in before.shot.flatMap { old in (seen?.shot).map { !Sight.altered(old, $0) } } ?? true }) {
                    try wentAround(after: control.label, "“\(control.label)” was used in this very window before and led back to it.")
                    follow.removeAll()
                    continue
                }
            }
            if decision.kind == "raise", let cameFrom, index >= 0, CFEqual(snapshot.elements[index], cameFrom), let app = NSRunningApplication(processIdentifier: try processID(cameFrom)),
               let on = goesOn(in: app, from: snapshot.window, completed + [.init(kind: "raise", label: control.label, changed: true)], learned: task) {
                answered = true
                throw on
            }
            // Whether this answers an app that asks about a document before it quits. The box is gone after that.
            let quits = goal.contains(#/(?i)\b(?:quit|exit)\b/#) && (try? question(in: snapshot)) != nil
            var next: AppWindow
            var attempt: Interaction.Attempt
            // Whether the app has this action, whatever became of it.
            let earlierSent = Self.sent?.at, wasSent = { Self.sent.map { $0.at != earlierSent } == true }
            do {
                if index < 0 {
                    guard looks, let sight, let wanted = decision.value else { throw invalid }
                    progress("Looking for \(wanted)…")
                    (next, attempt) = try await press(wanted, with: sight, in: snapshot, visual: visual, goal: goal, target: target,
                                                      key: key, bridge: bridge, approve: confirm)
                } else {
                    progress(decision.also.flatMap { $0.isEmpty ? nil : "Marking \($0.count + 1) entries…" } ?? "\(decision.kind.capitalized) · \(control.label)")
                    try bridge.prepare()
                    snapshot.restless = restless
                    (next, attempt) = try await apply(decision, in: snapshot, visual: visual, goal: goal, target: target, holding: held, approve: confirm)
                }
            } catch let stopped as CancellationError {
                // The person spoke once the text was in. Not told so, Bob entered it again with their next words.
                if let value = decision.value, addsToEmail(decision, in: snapshot) {
                    wrote.append(value)
                    completed.append(.init(kind: "add", label: control.label, changed: true, verifiedInput: Interaction.Attempt.entered(value, goal: goal, holding: held)))
                    keepWork()
                } else if !RouteAction.typing.contains(decision.kind), wasSent() {
                    // Bob had done it and not looked yet.
                    completed.append(.init(kind: index < 0 ? "click" : decision.kind, label: control.label, changed: true))
                    keepWork()
                }
                throw stopped
            } catch where wasSent() && cameUp(over: target) != nil {
                // Whatever became of this window, the action worked.
                (next, attempt) = (snapshot, .init(kind: index < 0 ? "click" : decision.kind, label: control.label, changed: true))
            } catch ObservationError.stale where moved < 3 {
                moved += 1
                replay.removeAll()
                follow.removeAll()
                progress("The window changed. Checking again…")
                let now = try await observe(target, visual: visual)
                restless.formUnion(snapshot.restless(in: now))
                snapshot = now
                continue
            } catch let failed as MasterError where failed.recoverable {
                progress("That did not work. Looking for another way…")
                next = try await observe(target, visual: visual)
                attempt = .init(kind: index < 0 ? "click" : decision.kind, label: control.label, changed: false, problem: failed.message)
            }
            log.add(attempt, role: control.role, typed: RouteAction.typing.contains(decision.kind) ? decision.value : nil, in: placeOf(index))
            if attempt.changed { log.brought(from: snapshot.controls, to: next.controls) }
            if attempt.changed, decision.also != nil {
                marks = (decision.keep == true ? marks : []) + ([index] + (decision.also ?? [])).map { snapshot.elements[$0] }
            }
            // The planner sees that nothing changed and may choose another way, twice.
            unchanged = attempt.changed ? 0 : unchanged + 1
            guard unchanged < 3 else {
                throw MasterError(attempt.problem ?? "No change after \(control.label). Check the app before retrying.")
            }
            // The helper counts in UTF-16 units, and a text it typed can be longer than a kept action may hold.
            let typed = (RouteAction.typing + RouteAction.sliding + ["act"]).contains(decision.kind) ? decision.value.map { String(decoding: $0.utf16.prefix(4000), as: UTF16.self) } : nil
            // A control that sends, deletes or pays by its own name is marked as one, whatever the planner said of it, and so is the
            // answer to a question of the app: a kept route ends before such an action.
            var pressed = Step(kind: decision.kind, target: target, control: "\(control.role) · \(control.label)",
                               value: decision.kind == "act" ? decision.value : nil, ifMissing: nil)
            if Step.pays(on: snapshot.page) { pressed.paying = true }
            if attempt.problem == nil {
                route.append(kept ?? .init(kind: index < 0 ? "click" : decision.kind, role: control.role, label: control.label, state: control.condition,
                                           irreversible: pressed.approvalFamily == nil && decision.answered != true ? decision.irreversible : true, value: typed, people: decision.people))
                if let value = decision.value { inputs.insert(value) }
            }
            // Verify the change in the window that opened the one that closed.
            if browser == nil, !CFEqual(snapshot.window, next.window) {
                let closed = snapshot.closed(in: next)
                attempt.closedWindow = closed.flatMap(snapshot.title)
                if closed != nil, decision.kind != "raise" { next = try await backToOpener(from: next) }
                sourceWindow = next.canRaise(snapshot.window) && !snapshot.canRaise(next.window) ? snapshot.window : nil
                // An app that quits asks about one document after the other, and the next question takes a moment to come up. Once the app is gone, no look at it succeeds.
                if closed != nil, quits {
                    for _ in 0..<10 {
                        if try question(in: next) != nil { break }
                        try await Task.sleep(for: .milliseconds(150))
                        next = try await observe(target, visual: visual)
                    }
                }
            }
            if chosen, index >= 0, attempt.changed {
                trodden.append((decision.kind, index, decision.value, snapshot.controls, seen?.shot))
                // A picture of a large window takes 20 MB.
                if trodden.count > 8 { trodden[trodden.count - 9].shot = nil }
            }
            if attempt.changed { attempt.recordChanges(from: snapshot, to: next) }
            completed.append(attempt)
            if attempt.changed { keepText(decision, in: next) }
            openedMenu = decision.kind == "showMenu" || decision.kind == "press" && ["AXPopUpButton", "AXMenuButton"].contains(control.role)
            if attempt.problem == nil {
                did("Done in this app: " + [decision.kind, control.label, decision.value.map { "“" + $0.prefix(80) + "”" }].compactMap { $0 }
                    .joined(separator: " · "))
            }
            if !attempt.changed || !goesOn(after: decision, on: control, from: snapshot, to: next) { follow.removeAll() }
            acted = index < 0 ? nil : snapshot.elements[index]
            previous = (snapshot, completed.count)
            snapshot = next
            // A window may change under each action, so each one gets its own second look and its own waits.
            (waits, moved, filled) = (0, 0, 0)
        }
    }

    // The models' answer about a window, or the window as it is once it has gone on filling while they thought. Outlook lists an email that opens half a second before it shows the text: asked about that
    // first look alone, both models wanted the email opened again, and Bob threw their answer away when he came to act on it.
    private func answer(to question: MasterRequest, about window: AppWindow, in target: String, bridge: MasterBridge, progress: @escaping (String) -> Void) async throws -> (MasterResponse?, AppWindow?) {
        let asking = Task { try await bridge.request(question, onProgress: progress) }
        let looking = Task { () -> AppWindow? in
            for wait in [200, 400, 700] {
                try await Task.sleep(for: .milliseconds(wait))
                guard let now = try? await observe(target), now.differs(from: window) else { continue }
                asking.cancel()
                return now
            }
            return nil
        }
        defer { looking.cancel() }
        do { return (try await withTaskCancellationHandler { try await asking.value } onCancel: { asking.cancel() }, nil) }
        catch is CancellationError where !Task.isCancelled { return (nil, try await looking.value) }
    }

    // How the work goes on in an app, or nil where Bob may not work there.
    private func goesOn(in app: NSRunningApplication, from window: AXUIElement, _ completed: [Interaction.Attempt], learned: Step) -> GoesOnIn? {
        guard let id = app.bundleIdentifier, permits(id), (try? Self.checkApp(id, url: app.bundleURL)) != nil, let last = completed.last else { return nil }
        let name = app.localizedName ?? id, before = (try? processID(window)).flatMap { NSRunningApplication(processIdentifier: $0)?.localizedName } ?? "another app"
        return .init(app: id, from: window, completed: last.kind == "raise" ? completed : Self.told(completed, brought: app), learned: learned,
                     told: last.kind == "raise" ? "The work went back from \(before) to \(name)." : "What was done before this was in \(before). “\(last.label)” there brought up \(name), and the work goes on here.")
    }

    // The app that came up is what the last action did.
    private static func told(_ completed: [Interaction.Attempt], brought app: NSRunningApplication) -> [Interaction.Attempt] {
        guard var last = completed.last else { return [] }
        (last.changed, last.appeared) = (true, [app.localizedName ?? "Another app"])
        return completed.dropLast() + [last]
    }

    // The next of the actions the planner decided on together, or nil once they are over. What needs the person's word
    // is decided anew, on the window as it is then.
    private func next(of follow: inout [FollowUp], in snapshot: AppWindow, after last: AXUIElement?, target: String, goal: String) -> AppDecision? {
        guard !follow.isEmpty else { return nil }
        if let action = follow.removeFirst().now(in: snapshot, after: last), let index = action.index,
           let step = try? step(for: action, on: snapshot.controls[index], snapshot.elements[index], in: snapshot, target: target, goal: goal),
           !step.asksFirst { return action }
        follow.removeAll()
        return nil
    }

    // Whether the actions decided together can go on after one of them: in the same window, on the same page and with no
    // other dialog. Text that opened something to choose from needs a look first. A search field takes any text.
    private func goesOn(after decision: AppDecision, on control: AppControl, from old: AppWindow, to new: AppWindow) -> Bool {
        let dialog = old.dialog == nil ? new.dialog == nil : new.dialog.map { CFEqual($0, old.dialog) } == true
        guard dialog, CFEqual(old.window, new.window), old.page?.host == new.page?.host, old.page?.path == new.page?.path else { return false }
        guard RouteAction.typing.contains(decision.kind), control.role != "AXSearchField", !control.label.localizedCaseInsensitiveContains("search") else { return true }
        return control.role != "AXComboBox" && !new.offersMore(than: old)
    }

    // Looks until the window shows something new, for two and a half seconds at most.
    private func change(from old: AppWindow, in target: String, visual: Bool) async throws -> AppWindow {
        let deadline = ContinuousClock.now.advanced(by: .milliseconds(2500))
        while true {
            try await Task.sleep(for: .milliseconds(500))
            let next = try await observe(target, visual: visual)
            if .now >= deadline || !next.opens(since: old) && (!CFEqual(next.window, old.window) || next.controls != old.controls || next.page != old.page) { return next }
        }
    }
}

// What the person names themselves: a command from the app's own menus, or scrolling. No model takes part.
extension Desktop {
    struct MenuEntry {
        let path, title, action: String
        let shortcut: Bool
        // It stands with a check mark: what it turns on is on.
        var ticked = false
    }

    // A command has an action of its own or a keyboard shortcut. Entries that share one action under different
    // names, none of them with a shortcut, are a list of pages, documents or windows: Safari lists its history so.
    nonisolated static func commands(_ entries: [MenuEntry]) -> [MenuEntry] {
        let lists = Dictionary(grouping: entries.filter { !$0.action.isEmpty }, by: \.action).filter { _, group in
            group.count > 1 && Set(group.map(\.title)).count > 1 && !group.contains(where: \.shortcut)
        }
        return Array(entries.filter { lists[$0.action] == nil }.prefix(400))
    }

    // The commands in an app's menu bar as paths, "File → New Tab". A menu inside a menu adds one more name.
    nonisolated static func menuTitles(pid: pid_t) -> [String] { menuCommands(pid: pid).map(\.path) }

    nonisolated static func menuCommands(pid: pid_t) -> [MenuEntry] {
        let root = AXUIElementCreateApplication(pid)
        // Safari takes most of a second to list its menus the first time.
        AXUIElementSetMessagingTimeout(root, 1.5)
        let wanted = [kAXTitleAttribute, kAXChildrenAttribute, "AXIdentifier", "AXMenuItemCmdChar", "AXMenuItemCmdVirtualKey", "AXMenuItemCmdGlyph", kAXMenuItemMarkCharAttribute]
        // One round trip per entry gives its title, the menu inside it if it has one, its action, its shortcut and its check mark.
        func entries(_ menu: AXUIElement, under name: String?) -> [(entry: MenuEntry, inner: AXUIElement?)] {
            guard let items = try? Self.entries(of: menu) else { return [] }
            return items.compactMap { item in
                var values: CFArray?
                guard AXUIElementCopyMultipleAttributeValues(item, wanted as CFArray, [], &values) == .success,
                      let read = values as? [Any], read.count == wanted.count, let title = read[0] as? String,
                      !title.isEmpty, title.utf16.count <= 200 else { return nil }
                let shortcut = (read[3] as? String)?.isEmpty == false || read[4] is NSNumber || read[5] is NSNumber
                return (MenuEntry(path: name.map { $0 + " → " + title } ?? title, title: title, action: read[2] as? String ?? "", shortcut: shortcut, ticked: (read[6] as? String)?.isEmpty == false),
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

    // A name as a person tells it from others: “Next week” and “Next Week, pressed” are one name.
    nonisolated static func oneName(_ label: String) -> String {
        plainTitle(label).lowercased().replacingOccurrences(of: #", (?:not )?(?:pressed|selected)$"#, with: "", options: .regularExpression)
    }

    // The path of a command as its menu names it now. What the name says of the marked entries changes with them: "New Folder with Selection (5 Items)",
    // "New Folder with “Plan.pdf”".
    private func present(_ command: String, pid: pid_t) throws -> String {
        if let entry = try menuEntry(command, pid: pid), let title = try attribute(entry, kAXTitleAttribute) as? String, Self.oneName(command).hasSuffix(Self.oneName(title)) { return command }
        let lasting = { (path: String) in
            Self.plainTitle(path).lowercased().replacingOccurrences(of: #"["“][^"”]*["”]|\(?\b\d+ \p{L}+\)?|\b(?:selection|selected items?|items?)\b"#, with: " ", options: .regularExpression)
                .split(separator: " ").joined(separator: " ")
        }
        let alike = Set(Self.menuTitles(pid: pid).filter { lasting($0) == lasting(command) })
        // Finder has "Compress" and "Compress 5 Items", and the second one is what "Compress 4 Items" was.
        let telling = alike.filter { $0.contains(where: { $0.isNumber || $0 == "“" }) }, found = telling.isEmpty ? alike : telling
        return found.count == 1 ? found.first! : command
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
            let items = try Self.entries(of: holder)
            let exact = try items.filter { try attribute($0, kAXTitleAttribute) as? String == name }
            // A built-in flow names a command the way it is said: "Settings" for "Settings…", "Mute Audio" for "Mute audio".
            let said = Self.plainTitle(name).lowercased()
            let titled = exact.isEmpty ? try items.filter {
                (try attribute($0, kAXTitleAttribute) as? String).map { Self.plainTitle($0).lowercased() } == said
            } : exact
            // One that stands for a person or an account can hold more in brackets: "Work (robin@example.com)".
            let named = titled.isEmpty ? try items.filter {
                (try attribute($0, kAXTitleAttribute) as? String)?.lowercased().hasPrefix(said + " (") == true
            } : titled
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
        guard let app = Self.running(id) else { return nil }
        try Self.checkApp(id, url: app.bundleURL)
        return app
    }

    // The app in front and ready for a command. One that had to be started is given time to show its window: keys
    // and menu commands sent before that are lost.
    func ready(_ id: String) async throws -> NSRunningApplication {
        let started = Self.running(id) == nil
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
    func chooseMenu(_ step: Step, patience: Int = 8, approve: @MainActor (Step) async -> Bool) async throws -> String {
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
        if waiting == nil { for _ in 0..<patience where (try? entry())?.enabled != true { try await Task.sleep(for: .milliseconds(100)) } }
        guard let found = try entry() else {
            if let keys = step.value { return try await pressKeys(keys, in: waiting == nil ? app : try await front(step.target)) }
            if let missing = step.ifMissing { return missing }
            throw FlowUnavailable(why: "\(name) has no “\(step.commandName)” in its menus right now.")
        }
        let command = found.path.components(separatedBy: " → ").last!
        // A dialog switches the commands of its app off. It can hold what the person has typed, so it stays theirs.
        func off() -> MasterError {
            let key = (try? attribute(AXUIElementCreateApplication(app.processIdentifier), kAXFocusedWindowAttribute)) ?? nil
            let dialog = key.map { CFGetTypeID($0) == AXUIElementGetTypeID() && (try? asksForAnswer($0 as! AXUIElement)) == true } == true
            return MasterError("“\(command)” is not available in \(name) " + (dialog ? "while a dialog is open there." : "right now."), recoverable: !dialog)
        }
        guard found.enabled else {
            if let missing = step.ifMissing { return missing }
            throw off()
        }
        guard await approve(Step(kind: "menu", target: step.target, control: found.path, value: nil, ifMissing: nil)) else { throw CancellationError() }
        try Task.checkCancellation()
        // The menus may have changed while Bob waited for an answer.
        guard let now = try entry(), now.enabled else { throw off() }
        if step.opensNew { opensOver(step.target) }
        var result = AXUIElementPerformAction(now.item, kAXPressAction as CFString)
        // An app that does not take the command from behind takes it in front.
        if waiting != nil, result != .success, result != .cannotComplete {
            _ = try await front(step.target)
            guard let again = try entry(), again.enabled else { throw off() }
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
        try pressKey(keys.code, keys.flags, to: app.processIdentifier)
        // Bob cannot see what a shortcut did, so it says what it pressed.
        return "Pressed \(Step.shortcutName(chord)) in \(name)."
    }

    // A command can toggle a second search bar while the first keeps the keyboard. Reuse the named
    // editable search field if present. Never type into a different field merely because it has focus.
    private func namedSearch(_ name: String, in target: String) async throws -> AXUIElement? {
        let window = try await observe(target)
        var match: AXUIElement?
        for (control, item) in zip(window.controls, window.elements) where control.role == "AXSearchField" && control.actions.contains("set") {
            guard let part = try part(item, Part.own), let title = try names(part, role: control.role).first,
                  Self.plainTitle(title) == name else { continue }
            guard match == nil else { throw MasterError("Several search fields have that name. No text was entered.") }
            match = item
        }
        return match
    }

    // Returns the box around the field when no key came there. The box for a file's name belongs to another program of
    // macOS, which gets nothing of the keys handed to the app, and its field takes the text through Accessibility.
    private func typeInFocusedField(_ text: String, field: AXUIElement, app: String) async throws -> AXUIElement? {
        let held = { try self.attribute(field, kAXValueAttribute) as? String }
        let old = try held() ?? ""
        if !old.isEmpty, try !Self.choseName(selectedRange(of: field), of: old) {
            var all = CFRange(location: 0, length: old.utf16.count)
            guard let range = AXValueCreate(.cfRange, &all),
                  AXUIElementSetAttributeValue(field, kAXSelectedTextRangeAttribute as CFString, range) == .success else {
                throw FlowUnavailable(why: "Could not replace what the field in \(app) holds.")
            }
        }
        try await typeText(text, into: field)
        guard let box = try box(around: field) else { return nil }
        for _ in 0..<40 {
            guard try held() == old else { return nil }
            try await Task.sleep(for: .milliseconds(10))
        }
        _ = AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, text as CFString)
        guard try await settles(page: true, { try Self.holds(held(), text) }) else { throw FlowUnavailable(why: "\(app) took no text in its box.") }
        return box
    }

    // An app that gives a file a new name has chosen the old one without its ending, and the new name takes the place of that.
    nonisolated static func choseName(_ chosen: CFRange?, of text: String) -> Bool {
        guard let chosen, chosen.location == 0, chosen.length > 0, chosen.length < text.utf16.count else { return false }
        return (text as NSString).substring(from: chosen.length).hasPrefix(".")
    }

    // The box that a window opened over itself and that this field belongs to.
    private func box(around field: AXUIElement) throws -> AXUIElement? {
        var item: AXUIElement? = field
        for _ in 0..<8 {
            guard let one = item else { return nil }
            if ["AXPopover", "AXSheet"].contains(try attribute(one, kAXRoleAttribute) as? String ?? "") { return one }
            item = try attribute(one, kAXParentAttribute).map { unsafeBitCast($0, to: AXUIElement.self) }
        }
        return nil
    }


    // Chooses a command in the first of the app's other windows that offers it: an email in a window of its own has no search. Where none does, the one in front stays there.
    private func chooseMenu(_ step: Step, inOtherWindowsOf app: AXUIElement, approve: @MainActor (Step) async -> Bool) async throws -> Bool {
        guard let front = try attribute(app, kAXFocusedWindowAttribute), let windows = try attribute(app, kAXWindowsAttribute) as? [AXUIElement] else { return false }
        for window in windows where !CFEqual(window, front) {
            guard try attribute(window, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole, try attribute(window, kAXMinimizedAttribute) as? Bool != true,
                  AXUIElementPerformAction(window, kAXRaiseAction as CFString) == .success else { continue }
            do {
                _ = try await chooseMenu(step, patience: 5, approve: approve)
                return true
            } catch let off as MasterError where off.recoverable { continue }
        }
        AXUIElementPerformAction(front as! AXUIElement, kAXRaiseAction as CFString)
        return false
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
            do { _ = try await chooseMenu(command, approve: approve) }
            catch let off as MasterError where off.recoverable {
                guard try await chooseMenu(command, inOtherWindowsOf: root, approve: approve) else { throw FlowUnavailable(why: off.localizedDescription) }
            }
        }
        for _ in 0..<(step.searchField == nil ? 20 : 4) where found == nil {
            try Task.checkCancellation()
            try await Task.sleep(for: .milliseconds(100))
            if let label = step.searchField {
                if let field = try await namedSearch(label, in: step.target) { found = (field, "AXSearchField") }
                continue
            }
            guard let now = focused(), let part = try? part(now, Part.kind), let role = try role(of: part),
                  ["AXTextField", "AXSearchField", "AXComboBox"].contains(role) else { continue }
            if role == "AXSearchField" || before.map({ !CFEqual($0, now) }) != false { found = (now, role) }
        }
        let shown = "“" + String(text.prefix(60)) + "”"
        guard let (field, role) = found else { throw FlowUnavailable(why: "\(name) showed no field to type \(shown) in.") }
        var box: AXUIElement?
        if step.searchField != nil {
            try await typeOver(field, with: text, page: false)
        } else {
            box = try await typeInFocusedField(text, field: field, app: name)
        }
        if role == "AXSearchField" {
            guard try await settles(page: true, { try Self.holds(attribute(field, kAXValueAttribute) as? String, text) }) else {
                throw Self.notTyped(adding: true)
            }
        }
        guard step.submit == true else { return "Typed \(shown) in \(name)." }
        let label = ((try? part(field, Part.own).map { try names($0, role: role) } ?? []) ?? []).joined(separator: " ")
        guard !Step.sendsOnReturn(role: role, name: label) else {
            return "Typed \(shown) in \(name). Return there may send it, so pressing it is yours."
        }
        if box != nil {
            _ = AXUIElementPerformAction(field, kAXConfirmAction as CFString)
        } else {
            // A list of matches under the field fills in a moment after the last key.
            try await Task.sleep(for: .milliseconds(400))
            try sendInput("returnKey", window: field, element: field, visual: nil)
        }
        if step.names == "file" {
            // Another file can have that name. The app asks about it then, and that is answered in the window.
            try await Task.sleep(for: .milliseconds(300))
            if let window = try attribute(root, kAXFocusedWindowAttribute), try asksForAnswer(unsafeBitCast(window, to: AXUIElement.self)) {
                throw FlowUnavailable(why: "\(name) asks about the name \(shown).")
            }
        }
        // A box that no key comes to stays open once it has taken the text.
        if let box { _ = AXUIElementPerformAction(box, kAXCancelAction as CFString) }
        guard step.names == "folder" else { return "Entered \(shown) in \(name)." }
        // A box for a folder, such as Finder's “Go to Folder”, closes once the app has found it.
        func closes(within tenths: Int) async throws -> Bool {
            for _ in 0..<tenths {
                try Task.checkCancellation()
                try await Task.sleep(for: .milliseconds(100))
                // An app that does not answer says nothing about its box.
                let open = try? attribute(root, kAXFocusedUIElementAttribute).map { CFEqual($0, field) } ?? false
                if open == false { return true }
            }
            return false
        }
        // The app looks for a name only in the folder it shows. The Mac knows every folder, so Bob asks it meanwhile.
        let known = Task.detached { [folderNamed] in folderNamed(text) }
        if try await closes(within: 15) { return "Went to \(shown) in \(name)." }
        if let path = await known.value {
            try await typeOver(field, with: path, page: false)
            try await Task.sleep(for: .milliseconds(400))
            try sendInput("returnKey", window: field, element: field, visual: nil)
            if try await closes(within: 20) { return "Went to \((path as NSString).abbreviatingWithTildeInPath) in \(name)." }
        }
        // The first Escape can go to the text or to the suggestions under it.
        for _ in 0..<2 where (try? sendInput("escapeKey", window: field, element: field, visual: nil)) != nil {
            try await Task.sleep(for: .milliseconds(200))
        }
        throw FlowUnavailable(why: "\(name) found nothing by the name \(shown).")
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

    // Goes on scrolling, a page at a time, until the window shows what the planner named. Asking the planner after each
    // page takes ten times as long. Without it, the second value says how far Bob came.
    private func scrollOn(_ kind: String, _ control: AppControl, to name: String, from window: AppWindow, besides known: AppWindow,
                          target: String) async throws -> (AppWindow, String?) {
        var window = window
        let listed = Set(known.controls.map(\.label)), missing = "“\(name)” did not show up. ", end = ContinuousClock.now.advanced(by: .seconds(20))
        while !window.shows(name, besides: listed) {
            guard ContinuousClock.now < end else { return (window, missing + "There is more to scroll.") }
            try await checkpoint()
            // The way on in a page is another part of it each time.
            guard let index = window.controls.firstIndex(where: { $0.role == control.role && $0.label == control.label && $0.actions.contains(kind) }) else {
                return (window, missing + "This is the end of the page.")
            }
            let area = window.elements[index], stood = scrolled(area)
            _ = try await perform(.init(kind: kind, index: nil, value: nil, reply: nil), on: area, page: window.page != nil)
            var next = try await observe(target)
            // A page moves a moment after it was told to.
            for _ in 0..<5 where stood == nil && next.controls == window.controls {
                try await Task.sleep(for: .milliseconds(150))
                next = try await observe(target)
            }
            guard stood == nil ? next.controls != window.controls : scrolled(area) != stood else { return (next, missing + "This is the end of the list.") }
            window = next
        }
        return (window, nil)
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
    // The rest of them, for work by sight only: with Command, Return sends and Delete deletes in many apps, so no shortcut of a flow holds one.
    private static let further: [String: (code: Int, marks: CGEventFlags)] = [
        "return": (kVK_Return, []), "delete": (kVK_Delete, []), "forwarddelete": (kVK_ForwardDelete, .maskSecondaryFn),
        "home": (kVK_Home, .maskSecondaryFn), "end": (kVK_End, .maskSecondaryFn), "pageup": (kVK_PageUp, .maskSecondaryFn), "pagedown": (kVK_PageDown, .maskSecondaryFn),
        "pad0": (kVK_ANSI_Keypad0, .maskNumericPad), "pad1": (kVK_ANSI_Keypad1, .maskNumericPad), "pad2": (kVK_ANSI_Keypad2, .maskNumericPad),
        "pad3": (kVK_ANSI_Keypad3, .maskNumericPad), "pad4": (kVK_ANSI_Keypad4, .maskNumericPad), "pad5": (kVK_ANSI_Keypad5, .maskNumericPad),
        "pad6": (kVK_ANSI_Keypad6, .maskNumericPad), "pad7": (kVK_ANSI_Keypad7, .maskNumericPad), "pad8": (kVK_ANSI_Keypad8, .maskNumericPad),
        "pad9": (kVK_ANSI_Keypad9, .maskNumericPad), "padperiod": (kVK_ANSI_KeypadDecimal, .maskNumericPad),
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

    // With Command or Control a key is a command wherever the keyboard focus is, and never text.
    @MainActor static func keys(_ chord: String) -> (code: CGKeyCode, flags: CGEventFlags)? {
        guard let last = chord.split(separator: "+").last, further[String(last)] == nil, let key = key(chord),
              key.flags.contains(.maskCommand) || key.flags.contains(.maskControl) else { return nil }
        return (key.code, key.flags)
    }

    // Any key by its name, with what is held along with it and the character it writes.
    @MainActor static func key(_ chord: String) -> (code: CGKeyCode, flags: CGEventFlags, character: Character?)? {
        let parts = chord.split(separator: "+", omittingEmptySubsequences: false).map(String.init)
        guard let last = parts.last else { return nil }
        var flags: CGEventFlags = []
        for part in parts.dropLast() {
            guard let held = modifiers[part] else { return nil }
            flags.insert(held)
        }
        if let key = placed[last] ?? further[last] { return (CGKeyCode(key.code), flags.union(key.marks), nil) }
        guard let character = signs[last] ?? (last.count == 1 ? last.first : nil), let code = key(for: character) else { return nil }
        return (code, flags, character)
    }
}

#if LIVE_TEST
// For the live test: how long Bob takes to read the window of an app, several times over. Counts and times, no label.
extension Desktop {
    func readingTimes(_ target: String) async throws -> [String] {
        // On a locked Mac no app comes forward, and a window behind the others reads the same.
        _ = try? await openForTask(target)
        let browser = Step.Browser.supports(target) ? try processID(window(for: target)) : nil
        if let browser { pageAccess.begin(browser) }
        defer { if let browser { pageAccess.end(browser) } }
        var lines: [String] = []
        for _ in 0..<4 {
            let began = ContinuousClock.now
            let seen = try await observe(target)
            let took = began.duration(to: .now)
            lines.append("\(seen.controls.count) controls, \(seen.whole.count) in the page, \(Int(took / .milliseconds(1))) ms")
        }
        return lines
    }
}
#endif
