import AppKit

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
        _ = try await NSWorkspace.shared.openApplication(at: url, configuration: .init())
        let message = "Could not read \(app). Check System Settings → Privacy & Security → Automation and whether this version supports scripting."
        return try await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", inboxScript, id, unread ? "unread" : "recent"],
                             capture: true, timeout: 18, failure: message)
    }

    private static func run(_ path: String, _ args: [String], capture: Bool, timeout: Int, failure: String) async throws -> String {
        try Task.checkCancellation()
        let process = Process()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = args
        process.standardInput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        let output = Pipe()
        process.standardOutput = capture ? output : FileHandle.nullDevice
        try process.run()
        defer { if process.isRunning { process.terminate() } }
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
        return summarize(Application(args[0]), args[0] === "com.microsoft.Outlook", args[1] === "unread");
    }
    function summarize(app, outlook, unread) {
        const accounts = outlook && typeof app.accounts !== "function"
            ? ["exchangeAccounts", "imapAccounts", "popAccounts"].reduce((all, key) =>
                typeof app[key] === "function" ? all.concat(app[key]()) : all, [])
            : app.accounts();
        if (!accounts.length) return "No accounts were accessible through Automation.";
        function readInbox(account) {
            const name = account.name();
            try {
                const folders = outlook ? account.mailFolders : account.mailboxes;
                const inbox = outlook && typeof account.inbox === "function" ? account.inbox() : folders.byName("Inbox");
                const messages = unread ? inbox.messages.whose({ readStatus: false }) : inbox.messages;
                const dates = outlook ? messages.timeReceived() : messages.dateReceived();
                if (!dates.length) return name + (unread ? " · No unread mail" : " · Empty inbox");
                const recent = dates.map((date, i) => ({ date, i })).sort((a, b) => b.date - a.date).slice(0, 3);
                const lines = recent.map(item => {
                    const message = messages[item.i];
                    const sender = message.sender();
                    const from = outlook && sender ? sender.name || sender.address : sender;
                    return String(from || "Unknown sender").slice(0, 60) + " — " + String(message.subject() || "No subject").slice(0, 110);
                });
                return name + (unread ? " · " + dates.length + " unread" : " · Latest mail") + "\n" + lines.join("\n");
            } catch (error) {
                return name + " · Cannot access this inbox through Automation.";
            }
        }
        return accounts.map(readInbox).join("\n\n").slice(0, 3000);
    }
    """#
}
