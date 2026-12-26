import AppKit
import ApplicationServices
import AudioToolbox

// An app that comes with macOS, the same on every Mac. Bob may work inside the ones that carry their identifier.
struct SystemApp: Encodable {
    let name: String
    let id: String?

    // A request carries 200 of them at most.
    static let all: [SystemApp] = Array(["/System/Applications", "/System/Applications/Utilities"].flatMap { folder -> [SystemApp] in
        let entries = (try? FileManager.default.contentsOfDirectory(at: URL(fileURLWithPath: folder), includingPropertiesForKeys: nil)) ?? []
        return entries.filter { $0.pathExtension == "app" }.compactMap { url in
            let name = url.deletingPathExtension().lastPathComponent
            guard name.utf16.count <= 160 else { return nil }
            guard let id = Bundle(url: url)?.bundleIdentifier, id.utf16.count <= 150,
                  id.wholeMatch(of: #/[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/#) != nil,
                  (try? Desktop.checkApp(id, url: url)) != nil else { return SystemApp(name: name, id: nil) }
            return SystemApp(name: name, id: id)
        }
    }.prefix(200))
}

extension DesktopApp {
    // The app the person works in, by name. While they type to Bob, that app still owns the menu bar.
    static var front: String? {
        guard let app = NSWorkspace.shared.menuBarOwningApplication, app.processIdentifier != getpid(),
              let name = app.bundleURL?.deletingPathExtension().lastPathComponent, name.utf16.count <= 160 else { return nil }
        return name
    }
}

// What every Mac offers whichever app is open: the window in front, the sound, a page of System Settings, a folder,
// and hiding or quitting an app. None of these sends, deletes or buys, so Bob does them without a question.
extension Desktop {
    // Each place as a part of the usable screen: left edge, top edge, width and height, in fractions of it.
    private static let parts: [String: [CGFloat]] = [
        "fill": [0, 0, 1, 1], "left": [0, 0, 0.5, 1], "right": [0.5, 0, 0.5, 1], "top": [0, 0, 1, 0.5], "bottom": [0, 0.5, 1, 0.5],
        "top-left": [0, 0, 0.5, 0.5], "top-right": [0.5, 0, 0.5, 0.5], "bottom-left": [0, 0.5, 0.5, 0.5], "bottom-right": [0.5, 0.5, 0.5, 0.5],
        "left-third": [0, 0, 1 / 3, 1], "middle-third": [1 / 3, 0, 1 / 3, 1], "right-third": [2 / 3, 0, 1 / 3, 1],
        "left-two-thirds": [0, 0, 2 / 3, 1], "right-two-thirds": [1 / 3, 0, 2 / 3, 1]]

    // Where a window goes within the usable area of its screen. A size change keeps the window's middle where it is.
    static func region(_ place: String, in area: CGRect, current: CGRect) -> CGRect? {
        if let part = parts[place] {
            return CGRect(x: area.minX + part[0] * area.width, y: area.minY + part[1] * area.height,
                          width: part[2] * area.width, height: part[3] * area.height)
        }
        if place == "center" {
            return CGRect(x: area.midX - current.width / 2, y: area.midY - current.height / 2, width: current.width, height: current.height)
        }
        guard let factor: CGFloat = ["larger": 1.25, "smaller": 0.8][place] else { return nil }
        let width = min(area.width, current.width * factor), height = min(area.height, current.height * factor)
        return CGRect(x: min(max(area.minX, current.midX - width / 2), area.maxX - width),
                      y: min(max(area.minY, current.midY - height / 2), area.maxY - height), width: width, height: height)
    }

    // The part of a screen that windows may use, the way Accessibility measures it: from the top left of the main display.
    private static func usableArea(around point: CGPoint) -> CGRect? {
        guard let main = NSScreen.screens.first else { return nil }
        func flipped(_ rect: CGRect) -> CGRect {
            CGRect(x: rect.minX, y: main.frame.maxY - rect.maxY, width: rect.width, height: rect.height)
        }
        let screen = NSScreen.screens.first { flipped($0.frame).contains(point) } ?? main
        return flipped(screen.visibleFrame)
    }

    private static func value(_ item: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(item, name as CFString, &value) == .success ? value : nil
    }

    // The window a request means: the one the person works in, or the one that sits in the Dock.
    private static func window(of app: AXUIElement, minimized: Bool) -> AXUIElement? {
        let windows = value(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
        if minimized { return windows.first { value($0, kAXMinimizedAttribute) as? Bool == true } }
        for name in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] {
            if let window = value(app, name), CFGetTypeID(window) == AXUIElementGetTypeID() {
                return unsafeBitCast(window, to: AXUIElement.self)
            }
        }
        return windows.first
    }

    // The app a step brings forward, by its identifier or name.
    private static func opened(by step: Step?) -> String? {
        switch step?.kind {
        case "open": return step?.target
        case "settings": return "com.apple.systempreferences"
        case "folder": return "com.apple.finder"
        case "browser":
            if let browser = step?.browser { return browser.bundleID }
            return URL(string: "https://example.com").flatMap { NSWorkspace.shared.urlForApplication(toOpen: $0) }
                .flatMap { Bundle(url: $0)?.bundleIdentifier }
        default: return nil
        }
    }

    // The app whose window a step is about: the one the step before it opened, however long that app takes to come
    // forward, and otherwise the app in front.
    private func windowOwner(after previous: Step?) async throws -> NSRunningApplication {
        if let wanted = Self.opened(by: previous) {
            for _ in 0..<30 {
                let running = Self.seen(NSWorkspace.shared.runningApplications.filter { app in
                    guard app.activationPolicy == .regular, let url = app.bundleURL else { return false }
                    return app.bundleIdentifier == wanted || Self.matches(wanted, app: url)
                })
                if let running { return running }
                try await Task.sleep(for: .milliseconds(100))
            }
        }
        guard let front = NSWorkspace.shared.menuBarOwningApplication, front.processIdentifier != getpid() else {
            throw MasterError("No app is in front. Open one first.")
        }
        return front
    }

    // Whether a window or an app goes by what the person calls it: one of their words is in its name.
    nonisolated static func goes(by said: String, _ names: [String]) -> Bool {
        let words = said.split { !$0.isLetter && !$0.isNumber }.map(String.init), long = words.filter { $0.count > 2 }
        return (long.isEmpty ? words : long).contains { names.joined(separator: " ").localizedStandardContains($0) }
    }

    private static func press(_ button: String, of window: AXUIElement) -> Bool {
        guard let item = value(window, button), CFGetTypeID(item) == AXUIElementGetTypeID() else { return false }
        return AXUIElementPerformAction(unsafeBitCast(item, to: AXUIElement.self), kAXPressAction as CFString) == .success
    }

    // An app's windows with the sheets that hang on them, where it can ask the person something.
    private static func boxes(of root: AXUIElement) -> [AXUIElement] {
        let windows = value(root, kAXWindowsAttribute) as? [AXUIElement] ?? []
        return windows + windows.flatMap { value($0, kAXChildrenAttribute) as? [AXUIElement] ?? [] }.filter { value($0, kAXRoleAttribute) as? String == kAXSheetRole }
    }

    // What a box asks, in its own words, with the answers it offers: “Do you want to save the changes? Save, Don't Save, Cancel”.
    private static func question(in box: AXUIElement) -> String? {
        var asked: String?, answers: [String] = [], left = 80
        func read(_ item: AXUIElement, depth: Int) {
            left -= 1
            let role = value(item, kAXRoleAttribute) as? String
            if role == kAXStaticTextRole, asked == nil, let text = value(item, kAXValueAttribute) as? String, text.contains(where: { "?？؟".contains($0) }) { asked = text }
            if role == kAXButtonRole, let title = value(item, kAXTitleAttribute) as? String, !title.isEmpty { answers.append(title) }
            guard depth < 4 else { return }
            for part in value(item, kAXChildrenAttribute) as? [AXUIElement] ?? [] where left > 0 { read(part, depth: depth + 1) }
        }
        read(box, depth: 0)
        return asked.map { ([String($0.prefix(300))] + [answers.prefix(6).joined(separator: ", ")]).filter { !$0.isEmpty }.joined(separator: " ") }
    }

    // What an app asks in one of these boxes, as the person hears it.
    private static func asks(_ app: NSRunningApplication, in boxes: [AXUIElement]) -> AppAsks? {
        let name = app.localizedName ?? "The app"
        return boxes.lazy.compactMap(question).first.map { AppAsks(app: app.bundleIdentifier ?? name, question: "\(name) asks: \($0)") }
    }

    // Waits until what was closed is gone. An app with unsaved work asks the person first. They hear its question, and their next words can be the answer.
    // `over`: where it can be asking already, from an earlier try.
    private static func leaves(_ app: NSRunningApplication, _ root: AXUIElement, over: [AXUIElement], doing: String, by close: () throws -> Void, gone: () -> Bool) async throws {
        if let open = asks(app, in: over.filter { value($0, kAXRoleAttribute) as? String == kAXSheetRole }) { throw open }
        let had = boxes(of: root), name = app.localizedName ?? "The app"
        try close()
        for _ in 0..<15 {
            if gone() { return }
            if let came = asks(app, in: boxes(of: root).filter { box in !had.contains { CFEqual($0, box) } }) { throw came }
            try await Task.sleep(for: .milliseconds(100))
        }
        guard gone() else {
            throw AppAsks(app: app.bundleIdentifier ?? name, question: "\(name) has not \(doing) yet. It may be asking whether to save. What should I answer?")
        }
    }

    private static func shut(_ window: AXUIElement, of app: NSRunningApplication, _ root: AXUIElement) async throws {
        try await leaves(app, root, over: [window] + (value(window, kAXChildrenAttribute) as? [AXUIElement] ?? []), doing: "closed the window", by: {
            guard press(kAXCloseButtonAttribute, of: window) else { throw MasterError("Could not close the \(app.localizedName ?? "app") window.") }
        }, gone: { !boxes(of: root).contains { CFEqual($0, window) } })
    }

    func moveWindow(_ step: Step, after previous: Step?, approve: @MainActor (Step) async -> Bool) async throws -> String {
        let place = step.value ?? ""
        guard AXIsProcessTrusted() else {
            throw MasterError("Enable Bob Master in System Settings → Privacy & Security → Accessibility to move windows.")
        }
        let app = try await windowOwner(after: previous)
        pageAccess.withdraw(app.processIdentifier)
        let name = app.localizedName ?? "the app"
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.5)
        // What was just opened shows a moment later: in Finder the window of the folder, and an app's first window,
        // which a large app takes several seconds to show.
        let folder = previous?.kind == "folder" ? Self.folder(previous?.target ?? "").map { FileManager.default.displayName(atPath: $0.path) } : nil
        func ready(_ window: AXUIElement?) -> Bool {
            guard let window else { return false }
            return folder == nil || Self.value(window, kAXTitleAttribute) as? String == folder
        }
        let patience: TimeInterval = folder != nil ? 2 : Self.opened(by: previous) != nil ? 10 : 0
        let deadline = Date().addingTimeInterval(patience)
        var found = Self.window(of: root, minimized: place == "restore")
        while place != "restore", !ready(found), Date() < deadline {
            try await Task.sleep(for: .milliseconds(100))
            found = Self.window(of: root, minimized: false)
        }
        guard let window = found else {
            throw MasterError(place == "restore" ? "\(name) has no minimized window." : "\(name) has no window open.")
        }
        // "Close chest" was misheard, or is about something else than what is in front.
        if let said = step.title, !Self.goes(by: said, [name, app.bundleURL?.deletingPathExtension().lastPathComponent ?? "", Self.value(window, kAXTitleAttribute) as? String ?? ""]) {
            throw MasterError("The window in front is not “\(said)”, so it stays. Which one do you mean?")
        }
        // An app that draws the window on its way into the Dock answers too late, and has done it all the same.
        func turn(_ attribute: String, _ on: Bool) async throws -> Bool {
            if AXUIElementSetAttributeValue(window, attribute as CFString, on as CFBoolean) == .success { return true }
            for _ in 0..<15 {
                if Self.value(window, attribute) as? Bool == on { return true }
                try await Task.sleep(for: .milliseconds(100))
            }
            return false
        }
        switch place {
        case "minimize", "restore":
            guard try await turn(kAXMinimizedAttribute, place == "minimize") || place == "minimize" && Self.press(kAXMinimizeButtonAttribute, of: window) else {
                throw MasterError("\(name) did not accept that for its window.")
            }
            return place == "minimize" ? "Minimized the \(name) window." : "Brought the \(name) window back."
        case "fullscreen", "exit-fullscreen":
            guard try await turn("AXFullScreen", place == "fullscreen") else { throw MasterError("\(name) has no full screen mode for this window.") }
            return place == "fullscreen" ? "\(name) is in full screen." : "\(name) left full screen."
        case "close":
            // A page the person calls by its name is one tab of the browser's window.
            if let said = step.title, let id = app.bundleIdentifier, Step.Browser.supports(id), !Self.goes(by: said, [name]) {
                return try await chooseMenu(Step(kind: "menu", target: id, control: "File → Close Tab", value: "cmd+w", ifMissing: nil), approve: approve)
            }
            try await Self.shut(window, of: app, root)
            return "Closed the \(name) window."
        default:
            return try arrange(window, place, name: name)
        }
    }

    private func arrange(_ window: AXUIElement, _ place: String, name: String) throws -> String {
        guard try attribute(window, "AXFullScreen") as? Bool != true else {
            throw MasterError("\(name) is in full screen. Ask to leave full screen first.")
        }
        let current = try bounds(window)
        guard let area = Self.usableArea(around: CGPoint(x: current.midX, y: current.midY)),
              let wanted = Self.region(place, in: area, current: current) else { throw MasterError("Unknown place for a window.") }
        // A window of a fixed size, such as Calculator's, only moves.
        var resizable = DarwinBoolean(false)
        AXUIElementIsAttributeSettable(window, kAXSizeAttribute as CFString, &resizable)
        let sizing = ["larger", "smaller"].contains(place)
        guard resizable.boolValue || !sizing else { throw MasterError("The \(name) window has a fixed size.") }
        var origin = wanted.origin, size = wanted.size
        guard let point = AXValueCreate(.cgPoint, &origin), let extent = AXValueCreate(.cgSize, &size) else {
            throw MasterError("Could not place the \(name) window.")
        }
        // An app can limit the size by the old position, so both are set twice.
        var placed = false
        for _ in 0..<2 {
            placed = AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, point) == .success
            if resizable.boolValue { placed = AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, extent) == .success && placed }
        }
        guard placed else { throw MasterError("\(name) did not let its window move.") }
        if sizing { return "Made the \(name) window \(place)." }
        return resizable.boolValue ? "Moved the \(name) window." : "Moved the \(name) window. Its size is fixed."
    }

    func openSettings(_ step: Step) throws -> String {
        // A saved workflow can hold anything, so the page's identifier is checked again here.
        guard step.target.wholeMatch(of: #/com\.apple\.[A-Za-z0-9.-]{1,120}(\?[A-Za-z_]{1,40})?/#) != nil,
              let page = URL(string: "x-apple.systempreferences:" + step.target) else { throw MasterError("Could not open that page of System Settings.") }
        let place = step.target.split(separator: "?")
        MacSettings.asked = (String(place[0]), place.count > 1, Date(), settingsTitle())
        guard NSWorkspace.shared.open(page) else { throw MasterError("Could not open that page of System Settings.") }
        return "Opened \(step.value ?? "the page") in System Settings."
    }

    // The folders Bob opens by name. No other path reaches Finder.
    private static func folder(_ name: String) -> URL? {
        let places: [String: FileManager.SearchPathDirectory] = [
            "Downloads": .downloadsDirectory, "Documents": .documentDirectory, "Desktop": .desktopDirectory,
            "Pictures": .picturesDirectory, "Movies": .moviesDirectory, "Music": .musicDirectory]
        let files = FileManager.default
        if name == "Home" { return files.homeDirectoryForCurrentUser }
        if name == "Applications" { return URL(fileURLWithPath: "/Applications") }
        return places[name].flatMap { files.urls(for: $0, in: .userDomainMask).first }
    }

    // The path of a folder in the person's home by the name they said, from the Mac's own search index: nothing is read
    // from the disk, so no permission is needed. A name said in words may be written with dashes or as one word. Of
    // several folders it is the one nearest to the home folder. A name that hundreds have says too little.
    nonisolated static func folder(named name: String) -> String? {
        func plain(_ text: String) -> String {
            text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).filter { $0.isLetter || $0.isNumber }
        }
        let asSaid = name.replacingOccurrences(of: #"[\\"*]"#, with: #"\\$0"#, options: .regularExpression)
        let asOneWord = name.split { !$0.isLetter && !$0.isNumber }.joined(separator: "*")
        let names = [asSaid, asOneWord].map { "kMDItemFSName == \"\($0)\"cd" }.joined(separator: " || "), most = 200
        guard !asOneWord.isEmpty,
              let query = MDQueryCreate(nil, "kMDItemContentType == \"public.folder\" && (\(names))" as CFString, nil, nil) else { return nil }
        MDQuerySetSearchScope(query, [kMDQueryScopeHome] as CFArray, 0)
        MDQuerySetMaxCount(query, most)
        guard MDQueryExecute(query, CFOptionFlags(kMDQuerySynchronous.rawValue)), MDQueryGetResultCount(query) < most else { return nil }
        let items = (0..<MDQueryGetResultCount(query)).map { unsafeBitCast(MDQueryGetResultAtIndex(query, $0), to: MDItem.self) }
        let places = MDItemsCopyAttributes(items as CFArray, [kMDItemPath] as CFArray) as? [[String: Any]] ?? []
        // Asked for many at once, the index answers with the paths of the volume the home folder lies on.
        return places.compactMap { ($0[kMDItemPath as String] as? String)?.replacingOccurrences(of: "/System/Volumes/Data/", with: "/", options: .anchored) }
            .filter { plain(($0 as NSString).lastPathComponent) == plain(name) }
            .min { ($0.split(separator: "/").count, $0) < ($1.split(separator: "/").count, $1) }
    }

    // macOS guards these three. Asked by Bob to open one, it asks the person whether Bob may read what is in it, and Bob
    // stands still until they answer. Finder needs no permission for them, so it opens them by its own command.
    private static let guarded = ["Downloads": "opt+cmd+l", "Documents": "shift+cmd+o", "Desktop": "shift+cmd+d"]

    func openFolder(_ name: String, approve: @MainActor (Step) async -> Bool) async throws -> String {
        guard let folder = Self.folder(name) else { throw MasterError("Could not open the folder \(name).") }
        guard let keys = Self.guarded[name] else {
            guard NSWorkspace.shared.open(folder) else { throw MasterError("Could not open the folder \(name).") }
            return "Opened \(name) in Finder."
        }
        let finder = "com.apple.finder", title = FileManager.default.displayName(atPath: folder.path)
        let open = Self.running(finder).map { app in
            (Self.value(AXUIElementCreateApplication(app.processIdentifier), kAXWindowsAttribute) as? [AXUIElement] ?? []).filter {
                Self.value($0, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole && Self.value($0, kAXMinimizedAttribute) as? Bool != true
            }
        } ?? []
        if let shown = open.first(where: { Self.value($0, kAXTitleAttribute) as? String == title }) {
            _ = try await front(finder)
            guard AXUIElementPerformAction(shown, kAXRaiseAction as CFString) == .success else { throw MasterError("Finder did not bring \(name) forward.") }
            return "Switched to \(name) in Finder."
        }
        // The windows the person has open keep what they show.
        for (command, keys) in [("File → New Finder Window", "cmd+n"), ("Go → " + name, keys)].suffix(open.isEmpty ? 1 : 2) {
            _ = try await chooseMenu(Step(kind: "menu", target: finder, control: command, value: keys, ifMissing: nil), approve: approve)
        }
        return "Opened \(name) in Finder."
    }

    // How many days, weeks or months a calendar has to turn from today, and back as a negative number.
    nonisolated static func turns(from today: Date, to day: Date, by view: String, in calendar: Calendar = .current) -> Int {
        let unit: Calendar.Component = view == "month" ? .month : view == "week" ? .weekOfYear : .day
        let starts = [today, day].map { calendar.dateInterval(of: unit, for: $0)?.start ?? $0 }
        return calendar.dateComponents([unit], from: starts[0], to: starts[1]).value(for: unit) ?? 0
    }

    // Turns an app's calendar to a day, a week or a month: its view, today, and from there as often as it takes. A day more
    // than a month away is shown in its week, which is a seventh of the way. A calendar whose commands are not there or
    // not switched on can still be turned in its window.
    func showCalendar(_ step: Step, approve: @MainActor (Step) async -> Bool) async throws -> String {
        guard let commands = step.calendar, let asked = step.view, let value = step.value else { throw MasterError("Say which day to show.") }
        let day = try Date(value, strategy: Date.ISO8601FormatStyle(timeZone: .current).year().month().day()), today = Date()
        let view = asked == "day" && abs(Self.turns(from: today, to: day, by: "day")) > 31 ? "week" : asked
        let turns = Self.turns(from: today, to: day, by: view)
        let way = [commands.show ?? [], view == "month" ? commands.month : view == "week" ? commands.week : commands.day, commands.today]
            + Array(repeating: turns < 0 ? commands.previous : commands.next, count: abs(turns))
        for paths in way where !paths.isEmpty {
            var command = Step(kind: "menu", target: step.target, control: paths[0], value: nil, ifMissing: nil)
            command.options = Array(paths.dropFirst())
            // An app that has only just brought up its calendar switches the commands on when it is there.
            do { _ = try await chooseMenu(command, patience: 40, approve: approve) }
            catch let error as MasterError { throw FlowUnavailable(why: error.message) }
        }
        let shown: Date.FormatStyle = .dateTime.locale(Locale(identifier: "en_US")).month(.wide)
        let name = view == "month" ? day.formatted(shown.year()) : view == "week" ? "the week of " + day.formatted(shown.day()) : day.formatted(shown.weekday(.wide).day())
        return "Showing \(name) in \(Self.running(step.target)?.localizedName ?? step.target)."
    }

    // Quitting asks the app to quit, as its own menu does: an app with unsaved work still asks the person about it.
    func leave(_ step: Step) async throws -> String {
        let name = step.target, quit = step.kind == "quit"
        let running = Self.seen(NSWorkspace.shared.runningApplications.filter { app in
            guard app.activationPolicy == .regular, let url = app.bundleURL else { return false }
            return app.bundleIdentifier == name || Self.matches(name, app: url)
        })
        guard let app = running else { return "\(name) is not open." }
        guard app.processIdentifier != getpid() else { throw MasterError("Bob does not \(step.kind) \(name).") }
        let finder = app.bundleIdentifier == "com.apple.finder"
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.5)
        // "Close Safari" is about the window in front when there are more. With its last one the app goes.
        if step.value == "window" {
            guard AXIsProcessTrusted() else {
                throw MasterError("Enable Bob Master in System Settings → Privacy & Security → Accessibility to close windows.")
            }
            let windows = (Self.value(root, kAXWindowsAttribute) as? [AXUIElement] ?? []).filter { Self.value($0, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole }
            if windows.count > 1 || finder {
                guard let window = Self.window(of: root, minimized: false) else { throw MasterError("\(name) has no window to close.") }
                try await Self.shut(window, of: app, root)
                return windows.count > 1 ? "Closed one \(name) window. \(windows.count - 1) more \(windows.count == 2 ? "is" : "are") open." : "Closed the \(name) window."
            }
        }
        guard !finder else { throw MasterError("Bob does not \(step.kind) \(name).") }
        // macOS can report a refusal for a request the app carries out, so Bob looks at the app itself.
        if quit {
            try await Self.leaves(app, root, over: Self.boxes(of: root), doing: "quit", by: { app.terminate() }, gone: { app.isTerminated })
            return "Quit \(name)."
        }
        app.hide()
        for _ in 0..<15 where !app.isHidden { try await Task.sleep(for: .milliseconds(100)) }
        guard app.isHidden else { throw MasterError("\(name) did not hide.") }
        return "Hid \(name)."
    }

    private static func soundProperty(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioDevicePropertyScopeOutput, mElement: kAudioObjectPropertyElementMain)
    }

    // The sound output the Mac plays through now.
    private static func soundOutput() throws -> AudioDeviceID {
        var device = AudioDeviceID(kAudioObjectUnknown), size = UInt32(MemoryLayout<AudioDeviceID>.size)
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice,
                                                 mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr,
              device != kAudioObjectUnknown else { throw MasterError("This Mac has no sound output.") }
        return device
    }

    // Whether another app is playing sound right now. nil on a Mac that does not tell (before macOS 14).
    private static func soundPlaying() -> Bool? {
        let system = AudioObjectID(kAudioObjectSystemObject)
        var list = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList,
                                              mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &list, 0, nil, &size) == noErr else { return nil }
        var processes = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard processes.isEmpty || AudioObjectGetPropertyData(system, &list, 0, nil, &size, &processes) == noErr else { return nil }
        func number(_ process: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
            var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
                                                     mElement: kAudioObjectPropertyElementMain)
            var value: UInt32 = 0, size = UInt32(MemoryLayout<UInt32>.size)
            return AudioObjectGetPropertyData(process, &address, 0, nil, &size, &value) == noErr ? value : nil
        }
        return processes.contains { process in
            number(process, kAudioProcessPropertyIsRunningOutput) == 1
                && number(process, kAudioProcessPropertyPID).map { pid_t(bitPattern: $0) } != getpid()
        }
    }

    // The keys of the keyboard that play, pause and skip, by their numbers there. The app that plays takes them.
    private static let mediaKeys: [String: Int] = ["play": 16, "pause": 16, "toggle": 16, "next": 17, "previous": 18]

    // One key both plays and pauses. Bob presses it for "pause" only while an app is making sound and for "play" only
    // while none is, so a request to stop the music never starts it. Bob cannot see what the key did, so it says
    // what it pressed.
    static func mediaPress(_ value: String, playing: Bool?) -> (key: Int?, says: String)? {
        guard let key = mediaKeys[value] else { return nil }
        switch value {
        case "pause": return playing == false ? (nil, "Nothing is playing.") : (key, "Pressed pause.")
        case "play": return playing == true ? (nil, "Sound is already playing.") : (key, "Pressed play.")
        case "toggle": return (key, "Pressed play/pause.")
        default: return (key, "Pressed the \(value)-track key.")
        }
    }

    static func pressMedia(_ value: String) throws -> String {
        guard AXIsProcessTrusted() else { throw MasterError("Grant Bob Master Accessibility access in System Settings.") }
        guard let press = mediaPress(value, playing: soundPlaying()) else { throw MasterError("Unknown playback action.") }
        guard let key = press.key else { return press.says }
        for state in [0xA, 0xB] {
            // The event a keyboard's media key makes: the key in the high half, pressed or released above the low byte.
            guard let event = NSEvent.otherEvent(with: .systemDefined, location: .zero, modifierFlags: .init(rawValue: UInt(state << 8)),
                                                 timestamp: 0, windowNumber: 0, context: nil, subtype: 8,
                                                 data1: key << 16 | state << 8, data2: -1)?.cgEvent else {
                throw MasterError("Could not create the key press.")
            }
            event.post(tap: .cghidEventTap)
        }
        return press.says
    }

    private static func setMuted(_ device: AudioDeviceID, _ muted: Bool) -> Bool {
        var address = soundProperty(kAudioDevicePropertyMute), value: UInt32 = muted ? 1 : 0
        return AudioObjectSetPropertyData(device, &address, 0, nil, UInt32(MemoryLayout<UInt32>.size), &value) == noErr
    }

    // "up" and "down" move the level by about two presses of the volume key. A number is a percentage.
    func volume(_ value: String) throws -> String {
        let device = try Self.soundOutput()
        if value == "mute" || value == "unmute" {
            guard Self.setMuted(device, value == "mute") else { throw MasterError("This sound output has no mute switch.") }
            return value == "mute" ? "Muted the sound." : "Turned the sound back on."
        }
        var address = Self.soundProperty(kAudioHardwareServiceDeviceProperty_VirtualMainVolume)
        var current = Float32(0), size = UInt32(MemoryLayout<Float32>.size)
        guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &current) == noErr else {
            throw MasterError("This sound output has no volume control. Use its own buttons.")
        }
        let change: Float32? = value == "up" ? 0.12 : value == "down" ? -0.12 : nil
        // A level is a whole percentage. Anything else is no level, however it got here.
        let percent = Int(value).flatMap { (0...100).contains($0) ? Float32($0) / 100 : nil }
        guard let wanted = change.map({ current + $0 }) ?? percent else { throw MasterError("Unknown volume level.") }
        var level = min(1, max(0, wanted))
        guard AudioObjectSetPropertyData(device, &address, 0, nil, size, &level) == noErr else {
            throw MasterError("The volume did not change.")
        }
        // Asking for sound turns it back on. An output without a mute switch is never muted.
        var mute = Self.soundProperty(kAudioDevicePropertyMute)
        if value != "down", level > 0, AudioObjectHasProperty(device, &mute) { _ = Self.setMuted(device, false) }
        return "Volume \(Int((level * 100).rounded()))%."
    }
}
