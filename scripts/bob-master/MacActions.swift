import AppKit

enum InboxUnavailable: LocalizedError {
    case scripting
    var errorDescription: String? { "This mail app did not expose its inboxes through macOS Automation." }
}

@MainActor enum MacActions {
    static func shortcut(_ name: String) async throws -> String {
        guard !name.hasPrefix("-"), !name.contains("\0") else { throw MasterError("Choose a valid shortcut name.") }
        _ = try await run("/usr/bin/shortcuts", ["run", name], capture: false, timeout: 60,
                          failure: "Shortcuts could not run “\(name)”. Check its name and permissions in Shortcuts.")
        return "Finished “\(name)”."
    }

    static func inbox(_ id: String, unread: Bool) async throws -> String {
        try Task.checkCancellation()
        let app = id == "com.apple.mail" ? "Apple Mail" : "Outlook"
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else {
            throw MasterError("\(app) is not installed. You can also ask to check Apple Mail.")
        }
        _ = try await Desktop.bringForward(url)
        let response = try await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", inboxScript, id, unread ? "unread" : "recent"],
                                     capture: true, timeout: 12, failure: "The macOS Automation request for \(app) failed.")
        switch response {
        case "BOB_MAIL_DENIED":
            throw MasterError("macOS denied access. In System Settings → Privacy & Security → Automation, enable \(app) under Bob Master.")
        case "BOB_MAIL_UNAVAILABLE": throw InboxUnavailable.scripting
        case "BOB_MAIL_TIMEOUT": throw MasterError("\(app) did not respond. Wait for it to finish opening and try again.")
        default: return response
        }
    }

    // Whether macOS lets Bob Master script the app. Asking raises the system prompt and waits for the answer.
    nonisolated static func mayScript(_ id: String, ask: Bool = false) -> Bool {
        var target = AEDesc()
        let name = Array(id.utf8)
        guard AECreateDesc(typeApplicationBundleID, name, name.count, &target) == noErr else { return false }
        defer { AEDisposeDesc(&target) }
        return AEDeterminePermissionToAutomateTarget(&target, typeWildCard, typeWildCard, ask) == noErr
    }

    // The browsers of these that macOS lets Bob look through. macOS asks the browser itself, and one asleep in the
    // background has kept it waiting for 14 s: Bob asks beside his own work, and leaves out one that takes over a second.
    static func scriptable(_ ids: [String], may: @escaping @Sendable (String) -> Bool = { mayScript($0) }) async -> Set<String> {
        let answers = AsyncStream<(id: String, may: Bool)> { stream in
            for id in ids { DispatchQueue.global().async { stream.yield((id, may(id))) } }
            DispatchQueue.global().asyncAfter(deadline: .now() + 1) { stream.finish() }
        }
        var allowed = Set<String>(), left = ids.count
        for await answer in answers {
            if answer.may { allowed.insert(answer.id) }
            left -= 1
            if left == 0 { break }
        }
        return allowed
    }

    // The script receives a destination over stdin. It returns only positions and browser IDs,
    // never a list of the user's tabs. Selection is a second call after the takeover checkpoint.
    // `own` is the address Bob last opened in its own tab: among several tabs that match, that one is taken.
    // A browser is addressed by its process: under one name a hidden copy can run beside the one the person sees.
    static func tab(_ url: URL, site: Bool, browsers: [(id: String, pid: pid_t)], own: URL?, selected: String = "") async throws -> String {
        let input = try JSONSerialization.data(withJSONObject: [
            "url": url.absoluteString, "site": site, "browsers": browsers.map { ["id": $0.id, "pid": $0.pid] as [String: Any] }, "selected": selected,
            "own": own?.absoluteString ?? "",
            "active": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
        ])
        return try await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", tabScript], capture: true,
                             timeout: 3, failure: "Could not verify the browser tabs. Check Automation permissions.", input: input)
    }

    static let tabScript = #"""
    function run() {
        ObjC.import("Foundation");
        var bytes = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
        var request = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(bytes, $.NSUTF8StringEncoding));
        return lookup(JSON.parse(request));
    }
    function sameURL(address, requested) {
        return address === requested || (requested === address + "/" && /^https?:\/\/[^/?#]+$/.test(address));
    }
    function inView(entry) {
        try { return (entry.safari ? entry.win.currentTab().index() : entry.win.activeTabIndex()) === entry.tab + 1; }
        catch (error) { return false; }
    }
    // Several tabs can show the page. Bob takes the one it opened its own page in, else the one the person has in
    // front, else one that is in view in its window, else the first. The person is never asked which.
    function pick(candidates, current) {
        var own = candidates.filter(function (entry) { return entry.own; })[0];
        if (own) return own;
        if (candidates.indexOf(current) >= 0) return current;
        return candidates.filter(inView)[0] || candidates[0] || null;
    }
    function lookup(request) {
        var exact = [], related = [], blocked = false, current = null;
        for (var b = 0; b < request.browsers.length; b++) {
            var id = request.browsers[b].id, safari = id === "com.apple.Safari";
            var app = Application(request.browsers[b].pid);
            if (!app.running()) continue;
            try {
                var windows = app.windows();
                for (var w = 0; w < windows.length; w++) {
                    var win = windows[w], urls = win.tabs.url();
                    for (var t = 0; t < urls.length; t++) {
                        var address = urls[t];
                        if (!address) continue;
                        var same = sameURL(address, request.url);
                        if (!same && !(request.site && address.indexOf(request.url) === 0)) continue;
                        var entry = { id: id, safari: safari, win: win, tab: t, key: [id, win.id(), t].join(":"),
                            own: address === request.own };
                        (same ? exact : related).push(entry);
                        if (request.active === id && w === 0 &&
                            (safari ? win.currentTab().index() : win.activeTabIndex()) === t + 1) current = entry;
                    }
                }
            } catch (error) { blocked = true; }
        }
        var match = pick(exact.length ? exact : related, current);
        if (!match) {
            if (request.selected) return "changed";
            return blocked ? "denied" : "missing";
        }
        if (!request.selected) return match.key;
        if (request.selected !== match.key) return "changed";
        var window = match.win, tab = window.tabs[match.tab];
        var latest = tab.url();
        if (!latest || !sameURL(latest, request.url) && !(request.site && latest.indexOf(request.url) === 0)) return "changed";
        if (match.safari && window.miniaturized()) window.miniaturized = false;
        if (!match.safari && window.minimized()) window.minimized = false;
        if (match.safari) window.currentTab = tab;
        else window.activeTabIndex = match.tab + 1;
        window.index = 1;
        var focused = match.safari ? window.currentTab() : window.tabs[window.activeTabIndex() - 1];
        return focused.url() === latest ? match.id : "changed";
    }
    """#

    private static func run(_ path: String, _ args: [String], capture: Bool, timeout: Int, failure: String,
                            input: Data? = nil) async throws -> String {
        try Task.checkCancellation()
        let process = Process()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = args
        let pipe = Pipe()
        process.standardInput = pipe
        process.standardError = FileHandle.nullDevice
        let output = Pipe()
        process.standardOutput = capture ? output : FileHandle.nullDevice
        try process.run()
        defer { if process.isRunning { process.terminate() } }
        if let input { try pipe.fileHandleForWriting.write(contentsOf: input) }
        try pipe.fileHandleForWriting.close()
        let deadline = ContinuousClock.now.advanced(by: .seconds(timeout))
        while process.isRunning {
            if ContinuousClock.now >= deadline { throw MasterError("Timed out. \(failure)") }
            try await Task.sleep(for: .milliseconds(50))
        }
        try Task.checkCancellation()
        guard process.terminationStatus == 0 else { throw MasterError(failure) }
        if !capture { return "" }
        let data = try output.fileHandleForReading.readToEnd() ?? Data()
        let text = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { throw MasterError(failure) }
        return text
    }

    // Only the fixed script reaches Automation. No dictated text is evaluated.
    static let inboxScript = #"""
    function run(args) {
        try {
            return summarize(Application(args[0]), args[0] === "com.microsoft.Outlook", args[1] === "unread");
        } catch (error) {
            if (error.errorNumber === -1743 || error.errorNumber === -1744) return "BOB_MAIL_DENIED";
            if (error.errorNumber === -1712) return "BOB_MAIL_TIMEOUT";
            return "BOB_MAIL_UNAVAILABLE";
        }
    }
    function summarize(app, outlook, unread) {
        const accounts = outlook && typeof app.accounts !== "function"
            ? ["exchangeAccounts", "imapAccounts", "popAccounts"].reduce((all, key) =>
                typeof app[key] === "function" ? all.concat(app[key]()) : all, [])
            : app.accounts();
        if (!accounts.length) return "BOB_MAIL_UNAVAILABLE";
        let accessible = 0;
        function readInbox(account) {
            let name = "Account";
            try {
                name = account.name();
                const folders = outlook ? account.mailFolders : account.mailboxes;
                const inbox = outlook && typeof account.inbox === "function" ? account.inbox() : folders.byName("Inbox");
                const messages = unread ? inbox.messages.whose({ readStatus: false }) : inbox.messages;
                const dates = outlook ? messages.timeReceived() : messages.dateReceived();
                if (!dates.length) {
                    accessible++;
                    return name + (unread ? " · No unread mail" : " · Empty inbox");
                }
                const recent = dates.map((date, i) => ({ date, i })).sort((a, b) => b.date - a.date).slice(0, 3);
                const lines = recent.map(item => {
                    const message = messages[item.i];
                    const sender = message.sender();
                    const from = outlook && sender ? sender.name || sender.address : sender;
                    return String(from || "Unknown sender").slice(0, 60) + " — " + String(message.subject() || "No subject").slice(0, 110);
                });
                accessible++;
                return name + (unread ? " · " + dates.length + " unread" : " · Latest mail") + "\n" + lines.join("\n");
            } catch (error) {
                if ([-1743, -1744, -1712].includes(error.errorNumber)) throw error;
                return name + " · Cannot access this inbox through Automation.";
            }
        }
        const report = accounts.map(readInbox).join("\n\n").slice(0, 3000);
        return accessible ? report : "BOB_MAIL_UNAVAILABLE";
    }
    """#
}
