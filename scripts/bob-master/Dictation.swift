import AppKit
import ApplicationServices

// Words the person dictates go into the window in front while they are being said. What the first words of a request brought gives way to more of
// them, and the next request goes on where that text ends.
@MainActor class Dictation {
    // The field the last words went into.
    private(set) var last: String?
    fileprivate var window: AXUIElement?
    fileprivate var fields: [String: AXUIElement] = [:]
    // The text dictated into this window as it stands there, where it begins, and what of it was there before the words being said.
    fileprivate var text = "", start = 0, before = ""
    // What was in front when Bob opened something new, until that shows.
    fileprivate var behind: (shown: Front, at: Date)?
    // The field takes no text through Accessibility, so it is typed.
    fileprivate var typed = false
    private weak var words: AnyObject?
    // The texts Bob wrote in this call, each with its window. He can put another one in their place.
    private var wrote: [(window: AXUIElement, pieces: [String])] = []

    // What Bob wrote in this window, what the person dictated into it, and last the two as one text.
    func texts(in window: AXUIElement) -> [[String]] {
        let own = wrote.filter { CFEqual($0.window, window) }.map(\.pieces)
        guard let here = self.window, CFEqual(here, window), !text.isEmpty else { return own }
        return own + [[text]] + own.map { $0 + [text] }
    }

    func keep(_ pieces: [String], in window: AXUIElement) {
        wrote.removeAll { CFEqual($0.window, window) }
        wrote.append((window, pieces))
    }

    // The person can go on dictating after a text that Bob changed for them.
    func changed(from old: [String], to new: String, at place: Int) { if old.last == text { (text, start) = (new, place) } }

    // The steps that follow belong to these words.
    func follow(_ words: AnyObject) {
        guard self.words !== words else { return }
        self.words = words
        before = text
    }

    func forget() {
        begin(in: nil)
        wrote.removeAll()
    }

    fileprivate func begin(in window: AXUIElement?) {
        (self.window, last, fields, behind, typed) = (window, nil, [:], nil, false)
        begin(at: 0)
    }

    fileprivate func begin(at place: Int) { (text, start, before) = ("", place, "") }

    // What the helper needs to read the next words: the field the last ones went into and the end of the text, while that window is in front.
    func going(on desktop: Desktop, in app: String?) -> MasterRequest.Writing {
        guard behind == nil, let last, let window, let field = fields[last], let app, let front = try? desktop.window(for: app), CFEqual(front, window),
              desktop.leads(field, to: window, within: 100) else { return .init() }
        guard last == "text" else { return .init(field: last) }
        guard let held = try? desktop.held(by: field), stands(in: held as NSString) else { return .init() }
        return .init(field: last, text: String(text.suffix(300)))
    }

    // Once the person changed it, the text is theirs.
    fileprivate func stands(in held: NSString) -> Bool {
        let length = text.utf16.count
        return length > 0 && start + length <= held.length && held.substring(with: NSRange(location: start, length: length)) == text
    }

    func write(_ step: Step, on desktop: Desktop) async throws -> String {
        let name = step.control ?? "text", value = step.value ?? "", page = Step.Browser.supports(step.target)
        let field = try await desktop.dictated(name, in: step.target)
        if name == "text" {
            try await desktop.dictate(value, into: field, page: page)
        } else {
            let people = name == "to"
            try await desktop.perform(AppDecision(kind: people ? "add" : "set", index: nil, value: value, reply: nil, people: people), on: field, page: page)
            // An address counts once the field is left.
            if people, let window { try? desktop.sendInput("tabKey", window: window, element: field, visual: nil) }
        }
        last = name
        return name == "text" ? "Wrote it down." : "\(name.capitalized): \(value)"
    }
}

// The window in front, the field the person is in, and what it holds.
private struct Front: Equatable {
    let window: AXUIElement, field: AXUIElement?, text: String?
    static func == (a: Front, b: Front) -> Bool { CFEqual(a.window, b.window) && a.field.map { one in b.field.map { CFEqual(one, $0) } ?? false } ?? (b.field == nil) && a.text == b.text }
}

extension Desktop {
    private func inFront(of target: String) -> Front? {
        guard let window = try? window(for: target), let pid = try? processID(window) else { return nil }
        let focus = (try? attribute(AXUIElementCreateApplication(pid), kAXFocusedUIElementAttribute)).flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? unsafeBitCast($0, to: AXUIElement.self) : nil }
        return Front(window: window, field: focus, text: focus.flatMap { try? held(by: $0) })
    }

    // Something new opens in this app. The words that follow belong there, and not to what is in front until it shows.
    func opensOver(_ target: String) {
        dictation.behind = inFront(of: target).map { ($0, Date()) }
    }

    // The field the person means, in the window in front. A window or a page that has just been opened takes a moment to show it.
    fileprivate func dictated(_ name: String, in target: String) async throws -> AXUIElement {
        let onPage = Step.Browser.supports(target)
        if onPage, let app = Self.running(target) { try await pageArrives(in: app) }
        for delay in [0, 150, 300, 600, 900] + (dictation.behind == nil ? [] : [1200, 1500]) {
            if delay > 0 { try await Task.sleep(for: .milliseconds(delay)) }
            guard let window = try? window(for: target) else { continue }
            if let behind = dictation.behind {
                if Date().timeIntervalSince(behind.at) < 2, inFront(of: target) == behind.shown { continue }
                dictation.begin(in: window)
            }
            if dictation.window.map({ CFEqual($0, window) }) != true { dictation.begin(in: window) }
            // A page that another tab took the place of goes on answering. Its parents no longer lead to the window.
            if let known = dictation.fields[name], leads(known, to: window, within: 100) { return known }
            let shown: AppWindow
            do { shown = try await onPage ? pageFields(in: window) : observe(target) } catch is AppUnreadable { continue }
            // The other fields of the message are looked for at the same time.
            for one in ["to", "subject", "title", "location", "text"] where dictation.fields[one].map({ leads($0, to: window, within: 100) }) != true {
                dictation.fields[one] = Self.dictated(one, in: shown, size: { self.frame($0).map { $0.width * $0.height } ?? 0 }).map { shown.elements[$0] }
            }
            if let field = dictation.fields[name] { return field }
        }
        throw FlowUnavailable(why: "This window shows no field for the \(name).")
    }

    // Which field of a window goes by this name: the subject of an email and the title of an event are the same thing to who dictates them. The
    // text goes into the largest editor, or the one the person is in.
    static func dictated(_ name: String, in window: AppWindow, size: (AXUIElement) -> CGFloat) -> Int? {
        let names = ["subject": #/\b(?:subject|title)\b/#, "title": #/\b(?:title|subject)\b/#, "location": #/\b(?:location|place|where)\b/#, "to": #/^(?:to|recipients?)\b/#]
        let fields = window.controls.indices.filter { !Set(window.controls[$0].actions).isDisjoint(with: ["set", "add"]) }
        func label(_ index: Int) -> String { window.controls[index].label.components(separatedBy: " → ").last!.lowercased() }
        if let words = names[name] { return fields.first { label($0).firstMatch(of: words) != nil && window.controls[$0].role != "AXSearchField" } }
        let others = #/\b(?:subject|title|location|search|filter)\b|^(?:to|cc|bcc|recipients?|from)\b/#
        let editors = fields.filter { ["AXTextArea", "AXWebArea"].contains(window.controls[$0].role) && label($0).firstMatch(of: others) == nil }
        return editors.first { window.controls[$0].actions.contains("returnKey") } ?? editors.max { size(window.elements[$0]) < size(window.elements[$1]) }
    }

    // What a field holds. Typed line breaks stand as line separators in some editors, which are as long as a line break and mean the same.
    func held(by field: AXUIElement) throws -> String {
        ((try attribute(field, kAXValueAttribute) as? String) ?? "").replacingOccurrences(of: "\u{2028}", with: "\n")
    }

    // Puts the words where the caret is, and more of them in the place of what they brought before.
    fileprivate func dictate(_ words: String, into field: AXUIElement, page: Bool) async throws {
        let now = try held(by: field), whole = now as NSString
        if !dictation.stands(in: whole) { dictation.begin(at: min(whole.length, try placeForText(in: field, holding: now))) }
        if try attribute(field, kAXFocusedAttribute) as? Bool != true { _ = AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue) }
        let above = dictation.before.isEmpty ? whole.substring(to: dictation.start) : dictation.before
        let old = dictation.text, wanted = words.isEmpty ? dictation.before : dictation.before + Self.following(above, words)
        // Only the end that is new goes in.
        let same = zip(old, wanted).prefix { $0 == $1 }.count, kept = String(old.prefix(same)).utf16.count
        let range = CFRange(location: dictation.start + kept, length: old.utf16.count - kept), new = String(wanted.dropFirst(same))
        guard range.length > 0 || !new.isEmpty else { return }
        let taken = dictation.typed ? false : try await replace(range, in: field, with: new)
        if !taken {
            guard try held(by: field) == now else { throw Self.notTyped(adding: true) }
            try await type(new, over: range, in: field, page: page)
            dictation.typed = true
        }
        // The field can make something else of it, such as curly quotes, and end with a line of its own.
        let after = try held(by: field), end = Self.end(in: after, above: whole.substring(from: range.location + range.length))
        guard end >= dictation.start else { throw Self.notTyped(adding: true) }
        dictation.text = (after as NSString).substring(with: NSRange(location: dictation.start, length: end - dictation.start))
        while dictation.text.hasSuffix("\n"), !wanted.hasSuffix("\n") { dictation.text.removeLast() }
    }

    // The words as they go on after a text: with a space, or in a line of their own without a second empty one. A text begins with neither.
    nonisolated static func following(_ above: String, _ words: String) -> String {
        guard words.hasPrefix("\n") else { return (above.last?.isWhitespace ?? true ? "" : " ") + words }
        let there = above.allSatisfy(\.isWhitespace) ? words.count : above.reversed().prefix { $0 == "\n" }.count
        return String(words.dropFirst(min(there, words.prefix { $0 == "\n" }.count)))
    }

    // Types words in the place of a part of a field's text.
    func type(_ words: String, over range: CFRange, in field: AXUIElement, page: Bool) async throws {
        let before = try held(by: field)
        var ready = try await hasKeys(field, asking: true)
        if !ready { ready = try await clickInto(field) }
        guard ready else { throw Self.noFocus }
        if !before.isEmpty { guard try await select(range, in: field) else { throw Self.noCaret } }
        if words.isEmpty { try sendInput("deleteKey", window: field, element: field, visual: nil) } else { try await typeText(words, into: field, follows: !page) }
        // The keys arrive one after the other. A field may correct what they say, so in the end it only has to hold something else than before.
        let wanted = Self.plain((before as NSString).replacingCharacters(in: NSRange(location: range.location, length: range.length), with: words))
        _ = try await settles(page: true) { try Self.plain(self.held(by: field)) == wanted }
        guard try held(by: field) != before else { throw Self.notTyped(adding: true) }
    }
}
