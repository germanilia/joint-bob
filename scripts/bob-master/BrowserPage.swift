import UniformTypeIdentifiers
import AppKit
import ApplicationServices

struct PageExcerpt {
    struct Link {
        var title: String
        let url: URL
        var views: String?
        var uploaded: String?
        var ageSeconds: Int?
        var viewCount: Double? {
            guard let views else { return nil }
            let units: [Character: Double] = ["K": 1e3, "M": 1e6, "B": 1e9]
            let value = views.replacingOccurrences(of: ",", with: "")
            if let suffix = value.last, let unit = units[suffix] {
                return Double(value.dropLast()).map { $0 * unit }
            }
            return Double(value)
        }
        // The link as text for an email, a note or a document: its title, its address, and what the page said of its
        // views and its age, where Bob read them.
        var block: String {
            let facts = [views.map { $0 + " views" }, uploaded].compactMap { $0 }.joined(separator: " · ")
            return title + "\n" + url.absoluteString + (facts.isEmpty ? "" : "\n" + facts)
        }
    }
    private var pendingVideo: Int?
    // The link read last, until the text that follows it has been seen.
    private var named: Int?
    private let resultHost: String?
    private let collectViews: Bool
    private var videoIndices: [String: Int] = [:]
    private let collectDates: Bool
    // For a later step in another place: as much text as Bob can hold, and no links.
    private let textOnly: Bool
    private var known = Set<String>(), size = 0
    var full: Bool { textOnly ? size >= Desktop.mostHeld : links.count >= 120 }
    init(resultHost: String? = nil, collectViews: Bool = false, collectDates: Bool = false, textOnly: Bool = false) {
        self.textOnly = textOnly
        self.collectDates = collectDates
        self.resultHost = resultHost
        self.collectViews = collectViews
    }

    // Prepared once: these are asked of every text of a page.
    private static let viewed = #/(?i)([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?[KMB]?)\s+views?\b/#, counted = #/(?i)([0-9]+(?:\.[0-9]+)?[KMB])/#
    private static let aged = #/(?i)(?:[0-9.,KMB]+(?: views?)?\s*[·•]\s*)?(?:streamed |premiered )?(([0-9]{1,5})\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mo|years?|yrs?|y)\s+ago)/#
    private static let lasting = #/[0-9]+ (?:hours?|minutes?|seconds?)(?:,? [0-9]+ (?:hours?|minutes?|seconds?))*/#

    // Count metadata is separate from the title, which can itself claim any number of views.
    private static func views(in text: String) -> String? {
        if let count = text.prefixMatch(of: viewed)?.1 { return count.uppercased() }
        // Some layouts list the count alone and in small letters: "1.1m", "15k".
        return text.wholeMatch(of: counted).map { $0.1.uppercased() }
    }

    // Only age metadata, never claims in a linked title. Equal ages retain the page order.
    private static func uploadAge(_ text: String) -> (String, Int)? {
        guard let match = text.wholeMatch(of: aged), let amount = Int(match.2) else { return nil }
        let unit = match.3.lowercased()
        let scale: Int
        switch unit.first {
        case "s": scale = 1
        case "m": scale = unit.hasPrefix("mo") ? 2_592_000 : 60
        case "h": scale = 3600
        case "d": scale = 86_400
        case "w": scale = 604_800
        case "y": scale = 31_536_000
        default: return nil
        }
        return (String(match.1), amount * scale)
    }

    func needsMoreVideos(_ limit: Int?) -> Bool {
        guard let limit, resultHost == "www.youtube.com" else { return false }
        let usable = links.filter {
            videoID($0.url) != nil && (!collectViews || $0.viewCount != nil) && (!collectDates || $0.ageSeconds != nil)
        }
        return usable.count < limit
    }

    func newestFirst() -> PageExcerpt {
        var result = self
        result.pendingVideo = nil
        result.links = links.filter { $0.ageSeconds != nil }.sorted { $0.ageSeconds! < $1.ageSeconds! }
        return result
    }

    private func videoID(_ url: URL) -> String? {
        if url.path == "/watch" {
            return URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "v" }?.value
        }
        return url.path.hasPrefix("/shorts/") ? url.lastPathComponent : nil
    }

    func withViews(ranked: Bool) -> PageExcerpt {
        var result = self
        result.pendingVideo = nil
        result.links = links.filter { $0.viewCount != nil }
        if ranked { result.links.sort { $0.viewCount! > $1.viewCount! } }
        return result
    }

    // The links for a step that wants view counts: those the page gave a count for. Where it still shows too few on the
    // last look, a ranking has those alone, and a list takes the links without a count too. Bob says what is missing.
    func counted(ranked: Bool, atLeast limit: Int, lastLook: Bool) throws -> PageExcerpt {
        let counted = withViews(ranked: ranked)
        guard counted.links.count < limit && lastLook else { return counted }
        guard ranked else { return self }
        guard !counted.links.isEmpty else { throw MasterError("The page shows no view count Bob could read, so it cannot rank the results.") }
        return counted
    }

    var lines: [String] = []
    var links: [Link] = []

    // A link to a video is named with its length after the title: "… 28 minutes", "… 1 hour, 2 minutes".
    private static func spokenLength(_ text: Substring) -> Bool {
        text.wholeMatch(of: lasting) != nil
    }

    // The address of a video without what a results page adds to it for its own bookkeeping.
    private static func videoAddress(_ url: URL, id: String) -> URL {
        url.path == "/watch" ? URL(string: "https://www.youtube.com/watch?v=" + id) ?? url : url
    }

    // Takes text of the page along, each line of it once: a product goes by its name on its picture, above its price and
    // once more for screen readers. A short line, such as a price, says something else each time.
    mutating func take(_ text: String) {
        // A picture stands in the text as a character of its own.
        for part in text.components(separatedBy: .newlines.union(["\u{FFFC}"])) where !full {
            let line = String(decoding: part.trimmingCharacters(in: .whitespaces).utf16.prefix(2000), as: UTF16.self)
            guard !line.isEmpty, line != lines.last, !AppControl.sensitive([line]), line.utf16.count < 20 || known.insert(line).inserted else { continue }
            lines.append(line)
            size += line.utf16.count + 1
        }
    }

    mutating func append(_ text: String, address: String?) {
        if lines.count < 120 && text != lines.last { lines.append(text) }
        if address == nil, let index = named {
            named = nil
            // The page's own text for the link it follows is that link's title, and never a count or an age.
            if links[index].title == text { return }
            if links[index].title.hasPrefix(text + " "), Self.spokenLength(links[index].title.dropFirst(text.count + 1)) {
                links[index].title = text
                return
            }
        }
        if address == nil, let index = pendingVideo {
            if collectViews, links[index].views == nil { links[index].views = Self.views(in: text) }
            if collectDates, links[index].uploaded == nil, let (label, seconds) = Self.uploadAge(text) {
                links[index].uploaded = label
                links[index].ageSeconds = seconds
            }
            if (!collectViews || links[index].views != nil) && (!collectDates || links[index].uploaded != nil) {
                pendingVideo = nil
            }
        }
        guard links.count < 120, let address, address.utf8.count <= 4096, let url = URL(string: address),
              ["https", "http"].contains(url.scheme), url.host != nil, url.user == nil, url.password == nil else { return }
        if let resultHost, url.host != resultHost || url.path.hasPrefix("/@") { return }
        pendingVideo = nil
        named = nil
        var duplicate = links.firstIndex { $0.url == url }, kept = url
        if resultHost == "www.youtube.com" {
            guard let id = videoID(url), !id.isEmpty else { return }
            // A link into the middle of a video, a "key moment", names that moment and not the video.
            if URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains(where: { $0.name == "t" }) == true { return }
            duplicate = videoIndices[id]
            if duplicate == nil { videoIndices[id] = links.count }
            kept = Self.videoAddress(url, id: id)
        }
        // A badge or thumbnail often precedes the title for the same destination.
        if let index = duplicate {
            if text.count > links[index].title.count {
                links[index].title = text
                named = index
            }
            if (collectViews && links[index].views == nil) || (collectDates && links[index].uploaded == nil) { pendingVideo = index }
            return
        }
        if collectViews || collectDates { pendingVideo = links.count }
        named = links.count
        links.append(Link(title: text, url: kept))
    }

    func selected(_ indices: [Int]?, limit: Int? = nil) throws -> [Link] {
        let requested = Set(indices ?? [])
        guard requested.allSatisfy(links.indices.contains) else { throw MasterError("Could not verify the selected links.") }
        let matches = links.indices.filter(requested.contains).map { links[$0] }
        return Array(matches.prefix(limit ?? matches.count))
    }

    // The links that fit, `count` of them at most: fewer where the page shows fewer.
    @MainActor func selectLinks(goal: String, count: Int?, search: URL? = nil, key: String, bridge: MasterBridge) async throws -> [Link] {
        guard !links.isEmpty else { throw MasterError("No links on this page yet.", recoverable: true) }
        // The page supplies the order, not a guarantee that each result is relevant. A follow-up
        // like "put the first ten in the draft" need not name the original topic again.
        let topic = search.flatMap(Desktop.searchQuery)
        let request: String
        if let topic, !topic.isEmpty {
            request = "Find individual search results matching the subject: " + topic
        } else if (search != nil || collectViews || collectDates) && resultHost == "www.youtube.com" {
            return Array(links.prefix(count ?? 50))
        } else {
            request = goal
        }
        let response = try await bridge.request(.init(op: "selectLinks", text: request, plannerKey: key,
                                                      linkTitles: links.map(\.title), limit: count))
        let chosen = try selected(response.linkIndices, limit: count)
        // What a search on the website gave stands where none of the titles names its subject.
        if chosen.isEmpty && resultHost == "www.youtube.com", let topic, !topic.isEmpty {
            return Array(links.prefix(count ?? 50))
        }
        return chosen
    }

    static func field(_ text: String) -> String {
        let clean = text.components(separatedBy: .controlCharacters).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        let prefix = clean.first.map { "=+-@".contains($0) } == true ? "'" : ""
        return "\"" + prefix + clean.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }

    static func writeTable(_ links: [Link], in directory: URL) throws -> URL {
        let counted = links.contains { $0.views != nil }, dated = links.contains { $0.uploaded != nil }
        let rows = links.map { link in
            let extra = (counted ? "," + field(link.views ?? "") : "") + (dated ? "," + field(link.uploaded ?? "") : "")
            return field(link.title) + "," + field(link.url.absoluteString) + extra
        }
        return try write(["Title,URL" + (counted ? ",Views" : "") + (dated ? ",Uploaded" : "")] + rows, named: "Bob Links", in: directory)
    }

    static func writeTable(_ lines: [[String]], in directory: URL) throws -> URL {
        try write(lines.map { $0.map(field).joined(separator: ",") }, named: "Bob Table", in: directory)
    }

    private static func write(_ lines: [String], named name: String, in directory: URL) throws -> URL {
        let file = directory.appendingPathComponent("\(name) \(UUID().uuidString.prefix(8)).csv")
        try Data(("\u{feff}" + lines.joined(separator: "\r\n") + "\r\n").utf8).write(to: file, options: .withoutOverwriting)
        return file
    }
}

extension Desktop {
    private func pageAddress(_ area: AXUIElement) throws -> String? {
        let address = try attribute(area, kAXURLAttribute)
        return (address as? URL)?.absoluteString ?? address as? String
    }

    // Read one top-level document in tree order. Never inspect frames, field values or browser chrome.
    func pageText(_ app: AXUIElement, destination: URL, includeViews: Bool = false, collectDates: Bool = false, textOnly: Bool = false,
                  loadUpTo: Int? = nil) async throws -> PageExcerpt? {
        try await observeAfterSignIn {
            try await readDocument(app, destination: destination, includeViews: includeViews, collectDates: collectDates, textOnly: textOnly, loadUpTo: loadUpTo)
        }
    }

    // The whole text of a page in one question, the way a screen reader asks for it. Safari answers within a few
    // milliseconds, where reading part by part takes up to a second, and keeps the lines apart. The other browsers run
    // them together, a price into the number beside it, so there Bob reads part by part.
    private func wholeText(of document: AXUIElement, in app: AXUIElement) throws -> String? {
        func asked(_ name: String, _ value: CFTypeRef) -> CFTypeRef? {
            var answer: CFTypeRef?
            return AXUIElementCopyParameterizedAttributeValue(document, name as CFString, value, &answer) == .success ? answer : nil
        }
        guard try NSRunningApplication(processIdentifier: processID(app))?.bundleIdentifier == Step.Browser.safari.bundleID,
              let start = try attribute(document, "AXStartTextMarker"), let end = try attribute(document, "AXEndTextMarker"),
              let range = asked("AXTextMarkerRangeForUnorderedTextMarkers", [start, end] as CFArray) else { return nil }
        return asked("AXStringForTextMarkerRange", range) as? String
    }

    private func readDocument(_ app: AXUIElement, destination: URL, includeViews: Bool, collectDates: Bool, textOnly: Bool, loadUpTo: Int?) async throws -> PageExcerpt? {
        guard let focused = try attribute(app, kAXFocusedWindowAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let window = unsafeBitCast(focused, to: AXUIElement.self)
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        var stack = [window], document: AXUIElement?
        // Site searches return items on that site. General web searches can link anywhere.
        let host = Self.searchSite(destination) == "YouTube" ? destination.host : nil
        var excerpt = PageExcerpt(resultHost: host, collectViews: includeViews, collectDates: collectDates, textOnly: textOnly)
        var lastVideo: AXUIElement?
        var requested = false
        for index in 0..<2400 {
            try Task.checkCancellation()
            guard let node = stack.popLast(), !excerpt.full, ContinuousClock.now < deadline else { break }
            if index.isMultiple(of: 12) { await Task.yield() }
            guard let part = try part(node, Part.ofPage), let role = try attribute(part, kAXRoleAttribute) as? String,
                  try attribute(part, "AXHidden") as? Bool != true else { continue }
            if role == "AXWebArea" {
                if document != nil { continue }
                // On redirect, inspect roles for a password prompt only. Never read other page text. A page that is still
                // loading here is one Bob has waited for long enough.
                requested = try pageAddress(node) == destination.absoluteString
                document = node
                stack.removeAll()
                if requested, textOnly, let text = try wholeText(of: node, in: app) {
                    excerpt.take(text)
                    break
                }
            }
            if role == "AXSecureTextField" { throw PasswordRequired(field: node) }
            if ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role) {
                if try attribute(part, kAXSubroleAttribute) as? String == "AXSecureTextField" { throw PasswordRequired(field: node) }
                continue
            }
            if requested && ["AXStaticText", "AXHeading", "AXLink"].contains(role) {
                let value = role == "AXStaticText" ? try attribute(part, kAXValueAttribute) as? String : nil
                let label = try value ?? attribute(part, kAXTitleAttribute) as? String ?? attribute(part, kAXDescriptionAttribute) as? String
                if textOnly {
                    excerpt.take(label ?? "")
                } else if let text = label?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
                   text.utf16.count <= 500, !AppControl.sensitive([text]) {
                    let address = role == "AXLink" ? try pageAddress(node) : nil
                    if includeViews || collectDates, let address, let url = URL(string: address), host != nil,
                       url.path != "/watch" && !url.path.hasPrefix("/shorts/") { continue }
                    excerpt.append(text, address: address)
                    if let host, let address, let url = URL(string: address), url.host == host,
                       url.path == "/watch" || url.path.hasPrefix("/shorts/") { lastVideo = node }
                }
            }
            if let children = try attribute(part, kAXChildrenAttribute) as? [AXUIElement] {
                stack.append(contentsOf: children.prefix(2400 - stack.count).reversed())
            }
        }
        guard requested, let document, !excerpt.lines.isEmpty, let current = try attribute(app, kAXFocusedWindowAttribute),
              CFEqual(current, window), try pageAddress(document) == destination.absoluteString else { return nil }
        // Some result pages load only four videos at a time. Scroll within
        // the verified document and let the next bounded read verify it again.
        if let lastVideo, excerpt.needsMoreVideos(loadUpTo) {
            guard try await !checkpoint(), let focused = try attribute(app, kAXFocusedWindowAttribute),
                  CFEqual(focused, window), try pageAddress(document) == destination.absoluteString else { return nil }
            var status = AXUIElementPerformAction(lastVideo, "AXScrollToVisible" as CFString)
            if status == .actionUnsupported {
                status = AXUIElementPerformAction(document, "AXScrollDownByPage" as CFString)
            }
            guard status == .success || status == .invalidUIElement else {
                throw MasterError("Could not scroll the results. Load more videos and try again.")
            }
        }
        return excerpt
    }

    func readPage(_ step: Step, exporting: Bool = false, config: MasterConfig?, bridge: MasterBridge,
                  approve: @MainActor (Step) async -> Bool) async throws -> (String, [PageExcerpt.Link]) {
        guard let goal = step.goal, let url = URL(string: step.target), let host = url.host,
              let handler = NSWorkspace.shared.urlForApplication(toOpen: url),
              let id = step.browser?.bundleID ?? Bundle(url: handler)?.bundleIdentifier else {
            throw MasterError("Could not identify the requested browser.")
        }
        guard let planner = config?.planner, let key = config?.plannerKey else {
            throw MasterError("Choose a planning model in Settings → Bob Master to read page text.")
        }
        guard AXIsProcessTrusted() else { throw MasterError("Grant Bob Master Accessibility access to read page text.") }
        let models = [planner, exporting ? config?.verifier : nil].compactMap { $0 }.joined(separator: " + ")
        let consent = Step(kind: "readPage", target: host, control: models, value: step.target, ifMissing: nil, goal: key)
        guard await approve(consent) else { throw CancellationError() }
        guard let browser = Self.running(id) else { throw MasterError("The browser with that page is not open. Open the page first.") }
        let app = AXUIElementCreateApplication(browser.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.15)
        try await pageArrives(in: browser)
        try await observeAfterSignIn {
            if let window = try frontTab(of: browser)?.window, let area = try pageArea(in: window) { try await pageLoads(area) }
        }
        let delays = [0, 200, 450, 800, 1200]
        // How many links the page has to show before Bob chooses among them.
        var wanted = step.limit
        for delay in delays {
            try await Task.sleep(for: .milliseconds(delay))
            if var excerpt = try await pageText(app, destination: url, includeViews: step.includeViews == true,
                                                collectDates: step.rankByDate == true,
                                                loadUpTo: exporting && delay != delays.last ? wanted : nil) {
                if step.rankByDate == true {
                    excerpt = excerpt.newestFirst()
                    if excerpt.links.isEmpty && delay == delays.last {
                        throw MasterError("The page shows no upload age Bob could read, so it cannot sort the results by date.")
                    }
                }
                if step.includeViews == true {
                    excerpt = try excerpt.counted(ranked: step.rankByViews == true, atLeast: step.limit ?? 1, lastLook: delay == delays.last)
                }
                if exporting {
                    if excerpt.links.count < (wanted ?? 1), delay != delays.last { continue }
                    let chosen = try await excerpt.selectLinks(goal: goal, count: step.limit,
                                                               search: step.pageOrder == true || Desktop.searchQuery(url) != nil ? url : nil,
                                                               key: key, bridge: bridge)
                    // Not all of the first results fit: the page shows more of them further down.
                    if let limit = step.limit, chosen.count < limit, wanted == limit, delay != delays.last, excerpt.needsMoreVideos(limit * 3) {
                        wanted = limit * 3
                        continue
                    }
                    return ("", chosen)
                }
                let response = try await bridge.request(.init(op: "readPage", text: goal, page: excerpt.lines,
                                                               plannerKey: key, linkTitles: excerpt.links.map(\.title)))
                guard let reply = response.reply else { throw MasterError("No page summary returned.") }
                return (reply, try excerpt.selected(response.linkIndices))
            }
        }
        throw MasterError("Could not verify or read \(host). Keep the requested tab selected and check for redirects or sign-in.")
    }

    // An app that opens a table file: a spreadsheet. An email, a note or a document takes links as text instead. So
    // does a text editor: TextEdit, Notes and Word open a CSV file too, as plain text.
    static func opensTables(_ target: String) -> Bool {
        let opens = { (kind: String) in
            UTType(filenameExtension: kind).map { type in
                NSWorkspace.shared.urlsForApplications(toOpen: type).contains { Bundle(url: $0)?.bundleIdentifier == target }
            } == true
        }
        return opens("xlsx") || (opens("csv") && !opens("txt"))
    }

    func exportLinks(_ links: [PageExcerpt.Link], to target: String, bridge: MasterBridge,
                     approve: @MainActor (Step) async -> Bool) async throws -> String {
        guard !links.isEmpty else { throw MasterError("No matching links were exposed. Ask Bob to list the results on the selected page first.") }
        let preview = links.map { link in
            let age = link.uploaded.map { " · " + $0 } ?? ""
            return link.title + age + (link.views.map { " · " + $0 + " views" } ?? "") + " · " + link.url.absoluteString
        }.joined(separator: "\n")
        return try await save("\(links.count) links", preview: preview, to: target, bridge: bridge, approve: approve) { workbook, folder in
            try workbook ? LinkWorkbook.write(links, in: folder) : PageExcerpt.writeTable(links, in: folder)
        }
    }

    // Saves a table in Downloads and opens it in a spreadsheet app. `write` makes the file: a workbook where the app opens one.
    func save(_ what: String, preview: String, to target: String, bridge: MasterBridge, approve: @MainActor (Step) async -> Bool,
              write: (_ workbook: Bool, _ folder: URL) throws -> URL) async throws -> String {
        guard permits(target), let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: target),
              !Step.Browser.supports(target) else { throw MasterError("Choose an installed spreadsheet app.") }
        try Self.checkApp(target, url: app)
        let name = app.deletingPathExtension().lastPathComponent
        let workbook = UTType(filenameExtension: "xlsx").map { type in
            NSWorkspace.shared.urlsForApplications(toOpen: type).contains { Bundle(url: $0)?.bundleIdentifier == target }
        } ?? false
        let format = workbook ? "XLSX" : "CSV"
        let consent = Step(kind: "exportLinks", target: target, control: "\(name) · \(format)",
                           value: preview, ifMissing: nil)
        guard await approve(consent) else { throw CancellationError() }
        let latest = try await bridge.request(.init(op: "config"))
        guard latest.config?.permits(target) == true else { throw MasterError("App access was revoked.") }
        try Task.checkCancellation()
        try await checkpoint()
        let downloads = try FileManager.default.url(for: .downloadsDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let file = try write(workbook, downloads)
        try await checkpoint()
        do {
            let opened = try await NSWorkspace.shared.open([file], withApplicationAt: app, configuration: .init())
            guard opened.bundleIdentifier == target else { throw MasterError("Unexpected application.") }
        } catch {
            throw MasterError("Saved \(file.lastPathComponent) in Downloads but could not open it in \(name).")
        }
        return "Saved \(what) in Downloads as \(file.lastPathComponent) and opened it in \(name)."
    }
}
