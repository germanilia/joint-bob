import AppKit
import ApplicationServices
import CryptoKit

// The commands an app's topic names for its calendar, each as the paths it may have. `show` brings the calendar up in an
// app that has other views.
struct CalendarCommands: Codable, Equatable {
    var show: [String]? = nil
    let today, next, previous, day, week, month: [String]
}

struct Step: Codable, Equatable {
    let kind, target: String
    let control, value, ifMissing: String?
    enum Browser: String, Codable, CaseIterable {
        static func supports(_ id: String) -> Bool { allCases.contains { $0.bundleID == id } }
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
    var goal: String? = nil
    var limit: Int? = nil
    // With "scroll": only a “bit” of what is in view, or “steady”, slowly and on and on.
    var by: String? = nil
    var includeViews: Bool? = nil
    var rankByViews: Bool? = nil
    var rankByDate: Bool? = nil
    var pageOrder: Bool? = nil
    // With "exportLinks": the links are those of the page the person has in front, not of the page Bob opened last.
    var inFront: Bool? = nil
    var route: [RouteAction]? = nil
    // The route is only the beginning of the work in the window. What follows it is decided there.
    var partial: Bool? = nil
    // The website whose page the route goes through. On a page of another site the work is decided in the page.
    var site: String? = nil
    var unread: Bool? = nil
    var browser: Browser? = nil
    // The field already holds a text of its own, and typing into it replaces that text.
    var replaces: Bool? = nil
    // The app asked something, and the person's own words are this answer.
    var answered: Bool? = nil
    // The planner marked the action as one that cannot be taken back.
    var irreversible: Bool? = nil
    // The control is on a web page where an order is placed or paid for.
    var paying: Bool? = nil
    // A built-in flow's menu command: the other paths it may have, and whether it works with the app behind others.
    var options: [String]? = nil
    var stay: Bool? = nil
    // A built-in flow presses Return after the text it typed into a search field.
    var submit: Bool? = nil
    // What the person calls a window to close or to put away, when it is a name.
    var title: String? = nil
    // What the text names: a “folder”, for a box that closes once the app has found it, or a “file” that gets this name.
    var names: String? = nil
    var searchField: String? = nil
    // A calendar turned to the “day”, the “week” or the “month” of the date in `value`, by the app's own commands.
    var view: String? = nil
    var calendar: CalendarCommands? = nil
    // A page for the browser window in front, also when a tab elsewhere shows it already.
    var here: Bool? = nil
    // Who the email in front goes to, by their names. Once they are entered, the work in it is done.
    var people: [String]? = nil
    // All the person wants is a search, and it is typed. What is left is to make the app look everywhere they mean.
    var everywhere: Bool? = nil
    // With "menu": the way to a place in the app that Bob knows and that no menu has.
    var way: Way? = nil

    static let visibleOutlook = Step(kind: "visibleInbox", target: "outlook", control: nil, value: nil, ifMissing: nil)

    // What every Mac offers whichever app is open: the window in front, the sound, a page of System Settings, a folder,
    // hiding or quitting an app, drawing on the screen, and a calendar turned to a day.
    static let macActions = ["window", "settings", "volume", "folder", "quit", "hide", "draw", "erase", "calendar"]

    // What Bob does to a control inside a window.
    static let windowActions = ["press", "act", "click", "set", "select", "confirm", "increment", "decrement", "returnKey", "tabKey", "downKey", "upKey"]

    // Bob asks before what cannot be taken back: sending, deleting, buying, and replacing a text that is already there.
    // Reading mail and running an Apple shortcut ask too: one shows private mail, the other can do anything.
    // Everything else runs at once. The person stops it by saying "stop" or by taking the mouse.
    var asksFirst: Bool {
        if ["shortcut", "inbox", "visibleInbox", "allow"].contains(kind) { return true }
        // No model reads a menu command the person named, so one in another alphabet asks.
        if kind == "menu" { return approvalFamily != nil || Self.foreign(control ?? "") }
        // The planner's mark counts for everything Bob does to a control, also for text it adds.
        if irreversible == true { return true }
        guard Self.windowActions.contains(kind) else { return false }
        // Who says "don't save it" has answered already. What leaves this Mac or costs something asks all the same.
        if answered == true, [nil, "delete", "replace"].contains(approvalFamily) { return false }
        let (role, name) = controlParts
        // A place found in a picture has no name to read.
        if role == "Sight" || approvalFamily != nil { return true }
        // A press from a saved workflow comes as a bare name that no model has looked at.
        return ["press", "click", "confirm"].contains(kind) && role.isEmpty && Self.foreign(name)
    }

    // A control found in a window arrives as its role and its label.
    private var controlParts: (role: String, name: String) {
        let parts = (control ?? "").components(separatedBy: " · ")
        return parts.count > 1 ? (parts[0], parts.dropFirst().joined(separator: " · ")) : ("", parts[0])
    }

    // A tab shows another view, whatever its title says.
    static let tabRoles = ["AXRadioButton", "AXTabButton"]

    // The kinds of thing Bob asks about that one answer can cover for a whole request. A print is asked about at its button, once all is set.
    static let requestFamilies = ["send", "delete", "money"]

    // What the question is about, by kind: "send", "delete", "money", "print", "replace" or "settings", and "other" where no word can be
    // read. One answer then stands for the kind, for the request or for good. nil for an action that commits nothing.
    var approvalFamily: String? {
        // Whatever Bob does on a page of System Settings changes this Mac.
        commits ?? (target == MacSettings.app && Self.windowActions.contains(kind) ? "settings" : nil)
    }

    private var commits: String? {
        if kind == "menu" {
            return (control ?? "").components(separatedBy: " → ").lazy.compactMap { Self.commitFamily($0) }.first
        }
        guard Self.windowActions.contains(kind) else { return nil }
        // On a page that places or pays for an order, any button can be the one that buys. Typing commits nothing.
        if paying == true, kind != "set" { return "money" }
        let (role, name) = controlParts
        if role == "Sight" { return nil }
        // An action an app offers under a name of its own does what that name says: “Delete” on a chat.
        if kind == "act" { return Self.commitFamily(value ?? "") }
        let field = ["AXTextArea", "AXTextField", "AXComboBox", "AXSearchField"].contains(role)
        if kind == "returnKey" || (kind == "confirm" && field) {
            guard Self.sendsOnReturn(role: role, name: name) else { return nil }
            // In another language every Return asks, and none of them is known to send.
            return Locale.preferredLanguages.first?.hasPrefix("en") == true ? "send" : "other"
        }
        if kind == "set" { return replaces == true ? "replace" : nil }
        guard ["press", "click", "confirm"].contains(kind), !Self.tabRoles.contains(role) else { return nil }
        // Clearing a search filter only changes the view, and a key that is called just "Clear" or "All Clear", as on a
        // calculator, empties what was typed. Clearing data still requires permission.
        if name.lowercased().contains(#/^(?:all )?clear$|(?:^| → )(?:filters? → clear (?:all|filters?)|clear (?:all )?(?:your )?filters?)$/#) { return nil }
        return Self.commitFamily(name)
    }

    // The kinds that question is about. “Delete it”, said to what an app asks before its window closes, is the answer to that.
    static func upFront(_ kinds: [String], for steps: [Step]) -> [String] {
        let answers = steps.contains { $0.answered == true }
        return kinds.filter { !(answers && $0 == "delete") }
    }

    // The kinds a request asks for in its own words, for the one question before Bob starts on it.
    static func asked(in request: String, language: String? = Locale.preferredLanguages.first) -> [String] {
        intent(in: request, language: language).ask
    }

    // Keep a refusal with its task, even when the person has previously allowed the action for good.
    // Only a later, affirmative instruction of the same kind can lift it.
    static func intent(in request: String, language: String? = Locale.preferredLanguages.first) -> (ask: [String], deny: Set<String>) {
        guard language?.hasPrefix("en") == true else { return ([], []) }
        let families = ["send": "send", "post": "send", "publish": "send", "submit": "send", "reply": "send", "forward": "send",
                        "delete": "delete", "remove": "delete", "erase": "delete", "trash": "delete", "discard": "delete", "uninstall": "delete",
                        "buy": "money", "purchase": "money", "pay": "money", "order": "money", "checkout": "money",
                        "subscribe": "money", "donate": "money"]
        let gerunds = ["sending": "send", "posting": "post", "publishing": "publish", "submitting": "submit", "forwarding": "forward",
                       "deleting": "delete", "removing": "remove", "buying": "buy", "paying": "pay", "ordering": "order"]
        var asked = Set<String>(), denied = Set<String>()
        for turn in request.components(separatedBy: "\nThe person then said: ") {
            let said = turn.lowercased().replacingOccurrences(of: "’", with: "'")
                .replacingOccurrences(of: "in order", with: " ").replacingOccurrences(of: "check out", with: "checkout")
            let parts = said.matches(of: #/[\p{L}']+|[.,;!?]/#).map { String($0.output) }
            // The word that forbids, and whether its sentence has said what: dictation puts a full stop into a pause, as in
            // "Don't. Send it", and what one sentence forbids is no part of the next.
            var forbids: String?, named = false, forbid = Set<String>()
            for (index, word) in parts.enumerated() {
                // "Without" forbids what it is followed by, as in "without pressing send", up to a comma or an "and": "without a
                // title and send it" asks for it. Another "-ing" word still belongs to it: "without sending and deleting it".
                if forbids == "without", named, [",", "and"].contains(word) { forbids = "and" }
                if [".", ",", ";", "!", "?"].contains(word) {
                    if word != ",", named { forbids = nil }
                    continue
                }
                if ["but", "instead", "then"].contains(word) { forbids = nil }
                if ["don't", "dont", "not", "never", "without", "no", "avoid"].contains(word) {
                    // "No, send it" answers Bob and forbids nothing.
                    if word != "no" || parts.count == index + 1 || parts[index + 1].first!.isLetter { (forbids, named) = (word, false) }
                    continue
                }
                named = true
                let forbidden = forbids != nil && (forbids != "and" || gerunds[word] != nil)
                guard word != "order" || buys(orderAt: index, in: parts), let family = families[forbidden ? gerunds[word] ?? word : word] else { continue }
                if forbidden { forbid.insert(family) }
                else { asked.insert(family); denied.remove(family) }
            }
            if said.contains("draft only") || said.contains("leave it unsent") || said.contains("keep it unsent") {
                forbid.insert("send")
            }
            denied.formUnion(forbid)
            asked.subtract(forbid)
        }
        return (requestFamilies.filter(asked.contains), denied)
    }

    // "Order a pizza" and "place the order" buy something. "The order confirmations" and "in alphabetical order" do not.
    private static func buys(orderAt index: Int, in parts: [String]) -> Bool {
        let before = index > 0 ? parts[index - 1] : ".", after = index + 1 < parts.count ? parts[index + 1] : "."
        if ["confirmation", "confirmations", "history", "number", "numbers", "status", "details", "email", "emails", "of"].contains(after) { return false }
        guard ["the", "my", "this", "that", "an", "our", "your"].contains(before) else {
            return [".", ",", ";", "!", "?", "and", "or", "then", "to", "please", "you", "also", "just", "now", "not", "never", "don't", "dont", "bob"].contains(before)
        }
        return index > 1 && ["place", "placing", "submit", "submitting", "confirm", "complete", "finish", "make", "pay"].contains(parts[index - 2])
    }

    // The question Bob asks once, before it starts on a request that asks for one of these kinds.
    static func allowing(_ kinds: [String], request: String) -> Step {
        Step(kind: "allow", target: "request", control: kinds.joined(separator: ","), value: nil, ifMissing: nil, goal: request)
    }

    // The kinds a question before the request covers.
    var allowedKinds: [String] { kind == "allow" ? (control ?? "").components(separatedBy: ",") : [] }

    // Return sends what a message box holds. A search field or an address field only looks something up, and a list
    // opens its row. The words are English: on a Mac in another language every Return asks first.
    static func sendsOnReturn(role: String, name: String, language: String? = Locale.preferredLanguages.first) -> Bool {
        guard role != "AXTextArea", language?.hasPrefix("en") == true else { return true }
        guard ["AXTextField", "AXComboBox", "AXSearchField"].contains(role) else { return false }
        let words = Set(name.lowercased().split { !$0.isLetter }.map(String.init))
        return !words.isDisjoint(with: ["message", "messages", "imessage", "reply", "chat", "comment", "post", "compose", "write"])
    }

    // The words that say a command does something for good, and the kind of thing it does.
    static let commitWords: [String: String] = [
        "send": "send", "post": "send", "publish": "send", "submit": "send",
        "delete": "delete", "remove": "delete", "erase": "delete", "clear": "delete", "empty": "delete", "trash": "delete",
        "bin": "delete", "discard": "delete", "revert": "delete", "reset": "delete", "replace": "delete", "uninstall": "delete",
        "buy": "money", "purchase": "money", "pay": "money", "order": "money", "transfer": "money", "subscribe": "money",
        "checkout": "money", "donate": "money",
    ]

    // The kind of thing a command does for good, or nil when it commits nothing. A short name commits when one of
    // its words does: "Send", "Move to Trash", "Buy it now". A long one is the title of a page, a row or a link that
    // only carries such a word, unless it starts with it: "Delete the conversation with …". The words are English.
    // On a Mac that shows its menus in another language none can be read, so every command counts.
    static func commitFamily(_ command: String, language: String? = Locale.preferredLanguages.first) -> String? {
        guard language?.hasPrefix("en") == true else { return "other" }
        let words = command.lowercased().split { !$0.isLetter }.map(String.init)
        // A grouped control's action follows its section name.
        let label = command.components(separatedBy: " → ").last!.lowercased()
        if label.contains(#/^(?:(?:book|reserve)(?: now| this(?: .*)?)?|(?:confirm|complete) (?:booking|reservation))$/#) { return "money" }
        // A print uses up paper or plastic and can run for hours. A name that ends in dots only opens the dialog for it.
        if label.contains(#/^(?:(?:start|quick|\S+ and) )?print(?:ing)?(?: (?!preview|layout|area|titles?|settings?|options?|quality|queue|history|to)\S+){0,2}$/#) { return "print" }
        return (words.count <= 4 ? words : Array(words.prefix(2))).lazy.compactMap { commitWords[$0] }.first
    }

    // A page where an order is placed or paid for says so in its address: "/checkout", "pay.example.com". A part of
    // the path or of the host has to be the word itself, so a product called "order-of-the-phoenix" makes no such
    // page, and neither does "booking.com", whose own name is left out.
    static func pays(on address: URL?) -> Bool {
        guard let address, let host = address.host else { return false }
        // Travel sites also serve search results from a booking subdomain. A booking step in the
        // path still counts, as does a payment host or a control that actually places a reservation.
        let domains = host.lowercased().split(separator: ".").dropLast(2)
        let path = address.pathComponents.map { ($0 as NSString).deletingPathExtension.lowercased() }
        let payment = ["checkout", "checkouts", "payment", "payments", "pay", "billing", "purchase", "buy", "order", "orders", "confirm", "confirmation"]
        return domains.contains { payment.contains(String($0)) }
            || path.contains { payment.contains($0) || ["book", "booking", "bookings"].contains($0) }
    }

    // A name in another alphabet says nothing to the English words above.
    static func foreign(_ name: String) -> Bool {
        name.unicodeScalars.contains { $0.properties.isAlphabetic && !$0.isASCII }
    }

    // A menu command's own name, without the menus it sits in. Short enough to say aloud.
    var commandName: String { (control ?? "").components(separatedBy: " → ").last! }

    // The apps' own links a built-in flow may open.
    static let linkSchemes = ["spotify", "zoommtg", "msteams", "maps", "dict"]

    // A shortcut the way the menus show it: "cmd+shift+p" is ⇧⌘P.
    static func shortcutName(_ chord: String) -> String {
        let held = ["ctrl": "⌃", "opt": "⌥", "shift": "⇧", "cmd": "⌘"]
        let parts = chord.split(separator: "+").map(String.init), key = parts.last ?? ""
        let shown = Shortcut.signs[key].map(String.init) ?? (key.count == 1 ? key.uppercased() : key.capitalized)
        return ["ctrl", "opt", "shift", "cmd"].filter(parts.dropLast().contains).compactMap { held[$0] }.joined() + shown
    }

    // Reading mail can be allowed for good, and so can sending, deleting, printing and replacing a text. Spending money asks
    // every time, and so does an action with no name to go by, such as an unnamed button the planner marked.
    var canRememberApproval: Bool {
        if ["visibleInbox", "inbox"].contains(kind) { return true }
        let kinds = kind == "allow" ? allowedKinds : [approvalFamily].compactMap { $0 }
        return !kinds.isEmpty && kinds.allSatisfy { ["send", "delete", "print", "replace"].contains($0) }
    }

    // What the button that allows it for good says.
    var rememberLabel: String {
        let names = ["send": "sending", "delete": "deleting", "print": "printing", "replace": "replacing text"]
        let kinds = kind == "allow" ? allowedKinds : [approvalFamily].compactMap { $0 }
        let named = kinds.compactMap { names[$0] }
        return named.isEmpty ? "Always allow" : "Always allow " + named.joined(separator: " and ")
    }

    // Short enough to say aloud, and it names what Bob is about to touch.
    var approvalQuestion: String {
        if kind == "visibleInbox" {
            return "Outlook did not expose its inboxes. Read the visible Outlook message list with Accessibility? Rows may include previews."
        }
        if kind == "shortcut" { return "Run Apple shortcut “\(target)”?" }
        if kind == "inbox" {
            return "Read senders and subjects across all \(target == "outlook" ? "Outlook" : "Apple Mail") inboxes?"
        }
        if kind == "allow" {
            let names = ["send": "sending", "delete": "deleting", "money": "buying or paying"]
            let named = allowedKinds.compactMap { names[$0] }
            return "Allow " + (named.dropLast().isEmpty ? "" : named.dropLast().joined(separator: ", ") + " and ") + (named.last ?? "") + " for this request?"
        }
        let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: target)?.deletingPathExtension().lastPathComponent ?? target
        // A control found in a window arrives as its role and its label.
        let parts = (control ?? "").components(separatedBy: " · ")
        let name = "“" + String((parts.count > 1 ? parts.dropFirst().joined(separator: " · ") : parts[0]).prefix(120)) + "”"
        // A place Jev found in a picture of the window has no label of its own. Bob rings it on the screen.
        if parts[0] == "Sight" { return "Press the place ringed on the screen in \(app)? It should be \(name)." }
        if approvalFamily == "settings" { return value.map { "Set \(name) to “\($0.prefix(120))” in \(app)?" } ?? "Change \(name) in \(app)?" }
        switch kind {
        case "set": return replaces == true ? "Replace the text in \(name) in \(app) with “\((value ?? "").prefix(120))”?"
                                            : "Type “\((value ?? "").prefix(120))” into \(name) in \(app)?"
        case "returnKey": return "Press Return in \(name) in \(app)?"
        case "tabKey": return "Press Tab in \(name) in \(app)?"
        case "downKey", "upKey": return "Press the \(kind == "downKey" ? "down" : "up") arrow in \(name) in \(app)?"
        case "select": return "Select \(name) in \(app)?"
        case "act": return "Choose “\(value ?? "")” for \(name) in \(app)?"
        case "menu": return "Choose “\(commandName.prefix(120))” in \(app)?"
        case "increment", "decrement": return "\(kind == "increment" ? "Raise" : "Lower") \(name) in \(app)?"
        default: return "Press \(name) in \(app)?"
        }
    }

    // Doing it a second time changes nothing: bringing an app, a place in Joint Bob, a page or a folder forward,
    // giving a window its place, setting the sound to a level, turning a calendar to a day.
    var repeatable: Bool {
        switch kind {
        // A drawing with the same words is the same one, and one with more words takes the place of what they began. So does a dictated text.
        case "open", "settings", "folder", "hide", "draw", "erase", "calendar", "dictate": return true
        case "bob": return target != "new-conversation"
        case "browser": return target == "default"
        case "window": return !["larger", "smaller", "minimize", "restore", "close"].contains(value ?? "")
        case "volume": return !["up", "down"].contains(value ?? "")
        default: return false
        }
    }

    // Stopped part of the way and started again with the whole request, it changes nothing more: what is harmless to
    // repeat, opening a page, and reading the links of one. Work inside a window is not, and neither is a table once
    // its file is written.
    var restarts: Bool { repeatable || kind == "browser" || kind == "exportLinks" }

    // Bob starts on it as soon as it is decided, before the plan is complete.
    var startsEarly: Bool { (["open", "browser", "bob"] + Self.macActions).contains(kind) && goal == nil }

    // Bob starts on it while the person is still saying the rest of the request. Nothing that closes or quits, and
    // nothing in Joint Bob, where a missing sign-in stops the microphone.
    var startsMidSpeech: Bool {
        startsEarly && !["quit", "bob"].contains(kind) && !(kind == "window" && value == "close") || kind == "dictate" || opensNew
    }

    // A command that opens something new to work in, such as "File → New → Mail". Whatever the next words ask for, nothing is lost by it.
    var opensNew: Bool { kind == "menu" && (control ?? "").contains(#/(?:^|→ )New\b/#) }

    // How many of the steps can start while the person speaks on. A step that another one follows is complete, and so is the last one once the voice
    // rests, for `rested` seconds by now. With words to write down the helper says it: `said`.
    static func ready(_ steps: [Step], said: Int? = nil, rested: Double) -> Int {
        // An address can go on after a breath: "at boats dot co", and then "dot uk".
        let address = steps.last { $0.kind == "dictate" }?.control == "to"
        if rested >= 1.1 || rested > 0 && !address { return steps.count }
        if let said { return min(said, steps.count) }
        // Where something new opens can come last: "write an email to Dana in Gmail".
        let opens = steps.last?.kind == "operate" && steps.dropLast().last?.opensNew == true
        return max(0, steps.count - (opens ? 2 : 1))
    }

    // Nothing after it needs it: a change to a window or the sound, an app that goes, and a drawing.
    var standsAlone: Bool { ["window", "volume", "media", "hide", "quit", "draw", "erase"].contains(kind) }

    var draws: Bool { kind == "draw" || kind == "erase" }

    // Where a request goes on when a quick step of it failed. After an app that did not open its window steps are left out, and the next
    // quick step follows. Work in a window or on a page cannot do without the step before it.
    static func next(after index: Int, in steps: [Step]) -> Int? {
        let opening = ["open", "folder", "settings"], rest = steps.indices.filter { $0 > index }
        if steps[index].standsAlone { return rest.first }
        guard opening.contains(steps[index].kind), let next = rest.first(where: { steps[$0].kind != "window" }),
              steps[next].standsAlone || opening.contains(steps[next].kind) else { return nil }
        return next
    }

    // Whether the step works inside a window, where the person's mouse would get in its way.
    var usesWindow: Bool {
        !(["open", "bob", "shortcut", "inbox", "menu", "scroll", "keys", "link", "media", "dictate"] + Self.macActions).contains(kind) && (kind != "browser" || goal != nil)
    }

    // The browser a page step opens in, by its identifier: the one it names or found the page in, else the one this
    // Mac opens pages in.
    var opensIn: String? {
        if let browser { return browser.bundleID }
        return URL(string: target == "default" ? "https://example.com" : target)
            .flatMap { NSWorkspace.shared.urlForApplication(toOpen: $0) }.flatMap { Bundle(url: $0)?.bundleIdentifier }
    }

    // The same work in another app's window.
    func moved(to app: String) -> Step {
        var step = Step(kind: kind, target: app, control: control, value: value, ifMissing: ifMissing, goal: goal)
        step.route = route
        step.partial = partial
        step.site = site
        return step
    }

    // The step as the planner issued it, for the flow view.
    var summary: String {
        let options = [control, view, value, goal, browser?.rawValue, limit.map { "up to \($0)" }, pageOrder == true ? "in page order" : nil,
                       rankByViews == true ? "most viewed first" : nil, rankByDate == true ? "newest first" : nil,
                       route.map { "a learned route of \($0.count)" }]
        return ([kind, target] + options.compactMap { $0 }).joined(separator: " · ")
    }

    // What the step does, for a planner that works on another part of the same request.
    var outline: String {
        guard kind == "operate" else { return progress }
        let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: target)?.deletingPathExtension().lastPathComponent ?? target
        return "Work inside \(app)"
    }

    var progress: String {
        if kind == "overlay" { return "Showing a message on screen…" }
        if kind == "guide" { return "Finding where to guide you…" }
        if kind == "open" { return "Opening \(target)…" }
        if kind == "bob" { return "Opening Joint Bob…" }
        if kind == "shortcut" { return "Running shortcut “\(target)”…" }
        if kind == "inbox" { return "Checking \(target == "outlook" ? "Outlook" : "Apple Mail")…" }
        if kind == "browser" {
            if target == "default" { return "Opening \(browser?.rawValue.capitalized ?? "the browser")…" }
            let host = URL(string: target)?.host ?? target
            return browser.map { "Opening \(host) in \($0.rawValue.capitalized)…" } ?? "Opening \(host)…"
        }
        if kind == "window" { return "Moving the window…" }
        if kind == "settings" { return "Opening \(value ?? "System Settings")…" }
        if kind == "volume" { return "Changing the volume…" }
        if kind == "folder" { return "Opening \(target)…" }
        if kind == "quit" { return "Quitting \(target)…" }
        if kind == "hide" { return "Hiding \(target)…" }
        if kind == "draw" { return "Drawing…" }
        if kind == "erase" { return "Erasing the drawing…" }
        if kind == "dictate" { return "Writing it down…" }
        let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: target)?.deletingPathExtension().lastPathComponent ?? target
        if kind == "exportLinks" { return "Taking the links to \(app)…" }
        if kind == "menu" { return "\(way == nil ? "Choosing" : "Going to") \(control ?? "a menu command") in \(app)…" }
        if kind == "calendar" { return "Turning the calendar in \(app)…" }
        if kind == "keys" { return "Pressing \(Self.shortcutName(value ?? "")) in \(app)…" }
        if kind == "type" { return "Typing in \(app)…" }
        if kind == "link" { return "Opening it in \(app)…" }
        if kind == "media" {
            return ["play": "Starting playback…", "pause": "Pausing…", "next": "Skipping to the next track…",
                    "previous": "Going back a track…"][value ?? ""] ?? "Pressing play or pause…"
        }
        if kind == "scroll" { return "Scrolling in \(app)…" }
        if kind == "learn" { return "Learning \(app)…" }
        return "Working in \(app)…"
    }
}

struct SavedApprovals {
    let defaults: UserDefaults
    let directory: String

    private var key: String { "approvedSteps." + directory }

    // Match the exact step without persisting dictated values. Inbox access covers both recent and unread headers.
    // Sending, deleting and replacing a text are allowed by kind, whichever control it is.
    private func fingerprints(_ step: Step) -> [String] {
        if step.kind == "allow" { return step.allowedKinds.map { "kind:" + $0 } }
        if let family = step.approvalFamily { return ["kind:" + family] }
        var scope = step
        if scope.kind == "inbox" { scope.unread = nil }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return [Data(SHA256.hash(data: try! encoder.encode(scope))).base64EncodedString()]
    }

    func contains(_ step: Step) -> Bool {
        guard step.canRememberApproval, let saved = defaults.stringArray(forKey: key) else { return false }
        return fingerprints(step).allSatisfy(saved.contains)
    }

    func allow(_ step: Step) {
        guard step.canRememberApproval else { return }
        let saved = defaults.stringArray(forKey: key) ?? []
        defaults.set(saved + fingerprints(step).filter { !saved.contains($0) }, forKey: key)
    }

    func reset() { defaults.removeObject(forKey: key) }
}

// The app gave no answer to an accessibility request. An app that is busy answers again a moment later.
struct AppUnreadable: LocalizedError {
    var errorDescription: String? { "Could not verify the app’s accessibility state. No further action was taken." }
}

// The app does not offer what a built-in flow uses: the command is not in its menus, or no field took the keyboard
// focus. Nothing was changed, so Bob can go on in the app's own window.
struct FlowUnavailable: LocalizedError {
    let why: String
    // Bob came to the place he knew, and what is left there is work in the window.
    var reached = false
    var errorDescription: String? { why }
}

// The work goes on in another app: its last action brought that one up, or it goes back to the one it came from.
struct GoesOnIn: Error {
    let app: String
    // The window it leaves, and everything that was done until here.
    let from: AXUIElement, completed: [Interaction.Attempt]
    // The step as Bob keeps it, with the way to here.
    let learned: Step
    let told: String
}

// What was on the screen when Bob last did something in a window. What comes up after that is what it did.
struct Sent {
    let at = Date(), front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    var windows: [Window]
    // The apps that show their first window of their own accord: they were starting already.
    var starting: Set<pid_t>

    init(windows: [Window] = Self.windows()) {
        self.windows = windows
        starting = Set(NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && Desktop.starting($0) }.map(\.processIdentifier))
            .subtracting(Self.windows(.optionOnScreenOnly).map(\.pid))
    }

    struct Window: Equatable { let id: Int, pid: pid_t, title: String? }

    // Whether the app in front came of it, by the windows there are now. A file that was open already brings up its old window. `own`: the app Bob did it in. Once that one has quit,
    // the next one comes to the front by itself. `keys`: some program has sent keys since, as Bob does when he types and the software of a mouse does for its buttons. Those can switch
    // to another app as well, so an old window does not count then.
    func brought(_ app: pid_t, over own: pid_t, among now: [Window], keys: Bool) -> Bool {
        guard app != front, now.contains(where: { $0.pid == own }), let window = now.first(where: { $0.pid == app }) else { return false }
        return !(keys && windows.contains(window))
    }

    // The windows of all apps, from the front to the back.
    static func windows(_ which: CGWindowListOption = .optionAll) -> [Window] {
        let all = CGWindowListCopyWindowInfo([which, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        return all.compactMap { one in
            guard one[kCGWindowLayer as String] as? Int == 0, let id = one[kCGWindowNumber as String] as? Int, let pid = one[kCGWindowOwnerPID as String] as? pid_t else { return nil }
            return .init(id: id, pid: pid, title: one[kCGWindowName as String] as? String)
        }
    }
}

// Before its window closes or it quits, the app asks the person something, such as whether to save.
struct AppAsks: LocalizedError {
    let app, question: String
    var errorDescription: String? { question }

    // Whether the request may hold the answer already: "quit it without saving".
    static func answered(in request: String) -> Bool { request.contains(#/(?i)\b(?:sav(?:e|ing)|keep(?:ing)?|discard\w*|throw)\b/#) }
}

struct PasswordRequired: Error {
    let field: AXUIElement
}

// No screen capture, keyboard focus or input handling. AX positions use a top-left origin.
@MainActor final class ScreenGuide {
    private var panels: [NSPanel] = []
    private var dismissal: Task<Void, Never>?
    private let signIn: Bool

    init(signIn: Bool = false) { self.signIn = signIn }

    private func panel(_ frame: CGRect) -> NSPanel {
        let window = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel],
                             backing: .buffered, defer: false)
        window.identifier = .init(signIn ? "BobSignInGuide" : "BobScreenGuide")
        window.level = .floating
        window.hidesOnDeactivate = false
        window.ignoresMouseEvents = true
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.isOpaque = false
        window.backgroundColor = .clear
        window.contentView!.wantsLayer = true
        window.contentView!.layer!.cornerRadius = 10
        panels.append(window)
        return window
    }

    nonisolated static func place(_ size: CGSize, near field: CGRect?, in area: CGRect) -> CGRect {
        func fit(_ x: CGFloat, _ y: CGFloat) -> CGRect {
            CGRect(x: max(area.minX, min(x, area.maxX - size.width)), y: max(area.minY, min(y, area.maxY - size.height)),
                   width: size.width, height: size.height)
        }
        let top = fit(area.midX - size.width / 2, area.maxY - size.height)
        guard let field else { return top }
        let x = field.midX - size.width / 2, y = field.midY - size.height / 2
        let avoid = field.insetBy(dx: -12, dy: -12)
        let choices = [fit(field.maxX + 16, y), fit(field.minX - 16 - size.width, y),
                       fit(x, field.minY - 16 - size.height), fit(x, field.maxY + 16)]
        return choices.first { !$0.intersects(avoid) } ?? top
    }

    func show(_ rect: CGRect?, title: String, text: String) {
        hide()
        guard let main = NSScreen.screens.first else { return }
        let field = rect.map { CGRect(x: $0.minX, y: main.frame.maxY - $0.maxY, width: $0.width, height: $0.height) }
        let screen = NSScreen.screens.first { screen in field.map { screen.frame.contains(CGPoint(x: $0.midX, y: $0.midY)) } == true }
        let area = (screen ?? NSScreen.main ?? main).visibleFrame.insetBy(dx: 16, dy: 16)
        let target = screen == nil ? nil : field
        if let target {
            let ring = panel(target.insetBy(dx: -6, dy: -6))
            ring.contentView!.layer!.borderColor = NSColor.systemTeal.cgColor
            ring.contentView!.layer!.borderWidth = 3
            ring.orderFrontRegardless()
        }
        let width = min(area.width, 350)
        let note = NSTextField(wrappingLabelWithString: text)
        note.font = .systemFont(ofSize: 14)
        note.textColor = .white
        note.preferredMaxLayoutWidth = width - 32
        let height = min(area.height - 50, ceil(note.fittingSize.height))
        let size = CGSize(width: width, height: height + 50)
        let card = panel(Self.place(size, near: target, in: area))
        card.contentView!.layer!.backgroundColor = NSColor(calibratedWhite: 0.12, alpha: 0.97).cgColor
        card.hasShadow = true
        let heading = NSTextField(labelWithString: title)
        heading.font = .boldSystemFont(ofSize: 14)
        heading.textColor = .systemTeal
        heading.frame = CGRect(x: 14, y: height + 19, width: width - 28, height: 20)
        note.frame = CGRect(x: 14, y: 13, width: width - 28, height: height)
        card.contentView!.addSubview(heading)
        card.contentView!.addSubview(note)
        card.orderFrontRegardless()
        if !signIn { dismissSoon() }
    }

    private func dismissSoon() {
        let owner = NSWorkspace.shared.frontmostApplication
        dismissal = Task { [weak self] in
            for _ in 0..<60 {
                do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
                if owner != NSWorkspace.shared.frontmostApplication { break }
            }
            self?.hide()
        }
    }

    func hide() {
        dismissal?.cancel()
        dismissal = nil
        for window in panels { window.orderOut(nil) }
        panels.removeAll()
    }
}

// One part of a window, with what its app told about it in one answer. An attribute asked for by itself is a round trip
// to the app, and Outlook took three seconds over a window of 160 controls that way (measured).
struct Part {
    let item: AXUIElement
    fileprivate let told: [String: CFTypeRef]

    // What a part says of itself. Left out is what it holds, which can be a password or a long document. That is asked for
    // only where Bob needs it.
    static let own = [kAXRoleAttribute, kAXSubroleAttribute, "AXHidden", kAXTitleAttribute, kAXDescriptionAttribute,
                      kAXPlaceholderValueAttribute, kAXIdentifierAttribute, kAXEnabledAttribute, kAXSelectedAttribute, kAXFocusedAttribute]
    static let ofWindow = own + [kAXVisibleChildrenAttribute, kAXChildrenAttribute]
    // What stands in a scroll area can be a list of thousands of rows. Only those in view are asked for, see `parts`.
    static let ofScrollArea = own + [kAXVisibleChildrenAttribute]
    static let ofPage = own + [kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute]
    static let place = [kAXPositionAttribute, kAXSizeAttribute]
    static let kind = [kAXRoleAttribute, kAXSubroleAttribute]

    // What the app answered in place of an attribute, when that was an error.
    fileprivate func error(_ name: String) -> AXError {
        var error = AXError.success
        if let value = told[name], CFGetTypeID(value) == AXValueGetTypeID() { AXValueGetValue(value as! AXValue, .axError, &error) }
        return error
    }
}

@MainActor struct Desktop {
    let bobURL: URL
    let allowedApps: [String]
    var allowAllApps = false
    func permits(_ id: String) -> Bool { allowAllApps || allowedApps.contains(id) }
    var readInbox = false
    var useVisibleOutlook = false
    var navigate: (@MainActor (Step) async throws -> String)?
    // Begins to draw on the screen, or takes a drawing away.
    var draw: (@MainActor (Step) -> String)?
    var handoff: (@MainActor (Bool) async throws -> Bool)?
    // How often the person has taken over so far, by the mouse or for a sign-in.
    var takeovers: @MainActor () -> Int = { 0 }
    // The path of the folder the Mac knows by a name.
    var folderNamed: @Sendable (String) -> String? = { Desktop.folder(named: $0) }
    // The tab Bob opens pages in, kept from one request to the next.
    var ownTab = OwnTab()
    // What the person dictates, likewise.
    var dictation = Dictation()
    var pageAccess = PageAccess()
    // Set while the person lets Jev look at a picture of the window Bob works in.
    var sight: Sight?
    // The planner reads a picture of the window with each decision.
    var pictures = false
    // On a tour of an app Bob types nothing, so a field for a password is passed by and nobody signs in.
    var touring = false
    // The app that the last step left in front. A step done beside work in a window can put it over the app of that work.
    static var leftInFront: pid_t?
    // Nothing once a step of its own, such as opening an app, has changed what is on the screen.
    static var sent: Sent?
    // How many such steps are under way. They can run beside work in a window.
    static var stepping = 0
    // The window of the app that work came from, for the way back.
    var cameFrom: AXUIElement?
    // Takes what goes on by itself once its request is done, and ends with the words for it.
    var rolls: @MainActor (@escaping @MainActor () async throws -> String) -> Void = { _ in }
    // Lets clicks through Bob's own panel to what lies below it, or no longer.
    var lookThrough: @MainActor (Bool) -> Void = { _ in }
    var guide: ScreenGuide?

    @discardableResult func checkpoint() async throws -> Bool {
        try Task.checkCancellation()
        let resumed = try await handoff?(false) ?? false
        try Task.checkCancellation()
        return resumed
    }

    // Retry only a read. Never replay a click, key or submission after a handoff. An app that is busy, such as one
    // that has just come forward, gives no answer at first: it is asked again a few times.
    func observeAfterSignIn<T>(_ read: () async throws -> T) async throws -> T {
        var unanswered = 0
        while true {
            try await checkpoint()
            do {
                let observation = try await read()
                if try await checkpoint() { continue }
                return observation
            } catch is AppUnreadable where unanswered < 4 {
                unanswered += 1
                try await Task.sleep(for: .milliseconds(250 * unanswered))
            } catch let prompt as PasswordRequired {
                guard let handoff else { throw MasterError("Sign in to the app before continuing.") }
                let guide = ScreenGuide(signIn: true)
                guide.show(try? bounds(prompt.field), title: "Bob paused · Sign in directly in the app",
                           text: "After signing in, choose Resume in Bob.")
                defer { guide.hide() }
                _ = try await handoff(true)
            }
        }
    }

    func jointBobLink(_ step: Step) throws -> URL {
        guard ["http", "https"].contains(bobURL.scheme ?? ""), bobURL.host != nil,
              bobURL.user == nil, bobURL.password == nil, bobURL.query == nil, bobURL.fragment == nil,
              var address = URLComponents(url: bobURL, resolvingAgainstBaseURL: false)
        else { throw MasterError("Choose a valid Joint Bob address.") }
        switch step.target {
        case "home": break
        case "control-center", "new-conversation", "running-conversations", "bob-master-settings":
            address.queryItems = [URLQueryItem(name: "action", value: step.target)]
        case "navigate":
            guard let query = step.value, !query.isEmpty, query.utf16.count <= 600,
                  query.rangeOfCharacter(from: .controlCharacters) == nil,
                  let encoded = query.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
            else { throw MasterError("Choose a valid Joint Bob destination.") }
            address.percentEncodedFragment = "bob-master=" + encoded
        default: throw MasterError("Unknown Joint Bob destination.")
        }
        guard let url = address.url else { throw MasterError("Could not open Joint Bob.") }
        return url
    }

    // `previous` is the step this one follows in the plan: a window step acts on the app that step opened, and a page
    // it opened stays open beside the next one.
    func execute(_ step: Step, after previous: Step? = nil, reused: (Step.Browser) -> Void = { _ in },
                 approve: @MainActor (Step) async -> Bool) async throws -> String {
        try await checkpoint()
        let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
        Self.stepping += 1
        defer {
            Self.stepping -= 1
            Self.leftInFront = NSWorkspace.shared.frontmostApplication?.processIdentifier
            if step.kind != "scroll" || Self.leftInFront != front { Self.sent = nil }
        }
        switch step.kind {
        case "window":
            return try await moveWindow(step, after: previous, approve: approve)
        case "settings":
            return try openSettings(step)
        case "volume":
            return try volume(step.value ?? "")
        case "folder":
            return try await openFolder(step.target, approve: approve)
        case "quit", "hide":
            return try await leave(step)
        case "open":
            return try await open(step.target)
        case "browser":
            return try await openBrowser(step, after: previous, reused: reused)
        case "shortcut":
            guard await approve(step) else { throw CancellationError() }
            return try await MacActions.shortcut(step.target)
        case "readWindow":
            return try await readWindow(step.target, approve: approve)
        case "inbox":
            let outlook = step.target == "outlook"
            let unread = step.unread == true
            if outlook && useVisibleOutlook { return try await visibleOutlook(unread: unread, approve: approve) }
            if !readInbox {
                guard await approve(step) else { throw CancellationError() }
            }
            do { return try await MacActions.inbox(outlook ? "com.microsoft.Outlook" : "com.apple.mail", unread: unread) }
            catch InboxUnavailable.scripting where outlook {
                try Task.checkCancellation()
                guard await approve(.visibleOutlook) else { throw CancellationError() }
                return try await visibleOutlook(unread: unread, approve: approve)
            }
        case "draw", "erase":
            guard let draw else { throw MasterError("Unknown desktop action.") }
            return draw(step)
        case "bob":
            if let navigate, ["127.0.0.1", "localhost", "[::1]", "::1"].contains(bobURL.host ?? "") {
                return try await navigate(step)
            }
            guard NSWorkspace.shared.open(try jointBobLink(step)) else { throw MasterError("Could not open Joint Bob.") }
            return step.target == "navigate" ? "Check Joint Bob for the result or a choice of matches." : "Opened Joint Bob."
        case "press", "set", "expect":
            return try await accessibility(step, approve: approve)
        case "menu":
            if let way = step.way { return try await go(way, for: step) }
            return try await chooseMenu(step, approve: approve)
        case "calendar":
            return try await showCalendar(step, approve: approve)
        case "keys":
            return try await pressKeys(step.value ?? "", in: try await ready(step.target))
        case "type":
            return try await typeInField(step, approve: approve)
        case "link":
            return try await openLink(step)
        case "media":
            return try Self.pressMedia(step.value ?? "")
        case "scroll":
            return try await scroll(step)
        case "dictate":
            return try await dictation.write(step, on: self)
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

    static func searchSite(_ url: URL) -> String? {
        if url.host == "www.youtube.com" && url.path == "/results" { return "YouTube" }
        if url.host == "www.google.com" && url.path == "/search" { return "Google" }
        return nil
    }

    static func searchQuery(_ url: URL) -> String? {
        searchSite(url).flatMap { words(of: url, under: $0 == "YouTube" ? "search_query" : "q") }
    }

    // The words an address hands its page under a name.
    static func words(of url: URL, under name: String) -> String? {
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedQueryItems?.first { $0.name == name }?.value?
            .replacingOccurrences(of: "+", with: " ").removingPercentEncoding
    }

    static func sameSite(_ manifest: URL, destination: URL) -> Bool {
        manifest.scheme == destination.scheme && manifest.host == destination.host && manifest.port == destination.port
            && destination.path == "/" && destination.query == nil && destination.fragment == nil
    }

    static func runningWebApps(matching match: (URL) -> Bool) -> [NSRunningApplication] {
        NSWorkspace.shared.runningApplications.filter { app in
            guard !app.isTerminated, app.bundleIdentifier?.hasPrefix("com.apple.Safari.WebApp.") == true,
                  let url = app.bundleURL, let source = Bundle(url: url)?.object(forInfoDictionaryKey: "WKManifestURL") as? String,
                  let manifest = URL(string: source) else { return false }
            return match(manifest)
        }
    }

    // No tab titles, page text or addresses from other tabs go to a model or call history.
    private func reusePage(_ url: URL, step: Step) async throws -> (Step.Browser, NSRunningApplication)? {
        let site = step.goal == nil && Self.sameSite(url, destination: url)
        while true {
            try await checkpoint()
            if AXIsProcessTrusted(), let current = NSWorkspace.shared.frontmostApplication,
               let browser = Step.Browser.allCases.first(where: { $0.bundleID == current.bundleIdentifier }),
               (step.browser == nil || browser == step.browser), permits(browser.bundleID) {
                let root = AXUIElementCreateApplication(current.processIdentifier)
                AXUIElementSetMessagingTimeout(root, 0.15)
                if let focused = try? attribute(root, kAXFocusedWindowAttribute), CFGetTypeID(focused) == AXUIElementGetTypeID(),
                   let address = try? attribute(focused as! AXUIElement, kAXDocumentAttribute) as? String,
                   address == url.absoluteString { return (browser, current) }
            }
            // Looking through a browser's tabs needs macOS Automation access. Without it the page
            // opens in a new tab: a system prompt must never interrupt a request.
            let running = Step.Browser.allCases.filter { browser in
                browser != .firefox && (step.browser == nil || browser == step.browser) && permits(browser.bundleID)
            }.compactMap { browser in Self.running(browser.bundleID).map { (browser, $0) } }
            if running.isEmpty { return nil }
            let allowed = await MacActions.scriptable(running.map(\.0.bundleID))
            let browsers = running.filter { allowed.contains($0.0.bundleID) }
            if browsers.isEmpty { return nil }
            let open = browsers.map { (id: $0.0.bundleID, pid: $0.1.processIdentifier) }
            let candidate = try? await MacActions.tab(url, site: site, browsers: open, own: ownTab.address)
            if try await checkpoint() { continue }
            // No open tab shows the page, or a browser did not let its tabs be looked through or took too long: the page
            // opens in a tab of its own. Bob asks nothing here.
            guard let candidate, candidate != "missing", candidate != "denied" else { return nil }
            let selected = try? await MacActions.tab(url, site: site, browsers: open, own: ownTab.address, selected: candidate)
            if try await checkpoint() {
                throw MasterError("Control changed while selecting a tab. Check the selected tab before continuing.")
            }
            guard let found = browsers.first(where: { $0.0.bundleID == selected }) else { return nil }
            try await Self.activate(found.1)
            return found
        }
    }

    private func openBrowser(_ step: Step, after previous: Step?, reused: (Step.Browser) -> Void) async throws -> String {
        let target = step.target, browser = step.browser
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
            let opened = try await Self.bringForward(app)
            try Task.checkCancellation()
            return "Opened \(opened.localizedName ?? "the browser")."
        }
        guard let url = URL(string: target), ["http", "https"].contains(url.scheme ?? ""),
              let host = url.host, url.user == nil, url.password == nil else {
            throw MasterError("Choose a valid web address.")
        }
        try Task.checkCancellation()
        if browser == nil && step.goal == nil {
            let webApps = Self.runningWebApps { Self.sameSite($0, destination: url) }
            if let match = webApps.first(where: \.isActive) ?? (webApps.count == 1 ? webApps[0] : nil) {
                try await Self.activate(match)
                return "Switched to the open web app for \(host)."
            }
            if webApps.count > 1 { throw MasterError("Several web apps match. Select the intended window or name a browser.") }
        }
        let site = Self.searchSite(url)
        let query = Self.searchQuery(url)
        let action: String
        if let site, let query { action = "Opened a search on \(site) for “\(query)”" }
        // The planning model hears this, and so knows what stands in the page's form already.
        else if let asked = Self.words(of: url, under: "q"), !asked.isEmpty { action = "Opened \(host) for “\(asked)”" }
        else { action = "Opened \(host)" }
        if let (used, went) = try await useFrontTab(url, step: step, after: previous) {
            reused(used)
            let name = used.rawValue.capitalized
            return went ? "\(action) in the open \(name) tab." : "Switched to the open \(host) tab in \(name)."
        }
        if step.here != true, let (existing, app) = try await reusePage(url, step: step) {
            let name = existing.rawValue.capitalized
            if try await pageAnswers(in: app) {
                reused(existing)
                return "Switched to the open \(host) tab in \(name)."
            }
            // The page of that tab gives no answer. Bob loads its address again there, and opens the page in a tab of
            // its own when the tab stays silent.
            if try await reload(url, in: app) {
                reused(existing)
                return "\(action) again in the open \(name) tab: its page had stopped answering."
            }
        }
        // The page gets a tab of its own, which is the tab Bob opens the next page in.
        let before = (browser?.bundleID ?? step.opensIn).flatMap(Self.running).flatMap { try? frontTab(of: $0) }?.address
        ownTab.mark = nil
        ownTab.opened = (url, Date(), before)
        ownTab.address = url
        ownTab.browser = browser ?? Step.Browser.allCases.first { $0.bundleID == step.opensIn }
        // macOS hands an address to the copy of a browser that was started first, a hidden one too, whichever is in
        // front (measured on macOS 26). Then Bob opens the tab himself, in the copy the person sees.
        let copies = (browser?.bundleID ?? step.opensIn).map { NSRunningApplication.runningApplications(withBundleIdentifier: $0) } ?? []
        let shown = Self.seen(copies)
        if let shown, shown != copies.first, try await openTab(url, in: shown) {
            return "\(action) in \(shown.localizedName ?? "the browser")."
        }
        // With only hidden copies running, Bob starts one with a window, also when the request names no browser.
        let hiddenOnly = shown == nil && !copies.isEmpty
        if let browser = browser ?? (hiddenOnly ? ownTab.browser : nil) {
            let app = try browserApplication(browser)
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.activates = true
            configuration.createsNewApplicationInstance = hiddenOnly
            let opened = try await workspace.open([url], withApplicationAt: app, configuration: configuration)
            try Task.checkCancellation()
            guard opened.bundleIdentifier == browser.bundleID, !opened.isTerminated else {
                throw MasterError("Could not verify that \(browser.rawValue.capitalized) opened.")
            }
            return "\(action) in \(browser.rawValue.capitalized)."
        }
        do { _ = try await workspace.open(url, configuration: .init()) } catch { throw MasterError("Could not open \(host).") }
        return "\(action)."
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

    // An app can run more than once: a test or a tool starts a browser of its own under the same name, without a
    // window and for hours. macOS never lets such a hidden copy come forward, so it does not count. Of several others
    // Bob takes the one in front, or else the one whose window lies nearest to the front.
    static func seen(_ copies: [NSRunningApplication]) -> NSRunningApplication? {
        let able = copies.filter { !$0.isTerminated && $0.activationPolicy != .prohibited }
        guard able.count > 1 else { return able.first }
        if let active = able.first(where: \.isActive) { return active }
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let owners = windows.filter { $0[kCGWindowLayer as String] as? Int == 0 }.compactMap { $0[kCGWindowOwnerPID as String] as? pid_t }
        return owners.lazy.compactMap { owner in able.first { $0.processIdentifier == owner } }.first ?? able.first
    }

    // The open app with this bundle identifier, as the person sees it. While apps change places, macOS now and then finds
    // none by that name (once in 900 questions, measured), and the list the workspace keeps has it all the same.
    static func running(_ id: String) -> NSRunningApplication? {
        seen(NSRunningApplication.runningApplications(withBundleIdentifier: id))
            ?? seen(NSWorkspace.shared.runningApplications.filter { $0.bundleIdentifier == id })
    }

    // Resolve again at execution, including on learned workflows. Never relaunch an app that is open.
    static func bringForward(_ url: URL) async throws -> NSRunningApplication {
        try Task.checkCancellation()
        let path = url.resolvingSymlinksInPath()
        let copies = NSWorkspace.shared.runningApplications.filter {
            !$0.isTerminated && $0.bundleURL?.resolvingSymlinksInPath() == path
        }
        if let running = seen(copies) {
            try await activate(running)
            return running
        }
        // With only a hidden copy running, macOS would hand the request to that copy and nothing would show.
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = !copies.isEmpty
        let opened = try await NSWorkspace.shared.openApplication(at: url, configuration: configuration)
        try Task.checkCancellation()
        guard !opened.isTerminated, opened.bundleURL?.resolvingSymlinksInPath() == path else {
            throw MasterError("Could not verify the opened application.")
        }
        return opened
    }

    static func activate(_ app: NSRunningApplication) async throws {
        try Task.checkCancellation()
        guard !app.isTerminated else { throw MasterError("The app closed. Try again.") }
        if app.isHidden { app.unhide() }
        if AXIsProcessTrusted() {
            let root = AXUIElementCreateApplication(app.processIdentifier)
            AXUIElementSetMessagingTimeout(root, 0.15)
            var value: CFTypeRef?
            if AXUIElementCopyAttributeValue(root, kAXWindowsAttribute as CFString, &value) == .success,
               let windows = value as? [AXUIElement], windows.count == 1,
               AXUIElementCopyAttributeValue(windows[0], kAXMinimizedAttribute as CFString, &value) == .success,
               value as? Bool == true {
                guard AXUIElementSetAttributeValue(windows[0], kAXMinimizedAttribute as CFString, kCFBooleanFalse) == .success
                else { throw MasterError("Restore the minimized window and try again.") }
            }
        }
        if app.isActive { return }
        if #available(macOS 14, *), NSApp.isActive {
            NSApp.yieldActivation(to: app)
            app.activate(from: .current, options: [])
        } else {
            app.activate(options: [])
        }
        for wait in 0..<75 {
            if app.isActive { return }
            // An app that is busy, or that macOS did not let forward, is asked for in two other ways.
            if wait == 15 { _ = AXUIElementSetAttributeValue(AXUIElementCreateApplication(app.processIdentifier), kAXFrontmostAttribute as CFString, kCFBooleanTrue) }
            if wait == 35, let url = app.bundleURL { _ = try? await NSWorkspace.shared.openApplication(at: url, configuration: .init()) }
            try await Task.sleep(for: .milliseconds(40))
        }
        throw MasterError("macOS did not bring the existing app forward. Select its window and try again.")
    }

    // Keys and clicks need their app in front. Where a step beside the work left another one there, this one comes back. One that the
    // person went to stays.
    func comeBack(to pid: pid_t) async throws {
        guard let front = NSWorkspace.shared.frontmostApplication?.processIdentifier, front != pid, front == Self.leftInFront,
              let app = NSRunningApplication(processIdentifier: pid) else { return }
        Self.leftInFront = nil
        try await Self.activate(app)
    }

    private func open(_ name: String) async throws -> String {
        let running = Self.seen(NSWorkspace.shared.runningApplications.filter { app in
            guard let url = app.bundleURL else { return false }
            return app.bundleIdentifier == name || Self.matches(name, app: url)
        })
        if let running {
            try await Self.activate(running)
            // An app can run without a window. Opened once more it shows one, the way it does after a click on it in the Dock.
            var windows: CFTypeRef?
            if AXUIElementCopyAttributeValue(AXUIElementCreateApplication(running.processIdentifier), kAXWindowsAttribute as CFString, &windows) == .success,
               (windows as? [AXUIElement])?.isEmpty == true, let url = running.bundleURL {
                _ = try await NSWorkspace.shared.openApplication(at: url, configuration: .init())
            }
            return "Switched to \(name)."
        }
        _ = try await Self.bringForward(findApp(name))
        return "Opened \(name)."
    }

    nonisolated static func checkApp(_ bundleID: String, url: URL?) throws {
        guard let url, let bundle = Bundle(url: url), bundle.bundleIdentifier == bundleID else {
            throw MasterError("Could not verify the installed app.")
        }
        if Step.Browser.supports(bundleID) { return }
        let types = bundle.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]] ?? []
        let schemes = types.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }
        guard !schemes.contains(where: { ["http", "https"].contains($0.lowercased()) }),
              !["com.joint-bob.master", "com.apple.Safari", "com.google.Chrome", "org.mozilla.firefox", "com.apple.Terminal", "com.googlecode.iterm2"]
                .contains(where: { $0.caseInsensitiveCompare(bundleID) == .orderedSame }) else {
            throw MasterError("This app is outside Bob Master's desktop controls.")
        }
    }

    // Typing over a text the field already holds replaces it, and that takes a yes.
    func holdsText(_ field: AXUIElement) throws -> Bool {
        guard let text = try attribute(field, kAXValueAttribute) as? String else { return false }
        return text.trimmingCharacters(in: .whitespacesAndNewlines).count > 40
    }

    func attribute(_ element: AXUIElement, _ name: String) throws -> CFTypeRef? {
        var value: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(element, name as CFString, &value)
        return try Self.answer(error, value)
    }

    // An app says in one of three ways that a part has no such thing, and a failure is one of them: Finder and Dictionary
    // answer it for the subrole of a plain group, Word for its description, a plain NSTextView for its own name. That part
    // tells one thing less, and the window it is in stays readable.
    nonisolated static func answer(_ error: AXError, _ value: CFTypeRef?) throws -> CFTypeRef? {
        switch error {
        case .success: return value
        case .noValue, .attributeUnsupported, .failure: return nil
        default: throw AppUnreadable()
        }
    }

    // What a part is, with a password field and a search field told apart from other fields. Nothing for a field that
    // fails to say which it is: Bob neither reads nor fills what may be a password. Nothing for a ruler either: the stops on it have no names, and Word takes a sixth of
    // a second over each, which was three quarters of every look at its window.
    func role(of part: Part) throws -> String? {
        guard let role = try attribute(part, kAXRoleAttribute) as? String, role != "AXRuler",
              !AppControl.fields.contains(role) || part.error(kAXSubroleAttribute) != .failure else { return nil }
        return AppControl.effectiveRole(role, subrole: try attribute(part, kAXSubroleAttribute) as? String)
    }

    // Nothing for a part that is gone. A window changes while Bob reads it, and the rest of it stays readable.
    func part(_ item: AXUIElement, _ names: [String]) throws -> Part? {
        var values: CFArray?
        switch AXUIElementCopyMultipleAttributeValues(item, names as CFArray, [], &values) {
        case .success: break
        case .invalidUIElement: return nil
        default: throw AppUnreadable()
        }
        guard let values = values as? [AnyObject], values.count == names.count else { throw AppUnreadable() }
        return Part(item: item, told: Dictionary(uniqueKeysWithValues: zip(names, values)))
    }

    // What the app told of a part, or what it says now of an attribute Bob did not ask for at first.
    func attribute(_ part: Part, _ name: String) throws -> CFTypeRef? {
        guard let value = part.told[name] else { return try attribute(part.item, name) }
        if CFGetTypeID(value) == CFNullGetTypeID() { return nil }
        let error = part.error(name)
        return error == .success ? value : try Self.answer(error, nil)
    }

    static func isMessageList(_ name: String) -> Bool {
        let label = name.lowercased().filter(\.isLetter)
        return ["messages", "inbox", "inboxmessages"].contains(label) ||
            label.contains("messagelist") || label.contains("conversationlist") || label.contains("maillist")
    }

    static func visibleSummaries(_ rows: [String], unread: Bool) -> [String] {
        Array(rows.filter { !unread || $0.range(of: #"\bunread\b"#, options: [.regularExpression, .caseInsensitive]) != nil }.prefix(3))
    }

    private func visibleOutlook(unread: Bool, approve: @MainActor (Step) async -> Bool) async throws -> String {
        try Task.checkCancellation()
        guard AXIsProcessTrusted() else {
            throw MasterError("Enable Bob Master in System Settings → Privacy & Security → Accessibility to read visible Outlook rows.")
        }
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.microsoft.Outlook") else {
            throw MasterError("Outlook is not installed.")
        }
        let outlook = try await Self.bringForward(url)
        try Task.checkCancellation()
        guard outlook.bundleIdentifier == "com.microsoft.Outlook" else { throw MasterError("Could not verify Outlook.") }
        let app = AXUIElementCreateApplication(outlook.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.15)
        let help = "Select Inbox or All Accounts in Outlook and show the message list. Only visible rows can be checked."
        guard let window = try attribute(app, kAXFocusedWindowAttribute), CFGetTypeID(window) == AXUIElementGetTypeID(),
              let rows = try await messageRows(in: unsafeBitCast(window, to: AXUIElement.self)) else {
            guard !unread, permits("com.microsoft.Outlook") else { throw MasterError(help) }
            return try await readWindow("com.microsoft.Outlook", approve: approve)
        }
        var summaries: [String] = []
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        for row in rows.prefix(20) {
            if ContinuousClock.now >= deadline { break }
            await Task.yield()
            try Task.checkCancellation()
            let labels = try await rowLabels(row, depth: 0, deadline: deadline)
            if !labels.isEmpty { summaries.append(String(labels.joined(separator: " · ").prefix(240))) }
            if Self.visibleSummaries(summaries, unread: unread).count == 3 { break }
        }
        let matching = Self.visibleSummaries(summaries, unread: unread)
        guard !matching.isEmpty else {
            throw MasterError(unread ? "No visible rows were labeled unread. I couldn't check other folders or accounts." : help)
        }
        return "Visible Outlook rows only\n" + matching.joined(separator: "\n")
    }

    private func messageRows(in window: AXUIElement) async throws -> [AXUIElement]? {
        var queue = [window], index = 0
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        while index < min(queue.count, 180) && ContinuousClock.now < deadline {
            await Task.yield()
            try Task.checkCancellation()
            let item = queue[index]
            index += 1
            let role = try attribute(item, kAXRoleAttribute) as? String
            if role == "AXWebArea" || role == "AXTextArea" || role == "AXTextField" { continue }
            if role == "AXTable" || role == "AXList" || role == "AXOutline" {
                let names = try [kAXIdentifierAttribute, kAXTitleAttribute, kAXDescriptionAttribute].compactMap { try attribute(item, $0) as? String }
                if names.contains(where: Self.isMessageList) {
                    return try attribute(item, kAXVisibleRowsAttribute) as? [AXUIElement]
                        ?? attribute(item, kAXVisibleChildrenAttribute) as? [AXUIElement]
                }
                continue
            }
            if let children = try attribute(item, kAXChildrenAttribute) as? [AXUIElement] { queue += children.prefix(60) }
        }
        return nil
    }

    private func rowLabels(_ item: AXUIElement, depth: Int, deadline: ContinuousClock.Instant) async throws -> [String] {
        await Task.yield()
        try Task.checkCancellation()
        if ContinuousClock.now >= deadline { return [] }
        let role = try attribute(item, kAXRoleAttribute) as? String
        guard ["AXRow", "AXCell", "AXGroup", "AXStaticText", "AXImage", "AXButton"].contains(role) else { return [] }
        let attributes = role == "AXStaticText" ? [kAXValueAttribute] : [kAXDescriptionAttribute, kAXTitleAttribute]
        var labels = try attributes.compactMap { try attribute(item, $0) as? String }.filter { !$0.isEmpty }
        if depth < 3, let children = try attribute(item, kAXChildrenAttribute) as? [AXUIElement] {
            for child in children.prefix(10) {
                if ContinuousClock.now >= deadline { break }
                for label in try await rowLabels(child, depth: depth + 1, deadline: deadline) where !labels.contains(label) { labels.append(label) }
            }
        }
        return labels
    }

    private func controls(in window: AXUIElement, named names: [String]) throws -> (matches: [String: AXUIElement], context: [[String]]) {
        var context: [[String]] = []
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
            if subrole == "AXSecureTextField" || role == "AXSecureTextField" { throw PasswordRequired(field: element) }
            let labels = try [kAXTitleAttribute, kAXIdentifierAttribute, kAXDescriptionAttribute].compactMap { try attribute(element, $0) as? String }
            if labels.contains(where: { $0.localizedCaseInsensitiveContains("password") }) { continue }
            var item = labels
            if role == "AXStaticText", let text = try attribute(element, kAXValueAttribute) as? String { item.append(text) }
            if let selected = try attribute(element, kAXSelectedAttribute) as? Bool { item.append(String(selected)) }
            context.append(item)
            for name in names where labels.contains(name) {
                guard matches[name] == nil else { throw MasterError("More than one control is named \(name).") }
                matches[name] = element
            }
            if let children = try attribute(element, kAXChildrenAttribute) as? [AXUIElement] { pending.append(contentsOf: children) }
        }
        return (matches, context)
    }

    private func accessibility(_ step: Step, approve: @MainActor (Step) async -> Bool) async throws -> String {
        guard !Step.Browser.supports(step.target) else { throw MasterError("Use a native toolbar or menu command for this browser.") }
        guard let control = step.control, !control.isEmpty else { throw MasterError("An exact control name is required.") }
        let names = Array(Set([control, step.ifMissing].compactMap { $0 }))
        let (window, found) = try await observeAfterSignIn {
            let window = try self.window(for: step.target)
            return (window, try controls(in: window, named: names))
        }
        if let condition = step.ifMissing, found.matches[condition] != nil { return "Skipped because \(condition) is already visible." }
        guard let element = found.matches[control] else { throw MasterError("Could not find \(control) in the focused window.") }
        if step.kind == "expect" {
            if let expected = step.value, try attribute(element, kAXValueAttribute) as? String != expected {
                throw MasterError("\(control) did not contain the expected value.")
            }
            return "Verified \(control)."
        }
        var change = step
        if step.kind == "set", try holdsText(element) { change.replaces = true }
        guard await approve(change) else { throw CancellationError() }
        try Task.checkCancellation()
        let (currentWindow, updated) = try await observeAfterSignIn {
            let current = try self.window(for: step.target)
            return (current, try controls(in: current, named: names))
        }
        guard CFEqual(window, currentWindow) else { throw MasterError("The target changed after approval. Ask again.") }
        if let condition = step.ifMissing, updated.matches[condition] != nil { return "Skipped because \(condition) is already visible." }
        guard updated.context == found.context, let current = updated.matches[control], CFEqual(element, current) else {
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
