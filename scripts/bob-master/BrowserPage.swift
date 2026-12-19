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
    }
    private var pendingVideo: Int?
    private let resultHost: String?
    private let collectViews: Bool
    private var videoIndices: [String: Int] = [:]
    private let collectDates: Bool
    init(resultHost: String? = nil, collectViews: Bool = false, collectDates: Bool = false) {
        self.collectDates = collectDates
        self.resultHost = resultHost
        self.collectViews = collectViews
    }

    // Count metadata is separate from the title, which can itself claim any number of views.
    private static func views(in text: String) -> String? {
        let explicit = #/(?i)([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?[KMB]?)\s+views?\b/#
        if let count = text.prefixMatch(of: explicit)?.1 { return count.uppercased() }
        return text.wholeMatch(of: #/([0-9]+(?:\.[0-9]+)?[KMB])/#).map { String($0.1) }
    }

    // Only age metadata, never claims in a linked title. Equal ages retain the page order.
    private static func uploadAge(_ text: String) -> (String, Int)? {
        let pattern = #/(?i)(?:[0-9.,KMB]+(?: views?)?\s*[·•]\s*)?(?:streamed |premiered )?(([0-9]{1,5})\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|months?|mo|years?|y)\s+ago)/#
        guard let match = text.wholeMatch(of: pattern), let amount = Int(match.2) else { return nil }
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

    var lines: [String] = []
    var links: [Link] = []

    mutating func append(_ text: String, address: String?) {
        if lines.count < 120 && text != lines.last { lines.append(text) }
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
        var duplicate = links.firstIndex { $0.url == url }
        if resultHost == "www.youtube.com" {
            guard let id = videoID(url), !id.isEmpty else { return }
            duplicate = videoIndices[id]
            if duplicate == nil { videoIndices[id] = links.count }
        }
        // A badge or thumbnail often precedes the title for the same destination.
        if let index = duplicate {
            if text.count > links[index].title.count {
                links[index].title = text
            }
            if (collectViews && links[index].views == nil) || (collectDates && links[index].uploaded == nil) { pendingVideo = index }
            return
        }
        if collectViews || collectDates { pendingVideo = links.count }
        links.append(Link(title: text, url: url))
    }

    func selected(_ indices: [Int]?, limit: Int? = nil) throws -> [Link] {
        let requested = Set(indices ?? [])
        guard requested.allSatisfy(links.indices.contains) else { throw MasterError("Could not verify the selected links.") }
        let matches = links.indices.filter(requested.contains).map { links[$0] }
        guard let limit else { return matches }
        guard matches.count >= limit else {
            throw MasterError("Verified \(matches.count) of \(limit) requested links. No file saved. Load more results or request fewer.")
        }
        return Array(matches.prefix(limit))
    }

    @MainActor func selectLinks(goal: String, count: Int?, pageOrder: Bool = false, key: String, bridge: MasterBridge) async throws -> [Link] {
        guard !links.isEmpty else { throw MasterError("No links on this page yet.") }
        if let count, links.count < count { throw MasterError("Only \(links.count) links available. Load more results or request fewer.") }
        // YouTube already ranked the search. Titles alone cannot establish view counts.
        if (pageOrder || collectViews || collectDates) && resultHost == "www.youtube.com" {
            return Array(links.prefix(count ?? 50))
        }
        let response = try await bridge.request(.init(op: "selectLinks", text: goal, plannerKey: key,
                                                      linkTitles: links.map(\.title), limit: count))
        return try selected(response.linkIndices, limit: count)
    }

    static func field(_ text: String) -> String {
        let clean = text.components(separatedBy: .controlCharacters).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        let prefix = clean.first.map { "=+-@".contains($0) } == true ? "'" : ""
        return "\"" + prefix + clean.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }

    static func writeTable(_ links: [Link], in directory: URL) throws -> URL {
        let counted = !links.isEmpty && links.allSatisfy { $0.views != nil }
        let dated = !links.isEmpty && links.allSatisfy { $0.uploaded != nil }
        let rows = links.map { link in
            let extra = (counted ? "," + field(link.views!) : "") + (dated ? "," + field(link.uploaded!) : "")
            return field(link.title) + "," + field(link.url.absoluteString) + extra
        }
        let file = directory.appendingPathComponent("Bob Links \(UUID().uuidString.prefix(8)).csv")
        let csv = "\u{feff}Title,URL" + (counted ? ",Views" : "") + (dated ? ",Uploaded" : "") + "\r\n" + rows.joined(separator: "\r\n") + "\r\n"
        try Data(csv.utf8).write(to: file, options: .withoutOverwriting)
        return file
    }
}

extension Desktop {
    private func pageAddress(_ area: AXUIElement) throws -> String? {
        let address = try attribute(area, kAXURLAttribute)
        return (address as? URL)?.absoluteString ?? address as? String
    }

    // Read one top-level document in tree order. Never inspect frames, field values or browser chrome.
    func pageText(_ app: AXUIElement, destination: URL, includeViews: Bool = false, collectDates: Bool = false, loadUpTo: Int? = nil) async throws -> PageExcerpt? {
        try await observeAfterSignIn {
            try await readDocument(app, destination: destination, includeViews: includeViews, collectDates: collectDates, loadUpTo: loadUpTo)
        }
    }

    private func readDocument(_ app: AXUIElement, destination: URL, includeViews: Bool, collectDates: Bool, loadUpTo: Int?) async throws -> PageExcerpt? {
        guard let focused = try attribute(app, kAXFocusedWindowAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let window = unsafeBitCast(focused, to: AXUIElement.self)
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        var stack = [window], document: AXUIElement?
        // Site searches return items on that site. General web searches can link anywhere.
        let host = Self.searchSite(destination) == "YouTube" ? destination.host : nil
        var excerpt = PageExcerpt(resultHost: host, collectViews: includeViews, collectDates: collectDates)
        var lastVideo: AXUIElement?
        var requested = false
        for index in 0..<2400 {
            try Task.checkCancellation()
            guard let node = stack.popLast(), excerpt.links.count < 120, ContinuousClock.now < deadline else { break }
            if index.isMultiple(of: 12) { await Task.yield() }
            guard let role = try attribute(node, kAXRoleAttribute) as? String,
                  try attribute(node, "AXHidden") as? Bool != true else { continue }
            if role == "AXWebArea" {
                if document != nil { continue }
                // On redirect, inspect roles for a password prompt only. Never read other page text.
                requested = try pageAddress(node) == destination.absoluteString && attribute(node, "AXLoaded") as? Bool != false
                document = node
                stack.removeAll()
            }
            if role == "AXSecureTextField" { throw PasswordRequired(field: node) }
            if ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"].contains(role) {
                if try attribute(node, kAXSubroleAttribute) as? String == "AXSecureTextField" { throw PasswordRequired(field: node) }
                continue
            }
            if requested && ["AXStaticText", "AXHeading", "AXLink"].contains(role) {
                let value = role == "AXStaticText" ? try attribute(node, kAXValueAttribute) as? String : nil
                let label = try value ?? attribute(node, kAXTitleAttribute) as? String ?? attribute(node, kAXDescriptionAttribute) as? String
                if let text = label?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
                   text.utf16.count <= 500, !AppControl.sensitive([text]) {
                    let address = role == "AXLink" ? try pageAddress(node) : nil
                    if includeViews || collectDates, let address, let url = URL(string: address), host != nil,
                       url.path != "/watch" && !url.path.hasPrefix("/shorts/") { continue }
                    excerpt.append(text, address: address)
                    if let host, let address, let url = URL(string: address), url.host == host,
                       url.path == "/watch" || url.path.hasPrefix("/shorts/") { lastVideo = node }
                }
            }
            if let children = try attribute(node, kAXChildrenAttribute) as? [AXUIElement] {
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
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: id)
        guard running.count == 1, let browser = running.first else { throw MasterError("Open one instance of the requested browser.") }
        let app = AXUIElementCreateApplication(browser.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.15)
        let delays = [0, 200, 450, 800, 1200]
        for delay in delays {
            try await Task.sleep(for: .milliseconds(delay))
            if var excerpt = try await pageText(app, destination: url, includeViews: step.includeViews == true,
                                                collectDates: step.rankByDate == true,
                                                loadUpTo: exporting && delay != delays.last ? step.limit : nil) {
                if step.rankByDate == true {
                    excerpt = excerpt.newestFirst()
                    if excerpt.links.count < (step.limit ?? 1) && delay == delays.last {
                        throw MasterError("Only \(excerpt.links.count) video results had readable upload ages. No spreadsheet saved.")
                    }
                }
                if step.includeViews == true {
                    excerpt = excerpt.withViews(ranked: step.rankByViews == true)
                    if excerpt.links.count < (step.limit ?? 1) && delay == delays.last {
                        throw MasterError("Only \(excerpt.links.count) results have readable view counts. Load more results or ask for fewer.")
                    }
                }
                if exporting {
                    if excerpt.links.count < (step.limit ?? 1), delay != delays.last { continue }
                    return ("", try await excerpt.selectLinks(goal: goal, count: step.limit, pageOrder: step.pageOrder == true, key: key, bridge: bridge))
                }
                let response = try await bridge.request(.init(op: "readPage", text: goal, page: excerpt.lines,
                                                               plannerKey: key, linkTitles: excerpt.links.map(\.title)))
                guard let reply = response.reply else { throw MasterError("No page summary returned.") }
                return (reply, try excerpt.selected(response.linkIndices))
            }
        }
        throw MasterError("Could not verify or read \(host). Keep the requested tab selected and check for redirects or sign-in.")
    }

    // An app that opens a table file. An email, a note or a document takes links as text instead.
    static func opensTables(_ target: String) -> Bool {
        ["xlsx", "csv"].compactMap { UTType(filenameExtension: $0) }.contains { type in
            NSWorkspace.shared.urlsForApplications(toOpen: type).contains { Bundle(url: $0)?.bundleIdentifier == target }
        }
    }

    func exportLinks(_ links: [PageExcerpt.Link], to target: String, bridge: MasterBridge,
                     approve: @MainActor (Step) async -> Bool) async throws -> String {
        guard !links.isEmpty else { throw MasterError("No matching links were exposed. Ask Bob to list the results on the selected page first.") }
        guard permits(target), let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: target),
              !Step.Browser.supports(target) else { throw MasterError("Choose an installed spreadsheet app.") }
        try Self.checkApp(target, url: app)
        let name = app.deletingPathExtension().lastPathComponent
        let workbook = UTType(filenameExtension: "xlsx").map { type in
            NSWorkspace.shared.urlsForApplications(toOpen: type).contains { Bundle(url: $0)?.bundleIdentifier == target }
        } ?? false
        let format = workbook ? "XLSX" : "CSV"
        let preview = links.map { link in
            let age = link.uploaded.map { " · " + $0 } ?? ""
            return link.title + age + (link.views.map { " · " + $0 + " views" } ?? "") + " · " + link.url.absoluteString
        }.joined(separator: "\n")
        let consent = Step(kind: "exportLinks", target: target, control: "\(name) · \(format)",
                           value: preview, ifMissing: nil)
        guard await approve(consent) else { throw CancellationError() }
        let latest = try await bridge.request(.init(op: "config"))
        guard latest.config?.permits(target) == true else { throw MasterError("App access was revoked.") }
        try Task.checkCancellation()
        try await checkpoint()
        let downloads = try FileManager.default.url(for: .downloadsDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let file = try workbook ? LinkWorkbook.write(links, in: downloads) : PageExcerpt.writeTable(links, in: downloads)
        try await checkpoint()
        do {
            let opened = try await NSWorkspace.shared.open([file], withApplicationAt: app, configuration: .init())
            guard opened.bundleIdentifier == target else { throw MasterError("Unexpected application.") }
        } catch {
            throw MasterError("Saved \(file.lastPathComponent) in Downloads but could not open it in \(name).")
        }
        return "Saved \(links.count) links in Downloads as \(file.lastPathComponent) and opened it in \(name)."
    }
}
