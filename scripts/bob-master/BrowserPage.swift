import UniformTypeIdentifiers
import AppKit
import ApplicationServices

struct PageExcerpt {
    struct Link {
        let title: String
        let url: URL
    }
    var resultHost: String?
    var lines: [String] = []
    var links: [Link] = []

    mutating func append(_ text: String, address: String?) {
        if lines.count < 120 && text != lines.last { lines.append(text) }
        guard links.count < 120, let address, address.utf8.count <= 4096, let url = URL(string: address),
              ["https", "http"].contains(url.scheme), url.host != nil, url.user == nil, url.password == nil else { return }
        if let resultHost, url.host != resultHost || url.path.hasPrefix("/@") { return }
        // A badge or thumbnail often precedes the title for the same destination.
        if let index = links.firstIndex(where: { $0.url == url }) {
            if text.count > links[index].title.count { links[index] = Link(title: text, url: url) }
            return
        }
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

    @MainActor func selectLinks(goal: String, count: Int?, key: String, bridge: MasterBridge) async throws -> [Link] {
        guard !links.isEmpty else { throw MasterError("No links on this page yet.") }
        if let count, links.count < count { throw MasterError("Only \(links.count) links available. Load more results or request fewer.") }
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
        let rows = links.map { field($0.title) + "," + field($0.url.absoluteString) }
        let file = directory.appendingPathComponent("Bob Links \(UUID().uuidString.prefix(8)).csv")
        let csv = "\u{feff}Title,URL\r\n" + rows.joined(separator: "\r\n") + "\r\n"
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
    func pageText(_ app: AXUIElement, destination: URL) async throws -> PageExcerpt? {
        guard let focused = try attribute(app, kAXFocusedWindowAttribute),
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let window = unsafeBitCast(focused, to: AXUIElement.self)
        let deadline = ContinuousClock.now.advanced(by: .seconds(2))
        var stack = [window], document: AXUIElement?
        // Site searches return items on that site. General web searches can link anywhere.
        let host = Self.searchSite(destination) == "YouTube" ? destination.host : nil
        var excerpt = PageExcerpt(resultHost: host)
        for index in 0..<2400 {
            try Task.checkCancellation()
            guard let node = stack.popLast(), excerpt.links.count < 120, ContinuousClock.now < deadline else { break }
            if index.isMultiple(of: 12) { await Task.yield() }
            guard let role = try attribute(node, kAXRoleAttribute) as? String,
                  try attribute(node, "AXHidden") as? Bool != true else { continue }
            if role == "AXWebArea" {
                if document != nil { continue }
                guard try pageAddress(node) == destination.absoluteString,
                      try attribute(node, "AXLoaded") as? Bool != false else { return nil }
                document = node
                stack.removeAll()
            }
            if ["AXTextField", "AXTextArea", "AXComboBox", "AXSecureTextField", "AXSearchField"].contains(role) { continue }
            if document != nil && ["AXStaticText", "AXHeading", "AXLink"].contains(role) {
                let value = role == "AXStaticText" ? try attribute(node, kAXValueAttribute) as? String : nil
                let label = try value ?? attribute(node, kAXTitleAttribute) as? String ?? attribute(node, kAXDescriptionAttribute) as? String
                if let text = label?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
                   text.utf16.count <= 500, !AppControl.sensitive([text]) {
                    excerpt.append(text, address: role == "AXLink" ? try pageAddress(node) : nil)
                }
            }
            if let children = try attribute(node, kAXChildrenAttribute) as? [AXUIElement] {
                stack.append(contentsOf: children.prefix(2400 - stack.count).reversed())
            }
        }
        guard let document, !excerpt.lines.isEmpty, let current = try attribute(app, kAXFocusedWindowAttribute),
              CFEqual(current, window), try pageAddress(document) == destination.absoluteString else { return nil }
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
            if let excerpt = try await pageText(app, destination: url) {
                if exporting {
                    if excerpt.links.count < (step.limit ?? 1), delay != delays.last { continue }
                    return ("", try await excerpt.selectLinks(goal: goal, count: step.limit, key: key, bridge: bridge))
                }
                let response = try await bridge.request(.init(op: "readPage", text: goal, page: excerpt.lines,
                                                               plannerKey: key, linkTitles: excerpt.links.map(\.title)))
                guard let reply = response.reply else { throw MasterError("No page summary returned.") }
                return (reply, try excerpt.selected(response.linkIndices))
            }
        }
        throw MasterError("Could not verify or read \(host). Keep the requested tab selected and check for redirects or sign-in.")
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
        let consent = Step(kind: "exportLinks", target: target, control: "\(name) · \(format)",
                           value: links.map { $0.title + " · " + $0.url.absoluteString }.joined(separator: "\n"), ifMissing: nil)
        guard await approve(consent) else { throw CancellationError() }
        let latest = try await bridge.request(.init(op: "config"))
        guard latest.config?.permits(target) == true else { throw MasterError("App access was revoked.") }
        try Task.checkCancellation()
        let downloads = try FileManager.default.url(for: .downloadsDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let file = try workbook ? LinkWorkbook.write(links, in: downloads) : PageExcerpt.writeTable(links, in: downloads)
        try Task.checkCancellation()
        do {
            let opened = try await NSWorkspace.shared.open([file], withApplicationAt: app, configuration: .init())
            guard opened.bundleIdentifier == target else { throw MasterError("Unexpected application.") }
        } catch {
            throw MasterError("Saved \(file.lastPathComponent) in Downloads but could not open it in \(name).")
        }
        return "Saved \(links.count) links in Downloads as \(file.lastPathComponent) and opened it in \(name)."
    }
}
