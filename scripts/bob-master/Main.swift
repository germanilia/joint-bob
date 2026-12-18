import AppKit
import ApplicationServices
import AVFoundation
import Speech
import SwiftUI
import UniformTypeIdentifiers

@MainActor final class MasterModel: ObservableObject {
    @Published var draft = ""
    @Published var result = ""
    @Published var status = "Ready"
    @Published var hotKeyWarning = ""
    @Published var permissionStatus = ""
    @Published private(set) var accessibilityAllowed = false
    @Published private(set) var choosingTab = false
    private var wantsNewTab = false
    @Published private(set) var needsJointBob = false
    @Published private(set) var needsAccessibility = false
    @Published var recording = false
    @Published var openingMic = false
    @Published var conversation = false
    @Published var audioLevel: Float = 0
    @Published var speakReplies = false
    @Published var typing = false
    @Published var muted = false
    @Published var busy = false
    @Published private(set) var pauseReason: String?
    @Published var pending: Step?
    @Published var voiceEnabled = false
    @Published var workflowName = ""
    @Published var lastRun: [Step] = []
    private var config: MasterConfig?
    private var history: [MasterRequest.Message] = []
    private var lastApp: String?
    private var lastBrowser: Step?
    private var pageLinks: [PageExcerpt.Link] = []
    private var turn: Task<Void, Never>?
    private var loading: Task<Void, Never>?
    private var approval: CheckedContinuation<Bool, Never>?
    private var voiceSession = UUID()
    private var boundary = SpeechBoundary()
    private var finishing: Task<Void, Never>?
    private var speechOverride: Bool?
    private var speechRecognizer: SFSpeechRecognizer?
    private var localLocale: Locale?
    private var installedLocale: Locale?
    private var transcription: Task<Void, Never>?
    private var recognition: SFSpeechRecognitionTask?
    private var feed = VoiceFeed()
    private var words = ""
    @Published private(set) var guardingPlayback = false
    @Published private(set) var plannerLabel = "Built-in commands"
    @Published private(set) var historyWarning = ""
    private var playbackTask: Task<Void, Never>?
    private var spokenReply = ""
    private var callId = UUID()
    private let microphone = Microphone()
    private var micWatch: Task<Void, Never>?
    private var micMonitor = MicMonitor()
    private var micStart = ContinuousClock.now
    private var micAttempt = UUID()
    private var recognitionRetried = false
    private var silentSeconds = 0.0
    private let speaker = AVSpeechSynthesizer()
    private let bridge: MasterBridge
    private let approvals: SavedApprovals
    private let bobURL: URL
    var onConfig: ((MasterConfig) -> Void)?

    init(bridge: MasterBridge, bobURL: URL) {
        self.bridge = bridge
        approvals = SavedApprovals(defaults: .standard, directory: bridge.dataDirectory)
        self.bobURL = bobURL
    }

    func allowApp(_ url: URL) async {
        do {
            guard let id = Bundle(url: url)?.bundleIdentifier else { throw MasterError("Select a Mac application.") }
            try Desktop.checkApp(id, url: url)
            config = try await bridge.request(.init(op: "allowApp", text: id)).config
            status = config?.allowAllApps == true
                ? "All supported apps are already enabled."
                : "Allowed \(url.deletingPathExtension().lastPathComponent). Remove it in Settings → Bob Master."
        } catch { status = error.localizedDescription }
    }

    func refresh() {
        guard loading == nil else { return }
        loading = Task {
            defer { loading = nil }
            do { try await refreshConfig() }
            catch { if turn == nil { status = error.localizedDescription } }
        }
    }

    private func refreshConfig() async throws {
        guard let settings = try await bridge.request(.init(op: "config")).config else {
            throw MasterError("Bob Master settings are unavailable.")
        }
        #if compiler(>=6.2)
        if #available(macOS 26, *), settings.voice == "on-device" {
            installedLocale = await LocalDictation.installed(settings.language)
        } else { installedLocale = nil }
        #endif
        config = settings
        if !permissionStatus.isEmpty { checkPermissions() }
        plannerLabel = settings.planner ?? "Built-in commands"
        voiceEnabled = settings.voice != "off"
        speakReplies = speechOverride ?? settings.speak
        if !voiceEnabled { bridge.discardPrepared(); conversation = false; stopVoice() }
        onConfig?(settings)
    }

    func pasteCommand(from board: NSPasteboard, editor: NSTextView?) {
        guard let text = board.string(forType: .string) ?? board.string(forType: .URL), !text.isEmpty else {
            status = "Copy some text or a URL first."
            return
        }
        if let editor {
            editor.insertText(text, replacementRange: editor.selectedRange())
        } else {
            draft += text
        }
    }

    static func nameToRemember(_ text: String) -> String? {
        let pattern = #/^(?:hey )?(?:bob[, ]+)?(?:please )?(?:remember|save) (?:that|this|it|the last run) as (.+?)[.!?]?$/#
        guard let match = text.wholeMatch(of: pattern.ignoresCase()) else { return nil }
        return String(match.1)
    }

    func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, turn == nil else { return }
        guard text.count <= 4_000 else { status = "Use 4,000 characters or fewer."; return }
        if VoiceCommand(text) == .start {
            if !conversation { toggleConversation() }
            return
        }
        if VoiceCommand(text) == .end { kill(); return }
        if !conversation { stopVoice() }
        speaker.stopSpeaking(at: .immediate)
        if typing { draft = "" }
        if let name = Self.nameToRemember(text) {
            bridge.discardPrepared()
            guard !lastRun.isEmpty else { status = "Complete a command first, then ask me to remember it."; return }
            workflowName = name
            remember()
            return
        }
        lastRun = []
        result = ""
        busy = true
        status = "Working…"
        turn = Task { await handle(text) }
    }

    private func desktop(_ config: MasterConfig?) -> Desktop {
        Desktop(bobURL: bobURL, allowedApps: config?.allowedApps ?? [], allowAllApps: config?.allowAllApps == true,
                readInbox: config?.readInbox == true, useVisibleOutlook: approvals.contains(.visibleOutlook),
                chooseTab: chooseTab, navigate: navigateJointBob, handoff: checkpoint)
    }

    // A Safari web app and the default Safari profile use separate cookies.
    static func matchesWebApp(_ manifest: URL, node: URL) -> Bool {
        guard let host = manifest.host, ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host) else { return false }
        return manifest.scheme == node.scheme && manifest.port == node.port && manifest.path == "/manifest.webmanifest"
    }

    private func navigateJointBob(_ step: Step) async throws -> String {
        while true {
            try await checkpoint(false)
            let response = try await bridge.request(.init(op: "navigate", steps: [step]))
            try Task.checkCancellation()
            if response.reply == "standalone" {
                let apps = Desktop.runningWebApps { Self.matchesWebApp($0, node: bobURL) }
                if apps.count == 1 { try await Desktop.activate(apps[0]) }
                return "Joint Bob received the request in the open app."
            }
            if response.reply == "accepted" { return "Your open Joint Bob window received the request." }
            guard response.reply == "unavailable" else { throw MasterError("Check the open Joint Bob window.") }
            if conversation || recording { muted = true; stopVoice() }
            needsJointBob = true
            defer { needsJointBob = false }
            pauseReason = "Bring the local Joint Bob tab forward. Sign in there if needed, then choose Resume. Keep passwords out of Bob."
            try await checkpoint(false)
        }
    }

    func openSignIn() {
        guard needsJointBob, var address = URLComponents(url: bobURL, resolvingAgainstBaseURL: false) else { return }
        address.queryItems = [URLQueryItem(name: "action", value: "bob-master-login")]
        guard let url = address.url, NSWorkspace.shared.open(url) else {
            pauseReason = "Open Joint Bob on this Mac and sign in, then choose Resume."
            return
        }
    }

    private func saveTurn(_ entry: MasterTurn) {
        let completed = entry.status == "completed" && !lastRun.isEmpty ? lastRun : nil
        Task {
            do {
                _ = try await bridge.request(.init(op: "record", steps: completed, turn: entry))
                historyWarning = ""
            } catch { historyWarning = "Could not save this turn in Master Bob." }
        }
    }

    func mouseTakeover() {
        guard busy, pending == nil, pauseReason == nil else { return }
        pauseReason = "Mouse control is yours. Resume when ready."
    }

    func resumeAutomation() { pauseReason = nil }

    func openNewTab() {
        wantsNewTab = true
        resumeAutomation()
    }

    func chooseTab(_ reason: String) async throws -> Bool {
        wantsNewTab = false
        choosingTab = true
        defer { choosingTab = false }
        pauseReason = reason
        try await checkpoint(false)
        return wantsNewTab
    }

    // Check the whole plan before launching a search. A previous release's grant can be stale.
    func prepareAccess(_ steps: [Step], trusted: () -> Bool = AXIsProcessTrusted) async throws {
        guard steps.contains(where: {
            ["exportLinks", "inspect", "visibleInbox", "press", "set", "expect"].contains($0.kind) ||
            ($0.kind == "browser" && $0.goal != nil)
        }) else { return }
        try await checkpoint(false)
        guard !trusted() else { return }
        if recording || conversation { muted = true; stopVoice() }
        needsAccessibility = true
        defer { needsAccessibility = false }
        pauseReason = "Enable Bob Master in Privacy & Security → Accessibility, then resume. Your command is waiting."
        while true {
            try await checkpoint(false)
            if trusted() {
                permissionStatus = ""
                return
            }
            pauseReason = "Still blocked. If already enabled, remove the old Bob Master entry and add ~/Applications/Bob Master.app again. Then resume."
        }
    }

    @discardableResult func checkpoint(_ signIn: Bool) async throws -> Bool {
        try Task.checkCancellation()
        if signIn {
            if conversation || recording { muted = true; stopVoice() }
            pauseReason = "Sign in directly in the app, then resume. Keep passwords out of Bob."
        }
        let paused = pauseReason != nil
        while pauseReason != nil { try await Task.sleep(for: .milliseconds(80)) }
        try Task.checkCancellation()
        return paused
    }

    private func handle(_ text: String) async {
        // An offscreen panel test drives takeover itself and must ignore the user's input.
        let mouse = !(NSApp.delegate is MasterApp) ? nil : NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDown, .rightMouseDown, .leftMouseDragged, .scrollWheel]) { [weak self] event in
            if event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) != Int64(getpid()) {
                self?.mouseTakeover()
            }
        }
        defer { if let mouse { NSEvent.removeMonitor(mouse) } }

        let started = Date()
        var entry = MasterTurn(sessionId: callId, request: text, planner: plannerLabel)
        var lines: [String] = []
        var privateOutput = false
        defer {
            entry.durationMs = max(0, Int(Date().timeIntervalSince(started) * 1000))
            entry.result = privateOutput ? "Private window or inbox output omitted." : String(lines.joined(separator: "\n").prefix(6000))
            saveTurn(entry)
            if !Task.isCancelled { turn = nil; busy = false; pauseReason = nil }
        }
        do {
            let apps = await DesktopApp.available(config, text: text, lastApp: lastApp)
            try Task.checkCancellation()
            let request = MasterRequest(op: "plan", text: text, history: history, apps: apps, lastApp: lastApp, lastBrowser: lastBrowser)
            var issued: [Step] = []
            let response = try await bridge.request(request, onStep: { [self] step, config in
                entry.actions.append(step.progress)
                entry.planner = config.planner ?? "Built-in commands"
                status = step.progress
                var actual = step
                let line = try await self.desktop(config).execute(step, reused: { actual.browser = $0 }, approve: approve)
                try Task.checkCancellation()
                issued.append(step)
                lines.append(line)
                result = lines.joined(separator: "\n")
                lastBrowser = step.kind == "browser" ? actual : nil
                lastApp = nil
                pageLinks.removeAll()
            }, onProgress: { if !Task.isCancelled { status = $0 } })
            try Task.checkCancellation()
            try await checkpoint(false)
            plannerLabel = response.config?.planner ?? "Built-in commands"
            entry.planner = plannerLabel
            let desktop = self.desktop(response.config)
            if let reply = response.reply { lines.append(reply) }
            var steps = response.steps ?? []
            guard steps.starts(with: issued) else { throw MasterError("The plan changed after an action ran. Stopped.") }
            try await prepareAccess(steps)
            for (index, step) in steps.enumerated().dropFirst(issued.count) {
                try Task.checkCancellation()
                entry.actions.append(step.progress)
                if ["readWindow", "inbox"].contains(step.kind) { privateOutput = true }
                status = steps.count > 1 ? "\(index + 1) of \(steps.count) · \(step.progress)" : step.progress
                if step.kind == "exportLinks" {
                    guard var page = lastBrowser else { throw MasterError("Open the source page with Bob first.") }
                    if step.rankByDate == true || pageLinks.isEmpty || pageLinks.count < (step.limit ?? 0) {
                        status = "Finding links on the requested page…"
                        page.goal = step.goal
                        page.limit = step.limit
                        page.includeViews = step.includeViews
                        page.rankByViews = step.rankByViews
                        page.rankByDate = step.rankByDate
                        let (_, links) = try await desktop.readPage(page, exporting: true, config: response.config, bridge: bridge, approve: approve)
                        try Task.checkCancellation()
                        pageLinks = links
                    }
                    status = "Preparing link table…"
                    let chosen = Array(pageLinks.prefix(step.limit ?? pageLinks.count))
                    lines.append(try await desktop.exportLinks(chosen, to: step.target, bridge: bridge, approve: approve))
                } else if step.kind == "operate" {
                    let (reply, learned) = try await desktop.operate(step, config: response.config, history: history,
                                                          bridge: bridge, approve: approve) { status = $0 }
                    steps[index] = learned
                    lines.append(reply)
                } else {
                    var actual = step
                    lines.append(try await desktop.execute(step, reused: { actual.browser = $0 }, approve: approve))
                    if step.kind == "browser" {
                        try Task.checkCancellation()
                        lastBrowser = actual
                        lastApp = nil
                        pageLinks.removeAll()
                    }
                    if step.kind == "browser", step.goal != nil {
                        status = "Reading page text…"
                        let (reply, links) = try await desktop.readPage(actual, config: response.config, bridge: bridge, approve: approve)
                        try Task.checkCancellation()
                        pageLinks = links
                        lines.append(reply)
                    }
                }
                try await checkpoint(false)
                result = lines.joined(separator: "\n")
            }
            try Task.checkCancellation()
            result = lines.joined(separator: "\n")
            if let last = steps.last {
                lastRun = last.kind == "exportLinks" && steps.first?.kind != "browser" ? [] : steps
                lastApp = last.kind == "operate" ? last.target : nil
                if last.kind != "exportLinks" && last.kind != "browser" { lastBrowser = nil }
                if lastBrowser == nil { pageLinks.removeAll() }
            }
            if let task = steps.last(where: { $0.kind == "operate" }) {
                // Preserve follow-up context without putting observations into other requests.
                history += [.init(role: "user", text: String(text.prefix(1_000))),
                            .init(role: "assistant", text: "Worked in \(task.target).")]
                history = Array(history.suffix(8))
            } else if !steps.contains(where: { $0.kind == "inbox" || $0.kind == "readWindow" || ($0.kind == "bob" && $0.target == "navigate") || ($0.kind == "browser" && $0.goal != nil) }) {
                history += [.init(role: "user", text: String(text.prefix(1_000))), .init(role: "assistant", text: String(result.prefix(1_000)))]
                history = Array(history.suffix(8))
            }
            status = "Ready"
            entry.status = "completed"
            if speakReplies, !result.isEmpty {
                guardPlayback(result)
                let speech = AVSpeechUtterance(string: result)
                speech.voice = config.flatMap { AVSpeechSynthesisVoice(language: $0.language) }
                speaker.speak(speech)
            }
        } catch is CancellationError {
            if !Task.isCancelled { status = "Stopped" }
        } catch {
            if !Task.isCancelled {
                entry.status = "failed"
                entry.error = String(error.localizedDescription.prefix(2000))
                status = error.localizedDescription
            }
        }
    }

    func remember() {
        let name = workflowName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !lastRun.isEmpty, turn == nil else { return }
        busy = true
        turn = Task {
            defer { if !Task.isCancelled { turn = nil; busy = false } }
            do {
                let response = try await bridge.request(.init(op: "remember", text: name, steps: lastRun))
                try Task.checkCancellation()
                result = response.reply ?? "Workflow saved"
                status = "Ready"
                workflowName = ""
            } catch {
                if !Task.isCancelled { status = error.localizedDescription }
            }
        }
    }

    private func approve(_ step: Step) async -> Bool {
        do { try await checkpoint(false) } catch { return false }
        if !approvals.contains(step) {
            let allowed = await withCheckedContinuation { continuation in
                approval = continuation
                pending = step
            }
            if !allowed { return false }
        }
        if step.kind == "inspect" || step.kind == "visibleInbox" {
            do { try await prepareAccess([step]) } catch { return false }
        }
        if step.kind == "readWindow" {
            do {
                let latest = try await bridge.request(.init(op: "config"))
                return latest.config?.permits(step.target) == true
            } catch { status = error.localizedDescription; return false }
        }
        return !Task.isCancelled
    }

    func resetApprovals() {
        approvals.reset()
        status = "Saved action approvals cleared."
    }

    func resolveApproval(_ approved: Bool, remember: Bool = false) {
        if approved, remember, let pending { approvals.allow(pending) }
        let continuation = approval
        approval = nil
        pending = nil
        continuation?.resume(returning: approved)
    }

    private func interrupt() {
        bridge.discardPrepared()
        turn?.cancel()
        turn = nil
        busy = false
        needsAccessibility = false
        needsJointBob = false
        pauseReason = nil
        resolveApproval(false)
        speaker.stopSpeaking(at: .immediate)
        status = "Stopped"
    }

    func kill() {
        callId = UUID()
        history.removeAll()
        pageLinks.removeAll()
        lastBrowser = nil
        lastApp = nil
        conversation = false
        interrupt()
        stopVoice()
    }

    func toggleConversation() {
        if conversation { kill(); return }
        if muted { status = "Unmute to start a conversation."; return }
        stopVoice()
        callId = UUID()
        conversation = true
        startVoiceCommand()
    }

    func toggleMute() {
        muted.toggle()
        if muted { bridge.discardPrepared(); stopVoice() }
        if !busy { status = muted ? "Microphone muted" : "Ready" }
        if !muted && conversation { startVoiceCommand() }
    }

    func toggleSpeech() {
        speakReplies.toggle()
        speechOverride = speakReplies
        if !speakReplies { speaker.stopSpeaking(at: .immediate) }
    }

    func startVoiceCommand() {
        if openingMic { kill(); return }
        if recording {
            if conversation { kill() } else { finishVoice(voiceSession) }
            return
        }
        if (busy && !conversation) || finishing != nil { return }
        if muted { status = "Microphone muted"; return }
        stopVoice()
        speaker.stopSpeaking(at: .immediate)
        draft = ""
        result = ""
        typing = false
        openingMic = true
        status = "Checking microphone access…"
        let session = voiceSession
        micWatch = Task {
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
            guard session == voiceSession else { return }
            voiceFailure("Microphone setup timed out. Check Microphone and Speech Recognition in System Settings.")
        }
        Task {
            do { try await refreshConfig() }
            catch { if session == voiceSession { voiceFailure(error.localizedDescription) }; return }
            guard voiceEnabled else { status = "Voice is disabled in Settings → Bob Master."; return }
            guard session == voiceSession else { return }
            await beginVoice(session)
        }
    }

    private func voiceFailure(_ message: String) {
        conversation = false
        stopVoice()
        bridge.discardPrepared()
        status = message
    }

    private func beginVoice(_ session: UUID) async {
        let permission = await AVCaptureDevice.requestAccess(for: .audio)
        guard session == voiceSession else { return }
        guard permission else { voiceFailure("Allow Microphone in System Settings → Privacy & Security."); return }
        status = "Checking speech recognition…"
        guard let settings = config else { voiceFailure("Check Bob Master voice settings."); return }
        localLocale = installedLocale
        if localLocale == nil {
            let authorized = await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
            }
            guard session == voiceSession else { return }
            guard authorized else { voiceFailure("Allow Speech Recognition in System Settings → Privacy & Security."); return }
            guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: settings.language)),
                  recognizer.isAvailable else { voiceFailure("Speech recognition is unavailable for this language."); return }
            if settings.voice == "on-device" && !recognizer.supportsOnDeviceRecognition {
                voiceFailure("On-device speech recognition is unavailable for this language. Check Bob Master voice settings.")
                return
            }
            speechRecognizer = recognizer
        }
        recognitionRetried = false
        micWatch?.cancel()
        micMonitor = MicMonitor()
        micStart = .now
        startCapture(retry: false)
        micWatch = Task {
            while session == voiceSession {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
                guard session == voiceSession else { return }
                switch micMonitor.poll(now: micSeconds) {
                case .waiting, .healthy: continue
                case .restart:
                    if !words.isEmpty {
                        voiceFailure("The microphone disconnected. Review the transcript and send it manually.")
                        return
                    }
                    startCapture(retry: true)
                case .unavailable:
                    voiceFailure("No audio from the microphone. Select an input in System Settings → Sound, then try again.")
                    return
                }
            }
        }
    }

    private var micSeconds: Double {
        let elapsed = micStart.duration(to: .now).components
        return Double(elapsed.seconds) + Double(elapsed.attoseconds) / 1e18
    }

    private func startCapture(retry: Bool) {
        let attempt = UUID()
        micAttempt = attempt
        recording = false
        openingMic = true
        audioLevel = 0
        silentSeconds = 0
        status = retry ? "Reconnecting microphone…" : "Starting microphone…"
        if retry {
            microphone.stop()
            feed.replace(nil)
        }
        feed = VoiceFeed()
        nextUtterance()
        microphone.start(feed: feed) { [weak self] level, seconds in
            Task { @MainActor in
                guard let self, attempt == self.micAttempt else { return }
                self.micMonitor.frame(now: self.micSeconds)
                if self.openingMic {
                    self.openingMic = false
                    self.recording = true
                    if !self.busy { self.status = "Listening…" }
                }
                self.trackSpeech((level, seconds), session: self.voiceSession)
            }
        } failed: { [weak self] message in
            Task { @MainActor in
                guard let self, attempt == self.micAttempt else { return }
                self.voiceFailure(message)
            }
        }
    }

    private var utterance = UUID()

    private func nextUtterance(continuing: Bool = false) {
        let id = UUID()
        utterance = id
        if !continuing {
            boundary = SpeechBoundary()
            words = ""
        }
        #if compiler(>=6.2)
        if #available(macOS 26, *), let localLocale {
            transcribeLocal(localLocale, id: id)
            return
        }
        #endif
        guard let recognizer = speechRecognizer else { return }
        let prefix = words.isEmpty ? "" : words + " "
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.contextualStrings = ["Joint Bob", "Bob Master"]
        request.taskHint = .dictation
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = config?.voice == "on-device"
        feed.replace(request)
        recognition?.cancel()
        recognition = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let transcript = result?.bestTranscription.formattedString
            let final = result?.isFinal == true
            let failure = error as NSError?
            Task { @MainActor in
                guard let self, self.utterance == id else { return }
                if let transcript { self.acceptSpeech(prefix + transcript) }
                guard self.utterance == id else { return }
                if let failure {
                    if (self.conversation || continuing) && self.words == prefix.trimmingCharacters(in: .whitespaces) && failure.domain == "kAFAssistantErrorDomain" && failure.code == 1110 {
                        self.submitVoice(self.voiceSession)
                        return
                    }
                    self.conversation = false
                    self.bridge.discardPrepared()
                    self.stopVoice()
                    self.status = "Dictation stopped. \(failure.localizedDescription)"
                } else if final {
                    // A recognizer segment can end during a pause in a longer command.
                    if self.recording, self.finishing == nil, !self.words.isEmpty {
                        self.nextUtterance(continuing: true)
                    } else {
                        self.submitVoice(self.voiceSession)
                    }
                }
            }
        }
    }

    #if compiler(>=6.2)
    @available(macOS 26, *)
    private func transcribeLocal(_ locale: Locale, id: UUID) {
        transcription?.cancel()
        let audio = feed.startStream()
        transcription = Task { [weak self] in
            do {
                let final = try await LocalDictation.transcribe(audio, locale: locale) { [weak self] text in
                    guard let self, utterance == id else { return }
                    acceptSpeech(text)
                }
                guard let self, utterance == id, finishing != nil else { return }
                if final.isEmpty { words = "" }
                else { acceptSpeech(final) }
                if utterance == id { submitVoice(voiceSession) }
            } catch {
                guard let self, utterance == id, !Task.isCancelled else { return }
                voiceFailure("On-device dictation stopped. \(error.localizedDescription)")
            }
        }
    }
    #endif

    // Keep the microphone open for interruptions, but discard recognizer callbacks
    // from playback, including late final transcripts after the speaker goes quiet.
    func guardPlayback(_ reply: String) {
        playbackTask?.cancel()
        spokenReply = reply
        guardingPlayback = true
        playbackTask = Task {
            do {
                repeat { try await Task.sleep(for: .milliseconds(80)) } while speaker.isSpeaking
                try await Task.sleep(for: .milliseconds(500))
            } catch { return }
            guardingPlayback = false
            spokenReply = ""
            if conversation, speechRecognizer != nil || localLocale != nil, words.isEmpty || draft.isEmpty {
                finishing?.cancel()
                finishing = nil
                nextUtterance()
            }
        }
    }

    func acceptSpeech(_ text: String) {
        if pauseReason != nil {
            if VoiceCommand(text) == .end || VoiceCommand(text) == .interrupt { kill() }
            return
        }
        let phrase = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !phrase.isEmpty, phrase != words else { return }
        if guardingPlayback {
            if VoiceCommand.isEcho(phrase, reply: spokenReply) { return }
            let addressed = phrase.range(of: #"^(?:hey )?bob[, ]+\S"#, options: [.regularExpression, .caseInsensitive]) != nil
            guard addressed || VoiceCommand(phrase) == .interrupt || VoiceCommand(phrase) == .end else { return }
            if addressed && VoiceCommand(phrase) == .request {
                playbackTask?.cancel()
                guardingPlayback = false
            }
        }
        if conversation {
            switch VoiceCommand(phrase) {
            case .end: kill(); return
            case .interrupt:
                interrupt()
                draft = ""
                words = phrase
                boundary.wordsChanged()
                return
            default:
                if busy || speaker.isSpeaking { interrupt() }
                if words.isEmpty { result = ""; status = "Listening…" }
            }
        }
        if words.isEmpty {
            do { try bridge.prepare() }
            catch { status = "Could not prepare Joint Bob. \(error.localizedDescription)" }
        }
        recognitionRetried = false
        words = phrase
        draft = phrase
        boundary.wordsChanged()
    }

    private func trackSpeech(_ sample: (level: Float, seconds: Double), session: UUID) {
        guard session == voiceSession, recording else { return }
        audioLevel = min(1, sample.level * 5)
        if sample.level == 0 {
            silentSeconds += sample.seconds
            if silentSeconds >= 5 && !busy && words.isEmpty {
                status = "The microphone is silent. Check System Settings → Sound → Input."
            }
        } else {
            if silentSeconds >= 5 && !busy { status = "Listening…" }
            silentSeconds = 0
        }
        guard finishing == nil, !guardingPlayback else { return }
        switch boundary.update(level: sample.level, seconds: sample.seconds, hasWords: !words.isEmpty, continuous: conversation) {
        case .keepListening: break
        case .finish: finishVoice(session)
        case .noSpeech:
            // Some recognizers only deliver the first transcript after endAudio.
            if boundary.speechWithoutWords { finishVoice(session) }
            else { submitVoice(session) }
        }
    }

    private func finishVoice(_ session: UUID) {
        guard session == voiceSession, recording, finishing == nil else { return }
        if !conversation {
            stopCapture()
            recording = false
            audioLevel = 0
        }
        // End the current request in both modes so the recognizer can return
        // its last words before we start listening for the next command.
        feed.replace(nil)
        status = "Finishing…"
        finishing = Task {
            do { try await Task.sleep(for: .seconds(2)) }
            catch { return }
            guard session == voiceSession else { return }
            if words.isEmpty { submitVoice(session) }
            else { voiceFailure("Dictation did not finish. Review the transcript before sending.") }
        }
    }

    private func submitVoice(_ session: UUID) {
        guard session == voiceSession else { return }
        finishing?.cancel()
        finishing = nil
        let hasCommand = !words.isEmpty && !draft.isEmpty
        if conversation, speechRecognizer != nil || localLocale != nil {
            if words.isEmpty && boundary.speechWithoutWords && !busy && !guardingPlayback {
                status = recognitionRetried
                    ? "Heard audio but no words. Check Sound → Input and Bob Master’s voice language."
                    : "No words recognized. Listening again…"
                recognitionRetried = true
            }
            nextUtterance()
            if hasCommand { send() }
        } else if hasCommand { send() }
        else { noTranscript() }
    }

    private func noTranscript() {
        bridge.discardPrepared()
        stopVoice()
        status = boundary.heardAudio
            ? "Heard audio but no words. Check the language in Bob Master settings."
            : "No clear microphone signal. Check System Settings → Sound → Input."
    }

    private func stopCapture() {
        micWatch?.cancel()
        micWatch = nil
        micAttempt = UUID()
        openingMic = false
        microphone.stop()
    }

    private func stopVoice() {
        voiceSession = UUID()
        finishing?.cancel()
        finishing = nil
        stopCapture()
        recording = false
        audioLevel = 0
        feed.replace(nil)
        utterance = UUID()
        recognition?.cancel()
        recognition = nil
        speechRecognizer = nil
        localLocale = nil
        transcription?.cancel()
        transcription = nil
    }

    func checkPermissions() {
        let microphone = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        let speech = installedLocale != nil ? "on device" : (SFSpeechRecognizer.authorizationStatus() == .authorized ? "allowed" : "needed")
        accessibilityAllowed = AXIsProcessTrusted()
        permissionStatus = "Microphone \(microphone ? "allowed" : "needed") · Speech \(speech) · Accessibility \(accessibilityAllowed ? "allowed" : "needed") · Screen Recording \(CGPreflightScreenCaptureAccess() ? "allowed" : "optional")"
    }

    func requestAccessibility() {
        let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
        if !AXIsProcessTrusted() { _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary) }
        checkPermissions()
        openAccessibility(trusted: accessibilityAllowed, open: NSWorkspace.shared.open)
    }

    func openAccessibility(trusted: Bool, open: (URL) -> Bool) {
        let privacy = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!
        if !open(privacy) {
            status = "Open System Settings → Privacy & Security → Accessibility."
        } else if trusted && !busy {
            status = "Bob Master already has Accessibility access."
        }
    }
}

@MainActor struct MasterView: View {
    @ObservedObject var model: MasterModel
    let dismiss: () -> Void
    let resize: (CGSize) -> Void
    @FocusState private var focus: Bool

    var body: some View {
        VStack(spacing: 8) {
            VoicePanelHeader(model: model, dismiss: dismiss)
            Text(model.guardingPlayback ? "Speaking · Say “Bob, stop” to interrupt" : "Planner · " + model.plannerLabel)
                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
            if !model.historyWarning.isEmpty { Text(model.historyWarning).font(.caption).foregroundStyle(.orange) }
            if !model.hotKeyWarning.isEmpty {
                Text(model.hotKeyWarning).font(.caption).foregroundStyle(.orange)
            }
            if !model.needsAccessibility && !model.permissionStatus.isEmpty {
                Text(model.permissionStatus).font(.caption).foregroundStyle(.secondary)
                Button(model.accessibilityAllowed ? "Open Accessibility Settings" : "Request Accessibility", action: model.requestAccessibility)
            }
            if let reason = model.pauseReason {
                Text(reason).fixedSize(horizontal: false, vertical: true)
                HStack {
                    Button("Cancel", action: model.kill)
                    if model.needsAccessibility {
                        Button("Open Accessibility", action: model.requestAccessibility)
                    }
                    if model.choosingTab {
                        Button("Open new tab", action: model.openNewTab)
                    }
                    if model.needsJointBob {
                        Button("Open sign-in", action: model.openSignIn)
                    }
                    Button("Resume", action: model.resumeAutomation)
                }
            } else if let pending = model.pending {
                VStack(spacing: 6) {
                    Text(pending.approvalQuestion)
                        .fontWeight(.semibold)
                    let request = pending.canRememberApproval ? nil : pending.goal
                    let details = [pending.control, pending.value, request].compactMap { $0 }.map { String(reflecting: $0) }.joined(separator: " · ")
                    ViewThatFits(in: .vertical) {
                        Text(details).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        ScrollView { Text(details).textSelection(.enabled) }.frame(height: 100)
                    }.frame(maxHeight: 100)
                    HStack {
                        Button("Cancel") { model.resolveApproval(false) }
                        Button(pending.canRememberApproval ? "Allow once" : "Confirm once") { model.resolveApproval(true) }
                        if pending.canRememberApproval {
                            Button("Always allow") { model.resolveApproval(true, remember: true) }
                                .help("Remember this read permission. Reset from the Bob menu.")
                        }
                    }
                }
            }
            if model.typing {
                HStack {
                    TextField("Type a command", text: $model.draft).focused($focus).onSubmit(model.send)
                    Button {
                        let editor = focus ? NSApp.keyWindow?.firstResponder as? NSTextView : nil
                        model.pasteCommand(from: .general, editor: editor)
                        focus = true
                    } label: {
                        Image(systemName: "doc.on.clipboard")
                    }.help("Paste").accessibilityLabel("Paste")
                    Button("Send", action: model.send).disabled(model.busy || model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                if !model.lastRun.isEmpty {
                    HStack {
                        TextField("Name the last run", text: $model.workflowName)
                        Button("Save workflow", action: model.remember)
                            .disabled(model.busy || model.workflowName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            } else if !model.draft.isEmpty {
                Text(model.draft).font(.callout).lineLimit(3).textSelection(.enabled)
                    .accessibilityLabel("Transcript")
            }
            if !model.result.isEmpty {
                ViewThatFits(in: .vertical) {
                    Text(model.result).font(.callout).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    ScrollView { Text(model.result).font(.callout).textSelection(.enabled) }.frame(height: 144)
                }.frame(maxHeight: 144)
            }
            if model.status != "Ready" || model.result.isEmpty {
                Text(model.status).font(.caption.weight(.medium)).foregroundStyle(.secondary).lineLimit(3)
            }
            MasterVoicePanel(model: model, typing: $model.typing)
        }
        .multilineTextAlignment(.center)
        .padding(12)
        .frame(width: 392)
        .fixedSize(horizontal: false, vertical: true)
        .background {
            GeometryReader { geometry in
                Color.clear.onAppear { resize(geometry.size) }
                    .onChange(of: geometry.size) { resize($0) }
            }
        }
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24))
        .overlay { RoundedRectangle(cornerRadius: 24).strokeBorder(.primary.opacity(0.1)) }
        .onChange(of: model.typing) { enabled in
            if enabled && NSApp.delegate is MasterApp {
                NSApp.activate(ignoringOtherApps: true)
                NSApp.windows.first(where: { $0 is VoiceOverlayWindow })?.makeKey()
                focus = true
            }
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didActivateApplicationNotification)) { _ in
            if !model.permissionStatus.isEmpty { model.checkPermissions() }
        }
        .onExitCommand(perform: dismiss)
    }
}

@MainActor final class MasterApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let model: MasterModel
    private let hotKeys = MasterHotKeys()
    private var panel: NSPanel?
    private var statusItem: NSStatusItem?

    private let statusFile: URL
    private let script: String
    private let release: String

    init(model: MasterModel, bridge: MasterBridge, bridgeVersion: String) {
        // The same Mac binary can serve several Joint Bob releases.
        self.release = bridgeVersion
        self.script = bridge.script
        self.model = model
        self.statusFile = URL(fileURLWithPath: bridge.dataDirectory).appendingPathComponent("bob-master-shortcuts.json")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        Task {
            let current = NSRunningApplication.current
            let others = NSRunningApplication.runningApplications(withBundleIdentifier: "com.joint-bob.master")
                .filter { $0.processIdentifier != current.processIdentifier }
            // Only the newest launch may take over the global shortcuts.
            let started = current.launchDate ?? .distantPast
            for other in others {
                let date = other.launchDate ?? .distantPast
                if date > started || (date == started && other.processIdentifier > current.processIdentifier) {
                    quit()
                    return
                }
            }
            for other in others { other.terminate() }
            for _ in 0..<30 {
                if others.allSatisfy({ $0.isTerminated }) {
                    setup()
                    return
                }
                do { try await Task.sleep(for: .milliseconds(100)) }
                catch { quit(); return }
            }
            quit()
        }
    }

    private func setup() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "Bob"
        let icon = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
        icon.size = NSSize(width: 18, height: 18)
        item.button?.image = icon
        item.button?.imagePosition = .imageLeading
        item.button?.toolTip = "Bob Master"
        let menu = NSMenu()
        menu.addItem(withTitle: "Bob Master v\(release)", action: nil, keyEquivalent: "")
        menu.addItem(.separator())
        for (title, action) in [("Open Bob Master", #selector(show)), ("Listen", #selector(listen)), ("Permissions", #selector(permissions)), ("Allow an app…", #selector(allowApp)), ("Reset saved approvals", #selector(resetApprovals)), ("Mute or unmute microphone", #selector(mute)),
                                ("Stop Bob Master", #selector(stop)), ("Hide Bob Master", #selector(hide)), ("Quit Bob Master", #selector(quit))] {
            let entry = NSMenuItem(title: title, action: action, keyEquivalent: "")
            entry.target = self
            menu.addItem(entry)
        }
        item.menu = menu
        statusItem = item
        hotKeys.onPress = { [weak self] id in
            switch id {
            case 1: self?.listen()
            case 2: self?.mute()
            case 3: self?.stop()
            default: break
            }
        }
        model.onConfig = { [weak self, weak menu] config in
            menu?.item(withTitle: "Allow an app…")?.isHidden = config.allowAllApps
            self?.register([config.shortcuts.show, config.shortcuts.mute, config.shortcuts.kill])
        }
        register(["ctrl+option+b", "ctrl+option+m", "ctrl+option+escape"])
        show()
    }

    private func register(_ chords: [String]) {
        let failed = hotKeys.configure(chords)
        model.hotKeyWarning = failed.isEmpty ? "" : "Shortcuts unavailable: \(failed.joined(separator: ", ")). Use the Bob menu."
        do {
            let status = try JSONSerialization.data(withJSONObject: ["release": release, "script": script, "pid": ProcessInfo.processInfo.processIdentifier, "failed": failed, "show": chords[0]])
            try status.write(to: statusFile, options: .atomic)
        } catch { NSLog("Could not save Bob Master shortcut status: %@", error.localizedDescription) }
    }

    @objc private func listen() {
        present()
        model.startVoiceCommand()
    }

    @objc private func resetApprovals() {
        present()
        model.resetApprovals()
    }

    @objc private func allowApp() {
        model.kill()
        let picker = NSOpenPanel()
        picker.allowedContentTypes = [.application]
        picker.directoryURL = URL(fileURLWithPath: "/Applications")
        picker.prompt = "Allow app"
        picker.message = "Allow Bob Master to work in this app. You decide when to share window text and allow actions."
        NSApp.activate(ignoringOtherApps: true)
        picker.begin { [weak self] result in
            guard let self, result == .OK, let url = picker.url else { return }
            self.present()
            Task { await self.model.allowApp(url) }
        }
    }

    @objc private func permissions() {
        show()
        model.checkPermissions()
    }

    @objc private func show() {
        present()
        model.refresh()
    }

    private func present() {
        if panel == nil {
            let window = VoiceOverlayWindow(model: model) { [weak self] in self?.hide() }
            window.title = "Bob Master"
            window.isOpaque = false
            window.backgroundColor = .clear
            window.hasShadow = true
            window.isFloatingPanel = true
            window.hidesOnDeactivate = false
            window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            window.delegate = self
            if let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? NSScreen.main {
                let frame = screen.visibleFrame
                window.setFrameOrigin(NSPoint(x: frame.midX - window.frame.width / 2, y: frame.minY + 34))
            }
            panel = window
        }
        panel?.orderFrontRegardless()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        show()
        return true
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool { sender.orderOut(nil); model.kill(); return false }
    @objc private func mute() { model.toggleMute() }
    @objc private func stop() { model.kill() }
    @objc private func hide() { model.kill(); panel?.orderOut(nil) }
    @objc private func quit() { model.kill(); NSApplication.shared.terminate(nil) }
}

@main struct BobMaster {
    @MainActor static func main() {
        let args = CommandLine.arguments
        if args == [args[0], "--self-test"] {
            Task { @MainActor in await selfTest(); exit(0) }
            dispatchMain()
        }
        installEditMenu()
        if args == [args[0], "--panel-test"] {
            let app = NSApplication.shared
            app.setActivationPolicy(.prohibited)
            Task { @MainActor in await testOverlay(); exit(0) }
            app.run()
            return
        }
        start(args)
    }

    // This menu-bar app has no storyboard to install AppKit's text editing commands.
    @MainActor private static func installEditMenu() {
        let main = NSMenu()
        main.addItem(withTitle: "Bob Master", action: nil, keyEquivalent: "").submenu = NSMenu()
        let edit = NSMenu(title: "Edit")
        main.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        NSApplication.shared.mainMenu = main
    }

    @MainActor private static func testOverlay() async {
        let bridge = MasterBridge(node: "/bin/false", script: "", dataDirectory: "")
        let model = MasterModel(bridge: bridge, bobURL: URL(string: "http://localhost")!)
        for trusted in [true, false] {
            var opened = false
            model.openAccessibility(trusted: trusted, open: { url in
                opened = url.absoluteString.hasSuffix("Privacy_Accessibility")
                return true
            })
            precondition(opened)
        }
        model.permissionStatus = ""
        model.busy = true
        var trusted = false
        let search = Step(kind: "browser", target: "https://www.youtube.com/results?search_query=dogs", control: nil, value: nil, ifMissing: nil)
        let sheet = Step(kind: "exportLinks", target: "com.microsoft.Excel", control: nil, value: nil, ifMissing: nil, goal: "Newest videos")
        try! await model.prepareAccess([search], trusted: { false })
        let blocked = Task { @MainActor in try await model.prepareAccess([search, sheet], trusted: { trusted }) }
        try! await Task.sleep(for: .milliseconds(150))
        precondition(model.needsAccessibility && model.pauseReason != nil && model.result.isEmpty)
        model.resumeAutomation()
        try! await Task.sleep(for: .milliseconds(150))
        precondition(model.needsAccessibility && model.pauseReason != nil)
        trusted = true
        model.resumeAutomation()
        try! await blocked.value
        precondition(!model.needsAccessibility && model.pauseReason == nil)
        let selectExisting = Task { @MainActor in try await model.chooseTab("Select a tab") }
        try! await Task.sleep(for: .milliseconds(120))
        precondition(model.choosingTab && model.pauseReason != nil)
        model.resumeAutomation()
        let newTab = try! await selectExisting.value
        precondition(!newTab && !model.choosingTab)
        model.mouseTakeover()
        var acted = false
        let waiting = Task { @MainActor in try await model.checkpoint(false); acted = true }
        try! await Task.sleep(for: .milliseconds(150))
        precondition(!acted && model.pauseReason != nil)
        model.resumeAutomation()
        try! await waiting.value
        precondition(acted)
        let signIn = Task { @MainActor in try await model.checkpoint(true) }
        try! await Task.sleep(for: .milliseconds(150))
        precondition(model.pauseReason != nil)
        signIn.cancel()
        model.kill()
        do { _ = try await signIn.value; preconditionFailure("Cancelled handoff continued") } catch {}
        var closed = false
        let window = VoiceOverlayWindow(model: model) { closed = true }
        window.alphaValue = 0
        window.orderFrontRegardless()
        try! await Task.sleep(for: .milliseconds(350))
        let initial = window.frame
        precondition(window.styleMask.contains(.nonactivatingPanel))
        precondition(window.isMovableByWindowBackground && initial.height > 70)
        model.draft = "I want you to open my Safari browser and navigate to YouTube"
        model.result = String(repeating: "A longer reply needs to wrap above the voice controls. ", count: 4)
        try! await Task.sleep(for: .milliseconds(350))
        precondition(window.frame.height > initial.height + 40, "Panel did not grow with transcript and reply")
        precondition(window.frame.height >= window.contentView!.fittingSize.height - 1)
        model.typing = true
        model.lastRun = [Step(kind: "open", target: "Notes", control: nil, value: nil, ifMissing: nil)]
        try! await Task.sleep(for: .milliseconds(350))
        precondition(window.frame.height >= window.contentView!.fittingSize.height - 1, "Typed controls overflowed")
        precondition(NSApp.mainMenu?.item(withTitle: "Edit")?.submenu?.item(withTitle: "Paste")?.keyEquivalent == "v", "Missing Paste shortcut")
        let originalDraft = model.draft
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        board.setString("tulips & roses", forType: .string)
        let editor = NSTextView()
        editor.string = "Find flowers"
        editor.setSelectedRange(NSRange(location: 5, length: 7))
        model.pasteCommand(from: board, editor: editor)
        precondition(editor.string == "Find tulips & roses")
        model.draft = ""
        model.pasteCommand(from: board, editor: nil)
        precondition(model.draft == "tulips & roses")
        model.draft = originalDraft
        model.conversation = true
        model.guardPlayback("Skydive is a new app. Stop motion is another example.")
        model.acceptSpeech("Sky dive is")
        model.acceptSpeech("Skydive is")
        model.acceptSpeech("Stop")
        precondition(model.draft == "I want you to open my Safari browser and navigate to YouTube" && model.guardingPlayback)
        try! await Task.sleep(for: .milliseconds(850))
        precondition(!model.guardingPlayback)
        model.guardPlayback("Here are the results.")
        model.acceptSpeech("Bob, stop")
        precondition(model.draft.isEmpty && model.conversation)
        model.acceptSpeech("Bob, open my inbox")
        precondition(model.draft.localizedCaseInsensitiveContains("open my inbox"))
        try! await Task.sleep(for: .milliseconds(850))
        model.acceptSpeech("Open my inbox")
        precondition(model.draft == "Open my inbox")
        model.acceptSpeech("Stop")
        precondition(model.conversation && model.draft.isEmpty)
        model.acceptSpeech("Stop listening")
        precondition(!model.conversation)
        let script = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: script) }
        let fixture = #"""
        read -r input || :
        case "$input" in
          *navigate*) reply=unavailable ;;
          *workspace*)
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"bob","target":"navigate","value":"project Fixture"}]}'
            exit ;;
          *review*)
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"shortcut","target":"Fixture only"}]}'
            exit ;;
          *sketch*)
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"operate","goal":"find boats","target":"com.test.Sketch"}],"config":{"planner":"fixture","plannerKey":"test","voice":"off","language":"en-US","allowAllApps":false,"allowedApps":["com.test.Sketch"],"speak":false,"readInbox":false,"shortcuts":{"show":"ctrl+option+b","mute":"ctrl+option+m","kill":"ctrl+option+escape"}}}'
            exit ;;
          *slow*) sleep 0.5; reply=Late ;;
          *) reply=Fresh ;;
        esac
        printf 'BOB_MASTER %s {"reply":"%s"}\n' "$2" "$reply"
        """#
        try! fixture.write(to: script, atomically: true, encoding: .utf8)
        let call = MasterModel(bridge: MasterBridge(node: "/bin/sh", script: script.path, dataDirectory: ""), bobURL: URL(string: "http://localhost")!)
        call.draft = "workspace"
        call.send()
        try! await Task.sleep(for: .milliseconds(500))
        precondition(call.busy && call.needsJointBob && call.pauseReason != nil && call.result.isEmpty)
        call.kill()
        precondition(!call.needsJointBob && !call.busy)
        call.conversation = true
        call.acceptSpeech("slow")
        call.send()
        try! await Task.sleep(for: .milliseconds(80))
        precondition(call.busy)
        call.acceptSpeech("next")
        precondition(!call.busy && call.conversation)
        call.send()
        try! await Task.sleep(for: .milliseconds(700))
        precondition(call.result == "Fresh" && !call.busy && call.conversation)
        call.acceptSpeech("sketch")
        call.send()
        for _ in 0..<100 where call.pending == nil && call.busy {
            try! await Task.sleep(for: .milliseconds(20))
        }
        precondition(call.pending?.kind == "inspect" && call.pending?.control == "fixture", "Missing inspection confirmation: " + call.status)
        call.kill()
        precondition(call.pending == nil && !call.busy && call.lastRun.isEmpty)
        for _ in 0..<2 {
            call.draft = "review"
            call.send()
            for _ in 0..<100 where call.pending == nil && call.busy {
                try! await Task.sleep(for: .milliseconds(20))
            }
            precondition(call.pending?.kind == "shortcut" && call.busy, "Missing one-time shortcut confirmation: " + call.status)
            call.resolveApproval(false)
            try! await Task.sleep(for: .milliseconds(100))
            precondition(call.pending == nil && !call.busy && call.lastRun.isEmpty)
        }
        window.cancelOperation(nil)
        precondition(closed)
        window.orderOut(nil)
        let fixtureImage = NSImage(size: NSSize(width: 840, height: 240))
        fixtureImage.lockFocus()
        NSColor.white.setFill()
        NSRect(origin: .zero, size: fixtureImage.size).fill()
        let font: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 52), .foregroundColor: NSColor.black]
        ("Search projects" as NSString).draw(at: NSPoint(x: 40, y: 120), withAttributes: font)
        ("Password" as NSString).draw(at: NSPoint(x: 40, y: 30), withAttributes: font)
        fixtureImage.unlockFocus()
        let sample = fixtureImage.cgImage(forProposedRect: nil, context: nil, hints: nil)!
        let labels = try! VisualLabel.recognize(sample, window: CGRect(origin: .zero, size: fixtureImage.size))
        precondition(labels.contains { $0.text.localizedCaseInsensitiveContains("Search") && $0.frame.midY < 120 },
                     "Did not locate the search label in the synthetic image")
        precondition(!labels.contains { $0.text.localizedCaseInsensitiveContains("Password") })
        print("On-device window text checks passed")
        print("Voice overlay checks passed")
    }

    @MainActor private static func selfTest() async {
        precondition(HotKeyChord.parse("ctrl+option+b") != nil)
        precondition(HotKeyChord.parse("ctrl+option+8") != nil)
        precondition(HotKeyChord.parse("ctrl+option+shift+b") != nil)
        precondition(HotKeyChord.parse("ctrl+ctrl+b") == nil)
        var uploads = PageExcerpt(resultHost: "www.youtube.com", collectDates: true)
        uploads.append("Older", address: "https://www.youtube.com/watch?v=a")
        uploads.append("2mo ago", address: nil)
        uploads.append("Fresh", address: "https://www.youtube.com/watch?v=b")
        uploads.append("3 hours ago", address: nil)
        uploads.append("1 minute ago", address: "https://www.youtube.com/watch?v=c")
        uploads.append("Weekend", address: "https://www.youtube.com/watch?v=d")
        uploads.append("1.2K views · 2 days ago", address: nil)
        uploads.append("Short", address: "https://www.youtube.com/shorts/b")
        let sorted = uploads.newestFirst()
        precondition(sorted.links.map(\.title) == ["Fresh", "Weekend", "Older"])
        precondition(sorted.links.first?.uploaded == "3 hours ago")
        let fixture = URL(fileURLWithPath: "/Applications/Test Player.app")
        precondition(Desktop.matches("test player", app: fixture))
        precondition(!Desktop.matches("test", app: fixture))
        let manifest = URL(string: "https://art.example/manifest.json")!
        precondition(Desktop.sameSite(manifest, destination: URL(string: "https://art.example/")!))
        for other in ["https://art.example:9000/", "https://art.example/page", "https://art.example/?q=1",
                      "https://art.example.evil.test/", "http://art.example/", "https://art.example/#settings"] {
            precondition(!Desktop.sameSite(manifest, destination: URL(string: other)!))
        }
        let node = URL(string: "http://127.0.0.1:8790")!
        precondition(MasterModel.matchesWebApp(URL(string: "http://localhost:8790/manifest.webmanifest")!, node: node))
        precondition(!MasterModel.matchesWebApp(URL(string: "http://localhost:8791/manifest.webmanifest")!, node: node))
        precondition(!MasterModel.matchesWebApp(URL(string: "http://example.org:8790/manifest.webmanifest")!, node: node))
        let navigation = Step(kind: "bob", target: "navigate", control: nil, value: "project A + B & 研究 #42%", ifMissing: nil)
        let link = try! Desktop(bobURL: URL(string: "https://example.org/")!, allowedApps: []).jointBobLink(navigation)
        precondition(link.query == nil && link.fragment?.removingPercentEncoding == "bob-master=project A + B & 研究 #42%")
        precondition(link.absoluteString.contains("%2B") && link.absoluteString.contains("%26"))
        let desktop = Desktop(bobURL: URL(string: "file:///Applications")!, allowedApps: [])
        precondition((try? desktop.jointBobLink(navigation)) == nil)
        let restricted = Step(kind: "expect", target: "com.example.fixture", control: "Apply", value: nil, ifMissing: nil)
        do {
            _ = try await desktop.execute(restricted) { _ in preconditionFailure("Invalid request reached approval") }
            preconditionFailure("Expected desktop request to fail")
        } catch { precondition(error.localizedDescription.contains("Settings → Bob Master")) }
        precondition(Desktop.isMessageList("Message List"))
        precondition(Desktop.isMessageList("Inbox messages"))
        precondition(!Desktop.isMessageList("Folder list"))
        precondition(!Desktop.isMessageList("Message body"))
        precondition(Desktop.visibleSummaries(["One", "Unread, Two", "Three"], unread: true) == ["Unread, Two"])
        precondition(Desktop.visibleSummaries(["Read email"], unread: true).isEmpty)
        let suite = "BobMasterTest-" + UUID().uuidString
        let settings = UserDefaults(suiteName: suite)!
        defer { settings.removePersistentDomain(forName: suite) }
        let approvals = SavedApprovals(defaults: settings, directory: "/test")
        let outlook = Step(kind: "inbox", target: "outlook", control: nil, value: nil, ifMissing: nil, unread: true)
        precondition(!approvals.contains(outlook))
        approvals.allow(outlook)
        precondition(SavedApprovals(defaults: settings, directory: "/test").contains(outlook))
        precondition(!SavedApprovals(defaults: settings, directory: "/other").contains(outlook))
        precondition(!approvals.contains(Step(kind: "inbox", target: "mail", control: nil, value: nil, ifMissing: nil)))
        let original = Step(kind: "set", target: "com.test", control: "note", value: "one", ifMissing: nil)
        approvals.allow(original)
        precondition(!approvals.contains(original), "A field change must ask again")
        for (kind, label) in [("press", "Send"), ("press", "Delete"), ("click", "Buy"),
                              ("returnKey", "Message"), ("confirm", "Continue"), ("shortcut", "Daily routine")] {
            let action = Step(kind: kind, target: "com.test", control: label, value: nil, ifMissing: nil)
            approvals.allow(action)
            precondition(!approvals.contains(action), "An action approval was reused")
        }
        precondition(!approvals.contains(Step(kind: "set", target: "com.test", control: "note", value: "two", ifMissing: nil)))
        let inspection = Step(kind: "inspect", target: "com.example.App", control: "model", value: nil, ifMissing: nil, goal: "source-A")
        approvals.allow(inspection)
        var otherSource = inspection
        otherSource.goal = "source-B"
        precondition(approvals.contains(inspection) && !approvals.contains(otherSource))
        approvals.reset()
        precondition(!approvals.contains(outlook) && !approvals.contains(original))
        let discovered = await DesktopApp.available(nil, text: "Read the visible text in Calendar", lastApp: nil)
        precondition(discovered.contains { $0.id == "com.apple.iCal" }, "Could not discover Calendar")
        let audioFormat = AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1)!
        let buffer = AVAudioPCMBuffer(pcmFormat: audioFormat, frameCapacity: 1024)!
        buffer.frameLength = 1024
        buffer.floatChannelData![0].update(repeating: 0.05, count: 1024)
        let measured = VoiceMeter().read(buffer)!
        precondition(measured.level > 0.04 && measured.seconds > 0.06)
        let meter = VoiceMeter()
        buffer.frameLength = 400
        precondition(meter.read(buffer) == nil)
        buffer.floatChannelData![0].update(repeating: 0, count: 400)
        precondition(meter.read(buffer)!.level > 0.03)
        let stereo = AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 2)!
        let two = AVAudioPCMBuffer(pcmFormat: stereo, frameCapacity: 1024)!
        two.frameLength = 1024
        for channel in 0..<2 {
            two.floatChannelData![channel].update(repeating: 0, count: 1024)
            two.floatChannelData![1 - channel].update(repeating: 0.008, count: 1024)
            let mono = VoiceInput(format: stereo).speechBuffer(two)
            precondition(mono.format.channelCount == 1 && mono.frameLength == two.frameLength)
            precondition(VoiceMeter().read(mono)!.level >= 0.0079)
        }
        precondition(DesktopApp.mentioned("Microsoft Excel", in: "Save these links in excel"))
        precondition(DesktopApp.mentioned("Microsoft Excel", in: "put them in exccel"))
        precondition(DesktopApp.mentioned("Tables", in: "save results to Tablles"))
        precondition(!DesktopApp.mentioned("Microsoft Excel", in: "read my calendar"))
        let allApps = Desktop(bobURL: desktop.bobURL, allowedApps: [], allowAllApps: true)
        precondition(allApps.permits("com.microsoft.Excel") && !desktop.permits("com.microsoft.Excel"))
        var monitor = MicMonitor()
        precondition(monitor.poll(now: 2) == .waiting)
        precondition(monitor.poll(now: 3) == .restart)
        precondition(monitor.poll(now: 6) == .unavailable)
        var live = MicMonitor()
        for tick in 1...60 {
            live.frame(now: Double(tick))
            precondition(live.poll(now: Double(tick)) == .healthy)
        }
        precondition(live.poll(now: 63) == .restart)
        live.frame(now: 64)
        precondition(live.poll(now: 64) == .healthy)
        for continuous in [false, true] {
            var distant = SpeechBoundary()
            _ = distant.update(level: 0.001, seconds: 0.5, hasWords: false, continuous: continuous)
            distant.wordsChanged()
            for _ in 0..<240 {
                precondition(distant.update(level: 0.009, seconds: 0.05, hasWords: true, continuous: continuous) == .keepListening)
            }
            precondition(distant.update(level: 0.001, seconds: 1.4, hasWords: true, continuous: continuous) == .finish)
        }
        var delayed = SpeechBoundary()
        for _ in 0..<110 {
            precondition(delayed.update(level: 0.05, seconds: 0.05, hasWords: false, continuous: true) == .keepListening)
        }
        precondition(delayed.update(level: 0, seconds: 1.4, hasWords: false, continuous: true) == .noSpeech)
        var unrecognized = SpeechBoundary()
        precondition(unrecognized.update(level: 0.08, seconds: 1, hasWords: false, continuous: true) == .keepListening)
        precondition(unrecognized.update(level: 0, seconds: 4, hasWords: false, continuous: true) == .noSpeech)
        var voice = SpeechBoundary()
        precondition(voice.update(level: 0, seconds: 1.2, hasWords: false) == .keepListening)
        precondition(voice.update(level: 0.05, seconds: 1, hasWords: true) == .keepListening)
        precondition(voice.update(level: 0, seconds: 0.3, hasWords: true) == .keepListening)
        precondition(voice.update(level: 0, seconds: 0.7, hasWords: true) == .keepListening)
        precondition(voice.update(level: 0.05, seconds: 2, hasWords: true) == .keepListening)
        voice.wordsChanged()
        precondition(voice.update(level: 0, seconds: 1.4, hasWords: true) == .finish)
        var callBoundary = SpeechBoundary()
        precondition(callBoundary.update(level: 0, seconds: 0.5, hasWords: true, continuous: true) == .keepListening)
        precondition(callBoundary.update(level: 0, seconds: 0.31, hasWords: true, continuous: true) == .finish)
        var silence = SpeechBoundary()
        precondition(silence.update(level: 0, seconds: 9, hasWords: false) == .noSpeech)
        var idle = SpeechBoundary()
        precondition(idle.update(level: 0, seconds: 38, hasWords: false, continuous: true) == .keepListening)
        idle.wordsChanged()
        precondition(idle.update(level: 0.04, seconds: 0.2, hasWords: true, continuous: true) == .keepListening)
        var room = SpeechBoundary()
        precondition(room.update(level: 0.04, seconds: 2, hasWords: false) == .keepListening)
        precondition(room.heardAudio && !silence.heardAudio)
        room.wordsChanged()
        precondition(room.update(level: 0.04, seconds: 1, hasWords: true) == .keepListening)
        room.wordsChanged()
        precondition(room.update(level: 0.04, seconds: 1, hasWords: true) == .keepListening)
        precondition(room.update(level: 0.04, seconds: 1.5, hasWords: true) == .keepListening)
        let safari = try! JSONDecoder().decode(Step.self, from: Data(#"{"kind":"browser","target":"https://www.youtube.com/","browser":"safari"}"#.utf8))
        precondition(safari.browser == .safari)
        precondition(safari.progress.contains("Safari") && safari.progress.contains("youtube.com"))
        let restored = try! JSONDecoder().decode(Step.self, from: JSONEncoder().encode(safari))
        precondition(restored.browser == .safari)
        precondition(MasterModel.nameToRemember("Remember that as Study time.") == "Study time")
        precondition(MasterModel.nameToRemember("Open Notes") == nil)
        precondition(VoiceCommand("Stop!") == .interrupt)
        precondition(VoiceCommand("Stop listening.") == .end)
        precondition(VoiceCommand("Start conversation mode") == .start)
        precondition(VoiceCommand("Stopwatch") == .request)
        precondition(VoiceCommand.isEcho("Opened YouTube", reply: "Opened YouTube in Safari."))
        precondition(!VoiceCommand.isEcho("Open Notes", reply: "Opened YouTube in Safari."))
        precondition(Step.Browser.chrome.bundleID == "com.google.Chrome")
        let shortcut = Step(kind: "shortcut", target: "Focus & Music", control: nil, value: nil, ifMissing: nil)
        do {
            _ = try await desktop.execute(shortcut) { _ in false }
            preconditionFailure("Declined shortcut ran")
        } catch is CancellationError {} catch { preconditionFailure("Shortcut did not ask for approval") }
        let inbox = Step(kind: "inbox", target: "outlook", control: nil, value: nil, ifMissing: nil, unread: true)
        do {
            _ = try await desktop.execute(inbox) { _ in false }
            preconditionFailure("Declined mail request ran")
        } catch is CancellationError {} catch { preconditionFailure("Inbox did not ask for approval") }
        let a = AppControl(role: "AXButton", label: "Find", actions: ["press"], state: nil)
        let b = AppControl(role: "AXButton", label: "Cancel", actions: ["press"], state: nil)
        let route = RouteAction(kind: "press", role: a.role, label: a.label, state: a.state)
        precondition(route.resolve([b, a], value: nil)?.index == 1)
        precondition(route.resolve([a, a], value: nil) == nil)
        precondition(route.resolve([b], value: nil) == nil)
        precondition(route.resolve([.init(role: a.role, label: a.label, actions: [], state: "disabled")], value: nil) == nil)
        let visual = VisualLabel(text: "Find", frame: CGRect(x: 50, y: 70, width: 40, height: 20))
        precondition(visual.matches([visual]))
        precondition(!visual.matches([visual, visual]))
        precondition(!visual.matches([.init(text: "Find", frame: visual.frame.offsetBy(dx: 40, dy: 0))]))
        precondition(VisualLabel.project(CGRect(x: 0.25, y: 0.5, width: 0.5, height: 0.25),
                                         into: CGRect(x: -200, y: 100, width: 400, height: 200)) == CGRect(x: -100, y: 150, width: 200, height: 50))
        precondition(AppControl.sensitive(["Password", "Sign in"]))
        precondition(AppControl.sensitive(["API_KEY"]))
        precondition(!AppControl.sensitive(["Search", "Find"]))
        precondition(AppControl.commands["shell"] == nil)
        await testBridge()
        let received = await MasterHotKeys().testEventDelivery()
        precondition(received, "The application must receive its registered shortcut event")
        print("Bob Master native checks passed")
    }

    @MainActor private static func testBridge() async {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
            defer { try? FileManager.default.removeItem(at: directory) }
            // Hosted runners may not have a registered browser. Test discovery against a local bundle.
            let app = directory.appendingPathComponent("Google Chrome.app")
            let contents = app.appendingPathComponent("Contents")
            try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
            let info: [String: Any] = ["CFBundleIdentifier": Step.Browser.chrome.bundleID,
                                       "CFBundleURLTypes": [["CFBundleURLSchemes": ["http", "https"]]]]
            let plist = try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
            try plist.write(to: contents.appendingPathComponent("Info.plist"))
            let matches = DesktopApp.matching([app], text: "Inside the open Chrome click Profiles", front: nil, lastApp: nil, all: true)
            precondition(matches.count == 1 && matches[0].browser, "Browser toolbar unavailable")
            let script = directory.appendingPathComponent("fixture.sh")
            let fixture = #"""
            cat >/dev/null
            printf '%s\n' 'harness diagnostics' 'BOB_MASTER {"reply":"diagnostic"}'
            printf 'BOB_MASTER %s %s\n' "$2" '{"progress":"Planning…"}' "$2" '{"reply":"Ready"}'
            """#
            try fixture.write(to: script, atomically: true, encoding: .utf8)
            let bridge = MasterBridge(node: "/bin/sh", script: script.path, dataDirectory: directory.path)
            try bridge.prepare()
            try await Task.sleep(for: .milliseconds(150))
            var progress: [String] = []
            let reply = try await bridge.request(.init(op: "plan", text: "Open a browser"), onProgress: { progress.append($0) })
            precondition(reply.reply == "Ready" && progress == ["Planning…"])
            try "cat >/dev/null; sleep 10 & wait".write(to: script, atomically: true, encoding: .utf8)
            let started = ContinuousClock.now
            do {
                _ = try await bridge.request(.init(op: "config"))
                preconditionFailure("Expected the companion watchdog to end a stalled request")
            } catch {
                precondition(error.localizedDescription.contains("stopped waiting"))
                precondition(started.duration(to: .now) < .seconds(10))
            }
        } catch { preconditionFailure("Companion stream check failed: \(error.localizedDescription)") }
    }

    @MainActor private static func start(_ args: [String]) {
        let defaults = UserDefaults.standard
        let supplied = args.count == 5 || args.count == 6
        let launch = supplied ? Array(args.dropFirst()) : defaults.stringArray(forKey: "launchConfiguration")
        guard let launch, (4...5).contains(launch.count), let bobURL = URL(string: launch[2]),
              ["http", "https"].contains(bobURL.scheme ?? ""), bobURL.host != nil,
              bobURL.user == nil, bobURL.password == nil,
              FileManager.default.isExecutableFile(atPath: launch[0]), FileManager.default.isReadableFile(atPath: launch[1]) else {
            let alert = NSAlert()
            alert.messageText = "Open Bob Master from Joint Bob"
            alert.informativeText = "Choose Settings → Bob Master → Open Bob Master to reconnect the companion."
            alert.runModal()
            return
        }
        if supplied { defaults.set(launch, forKey: "launchConfiguration") }
        let bridge = MasterBridge(node: launch[0], script: launch[1], dataDirectory: launch[3])
        let version = launch.count == 5 ? launch[4] : Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as! String
        let delegate = MasterApp(model: MasterModel(bridge: bridge, bobURL: bobURL), bridge: bridge, bridgeVersion: version)
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
