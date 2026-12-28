import AppKit
import ApplicationServices
import AVFoundation
import Speech
import SwiftUI
import UniformTypeIdentifiers

// What Bob carries out for a request while the person is still saying it.
@MainActor final class EarlyWork {
    private(set) var steps: [Step] = []
    // What each step did. A page that gave way to a later one of the same website says nothing.
    private var did: [String?] = []
    // Two steps can do the same thing, such as bringing the browser forward. Bob says it once.
    var lines: [String] { did.compactMap { $0 }.reduce(into: []) { if $0.last != $1 { $0.append($1) } } }
    // The question to the planner about a part of the request, and the steps being carried out now.
    var asking: Task<Void, Never>?
    var task: Task<Void, Never>?
    var failed = false
    // The words Bob looked at last, how many words followed each part when Bob asked about it, and how many words
    // the longest part Bob started on has.
    var weighed = ""
    var asked: [String: Int] = [:]
    var reached = 0
    // How often Bob asked the planning model about the request before its end.
    var thoughts = 0
    // The plan of the words so far whose steps Bob started on last, and how many of its steps that took.
    var planned = (words: "", steps: 0)
    private var counted: Set<Int> = []
    // The website the person was looking at as they began to speak, and the browser it is in.
    var looking: (browser: String, site: String)?
    // The text they were dictating as they began.
    var writing: MasterRequest.Writing?
    // How the command before these words scrolled, when it did.
    var scrolled: Step?
    // The commands in the menus of the app in front, once the quick look has read them.
    var menu: (app: String?, commands: [String])?

    // Bob can bring another app forward for the first words, as in "open Notes and write down what this article says".
    // The page the rest is about is still the one the person began with.
    func page(behind front: String?) -> (browser: String, site: String)? {
        steps.isEmpty || front == looking?.browser ? nil : looking
    }

    // Says where the step stands among the others.
    @discardableResult func add(_ step: Step, _ line: String) -> Int {
        // More words of a text took the place of the first ones.
        if let place = steps.firstIndex(where: { step.kind == "dictate" && $0.kind == "dictate" && $0.control == step.control }) {
            (steps[place], did[place]) = (step, line)
            return place
        }
        if let last = steps.last, last.kind == "browser", step.kind == "browser", let page = URL(string: step.target), page.host != nil,
           URL(string: last.target)?.host == page.host { did[did.count - 1] = nil }
        steps.append(step)
        did.append(line)
        return steps.count - 1
    }

    // What Bob wrote or drew for the first words is no part of the request after all.
    func takeBack(_ step: Step) {
        guard let place = steps.firstIndex(of: step) else { return }
        steps.remove(at: place)
        did.remove(at: place)
    }

    // Where a step was carried out, each place counted once: "bigger, and bigger again" asks for a step twice. The
    // recognizer writes a word with a capital once it closes the phrase, which makes no other search of it.
    func place(of step: Step, besides used: Set<Int>) -> Int? {
        steps.indices.first { place in
            let done = steps[place]
            // The browser counts only when the step names one: "open Etsy", and then "in Safari".
            let samePage = done.kind == "browser" && step.kind == "browser" && (step.browser == nil || done.opensIn == step.opensIn)
                && done.goal == step.goal && done.target.caseInsensitiveCompare(step.target) == .orderedSame
            let sameDrawing = done.kind == "draw" && step.kind == "draw" && MasterModel.wordsOnly(done.value ?? "") == MasterModel.wordsOnly(step.value ?? "")
            return (done == step || samePage || sameDrawing) && !used.contains(place)
        }
    }

    // A request that runs again finds everything still done.
    func recount() { counted = [] }

    // Whether a step was carried out during the speech, once that is over.
    func did(_ step: Step) async -> Bool {
        await task?.value
        guard let place = place(of: step, besides: counted) else { return false }
        counted.insert(place)
        return true
    }
}

// Work inside an app that the person's words stopped: what was asked, the app, and what Bob had done for it.
struct StoppedWork {
    let request, app: String
    var did: [String]
    let remaining: [Step]
    // Bob is at work in a window. Before that he reads the request and carries out its quick steps.
    var begun = true
    // The words that stopped it asked for nothing or for something else, so it goes on as it was.
    var resumes = false
    // Follow-up words queued while the app work was running, kept across an interruption.
    var queued = ""

    // What words said during the work do to it once they are complete: "no" or "wait" leave it stopped, a sound that
    // asks for nothing lets it go on, and anything else is added to it.
    enum Spoken { case stops, resumes, adds }

    static func spoken(_ text: String) -> Spoken {
        if VoiceCommand.answer(text) == false { return .stops }
        return VoiceCommand.asksNothing(text) ? .resumes : .adds
    }
}

@MainActor final class MasterModel: ObservableObject {
    @Published var draft = "" {
        // The planner starts while the person types, as it does on the first spoken words.
        didSet {
            guard typing, !draft.isEmpty, draft != oldValue else { return }
            do { try bridge.prepare() }
            catch { status = "Could not prepare Joint Bob. \(error.localizedDescription)" }
        }
    }
    @Published var result = ""
    @Published var status = "Ready" {
        didSet { if status != oldValue { flow.note("status", status) } }
    }
    @Published var hotKeyWarning = ""
    @Published var permissionStatus = ""
    @Published private(set) var accessibilityAllowed = false
    @Published private(set) var needsJointBob = false
    @Published private(set) var needsAccessibility = false
    @Published var recording = false
    @Published private(set) var reviewingVoice = false
    @Published var openingMic = false
    @Published var conversation = false
    @Published var audioLevel: Float = 0
    // Bob answers in writing for now. Nothing is read aloud, so Bob never hears itself.
    let speakReplies = false
    @Published var typing = false
    @Published var muted = false
    @Published var busy = false
    @Published private(set) var pauseReason: String? {
        didSet {
            guard pauseReason != oldValue else { return }
            if let oldValue { flow.note("pause", oldValue, since: pauseStart) }
            pauseStart = Date()
        }
    }
    // How often the person has taken over from Bob. What Bob had decided before is decided anew.
    private var takeovers = 0
    // Bob is on a tour of an app. `windingUp`: the person stopped it, and he closes what he opened there before anything else goes on.
    private var touring = false, windingUp = false
    @Published var pending: Step?
    @Published var voiceEnabled = false
    @Published var workflowName = ""
    @Published var lastRun: [Step] = []
    private var config: MasterConfig?
    private var history: [MasterRequest.Message] = []
    private var lastTest: Interaction.TestRun?
    private var lastApp: String?
    // The page Bob opened last, and the one his work after that ended on: a link pressed in another app, or in the results of a search.
    private var lastBrowser: Step? {
        didSet { linked = nil }
    }
    private var linked: URL?
    private let ownTab = OwnTab()
    private let dictation: Dictation
    private let pageAccess = PageAccess()
    private var pageLinks: [PageExcerpt.Link] = []
    // The address their tab showed when Bob read them.
    private var pageLinksAt: URL?
    // Text Bob took from a page or a window during this call, for a later step in another app.
    private(set) var holding = ""
    // The parts of it that the request in progress took, each with its place.
    private var taken: [Desktop.Taken] = []
    private var holdsLinks: Bool { holding.contains("https://") || holding.contains("http://") }
    private var turn: Task<Void, Never>?
    private var loading: Task<Void, Never>?
    private var approval: CheckedContinuation<Bool, Never>?
    // The kinds of action the person allowed for the request in progress, before Bob started on it.
    private var allowedNow: Set<String> = []
    // One yes covers all that a request changes in System Settings.
    private var settingsAllowed = false
    private var deniedNow: Set<String> = []
    // Bob took its first picture since it opened.
    private var tookFirstPicture = false
    private var voiceSession = UUID()
    private var boundary = SpeechBoundary()
    private var finishing: Task<Void, Never>?
    private var speechRecognizer: SFSpeechRecognizer?
    private var localLocale: Locale?
    private var installedLocale: Locale?
    private var transcription: Task<Void, Never>?
    private var recognition: SFSpeechRecognitionTask?
    private var feed = VoiceFeed()
    // Listening through OpenAI: the line, the phrase it is in the middle of, and whether it failed during this call.
    private var ears: LiveEars?
    private var livePhrase = ""
    private var livePhraseStart: Double?
    private var earsFailed = false
    private var liveEars: Bool { config?.voice == "openai-live" && !earsFailed }
    // Words arrive as they are said, from the Mac's recognizer or from the line.
    private var wordStream: Bool { localLocale != nil || ears != nil }
    private var words = ""
    @Published private(set) var guardingPlayback = false
    @Published private(set) var plannerLabel = "Built-in commands"
    @Published private(set) var historyWarning = ""
    @Published private(set) var learning = ""
    private var playbackTask: Task<Void, Never>?
    private var spokenReply = ""
    private var callId = UUID()
    private let microphone: VoiceSource
    private var micWatch: Task<Void, Never>?
    private var micMonitor = MicMonitor()
    private var micStart = ContinuousClock.now
    private var micAttempt = UUID()
    private var recognitionRetried = false
    private var silentSeconds = 0.0
    // On-device dictation: one recognizer hears the whole microphone session.
    private var heard = TurnText()
    private var activity = SpeechActivity()
    private var streamSeconds = 0.0
    private var sinceWords = 0.0
    private var sinceClosed = 0.0
    private var heardOverBob = false
    private var audibleMark = 0.0
    // How long the voice had been quiet when the recognizer last brought words.
    private var quietAtWords = 0.0
    private var replyEnds = 0.0
    // The request in progress, for words that carry it on.
    private var sentText = ""
    private var sinceSent = 0.0
    private var acted = false
    // Nothing Bob has started for the request in progress changes more when the request starts again.
    private var restarts = true
    private var later = ""
    // The request in progress, and the work inside an app that the person's words stopped, kept until those words are
    // complete and say what becomes of it.
    private var working: StoppedWork?
    private var carried: StoppedWork?
    // The person speaks while Bob is busy. He waits until it is clear what their words are to the request.
    private var onHold = false
    // What they said meanwhile, in its order, each with what the rules and Jev make of it, and the task that takes it up.
    private typealias Said = (text: String, done: EarlyWork, read: Task<Planned?, Never>)
    private var said: [Said] = []
    private var aside: Task<Void, Never>?
    // Work that goes on once the request in progress is done.
    private var waits: [StoppedWork] = []
    // How many seconds work that nobody waits for any more gets to finish before the next request takes its place.
    private var patience = 6.0
    // How work in a window stood when it was stopped or asked the person something, for words that go on with it.
    private var openWork: OpenWork?
    // The words Bob asked about last before the pause was over, and the questions that are still open, by their words.
    private var probed = ""
    private var probes: [String: Task<Void, Never>] = [:]
    // What the quick plan made of some words while the person might still speak, and when it began and was ready.
    typealias Planned = (plan: MasterResponse, began: Date, ready: Date)
    private(set) var ahead: (words: String, said: String, plan: Planned)?
    // The words the planning model was asked about before the request was over, and its answer.
    private var thinking: (words: String, answer: Task<Planned, Error>)?
    // The request sent last does only what is harmless to repeat.
    private var ranEarly = false
    // What Bob carries out while the person is still speaking, for the request being heard and for the one sent last.
    private var early = EarlyWork()
    private var sentEarly = EarlyWork()
    private var echoCancelled = false
    private var echoFailed = false
    // What happens to each request, for the flow view in Joint Bob.
    private var flow = FlowLog()
    private var pauseStart = Date()
    private var askedAt = Date()
    // What the person said no to in this request.
    private var refused = ""
    var inWindow = false
    private let speaker = AVSpeechSynthesizer()
    private let bridge: MasterBridge
    private let approvals: SavedApprovals
    let bobURL: URL
    private let ring = SpotRing()
    private let guide = ScreenGuide()
    // What Bob draws on the screen. A drawing is a job of its own: it goes on while Bob carries out the next command, and a further
    // one waits for it.
    private let drawing: Drawing
    private final class Pen {
        let step: Step
        // What Bob did for the same words. Nil once the person took something away in between.
        var work: EarlyWork?
        // What the screen held before it.
        var before: [DrawnPart]?
        var task: Task<Void, Never>?
        init(_ step: Step, _ work: EarlyWork?) { (self.step, self.work) = (step, work) }
    }
    private var pens: [Pen] = []
    // The slow scrolling that goes on while the person reads, and what listens for their hands.
    private var rolling: (task: Task<Void, Never>, hands: Any?)?
    // The last command Bob carried out was about the drawing, so "make it bigger" is as well.
    private var drewLast = false
    // The last command scrolled this way, so "a bit more" does as well, also once the work it was said beside has ended.
    private var scrolled: Step?
    var onConfig: ((MasterConfig) -> Void)?

    init(bridge: MasterBridge, bobURL: URL, microphone: VoiceSource = Microphone(), drawing: Drawing? = nil, dictation: Dictation? = nil) {
        self.bridge = bridge
        self.drawing = drawing ?? Drawing()
        self.dictation = dictation ?? Dictation()
        self.microphone = microphone
        #if LIVE_TEST
        // A live run must never inherit the person's permanent permissions.
        let suite = "com.joint-bob.master.live-test." + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite)!
        precondition(defaults.object(forKey: "approvedSteps." + bridge.dataDirectory) == nil)
        approvals = SavedApprovals(defaults: defaults, directory: bridge.dataDirectory)
        #else
        approvals = SavedApprovals(defaults: .standard, directory: bridge.dataDirectory)
        #endif
        self.bobURL = bobURL
        bridge.inUse = { [weak self] in self?.inUse == true }
    }

    // A call, a request, a question that waits for an answer, or words that are not sent yet.
    private var inUse: Bool { conversation || recording || openingMic || busy || pending != nil || (typing && !draft.isEmpty) }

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
        // The Mac's own recognizer stands by for a line to OpenAI that fails.
        if #available(macOS 26, *), ["on-device", "openai-live"].contains(settings.voice) {
            installedLocale = await LocalDictation.installed(settings.language)
        } else { installedLocale = nil }
        #endif
        config = settings
        // A picture of a window takes Screen Recording. What is missing shows before a request needs it.
        if !permissionStatus.isEmpty || ((settings.sight == true || settings.pictures == true) && !CGPreflightScreenCaptureAccess()) {
            checkPermissions()
        }
        // macOS asks the person about an app that takes pictures of windows when the app takes its first one. Bob
        // takes that one now, so that the question comes when Bob opens and not in the middle of a request.
        if !tookFirstPicture, settings.sight == true || settings.pictures == true, CGPreflightScreenCaptureAccess() {
            tookFirstPicture = true
            Task { await VisualLabel.firstPicture() }
        }
        plannerLabel = settings.planner ?? "Built-in commands"
        voiceEnabled = settings.voice != "off"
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

    func send(planned: Planned? = nil) {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if turn != nil, typing, !text.isEmpty { typedMeanwhile(text); return }
        guard !text.isEmpty, turn == nil, !answersRolling(text) else { return }
        stopRolling()
        guide.hide()
        guard text.count <= 4_000 else { status = "Use 4,000 characters or fewer."; return }
        // What Bob started while these words were said belongs to this request alone, and so does work they stopped.
        let work = early, stopped = carried
        work.scrolled = work.scrolled ?? scrolled
        scrolled = nil
        work.asking?.cancel()
        early = EarlyWork()
        carried = nil
        // The planning model may have been asked about these very words already. Any other words are no use now.
        let thought = thinking?.words == Self.wordsOnly(text) ? thinking?.answer : nil
        if thought == nil { thinking?.answer.cancel() }
        thinking = nil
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
        result = work.lines.joined(separator: "\n")
        busy = true
        status = "Working…"
        sentText = text
        sinceSent = 0
        acted = false
        restarts = true
        ranEarly = false
        ahead = nil
        sentEarly = work
        // Jev tells words that belong to this request from the next one, so neither ends it.
        working = stopped?.resumes == true ? stopped : conversation && config?.jev == true ? StoppedWork(
            request: text, app: NSWorkspace.shared.menuBarOwningApplication?.bundleIdentifier ?? "com.apple.finder", did: [], remaining: [], begun: false) : nil
        allowedNow = []
        settingsAllowed = false
        deniedNow = Step.intent(in: text).deny
        turn = Task { await handle(text, planned: planned, thought: thought, early: work, carrying: stopped) }
    }

    // The person chose the app in Settings. Work in progress ends first.
    func learn(_ app: String) {
        let request = "Learn " + app
        guard turn == nil else { later = request; return }
        draft = request
        send()
    }

    // `beside` is for what Bob does while work in a window waits: it must not wait with it. `work` is what he did for the same words
    // while they were being said.
    private func desktop(_ config: MasterConfig?, beside: Bool = false, for work: EarlyWork? = nil) -> Desktop {
        if let work { dictation.follow(work) }
        return Desktop(bobURL: bobURL, allowedApps: config?.allowedApps ?? [], allowAllApps: config?.allowAllApps == true,
                readInbox: config?.readInbox == true, useVisibleOutlook: approvals.contains(.visibleOutlook),
                navigate: navigateJointBob, draw: { self.draw($0, for: work) }, handoff: beside ? { _ in try Task.checkCancellation(); return false } : checkpoint, takeovers: { self.takeovers }, ownTab: ownTab, dictation: dictation, pageAccess: pageAccess,
                sight: config?.sight == true ? Sight(mark: ring.show) : nil, pictures: config?.pictures == true,
                rolls: roll, lookThrough: { through in NSApp.windows.filter { $0 is VoiceOverlayWindow }.forEach { $0.ignoresMouseEvents = through } }, guide: guide)
    }

    private func draw(_ step: Step, for work: EarlyWork?) -> String {
        if step.kind == "erase" {
            // With all of it gone, a drawing in progress ends too.
            if step.options == nil { stopDrawing() }
            pens.last?.work = nil
            drawing.erase(step.options)
            return "Erased it from the screen."
        }
        // The person went on speaking, or the recognizer corrected a word. What began with their first words begins again with all of them.
        if let work { takeBack(work, onto: step.target) }
        let earlier = pens.last, pen = Pen(step, work), words = step.value ?? ""
        pens.append(pen)
        pen.task = Task {
            await earlier?.task?.value
            guard !Task.isCancelled else { return }
            pen.before = drawing.parts
            let began = Date()
            do {
                try await draw(words, onPicture: step.target == "picture")
                flow.note("step", "Drew on the screen", detail: words, since: began)
            } catch where !Task.isCancelled {
                // Its request is over by now, so the call's history gets an entry of its own.
                var entry = MasterTurn(sessionId: callId, request: words, planner: plannerLabel)
                entry.durationMs = Int(Date().timeIntervalSince(began) * 1000)
                (entry.status, entry.error) = ("failed", error.localizedDescription)
                saveTurn(entry)
                status = error.localizedDescription
            } catch {}
            pens.removeAll { $0 === pen }
        }
        return "Drawing it on the screen."
    }

    private func draw(_ words: String, onPicture: Bool) async throws {
        guard let frame = drawing.frame else { throw MasterError("There is no screen to draw on.") }
        var request = MasterRequest(op: "draw", text: words)
        request.ratio = frame.height / frame.width
        request.parts = drawing.parts
        if onPicture {
            guard config?.pictures == true else {
                throw MasterError("The planning model sees no pictures. To draw around what is on the screen, choose a Google or OpenAI realtime model in Settings → Bob Master.")
            }
            request.image = Sight.jpeg(try await VisualLabel.screen(frame))?.base64EncodedString()
        }
        _ = try await bridge.request(request, onPart: drawing.add)
    }

    // The drawing Bob is still at for the first words of a request goes away again.
    private func takeBack(_ work: EarlyWork, onto target: String? = nil) {
        guard let pen = pens.last, pen.work === work, target == nil || pen.step.target == target else { return }
        pen.task?.cancel()
        if let before = pen.before { drawing.restore(before) }
    }

    // Bob scrolls on slowly while the person reads. Their next request ends it, and so do their hands.
    private func roll(_ on: @escaping @MainActor () async throws -> String) {
        stopRolling()
        let hands = !(NSApp.delegate is MasterApp) ? nil : NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .scrollWheel, .keyDown]) { [weak self] event in
            if event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) != Int64(getpid()) { self?.stopRolling() }
        }
        rolling = (Task {
            let end: String
            do { end = try await on() } catch { end = error.localizedDescription }
            guard !Task.isCancelled else { return }
            stopRolling()
            if turn == nil { status = end }
        }, hands)
    }

    private func stopRolling() {
        rolling?.task.cancel()
        if let hands = rolling?.hands { NSEvent.removeMonitor(hands) }
        rolling = nil
    }

    // Whether these words are only about the slow scrolling: they end it, or have it go on.
    private func answersRolling(_ text: String) -> Bool {
        guard rolling != nil else { return false }
        if VoiceCommand.ends(text) {
            flow.note("heard", "You said stop, so Bob scrolls no further", detail: text)
            stopRolling()
            status = "Stopped"
        } else if VoiceCommand.answer(text) == nil { return false }
        draft = ""
        if !conversation { stopVoice() }
        return true
    }

    private func stopDrawing() {
        for pen in pens { pen.task?.cancel() }
        pens = []
    }

    // A Safari web app and the default Safari profile use separate cookies.
    static func matchesWebApp(_ manifest: URL, node: URL) -> Bool {
        guard let host = manifest.host, ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host) else { return false }
        return manifest.scheme == node.scheme && manifest.port == node.port && manifest.path == "/manifest.webmanifest"
    }

    // What Joint Bob did with a project name. The name itself stays in the page.
    static func lookupReply(_ outcome: String) -> String? {
        switch outcome {
        case "opened": return "Opened it in Joint Bob."
        case "choices": return "Joint Bob is showing the projects that match. Choose one there."
        case "none": return "No project has that name. Joint Bob is showing the closest ones."
        default: return nil
        }
    }

    private func navigateJointBob(_ step: Step) async throws -> String {
        var raised = false
        while true {
            try await checkpoint(false)
            var reply = try await bridge.request(.init(op: "navigate", steps: [step])).reply ?? ""
            try Task.checkCancellation()
            let apps = Desktop.runningWebApps { Self.matchesWebApp($0, node: bobURL) }
            // A covered or minimised app drops its connection and takes it up again once it is in view.
            if reply == "unavailable", !raised, apps.count == 1 {
                raised = true
                try await Desktop.activate(apps[0])
                for _ in 0..<12 where reply == "unavailable" {
                    try await Task.sleep(for: .milliseconds(250))
                    reply = try await bridge.request(.init(op: "navigate", steps: [step])).reply ?? ""
                }
            }
            let parts = reply.split(separator: ":", maxSplits: 1).map(String.init)
            let found = parts.count == 2 ? Self.lookupReply(parts[1]) : nil
            if parts.first == "standalone" {
                if apps.count == 1 { try await Desktop.activate(apps[0]) }
                return found ?? "Joint Bob received the request in the open app."
            }
            if parts.first == "accepted" { return found ?? "Your open Joint Bob window received the request." }
            guard reply == "unavailable" else { throw MasterError("Check the open Joint Bob window.") }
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

    // The plan with the work in a window that taking links leads to. A table takes them as a file, a web page in the
    // steps that open it, and any other app in its window, where a plan that names that work already does it once.
    static func withWindowWork(_ steps: [Step], goal: String) -> [Step] {
        steps.enumerated().flatMap { index, step -> [Step] in
            guard step.kind == "exportLinks", !Step.Browser.supports(step.target), !Desktop.opensTables(step.target),
                  !steps.dropFirst(index + 1).contains(where: { $0.kind == "operate" && $0.target == step.target }) else { return [step] }
            return [step, Step(kind: "operate", target: step.target, control: nil, value: nil, ifMissing: nil, goal: goal)]
        }
    }

    // What to say once an app is gone that Bob worked in, as after "Quit it" and "Don't save".
    static func closed(_ name: String, goal: String) throws -> String {
        guard goal.range(of: #"\b(?:quit|close|exit|shut)\b"#, options: [.regularExpression, .caseInsensitive]) != nil else { throw MasterError("\(name) closed before this was done.") }
        return "\(name) is closed."
    }

    // A run the way a saved workflow keeps it. The work in the app that takes the links comes with taking them each time,
    // see above. In a spreadsheet, which takes them as a file, such work is a step of its own.
    static func forWorkflow(_ steps: [Step], opensTables: @MainActor (String) -> Bool = Desktop.opensTables) -> [Step] {
        steps.enumerated().filter { index, step in
            step.kind != "operate" || index == 0 || steps[index - 1].kind != "exportLinks" || steps[index - 1].target != step.target
                || opensTables(step.target)
        }.map(\.element)
    }

    private func saveTurn(_ entry: MasterTurn, work: [PlaceWork] = []) {
        learning = ""
        let completed = entry.status == "completed" && !lastRun.isEmpty ? lastRun : nil
        Task {
            do {
                let saved = try await bridge.request(.init(op: "record", steps: completed, turn: entry, work: work.isEmpty ? nil : Array(work.prefix(8))))
                historyWarning = ""
                // What Bob learned from this request, or why it kept nothing of what it worked out.
                let flow = saved.learned.map { "Learned a flow: " + $0 } ?? saved.notLearned.map { "No flow kept: " + $0 }
                learning = [saved.memory, flow, saved.noted].compactMap { $0 }.joined(separator: " ")
            } catch { historyWarning = "Could not save this turn in Master Bob." }
        }
    }

    // The person clicked or dragged while Bob works inside a window. Moving the pointer or scrolling takes nothing
    // over, and neither does a click while Bob opens an app or a page.
    func mouseTakeover() {
        guard busy, inWindow, pending == nil, pauseReason == nil else { return }
        takeovers += 1
        // A tour ends there by itself, and leaves the Mac to the person.
        if !touring { pauseReason = "Mouse control is yours. Resume when ready." }
    }

    func resumeAutomation() { pauseReason = nil }

    fileprivate var trusted: () -> Bool = AXIsProcessTrusted

    // Check the whole plan before launching a search. A previous release's grant can be stale.
    func prepareAccess(_ steps: [Step]) async throws {
        guard steps.contains(where: {
            ["exportLinks", "guide", "inspect", "visibleInbox", "press", "set", "expect", "menu", "keys", "type", "media", "scroll", "window", "calendar", "dictate", "learn"].contains($0.kind) ||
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
            takeovers += 1
            pauseReason = "Sign in directly in the app, then resume. Keep passwords out of Bob."
        }
        let paused = pauseReason != nil
        while pauseReason != nil || onHold || windingUp { try await Task.sleep(for: .milliseconds(80)) }
        try Task.checkCancellation()
        return paused
    }

    private func handle(_ text: String, planned: Planned?, thought: Task<Planned, Error>?, early work: EarlyWork,
                        carrying stopped: StoppedWork? = nil) async {
        // An offscreen panel test drives takeover itself and must ignore the user's input.
        let mouse = !(NSApp.delegate is MasterApp) ? nil : NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .leftMouseDragged]) { [weak self] event in
            if event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) != Int64(getpid()) { self?.mouseTakeover() }
        }
        defer { if let mouse { NSEvent.removeMonitor(mouse) } }

        let started = Date()
        var entry = MasterTurn(sessionId: callId, request: text, planner: plannerLabel)
        saveMissed(flow.begin(entry.id), call: callId)
        // The part in progress, so a failure names it.
        var doing: (kind: String, text: String, start: Date)? = ("route", "Reading the request", started)
        var lines: [String] = []
        // A guidance card and the panel show the same instruction. Opening the app is still in the trace.
        var guidance = false
        func done() -> String {
            // A drawing that began during the speech and began again with all the words is told once.
            let early = guidance ? [] : work.lines
            return (early.last == lines.first ? early.dropLast() + lines : early + lines).joined(separator: "\n")
        }
        var privateOutput = false
        // What Bob had done for the work this request carries on.
        var carriedOn: [String] = []
        // The app Bob worked inside for this request, and what it did there.
        var workedIn: String?, inside: [String] = []
        var worked: [PlaceWork] = []
        // The request as Bob works on it: these words, together with the request they carry on.
        var asked = text
        refused = ""
        // A request that failed or got a no stays in the conversation: the next words often correct it, or say to try again or to
        // keep the email as a draft.
        func recallEnd(_ why: String) {
            let place = workedIn.map { ["Worked in \($0)."] } ?? []
            if !privateOutput { recall(asked, (place + inside + ["Stopped: " + why]).joined(separator: "\n")) }
        }
        defer {
            entry.durationMs = max(0, Int(Date().timeIntervalSince(started) * 1000))
            entry.actions = work.steps.map(\.progress) + entry.actions
            entry.result = privateOutput ? "Private window or inbox output omitted." : String(done().prefix(6000))
            if !Task.isCancelled {
                pauseReason = nil
                inWindow = false
            }
            entry.trace = flow.end(entry.id, origin: started)
            saveTurn(entry, work: worked)
            if !Task.isCancelled {
                turn = nil
                busy = false
                working = nil
                if !later.isEmpty {
                    flow.note("heard", "Said while the action before was running", detail: later)
                    draft = later
                    later = ""
                    send()
                } else if aside == nil, let work = waits.popLast() {
                    resume(work)
                }
            }
        }
        do {
            work.recount()
            var issued: [Step] = []
            // What went wrong with quick steps that the others can do without.
            var failures: [String] = []
            // What an app asked before its window closed or it quit.
            var asking: AppAsks?
            let response: MasterResponse
            // A probe hears the words alone. A correction needs the interrupted task as well,
            // even when the probe already knows how to launch the named app. Words read during that task came with it.
            let quick: MasterResponse?
            if let planned { quick = planned.plan }
            else if stopped != nil { quick = nil }
            else { quick = try await quickPlan(text, after: work) }
            // The plan made before the request was over, when one is carried out.
            var early = quick?.steps?.isEmpty == false ? planned : nil
            if stopped == nil, quick?.steps?.isEmpty != false, let thought {
                // When that question failed or found nothing, the request is asked about again below.
                let answer = await withTaskCancellationHandler { try? await thought.value } onCancel: { thought.cancel() }
                if let answer, answer.plan.steps?.isEmpty == false || answer.plan.reply != nil { early = answer }
            }
            try Task.checkCancellation()
            if let stopped, stopped.resumes {
                let settings = try await bridge.request(.init(op: "config"))
                let step = Step(kind: "operate", target: stopped.app, control: nil, value: nil, ifMissing: nil, goal: text)
                response = MasterResponse(linkIndices: nil, decision: nil, progress: nil, reply: nil, earlyStep: nil, steps: [step], error: nil,
                                          config: settings.config, route: ["The work these words stopped, carried on"], place: nil, continuing: true)
            } else if let quick, quick.steps?.isEmpty == false || quick.aside == true {
                response = quick
            } else if let early {
                response = early.plan
            } else {
                let (apps, named, open) = await DesktopApp.available(config, text: text, lastApp: lastApp)
                try Task.checkCancellation()
                var request = planRequest(text, apps: apps, named: named, open: open, after: work)
                if let stopped { request.unfinished = .init(request: stopped.request, app: stopped.app) }
                if let menu = work.menu, menu.app == request.front { request.menu = menu.commands }
                response = try await bridge.request(request, onStep: { [self] step, config in
                    try await checkpoint(false)
                    acted = true
                    restarts = restarts && step.restarts
                    entry.planner = config.planner ?? "Built-in commands"
                    // Carried out while the person was still speaking.
                    if await work.did(step) {
                        issued.append(step)
                        return
                    }
                    entry.actions.append(step.progress)
                    status = step.progress
                    let began = Date()
                    doing = ("step", step.progress, began)
                    var actual = step
                    let line: String
                    do { line = try await self.desktop(config, for: work).execute(step, after: issued.last, reused: { actual.browser = $0 }, approve: approve) }
                    catch let asks as AppAsks {
                        flow.note("step", step.progress, detail: asks.question, since: began)
                        doing = ("route", "Reading the request", started)
                        issued.append(step)
                        asking = asks
                        return
                    }
                    catch let failure where step.standsAlone && !(failure is CancellationError) {
                        flow.note("step", step.progress, detail: failure.localizedDescription, since: began, failed: true)
                        doing = ("route", "Reading the request", started)
                        issued.append(step)
                        failures.append(failure.localizedDescription)
                        return
                    }
                    try Task.checkCancellation()
                    flow.note("step", step.progress, detail: line, since: began)
                    doing = ("route", "Reading the request", started)
                    issued.append(step)
                    lines.append(line)
                    result = done()
                    if step.kind == "browser" {
                        lastBrowser = actual
                        pageLinks.removeAll()
                    }
                    lastApp = nil
                }, onProgress: { if !Task.isCancelled { status = $0 } })
            }
            try Task.checkCancellation()
            if let whole = response.request { asked = whole }
            try await checkpoint(false)
            // What Bob started during the speech finishes before the rest of the request.
            await work.task?.value
            plannerLabel = response.config?.planner ?? "Built-in commands"
            entry.planner = plannerLabel
            let desktop = self.desktop(response.config, for: work)
            // Work these words stopped and have nothing to do with goes on after them.
            if let stopped, response.continuing != true, response.aside == true || response.wanted == true { waits.append(stopped) }
            // A remark, or a command that has nothing to do with the work Bob did or stopped: that work stays as it is for the
            // words after these.
            if response.aside == true, response.steps?.isEmpty != false || stopped != nil || openWork != nil {
                flow.note("route", response.route?.last ?? plannerLabel, detail: (response.steps ?? []).map { "Step: " + $0.summary }.joined(separator: "\n"), since: started)
                doing = nil
                try await prepareAccess(response.steps ?? [])
                let (did, failures) = try await carryOutBeside(response.steps ?? [], desktop, after: work, saying: text)
                lines += did
                result = done()
                if !failures.isEmpty { throw MasterError(failures.joined(separator: " ")) }
                status = "Ready"
                entry.status = "completed"
                return
            }
            if let reply = response.reply { lines.append(reply) }
            var steps = response.steps ?? []
            if let last = steps.last, last.kind == "scroll" { scrolled = last }
            // Collected links belong to the work that produced them and to a request that asks for them. Any other goes
            // without them, and Bob still has them for the one after it.
            let going = response.continuing == true || response.request != nil || response.reuseLinks == true ? openWork : nil
            openWork = nil
            // Work that goes on in the same app keeps what it held, unless it takes something new from elsewhere first.
            let carries = going?.held == true && steps.first?.target == going?.target
            let setAside = holdsLinks && response.continuing != true && response.reuseLinks != true && !carries
            if setAside { pageLinks.removeAll() }
            if response.continuing != true && !carries { taken.removeAll() }
            if response.continuing == true, let stopped {
                sentText = asked
                carriedOn = stopped.did
                // Only stages that never started may follow the resumed one. A changed
                // destination supersedes the old route. Existing approvals never carry over.
                if steps.first?.target == stopped.app {
                    steps += stopped.remaining.map { pending in
                        var next = pending
                        if next.kind == "operate" { next.goal = asked; next.route = nil }
                        return next
                    }
                }
            }
            steps = Self.withWindowWork(steps, goal: asked)
            guidance = steps.last?.kind == "guide"
            var tested: Interaction.TestRun?
            // The browser a page of this request opened in. Work inside that page goes there, whichever browser the
            // plan expected.
            var pageBrowser: String?
            // Work inside one app, told what Bob did before it and what follows. Each decision shows in the flow view.
            var editor = response.editor
            func workInside(_ task: Step, following previous: Step? = nil, then rest: [Step], after failure: String? = nil, came: GoesOnIn? = nil) async throws -> (String, Step) {
                let before = (privateOutput ? [] : carriedOn + work.lines + lines) + (failure.map { [$0] } ?? []) + (came.map { [$0.told] } ?? [])
                var desktop = desktop
                desktop.cameFrom = came?.from ?? (going?.target == task.target ? going?.from : nil)
                restarts = false
                // Kept while the work runs, so that words which stop it can carry it on.
                working = StoppedWork(request: asked, app: task.target, did: before + (came == nil ? [] : inside), remaining: rest)
                let start = editor?.target == task.target ? editor : nil
                if start != nil { editor = nil }
                workedIn = task.target
                defer {
                    if !Task.isCancelled {
                        if config?.jev == true { working?.begun = false } else { working = nil }
                    }
                    if let page = pageInFront() { linked = page }
                }
                let app = Desktop.running(task.target)
                do {
                    return try await desktop.operate(task, config: response.config, history: history, holding: setAside && taken.isEmpty ? "" : holding, taken: taken,
                                                     before: before, after: rest.map(\.outline), usedLater: rest.contains { $0.kind == "operate" },
                                                     editor: start, mail: start != nil && response.mail == true, overText: response.overText == true,
                                                     typed: previous?.kind == "type" && previous?.target == task.target ? previous?.value : nil,
                                                     chose: previous?.kind == "menu" && previous?.target == task.target ? previous : nil,
                                                     bridge: bridge, approve: approve, hold: {
                                                         self.taken = $0
                                                         self.holding = Desktop.together($0)
                                                         self.pageLinksAt = Step.Browser.supports(task.target) ? self.pageInFront(task.target) : nil
                                                     },
                                                     previousTest: response.request == nil ? nil : lastTest, tested: { tested = $0 },
                                                     going: came == nil ? going : nil, came: came, keep: { self.openWork = $0 },
                                                     decided: { self.flow.note("route", "Decided: " + $0, detail: $1, since: $2) },
                                                     did: { self.working?.did.append($0); inside.append($0) }, worked: { worked += $0 }) { self.status = $0 }
                } catch let on as GoesOnIn {
                    flow.note("route", "The work goes on in \(Desktop.running(on.app)?.localizedName ?? on.app)", detail: on.told)
                    let there = Step(kind: "operate", target: on.app, control: nil, value: nil, ifMissing: nil, goal: task.goal)
                    return (try await workInside(there, then: rest, came: on).0, on.learned)
                } catch let failed as MasterError {
                    guard let app, app.isTerminated else { throw failed }
                    return (try Self.closed(app.localizedName ?? task.target, goal: task.goal ?? asked), task)
                }
            }
            let read = (response.route ?? []) + steps.map { "Step: " + $0.summary } + (response.reply.map { ["Answer: " + $0] } ?? [])
            flow.note("route", response.route?.last ?? plannerLabel, detail: read.joined(separator: "\n"),
                      since: early?.began ?? started, until: early?.ready)
            doing = nil
            guard steps.starts(with: issued) else { throw MasterError("The plan changed after an action ran. Stopped.") }
            if steps.isEmpty { try await waitForPause() }
            try await prepareAccess(steps)
            // Sending, deleting and buying that the request asks for in its own words get one question, before Bob
            // starts. Nothing of that kind then asks in the middle of the work.
            // A text the person dictates can speak of all three.
            let intent = Step.intent(in: steps.contains { $0.kind == "dictate" } ? steps.compactMap(\.goal).joined(separator: ". ") : asked)
            deniedNow.formUnion(intent.deny)
            let kinds = Step.upFront(intent.ask.filter { !deniedNow.contains($0) }, for: steps)
            // A built-in flow sends, deletes and buys nothing, so it starts without the question. Work in a window and
            // a command the person named can do any of the three.
            let commits = steps.contains { ["operate", "exportLinks"].contains($0.kind) || ($0.kind == "menu" && response.flow == nil) }
            if !kinds.isEmpty, commits {
                guard await approve(Step.allowing(kinds, request: asked)) else { throw CancellationError() }
            }
            // The app does not offer what a built-in flow uses, or the command Jev found is switched off, and nothing was changed: Bob does the
            // request in the app's window, as it would without them. The question comes before that work starts.
            func inWindowInstead(of step: Step, _ missing: Error) async throws -> (String, Step) {
                // A place that was not where Bob knew it is forgotten after some tries.
                if let way = step.way, (missing as? FlowUnavailable)?.reached != true {
                    var log = WorkLog(goal: asked)
                    log.add(.init(kind: "go", label: step.control ?? "", changed: false), by: way, in: (step.target, Desktop.running(step.target)?.localizedName ?? step.target))
                    worked += log.works
                }
                let turned = step.kind == "calendar" ? Step(kind: "operate", target: step.target, control: nil, value: nil, ifMissing: nil, goal: asked) : nil
                guard let task = response.fallback ?? turned, response.config?.planner != nil else { throw missing }
                if !kinds.isEmpty, !commits {
                    guard await approve(Step.allowing(kinds, request: asked)) else { throw CancellationError() }
                }
                status = task.progress
                inWindow = true
                return try await workInside(task, then: [], after: missing.localizedDescription)
            }
            if let wrote = work.steps.first(where: { $0.kind == "dictate" && $0.control == "text" }), !steps.contains(where: { $0.kind == "dictate" && $0.control == "text" }) {
                _ = try await desktop.execute(Step(kind: "dictate", target: wrote.target, control: "text", value: "", ifMissing: nil), approve: approve)
                work.takeBack(wrote)
            }
            // "Draw a line", and then "under the total in this sheet": no drawing for the screen after all.
            if !steps.contains(where: \.draws) {
                takeBack(work)
                for drew in work.steps where drew.kind == "draw" { work.takeBack(drew) }
            }
            // The request can hold the answer to what an app asks, as in "quit it without saving". Otherwise the person hears the question.
            func answer(_ asks: AppAsks, then rest: [Step]) async throws -> String {
                guard AppAsks.answered(in: asked), response.config?.planner != nil else {
                    // Its box stays open and comes to the front, so the next words can be the answer to it.
                    workedIn = asks.app
                    if let app = NSRunningApplication.runningApplications(withBundleIdentifier: asks.app).first { try? await Desktop.activate(app) }
                    return asks.question
                }
                let task = Step(kind: "operate", target: asks.app, control: nil, value: nil, ifMissing: nil, goal: asked)
                status = task.progress
                inWindow = true
                return try await workInside(task, then: rest).0
            }
            if let asking {
                let began = Date()
                doing = ("step", "What the app asks", began)
                lines.append(try await answer(asking, then: Array(steps.dropFirst(issued.count))))
                flow.note("step", "What the app asks", detail: lines.last, since: began)
                doing = nil
                inWindow = false
            }
            var next = 0
            for (index, step) in steps.enumerated().dropFirst(issued.count) where index >= next {
                try Task.checkCancellation()
                acted = true
                restarts = restarts && step.restarts
                // Carried out while the person was still speaking.
                if await work.did(step) {
                    if step.kind == "browser" { pageBrowser = lastBrowser?.opensIn }
                    continue
                }
                entry.actions.append(step.progress)
                if ["readWindow", "inbox"].contains(step.kind) { privateOutput = true }
                status = steps.count > 1 ? "\(index + 1) of \(steps.count) · \(step.progress)" : step.progress
                var began = Date(), doneInstead = false
                let said = lines.count
                doing = ("step", step.progress, began)
                inWindow = step.usesWindow
                if step.kind == "exportLinks" {
                    // The links Bob holds from the page serve again, unless this step asks for another order, for more of
                    // them, or for view counts they came without, or their tab has gone on to another page of the website.
                    // Load the next model worker while the browser is still reading the results.
                    if !Step.Browser.supports(step.target) && !Desktop.opensTables(step.target) { try bridge.prepare() }
                    let uncountedHeld = step.includeViews == true && pageLinks.contains { $0.views == nil }
                    let wentOn = shownNow(desktop).flatMap { shown in pageLinksAt.map { shown != $0 && Desktop.sameHost(shown, $0) } } == true
                    if step.rankByDate == true || step.pageOrder == true || step.inFront == true || pageLinks.isEmpty
                        || pageLinks.count < (step.limit ?? 0) || uncountedHeld || wentOn {
                        var page = try await linkSource(asked, inFront: step.inFront == true, justOpened: index > 0 && steps[index - 1].kind == "browser",
                                                        desktop: desktop, approve: approve)
                        status = "Finding links on the requested page…"
                        page.goal = step.goal
                        page.limit = step.limit
                        page.includeViews = step.includeViews
                        page.rankByViews = step.rankByViews
                        page.rankByDate = step.rankByDate
                        page.pageOrder = step.pageOrder
                        let (_, links) = try await desktop.readPage(page, exporting: true, config: response.config, bridge: bridge, approve: approve)
                        try Task.checkCancellation()
                        pageLinks = links
                        pageLinksAt = shownNow(desktop)
                    }
                    let chosen = Array(pageLinks.prefix(step.limit ?? pageLinks.count))
                    let links = Desktop.held(chosen.map(\.block), separator: "\n\n"), place = pageLinksAt?.host ?? "the page"
                    taken = taken.filter { $0.place != place } + [.init(place: place, text: links.text)]
                    holding = Desktop.together(taken)
                    // What the person asked for and the page did not show.
                    var missing: [String] = []
                    if let limit = step.limit, chosen.count < limit { missing.append("You asked for \(limit) links. The page showed \(chosen.count) that fit.") }
                    let uncounted = step.includeViews == true ? chosen.filter { $0.views == nil }.count : 0
                    if uncounted > 0 { missing.append("The page showed no view count Bob could read for \(uncounted) of the \(chosen.count) links.") }
                    if Desktop.opensTables(step.target) {
                        status = "Preparing link table…"
                        restarts = false
                        lines.append(try await desktop.exportLinks(chosen, to: step.target, bridge: bridge, approve: approve))
                        lines += missing
                    } else {
                        // An email, a note, a document or a web page takes the links as text, in a step that follows.
                        guard !chosen.isEmpty else { throw MasterError("No matching links were exposed. Ask Bob to list the results on the selected page first.") }
                        guard links.count > 0 else { throw MasterError("The first link is too long for Bob to carry over.") }
                        lines.append(links.count < chosen.count
                            ? "Took the first \(links.count) of \(chosen.count) links from the page. The rest are more than Bob can carry over at once."
                            : "Took \(chosen.count) links from the page.")
                        lines += missing
                    }
                } else if step.kind == "learn" {
                    touring = true
                    defer { (touring, windingUp) = (false, false) }
                    lines.append(try await Tour.run(step.target, on: desktop, config: response.config, bridge: bridge) { [weak self] in self?.status = $0 })
                } else if step.kind == "overlay", let message = step.value {
                    guide.show(nil, title: "Bob Master", text: message)
                    lines.append(message)
                } else if step.kind == "operate" || step.kind == "guide" {
                    let inPage = Step.Browser.supports(step.target) ? pageBrowser : nil
                    let (reply, learned) = try await workInside(inPage.map { step.moved(to: $0) } ?? step,
                                                               following: index > 0 ? steps[index - 1] : nil, then: Array(steps[(index + 1)...]))
                    steps[index] = learned
                    lines.append(reply)
                } else {
                    var actual = step
                    do {
                        lines.append(try await desktop.execute(step, after: Desktop.before(index, in: steps),
                                                               reused: { actual.browser = $0 }, approve: approve))
                    } catch let missing where missing is FlowUnavailable
                        || (missing as? MasterError)?.recoverable == true && step.kind == "menu" && response.flow == nil && response.fallback != nil {
                        flow.note("step", step.progress, detail: missing.localizedDescription + " Bob works in the window instead.", since: began, failed: true)
                        began = Date()
                        let (reply, learned) = try await inWindowInstead(of: step, missing)
                        // The work in the window covers the rest of the flow too.
                        steps = Array(steps[..<index]) + [learned]
                        lines.append(reply)
                        doneInstead = true
                    } catch let asks as AppAsks {
                        lines.append(try await answer(asks, then: Array(steps[(index + 1)...])))
                    } catch let failure where !(failure is CancellationError) {
                        guard let following = Step.next(after: index, in: steps) else { throw failure }
                        flow.note("step", step.progress, detail: failure.localizedDescription, since: began, failed: true)
                        failures.append(failure.localizedDescription)
                        (doing, inWindow, next) = (nil, false, following)
                        continue
                    }
                    if step.kind == "browser" {
                        try Task.checkCancellation()
                        pageBrowser = actual.opensIn
                        lastBrowser = actual
                        lastApp = nil
                        pageLinks.removeAll()
                    }
                    if step.kind == "browser", step.goal != nil {
                        status = "Reading page text…"
                        let (reply, links) = try await desktop.readPage(actual, config: response.config, bridge: bridge, approve: approve)
                        try Task.checkCancellation()
                        pageLinks = links
                        pageLinksAt = shownNow(desktop)
                        if !links.isEmpty { holding = Desktop.held(links.map(\.block), separator: "\n\n").text }
                        lines.append(reply)
                    }
                }
                try await checkpoint(false)
                result = done()
                flow.note("step", steps[min(index, steps.count - 1)].progress, detail: privateOutput ? nil : lines[said...].joined(separator: "\n"), since: began)
                doing = nil
                inWindow = false
                if doneInstead { break }
            }
            try Task.checkCancellation()
            result = done()
            if !failures.isEmpty {
                inside += lines
                throw MasterError(failures.joined(separator: " "))
            }
            if let last = steps.last {
                lastRun = last.kind == "learn" || last.kind == "exportLinks" && steps.first?.kind != "browser" ? [] : steps
                lastApp = ["menu", "keys", "type", "link", "scroll", "calendar", "dictate"].contains(last.kind) ? last.target : workedIn
                drewLast = last.draws
            }
            if let task = steps.last(where: { $0.kind == "operate" }) {
                // What Bob did in the app and how it ended, so that the next words can lean on it.
                recall(asked, (["Worked in \(workedIn ?? task.target)."] + inside + (privateOutput ? [] : [result])).joined(separator: "\n"))
            } else if !steps.contains(where: { $0.kind == "inbox" || $0.kind == "readWindow" || ($0.kind == "bob" && $0.target == "navigate") || ($0.kind == "browser" && $0.goal != nil) }) {
                recall(asked, result)
            }
            status = "Ready"
            lastTest = tested
            leaveWork(finished: true)
            entry.status = "completed"
            // Keep quiet while the person is in the middle of the next request.
            let aloud = speakReplies && !result.isEmpty && heard.text.isEmpty
            flow.note("reply", result.isEmpty ? "Done" : privateOutput ? "Private window or inbox output" : result,
                      detail: aloud ? "Spoken aloud" : "Shown in the panel")
            if aloud { speak(result) }
        } catch is CancellationError {
            // The flow keeps what Bob was doing when the person or new words stopped it.
            if let doing {
                flow.note(doing.kind, doing.text, detail: "Stopped before it finished", since: doing.start, failed: true, turn: entry.id)
            }
            if !Task.isCancelled {
                // Without the question mark: a mere "okay" after it answers nothing.
                recallEnd(refused.isEmpty ? "the work was not finished." : "the person said no to “\(refused.prefix { $0 != "?" })”.")
                lastApp = workedIn ?? lastApp
                leaveWork(finished: false)
                status = "Stopped"
            }
        } catch {
            if !Task.isCancelled {
                recallEnd(error.localizedDescription)
                lastApp = workedIn
                leaveWork(finished: false)
                entry.status = "failed"
                entry.error = String(error.localizedDescription.prefix(2000))
                if let doing { flow.note(doing.kind, doing.text, detail: entry.error, since: doing.start, failed: true) }
                flow.note("reply", error.localizedDescription, detail: "Shown in the panel", failed: true)
                status = error.localizedDescription
            }
        }
    }

    // What Bob can go on with once a request has ended: the work he asked about, and an email he opened. The person often says
    // more about that one when it is ready: "forget the recipient", "add that I'll call".
    private func leaveWork(finished: Bool) {
        if openWork?.people == nil, finished || openWork?.question.isEmpty == true { openWork = nil }
        guard finished else { return }
        openWork?.finished = true
        openWork?.waiting = 0
    }

    // The page the links of a request come from: the one Bob opened last, brought forward again when another tab or
    // another app has taken its place. The page the browser has in front is taken when the person means that one, or
    // when Bob has opened none. Either stays known for the whole call, also after Bob has worked in other apps.
    private func linkSource(_ text: String, inFront: Bool, justOpened: Bool, desktop: Desktop,
                            approve: @MainActor (Step) async -> Bool) async throws -> Step {
        var browser = workingBrowser(text)
        if !inFront, var page = lastBrowser, page.target != "default" {
            if justOpened { return page }
            // A tab that shows the same website stands for the page as it is now: the person, or Bob's work in the
            // page, may have taken it on from there, and Bob takes no tab back to an earlier page to read links.
            if let shown = shownNow(desktop), let opened = URL(string: page.target), Desktop.sameHost(shown, opened) {
                browser = page.opensIn
            } else {
                let began = Date()
                status = page.progress
                let back = try await desktop.execute(page, reused: { page.browser = $0 }, approve: approve)
                try Task.checkCancellation()
                flow.note("step", page.progress, detail: back, since: began)
                lastBrowser = page
                return page
            }
        }
        guard let browser, let front = try frontPage(of: browser, desktop) else {
            throw MasterError("Open the page with the links first, or ask Bob to search for it.")
        }
        try await Desktop.activate(front.app)
        var page = Step(kind: "browser", target: front.address.absoluteString, control: nil, value: nil, ifMissing: nil)
        page.browser = Step.Browser.allCases.first { $0.bundleID == browser }
        lastBrowser = page
        return page
    }

    // The page of a website that a browser has in front.
    private func frontPage(of browser: String, _ desktop: Desktop) throws -> (app: NSRunningApplication, address: URL)? {
        guard AXIsProcessTrusted(), let app = Desktop.running(browser),
              let address = try desktop.frontTab(of: app)?.address, Desktop.site(address) != nil else { return nil }
        return (app, address)
    }

    // The address that the tab of the page Bob opened or read last shows now, where its browser gives one.
    private func shownNow(_ desktop: Desktop) -> URL? {
        lastBrowser?.opensIn.flatMap { try? frontPage(of: $0, desktop) }?.address
    }

    // A request that was stopped before it finished stays in the conversation: the words after it may lean on it, ask
    // what became of it or say to go on.
    private func recallStopped(_ why: String) {
        guard turn != nil, !sentText.isEmpty else { return }
        recall(sentText, "Stopped before it finished: " + why)
    }

    // The conversation so far, for words that lean on it: what the person asked, with the request it carried on, and
    // what became of it.
    private func recall(_ request: String, _ outcome: String) {
        lastTest = nil
        // A long one keeps its start, which names the app, and its end, which says how it ended.
        let told = outcome.count > 1_500 ? outcome.prefix(700) + "\n…\n" + outcome.suffix(750) : outcome[...]
        history += [.init(role: "user", text: String(request.prefix(2_000))), .init(role: "assistant", text: String(told))]
        history = Array(history.suffix(8))
    }

    func remember() {
        let name = workflowName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !lastRun.isEmpty, turn == nil else { return }
        busy = true
        turn = Task {
            defer { if !Task.isCancelled { turn = nil; busy = false } }
            do {
                let response = try await bridge.request(.init(op: "remember", text: name, steps: Self.forWorkflow(lastRun)))
                try Task.checkCancellation()
                result = response.reply ?? "Workflow saved"
                status = "Ready"
                workflowName = ""
            } catch {
                if !Task.isCancelled { status = error.localizedDescription }
            }
        }
    }

    // What the person allowed before the request started covers every action of that kind in it, and an action the
    // planner marked as final that has no name to go by.
    private func covered(_ step: Step) -> Bool {
        if let family = step.approvalFamily { return family == "settings" ? settingsAllowed : allowedNow.contains(family) }
        return step.irreversible == true && Step.windowActions.contains(step.kind) && !allowedNow.isEmpty && deniedNow.isEmpty
    }

    private func approve(_ step: Step) async -> Bool {
        do { try await checkpoint(false) } catch { return false }
        if let family = step.approvalFamily, deniedNow.contains(family) {
            flow.note("step", "Skipped an action you ruled out", detail: step.progress)
            refused = step.approvalQuestion
            return false
        }
        if step.asksFirst && !approvals.contains(step) && !covered(step) {
            if conversation, speakReplies { speak(step.approvalQuestion) }
            askedAt = Date()
            let allowed = await withCheckedContinuation { continuation in
                approval = continuation
                pending = step
            }
            if !Task.isCancelled {
                flow.note("ask", step.approvalQuestion, detail: allowed ? "Allowed" : "Not allowed", since: askedAt, failed: !allowed)
            }
            if !allowed { refused = step.approvalQuestion; return false }
        }
        if step.kind == "allow" { allowedNow.formUnion(step.allowedKinds) }
        if step.approvalFamily == "settings" { settingsAllowed = true }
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

    // Words that carry the request on leave what Bob started for it running: the request runs again with that done.
    private func interrupt(carryingOn: Bool = false) {
        guide.hide()
        stopRolling()
        bridge.discardPrepared()
        early.asking?.cancel()
        if !carryingOn {
            early.task?.cancel()
            sentEarly.task?.cancel()
        }
        early = EarlyWork()
        if let pending { flow.note("ask", pending.approvalQuestion, detail: "Stopped before an answer", since: askedAt, failed: true) }
        pauseReason = nil
        inWindow = false
        windingUp = touring
        working = nil
        carried = nil
        // What happens from here leads up to the next request.
        flow.release()
        turn?.cancel()
        turn = nil
        aside?.cancel()
        aside = nil
        for next in said { next.read.cancel() }
        said = []
        waits = []
        onHold = false
        later = ""
        busy = false
        needsAccessibility = false
        needsJointBob = false
        resolveApproval(false)
        speaker.stopSpeaking(at: .immediate)
        status = "Stopped"
    }

    func kill() {
        let call = callId
        callId = UUID()
        history.removeAll()
        lastTest = nil
        pageLinks.removeAll()
        pageLinksAt = nil
        holding = ""
        lastBrowser = nil
        lastApp = nil
        stopDrawing()
        drawing.erase()
        drewLast = false
        scrolled = nil
        dictation.forget()
        conversation = false
        // The first words of the next call are a new request.
        ranEarly = false
        interrupt()
        stopVoice()
        saveMissed(flow.rest(), call: call)
    }

    // Speech Bob did not act on gets its own entry in the call's history.
    private func saveMissed(_ missed: FlowLog.Missed?, call: UUID) {
        guard let missed else { return }
        var entry = MasterTurn(sessionId: call, request: "Speech Bob did not act on", planner: plannerLabel)
        entry.startedAt = missed.start.ISO8601Format(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        entry.durationMs = missed.durationMs
        entry.status = "ignored"
        entry.trace = missed.events
        saveTurn(entry)
    }

    func toggleConversation() {
        guard pauseReason == nil, pending == nil, !reviewingVoice else { return }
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

    func recordForReview() {
        guard !busy, pauseReason == nil, pending == nil else {
            status = "Finish or cancel the current task before recording."
            return
        }
        if reviewingVoice {
            if recording { finishVoice(voiceSession) }
            return
        }
        guard !typing || draft.isEmpty else { status = "Send or clear the current draft first."; return }
        guard !muted else { status = "Unmute the microphone before recording."; return }
        if conversation || recording || openingMic { kill() }
        startVoiceCommand(review: true)
    }

    func startVoiceCommand(review: Bool = false) {
        guard pauseReason == nil, pending == nil else { return }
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
        reviewingVoice = review
        openingMic = true
        // A line to OpenAI that failed is tried again each time the microphone opens.
        earsFailed = false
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
        flow.note("heard", "Voice stopped", detail: message, failed: true)
        conversation = false
        stopVoice()
        bridge.discardPrepared()
        status = message
    }

    private func beginVoice(_ session: UUID) async {
        let permission = microphone.needsPermission ? await AVCaptureDevice.requestAccess(for: .audio) : true
        guard session == voiceSession else { return }
        guard permission else { voiceFailure("Allow Microphone in System Settings → Privacy & Security."); return }
        status = "Checking speech recognition…"
        guard let settings = config else { voiceFailure("Check Bob Master voice settings."); return }
        localLocale = liveEars ? nil : installedLocale
        if localLocale == nil && !liveEars {
            let authorized = await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
            }
            guard session == voiceSession else { return }
            guard authorized else { voiceFailure("Allow Speech Recognition in System Settings → Privacy & Security."); return }
            guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: settings.language)),
                  recognizer.isAvailable else { voiceFailure("Speech recognition is unavailable for this language."); return }
            if settings.voice != "system" && !recognizer.supportsOnDeviceRecognition {
                voiceFailure("On-device speech recognition is unavailable for this language. Check Bob Master voice settings.")
                return
            }
            speechRecognizer = recognizer
        }
        recognitionRetried = false
        echoFailed = false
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
                    if !words.isEmpty || !heard.text.isEmpty {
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
        heard = TurnText()
        activity = SpeechActivity()
        sinceWords = 0
        sinceClosed = 0
        audibleMark = 0
        nextUtterance()
        // Bob's spoken replies would otherwise come back through the microphone. Some output
        // devices leave echo cancellation without any sound, so a retry does without it for this call.
        if retry && echoCancelled { echoFailed = true }
        echoCancelled = !echoFailed && conversation && speakReplies && UserDefaults.standard.object(forKey: "voiceProcessing") as? Bool != false
        flow.note("heard", retry ? "Microphone reconnected" : "Microphone open",
                  detail: echoCancelled ? "Echo cancellation on, so Bob can be interrupted while speaking" : "Echo cancellation off")
        microphone.start(feed: feed, cancelEcho: echoCancelled) { [weak self] level, seconds in
            Task { @MainActor in
                guard let self, attempt == self.micAttempt else { return }
                self.micMonitor.frame(now: self.micSeconds)
                if self.openingMic {
                    self.openingMic = false
                    self.recording = true
                    if !self.busy {
                        self.status = self.reviewingVoice ? "Recording · Press ⌃⌥R to review" : "Listening…"
                    }
                }
                self.trackSpeech((level, seconds), session: self.voiceSession)
            }
        } failed: { [weak self] message in
            Task { @MainActor in
                guard let self, attempt == self.micAttempt else { return }
                // The microphone itself may be fine. Try once more without echo cancellation.
                if self.echoCancelled { self.startCapture(retry: true) } else { self.voiceFailure(message) }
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
        if liveEars {
            livePhrase = ""
            livePhraseStart = nil
            if !continuing { startEars() }
            return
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
        request.requiresOnDeviceRecognition = config?.voice != "system"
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
        streamSeconds = 0
        if replyEnds.isFinite { replyEnds = 0 }
        transcription = Task { [weak self] in
            do {
                try await LocalDictation.transcribe(audio, locale: locale) { [weak self] update in
                    guard let self, utterance == id else { return }
                    hear(update.text, final: update.final, start: update.start)
                }
                // The audio ended because the person finished the recording by hand.
                guard let self, utterance == id, finishing != nil else { return }
                submitTurn()
            } catch {
                guard let self, utterance == id, !Task.isCancelled else { return }
                voiceFailure("On-device dictation stopped. \(error.localizedDescription)")
            }
        }
    }
    #endif

    // Opens the line to OpenAI for this microphone session.
    private func startEars() {
        ears?.stop()
        do {
            let line = try LiveEars(node: bridge.node, script: bridge.script, dataDirectory: bridge.dataDirectory) { [weak self] line, event in
                self?.heardLive(event, from: line)
            }
            ears = line
            feed.send(to: { [weak line] in line?.append($0) })
        } catch {
            ears = nil
            heardLive(.failed(error.localizedDescription), from: nil)
        }
    }

    // The line sends each word as it is said, and a hand-over once an instruction is complete. A hand-over closes the
    // phrase, as the Mac's recognizer does at a pause.
    private func heardLive(_ event: LiveEars.Event, from line: LiveEars?) {
        guard line === ears else { return }
        switch event {
        case .open: flow.note("heard", "Line to OpenAI open")
        case .resting: flow.note("heard", "Line to OpenAI resting", detail: "No words for a while. It opens again when you speak.")
        case .heard(let words, let start):
            if livePhrase.isEmpty { livePhraseStart = start }
            livePhrase += words
            hear(Self.tidied(livePhrase), final: false, start: livePhraseStart ?? start)
            // "Stop" and words that ask for nothing leave no phrase behind.
            if heard.text.isEmpty {
                livePhrase = ""
                livePhraseStart = nil
            }
        case .handover:
            guard !livePhrase.isEmpty else { return }
            let phrase = Self.tidied(livePhrase)
            let start = livePhraseStart ?? 0
            livePhrase = ""
            livePhraseStart = nil
            hear(phrase, final: true, start: start)
        case .failed(let reason):
            earsFailed = true
            ears?.stop()
            ears = nil
            feed.send(to: nil)
            livePhrase = ""
            livePhraseStart = nil
            flow.note("heard", "Listening through OpenAI stopped", detail: reason + " Bob listens on this Mac for the rest of the call.", failed: true)
            heard.close()
            // The line may have broken off in the middle of a sentence. Its phrase counts as closed once no words have
            // come for 2.5 s, as when Bob closes one himself, so the Mac's recognizer can take the sentence on.
            sinceClosed = min(sinceClosed, sinceWords - 2.3)
            localLocale = installedLocale
            guard localLocale != nil else { voiceFailure("Listening through OpenAI stopped. \(reason)"); return }
            nextUtterance(continuing: true)
        }
    }

    // The line sends marks apart from the words, as in "myself .So", and one that ends the phrase before comes with the next one.
    nonisolated static func tidied(_ words: String) -> String {
        words.replacing(#/^[\s.,;:!?…]+/#, with: "").replacing(#/\s+([.,;:!?…]+)\s*(?=\p{L}|$)/#) { "\($0.1) " }.trimmingCharacters(in: .whitespaces)
    }

    // Words from the on-device recognizer or the line. A phrase closes about a second
    // after a pause while listening goes on, so nothing said in between is lost.
    func hear(_ phrase: String, final: Bool, start: Double = 0) {
        let said = phrase.trimmingCharacters(in: .whitespacesAndNewlines)
        // A breath or a click can come back as a lone full stop. It is no word and starts nothing.
        let wordless = !said.contains { $0.isLetter || $0.isNumber }
        let overBob = !spokenReply.isEmpty && start < replyEnds
        let phrase = wordless ? "" : overBob ? VoiceCommand.withoutEcho(phrase, reply: spokenReply) : phrase
        if final, !wordless, phrase.count < said.count { flow.note("heard", "Left out Bob's own voice", detail: said) }
        if conversation || pauseReason != nil || pending != nil || typing && turn != nil {
            switch VoiceCommand(phrase) {
            case .end:
                flow.note("heard", "You ended the call", detail: phrase)
                kill()
                return
            case .interrupt where !answersApp(phrase):
                flow.note("heard", "You said stop", detail: phrase)
                heard = TurnText()
                draft = ""
                recallStopped("the person said to stop.")
                interrupt()
                stopDrawing()
                return
            default: break
            }
        }
        // Without echo cancellation the microphone hears Bob too. Only a finished phrase tells his voice from the person's.
        if overBob && !final && !echoCancelled { return }
        if heard.text.isEmpty, !phrase.isEmpty {
            do { try bridge.prepare() }
            catch { status = "Could not prepare Joint Bob. \(error.localizedDescription)" }
            heardOverBob = false
            probed = ""
            forgetPlans()
            // What Bob started for words that were never sent, such as a stray "um", belongs to no request.
            early.asking?.cancel()
            early.task?.cancel()
            early = EarlyWork()
            if let browser = workingBrowser(""), let page = pageInFront(browser), page.host != bobURL.host, let site = Desktop.site(page) {
                early.looking = (browser, site)
            }
            if conversation { startTurn(phrase) }
            flow.firstWords(phrase)
        }
        heardOverBob = heardOverBob || overBob
        if heard.accept(phrase, final: final) {
            sinceWords = 0
            audibleMark = activity.audible
            quietAtWords = activity.quiet
        }
        if final { sinceClosed = 0 }
        if final, !phrase.isEmpty { flow.note("heard", "Phrase", detail: phrase) }
        if !heard.text.isEmpty { draft = heard.text }
    }

    // The first words after a pause carry on the request in progress, wait for
    // its action to finish, or replace it.
    private func startTurn(_ words: String) {
        speaker.stopSpeaking(at: .immediate)
        // The recognizer closed a phrase at a pause and the sentence went on. What Bob started is harmless
        // to repeat, so the whole sentence runs.
        let goesOn = ranEarly && sinceSent < 1.6
        // Jev says what other words are to the request before them.
        let apart = config?.jev == true && !TurnText.finishes(words)
        guard turn != nil || goesOn && !apart else {
            result = ""
            status = "Listening…"
            return
        }
        // A task that waits for an answer goes on waiting until the words turn out to be a new request.
        if pending != nil || pauseReason != nil { return }
        let addsOn = TurnText.addsOn(words)
        if acted && addsOn && !goesOn { return }
        let earlier = goesOn || Self.sentenceWentOn(acted: acted, restarts: restarts, addsOn: addsOn, sinceSent: sinceSent) ? sentText : ""
        // Bob waits: these words say what becomes of the request. Words that come after others cannot, and those wait for it.
        if let working, earlier.isEmpty || apart && !working.begun {
            guard aside == nil else { return }
            onHold = true
            flow.note("heard", working.begun ? "The work inside the app waits for these words" : "The request before these words waits for them", detail: words)
            status = "Listening…"
            return
        }
        flow.note("heard", !earlier.isEmpty ? "More words came, so the request starts again" : "New words replaced this request", detail: words)
        if earlier.isEmpty { recallStopped("the person spoke again.") }
        if turn != nil { interrupt(carryingOn: !earlier.isEmpty) } else { result = "" }
        heard = TurnText(earlier)
        // The parts of it Bob has carried out stay done.
        if !earlier.isEmpty { early = sentEarly }
        if !earlier.isEmpty { flow.note("heard", "Carries on the request before it", detail: earlier) }
        status = "Listening…"
    }

    // Whether the first words after a pause belong to the request Bob has just been sent. People pause in the middle
    // of a sentence, and Bob takes a long pause for its end. Words that follow within a few seconds go on with that
    // sentence while Bob has done nothing for it yet, or nothing that changes more when the request starts again:
    // a 37-word request was lost to the six words that finished it, 0.3 s after Bob had begun to read a page for it.
    nonisolated static func sentenceWentOn(acted: Bool, restarts: Bool, addsOn: Bool, sinceSent: Double) -> Bool {
        (!acted && addsOn) || ((!acted || restarts) && sinceSent < 5)
    }

    // A spoken yes or no to a confirmation or a paused task.
    private func answer(_ goOn: Bool, _ phrase: String) {
        // Bob's own voice must never confirm an action.
        if goOn && heardOverBob {
            flow.note("heard", "Ignored a yes said while Bob was speaking", detail: phrase, failed: true)
            return
        }
        flow.note("heard", goOn ? "You said yes" : "You said no", detail: phrase)
        if let step = pending {
            resolveApproval(goOn, remember: goOn && step.canRememberApproval && phrase.localizedCaseInsensitiveContains("always"))
        } else if goOn {
            resumeAutomation()
        } else {
            interrupt()
        }
    }

    // The request is complete once the recognizer has closed its last phrase and no words follow. The recognizer
    // hears the pause itself. The loudness of the microphone decides nothing here: a quiet voice reads as silence,
    // and a request that ended on it lost its last words.
    func trackTurn(_ sample: (level: Float, seconds: Double)) {
        activity.update(level: sample.level, seconds: sample.seconds)
        streamSeconds += sample.seconds
        sinceWords += sample.seconds
        sinceClosed += sample.seconds
        sinceSent += sample.seconds
        guard !reviewingVoice, finishing == nil else { return }
        // When the person speaks on, the recognizer reports the next words together with the phrase it closes.
        let closed = heard.settled && sinceClosed >= 0.2
        // A waiting task takes a spoken yes or no once nothing follows it. The recognizer reports about once a
        // second, so words that follow an open "yes" have arrived by then. Other words become a new request.
        if pending != nil || pauseReason != nil, let goOn = VoiceCommand.answer(heard.last), closed || sinceWords >= 1.2 {
            let words = heard.last
            // The recognizer still holds the phrase open. A fresh one starts with the next words.
            if !heard.settled { nextUtterance(continuing: true) }
            heard = TurnText()
            draft = ""
            answer(goOn, words)
            return
        }
        startPart()
        startPlanned()
        if heard.text.isEmpty {
            // The recognizer took the words back.
            if aside == nil { onHold = false }
            if !conversation && sinceWords >= 9 { noTranscript() }
            if speaker.isSpeaking { audibleMark = activity.audible }
            // Someone spoke and the recognizer returned nothing.
            if conversation, activity.quiet >= 1.5, activity.audible - audibleMark >= 1 {
                flow.note("heard", "Sound without words", detail: String(format: "About %.1f s of sound and the recognizer returned no words",
                                                                              activity.audible - audibleMark), failed: true)
                audibleMark = activity.audible
            }
        } else if heard.settled {
            // Words that end as if more follows wait for the rest.
            guard closed, sinceWords >= (heard.unfinished ? 3.5 : 0) else { planAhead(); return }
            flow.note("heard", "End of the request", detail: heard.unfinished
                ? String(format: "No new words for %.1f s. The words end as if more follows, so Bob waited longer.", sinceWords)
                : "The recognizer closed the phrase and no words followed.")
            submitTurn()
        } else if sinceWords >= (liveEars ? 4.5 : 2.5) {
            // The recognizer left the phrase open, as it does with echo cancellation. Close it and start a fresh one.
            flow.note("heard", "Phrase closed by Bob",
                      detail: String(format: "No new words for %.1f s and the recognizer left it open: ", sinceWords) + heard.text)
            heard.close()
            nextUtterance(continuing: true)
        } else if early.steps.isEmpty || activity.quiet >= 0.2 || dictating {
            // Once Bob has started, the words are read again each time the voice rests, and not with every word of an
            // email. A text he writes down goes in word by word.
            planAhead()
        }
    }

    // The person is in the middle of a text that goes into the window in front.
    private var dictating: Bool { (early.steps + (ahead?.plan.plan.steps ?? [])).contains { $0.kind == "dictate" } }

    // Bob has read these words ahead of the pause, so he starts on what is complete. The recognizer takes another second to close
    // the phrase, and words that still come go on with the request.
    private func startPlanned() {
        let work = early
        guard turn == nil || working?.begun == true && ahead?.plan.plan.aside == true, pending == nil, pauseReason == nil, carried == nil,
              work.asking == nil, work.task == nil, !work.failed, let ahead, let steps = ahead.plan.plan.steps, let settings = ahead.plan.plan.config, Self.stillAsking(ahead.words, in: heard.text) else { return }
        // The line's words come up to 1.2 s after the voice: until then one can be on its way, such as "Safari" after "minimize".
        let complete = rests && (!liveEars || activity.quiet >= 1.3) && ahead.words == Self.wordsOnly(heard.text)
        let ready = Step.ready(steps, said: ahead.plan.plan.ready, rested: complete ? activity.quiet : 0)
        guard ready > 0, work.planned != (ahead.words, ready) else { return }
        work.planned = (ahead.words, ready)
        carryOut(Array(steps.prefix(ready)), config: settings, work: work)
    }

    // The voice rests, and the recognizer has brought all it said. The recognizer is up to a second behind: words it
    // brought while the voice was still heard can end in the middle of one, as in "search for Hus". A voice the meter
    // does not hear says nothing about a rest.
    private var rests: Bool { activity.audible >= 0.3 && activity.quiet >= (quietAtWords >= 0.25 ? 0.3 : 1.1) }

    // The words alone, so a full stop the recognizer adds when it closes a phrase changes nothing.
    fileprivate static func wordsOnly(_ text: String) -> String {
        text.lowercased().split { !$0.isLetter && !$0.isNumber }.joined(separator: " ")
    }

    // A delayed answer about an earlier prefix must not start after a correction.
    static func stillAsking(_ prefix: String, in text: String) -> Bool {
        let words = wordsOnly(text) + " ", start = wordsOnly(prefix) + " "
        guard words.hasPrefix(start) else { return false }
        let rest = words.dropFirst(start.count)
        return !rest.contains(#/\b(?:actually|instead|rather|cancel|stop|wait|no|not|don t)\b/#)
    }

    // Whether the words said since then go on with where to open it: "open YouTube", and then "in Chrome". The
    // recognizer writes that as "and Chrome" at times.
    static func namesPlace(after prefix: String, in text: String) -> Bool {
        let next = wordsOnly(text).dropFirst(wordsOnly(prefix).count).split(separator: " ")
        guard let first = next.first else { return false }
        return ["in", "on", "using", "with"].contains(first)
            || first == "and" && next.dropFirst().prefix(2).contains { Step.Browser(rawValue: String($0)) != nil }
    }

    // A command the built-in rules read as complete need not wait out the pause. Bob asks them while the
    // person may still be speaking, so their answer is ready when the request ends.
    private func planAhead() {
        let text = heard.text, words = Self.wordsOnly(text)
        let during = working
        guard conversation, turn == nil || during != nil, pending == nil, pauseReason == nil, carried == nil,
              !heard.unfinished, !ignorable(text) else { return }
        if turn == nil, rests { thinkAhead(text, words) }
        guard words != probed else { return }
        // Coalesce updates while a prefix is being read. Cancelling every time a word arrives
        // can leave even a complete destination waiting until the person stops speaking. Two questions run at a time,
        // so the last words need not wait for the answer about the ones before them.
        if !(words + " ").hasPrefix(probed + " ") { stopProbes() }
        guard probes.count < 2 else { return }
        probed = words
        let work = early
        let began = Date()
        probes[words] = Task {
            defer { if !Task.isCancelled { probes[words] = nil } }
            do {
                let plan: MasterResponse
                if let during { plan = try await planDuring(during, text) }
                else { plan = try await quickPlan(text, ahead: true, after: work) }
                // The answer about fewer words can come after the one about more.
                guard !Task.isCancelled, ahead.map({ !($0.words + " ").hasPrefix(words + " ") }) ?? true else { return }
                ahead = (words, text, (plan, began, Date()))
                if during != nil { heed(plan, words) }
            } catch is CancellationError {
            } catch {
                flow.note("heard", "Could not read the request ahead of the pause", detail: error.localizedDescription)
            }
        }
    }

    // The words said during a request are read while they are still being said. Once they plainly ask for something else, the
    // request goes on, and once they plainly finish its sentence, both are one. Of 54 made-up pairs the first three words of
    // those that ask for something else came to 0.74 at most, and of those that go on with the request to 0.48 at least.
    private func heed(_ plan: MasterResponse, _ words: String) {
        guard onHold, let working, aside == nil, Self.stillAsking(words, in: heard.text) else { return }
        if plan.aside == true || plan.leans.map({ $0 <= 0.25 }) == true { goOn() }
        else if !working.begun, restarts, (plan.leans ?? 0) >= 0.9 { finishSentence() }
    }

    private func goOn() {
        guard onHold else { return }
        onHold = false
        if turn != nil { status = "Working…" }
    }

    // The words being said finish the sentence Bob was sent last: both are read as one.
    private func finishSentence() {
        let sentence = sentText, done = sentEarly
        flow.note("heard", "These words finish the request before them", detail: heard.text)
        let waiting = waits
        interrupt(carryingOn: true)
        waits = waiting
        heard.follow(sentence)
        draft = heard.text
        early = done
        status = "Listening…"
    }

    // Sends words that were said during a request, which ends for them when it is still in progress. What the person said after
    // them is read anew: it comes after this request now.
    private func sendNext(_ text: String, planned: Planned? = nil, carrying work: StoppedWork? = nil, did done: EarlyWork? = nil) {
        // The person may be saying the next thing already.
        let next = said, waiting = waits, saying = early
        (said, aside) = ([], nil)
        if turn != nil { interrupt(carryingOn: done != nil) }
        waits = waiting
        carried = work
        early = done ?? EarlyWork()
        draft = text
        send(planned: planned?.plan.steps?.isEmpty == false ? planned : nil)
        early = saying
        if !heard.text.isEmpty { draft = heard.text }
        for one in next {
            one.read.cancel()
            takeUp(one.text, after: one.done)
        }
    }

    // What neither the rules nor Jev can place is for the planning model, whose answer takes a second or two. The
    // recognizer needs another second to close the phrase, so Bob asks once the voice rests and the answer is on its way
    // when the request ends. Each further pause in a request has to be longer than the one before: every question counts
    // toward what the provider allows in a minute.
    private func thinkAhead(_ text: String, _ words: String) {
        let found = ahead?.words == words && ahead?.plan.plan.steps?.isEmpty == false
        guard config?.planner != nil, !found, thinking?.words != words, activity.quiet >= 0.3 * Double(early.thoughts) else { return }
        early.thoughts += 1
        thinking?.answer.cancel()
        let answer = Task {
            let began = Date()
            let (apps, named, open) = await DesktopApp.available(config, text: text, lastApp: lastApp)
            var request = planRequest(text, apps: apps, named: named, open: open, after: early)
            request.ahead = true
            // The whole plan comes at the end, so a step sent before it is not needed here.
            let plan = try await bridge.request(request, onStep: { _, _ in })
            return (plan: plan, began: began, ready: Date())
        }
        thinking = (words, answer)
        Task {
            guard let plan = try? await answer.value, thinking?.words == words else { return }
            ahead = (words, text, plan)
        }
    }

    private func forgetPlans() {
        stopProbes()
        thinking?.answer.cancel()
        thinking = nil
        ahead = nil
    }

    private func stopProbes() {
        for probe in probes.values { probe.cancel() }
        probes = [:]
    }

    // A plan request with what the Mac knows about its apps: the one in front, the installed ones the words name,
    // the ones every Mac has, and the ones that are open.
    private func planRequest(_ text: String, apps: [DesktopApp], named: [String], open: [DesktopApp], after work: EarlyWork) -> MasterRequest {
        var request = MasterRequest(op: "plan", text: text, history: history, apps: apps, lastApp: lastApp, lastBrowser: lastBrowser)
        request.front = DesktopApp.front
        request.named = named
        request.systemApps = SystemApp.all
        request.open = open
        request.have = DesktopApp.known(config)
        // A drawing that has only begun has no part to name yet.
        request.drawn = drawing.parts.isEmpty && !pens.isEmpty ? ["drawing"] : drawing.parts.map(\.name)
        request.drewLast = drewLast
        // As it was when these words began, and so is what they write on.
        work.scrolled = work.scrolled ?? scrolled
        request.scrolled = work.scrolled
        request.weekStart = Calendar.current.firstWeekday
        request.goes = true
        // What they brought already is no part of it.
        work.writing = work.writing ?? dictation.going(on: desktop(config), in: NSWorkspace.shared.menuBarOwningApplication?.bundleIdentifier)
        request.writing = work.writing
        request.linked = linked.flatMap { $0.absoluteString.count > 1_000 ? nil : $0 }
        request.browser = workingBrowser(text)
        // The contents never go into a plan. A different front page cannot inherit earlier links, and a sheet takes links
        // as a table of their own.
        if holdsLinks {
            let front = NSWorkspace.shared.menuBarOwningApplication?.bundleIdentifier
            let browsing = front.map(Step.Browser.supports) == true
            request.heldLinks = browsing ? pageLinksAt != nil && front.flatMap(pageInFront) == pageLinksAt : front.map(Desktop.opensTables) != true
        }
        // The website of the page in front. Jev and the planning model use it to tell a request for that website from
        // one for the web or for another app. Joint Bob's own page is no website to work in: Bob finds its way there
        // by itself.
        if let page = request.browser.flatMap(pageInFront) {
            if page.host != bobURL.host { request.site = Desktop.site(page) }
            else if page.port == bobURL.port { request.bobPage = true }
        } else if let page = work.page(behind: NSWorkspace.shared.menuBarOwningApplication?.bundleIdentifier) {
            request.browser = page.browser
            request.site = page.site
        }
        return request
    }

    // The page of the browser in front, whichever that is.
    private func pageInFront() -> URL? {
        NSWorkspace.shared.menuBarOwningApplication?.bundleIdentifier.flatMap { Step.Browser.supports($0) ? pageInFront($0) : nil }
            .flatMap { Desktop.site($0) == nil ? nil : $0 }
    }

    // The address of the page in front, when that page is in the browser Bob works in.
    private func pageInFront(_ browser: String) -> URL? {
        guard AXIsProcessTrusted(), let app = NSWorkspace.shared.menuBarOwningApplication, app.bundleIdentifier == browser else { return nil }
        return (try? desktop(config).frontTab(of: app))?.address
    }

    // The browser a web page of this request is in: the one the words name, the one the person works in, the one Bob
    // used last, or the one this Mac opens pages in. Bob reads no page in Firefox.
    private func workingBrowser(_ text: String) -> String? {
        let workspace = NSWorkspace.shared
        let named = Step.Browser.allCases.first {
            text.range(of: "\\b\($0.rawValue)\\b", options: [.regularExpression, .caseInsensitive]) != nil
        }?.bundleID
        let usual = Step(kind: "browser", target: "default", control: nil, value: nil, ifMissing: nil).opensIn
        return [named, workspace.menuBarOwningApplication?.bundleIdentifier, lastBrowser?.opensIn, lastApp, usual].compactMap { $0 }.first {
            Step.Browser.supports($0) && $0 != Step.Browser.firefox.bundleID && config?.permits($0) != false
                && workspace.urlForApplication(withBundleIdentifier: $0) != nil
        }
    }

    // What the built-in rules make of the words and, when they find nothing to do, whether the words name a command
    // in the menus of the app in front. Neither waits for a model. Ahead of the pause there is a moment to spare,
    // so Jev is asked too when it decides the standard actions.
    private func quickPlan(_ text: String, ahead: Bool = false, after work: EarlyWork) async throws -> MasterResponse {
        let (apps, named, open) = await DesktopApp.available(config, text: text, lastApp: lastApp)
        var request = planRequest(text, apps: apps, named: named, open: open, after: work)
        request.probe = true
        if !ahead { request.writing?.ended = true }
        var plan = try await bridge.request(request)
        // Bring the named app or site forward while the rest is still being dictated. Never run a partial
        // query or a menu action, and never use a result from an old or corrected utterance.
        func startDestination(_ response: MasterResponse) {
            guard let step = response.destination, ["open", "browser"].contains(step.kind), let settings = response.config else { return }
            Task {
                // The browser is named last, as in "open YouTube in Chrome". The next word says whether that follows.
                if step.kind == "browser", step.browser == nil { try? await Task.sleep(for: .seconds(0.3)) }
                guard work === early, work.steps.isEmpty, !work.failed, work.task == nil, work.asking == nil,
                      !heard.settled, turn == nil, pending == nil, pauseReason == nil, carried == nil,
                      Self.stillAsking(text, in: heard.text), !Self.namesPlace(after: text, in: heard.text) else { return }
                carryOut([step], config: settings, work: work)
            }
        }
        startDestination(plan)
        // A command of a menu is asked for in a few words, and with "could you please" and "for me" in a few more. "Play it" may be for the app in front.
        let plays = plan.steps?.count == 1 && plan.steps?.first?.kind == "media"
        if plan.steps?.isEmpty != false || plays, text.split(separator: " ").count <= 14, AXIsProcessTrusted(),
           let front = NSWorkspace.shared.menuBarOwningApplication,
           apps.contains(where: { $0.active && $0.id == front.bundleIdentifier }) {
            let pid = front.processIdentifier
            // The second question finds its worker ready once the menus are read.
            try bridge.prepare()
            let menu = await Task.detached { Desktop.menuTitles(pid: pid) }.value
            if !menu.isEmpty {
                request.menu = menu
                work.menu = (request.front, menu)
                plan = try await bridge.request(request)
            }
        }
        guard ahead, plan.steps?.isEmpty != false, plan.config?.jev == true else { return plan }
        request.ahead = true
        let read = try await bridge.request(request)
        startDestination(read)
        return read
    }

    // What the rules and Jev make of words said during work in a window: something for that work, or something of its own.
    private func planDuring(_ work: StoppedWork, _ text: String) async throws -> MasterResponse {
        let (apps, named, open) = await DesktopApp.available(config, text: text, lastApp: lastApp)
        var request = planRequest(text, apps: apps, named: named, open: open, after: early)
        request.probe = true
        request.ahead = true
        request.unfinished = .init(request: work.request, app: work.app, quick: work.begun ? nil : true)
        return try await bridge.request(request)
    }

    // What the quick plan made of exactly these words.
    private func planned(_ text: String) -> Planned? {
        // A dictated text is read once more at the end: its last sentence is complete now, and so is an order that came last.
        guard let ahead, ahead.words == Self.wordsOnly(text), ahead.plan.plan.steps?.contains(where: { $0.kind == "dictate" }) != true else { return nil }
        return ahead.plan
    }

    // A long request does not wait for its end. Once the person has gone on to a further instruction, Bob starts on
    // the ones before it. Jev says whether they have, so this takes Jev.
    private func startPart() {
        let text = heard.text, work = early
        guard config?.jev == true, turn == nil, pending == nil, pauseReason == nil, work.asking == nil, work.task == nil,
              !work.failed, text != work.weighed, !dictating else { return }
        work.weighed = text
        // The last place the person may have gone on from. Bob asks again about a place only when the words after it
        // have doubled.
        guard let cut = TurnText.cuts(text).last(where: { cut in
            let follow = cut.next.split(separator: " ").count
            return cut.said.split(separator: " ").count > work.reached && work.asked[cut.said].map { follow / 2 >= $0 } ?? true
        }) else { return }
        work.asked[cut.said] = cut.next.split(separator: " ").count
        let began = Date()
        work.asking = Task {
            defer {
                work.asking = nil
                work.weighed = ""
            }
            do {
                let (apps, named, open) = await DesktopApp.available(config, text: cut.said, lastApp: lastApp)
                var request = planRequest(cut.said, apps: apps, named: named, open: open, after: work)
                request.probe = true
                request.ahead = true
                request.rest = cut.next
                let plan = try await bridge.request(request)
                // The request may be over by now, and the recognizer may have changed the words.
                guard !Task.isCancelled, work === early, let steps = plan.steps ?? plan.destination.map({ [$0] }), !steps.isEmpty, let settings = plan.config,
                      Self.stillAsking(cut.said, in: heard.text) else { return }
                work.reached = cut.said.split(separator: " ").count
                let read = ["Said so far: " + cut.said] + (plan.route ?? []) + steps.map { "Step: " + $0.summary }
                flow.note("route", "A finished part of the request", detail: read.joined(separator: "\n"), since: began)
                carryOut(steps, config: settings, work: work)
            } catch is CancellationError {
            } catch {
                flow.note("heard", "Could not read a part of the request", detail: error.localizedDescription)
            }
        }
    }

    // Carries out the steps of a finished part while the person speaks on, as far as they open or place something.
    // A step that asks first, closes or quits waits for the whole request, and so does everything after it.
    private func carryOut(_ steps: [Step], config: MasterConfig, work: EarlyWork) {
        work.task = Task {
            defer {
                work.task = nil
                if work === early, turn == nil, recording { status = "Listening…" }
            }
            let desktop = desktop(config, beside: turn != nil, for: work)
            var done: Set<Int> = []
            for (index, step) in steps.enumerated() {
                if let place = work.place(of: step, besides: done) {
                    done.insert(place)
                    continue
                }
                // Moving a window takes Accessibility. Without it the whole request asks for it, as it always does.
                guard step.startsMidSpeech, step.kind != "window" || AXIsProcessTrusted() else { return }
                let began = Date()
                status = step.progress
                do {
                    var actual = step
                    let line = try await desktop.execute(step, after: Desktop.before(index, in: steps), reused: { actual.browser = $0 }, approve: { $0.opensNew })
                    try Task.checkCancellation()
                    // More words of a text are no news.
                    let goesOn = step.kind == "dictate" && work.steps.contains { $0.kind == "dictate" && $0.control == step.control }
                    done.insert(work.add(actual, line))
                    if step.kind == "browser" {
                        lastBrowser = actual
                        lastApp = nil
                        pageLinks.removeAll()
                    }
                    if !goesOn { flow.note("step", step.progress, detail: line, since: began) }
                    // Once the request is sent, it shows these lines itself.
                    if work === early { result = work.lines.joined(separator: "\n") }
                } catch is CancellationError {
                    return
                } catch {
                    // The whole request tries it again and says what went wrong.
                    work.failed = true
                    flow.note("step", step.progress, detail: error.localizedDescription, since: began, failed: true)
                    return
                }
            }
        }
    }

    // "Cancel" while nothing runs can be the answer to what an app just asked.
    private func answersApp(_ phrase: String) -> Bool {
        guard turn == nil, pending == nil, let last = history.last, last.role == "assistant" else { return false }
        return VoiceCommand.offered(phrase, in: last.text)
    }

    // Bob's last reply was a question, so a bare yes or no answers it.
    private func ignorable(_ text: String) -> Bool {
        guard let last = history.last, last.role == "assistant" else { return VoiceCommand.asksNothing(text) }
        let failed = last.text.hasPrefix("Stopped:") || last.text.contains("\nStopped:")
        return VoiceCommand.asksNothing(text, asked: last.text.contains("?"), retry: failed || scrolled != nil)
    }

    // Words that are complete while Bob is busy with another request.
    private func finishDuring() {
        let text = heard.text, done = early
        let reading = probes.removeValue(forKey: Self.wordsOnly(text))
        stopProbes()
        heard = TurnText()
        early = EarlyWork()
        draft = ""
        if StoppedWork.spoken(text) == .stops {
            flow.note("heard", "You said no, so the work stops", detail: text)
            interrupt()
            return
        }
        takeUp(text, after: done, reading: reading)
    }

    // Takes up what the person said during a request, one after the other. `done` is what Bob did of it while they spoke.
    private func takeUp(_ text: String, after done: EarlyWork, reading: Task<Void, Never>? = nil) {
        let read = Task { () -> Planned? in
            guard StoppedWork.spoken(text) == .adds else { return nil }
            await reading?.value
            if let known = planned(text) { return known }
            guard let working, !Task.isCancelled else { return nil }
            let began = Date()
            return (try? await planDuring(working, text)).map { ($0, began, Date()) }
        }
        said.append((text, done, read))
        guard aside == nil else { return }
        aside = Task {
            while let next = said.first, !Task.isCancelled {
                let read = await next.read.value
                guard !Task.isCancelled else { return }
                said.removeFirst()
                guard await weigh(next, read) else { return }
            }
            aside = nil
            // Work that waited for these words.
            if turn == nil, let work = waits.popLast() { resume(work) }
        }
    }

    // What becomes of words said during a request. A sound or a remark changes nothing. Words that lean on the request are added to
    // it. Others wait for its quick steps, and what is quick itself is done beside work in a window. Anything longer takes the
    // place of that work, which goes on afterwards when it is still wanted, and else gets a moment to finish first. Says whether
    // the request in progress is still the same.
    private func weigh(_ next: Said, _ read: Planned?) async -> Bool {
        let text = next.text, plan = read?.plan, steps = plan?.steps ?? []
        if StoppedWork.spoken(text) == .resumes || plan?.aside == true && steps.isEmpty {
            flow.note("heard", "These words ask for nothing, so the work goes on", detail: text)
            goOn()
            return true
        }
        if plan?.continuing == true, let working, working.begun ? !TurnText.addsOn(text) : restarts {
            add(text, to: working)
            return false
        }
        goOn()
        var patience = plan?.aside == true || plan?.wanted == true ? 0 : self.patience
        while turn != nil, working?.begun != true || patience > 0 || plan?.continuing == true {
            guard (try? await Task.sleep(for: .milliseconds(50))) != nil else { return false }
            if working?.begun == true { patience -= 0.05 }
        }
        guard turn != nil, let work = working else {
            // The request before these words is done.
            flow.note("heard", "Said while the action before was running", detail: text)
            sendNext(text, planned: read, did: next.done)
            return false
        }
        if plan?.aside == true {
            flow.note("heard", "Done beside the work, which goes on", detail: text)
            let beside = try? await carryOutBeside(steps, desktop(plan?.config, beside: true, for: next.done), after: next.done, saying: text)
            if let failure = beside?.failures.last { status = failure }
            return !Task.isCancelled
        }
        flow.note("heard", "New words stopped the work inside the app", detail: text)
        if plan?.wanted != true { recallStopped("the person asked for something else.") }
        sendNext(text, planned: read, carrying: work)
        return false
    }

    // Words that lean on the request in progress. Work in a window is carried on with them. A request Bob only reads or has begun
    // with quick steps is read again as one with them.
    private func add(_ text: String, to work: StoppedWork) {
        flow.note("heard", work.begun ? "New words stopped the work inside the app" : "These words finish the request before them", detail: text)
        if work.begun { sendNext(TurnText.join([later, text]), carrying: work) }
        else { sendNext(TurnText.join([sentText, text]), did: sentEarly) }
    }

    // The steps of a command that has nothing to do with the work in progress. What was done during the speech stays done.
    private func carryOutBeside(_ steps: [Step], _ desktop: Desktop, after work: EarlyWork, saying text: String) async throws -> (lines: [String], failures: [String]) {
        var lines: [String] = [], failures: [String] = [], next = 0
        for (index, step) in steps.enumerated() where index >= next {
            if await work.did(step) { continue }
            let began = Date()
            status = step.progress
            if step.kind == "scroll" { stopRolling() }
            do {
                let line = try await desktop.execute(step, after: Desktop.before(index, in: steps), approve: { _ in false })
                flow.note("step", step.progress, detail: line, since: began)
                lines.append(line)
            } catch let failure where !(failure is CancellationError) {
                flow.note("step", step.progress, detail: failure.localizedDescription, since: began, failed: true)
                failures.append(failure.localizedDescription)
                next = Step.next(after: index, in: steps) ?? steps.count
            }
        }
        if let last = steps.last { (drewLast, scrolled) = (last.draws, last.kind == "scroll" ? last : nil) }
        // The words after a drawing lean on it, also while other work goes on.
        if steps.last?.draws == true { recall(text, "Drawing it on the screen.") }
        return (lines, failures)
    }

    // Work goes on as it was before some words stopped it.
    private func resume(_ stopped: StoppedWork) {
        var stopped = stopped
        stopped.resumes = true
        if !stopped.queued.isEmpty {
            later = TurnText.join([stopped.queued, later])
            stopped.queued = ""
        }
        carried = stopped
        draft = stopped.request
        let saying = early, last = scrolled
        early = EarlyWork()
        send()
        (early, scrolled) = (saying, last)
        if !heard.text.isEmpty { draft = heard.text }
    }

    // Words typed while Bob works count as said then: "stop" ends the work, a yes or a no answers its question, and anything else goes to the work.
    private func typedMeanwhile(_ words: String) {
        if pending != nil || pauseReason != nil, let goOn = VoiceCommand.answer(words) {
            draft = ""
            answer(goOn, words)
            return
        }
        heard = TurnText()
        hear(words, final: true)
        if !heard.text.isEmpty { submitTurn() }
        if turn != nil { draft = "" }
    }

    private func submitTurn() {
        finishing?.cancel()
        finishing = nil
        if turn != nil, working != nil, pending == nil, pauseReason == nil, !reviewingVoice, !heard.text.isEmpty {
            finishDuring()
            return
        }
        stopProbes()
        let text = heard.text
        heard = TurnText()
        guard !text.isEmpty else { noTranscript(); return }
        // Words that stopped work inside an app: "no" leaves it stopped, and a sound that asks for nothing lets it go
        // on as it was. Anything else is added to it when the request is sent.
        if let stopped = carried, turn == nil, StoppedWork.spoken(text) != .adds {
            let goesOn = StoppedWork.spoken(text) == .resumes
            flow.note("heard", goesOn ? "These words ask for nothing, so the work goes on" : "You said no, so the work stays stopped", detail: text)
            carried = nil
            draft = ""
            if goesOn { resume(stopped) }
            return
        }
        if turn == nil, answersRolling(text) { return }
        // An open line picks up a stray "hey" or "um". It asks for nothing.
        if conversation && ignorable(text) {
            flow.note("heard", "Ignored, these words ask for nothing", detail: text, failed: true)
            draft = ""
            return
        }
        let combined = turn == nil ? TurnText.join([carried?.queued ?? "", text]) : text
        if turn == nil { carried?.queued = "" }
        draft = combined
        if reviewingVoice {
            reviewTranscript()
        } else if turn != nil, pending != nil || pauseReason != nil {
            // The task in progress waits for an answer. These words replace it, and work inside an app goes on with them.
            let stopped = working
            let queued = later
            flow.note("heard", stopped == nil ? "A new request replaced this one while it waited" : "New words stopped the work inside the app", detail: text)
            if stopped == nil { recallStopped("the person asked for something else while Bob waited for an answer.") }
            interrupt()
            carried = stopped
            draft = TurnText.join([queued, text])
            flow.note("heard", "Said while Bob waited for an answer", detail: text)
            send()
        } else if turn != nil {
            // An action is still running. These words carry on from it.
            flow.note("heard", "Kept until the running action finishes", detail: text)
            later = TurnText.join([later, text])
        } else {
            let ready = planned(combined)
            send(planned: ready)
            // The recognizer closes a phrase at a pause in the middle of a sentence too. What is harmless to repeat
            // runs again as a whole when the sentence goes on after all.
            ranEarly = turn != nil && ready?.plan.steps.map { !$0.isEmpty && $0.allSatisfy(\.repeatable) } == true
        }
    }

    // A reply would talk over someone who is still finishing the request.
    private func waitForPause() async throws {
        while recording, wordStream, activity.quiet < 2.2, sinceWords < 3 {
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    private func speak(_ reply: String) {
        let speech = AVSpeechUtterance(string: reply)
        speech.voice = config.flatMap { AVSpeechSynthesisVoice(language: $0.language) }
        guard localLocale != nil else {
            guardPlayback(reply)
            speaker.speak(speech)
            return
        }
        // On-device dictation keeps listening. Words that repeat the reply while
        // it plays are Bob's own voice.
        playbackTask?.cancel()
        spokenReply = reply
        replyEnds = .infinity
        speaker.speak(speech)
        playbackTask = Task {
            do { repeat { try await Task.sleep(for: .milliseconds(80)) } while speaker.isSpeaking }
            catch { return }
            replyEnds = streamSeconds + 0.3
        }
    }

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

    // Every change on a page of System Settings takes a yes, which is never kept for good. The pages with passwords and privacy are closed.
    fileprivate static func verifySettings() {
        func change(_ kind: String, _ control: String, _ value: String? = nil) -> Step {
            Step(kind: kind, target: MacSettings.app, control: control, value: value, ifMissing: nil)
        }
        for step in [change("press", "AXButton · Dark"), change("press", "AXRadioButton · When scrolling"), change("select", "AXRow · Chess"), change("set", "AXSlider · Tracking speed", "7")] {
            precondition(step.asksFirst && step.approvalFamily == "settings" && !step.canRememberApproval, step.summary + " did not ask")
        }
        precondition(change("press", "AXButton · Dark").approvalQuestion == "Change “Dark” in System Settings?")
        precondition(change("set", "AXSlider · Tracking speed", "7").approvalQuestion == "Set “Tracking speed” to “7” in System Settings?")
        precondition(change("press", "AXButton · Remove Printer").approvalFamily == "delete" && !change("scrollDown", "AXScrollArea · List").asksFirst)
        precondition(!Step(kind: "press", target: "com.test", control: "AXButton · Dark", value: nil, ifMissing: nil).asksFirst)
        precondition(MacSettings.open.isSuperset(of: MacSettings.belowGeneral.values))
        for page in [MacSettings.general, "com.apple.settings.PrivacySecurity.extension", "com.apple.Touch-ID-Settings.extension", "com.apple.Users-Groups-Settings.extension"] {
            precondition(!MacSettings.open.contains(page), page + " is open to Bob")
        }
    }

    // A drawing begins during the speech, begins again with all the words, goes on beside the next command, and goes away when told to.
    fileprivate static func verifyDrawing() async {
        // The stand-in reads "doodle …" as a drawing and "wipe …" as taking it away. It keeps the words, draws a hull, and a sail once it may.
        let script = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString), kept = script.path + ".drawn", goOn = script.path + ".on"
        defer { for file in [script.path, kept, goOn] { try? FileManager.default.removeItem(atPath: file) } }
        try! #"""
        read -r input || :
        listening='"config":{"planner":"fixture","voice":"system","language":"en-US","allowAllApps":false,"allowedApps":[],"speak":false,"readInbox":false,"jev":true,"shortcuts":{"show":"","mute":"","kill":""}}'
        say() { printf 'BOB_MASTER %s {%s}\n' "$1" "$2"; }
        case "$input" in *'"op":"config"'*) say "$2" "$listening"; exit ;; *'"op":"record"'*) say "$2" ""; exit ;; esac
        text=$(printf '%s' "$input" | /usr/bin/plutil -extract text raw -o - -)
        text=${text%.}
        case "$input" in *'"op":"draw"'*)
          printf '%s|%s\n' "$text" "$(printf '%s' "$input" | /usr/bin/plutil -extract parts json -o - - | /usr/bin/tr -d '\n')" >> "$0.drawn"
          case "$text" in *nothing*) say "$2" '"error":"No picture came"'; exit ;; esac
          say "$2" '"part":{"name":"hull","color":"#ffffff","width":4,"fill":"#ff5533","d":"M 100 300 L 300 300 L 250 400 Z"}'
          tries=0
          while [ ! -e "$0.on" ] && [ "$tries" -lt 400 ]; do sleep 0.05; tries=$((tries + 1)); done
          say "$2" '"part":{"name":"left sail","color":"#33aaff","width":4,"d":"M 200 300 L 200 100 L 280 280"}'
          say "$2" ""
          exit ;;
        esac
        case "$text" in
          *"this sheet") say "$2" '"steps":[{"kind":"hide","target":"com.test.Absent"}],'"$listening" ;;
          doodle*) say "$2" '"aside":true,"steps":[{"kind":"draw","target":"screen","value":"'"$text"'"}],'"$listening" ;;
          *sail) say "$2" '"aside":true,"steps":[{"kind":"erase","target":"screen","options":["left sail"]}],'"$listening" ;;
          wipe*) say "$2" '"aside":true,"steps":[{"kind":"erase","target":"screen"}],'"$listening" ;;
          *) say "$2" '"steps":[{"kind":"hide","target":"com.test.Absent"}],'"$listening" ;;
        esac
        """#.write(to: script, atomically: true, encoding: .utf8)
        let drawing = Drawing { CGRect(x: -30_000, y: -30_000, width: 1600, height: 1000) }
        let model = MasterModel(bridge: MasterBridge(node: "/bin/sh", script: script.path, dataDirectory: ""), bobURL: URL(string: "http://localhost")!, drawing: drawing)
        func settle(_ done: () -> Bool) async {
            for _ in 0..<500 where !done() { try! await Task.sleep(for: .milliseconds(20)) }
        }
        func finish(_ now: Bool) {
            if now { FileManager.default.createFile(atPath: goOn, contents: nil) } else { try! FileManager.default.removeItem(atPath: goOn) }
        }
        func asked() -> [String] { ((try? String(contentsOfFile: kept, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init) }
        var names: [String] { drawing.parts.map(\.name) }
        func say(_ words: String) async {
            model.trackTurn((level: 0, seconds: 6))
            model.trackTurn((level: 0.2, seconds: 0.5))
            model.hear(words, final: false)
            model.trackTurn((level: 0.2, seconds: 0.1))
            await settle { model.ahead?.words == words.lowercased() }
            model.hear(words + ".", final: true)
            model.trackTurn((level: 0, seconds: 0.4))
            await settle { model.turn == nil }
        }
        // Words that are read while they are said, and a rest after them.
        func begin(_ words: String) async {
            model.trackTurn((level: 0.2, seconds: 0.5))
            model.hear(words, final: false)
            model.trackTurn((level: 0.2, seconds: 0.1))
            await settle { model.ahead?.words == words }
            model.trackTurn((level: 0, seconds: 1.2))
            await settle { names == ["hull"] }
        }
        model.refresh()
        await settle { model.plannerLabel == "fixture" }
        model.conversation = true
        // The drawing begins as soon as the voice rests.
        await begin("doodle a boat")
        precondition(names == ["hull"] && !model.busy && model.heard.text == "doodle a boat", "The drawing waited for the end of the phrase: \(names) | \(model.status)")
        precondition(drawing.panel?.ignoresMouseEvents == true && drawing.panel!.level < .floating && drawing.panel!.level > .normal, "The drawing lies in the way")
        // The person goes on: it begins again with all the words, and nothing is drawn twice.
        model.trackTurn((level: 0.2, seconds: 0.3))
        model.hear("doodle a boat with a sail", final: false)
        // Once Bob has begun, the words are read again each time the voice rests.
        model.trackTurn((level: 0, seconds: 0.25))
        await settle { model.ahead?.words == "doodle a boat with a sail" }
        model.trackTurn((level: 0, seconds: 1.2))
        await settle { asked().count == 2 }
        finish(true)
        await settle { names == ["hull", "left sail"] && model.pens.isEmpty }
        model.hear("Doodle a boat with a sail.", final: true)
        model.trackTurn((level: 0, seconds: 0.4))
        await settle { !model.busy }
        precondition(asked() == ["doodle a boat|[]", "doodle a boat with a sail|[]"] && names == ["hull", "left sail"] && model.result == "Drawing it on the screen.",
                     "More words did not begin the drawing again: \(asked()) | \(names) | \(model.result)")
        // Words that are for an app after all take it away, and a word the recognizer corrects begins it again.
        drawing.erase()
        finish(false)
        await begin("doodle a line")
        model.hear("doodle a line in this sheet.", final: true)
        model.trackTurn((level: 0, seconds: 0.4))
        await settle { !model.busy && model.pens.isEmpty }
        precondition(names.isEmpty && !model.result.contains("Drawing"), "A drawing that was none stayed: \(names) | \(model.result)")
        await begin("doodle a bot")
        model.hear("doodle a boat.", final: true)
        model.trackTurn((level: 0, seconds: 0.4))
        await settle { asked().count == 5 }
        finish(true)
        await settle { model.pens.isEmpty && !model.busy }
        precondition(asked().suffix(2) == ["doodle a bot|[]", "doodle a boat|[]"] && names == ["hull", "left sail"], "A corrected word made a second drawing: \(asked()) | \(names)")
        // The next command is carried out while Bob still draws, and what is on the screen goes along with a further drawing.
        finish(false)
        await say("doodle a tree")
        precondition(!model.busy && model.pens.count == 1, "The request waited for its drawing")
        await say("tidy up")
        precondition(model.result == "com.test.Absent is not open." || model.status == "com.test.Absent is not open.", "The next command waited for the drawing: \(model.status)")
        finish(true)
        await settle { model.pens.isEmpty }
        precondition(asked().last!.hasPrefix("doodle a tree|") && asked().last!.contains("left sail"), "The drawing left out what was there: " + asked().last!)
        // One part goes by its name, and all of it, also while Bob still draws.
        await say("wipe the sail")
        precondition(names == ["hull"], "Not only the sail went: \(names)")
        finish(false)
        await say("doodle a cloud")
        await say("wipe that")
        let count = asked().count
        finish(true)
        try! await Task.sleep(for: .milliseconds(300))
        precondition(names.isEmpty && model.pens.isEmpty && drawing.panel == nil && asked().count == count, "The drawing did not go away: \(names)")
        // A drawing that fails says so, and the end of the call takes everything away.
        await say("doodle nothing")
        await settle { model.pens.isEmpty }
        precondition(model.status == "No picture came" && names.isEmpty, "A drawing that failed: \(model.status)")
        await say("doodle a boat")
        await settle { !names.isEmpty }
        model.kill()
        try! await Task.sleep(for: .milliseconds(300))
        precondition(names.isEmpty && model.pens.isEmpty, "The drawing outlived the call")
        // A part under a name that is there takes its place, a broken one is left out, and letters become lines.
        let line = DrawnPart(name: "sun", color: "#ffee33", width: 4, d: "M 0 0 L 30 40 60 80")
        drawing.add(line)
        drawing.add(DrawnPart(name: "note", color: "#ffffff", text: "Hi, שלום", x: 500, y: 300, size: 40))
        drawing.add(DrawnPart(name: "sun", color: "#ff0000", width: 9, d: "M 10,10 Q 20 20 30 10 C 1 2 3 4 5 6 Z"))
        for wrong in ["M 10", "M 10 10 C 1 2 3 4", "M 10 10 L"] { drawing.add(DrawnPart(name: "wrong", color: "#ffffff", d: wrong)) }
        precondition(names == ["sun", "note"] && drawing.parts[0].width == 9, "The parts: \(drawing.parts)")
        precondition(Drawing.length(line.shape!) == 100 && abs(drawing.parts[1].shape!.boundingBox.midX - 500) < 5, "A line or a text is out of place")
        drawing.erase()
        print("Drawing checks passed")
    }

    // Stands in for the window in front and keeps each text that goes in.
    private final class Notepad: Dictation {
        var texts: [String] = []
        override func write(_ step: Step, on desktop: Desktop) async throws -> String {
            texts.append(step.value!)
            return "Wrote it down."
        }
    }

    fileprivate static func verifyDictation() async {
        // The stand-in reads "jot …" as a text to write down, unless it ends as an order. An "errand" takes it a moment. Words for the text that
        // come meanwhile are read again once it is done.
        let script = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: script) }
        try! #"""
        read -r input || :
        listening='"config":{"planner":"fixture","voice":"system","language":"en-US","allowAllApps":false,"allowedApps":[],"speak":false,"readInbox":false,"jev":true,"shortcuts":{"show":"","mute":"","kill":""}}'
        say() { printf 'BOB_MASTER %s {%s}\n' "$1" "$2"; }
        case "$input" in *'"op":"config"'*) say "$2" "$listening"; exit ;; *'"op":"record"'*) say "$2" ""; exit ;; esac
        text=$(printf '%s' "$input" | /usr/bin/plutil -extract text raw -o - -)
        case "$input" in *'"unfinished"'*) say "$2" '"leans":0,'"$listening"; exit ;; esac
        case "$text" in
          *list|*list.) say "$2" '"steps":[{"kind":"hide","target":"com.test.Absent"}],'"$listening" ;;
          [Jj]ot*) case "$text" in *' '*' '*' '*' '*) ready=1 ;; *) ready=0 ;; esac
             say "$2" '"ready":'$ready',"steps":[{"kind":"dictate","target":"com.test.Absent","control":"text","value":"'"${text#* }"'"}],'"$listening" ;;
          [Ll]etter*)
             steps= ready=-1
             write() { ready=$((ready + 1)); steps="$steps,"'{"kind":"dictate","target":"com.test.Absent","control":"'"$1"'","value":"'"$2"'"}'; }
             case "$text" in *" to dana"*) write to dana@boats.example ;; esac
             case "$text" in *" about lunch"*) write subject Lunch ;; esac
             case "$text" in *" jot "*) words=${text#* jot }; write text "${words%% tidy*}" ;; esac
             case "$text" in *" at nine"*) ready=3 ;; esac
             case "$text" in *" tidy"*) steps="$steps,"'{"kind":"hide","target":"com.test.Absent"}' ;; esac
             say "$2" '"ready":'$ready',"steps":['"${steps#,}"'],'"$listening" ;;
          *) case "$input" in *'"probe":true'*) say "$2" "$listening"; exit ;; esac
             sleep 0.6
             say "$2" '"reply":"Errand done",'"$listening" ;;
        esac
        """#.write(to: script, atomically: true, encoding: .utf8)
        let paper = Notepad()
        let model = MasterModel(bridge: MasterBridge(node: "/bin/sh", script: script.path, dataDirectory: ""), bobURL: URL(string: "http://localhost")!, dictation: paper)
        model.trusted = { true }
        func settle(_ done: () -> Bool) async {
            for _ in 0..<500 where !done() { try! await Task.sleep(for: .milliseconds(20)) }
        }
        // The person goes on speaking, so the voice never rests.
        func speak(_ words: String) async {
            model.trackTurn((level: 0.2, seconds: 0.3))
            model.hear(words, final: false)
            model.trackTurn((level: 0.2, seconds: 0.1))
            await settle { model.ahead?.words == wordsOnly(words) }
            model.trackTurn((level: 0.2, seconds: 0.1))
            await settle { model.early.task == nil }
        }
        func end(_ words: String) async {
            model.hear(words, final: true)
            model.trackTurn((level: 0, seconds: 0.4))
            await settle { model.turn == nil && model.aside == nil }
        }
        model.refresh()
        await settle { model.plannerLabel == "fixture" }
        model.conversation = true
        // The first words may still become something else. From the fourth on they go in while the person speaks, more words follow them, and the
        // end brings the full stop.
        await speak("jot the boat")
        precondition(paper.texts.isEmpty, "Two words went in: \(paper.texts)")
        await speak("jot the boat leaves at")
        await speak("jot the boat leaves at nine from here")
        precondition(paper.texts == ["the boat leaves at", "the boat leaves at nine from here"] && !model.busy, "The text waited for the end: \(paper.texts)")
        var letter = "letter"
        await end("Jot the boat leaves at nine from here.")
        precondition(paper.texts.dropFirst(2) == ["the boat leaves at nine from here."] && model.result == "Wrote it down.", "The end of the text: \(paper.texts) | \(model.result)")
        // One phrase can hold a whole message and an order after it. Each part goes in once the next one shows that it is complete.
        paper.texts = []
        for (words, written) in [("to dana", []), ("about lunch", ["dana@boats.example"]), ("jot we land", ["dana@boats.example", "Lunch"]), ("at nine", ["dana@boats.example", "Lunch", "we land at nine"]),
                                 ("tidy", ["dana@boats.example", "Lunch", "we land at nine"])] {
            letter += " " + words
            await speak(letter)
            precondition(paper.texts == written && !model.busy, "After “\(letter)”: \(paper.texts)")
        }
        await end(letter)
        precondition(paper.texts.count == 3 && model.result.hasSuffix("com.test.Absent is not open."), "The end of the message: \(paper.texts) | \(model.result)")
        // Words that turn out to be an order take the text back.
        paper.texts = []
        await speak("jot all of the tasks down")
        await end("Jot all of the tasks down in a list.")
        precondition(paper.texts == ["all of the tasks down", ""] && !model.result.contains("Wrote"), "The text stayed: \(paper.texts) | \(model.result)")
        // Words said while a quick request is still being read are written once it is done.
        paper.texts = []
        model.draft = "an errand"
        model.send()
        await speak("jot see you at the harbour")
        precondition(model.turn != nil && paper.texts.isEmpty, "The text did not wait for the request before it: \(paper.texts)")
        await end("Jot see you at the harbour.")
        precondition(paper.texts == ["see you at the harbour."] && model.result == "Wrote it down.", "After the request: \(paper.texts) | \(model.result) | \(model.status)")
        model.kill()
        print("Dictation checks passed")
    }

    // Work in a window waits while the person speaks. Their words then stop it, are added to it, or are carried out beside it.
    fileprivate static func verifyWordsDuringWork(script: String) async {
        let model = MasterModel(bridge: MasterBridge(node: "/bin/sh", script: script, dataDirectory: ""), bobURL: URL(string: "http://localhost")!)
        var shown: [String] = [], results: [String] = []
        let watch = [model.$status.sink { shown.append($0) }, model.$result.sink { if !$0.isEmpty { results.append($0) } }]
        defer { watch.forEach { $0.cancel() } }
        func settle(_ done: () -> Bool) async {
            for _ in 0..<500 where !done() { try! await Task.sleep(for: .milliseconds(20)) }
        }
        model.refresh()
        await settle { model.plannerLabel == "fixture" }
        model.patience = 0.2
        func work(later: String = "") {
            model.conversation = true
            model.sentText = "search YouTube"
            model.acted = true
            model.restarts = false
            model.sinceSent = 100
            model.turn = Task { try? await Task.sleep(for: .seconds(60)) }
            model.working = StoppedWork(request: "search YouTube", app: "com.test.Sketch", did: [], remaining: [])
            model.later = later
            shown = []
        }
        func say(_ words: String, holds: Bool = true) {
            model.hear(words, final: false)
            precondition(model.onHold == holds && model.turn != nil, "The work did not wait for the words: " + words)
            model.hear(words + ".", final: true)
            model.submitTurn()
        }
        // What belongs to the work is added to it, after the words that were kept before.
        work(later: "put them into Excel")
        var went = false
        model.turn?.cancel()
        model.turn = Task { went = (try? await model.checkpoint(false)) != nil }
        say("with all the links")
        await settle { !model.onHold }
        precondition(!went && model.draft == "put them into Excel with all the links." && model.carried == nil && model.later.isEmpty,
                     "Words for the work were not added to it: \(model.draft) | \(went)")
        model.kill()
        // "No" ends the work and what was kept for it.
        work(later: "put them into Excel")
        say("no")
        precondition(model.turn == nil && !model.onHold && model.later.isEmpty && model.draft.isEmpty, "Saying no did not stop the work")
        // Typed words count as said, also outside a conversation.
        model.typing = true
        work(later: "put them into Excel")
        model.turn?.cancel()
        model.turn = Task { went = (try? await model.checkpoint(false)) != nil }
        model.draft = "with all the links"
        model.send()
        await settle { !model.onHold }
        precondition(!went && model.sentText == "put them into Excel with all the links" && model.draft.isEmpty && model.later.isEmpty, "Typed words were not added to the work: \(model.sentText) | \(went)")
        model.kill()
        for _ in 0..<2 {
            work()
            model.conversation.toggle()
            model.draft = "never mind"
            model.send()
            precondition(model.turn == nil && model.draft.isEmpty, "“Never mind” did not stop the work: \(model.status)")
        }
        model.typing = false
        // A command that has nothing to do with it is done beside it, a remark asks for nothing, and the work goes on. Words that go
        // on with "and" hold nothing up.
        for (words, line) in [("besides", "Hiding com.test.Absent…"), ("and besides", "Hiding com.test.Absent…"), ("lovely", nil), ("um", nil)] as [(String, String?)] {
            work()
            say(words, holds: words != "and besides")
            await settle { model.aside == nil }
            precondition(model.turn != nil && model.working?.begun == true && !model.onHold && model.draft.isEmpty && shown.contains { $0.hasPrefix("Hiding") } == (line != nil),
                         "The work did not go on after “\(words)”: \(shown)")
        }
        // More for the work that goes on with "and" waits for its end.
        work()
        say("and all the links", holds: false)
        try! await Task.sleep(for: .milliseconds(400))
        precondition(model.turn != nil && model.working != nil && model.aside != nil && model.draft.isEmpty, "Words that add to the work did not wait for its end")
        model.kill()
        precondition(model.aside == nil && model.said.isEmpty)
        // A longer request takes the place of the work, which goes on afterwards when it is still wanted.
        for (words, reply, resumes) in [("an errand", "Errand done", true), ("a glance", "Glanced", false)] {
            work()
            results = []
            say(words)
            await settle { results.first == reply && (resumes ? model.sentText == "search YouTube" : model.turn == nil) }
            precondition(results.first == reply && (model.sentText == "search YouTube") == resumes && model.waits.isEmpty,
                         "After “\(words)” came: \(results) | \(model.sentText) | \(model.status)")
            model.kill()
        }
        // While Bob still reads a request, the next one waits for it, and words that finish its sentence are read with it.
        for (words, first, last) in [("an errand", "Late", "Errand done"), ("all the links", "Both", "Both"), ("with the links", "Both", "Both")] {
            model.kill()
            model.conversation = true
            results = []
            model.draft = "slow"
            model.send()
            model.hear(words, final: false)
            precondition(model.onHold == (words != "with the links"), "The request did not wait for: " + words)
            model.trackTurn((level: 0.2, seconds: 0.1))
            try! await Task.sleep(for: .milliseconds(150))
            model.hear(words + ".", final: true)
            model.trackTurn((level: 0, seconds: 0.4))
            await settle { model.turn == nil && model.aside == nil }
            precondition(results.first == first && results.last == last, "After “\(words)” came: \(results) | \(model.status)")
        }
        // A quick step that fails holds up none of the others, and the person hears of it.
        model.kill()
        results = []
        model.draft = "muffle"
        model.send()
        await settle { model.turn == nil }
        precondition(results.last == "com.test.Absent is not open." && model.status != "Ready", "After a step that failed: \(results) | \(model.status)")
        // Words the recognizer takes back, and a microphone that is turned off, leave the work as it was.
        for end in [{ model.hear("", final: false); model.trackTurn((level: 0, seconds: 0.1)) }, { model.stopVoice() }] {
            work()
            model.hear("and", final: false)
            model.hear("search", final: false)
            model.onHold = true
            end()
            precondition(!model.onHold && model.turn != nil, "The work waits for words that never come")
        }
        model.kill()
    }

    // Links Bob collected are still there after a request that has nothing to do with them, or that he got wrong. The work he had
    // asked about is not: words that do not go on with it end it.
    fileprivate static func verifyHeldLinks(script: String) async {
        let model = MasterModel(bridge: MasterBridge(node: "/bin/sh", script: script, dataDirectory: ""), bobURL: URL(string: "http://localhost")!)
        let page = URL(string: "https://videos.example/boats")!
        (model.holding, model.pageLinksAt) = ("Boats\nhttps://videos.example/1", page)
        model.openWork = OpenWork(target: "com.test.Letters", window: AXUIElementCreateSystemWide(), completed: [], before: [], people: ["Dana"], addressed: nil,
                                  question: "Which Dana?", held: true, editor: nil)
        model.draft = "next"
        model.send()
        await model.turn?.value
        precondition(model.result == "Fresh" && model.holdsLinks && model.pageLinksAt == page, "The collected links were lost: \(model.result)")
        precondition(model.openWork == nil, "Bob would go on with work the person left")
        // An email he opened stays open for more words once it is ready. Other work is over then, and goes on only with an answer.
        for (people, question, finished, stays) in [(["Dana"], "", true, true), (nil, "", true, false), (nil, "Which one?", true, false), (nil, "", false, false), (nil, "Which one?", false, true)] as [([String]?, String, Bool, Bool)] {
            model.openWork = OpenWork(target: "com.test.Letters", window: AXUIElementCreateSystemWide(), completed: [], before: [], people: people, addressed: nil,
                                      question: question, held: false, editor: nil)
            model.openWork!.waiting = 2
            model.leaveWork(finished: finished)
            // Words that still waited are done with the rest.
            precondition(model.openWork.map { $0.waiting == (finished ? 0 : 2) && $0.finished == finished } == (stays ? true : nil),
                         "Kept for the next words: \(String(describing: people)) \(question) \(finished), \(String(describing: model.openWork?.waiting)) wait")
        }
        model.openWork = nil
        // A long outcome keeps its start, which names the app, and its end, which holds what Bob asked.
        model.recall("Email the links", "Worked in com.test.Letters.\n" + String(repeating: "Done in this app: set · Subject\n", count: 80) + "Stopped: Which Dana?")
        let told = model.history.last!.text
        precondition(told.count < 1_500 && told.hasPrefix("Worked in com.test.Letters.\n") && told.hasSuffix("\nStopped: Which Dana?"), "A long outcome: \(told)")
        // So does a request that got a no.
        model.draft = "mend"
        model.send()
        while model.busy && model.pending == nil { try! await Task.sleep(for: .milliseconds(20)) }
        model.resolveApproval(false)
        await model.turn?.value
        let refused = model.history.suffix(2).map(\.text)
        precondition(refused == ["send the sketch to Dana\nThe person then said: mend it", "Stopped: the person said no to “Allow sending for this request”."], "After a no: \(refused)")
        model.kill()
        precondition(model.holding.isEmpty, "The links outlived the call")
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
            case .interrupt where !answersApp(phrase):
                recallStopped("the person said to stop.")
                interrupt()
                stopDrawing()
                draft = ""
                words = phrase
                boundary.wordsChanged(phrase)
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
        boundary.wordsChanged(phrase)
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
        if wordStream { trackTurn(sample); return }
        guard !reviewingVoice, finishing == nil, !guardingPlayback else { return }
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
        // Preserve the next words during the final callback (at most two seconds).
        feed.replace(nil, buffering: conversation)
        status = "Finishing…"
        finishing = Task {
            do { try await Task.sleep(for: .seconds(2)) }
            catch { return }
            guard session == voiceSession else { return }
            if wordStream { submitTurn() }
            else if words.isEmpty { submitVoice(session) }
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
        } else if reviewingVoice && hasCommand {
            reviewTranscript()
        } else if hasCommand { send() }
        else { noTranscript() }
    }

    func reviewTranscript() {
        bridge.discardPrepared()
        stopVoice()
        typing = true
        status = "Review the command. Press Return to run it."
    }

    private func noTranscript() {
        bridge.discardPrepared()
        let heardAudio = boundary.heardAudio || activity.audible >= 0.5
        stopVoice()
        status = heardAudio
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
        reviewingVoice = false
        finishing?.cancel()
        finishing = nil
        stopCapture()
        recording = false
        audioLevel = 0
        heard = TurnText()
        // With the words that stopped work inside an app gone, nothing says what becomes of that work. It stays stopped
        // and is not added to a later request. Work that waited for words goes on without them.
        carried = nil
        onHold = false
        forgetPlans()
        early.asking?.cancel()
        early.task?.cancel()
        early = EarlyWork()
        feed.replace(nil)
        feed.send(to: nil)
        ears?.stop()
        ears = nil
        livePhrase = ""
        livePhraseStart = nil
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
        let speech = config?.voice == "openai-live" ? "through OpenAI"
            : installedLocale != nil ? "on device" : (SFSpeechRecognizer.authorizationStatus() == .authorized ? "allowed" : "needed")
        accessibilityAllowed = AXIsProcessTrusted()
        let pictures = CGPreflightScreenCaptureAccess() ? "allowed" : config?.sight == true || config?.pictures == true ? "needed" : "optional"
        permissionStatus = "Microphone \(microphone ? "allowed" : "needed") · Speech \(speech) · Accessibility \(accessibilityAllowed ? "allowed" : "needed") · Screen Recording \(pictures)"
    }

    // What is missing shows at launch, before the first request needs it.
    func showMissingPermissions() {
        if !AXIsProcessTrusted() || AVCaptureDevice.authorizationStatus(for: .audio) != .authorized { checkPermissions() }
    }

    // Reading a window that has no labels takes a picture of it on this Mac. The picture leaves the Mac only for Jev,
    // and only while the person lets Jev look at windows. macOS asks here, never during a request.
    func requestWindowReading() {
        status = CGRequestScreenCaptureAccess() ? "Bob can read windows without labels."
            : "Allow Bob Master in System Settings → Privacy & Security → Screen Recording, then reopen Bob Master."
        checkPermissions()
    }

    func requestAccessibility() {
        let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
        if !AXIsProcessTrusted() { _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary) }
        checkPermissions()
        openAccessibility(trusted: accessibilityAllowed, open: NSWorkspace.shared.open)
    }

    // The person asks macOS here, for the browsers that are open. A request never does.
    func requestTabAccess() {
        let browsers = Step.Browser.allCases.filter { $0 != .firefox }.map(\.bundleID).filter { id in
            NSWorkspace.shared.runningApplications.contains { $0.bundleIdentifier == id }
        }
        guard !browsers.isEmpty else { status = "Open Safari, Chrome, Edge or Brave, then choose this again."; return }
        Task.detached {
            let refused = browsers.filter { !MacActions.mayScript($0, ask: true) }
            await MainActor.run {
                self.status = refused.isEmpty ? "Bob can switch to an open tab."
                    : "macOS did not allow it. Check System Settings → Privacy & Security → Automation."
            }
        }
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
            if !model.learning.isEmpty { Text(model.learning).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
            if !model.hotKeyWarning.isEmpty {
                Text(model.hotKeyWarning).font(.caption).foregroundStyle(.orange)
            }
            if !model.needsAccessibility && !model.permissionStatus.isEmpty {
                Text(model.permissionStatus).font(.caption).foregroundStyle(.secondary)
                Button(model.accessibilityAllowed ? "Open Accessibility Settings" : "Request Accessibility", action: model.requestAccessibility)
                Button("Let Bob switch to open tabs", action: model.requestTabAccess)
                if !CGPreflightScreenCaptureAccess() { Button("Let Bob read windows without labels", action: model.requestWindowReading) }
            }
            if let reason = model.pauseReason {
                Text(reason).fixedSize(horizontal: false, vertical: true)
                HStack {
                    Button("Cancel", action: model.kill)
                    if model.needsAccessibility {
                        Button("Open Accessibility", action: model.requestAccessibility)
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
                    if pending.kind == "allow" {
                        Text("Asked once, before Bob starts. Say yes or no, or choose below.")
                            .font(.caption).foregroundStyle(.secondary)
                    } else if pending.approvalFamily == "settings" {
                        Text("Asked once for this request. Say yes or no, or choose below.")
                            .font(.caption).foregroundStyle(.secondary)
                    } else if !["visibleInbox", "inbox"].contains(pending.kind) {
                        Text("Check the recipient, item or amount in the app first. Say yes or no, or choose below.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    let request = ["visibleInbox", "inbox"].contains(pending.kind) ? nil : pending.goal
                    let shown = pending.kind == "allow" ? [request] : [pending.control, pending.value, request]
                    let details = shown.compactMap { $0 }.map { String(reflecting: $0) }.joined(separator: " · ")
                    ViewThatFits(in: .vertical) {
                        Text(details).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        ScrollView { Text(details).textSelection(.enabled) }.frame(height: 100)
                    }.frame(maxHeight: 100)
                    HStack {
                        Button("Cancel") { model.resolveApproval(false) }
                        Button(pending.canRememberApproval ? "Allow once" : "Confirm once") { model.resolveApproval(true) }
                        if pending.canRememberApproval {
                            Button(pending.rememberLabel) { model.resolveApproval(true, remember: true) }
                                .help("Bob stops asking about this. Reset from the Bob menu.")
                        }
                    }
                }
            }
            if model.typing {
                HStack {
                    TextField("Type a command", text: $model.draft).focused($focus).onSubmit { model.send() }
                    Button {
                        let editor = focus ? NSApp.keyWindow?.firstResponder as? NSTextView : nil
                        model.pasteCommand(from: .general, editor: editor)
                        focus = true
                    } label: {
                        Image(systemName: "doc.on.clipboard")
                    }.help("Paste").accessibilityLabel("Paste")
                    Button("Send") { model.send() }.disabled(model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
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
                    .accessibilityLabel("Transcript").accessibilityValue(model.draft)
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
    private let quiet: Bool

    init(model: MasterModel, bridge: MasterBridge, bridgeVersion: String, quiet: Bool) {
        self.quiet = quiet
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
            let shown = !quiet || others.contains(where: showsWindow)
            for other in others { other.terminate() }
            for _ in 0..<30 {
                if others.allSatisfy({ $0.isTerminated }) {
                    setup(shown: shown)
                    return
                }
                do { try await Task.sleep(for: .milliseconds(100)) }
                catch { quit(); return }
            }
            quit()
        }
    }

    // Whether a copy that is about to go has its window on the screen.
    private func showsWindow(_ app: NSRunningApplication) -> Bool {
        let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
        return windows.contains {
            $0[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier
                && $0[kCGWindowLayer as String] as? Int == NSWindow.Level.floating.rawValue
        }
    }

    private func setup(shown: Bool) {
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
        for (title, action) in [("Open Bob Master", #selector(show)), ("Listen", #selector(listen)), ("Record for review (⌃⌥R)", #selector(recordForReview)), ("Permissions", #selector(permissions)), ("Allow an app…", #selector(allowApp)), ("Reset saved approvals", #selector(resetApprovals)), ("Mute or unmute microphone", #selector(mute)),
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
            case 4: self?.recordForReview()
            default: break
            }
        }
        model.onConfig = { [weak self, weak menu] config in
            menu?.item(withTitle: "Allow an app…")?.isHidden = config.allowAllApps
            self?.register([config.shortcuts.show, config.shortcuts.mute, config.shortcuts.kill])
        }
        register(["ctrl+option+b", "ctrl+option+m", "ctrl+option+escape"])
        if shown { show() } else { model.refresh() }
        model.showMissingPermissions()
        learnFromSettings()
    }

    // Joint Bob writes down which app the person wants him to learn, and opens this one.
    private func learnFromSettings() {
        let order = statusFile.deletingLastPathComponent().appendingPathComponent("bob-master-learn.json")
        guard let data = try? Data(contentsOf: order) else { return }
        do {
            try FileManager.default.removeItem(at: order)
            guard let app = try JSONDecoder().decode([String: String].self, from: data)["app"] else { return }
            model.learn(app)
        } catch { NSLog("Could not read which app to learn: %@", error.localizedDescription) }
    }

    private func register(_ chords: [String]) {
        let failed = hotKeys.configure(chords + ["ctrl+option+r"])
        model.hotKeyWarning = failed.isEmpty ? "" : "Shortcuts unavailable: \(failed.joined(separator: ", ")). Use the Bob menu."
        do {
            let status = try JSONSerialization.data(withJSONObject: ["release": release, "script": script, "url": model.bobURL.absoluteString, "pid": ProcessInfo.processInfo.processIdentifier, "failed": failed, "show": chords[0]])
            try status.write(to: statusFile, options: .atomic)
        } catch { NSLog("Could not save Bob Master shortcut status: %@", error.localizedDescription) }
    }

    @objc private func recordForReview() {
        present()
        model.recordForReview()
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
        picker.message = "Allow Bob Master to work in this app. During a task Bob shares its window text with your models. Bob asks before it presses or types."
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
        learnFromSettings()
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
        if args.count >= 5, args[1] == "--voice-test" {
            let app = NSApplication.shared
            app.setActivationPolicy(.prohibited)
            Task { @MainActor in await testVoice(Array(args.dropFirst(2))); exit(0) }
            app.run()
            return
        }
        // A live test on the real apps, in a test build only: test/bob-master-live/LiveTest.swift.
        #if LIVE_TEST
        if args.count == 8, args[1] == "--live-test" {
            liveTest(Array(args.dropFirst(2)))
            return
        }
        #endif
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
        // A busy build machine starts a process slowly and runs a task late: a check waits for what it needs, not for a fixed time.
        func settle(_ done: () -> Bool) async {
            for _ in 0..<500 where !done() {
                try! await Task.sleep(for: .milliseconds(20))
            }
        }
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
        model.trusted = { trusted }
        let search = Step(kind: "browser", target: "https://www.youtube.com/results?search_query=dogs", control: nil, value: nil, ifMissing: nil)
        let sheet = Step(kind: "exportLinks", target: "com.microsoft.Excel", control: nil, value: nil, ifMissing: nil, goal: "Newest videos")
        try! await model.prepareAccess([search])
        let blocked = Task { @MainActor in try await model.prepareAccess([search, sheet]) }
        await settle { model.needsAccessibility && model.pauseReason != nil }
        precondition(model.needsAccessibility && model.pauseReason != nil && model.result.isEmpty)
        model.resumeAutomation()
        await settle { model.pauseReason != nil }
        precondition(model.needsAccessibility && model.pauseReason != nil)
        trusted = true
        model.resumeAutomation()
        try! await blocked.value
        precondition(!model.needsAccessibility && model.pauseReason == nil)
        model.mouseTakeover()
        precondition(model.pauseReason == nil, "Opening an app or a page paused for the mouse")
        model.inWindow = true
        model.mouseTakeover()
        model.recordForReview()
        precondition(!model.openingMic && model.pauseReason != nil)
        var acted = false
        let waiting = Task { @MainActor in try await model.checkpoint(false); acted = true }
        try! await Task.sleep(for: .milliseconds(150))
        precondition(!acted && model.pauseReason != nil)
        model.resumeAutomation()
        try! await waiting.value
        precondition(acted)
        let signIn = Task { @MainActor in try await model.checkpoint(true) }
        await settle { model.pauseReason != nil }
        precondition(model.pauseReason != nil)
        signIn.cancel()
        model.kill()
        do { _ = try await signIn.value; preconditionFailure("Cancelled handoff continued") } catch {}
        var closed = false
        let window = VoiceOverlayWindow(model: model) { closed = true }
        window.alphaValue = 0
        window.orderFrontRegardless()
        try! await Task.sleep(for: .milliseconds(350))
        await settle { window.frame.height > 70 }
        let initial = window.frame
        precondition(window.styleMask.contains(.nonactivatingPanel))
        precondition(window.isMovableByWindowBackground && initial.height > 70)
        model.draft = "I want you to open my Safari browser and navigate to YouTube"
        model.result = String(repeating: "A longer reply needs to wrap above the voice controls. ", count: 4)
        await settle { window.frame.height > initial.height + 40 && window.frame.height >= window.contentView!.fittingSize.height - 1 }
        precondition(window.frame.height > initial.height + 40, "Panel did not grow with transcript and reply")
        precondition(window.frame.height >= window.contentView!.fittingSize.height - 1)
        model.typing = true
        model.lastRun = [Step(kind: "open", target: "Notes", control: nil, value: nil, ifMissing: nil)]
        try! await Task.sleep(for: .milliseconds(350))
        await settle { window.frame.height >= window.contentView!.fittingSize.height - 1 }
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
        model.typing = false
        model.draft = originalDraft
        model.reviewTranscript()
        precondition(model.typing && model.draft == originalDraft && !model.busy && !model.recording)
        model.conversation = true
        model.guardPlayback("Skydive is a new app. Stop motion is another example.")
        model.acceptSpeech("Sky dive is")
        model.acceptSpeech("Skydive is")
        model.acceptSpeech("Stop")
        precondition(model.draft == "I want you to open my Safari browser and navigate to YouTube" && model.guardingPlayback)
        await settle { !model.guardingPlayback }
        precondition(!model.guardingPlayback, "The guard against Bob's own voice did not lapse")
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
        config='"config":{"planner":"fixture","plannerKey":"test","voice":"off","language":"en-US","allowAllApps":false,"allowedApps":["com.test.Sketch"],"speak":false,"readInbox":false,"shortcuts":{"show":"ctrl+option+b","mute":"ctrl+option+m","kill":"ctrl+option+escape"}}'
        probe=
        case "$input" in *'"probe":true'*) probe=1 ;; esac
        # A question about a part of a sentence names the words that follow it.
        part=
        case "$input" in *'"rest":'*) part=1 ;; esac
        # The whole question, asked before the request is over.
        early=
        case "$input" in *'"probe":true'*) ;; *'"ahead":true'*) early=1 ;; esac
        listening='"config":{"planner":"fixture","plannerKey":"test","voice":"system","language":"en-US","allowAllApps":false,"allowedApps":["com.test.Sketch"],"speak":false,"readInbox":false,"jev":true,"shortcuts":{"show":"ctrl+option+b","mute":"ctrl+option+m","kill":"ctrl+option+escape"}}'
        case "$input" in *'"op":"config"'*) printf 'BOB_MASTER %s {%s}\n' "$2" "$listening"; exit ;; esac
        # An app such as Preview or an earlier request must not select the review shortcut.
        case "$input" in
          *'"op":"plan"'*) input=$(printf '%s' "$input" | /usr/bin/plutil -extract text raw -o - -) || exit 1 ;;
        esac
        case "$input" in
          *Queue*) sleep 0.4; reply=accepted ;;
          *navigate*) reply=unavailable ;;
          *queue*)
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"bob","target":"navigate","value":"project Queue"}]}'
            exit ;;
          *workspace*)
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"bob","target":"navigate","value":"project Fixture"}]}'
            exit ;;
          *review*)
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"shortcut","target":"Fixture only"}]}'
            exit ;;
          *besides*)
            printf 'BOB_MASTER %s %s\n' "$2" '{"aside":true,"steps":[{"kind":"hide","target":"com.test.Absent"}],'"$listening"'}'
            exit ;;
          *errand*)
            # A request of its own, while the one before it is still wanted.
            printf 'BOB_MASTER %s %s\n' "$2" '{"reply":"Errand done","leans":0.1,"wanted":true,'"$listening"'}'
            exit ;;
          *glance*)
            printf 'BOB_MASTER %s %s\n' "$2" '{"reply":"Glanced","leans":0.1,"wanted":false,'"$listening"'}'
            exit ;;
          *muffle*)
            # The first step cannot be done, and the second has nothing to do with it.
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"volume","target":"output","value":"none"},{"kind":"hide","target":"com.test.Absent"}],'"$listening"'}'
            exit ;;
          *slow*links*) reply=Both ;;
          *links*)
            printf 'BOB_MASTER %s %s\n' "$2" '{"continuing":true,"leans":0.95,'"$listening"'}'
            exit ;;
          *lovely*)
            printf 'BOB_MASTER %s %s\n' "$2" '{"aside":true,'"$listening"'}'
            exit ;;
          *sketch*)
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"operate","goal":"find boats","target":"com.test.Sketch"}],'"$config"'}'
            exit ;;
          *mend*)
            # Words that carry on a request to send something. The planner answers with that whole request.
            printf 'BOB_MASTER %s %s\n' "$2" '{"request":"send the sketch to Dana\nThe person then said: mend it","steps":[{"kind":"operate","goal":"mend it","target":"com.test.Sketch"}],'"$config"'}'
            exit ;;
          *tidy*)
            # The built-in rules leave it open. The planner then names a standard Mac action, and the whole plan follows
            # only once the test has seen that action carried out.
            if [ -n "$probe" ]; then printf 'BOB_MASTER %s {"reply":"Nothing yet"}\n' "$2"; exit; fi
            printf 'BOB_MASTER %s %s\n' "$2" '{"earlyStep":{"kind":"quit","target":"com.test.Absent"},'"$config"'}'
            tries=0
            while [ ! -e "$0.plan" ] && [ "$tries" -lt 400 ]; do sleep 0.05; tries=$((tries + 1)); done
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"quit","target":"com.test.Absent"}]}'
            exit ;;
          *shelve*)
            # A long request. Its first part is asked about in the middle of the sentence, and the whole of it at the end.
            if [ -n "$part" ]; then
              printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"hide","target":"com.test.Absent"}],'"$listening"'}'
              exit
            fi
            if [ -n "$probe" ]; then printf 'BOB_MASTER %s {"reply":"Nothing yet"}\n' "$2"; exit; fi
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"hide","target":"com.test.Absent"},{"kind":"quit","target":"com.test.Other"}],'"$listening"'}'
            exit ;;
          *fold*)
            # The answer is the same while the person speaks and at the end.
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"hide","target":"com.test.Absent"},{"kind":"hide","target":"com.test.Other"}],'"$listening"'}'
            exit ;;
          *stow*)
            # The answer to the whole request leaves out what its first part asked for.
            if [ -n "$part" ]; then
              printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"hide","target":"com.test.Absent"}],'"$listening"'}'
              exit
            fi
            reply="That is all" ;;
          *[Pp]onder*)
            # Only the planning model knows what to do. It counts how often it was asked, before the end and at the end.
            case "$input" in {*) printf 'BOB_MASTER %s {}\n' "$2"; exit ;; esac
            if [ -n "$probe" ]; then printf 'BOB_MASTER %s {%s}\n' "$2" "$listening"; exit; fi
            if [ -n "$early" ]; then printf . >> "$0.early"; else printf . >> "$0.late"; fi
            case "$input" in *falter*) if [ -n "$early" ]; then printf 'BOB_MASTER %s {"error":"No answer"}\n' "$2"; exit; fi ;; esac
            case "$input" in *slowly*) sleep 0.5 ;; esac
            printf 'BOB_MASTER %s %s\n' "$2" '{"steps":[{"kind":"hide","target":"com.test.Absent"},{"kind":"quit","target":"com.test.Other"}],'"$listening"'}'
            exit ;;
          *linger*)
            # The person has not gone on to anything else, so the part has no plan yet.
            if [ -n "$part" ]; then : > "$0.asked"; fi
            printf 'BOB_MASTER %s {%s}\n' "$2" "$listening"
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
        await settle { call.needsJointBob && call.pauseReason != nil }
        precondition(call.busy && call.needsJointBob && call.pauseReason != nil && call.result.isEmpty, "Did not wait for Joint Bob: " + call.status)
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
        await settle { !call.busy }
        // The request it replaced would have answered by now.
        try! await Task.sleep(for: .milliseconds(700))
        precondition(call.result == "Fresh" && !call.busy && call.conversation, "New words did not replace the request: \(call.result) | \(call.status)")
        // Looking at an app the person allowed takes no question.
        call.acceptSpeech("sketch")
        call.send()
        await settle { !call.busy || call.pending != nil || call.pauseReason != nil }
        precondition(call.pending == nil, "Looking at an allowed app asked a question: " + call.status)
        call.kill()
        precondition(call.pending == nil && !call.busy && call.lastRun.isEmpty)
        // Words that carry on a request are asked about as that whole request, before Bob starts: it sends something.
        call.draft = "mend"
        call.send()
        await settle { call.pending != nil || !call.busy }
        precondition(call.pending?.kind == "allow" && call.pending?.allowedKinds == ["send"]
                     && call.pending?.goal == "send the sketch to Dana\nThe person then said: mend it",
                     "Carried-on words were not asked about with their request: \(String(describing: call.pending)) | \(call.status)")
        call.resolveApproval(false)
        await settle { !call.busy }
        precondition(call.pending == nil && !call.busy)
        // A standard Mac action runs when the planner names it, before the plan is whole, and takes no question.
        call.draft = "tidy"
        call.send()
        await settle { call.result == "com.test.Absent is not open." || !call.busy }
        precondition(call.busy && call.pending == nil && call.result == "com.test.Absent is not open.",
                     "A standard action waited for the whole plan: \(call.result) | \(call.status)")
        FileManager.default.createFile(atPath: script.path + ".plan", contents: nil)
        defer { try? FileManager.default.removeItem(atPath: script.path + ".plan") }
        await settle { !call.busy }
        precondition(call.pending == nil && call.result == "com.test.Absent is not open.", "A standard action asked or failed: \(call.status)")
        for _ in 0..<2 {
            call.draft = "review"
            call.send()
            await settle { call.pending != nil || !call.busy }
            precondition(call.pending?.kind == "shortcut" && call.busy, "Missing one-time shortcut confirmation: " + call.status)
            call.resolveApproval(false)
            await settle { !call.busy }
            precondition(call.pending == nil && !call.busy && call.lastRun.isEmpty)
        }
        // On-device dictation: one recognizer hears the whole call.
        let line = MasterModel(bridge: MasterBridge(node: "/bin/sh", script: script.path, dataDirectory: ""), bobURL: URL(string: "http://localhost")!)
        line.conversation = true
        // The microphone stays active. An unfinished utterance should already have reached the planner.
        line.hear("open the gallery", final: false)
        line.trackTurn((level: 0.2, seconds: 0.05))
        await settle { line.ahead?.words == "open the gallery" }
        precondition(line.ahead?.words == "open the gallery" && !line.busy, "Planning waited for a pause between words")
        line.hear("Stop.", final: true)
        // A quiet voice reads as silence on the microphone. The recognizer ends the phrase, not the sound: an open
        // phrase waits, and reading it again with a word cut short or a full stop added is no new word.
        line.hear("slow", final: false)
        line.trackTurn((level: 0, seconds: 2))
        line.hear("slo", final: false)
        line.hear("slow.", final: false)
        line.trackTurn((level: 0, seconds: 0.4))
        precondition(!line.busy && line.draft == "slow.", "An open phrase was sent because the microphone was quiet")
        // The words that follow a closed phrase arrive with it, so it waits a moment for them.
        line.hear("slow", final: true)
        line.trackTurn((level: 0, seconds: 0.1))
        precondition(!line.busy, "A closed phrase was sent before the words after it could arrive")
        line.trackTurn((level: 0.2, seconds: 0.15))
        precondition(line.busy && line.draft == "slow", "A closed phrase waited for the microphone to go quiet")
        // Words soon after carry on a request that has not acted yet.
        line.hear(" And next", final: false)
        precondition(!line.busy && line.draft == "slow and next")
        line.hear(" And next.", final: true)
        line.trackTurn((level: 0, seconds: 1.4))
        precondition(line.busy && line.draft == "slow and next.")
        // Later words replace it.
        line.trackTurn((level: 0, seconds: 6))
        line.hear("Fresh", final: true)
        precondition(!line.busy && line.draft == "Fresh")
        line.trackTurn((level: 0, seconds: 1.4))
        await settle { line.result == "Fresh" && !line.busy }
        precondition(line.result == "Fresh" && !line.busy, "Later words did not run: \(line.result) | \(line.status)")
        // Words said during an action run after it.
        line.hear("queue", final: true)
        line.trackTurn((level: 0, seconds: 1.4))
        await settle { line.status == "Opening Joint Bob…" }
        line.hear(" and fresh", final: true)
        line.trackTurn((level: 0, seconds: 1.4))
        precondition(line.busy && line.draft == "and fresh", "An action was cut off by words that carry on from it")
        await settle { line.result == "Fresh" && !line.busy }
        precondition(line.result == "Fresh" && !line.busy, "Words said during an action did not run after it: \(line.result) | \(line.status) | \(line.busy) | \(line.draft)")
        line.hear("Stop.", final: true)
        precondition(line.draft.isEmpty && line.conversation)
        // Someone says a phrase. The recognizer reports the words while the phrase is open, the built-in rules read
        // them meanwhile, and the recognizer closes the phrase after the pause.
        func say(_ phrase: String) async {
            line.hear(phrase, final: false)
            line.trackTurn((level: 0.2, seconds: 0.5))
            await settle { line.ahead?.words == phrase }
            precondition(!line.busy, "An open phrase started before the recognizer closed it")
            line.hear(phrase + ".", final: true)
            line.trackTurn((level: 0, seconds: 0.25))
        }
        await say("queue")
        precondition(line.busy && line.draft == "queue.", "A closed phrase was not sent: " + line.status)
        await settle { line.status == "Opening Joint Bob…" }
        // The sentence went on after the pause. Its start is harmless to repeat, so the whole of it runs, even
        // though the start has acted.
        line.trackTurn((level: 0.2, seconds: 0.4))
        line.hear(" And slow", final: false)
        precondition(!line.busy && line.draft == "queue and slow", "A sentence that went on lost its start: " + line.draft)
        line.hear(" And slow.", final: true)
        line.trackTurn((level: 0, seconds: 0.25))
        precondition(line.busy && line.draft == "queue and slow.")
        await settle { !line.busy }
        // Words that come later are a request of their own.
        await say("queue")
        await settle { !line.busy }
        precondition(line.result.contains("received the request"), "The action did not finish: " + line.result)
        line.trackTurn((level: 0, seconds: 2))
        line.hear("Fresh", final: false)
        precondition(line.draft == "Fresh", "Words said later were joined to a finished request: " + line.draft)
        line.hear("Stop.", final: true)
        // Words that follow a closed phrase keep the request open.
        line.hear("queue.", final: true)
        line.hear(" And", final: false)
        line.trackTurn((level: 0, seconds: 0.6))
        precondition(!line.busy && line.draft == "queue and", "A sentence was sent in the middle: " + line.draft)
        // Words that end as if more follows wait for the rest, however quiet the microphone is.
        line.hear(" And search for videos about.", final: true)
        line.trackTurn((level: 0, seconds: 3))
        precondition(!line.busy, "Words that end as if more follows were sent at once")
        line.hear("Stop.", final: true)
        precondition(line.draft.isEmpty && line.conversation)
        // A lone full stop is no word, and a bare "okay" asks for nothing when Bob asked nothing.
        line.hear(".", final: true)
        line.trackTurn((level: 0, seconds: 1.4))
        precondition(line.draft.isEmpty && !line.busy, "A full stop was taken for words")
        line.hear("Okay.", final: true)
        line.trackTurn((level: 0, seconds: 1.4))
        precondition(line.draft.isEmpty && !line.busy, "A bare okay was sent as a request")
        // A confirmation takes a spoken yes or no. The whole phrase must be the answer.
        line.draft = "review"
        line.send()
        await settle { line.pending != nil || !line.busy }
        line.trackTurn((level: 0.2, seconds: 0.1))
        line.hear("Okay, slow", final: false)
        line.trackTurn((level: 0, seconds: 0.7))
        precondition(line.pending?.kind == "shortcut" && line.busy, "Words that only begin with a yes confirmed an action")
        line.hear("Okay, slow.", final: true)
        line.trackTurn((level: 0.2, seconds: 0.1))
        // The recognizer still holds the phrase open, so more words may follow the no. It is taken once none came.
        line.hear("No thanks.", final: false)
        line.trackTurn((level: 0, seconds: 0.7))
        precondition(line.pending?.kind == "shortcut" && line.busy, "An answer was taken while more words could follow")
        line.trackTurn((level: 0, seconds: 0.6))
        await settle { !line.busy }
        precondition(line.pending == nil && !line.busy && line.lastRun.isEmpty, "A spoken no did not refuse")
        // Any other words are a new request. It replaces the one that waits for an answer.
        line.draft = "review"
        line.send()
        await settle { line.pending != nil || !line.busy }
        line.hear("Fresh", final: true)
        precondition(line.pending?.kind == "shortcut" && line.busy, "A waiting task was dropped before the request was complete")
        line.trackTurn((level: 0, seconds: 1.4))
        await settle { line.result == "Fresh" && !line.busy }
        precondition(line.result == "Fresh" && line.pending == nil && !line.busy, "A new request did not replace the waiting one")
        line.hear("Stop listening.", final: true)
        precondition(!line.conversation)
        // A long request starts before it ends. Once the person goes on to a further instruction, Bob carries out the
        // one before it, and the whole request does not carry it out a second time.
        let long = MasterModel(bridge: MasterBridge(node: "/bin/sh", script: script.path, dataDirectory: ""), bobURL: URL(string: "http://localhost")!)
        long.refresh()
        await settle { long.plannerLabel == "fixture" }
        precondition(long.plannerLabel == "fixture", "The companion did not read its settings: " + long.status)
        var shown: [String] = []
        let watch = long.$status.sink { shown.append($0) }
        long.conversation = true
        long.trackTurn((level: 0.2, seconds: 0.5))
        long.hear("shelve the notes", final: false)
        long.trackTurn((level: 0.2, seconds: 0.2))
        long.hear("shelve the notes and gather", final: false)
        long.trackTurn((level: 0.2, seconds: 0.2))
        await settle { long.result == "com.test.Absent is not open." }
        precondition(!long.busy && long.result == "com.test.Absent is not open.",
                     "A finished part waited for the end of the request: \(long.result) | \(long.status)")
        long.hear("shelve the notes and gather the rest.", final: true)
        long.trackTurn((level: 0, seconds: 1.4))
        precondition(long.busy, "The whole request was not sent")
        await settle { !long.busy }
        precondition(long.result == "com.test.Absent is not open.\ncom.test.Other is not open.", "The rest of the request did not follow: " + long.result)
        precondition(shown.filter { $0.contains("Hiding com.test.Absent") }.count == 1, "A part carried out during the speech ran again: \(shown)")
        // What Bob did during the speech stays in the answer when the plan for the whole request leaves it out.
        long.trackTurn((level: 0, seconds: 6))
        long.trackTurn((level: 0.2, seconds: 0.5))
        long.hear("stow the notes and say", final: false)
        long.trackTurn((level: 0.2, seconds: 0.2))
        await settle { long.result == "com.test.Absent is not open." }
        long.hear("stow the notes and say done.", final: true)
        long.trackTurn((level: 0, seconds: 1.4))
        await settle { !long.busy && long.result.contains("That is all") }
        precondition(long.result == "com.test.Absent is not open.\nThat is all", "What Bob did during the speech left the answer: " + long.result)
        // Bob has read the words before the recognizer closes them. He starts on the step another one follows while the
        // voice goes on, and on the last one once the voice rests. The recognizer is a second behind the voice, so words
        // it brings while the voice is heard may lack their end.
        long.trackTurn((level: 0, seconds: 6))
        long.trackTurn((level: 0.2, seconds: 0.5))
        long.hear("fold the map", final: false)
        long.trackTurn((level: 0.2, seconds: 0.1))
        await settle { long.ahead?.words == "fold the map" }
        long.trackTurn((level: 0.2, seconds: 0.1))
        await settle { long.result == "com.test.Absent is not open." }
        long.trackTurn((level: 0, seconds: 0.6))
        try! await Task.sleep(for: .milliseconds(200))
        precondition(!long.busy && long.result == "com.test.Absent is not open.", "The first step waited, or the last one ran before the voice rested: " + long.result)
        long.trackTurn((level: 0, seconds: 0.6))
        await settle { long.result.contains("Other") }
        precondition(!long.busy && long.result == "com.test.Absent is not open.\ncom.test.Other is not open.", "The last step waited for the recognizer: " + long.result)
        shown = []
        long.hear("Fold the map.", final: true)
        long.trackTurn((level: 0, seconds: 0.4))
        await settle { !long.busy }
        precondition(long.result == "com.test.Absent is not open.\ncom.test.Other is not open." && !shown.contains { $0.hasPrefix("Hiding") },
                     "What Bob did during the speech ran again: \(long.result) | \(shown)")
        // What the rules and Jev leave goes to the planning model as soon as the voice rests. The step another one follows
        // starts at once, and the request uses that answer, also when it is still on its way at the end. A question that
        // failed is asked again.
        func asked(_ when: String) -> Int { (try? Data(contentsOf: URL(fileURLWithPath: script.path + when)))?.count ?? 0 }
        defer { for when in [".early", ".late"] { try? FileManager.default.removeItem(atPath: script.path + when) } }
        long.trackTurn((level: 0, seconds: 6))
        long.trackTurn((level: 0.2, seconds: 0.5))
        long.hear("ponder the map", final: false)
        long.trackTurn((level: 0.2, seconds: 0.1))
        await settle { long.ahead?.words == "ponder the map" }
        long.trackTurn((level: 0, seconds: 0.6))
        try! await Task.sleep(for: .milliseconds(200))
        precondition(asked(".early") == 0, "The planning model was asked before the voice rested")
        long.trackTurn((level: 0, seconds: 0.6))
        await settle { long.ahead?.plan.plan.steps?.count == 2 }
        long.trackTurn((level: 0, seconds: 0.1))
        await settle { long.result == "com.test.Absent is not open." }
        precondition(!long.busy && long.result == "com.test.Absent is not open.", "The plan of the planning model waited for the end: " + long.result)
        for phrase in ["Ponder the map.", "Ponder slowly.", "Ponder and falter."] {
            if phrase != "Ponder the map." {
                long.trackTurn((level: 0, seconds: 6))
                long.trackTurn((level: 0.2, seconds: 0.5))
                long.hear(phrase, final: false)
                long.trackTurn((level: 0, seconds: 1.2))
                await settle { asked(".early") > (phrase == "Ponder slowly." ? 1 : 2) }
            }
            long.hear(phrase, final: true)
            long.trackTurn((level: 0, seconds: 0.4))
            precondition(long.busy, "The request was not sent: " + phrase)
            await settle { !long.busy }
            precondition(long.result == "com.test.Absent is not open.\ncom.test.Other is not open.", "\(phrase) came to: \(long.result)")
            precondition(asked(".late") == (phrase == "Ponder and falter." ? 1 : 0), "The planning model was asked again: " + phrase)
        }
        precondition(asked(".early") == 3, "The planning model was asked \(asked(".early")) times ahead of three requests")
        // Words that may still belong to the instruction before them start nothing.
        long.trackTurn((level: 0, seconds: 6))
        long.trackTurn((level: 0.2, seconds: 0.5))
        long.hear("linger a while and a day", final: false)
        long.trackTurn((level: 0.2, seconds: 0.2))
        defer { try? FileManager.default.removeItem(atPath: script.path + ".asked") }
        await settle { FileManager.default.fileExists(atPath: script.path + ".asked") }
        precondition(FileManager.default.fileExists(atPath: script.path + ".asked"), "Bob did not ask about a part of the sentence")
        try! await Task.sleep(for: .milliseconds(200))
        precondition(!long.busy && long.result.isEmpty, "Bob started on words the person had not finished: " + long.result)
        long.hear("Stop listening.", final: true)
        precondition(!long.conversation)
        watch.cancel()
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
        let labels = try! await VisualLabel.recognize(sample, window: CGRect(origin: .zero, size: fixtureImage.size))
        precondition(labels.contains { $0.text.localizedCaseInsensitiveContains("Search") && $0.frame.midY < 120 },
                     "Did not locate the search label in the synthetic image")
        precondition(!labels.contains { $0.text.localizedCaseInsensitiveContains("Password") })
        precondition(try! MasterModel.closed("Paint Shed", goal: "Quit Paint Shed\nThe person then said: Don't save it") == "Paint Shed is closed.")
        do { _ = try MasterModel.closed("Paint Shed", goal: "Slice the plate"); preconditionFailure("An app that broke down counts as done") }
        catch { precondition(error.localizedDescription == "Paint Shed closed before this was done.") }
        await MasterModel.verifyDrawing()
        await MasterModel.verifyDictation()
        await MasterModel.verifyWordsDuringWork(script: script.path)
        await MasterModel.verifyHeldLinks(script: script.path)
        print("On-device window text checks passed")
        print("Voice overlay checks passed")
    }

    // Plays a recording through the whole voice path in place of the microphone.
    // The fixture script stands in for the planner and logs what it was asked.
    @MainActor private static func testVoice(_ args: [String]) async {
        #if compiler(>=6.2)
        guard #available(macOS 26, *), await LocalDictation.installed("en-US") != nil else {
            print("Requires macOS 26 and installed US English speech assets.")
            exit(2)
        }
        let model = MasterModel(bridge: MasterBridge(node: "/bin/sh", script: args[0], dataDirectory: ""),
                                bobURL: URL(string: "http://localhost")!, microphone: RecordedVoice(URL(fileURLWithPath: args[1])))
        // Print what the panel shows each time it changes, with the time since the start.
        let began = ContinuousClock.now
        var shown = ""
        let panel = model.objectWillChange.sink { _ in
            Task { @MainActor in
                let state = [model.busy ? "busy" : "idle", model.status, model.draft, model.result].joined(separator: " | ")
                guard state != shown else { return }
                shown = state
                let elapsed = began.duration(to: .now).components
                print(String(format: "%6.2f", Double(elapsed.seconds) + Double(elapsed.attoseconds) / 1e18), state)
            }
        }
        if args.count == 3 { model.toggleConversation() } else { model.startVoiceCommand() }
        try! await Task.sleep(for: .seconds(Double(args[2])!))
        panel.cancel()
        #endif
    }

    // What is complete starts while the person speaks on: a step that another one follows, and the last step once the voice rests.
    private static func verifyEarlySteps() {
        func mac(_ kind: String) -> Step { Step(kind: kind, target: "front", control: nil, value: nil, ifMissing: nil) }
        func write(_ field: String, _ words: String) -> Step { Step(kind: "dictate", target: "front", control: field, value: words, ifMissing: nil) }
        let mail = Step(kind: "menu", target: "front", control: "File → New → Mail", value: nil, ifMissing: nil), subject = write("subject", "Lunch")
        let task = Step(kind: "operate", target: "front", control: nil, value: nil, ifMissing: nil, goal: "write to Dana"), address = write("to", "dana@boats.example")
        let text = write("text", "we land at nine")
        for (steps, said, speaking, resting) in [([mail], nil, 0, 1), ([mail, task], nil, 0, 2), ([mail, mac("hide")], nil, 1, 2), ([mac("open"), task], nil, 1, 2), ([mac("open"), mac("hide")], nil, 1, 2),
                                                 ([], nil, 0, 0), ([mail, subject, task], 1, 1, 3), ([mail, subject, text, task], 3, 3, 4), ([mail, subject, mac("hide"), task], 2, 2, 4), ([address], 0, 0, 0),
                                                 ([address, subject], 1, 1, 2)] as [([Step], Int?, Int, Int)] {
            let now = Step.ready(steps, said: said, rested: 0), then = Step.ready(steps, said: said, rested: 0.4)
            precondition(now == speaking && then == resting, "Began on \(now) and \(then) of " + steps.map { $0.summary }.joined(separator: ", "))
        }
        precondition(Step.ready([address], said: 0, rested: 1.2) == 1, "The address waited for the end")
        precondition(mail.startsMidSpeech && !Step(kind: "menu", target: "front", control: "File → Print…", value: nil, ifMissing: nil).startsMidSpeech, "A command that opens nothing new started in the middle of the request")
        // The line's marks stand where a person would write them.
        for (heard, words) in [(" the email to myself .So, robin at boats dot example . The subject", "the email to myself. So, robin at boats dot example. The subject"), (" ?Now go ahead", "Now go ahead"),
                               (" computers ", "computers"), (" version 2 .5 is out", "version 2 .5 is out"), (" ", ""), (" robin@boats.example , please", "robin@boats.example, please")] {
            precondition(MasterModel.tidied(heard) == words, "“\(heard)” became “\(MasterModel.tidied(heard))”")
        }
    }

    @MainActor private static func selfTest() async {
        let frame = CGRect(x: 0, y: 30, width: 800, height: 600)
        precondition(MasterModel.stillAsking("open Notes", in: "Open Notes, and look for the budget"))
        precondition(!MasterModel.stillAsking("open Notes", in: "Open Music"))
        precondition(!MasterModel.stillAsking("open Notes", in: "Open Notes, actually use something else"))
        precondition(!MasterModel.stillAsking("open Notes", in: "open Notesbook"))
        precondition(MasterModel.namesPlace(after: "open YouTube", in: "Open YouTube in Chrome.") && MasterModel.namesPlace(after: "open YouTube", in: "open YouTube in"))
        precondition(MasterModel.namesPlace(after: "open YouTube", in: "Open YouTube and Google Chrome"))
        precondition(!MasterModel.namesPlace(after: "open YouTube", in: "Open YouTube.") && !MasterModel.namesPlace(after: "open YouTube", in: "open YouTube and look in Chrome"))
        let twins = [(frame, "Inbox" as String?), (frame, "Results" as String?)]
        precondition(VisualLabel.windowIndex(twins, frame: frame, title: "Results") == 1)
        precondition(VisualLabel.windowIndex(twins, frame: frame, title: nil) == 0 && VisualLabel.windowIndex(twins, frame: frame, title: "Results · Work") == 0,
                     "Two windows in one place left Bob without a picture")
        precondition(VisualLabel.windowIndex(twins + [twins[1]], frame: frame, title: "Results") == 1)
        precondition(VisualLabel.windowIndex(twins, frame: frame.offsetBy(dx: 80, dy: 0), title: "Results") == nil)
        precondition(VisualLabel.windowIndex([(frame, nil)], frame: frame, title: "Results") == 0)
        let filter = Interaction.Attempt(kind: "press", label: "Filter", changed: true)
        let unchanged = Interaction.Attempt(kind: "press", label: "Filter", changed: false)
        let run = Interaction.TestRun(target: "app", site: "shop.example", completed: [filter, filter])
        precondition(run == Interaction.TestRun(target: "app", site: "shop.example", completed: [filter, unchanged]))
        precondition(run != Interaction.TestRun(target: "other", site: "shop.example", completed: [filter, filter]))
        precondition(run != Interaction.TestRun(target: "app", site: "other.example", completed: [filter, filter]))
        precondition(run != Interaction.TestRun(target: "app", site: "shop.example", completed: [filter]))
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
        // A video as a real results page lists it (Safari, December 2026): its link named with its length, then its
        // own text, the count and the age in short forms, and after them a link into the middle of the video.
        var real = PageExcerpt(resultHost: "www.youtube.com", collectViews: true, collectDates: true)
        real.append("Daily life aboard 28 minutes", address: "https://www.youtube.com/watch?v=amv&pp=ygUL")
        for text in ["Daily life aboard", "1.1m", "•", "3 yr ago"] { real.append(text, address: nil) }
        real.append("16 seconds We spent hours watching boats on the canal", address: "https://www.youtube.com/watch?v=amv&t=16s")
        real.append("Learn knots in 10 minutes 12 minutes", address: "https://www.youtube.com/watch?v=knots")
        for text in ["Learn knots in 10 minutes", "15k", "2 wk ago"] { real.append(text, address: nil) }
        precondition(real.links.map(\.title) == ["Daily life aboard", "Learn knots in 10 minutes"], "A video lost its title on a real results page")
        precondition(real.links.map(\.views) == ["1.1M", "15K"] && real.links.map(\.uploaded) == ["3 yr ago", "2 wk ago"])
        precondition(real.links[0].url.absoluteString == "https://www.youtube.com/watch?v=amv")
        // Excel takes a table. A text editor that also opens CSV files takes text.
        precondition(Interaction.Attempt.entered("Dana", goal: "write to Dana") == "Dana" && Interaction.Attempt.entered("hello", goal: "greet her") == "hello")
        let toldLinks = Interaction.Attempt.entered(String(repeating: "https://example.org/watch?v=abc ", count: 30), goal: "put the links in a mail")
        precondition(toldLinks.utf16.count < 200 && toldLinks.hasPrefix("https://example.org/watch?v=abc ") && toldLinks.hasSuffix("(960 characters in all, entered in full)"),
                     "A long text that was entered is not told to the planner by its start and length")
        let heldLinks = String(repeating: "https://example.org/watch?v=abc\n", count: 30)
        precondition(Interaction.Attempt.entered(heldLinks, goal: "put the links in a mail", holding: heldLinks) == "{{holding}}"
                     && Interaction.Attempt.entered("Links:\n" + heldLinks, goal: "put the links in a mail", holding: heldLinks) == "Links:\n{{holding}}",
                     "The text Bob held is not told to the planner the way the planner writes it")
        let longReply = "Looks OK to me. " + String(repeating: "We can talk about the rest when we meet. ", count: 5)
        precondition(Interaction.Attempt.entered("Looks OK, see you at ten", goal: "reply to her", holding: "OK") == "Looks OK, see you at ten"
                     && Interaction.Attempt.entered(longReply, goal: "reply to her", holding: "OK").hasPrefix("Looks OK to me."),
                     "A short text Bob held was taken for a part of what it typed")
        // Screen guides use AppKit coordinates, including secondary displays above and left of the main one.
        let screen = CGRect(x: -1200, y: 220, width: 1150, height: 820)
        let card = CGSize(width: 336, height: 107)
        for box in [CGRect(x: -1190, y: 230, width: 220, height: 52), CGRect(x: -280, y: 960, width: 210, height: 52),
                    CGRect(x: -1180, y: 610, width: 1110, height: 39)] {
            let placed = ScreenGuide.place(card, near: box, in: screen)
            precondition(screen.contains(placed) && !box.intersects(placed), "A guide hides its control or leaves the screen")
        }
        precondition(screen.contains(ScreenGuide.place(card, near: nil, in: screen)))
        // A native search field may be exposed as static text, even when it has the keyboard.
        for role in ["AXStaticText", "AXTextField", "AXSearchField"] {
            precondition(AppControl.effectiveRole(role, subrole: "AXSearchField") == "AXSearchField")
        }
        precondition(AppControl.effectiveRole("AXStaticText", subrole: nil) == "AXStaticText")
        precondition(AppControl.effectiveRole("AXTextField", subrole: "AXSecureTextField") == "AXSecureTextField")
        // Typing over a field needs all of its text selected, but for the blank space at its end.
        precondition(Desktop.covers(CFRange(location: 0, length: 11), "Hello there") && Desktop.covers(CFRange(location: 0, length: 11), "Hello there\n")
                     && !Desktop.covers(CFRange(location: 0, length: 11), "\n\nHello there") && !Desktop.covers(CFRange(location: 2, length: 11), "\n\nHello there")
                     && !Desktop.covers(CFRange(location: 0, length: 5), "Hello there"))
        precondition(!Desktop.opensTables("com.apple.TextEdit") && !Desktop.opensTables("com.apple.Notes"), "A text editor was given a table file")
        // A date or time area shows what it holds and takes a date, a time or both. What the text leaves out stays.
        var days = Calendar(identifier: .gregorian)
        days.timeZone = TimeZone(identifier: "Asia/Jerusalem")!
        let noon = days.date(from: DateComponents(year: 2026, month: 12, day: 20, hour: 12, minute: 30))!
        precondition(AppControl.shown(noon, parts: 0xE0, calendar: days) == "2026-12-20 Sunday" && AppControl.shown(noon, parts: 0x0C, calendar: days) == "12:30"
                     && AppControl.shown(noon, parts: nil, calendar: days) == "2026-12-20 Sunday 12:30", "A date area does not say what it holds")
        func named(_ text: String) -> String? { AppControl.date(from: text, keeping: noon, calendar: days).map { AppControl.shown($0, parts: nil, calendar: days) } }
        precondition(named("2026-12-26") == "2026-12-26 Saturday 12:30" && named("07:00") == "2026-12-20 Sunday 07:00"
                     && named("2026-12-26 Saturday") == "2026-12-26 Saturday 12:30" && named("2026-12-26 7:05") == "2026-12-26 Saturday 07:05"
                     && named("2027-01-03T16:45") == "2027-01-03 Sunday 16:45", "A date or a time was not read")
        precondition(named("7:00 PM") == nil && named("Saturday") == nil && named("2026-02-30") == nil && named("25:00") == nil && named("") == nil
                     && named("tomorrow 07:00") == nil, "A text that names no date was taken for one")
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
        // An app that fails to tell one thing about a part has answered. One that does not answer has not.
        func answers(_ error: AXError) -> Bool { do { return try Desktop.answer(error, nil) == nil } catch { return false } }
        precondition([.noValue, .attributeUnsupported, .failure].allSatisfy(answers) && ![AXError.cannotComplete, .invalidUIElement, .apiDisabled].contains(where: answers),
                     "A part without a kind hides its window, or an app that gives no answer passes for one that has nothing to say")
        // An app that gives no answer at first is asked again, and one that never answers ends the read.
        var asked = 0
        let answered = try! await desktop.observeAfterSignIn { () -> Int in
            asked += 1
            if asked < 3 { throw AppUnreadable() }
            return asked
        }
        precondition(answered == 3, "A busy app was not asked again")
        do {
            _ = try await desktop.observeAfterSignIn { () -> Int in throw AppUnreadable() }
            preconditionFailure("An app that never answers was read")
        } catch { precondition(error is AppUnreadable) }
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
        // Sending, deleting and replacing a text can be allowed for good, by kind: the next one asks nothing, whichever
        // button and app it is. Money asks every time, and so does what has no name that says what it does.
        let sending = Step(kind: "press", target: "com.test", control: "Send", value: nil, ifMissing: nil)
        precondition(sending.asksFirst && sending.canRememberApproval && sending.rememberLabel == "Always allow sending" && !approvals.contains(sending))
        approvals.allow(sending)
        precondition(approvals.contains(sending)
                     && approvals.contains(Step(kind: "press", target: "com.other", control: "AXButton · Send message", value: nil, ifMissing: nil))
                     && approvals.contains(Step.allowing(["send"], request: "send it")), "Sending allowed for good asked again")
        precondition(!approvals.contains(Step(kind: "press", target: "com.test", control: "Delete", value: nil, ifMissing: nil))
                     && !approvals.contains(Step.allowing(["send", "delete"], request: "send it and delete the draft")), "Allowing one kind allowed another")
        for (kind, label) in [("click", "Buy"), ("returnKey", "Message"), ("confirm", "Continue"), ("shortcut", "Daily routine")] {
            let action = Step(kind: kind, target: "com.test", control: label, value: nil, ifMissing: nil)
            approvals.allow(action)
            precondition(!approvals.contains(action), "An action approval was reused")
        }
        // A request that asks in its own words to send, delete or buy gets one question before Bob starts on it.
        precondition(Step.asked(in: "Send an email to Dana saying hello", language: "en-US") == ["send"])
        precondition(Step.asked(in: "delete the draft, then check out and pay", language: "en-GB") == ["delete", "money"])
        for request in ["Order a pizza", "Find the red lamp and order it", "Can you order two of them, please", "Fill in my address, then place the order", "I want to order the blue one"] {
            precondition(Step.asked(in: request, language: "en") == ["money"], request + " started without the question")
        }
        for request in ["open safari in order to read the news", "put the cheapest one in my basket", "write an email to Dana", "Search my email for order confirmations",
                        "Sort the files in alphabetical order", "Open my order history", "Where is my order?", "Change the order of the slides", "What is the order number of the lamp?"] {
            precondition(Step.asked(in: request, language: "en-US").isEmpty, request + " asked before it started")
        }
        precondition(Step.asked(in: "send it", language: "de-DE").isEmpty)
        for text in ["I added the address but don't send anything until I review it", "No, I said don’t send it",
                     "Don't send anything, just write the email", "Draft without sending or deleting it",
                     "Do not pay or submit the order", "Never publish this", "Save a draft, no sending",
                     "Put the shoes in the cart without placing the order", "Clean it up without sending, posting and deleting it"] {
            precondition(Step.asked(in: text, language: "en").isEmpty, "Asked for an explicitly forbidden action: " + text)
        }
        for text in ["No, send it to Dana", "Don't use the web page. Send it from Mail", "Write it without a greeting and send it"] {
            let intent = Step.intent(in: text, language: "en")
            precondition(intent.ask == ["send"] && intent.deny.isEmpty, "Read as forbidden: " + text)
        }
        precondition(Step.asked(in: "Search my email for invoices from the 16th of December and combine them to a single email and send them to robin@boats.example", language: "en") == ["send"])
        for text in ["Don't. Send it later", "No! Don't send it", "No sending", "Never, ever send it",
                     "Put the invoices of this month into one email to robin@boats.example and leave it as a draft, don't send it",
                     "Write an email to Dana without pressing send", "Fill in the form without hitting submit, and save it"] {
            precondition(Step.intent(in: text, language: "en").deny == ["send"], "Read as allowed: " + text)
        }
        let refused = Step.intent(in: "Draft without sending it\nThe person then said: Add a closing.", language: "en")
        precondition(approvals.contains(sending) && refused.deny.contains(sending.approvalFamily!))
        precondition(Step.asked(in: "Send the note, but do not delete it", language: "en") == ["send"])
        precondition(Step.asked(in: "Send it\nThe person then said: don't send", language: "en").isEmpty)
        precondition(Step.asked(in: "Don't send it\nThe person then said: send it now", language: "en") == ["send"])
        for url in ["https://booking.travel.example/flights", "https://book.air.example/search", "https://bookings.hotel.example/results"] {
            var filter = inWindow("press", "AXCheckBox · Stops → Nonstop")
            filter.paying = Step.pays(on: URL(string: url))
            precondition(!filter.asksFirst, "A search host was treated as checkout")
            filter.paying = Step.pays(on: URL(string: url + "/payment"))
            precondition(filter.asksFirst && filter.approvalFamily == "money")
        }
        for label in ["AXCheckBox · Stops → Nonstop", "AXButton · Select currency", "AXLink · Result item 0",
                      "AXButton · Flight → Search", "AXButton · Filters → Clear all", "AXButton · Results → Clear all filters", "AXButton · Filter flights",
                      "AXButton · All Clear", "AXButton · Clear"] {
            precondition(!inWindow("press", label).asksFirst, label)
        }
        precondition(inWindow("press", "AXButton · Clear History").approvalFamily == "delete")
        var clearing = inWindow("press", "AXButton · Clear")
        clearing.irreversible = true
        precondition(clearing.asksFirst, "A key the planner marked as final did not ask")
        precondition(AppAsks.answered(in: "Quit Paint Shed without saving") && AppAsks.answered(in: "Close it, don't keep it") && !AppAsks.answered(in: "Quit Paint Shed"))
        // The app's own question that the person has answered is not put to them twice. Sending and buying ask all the same.
        var saidSo = Step(kind: "operate", target: "org.test.Paint", control: nil, value: nil, ifMissing: nil, goal: "Close this window\nThe person then said: Delete it")
        precondition(Step.upFront(["delete", "send"], for: [saidSo]) == ["delete", "send"])
        saidSo.answered = true
        precondition(Step.upFront(["delete", "send"], for: [saidSo]) == ["send"])
        for (label, asks) in [("AXButton · save → Delete", false), ("AXButton · alert → Don’t Save", false), ("AXButton · alert → Send", true), ("AXButton · alert → Buy now", true)] {
            var chosen = inWindow("press", label)
            chosen.answered = true
            precondition(chosen.asksFirst == asks, label)
        }
        for label in ["AXButton · Reserve this room", "AXButton · Fare details → Book now", "AXButton · Results → Confirm reservation",
                      "AXButton · Book now", "AXButton · Confirm reservation", "AXButton · Pay now", "AXButton · Place order"] {
            precondition(inWindow("press", label).approvalFamily == "money", label)
        }
        // A print uses up paper or plastic. What only opens its dialog, its preview or its settings takes no question.
        for label in ["AXButton · Print", "AXButton · Print plate", "AXButton · Start print", "AXButton · Slice and print", "AXButton · Print one copy"] {
            precondition(inWindow("press", label).approvalFamily == "print", label)
        }
        for label in ["AXButton · Print…", "AXButton · Print...", "AXButton · Print preview", "AXButton · Printer", "AXRadioButton · Print",
                      "AXButton · Print settings", "AXLink · Print on demand posters and cards"] {
            precondition(!inWindow("press", label).asksFirst, label)
        }
        let printing = Step(kind: "click", target: "com.test", control: "Place · Print plate", value: nil, ifMissing: nil)
        precondition(printing.asksFirst && printing.canRememberApproval && printing.rememberLabel == "Always allow printing"
                     && printing.approvalQuestion == "Press “Print plate” in com.test?", printing.approvalQuestion)

        let allowing = Step.allowing(["send", "money"], request: "send it and buy one")
        precondition(allowing.asksFirst && allowing.allowedKinds == ["send", "money"] && !allowing.canRememberApproval
                     && allowing.approvalQuestion == "Allow sending and buying or paying for this request?", allowing.approvalQuestion)
        let deleting = Step.allowing(["delete"], request: "delete it")
        precondition(deleting.canRememberApproval && deleting.rememberLabel == "Always allow deleting"
                     && deleting.approvalQuestion == "Allow deleting for this request?", deleting.approvalQuestion)
        precondition(!approvals.contains(Step(kind: "set", target: "com.test", control: "note", value: "two", ifMissing: nil)))
        // Looking at an allowed app, moving its view and saving the requested file take no question. Acting does.
        for kind in ["inspect", "look", "readPage", "readWindow", "exportLinks", "scrollDown", "scrollUp", "showMenu"] {
            precondition(!Step(kind: kind, target: "com.test", control: nil, value: nil, ifMissing: nil).asksFirst, kind + " asked")
        }
        // Bob asks before what cannot be taken back, before reading mail and before an Apple shortcut. Other presses
        // and typing run at once.
        func inWindow(_ kind: String, _ control: String, replaces: Bool? = nil) -> Step {
            var step = Step(kind: kind, target: "com.test", control: control, value: "text", ifMissing: nil)
            step.replaces = replaces
            return step
        }
        for step in [inWindow("press", "AXButton · Send"), inWindow("click", "VisibleText · Delete draft"), inWindow("confirm", "AXButton · Buy now"),
                     inWindow("returnKey", "AXTextArea · Notes"), inWindow("returnKey", "AXTextField · Message"),
                     inWindow("confirm", "AXTextField · Reply to Dana"), inWindow("click", "Sight · the pencil"),
                     inWindow("set", "AXTextArea · Message body", replaces: true),
                     Step(kind: "shortcut", target: "Daily routine", control: nil, value: nil, ifMissing: nil),
                     Step(kind: "inbox", target: "outlook", control: nil, value: nil, ifMissing: nil), .visibleOutlook] {
            precondition(step.asksFirst, step.summary + " did not ask")
        }
        // A tab shows another view, whatever its title says. A long name is a title that only carries such a word,
        // unless it starts with it.
        let title = "NVIDIA GPU - Buy NVIDIA GPU with free shipping on AliExpress"
        precondition(inWindow("press", "AXLink · Delete the conversation with Dana").asksFirst && inWindow("press", "AXLink · Buy it now").asksFirst)
        for step in [inWindow("press", "AXRadioButton · " + title), inWindow("press", "AXRadioButton · Send"), inWindow("press", "AXLink · " + title),
                     inWindow("press", "AXButton · New Email"), inWindow("click", "VisibleText · Inbox"), inWindow("set", "AXTextField · Search"),
                     inWindow("add", "AXTextArea · Message body"), inWindow("select", "AXRow · DAK Dev Alerts"),
                     inWindow("returnKey", "AXTextField · Search"), inWindow("returnKey", "AXTable · Message list"),
                     inWindow("tabKey", "AXTextField · To"), inWindow("increment", "AXSlider · Zoom"), inWindow("confirm", "AXButton · Continue")] {
            precondition(!step.asksFirst, step.summary + " asked")
        }
        for role in ["AXTextField", "AXTable"] {
            precondition(Step.sendsOnReturn(role: role, name: "Search", language: "de"), "Return in another language ran without a question")
        }
        for name in ["File → Move to Bin", "Place Order", "Transfer"] {
            precondition(Step.commitFamily(name, language: "en-GB") != nil, name + " ran without a question")
        }
        // No model looks at a menu command or at a press from a saved workflow, so a name in another alphabet asks.
        precondition(Step(kind: "menu", target: "com.test", control: "קובץ → שלח", value: nil, ifMissing: nil).asksFirst)
        precondition(Step(kind: "press", target: "com.test", control: "Отправить", value: nil, ifMissing: nil).asksFirst)
        precondition(!Step(kind: "press", target: "com.test", control: "Save draft", value: nil, ifMissing: nil).asksFirst)
        var arrow = inWindow("press", "AXButton · Arrow")
        precondition(!arrow.asksFirst)
        arrow.irreversible = true
        precondition(arrow.asksFirst, "A press the planner marked as final ran without a question")
        var added = inWindow("add", "AXTextArea · Message body")
        added.irreversible = true
        precondition(added.asksFirst, "Text the planner marked as final was added without a question")
        precondition(inWindow("set", "AXTextArea · Body", replaces: true).approvalQuestion == "Replace the text in “Body” in com.test with “text”?")
        // On a web page where an order is placed or paid for, every press asks first and typing does not.
        for address in ["https://shop.example/checkout", "https://pay.shop.example/basket", "https://shop.example/cart/payment?step=2",
                        "https://air.example/booking/passengers", "https://www.shop.example/p/trade/confirm.html", "https://shop.example/gp/buy/spc"] {
            precondition(Step.pays(on: URL(string: address)), address + " was not read as a page that takes an order")
        }
        for address in ["https://www.booking.com/hotel/it/rome.html", "https://shop.example/product/order-of-the-phoenix",
                        "https://www.shop.example/shop/buy-phone/model", "https://shop.example/cart", "https://shop.example/"] {
            precondition(!Step.pays(on: URL(string: address)), address + " was read as a page that takes an order")
        }
        precondition(!Step.pays(on: nil))
        var onward = inWindow("press", "AXButton · Continue")
        precondition(!onward.asksFirst)
        onward.paying = true
        precondition(onward.asksFirst, "A press on a page that takes an order ran without a question")
        var typed = inWindow("set", "AXTextField · Full name")
        typed.paying = true
        precondition(!typed.asksFirst, "Typing on a page that takes an order asked")
        // A password, a card number and a security code are never listed, so no model can ask to type one.
        for label in ["Card number", "CVV", "CVC", "Security code", "Password"] {
            precondition(AppControl.sensitive([label]), label + " would be listed")
        }
        precondition(!AppControl.sensitive(["Full name", "Street", "Passenger name"]))
        // A part of a form without a name goes by the text before or above it, a box to tick by the text after it.
        func away(_ x: CGFloat, _ y: CGFloat, box: Bool = false) -> CGFloat? {
            AppControl.distance(from: CGRect(x: x, y: y, width: 80, height: 16), to: CGRect(x: 120, y: 100, width: 150, height: 24), box: box)
        }
        precondition(away(30, 104) == 10 && away(120, 80) == 44 && away(280, 104, box: true) == 10 && away(30, 104, box: true) == 50)
        precondition(away(280, 104) == nil && away(120, 80, box: true) == nil && away(120, 128) == nil && away(200, 80) == nil && away(-140, 104) == nil,
                     "A text named a part it does not belong to")
        // A tab that shows no page yet is Bob's to use, one whose address is not known is not, and a site is the same
        // with or without "www.".
        for address in ["chrome://newtab/", "chrome://new-tab-page/", "edge://newtab/", "about:blank"] {
            precondition(Desktop.blankTab(URL(string: address)), address + " was not read as a tab without a page")
        }
        precondition(!Desktop.blankTab(nil) && !Desktop.blankTab(URL(string: "https://example.org/")) && !Desktop.blankTab(URL(string: "https://newtab/")))
        // The tab Bob opened is known by its site for a while, afterwards only by the very address it opened.
        let opened = URL(string: "https://www.example.org/")!, further = URL(string: "https://example.org/watch")!
        precondition(OwnTab.shows(further, opened: opened, age: OwnTab.recent) && !OwnTab.shows(further, opened: opened, age: OwnTab.recent + 1))
        precondition(OwnTab.shows(opened, opened: opened, age: 86_400) && !OwnTab.shows(URL(string: "https://example.com/")!, opened: opened, age: 0))
        // A new tab is empty at first, or the page that was in front before still shows.
        for (shown, before, there) in [(nil, nil, false), (nil, further, false), (further, further, false), (URL(string: "about:blank"), further, false),
                                       (further, nil, true), (opened, further, true)] as [(URL?, URL?, Bool)] {
            precondition(OwnTab.wentOn(to: shown, from: before) == there, "A page on its way was taken for the page itself")
        }
        // A page that goes on loading for good is waited for once, and not with every look. One that has loaded gets the
        // whole time again when it loads anew.
        let access = PageAccess(), from = ContinuousClock.now
        for (page, loaded, second, waits) in [(opened, false, 0, true), (opened, false, 7, true), (opened, false, 9, false), (further, false, 9, true),
                                              (further, true, 10, false), (further, false, 30, true)] {
            precondition(access.waits(for: page, loaded: loaded, now: from.advanced(by: .seconds(second))) == waits, "Second \(second) of a page that loads")
        }
        // A browser that is asleep keeps macOS waiting for its answer. Bob goes on without it.
        let waitedFrom = ContinuousClock.now
        let quick = await MacActions.scriptable(["awake", "refused", "asleep"]) { id in
            if id == "asleep" { Thread.sleep(forTimeInterval: 5) }
            return id != "refused"
        }
        precondition(quick == ["awake"] && waitedFrom.duration(to: .now) < .seconds(3), "A silent browser held Bob up")
        precondition(Desktop.sameHost(URL(string: "https://www.example.org/a")!, URL(string: "https://example.org/b")!))
        precondition(!Desktop.sameHost(URL(string: "https://example.org/")!, URL(string: "https://mail.example.org/")!))
        // "Open the shop and my mail" keeps both pages. A search on the website just opened, or a page Bob has taken
        // the text of, gives its tab to the next one.
        var shop = Step(kind: "browser", target: "https://shop.example.org/", control: nil, value: nil, ifMissing: nil)
        let mail = URL(string: "https://mail.example.org/")!, found = URL(string: "https://shop.example.org/search?q=kettle")!
        precondition(Desktop.stays(shop, for: mail) && !Desktop.stays(shop, for: found) && !Desktop.stays(nil, for: mail))
        // An app opened in between changes nothing, and a page Bob worked in gives its tab to the next one.
        let post = Step(kind: "browser", target: mail.absoluteString, control: nil, value: nil, ifMissing: nil)
        let notes = Step(kind: "open", target: "Notes", control: nil, value: nil, ifMissing: nil)
        let compares = Step(kind: "operate", target: "com.apple.Safari", control: nil, value: nil, ifMissing: nil, goal: "Compare the prices")
        precondition(Desktop.before(2, in: [shop, notes, post]) == shop && Desktop.before(2, in: [shop, compares, post]) == compares)
        precondition(Desktop.before(1, in: [shop, notes]) == shop && Desktop.before(0, in: [shop]) == nil && Desktop.before(1, in: [notes, post]) == nil)
        // An app that did not open takes its window steps with it, and work in a window or on a page needs the step before it.
        let left = Step(kind: "window", target: "front", control: nil, value: "left", ifMissing: nil), mute = Step(kind: "volume", target: "output", control: nil, value: "mute", ifMissing: nil)
        precondition(Step.next(after: 0, in: [left, notes, left]) == 1 && Step.next(after: 0, in: [notes, left, notes]) == 2 && Step.next(after: 0, in: [notes, left, mute]) == 2)
        precondition(Step.next(after: 0, in: [notes, left]) == nil && Step.next(after: 0, in: [notes, compares]) == nil && Step.next(after: 0, in: [shop, notes]) == nil && Step.next(after: 1, in: [notes, left]) == nil)
        // "Close chest" was misheard, and a page of the weather is not meant.
        precondition(!Desktop.goes(by: "chest", ["Safari", "Weather in Haifa"]) && Desktop.goes(by: "the weather", ["Safari", "Weather in Haifa"]) && Desktop.goes(by: "budget twenty six", ["Numbers", "Budget 26"]))
        precondition(Desktop.goes(by: "X", ["Safari", "Home / X"]) && Desktop.goes(by: "cafe", ["Safari", "Café Mira"]) && !Desktop.goes(by: "to do", ["Notes", "Groceries"]))
        shop.goal = "Take the text of this page along."
        precondition(!Desktop.stays(shop, for: mail))
        // Only the host of a web page is passed on as its website: no path, no sign-in name, and nothing for a local page.
        precondition(Desktop.site(URL(string: "https://user:secret@shop.example.org:8443/cart?id=7")!) == "shop.example.org")
        precondition(Desktop.site(URL(string: "file:///Users/me/notes.html")!) == nil && Desktop.site(URL(string: "chrome://settings/")!) == nil)
        // What a browser cuts down to a line at the edge of the view lies above or below it.
        let view = CGRect(x: 0, y: 100, width: 800, height: 600)
        precondition(Desktop.place(CGRect(x: 10, y: 300, width: 80, height: 20), in: view) == .shown)
        precondition(Desktop.place(CGRect(x: 10, y: 100, width: 80, height: 1), in: view) == .above)
        precondition(Desktop.place(CGRect(x: 10, y: 699, width: 80, height: 1), in: view) == .below)
        precondition(Desktop.place(CGRect(x: 10, y: 2400, width: 80, height: 20), in: view) == .below)
        precondition(Desktop.place(CGRect(x: 10, y: 300, width: 0, height: 0), in: view) == .aside)
        // Scrolling never asks. A menu command the person named asks only when it sends, deletes or buys.
        let scrolling = Step(kind: "scroll", target: "com.test", control: nil, value: "down", ifMissing: nil)
        precondition(!scrolling.asksFirst && !scrolling.usesWindow && !scrolling.repeatable, "Scrolling asked or ran ahead of the pause")
        // From Friday 25 December 2026: a week begins where the Mac says it does.
        var weeks = Calendar(identifier: .gregorian)
        func date(_ year: Int, _ month: Int, _ day: Int) -> Date { weeks.date(from: DateComponents(year: year, month: month, day: day, hour: 9))! }
        for (first, sunday) in [(1, 1), (2, 0)] {
            weeks.firstWeekday = first
            let turned = [("week", date(2026, 12, 27)), ("week", date(2026, 12, 12)), ("day", date(2027, 1, 3)), ("month", date(2027, 1, 31)), ("month", date(2026, 11, 1))]
                .map { Desktop.turns(from: date(2026, 12, 25), to: $0.1, by: $0.0, in: weeks) }
            precondition(turned == [sunday, -2, 9, 1, -1], "A calendar that begins its week on day \(first): \(turned)")
        }
        // What a built-in flow does in an app asks nothing, leaves the mouse to the person and waits for the whole request.
        func flowStep(_ kind: String, _ value: String?) -> Step { Step(kind: kind, target: "com.test", control: "Edit → Find", value: value, ifMissing: nil) }
        for step in [flowStep("keys", "cmd+shift+p"), flowStep("type", "tulips"), flowStep("link", "spotify:search:tulips"), flowStep("media", "pause")] {
            precondition(!step.asksFirst && !step.startsEarly && !step.repeatable, step.summary + " asked or ran ahead of the request")
        }
        precondition(!flowStep("keys", "cmd+k").usesWindow && !flowStep("media", "next").usesWindow && flowStep("type", "tulips").usesWindow)
        // A shortcut holds Command or Control, so it is a command wherever the keyboard focus is and never text.
        precondition(Shortcut.keys("cmd+shift+p")?.flags == [.maskCommand, .maskShift] && Shortcut.keys("ctrl+tab")?.code == 48)
        precondition(Shortcut.keys("cmd+left")?.code == 123 && Shortcut.keys("cmd+comma") != nil && Shortcut.keys("cmd+f5")?.code == 96)
        for chord in ["p", "shift+p", "opt+a", "cmd+return", "cmd+delete", "cmd+", "cmd+pp", "hyper+p", ""] {
            precondition(Shortcut.keys(chord) == nil, chord + " was taken for a shortcut")
        }
        precondition(Step.shortcutName("cmd+shift+p") == "⇧⌘P" && Step.shortcutName("ctrl+opt+comma") == "⌃⌥," && Step.shortcutName("cmd+left") == "⌘Left")
        // A flow names a command the way it is said. Some apps put an invisible mark before a title.
        precondition(Desktop.plainTitle("\u{200E}Settings…") == "Settings" && Desktop.plainTitle("Print...") == "Print" && Desktop.plainTitle("Zoom In") == "Zoom In" && Desktop.plainTitle("Writer’s Thesaurus") == "Writer's Thesaurus")
        // One key both plays and pauses: "pause" presses it only while sound plays, "play" only while none does.
        precondition(Desktop.mediaPress("pause", playing: false)?.key == nil && Desktop.mediaPress("pause", playing: true)?.key == 16)
        precondition(Desktop.mediaPress("play", playing: true)?.key == nil && Desktop.mediaPress("play", playing: false)?.key == 16)
        precondition(Desktop.mediaPress("pause", playing: nil)?.key == 16 && Desktop.mediaPress("toggle", playing: true)?.key == 16)
        precondition(Desktop.mediaPress("next", playing: nil)?.key == 17 && Desktop.mediaPress("previous", playing: nil)?.key == 18)
        precondition(Desktop.mediaPress("louder", playing: nil) == nil)
        // The standard Mac actions never ask and start as soon as they are decided. Only the ones that change nothing
        // a second time start before the pause is over.
        func mac(_ kind: String, _ value: String? = nil) -> Step { Step(kind: kind, target: "front", control: nil, value: value, ifMissing: nil) }
        for step in [mac("window", "left"), mac("window", "close"), mac("settings", "Wi-Fi"), mac("volume", "40"), mac("volume", "up"),
                     mac("folder"), mac("hide"), mac("quit")] {
            precondition(!step.asksFirst && !step.usesWindow && step.startsEarly, step.summary + " asked or waited for the plan")
        }
        for step in [mac("window", "left"), mac("window", "fullscreen"), mac("volume", "mute"), mac("volume", "40"), mac("settings"),
                     mac("folder"), mac("hide")] {
            precondition(step.repeatable, step.summary + " waited for the pause")
        }
        for step in [mac("window", "larger"), mac("window", "close"), mac("window", "minimize"), mac("volume", "up"), mac("quit")] {
            precondition(!step.repeatable, step.summary + " could run twice")
        }
        precondition(!Step(kind: "browser", target: "https://example.com", control: nil, value: nil, ifMissing: nil, goal: "read").startsEarly,
                     "Reading a page started before the plan was complete")
        // While the person is still speaking Bob opens and places things. It closes and quits nothing, and stays out of Joint Bob.
        for step in [mac("window", "left"), mac("window", "larger"), mac("volume", "up"), mac("settings", "Wi-Fi"), mac("folder"), mac("hide"),
                     mac("open"), mac("browser")] {
            precondition(step.startsMidSpeech, step.summary + " waited for the end of the request")
        }
        for step in [mac("quit"), mac("window", "close"), mac("bob"), mac("press"), mac("exportLinks"), scrolling] {
            precondition(!step.startsMidSpeech, step.summary + " started in the middle of the request")
        }
        verifyEarlySteps()
        // A step carried out during the speech counts once for the request, and again when the request runs again.
        let work = EarlyWork(), larger = mac("window", "larger")
        work.add(larger, "Made it larger.")
        work.add(mac("window", "left"), "Made it larger.")
        let once = await work.did(larger), twice = await work.did(larger)
        work.recount()
        let rerun = await work.did(larger), other = await work.did(mac("window", "smaller"))
        precondition(once && !twice && rerun && !other && work.lines == ["Made it larger."],
                     "A step carried out during the speech was not counted once")
        // A search takes the place of the page Bob opened first on the same website. The recognizer writes a word with a
        // capital once it closes the phrase, which is no other search.
        let pages = EarlyWork(), site = "https://www.youtube.com/"
        func page(_ target: String) -> Step { Step(kind: "browser", target: target, control: nil, value: nil, ifMissing: nil) }
        pages.add(page(site), "Opened YouTube.")
        pages.add(page(site + "results?search_query=otters"), "Opened a search.")
        let sameSearch = await pages.did(page(site + "results?search_query=Otters")), otherSearch = await pages.did(page(site + "results?search_query=cats"))
        precondition(sameSearch && !otherSearch && pages.lines == ["Opened a search."], "A page opened during the speech was not counted once")
        // "Open YouTube", and then "in Safari": the page is open there already. In another browser it is not.
        let openedEarly = EarlyWork()
        func youTube(in browser: Step.Browser?) -> Step {
            var step = page(site)
            step.browser = browser
            return step
        }
        openedEarly.add(youTube(in: .safari), "Opened YouTube.")
        precondition(openedEarly.place(of: youTube(in: .safari), besides: []) == 0 && openedEarly.place(of: youTube(in: nil), besides: []) == 0
                     && openedEarly.place(of: youTube(in: .chrome), besides: []) == nil, "A page opened during the speech was looked for in another browser")
        // An app Bob opens for the first words hides the page the person began with. The rest is still about that page.
        let reading = EarlyWork()
        reading.looking = ("com.apple.Safari", "en.wikipedia.org")
        precondition(reading.page(behind: "com.apple.TextEdit") == nil, "A page the person left themselves was taken for the one they mean")
        reading.add(Step(kind: "open", target: "TextEdit", control: nil, value: nil, ifMissing: nil), "Opened TextEdit.")
        precondition(reading.page(behind: "com.apple.TextEdit")?.site == "en.wikipedia.org" && reading.page(behind: "com.apple.Safari") == nil,
                     "The page the person began with was lost behind the app Bob opened")
        // A window takes its part of the usable screen. A size change keeps its middle and stays on the screen.
        let area = CGRect(x: 0, y: 25, width: 1200, height: 800), placed = CGRect(x: 900, y: 500, width: 400, height: 300)
        precondition(Desktop.region("left", in: area, current: placed) == CGRect(x: 0, y: 25, width: 600, height: 800))
        precondition(Desktop.region("bottom-right", in: area, current: placed) == CGRect(x: 600, y: 425, width: 600, height: 400))
        precondition(Desktop.region("center", in: area, current: placed) == CGRect(x: 400, y: 275, width: 400, height: 300))
        precondition(Desktop.region("larger", in: area, current: placed) == CGRect(x: 700, y: 450, width: 500, height: 375))
        precondition(Desktop.region("elsewhere", in: area, current: placed) == nil)
        // Bob may work inside Calculator and never inside Terminal. Both are named, so neither reads as a missing app.
        precondition(SystemApp.all.contains { $0.name == "Calculator" && $0.id == "com.apple.calculator" }, "Calculator is not among the apps of macOS")
        precondition(SystemApp.all.contains { $0.name == "Terminal" && $0.id == nil }, "Terminal is open to Bob")
        MasterModel.verifySettings()
        let mentioned = await DesktopApp.available(nil, text: "quit terminal and open the calculator", lastApp: nil).named
        precondition(mentioned.contains("Terminal") && mentioned.contains("Calculator"), "An installed app the request names was not found")
        for path in ["File → New Tab", "View → Reload Page", "File → Close Tab", "File → Print…", "View → Print Layout", "Message → Reply", "Edit → Paste", "View → Enter Full Screen"] {
            precondition(Step.commitFamily(path, language: "en-US") == nil, path + " asked")
        }
        for path in ["Message → Send", "Edit → Delete", "File → Move to Trash", "Finder → Empty Trash…", "History → Clear History…",
                     "File → Revert To → Last Opened", "Store → Buy Now", "File → Publish…", "File → Quick Print"] {
            precondition(Step.commitFamily(path, language: "en-GB") != nil, path + " did not ask")
        }
        precondition(Step.commitFamily("Ablage → Neuer Tab", language: "de-DE") != nil && Step.commitFamily("File → New Tab", language: nil) != nil,
                     "A menu in another language did not ask")
        let chosen = Step(kind: "menu", target: "com.test", control: "Edit → Delete", value: nil, ifMissing: nil)
        precondition(chosen.approvalQuestion == "Choose “Delete” in com.test?" && !chosen.usesWindow && !chosen.repeatable
                     && chosen.canRememberApproval && chosen.rememberLabel == "Always allow deleting", chosen.approvalQuestion)
        // Pages a browser lists in its History menu share one action and are no commands. Commands that share one
        // dispatcher have shortcuts among them, and a command listed twice keeps its one name.
        func listed(_ path: String, _ action: String, shortcut: Bool = false) -> Desktop.MenuEntry {
            .init(path: path, title: path.components(separatedBy: " → ").last!, action: action, shortcut: shortcut)
        }
        let menus = [listed("File → New Tab", "newTab:", shortcut: true), listed("Window → Pin Tab", "pinTab:"),
                     listed("History → New Tab", "openHistoryEntry:"), listed("History → Downloads", "openHistoryEntry:"),
                     listed("File → Import…", "dispatch:"), listed("File → Print…", "dispatch:", shortcut: true),
                     listed("Safari → Clear History…", "clearHistory:"), listed("History → Clear History…", "clearHistory:"),
                     listed("Window → Halves", ""), listed("Window → Quarters", "")]
        precondition(Desktop.commands(menus).map(\.path) == ["File → New Tab", "Window → Pin Tab", "File → Import…", "File → Print…",
                                                 "Safari → Clear History…", "History → Clear History…", "Window → Halves", "Window → Quarters"],
                     "A list of pages was read as commands")
        let send = Step(kind: "press", target: "com.test", control: "AXButton · Send", value: nil, ifMissing: nil)
        precondition(send.approvalQuestion == "Press “Send” in com.test?", send.approvalQuestion)
        let subject = Step(kind: "set", target: "com.test", control: "AXTextField · Subject", value: "Hello", ifMissing: nil)
        precondition(subject.approvalQuestion == "Type “Hello” into “Subject” in com.test?", subject.approvalQuestion)
        precondition(!send.usesWindow == false && !Step(kind: "open", target: "Notes", control: nil, value: nil, ifMissing: nil).usesWindow)
        approvals.reset()
        precondition(!approvals.contains(outlook) && !approvals.contains(original))
        let discovered = await DesktopApp.available(nil, text: "Read the visible text in Calendar", lastApp: nil).apps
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
        precondition(!DesktopApp.mentioned("Mail", in: "email it to Dana, or e-mail it") && DesktopApp.mentioned("Mail", in: "write it in Mail"))
        precondition(!DesktopApp.mentioned("Microsoft Edge", in: "a test of my knowledge") && DesktopApp.mentioned("TextEdit", in: "in text edit"))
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
        callBoundary.wordsChanged("I would like you to")
        precondition(callBoundary.update(level: 0, seconds: 2, hasWords: true, continuous: true) == .keepListening)
        callBoundary.wordsChanged("I would like you to look for music")
        precondition(callBoundary.update(level: 0.05, seconds: 1, hasWords: true, continuous: true) == .keepListening)
        precondition(callBoundary.update(level: 0, seconds: 1, hasWords: true, continuous: true) == .keepListening)
        precondition(callBoundary.update(level: 0, seconds: 0.4, hasWords: true, continuous: true) == .finish)
        var webcam = SpeechBoundary()
        _ = webcam.update(level: 0.7, seconds: 0.1, hasWords: false)
        _ = webcam.update(level: 0.06, seconds: 1, hasWords: true)
        webcam.wordsChanged("Open the calculator.")
        for level: Float in [0.012, 0.019, 0.017, 0.008, 0.018, 0.011] {
            precondition(webcam.update(level: level, seconds: 0.1, hasWords: true) == .keepListening)
        }
        precondition(webcam.update(level: 0.02, seconds: 0.2, hasWords: true) == .finish)
        let handoff = VoiceFeed()
        let oldAudio = handoff.startStream()
        handoff.append(buffer)
        handoff.replace(nil, buffering: true)
        handoff.append(two)
        let newAudio = handoff.startStream()
        handoff.replace(nil)
        var before = oldAudio.makeAsyncIterator(), after = newAudio.makeAsyncIterator()
        let previousSample = await before.next(), nextSample = await after.next()
        precondition(previousSample === buffer && nextSample === two)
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
        for text in ["Stop", "Uh, stop.", "Stop scrolling, please", "Okay, stop right there", "That’s enough", "Hold on a second", "Pause", "No", "Wait", "Never mind", "No more, thanks", "No scrolling", "No, don’t do that"] {
            precondition(VoiceCommand.ends(text), text)
        }
        for text in ["Stop, go back up", "Pause the music", "Stop the timer", "Hold the meeting at nine", "Faster", "Open Notes", "Don’t stop", "Please do not stop", "No, keep going"] { precondition(!VoiceCommand.ends(text), text) }
        let asks = "TextEdit asks: Do you want to keep this document? Delete, Cancel, Save"
        precondition(VoiceCommand.offered("Cancel", in: "Paint Shed asks: Would you like to save first?") && !VoiceCommand.offered("Cancel", in: "Would you like to save first?"))
        precondition(VoiceCommand.offered("Cancel.", in: asks) && !VoiceCommand.offered("Stop", in: asks) && !VoiceCommand.offered("Cancel", in: "Which one should I cancel?"))
        // Words said while Bob works inside an app: "no" leaves the work stopped, a sound that asks for nothing lets
        // it go on, and anything else is added to it.
        precondition(StoppedWork.spoken("no wait") == .stops && StoppedWork.spoken("Don't") == .stops)
        // The sentence went on after a pause Bob took for its end: reading a page for it starts again with the whole
        // sentence, also after Bob has begun. Work in a window does not, and neither do words that come much later.
        precondition(MasterModel.sentenceWentOn(acted: true, restarts: true, addsOn: false, sinceSent: 0.4))
        precondition(!MasterModel.sentenceWentOn(acted: true, restarts: false, addsOn: false, sinceSent: 0.4))
        precondition(!MasterModel.sentenceWentOn(acted: true, restarts: true, addsOn: false, sinceSent: 6))
        precondition(MasterModel.sentenceWentOn(acted: false, restarts: true, addsOn: true, sinceSent: 9))
        precondition(MasterModel.sentenceWentOn(acted: false, restarts: true, addsOn: false, sinceSent: 4))
        let reads = Step(kind: "exportLinks", target: "com.test", control: nil, value: nil, ifMissing: nil, goal: "Top ten")
        let works = Step(kind: "operate", target: "com.test", control: nil, value: nil, ifMissing: nil, goal: "Write it")
        precondition(reads.restarts && !reads.repeatable && !works.restarts, "Work in a window would start a second time")
        // Links for an app are taken, and then Bob works in its window with them: once, also where the plan names that
        // work already. A web page is opened first, and what follows for another app stays as it is.
        let note = Step(kind: "exportLinks", target: "com.apple.Notes", control: nil, value: nil, ifMissing: nil, goal: "Top ten into a note")
        let inNote = Step(kind: "operate", target: note.target, control: nil, value: nil, ifMissing: nil, goal: "Top ten into a note")
        precondition(MasterModel.withWindowWork([note], goal: inNote.goal!) == [note, inNote], "Links for an app got no work in its window")
        var knownWay = inNote
        knownWay.route = [RouteAction(kind: "press", role: "AXButton", label: "New Note", state: nil, irreversible: false)]
        precondition(MasterModel.withWindowWork([note, knownWay], goal: inNote.goal!) == [note, knownWay], "Bob would do the work in one window twice")
        // A saved workflow leaves that work to the Mac, which adds it each time. In a spreadsheet it is a step of its own.
        precondition(MasterModel.forWorkflow([note, knownWay, works]) { _ in false } == [note, works], "A saved workflow would do the work in a window twice")
        precondition(MasterModel.forWorkflow([note, knownWay]) { _ in true } == [note, knownWay], "A saved workflow lost its work in a spreadsheet")
        let page = Step(kind: "exportLinks", target: "com.apple.Safari", control: nil, value: nil, ifMissing: nil, goal: "Top ten")
        precondition(MasterModel.withWindowWork([page, works], goal: "x") == [page, works])
        var watched = PageExcerpt.Link(title: "Canal walk", url: URL(string: "https://www.youtube.com/watch?v=abc")!)
        precondition(watched.block == "Canal walk\nhttps://www.youtube.com/watch?v=abc")
        watched.views = "1.2M"
        watched.uploaded = "3 weeks ago"
        precondition(watched.block == "Canal walk\nhttps://www.youtube.com/watch?v=abc\n1.2M views · 3 weeks ago")
        // A list of links takes the view counts the page shows, and goes on without them where the page shows too few.
        // A ranking by views has the results with a count alone, and none without any.
        precondition(Desktop.searchQuery(URL(string: "https://www.youtube.com/results?search_query=wild+birds")!) == "wild birds")
        precondition(Desktop.searchQuery(URL(string: "https://www.google.com/search?q=C%2B%2B")!) == "C++")
        precondition(Desktop.searchQuery(URL(string: "https://other.example/path?q=private")!) == nil)
        precondition(Desktop.words(of: URL(string: "https://other.example/trips?q=ferries+to%20the%20island&day=2")!, under: "q") == "ferries to the island")
        var results = PageExcerpt()
        results.links = [watched, PageExcerpt.Link(title: "Lock keeper", url: URL(string: "https://www.youtube.com/watch?v=def")!)]
        precondition(try! results.selected([1], limit: 1).first?.title == "Lock keeper")
        precondition(try! results.selected([1], limit: 2).map(\.title) == ["Lock keeper"], "A shortage was filled with an unrelated result, or gave nothing")
        precondition(try! results.counted(ranked: false, atLeast: 1, lastLook: true).links.count == 1)
        precondition(try! results.counted(ranked: false, atLeast: 2, lastLook: false).links.count == 1, "Bob stopped looking for counts too early")
        precondition(try! results.counted(ranked: false, atLeast: 2, lastLook: true).links.count == 2, "A list without every count was refused")
        precondition(try! results.counted(ranked: true, atLeast: 2, lastLook: true).links.map(\.title) == ["Canal walk"], "A ranking took a result without a count, or gave nothing")
        precondition((try? PageExcerpt().counted(ranked: true, atLeast: 2, lastLook: true)) == nil, "A ranking went on without any count")
        // One link without a count does not take the counts of the others out of the table.
        let table = try! PageExcerpt.writeTable(results.links, in: FileManager.default.temporaryDirectory)
        precondition(try! String(contentsOf: table, encoding: .utf8).hasSuffix("abc\",\"1.2M\",\"3 weeks ago\"\r\n\"Lock keeper\",\"https://www.youtube.com/watch?v=def\",\"\",\"\"\r\n"))
        try! FileManager.default.removeItem(at: table)
        // In a table of the planning model a plain figure is a number to the app, and everything else is text, a formula too.
        do {
            let lines = [["City", "Population"], ["Istanbul", "15754053"], ["=SUM(B2)", "2.8"], ["R&D", "007"]]
            let folder = FileManager.default.temporaryDirectory, unzip = Process(), out = Pipe()
            let book = try! LinkWorkbook.write(lines, in: folder), values = try! PageExcerpt.writeTable(lines, in: folder)
            unzip.executableURL = URL(fileURLWithPath: "/usr/bin/unzip")
            unzip.arguments = ["-p", book.path, "xl/worksheets/sheet1.xml"]
            unzip.standardOutput = out
            try! unzip.run()
            let xml = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            precondition(xml.contains("<c r=\"B2\"><v>15754053</v></c></row>") && xml.contains("<c r=\"B3\"><v>2.8</v></c>")
                         && xml.contains("<c r=\"A3\" t=\"inlineStr\"><is><t>=SUM(B2)</t></is></c>") && xml.contains("<t>R&amp;D</t>")
                         && xml.contains("<t>007</t>") && !xml.contains("<hyperlinks") && !xml.contains("<f>"), xml)
            precondition(try! String(contentsOf: values, encoding: .utf8).hasSuffix("\"City\",\"Population\"\r\n\"Istanbul\",\"15754053\"\r\n\"'=SUM(B2)\",\"2.8\"\r\n\"R&D\",\"007\"\r\n"))
            for file in [book, values] { try! FileManager.default.removeItem(at: file) }
        }
        precondition(StoppedWork.spoken("okay") == .resumes && StoppedWork.spoken("um") == .resumes && StoppedWork.spoken("Thanks!") == .resumes)
        precondition(StoppedWork.spoken("But you need to fill the address bar") == .adds)
        precondition(StoppedWork.spoken("no, send it to Dana instead") == .adds)
        precondition(TurnText.join(["Open my Outlook, and I want to write an email to Dana", "But you need to fill the address bar"])
                     == "Open my Outlook, and I want to write an email to Dana but you need to fill the address bar")
        precondition(VoiceCommand("Stop listening.") == .end)
        precondition(VoiceCommand("Start conversation mode") == .start)
        precondition(VoiceCommand("Stopwatch") == .request)
        precondition(VoiceCommand.isEcho("Opened YouTube", reply: "Opened YouTube in Safari."))
        precondition(VoiceCommand.withoutEcho("Opened YouTube and so far", reply: "Opened YouTube in Safari.").isEmpty)
        precondition(VoiceCommand.withoutEcho("Sky dive is", reply: "Skydive is a new app. Stop motion is another example.").isEmpty)
        precondition(VoiceCommand.withoutEcho("Stop motion is another example open my inbox", reply: "Skydive is a new app. Stop motion is another example.") == "open my inbox")
        precondition(VoiceCommand.withoutEcho("Open my inbox", reply: "Opened YouTube in Safari.") == "Open my inbox")
        precondition(VoiceCommand.withoutEcho("The project Stamp", reply: "Which project? Please include the name.") == "The project Stamp")
        precondition(VoiceCommand.answer("Yes.") == true && VoiceCommand.answer("Um, okay go ahead") == true)
        precondition(VoiceCommand.answer("No, don’t.") == false && VoiceCommand.answer("Never mind") == false)
        precondition(VoiceCommand.answer("Open Safari") == nil && VoiceCommand.answer("") == nil)
        precondition(VoiceCommand.answer("Okay, now open Safari") == nil && VoiceCommand.answer("Yes, delete the other one too") == nil)
        precondition(VoiceCommand.answer("Yes please, do it.") == true && VoiceCommand.answer("No, go ahead") == false && VoiceCommand.answer("It") == nil)
        var log = FlowLog()
        log.note("heard", "Sound without words", since: Date(timeIntervalSinceNow: -60), failed: true)
        log.note("status", "Listening…", since: Date(timeIntervalSinceNow: -40))
        log.note("heard", "Sound without words", since: Date(timeIntervalSinceNow: -5), failed: true)
        log.firstWords("Open")
        let request = UUID(), origin = Date()
        let old = log.begin(request)
        precondition(old?.events.count == 2 && old!.events[0].at == 0 && abs(old!.events[1].at - 20_000) < 5
                     && old!.durationMs == old!.events[1].at && old!.start.timeIntervalSinceNow < -59,
                     "Sounds from long before a request were not kept apart from it")
        log.note("route", "An app, by its name", since: origin.addingTimeInterval(-2), until: origin.addingTimeInterval(-1.5))
        log.release()
        log.note("heard", "Ignored, these words ask for nothing", detail: "Um", failed: true)
        log.note("step", "Opening Notes…", since: Date(), failed: true, turn: request)
        let events = log.end(request, origin: origin)
        precondition(events.map(\.text) == ["Sound without words", "An app, by its name", "First words", "Opening Notes…"]
                     && events[2].at <= 0 && abs(events[1].ms! - 500) <= 1, "A request lost its events")
        precondition(log.rest()?.events.count == 1 && log.rest() == nil, "Unanswered speech was not kept")
        log.note("status", "Ready")
        precondition(log.begin(UUID()) == nil && log.rest() == nil, "A quiet line was kept as missed speech")
        var spoken = TurnText()
        spoken.accept("I need you to open my Chrome", final: false)
        precondition(!spoken.settled && spoken.text == "I need you to open my Chrome")
        spoken.accept("I need you to open my Chrome browser.", final: true)
        precondition(spoken.settled && !spoken.unfinished)
        spoken.accept("And I want you to open YouTube", final: false)
        precondition(!spoken.settled && spoken.text == "I need you to open my Chrome browser and I want you to open YouTube")
        spoken.accept("And I want you to open YouTube.", final: true)
        spoken.accept("Search for houses in Thailand.", final: true)
        precondition(spoken.text == "I need you to open my Chrome browser and I want you to open YouTube. Search for houses in Thailand.")
        var halfSaid = TurnText()
        halfSaid.accept("I want to", final: true)
        precondition(halfSaid.unfinished)
        halfSaid.accept("show me the project.", final: true)
        precondition(!halfSaid.unfinished && halfSaid.text == "I want to show me the project.")
        // Reading a phrase again is no new word. A further word is.
        var reread = TurnText()
        precondition(reread.accept("Put them into an Excel sp", final: false) && reread.accept("Put them into an Excel spreadsheet", final: false))
        precondition(!reread.accept("Put them into an Excel spreadshe", final: false) && !reread.accept("Put them into an Excel spreadsheet.", final: false)
                     && !reread.accept("Put them into an Excel spreadsheet.", final: true), "Reading a phrase again counted as new words")
        precondition(reread.accept(" And send it", final: false) && reread.text == "Put them into an Excel spreadsheet and send it")
        // Words that stop where an object must follow wait for it. A question may end there, and so may "turn it on".
        for ending in ["search YouTube for videos about", "open the folder with", "Open my", "put the links into"] {
            precondition(TurnText(ending).unfinished, ending)
        }
        for whole in ["What is this page about?", "Turn it on.", "Zoom in", "Who is this from", "search for videos about houses"] {
            precondition(!TurnText(whole).unfinished, whole)
        }
        var leftOpen = TurnText("Can you show me the project?")
        leftOpen.accept("Stamp", final: false)
        leftOpen.close()
        precondition(leftOpen.settled && leftOpen.text == "Can you show me the project? Stamp")
        precondition(TurnText.addsOn("And then open Excel") && TurnText.addsOn(" Then Excel") && !TurnText.addsOn("Android settings"))
        // The places where a request may go from one instruction to the next, each with the words that follow it.
        precondition(TurnText.cuts("open chrome and search youtube for dogs and put the")
                     == [.init(said: "open chrome", next: "and search youtube for dogs"),
                         .init(said: "open chrome and search youtube for dogs", next: "and put the")], "A request was not cut at its joining words")
        precondition(TurnText.cuts("Open the calculator, then put it") == [.init(said: "Open the calculator", next: "then put it")]
                     && TurnText.cuts("Mute the sound. Open Spotify") == [.init(said: "Mute the sound", next: "Open Spotify")],
                     "A request was not cut at its sentence marks")
        // The recognizer can leave the full stop out.
        precondition(TurnText.cuts("Open my Chrome browser I want you to search for boats")
                     == [.init(said: "Open my Chrome browser", next: "I want you to search for boats")], "A request was not cut before a new wish")
        precondition(TurnText.cuts("search youtube for dogs and").isEmpty && TurnText.cuts("open chrome and then").isEmpty
                     && TurnText.cuts("open and close the window").isEmpty && TurnText.cuts("I want to and then open chrome").isEmpty
                     && TurnText.cuts("open my downloads folder").isEmpty && TurnText.cuts("In Pages, select the whole document").isEmpty,
                     "Words were cut where no instruction can end")
        // "Once that's done," leads into the next instruction, so it stays out of the words Bob starts on.
        precondition(TurnText.cuts("Open Safari. Once that's done, go to GitHub")
                     == [.init(said: "Open Safari", next: "Once that's done, go to GitHub")], "A lead-in was taken for the end of an instruction")
        precondition(VoiceCommand.asksNothing("Do it") && !VoiceCommand.asksNothing("Do it.", retry: true) && VoiceCommand.asksNothing("Keep going") && !VoiceCommand.asksNothing("Keep going", retry: true))
        precondition(VoiceCommand.asksNothing("Yes.", retry: true) && VoiceCommand.asksNothing("No", retry: true))
        precondition(VoiceCommand.asksNothing("Hey.") && VoiceCommand.asksNothing("Um, Bob") && !VoiceCommand.asksNothing("Hey, open Excel"))
        // A yes, a no or a thank-you asks for something only after Bob asked.
        precondition(VoiceCommand.asksNothing("Okay.") && VoiceCommand.asksNothing("Yes, please.") && VoiceCommand.asksNothing("Thank you.")
                     && VoiceCommand.asksNothing(".") && !VoiceCommand.asksNothing("Yes", asked: true) && !VoiceCommand.asksNothing("Okay, open Safari")
                     && !VoiceCommand.asksNothing("Why"))
        var ambient = SpeechActivity()
        ambient.update(level: 0.85, seconds: 0.5)
        for _ in 0..<40 { ambient.update(level: 0.018, seconds: 0.05) }
        precondition(ambient.quiet >= 1.9, "A microphone start-up spike hid the room level")
        for _ in 0..<20 { ambient.update(level: 0.08, seconds: 0.05) }
        precondition(ambient.quiet == 0 && ambient.audible >= 1)
        for _ in 0..<30 { ambient.update(level: 0.02, seconds: 0.05) }
        precondition(ambient.quiet >= 1.4)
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
        var route = RouteAction(kind: "press", role: a.role, label: a.label, state: a.state)
        // A press kept before Bob recorded the planner's mark is decided anew. A marked one asks again on replay.
        precondition(route.resolve([b, a], value: nil) == nil)
        route.irreversible = true
        precondition(route.resolve([b, a], value: nil)?.irreversible == true)
        route.irreversible = false
        precondition(route.resolve([b, a], value: nil)?.index == 1)
        precondition(route.resolve([a, a], value: nil) == nil)
        precondition(route.resolve([b], value: nil) == nil)
        precondition(route.resolve([.init(role: a.role, label: a.label, actions: [], state: "disabled")], value: nil) == nil)
        // A way kept when every entry of a menu was named "unselected" still finds its entry, and one that was marked is another.
        let entry = AppControl(role: "AXMenuItem", label: "File → New Page", actions: ["press"], state: nil)
        let early = RouteAction(kind: "press", role: "AXMenuItem", label: "File → New Page", state: "unselected", irreversible: false)
        let marked = RouteAction(kind: "press", role: "AXMenuItem", label: "File → New Page", state: "selected", irreversible: false)
        precondition(early.resolve([entry], value: nil)?.index == 0 && marked.resolve([entry], value: nil) == nil, "A learned way through a menu was lost")
        // A text that went into an empty editor does not go into one that holds a text, and the other way round.
        let empty = AppControl(role: "AXTextArea", label: "Body", actions: ["set", "add"], state: nil)
        let full = AppControl(role: empty.role, label: empty.label, actions: empty.actions, state: nil, more: AppControl.heldText)
        for (was, other) in [(empty, full), (full, empty)] {
            let typed = RouteAction(kind: "add", role: was.role, label: was.label, state: was.condition)
            precondition(typed.resolve([was], value: "Tide")?.value == "Tide" && typed.resolve([other], value: "Tide") == nil)
        }
        // One button pressed several times may count on after each press. One that has come to do something else is left.
        let button = { (label: String) in AppControl(role: "AXButton", label: label, actions: ["press"], state: nil) }
        for (before, now) in [("Next month, May 2027", "Next month, June 2027"), ("Guests → 2 adults, add one", "Guests → 3 adults, add one"), ("7", "7")] {
            precondition(button(now).sameButton(as: button(before)), "Left a button that only counts on: " + now)
        }
        for (before, now) in [("Next", "Finish"), ("Checkout → Next", "Checkout → Place order"), ("Follow", "Unfollow")] {
            precondition(!button(now).sameButton(as: button(before)), "Went on with a button that does something else: " + now)
        }
        // A control asked about by itself has its bare name. The list puts its section and its place around that.
        for label in ["Mute", "Call → Mute", "Mute · top right", "Call → Mute · top right"] { precondition(button(label).goes(by: "Mute")) }
        for label in ["Unmute → Call", "Mute all", "Call → Mute all · top right"] { precondition(!button(label).goes(by: "Mute")) }
        precondition(!button("Unmute").goes(by: "mute") && button("Playing 1:05").goes(by: AppControl(role: "AXStaticText", label: "Playing 1:06", actions: [], state: nil).steady))
        do {
            // Actions decided together, and the window after the first of them. An element is its number here.
            func window(_ controls: [AppControl], _ elements: [pid_t]) -> AppWindow {
                var window = AppWindow(window: AXUIElementCreateApplication(1))
                (window.controls, window.elements) = (controls, elements.map(AXUIElementCreateApplication))
                return window
            }
            func follow(_ index: Int, in window: AppWindow) -> FollowUp {
                FollowUp(decision: AppDecision(kind: window.controls[index].actions[0], index: index, value: nil, reply: nil),
                         control: window.controls[index], element: window.elements[index], listed: window.controls)
            }
            let rows = window(["Playing 1:05", "Milk", "Done · top right", "Bread", "Done · middle right", "Eggs", "Done · bottom right"].map(button), [11, 12, 13, 14, 15, 16, 17])
            let bread = follow(4, in: rows)
            let later = window(["Playing 1:06"].map(button) + rows.controls.dropFirst(), [11, 12, 13, 14, 15, 16, 17])
            precondition(bread.now(in: later, after: rows.elements[2])?.index == 4, "Left a row that is where it was")
            // The row of the milk is gone. The list gave its elements to the rows that are left, or drew them anew.
            for elements: [pid_t] in [[11, 12, 13, 14, 15], [21, 22, 23, 24, 25]] {
                let left = window(["Playing 1:05", "Bread", "Done · top right", "Eggs", "Done · middle right"].map(button), elements)
                precondition(bread.now(in: left, after: rows.elements[2]) == nil, "Took the row below for the one it meant")
            }
            // A button pressed again may count on beside others of its name. Text read off a picture is only itself.
            let guests = window(["Adults, add one · top right", "Children, add one"].map(button), [11, 12])
            let counted = window(["Adults, add one · top right", "Children, add one", "3 adults"].map(button), [11, 12, 13])
            precondition(follow(0, in: guests).now(in: counted, after: guests.elements[0])?.index == 0, "Left a button that is pressed again")
            let text = { (label: String) in AppControl(role: "VisibleText", label: label, actions: ["click"], state: nil) }
            let read = window(["Next month", "Next week"].map(text), [1, 1]), gone = window([text("Next month")], [1])
            precondition(follow(1, in: read).now(in: read, after: read.elements[0])?.index == 1 && follow(1, in: read).now(in: gone, after: read.elements[0]) == nil,
                         "Clicked other text that starts with the same word")
            // The field for the name of a new folder goes by the name it holds, and the Return that keeps it comes after the name.
            let named = { (label: String) in AppControl(role: "AXTextField", label: label, actions: ["returnKey"], state: nil) }
            let before = window([named("untitled folder")], [11]), after = window([named("Harbour")], [11]), other = window([named("Harbour")], [12])
            precondition(follow(0, in: before).now(in: after, after: before.elements[0])?.index == 0, "Left the field it has just typed into")
            precondition(follow(0, in: before).now(in: other, after: before.elements[0]) == nil, "Went on in another field")
        }
        do {
            // An action that typed a text of its own types it again. One without types the value of its task.
            let field = AppControl(role: "AXTextField", label: "To", actions: ["set"], state: nil)
            let bare = RouteAction(kind: "set", role: field.role, label: field.label, state: nil)
            precondition(bare.resolve([field], value: nil) == nil && bare.resolve([field], value: "Tom")?.value == "Tom")
            var first = bare, second = bare
            first.value = "Dana"
            second.value = "Lunch on Friday"
            precondition(first.resolve([field], value: "Tom")?.value == "Dana")
            // One text that the goal holds is the value of the task. Several texts stay with the actions that typed
            // them. A route that was only a beginning says so no longer once the work has run to its end.
            var task = Step(kind: "operate", target: "com.test", control: nil, value: nil, ifMissing: nil, goal: "Write to Dana about lunch")
            task.partial = true
            let single = desktop.learn(task, route: [first], inputs: ["Dana"])
            precondition(single.value == "Dana" && single.route == [bare] && single.partial == nil)
            let several = desktop.learn(task, route: [first, second], inputs: ["Dana", "Lunch on Friday"])
            precondition(several.value == nil && several.route == [first, second] && several.partial == nil)
            let again = Step(kind: "operate", target: "com.test", control: nil, value: "Dana", ifMissing: nil, goal: task.goal)
            precondition(desktop.learn(again, route: [bare, second], inputs: ["Dana", "Lunch on Friday"]).route == [first, second])
            precondition(desktop.learn(task, route: [], inputs: []).route == nil)
            // A place read off a picture stays in the way that is learned: the helper keeps what comes before it.
            let seen = RouteAction(kind: "click", role: "Sight", label: "the round button", state: nil)
            precondition(desktop.learn(task, route: [first, seen], inputs: ["Dana", "the round button"]).route == [first, seen])
            // A task that came with the beginning of a way stays as it came once that beginning was gone in full,
            // whatever followed it. When the window led another way, the task takes the new one.
            var known = task
            known.route = [first]
            precondition(desktop.learn(known, route: [first, second], inputs: ["Dana", "Lunch on Friday"]) == known)
            let other = desktop.learn(known, route: [second], inputs: ["Lunch on Friday"])
            precondition(other.route == [second] && other.partial == nil)
            // A whole way stays when nothing followed it, and gives way to the longer one when more was needed.
            var whole = known
            whole.partial = nil
            precondition(desktop.learn(whole, route: [first], inputs: ["Dana"]) == whole)
            precondition(desktop.learn(whole, route: [first, second], inputs: ["Dana", "Lunch on Friday"]).route == [first, second])
            // A control named after words of the request is the one control of its role whose name holds them.
            let entry = AppControl(role: "AXGroup", label: "Sat, 26 Dec → Team Lunch", actions: ["showMenu"], state: nil)
            let another = AppControl(role: "AXGroup", label: "Sun, 27 Dec → Review", actions: ["showMenu"], state: nil)
            var byName = RouteAction(kind: "showMenu", role: "AXGroup", label: "team lunch", state: nil)
            precondition(byName.resolve([another, entry], value: nil) == nil)
            byName.named = true
            precondition(byName.resolve([another, entry], value: nil)?.index == 1)
            precondition(byName.resolve([entry, entry], value: nil) == nil && byName.resolve([another], value: nil) == nil)
            // The words are whole words of the name: "lunch" is not in "Lunchtime walk".
            var byWord = RouteAction(kind: "showMenu", role: "AXGroup", label: "lunch", state: nil)
            byWord.named = true
            let walk = AppControl(role: "AXGroup", label: "Mon, 28 Dec → Lunchtime walk", actions: ["showMenu"], state: nil)
            precondition(byWord.resolve([walk], value: nil) == nil && byWord.resolve([walk, entry], value: nil)?.index == 1)
            precondition(RouteAction.holds("All Files", words: "all files") && !RouteAction.holds("All Files", words: "Al") && !RouteAction.holds("Notes", words: ""))
            // The way through a web page is kept with its website, and a task that found no way keeps none.
            let paged = desktop.learn(task, route: [first, byName], inputs: ["Dana"], site: "mail.example")
            precondition(paged.site == "mail.example" && paged.route?.last?.named == true)
            precondition(desktop.learn(paged, route: [], inputs: []).site == nil)
            precondition(paged.moved(to: "com.other").site == "mail.example")
        }
        // A field holds the text it was given also when its editor ends the text with a line break of its own.
        precondition(Desktop.added("It’s ready.\n", to: "First line\n", now: "First line\nIt's ready.\n"))
        precondition(!Desktop.added("Bring water and lunch.", to: "Trip.", now: "Trip. Bring water"))
        precondition(!Desktop.added("Bring water", to: "Bring water", now: "Bring water"))
        precondition(!Desktop.added("Friday", to: "Saturday", now: "Friday"))
        // A mail app puts its signature below the text, and a new email that holds the signature alone has no text yet.
        precondition(Desktop.added("Two boats", to: "", now: "Two boats\n\nDana Shore\nHarbour office") && !Desktop.added("Two boats", to: "", now: "Dana Shore\nHarbour office"))
        // The part of an email that Bob wrote, in one piece or in several and whatever the app made of its quotes. The person may have written before it and
        // below it. With anything else in it, it is theirs.
        func own(_ text: String, _ pieces: [String]) -> String? {
            Desktop.part(of: text, written: pieces).map { (text as NSString).substring(with: NSRange(location: $0.location, length: $0.length)) }
        }
        precondition(own("🚣 Hi Dana,\nit’s two boats 🚣.\nAt ten.\n\nTom Shore", ["It's Two boats 🚣.\n\nAt ten."]) == "it’s two boats 🚣.\nAt ten.")
        precondition(own("Two boats.\n\nSee you.\nBring rope.", ["Two boats.", "See you."]) == "Two boats.\n\nSee you.")
        precondition(own("Two boats and a raft.\nSee you.", ["Two boats.", "See you."]) == nil && own("Two boats.\nOr three?\nSee you.", ["Two boats.", "See you."]) == nil
                     && own("Two boats.", []) == nil && own("", ["Two boats."]) == nil, "Bob took the person's own text for his")
        // What means something in an address, and a line break, arrive in the email as they are.
        let address = Desktop.mailAddress("Crew & boats + list?", "Two boats:\nhttps://boats.example/a?b=1&c=2+3#top", to: ["dana+crew@boats.example", "tom@boats.example"])!.absoluteString
        precondition(address.hasPrefix("mailto:dana+crew@boats.example,tom@boats.example?subject=Crew%20%26%20boats%20%2B%20list") && address.contains("&body=Two%20boats:%0D%0Ahttps://boats.example/a")
                     && address.contains("b%3D1%26c%3D2%2B3%23top"), "The address of an email: \(address)")
        precondition(Desktop.holds("One\nTwo\n", "One\nTwo") && Desktop.holds(" One", "One") && !Desktop.holds("One Two", "One") && !Desktop.holds(nil, "One"))
        // Bob holds whole entries only, counted the way the helper counts them.
        let carried = Desktop.held(["a", String(repeating: "😀", count: 2998), "bcd"], separator: "\n")
        precondition(carried.count == 2 && carried.text.utf16.count == 5998)
        precondition(Desktop.held([String(repeating: "x", count: 6001)], separator: "\n").count == 0)
        // What Bob took from one place goes on as it is. Two places say which text is whose, and both fit.
        precondition(Desktop.together([.init(place: "Mail", text: "Tour at ten")]) == "Tour at ten" && Desktop.together([]).isEmpty)
        precondition(Desktop.together([.init(place: "lamps.example.com", text: "Lamp\n$20"), .init(place: "barn.example.com", text: "Lamp\n$25")])
                     == "From lamps.example.com:\nLamp\n$20\n\nFrom barn.example.com:\nLamp\n$25")
        let crowded = (1...5).map { shop in Desktop.Taken(place: "shop\(shop).example.com", text: (1...400).map { "Lamp \($0) of \(shop)" }.joined(separator: "\n")) }
        precondition(Desktop.together(crowded).utf16.count <= 12_000 && Desktop.together(crowded).contains("From shop5.example.com:\nLamp 1 of 5\n"))
        // The text of a page: each long line once, each price every time, no picture marks and nothing secret.
        var text = PageExcerpt(textOnly: true)
        text.take("\u{FFFC}Red Kettle for Gas and Induction\n $20 \nRed Kettle for Gas and Induction\n4.5\u{FFFC}\u{FFFC}Blue Kettle\n$20\nYour password is mild\n")
        precondition(text.lines == ["Red Kettle for Gas and Induction", "$20", "4.5", "Blue Kettle", "$20"] && text.links.isEmpty && !text.full)
        text.take((1...900).map { "Kettle number \($0)" }.joined(separator: "\n"))
        precondition(text.full && text.lines.count < 900, "Bob took more of a page than he can hold")
        // A press that leads to another page first changes buttons of the browser alone.
        var leaving = AppWindow(window: AXUIElementCreateApplication(1))
        let lamp = AppControl(role: "AXLink", label: "Reading Lamp", actions: ["press"], state: nil)
        (leaving.own, leaving.whole, leaving.page) = (2, [lamp], URL(string: "https://lamps.example.com/"))
        leaving.controls = [.init(role: "AXButton", label: "Reload this page", actions: ["press"], state: nil), .init(role: "AXRadioButton", label: "Lamps", actions: ["press"], state: "selected"), lamp]
        var now = leaving
        precondition(!leaving.isLeft(in: now) && !leaving.blank)
        now.controls[0] = .init(role: "AXButton", label: "Stop loading this page", actions: ["press"], state: nil)
        precondition(leaving.isLeft(in: now), "Bob took the page before for what a press led to")
        precondition(!now.isLeft(in: leaving), "Bob waited on for a page that had only finished loading")
        var renamed = leaving, playing = now, arrived = now, stepped = leaving, doubled = leaving
        // The page shows a button of the same name now, so the browser's own goes by its place as well.
        doubled.controls[0] = .init(role: "AXButton", label: "Reload this page · top left", actions: ["press"], state: nil)
        renamed.controls[1] = .init(role: "AXRadioButton", label: "Lamps (1)", actions: ["press"], state: "selected")
        playing.controls.insert(.init(role: "AXButton", label: "Mute This Tab", actions: ["press"], state: nil), at: 1)
        playing.own = 3
        arrived.page = URL(string: "https://lamps.example.com/reading")
        stepped.controls[0] = .init(role: "AXButton", label: "Reload this page", actions: ["press"], state: "disabled")
        precondition(![renamed, playing, arrived, stepped, doubled].contains { leaving.isLeft(in: $0) }, "Bob would wait for a page that is not on its way")
        now.controls[2] = .init(role: "AXLink", label: "Desk Lamp", actions: ["press"], state: nil)
        precondition(leaving.isLeft(in: now), "Bob took a page that changed while the next one loads for that one")
        (arrived.whole, arrived.area) = ([], arrived.window)
        precondition(arrived.blank)
        // A link that opens a tab of its own: the tab is there first, and then its page.
        var tab = leaving
        (tab.whole, tab.page) = ([], URL(string: "about:blank"))
        precondition(leaving.opensTab(in: tab) && !leaving.opensTab(in: leaving) && !leaving.opensTab(in: arrived) && !tab.opensTab(in: tab), "Bob took an empty tab for the page a press led to")
        arrived.page = URL(string: "https://lamps.example.com/catalogue.PDF")
        precondition(!arrived.blank, "Bob waited for the text of a PDF")
        let visual = VisualLabel(text: "Find", frame: CGRect(x: 50, y: 70, width: 40, height: 20))
        precondition(visual.matches([visual]))
        precondition(!visual.matches([visual, visual]))
        precondition(!visual.matches([.init(text: "Find", frame: visual.frame.offsetBy(dx: 40, dy: 0))]))
        precondition(VisualLabel.project(CGRect(x: 0.25, y: 0.5, width: 0.5, height: 0.25),
                                         into: CGRect(x: -200, y: 100, width: 400, height: 200)) == CGRect(x: -100, y: 150, width: 200, height: 50))
        let ringed = Step(kind: "click", target: "com.test", control: "Sight · the pencil", value: nil, ifMissing: nil)
        precondition(ringed.asksFirst && !ringed.canRememberApproval
                     && ringed.approvalQuestion == "Press the place ringed on the screen in com.test? It should be “the pencil”.", ringed.approvalQuestion)
        testSight()
        precondition(AppControl.sensitive(["Password", "Sign in"]))
        // The entry of a list goes by what stands before such a word, and before the part a code can stand in.
        precondition(AppControl.open("Garden Shop, Receipt for two lamps, 12/12/2026, Folder: Inbox, Paid with credit card 4242") == "Garden Shop, Receipt for two lamps, 12/12/2026")
        precondition(AppControl.open("Garden Club, Use 123456, your verification code") == "Garden Club")
        precondition(AppControl.open("Your password is hunter2") == nil && AppControl.open("Garden Club, Your verification code is 123456") == nil)
        precondition(AppControl.open("Dana, Invoice 104, 14/12/2026") == "Dana, Invoice 104, 14/12/2026")
        precondition(AppControl.sensitive(["API_KEY"]))
        precondition(!AppControl.sensitive(["Search", "Find"]))
        precondition(AppControl.commands["shell"] == nil)
        await testBridge()
        let received = await MasterHotKeys().testEventDelivery()
        precondition(received, "The application must receive its registered shortcut event")
        print("Bob Master native checks passed")
    }

    // What Bob makes of a picture of a window before Jev sees it, on pictures drawn here.
    private static func testSight() {
        func picture(_ width: Int, _ height: Int, red: CGRect...) -> CGImage {
            let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            context.setFillColor(gray: 1, alpha: 1)
            context.fill(CGRect(x: 0, y: 0, width: width, height: height))
            context.setFillColor(red: 1, green: 0, blue: 0, alpha: 1)
            // Core Graphics draws from the bottom left. A place in a picture is measured from the top left.
            for red in red { context.fill(CGRect(x: red.minX, y: CGFloat(height) - red.maxY, width: red.width, height: red.height)) }
            return context.makeImage()!
        }
        // A window of 1500 by 800 points at two pixels a point. A control of 20 points near its top right corner lights up.
        let size = CGSize(width: 1500, height: 800)
        let plain = picture(3000, 1600), lit = picture(3000, 1600, red: CGRect(x: 2800, y: 60, width: 40, height: 40))
        let whole = Sight.whole(lit)
        precondition(whole.width == 1568 && whole.height == 836, "The whole window is not the size Jev takes: \(whole.width) by \(whole.height)")
        precondition(Sight.png(whole)?.starts(with: [0x89, 0x50, 0x4E, 0x47]) == true, "The picture is not a PNG")
        let cut = Sight.cut(around: Sight.Box(left: 2800.0 / 3000, top: 60.0 / 1600, right: 2840.0 / 3000, bottom: 100.0 / 1600), in: size)
        precondition(abs(cut.left - 0.68) < 1e-9 && cut.top == 0 && abs(cut.right - 1) < 1e-9 && cut.bottom == 0.375, "The close-up left the window: \(cut)")
        let near = Sight.closeUp(lit, cut)
        precondition(near.width == 960 && near.height == 600, "The close-up is \(near.width) by \(near.height)")
        // The control is in the close-up of its own corner and in no close-up of another.
        precondition(Sight.difference(Sight.closeUp(plain, cut), near) == 1600.0 / 576_000)
        let far = Sight.cut(around: Sight.Box(left: 0, top: 0.875, right: 0.125, bottom: 1), in: size)
        precondition(far == Sight.Box(left: 0, top: 0.625, right: 0.32, bottom: 1) && Sight.difference(Sight.closeUp(plain, far), Sight.closeUp(lit, far)) == 0)
        // The control lighting up is a change near the place Bob pressed. A blinking text cursor is none, wherever it is.
        precondition(Sight.changed(plain, lit, near: cut) && !Sight.changed(plain, plain, near: cut))
        let cursor = picture(3000, 1600, red: CGRect(x: 100, y: 1400, width: 4, height: 40))
        precondition(!Sight.changed(plain, cursor, near: far) && !Sight.changed(plain, cursor, near: cut), "A text cursor counted as a change")
        // A page that loads shows a bar across its top while the text cursor blinks further down. A digit there is something else.
        let bar = CGRect(x: 0, y: 200, width: 900, height: 5)
        precondition(!Sight.altered(plain, picture(3000, 1600, red: bar, CGRect(x: 700, y: 400, width: 4, height: 40))), "Two lines counted as something else")
        precondition(Sight.altered(plain, picture(3000, 1600, red: bar, CGRect(x: 700, y: 400, width: 9, height: 14))), "A digit did not count")
        // Something large appearing far from the place is a change too.
        precondition(Sight.changed(plain, picture(3000, 1600, red: CGRect(x: 0, y: 0, width: 400, height: 300)), near: cut))
        precondition(Sight.changed(plain, picture(2000, 1600), near: cut), "A window that changed its size did not count as changed")
        // A capture with fewer pixels a point is enlarged, so Jev sees the place at the same size.
        let coarse = Sight.closeUp(picture(1500, 800), cut)
        precondition(coarse.width == 960 && coarse.height == 600, "The close-up is \(coarse.width) by \(coarse.height)")
        // A place in the picture maps back to the screen through the window's frame.
        precondition(Sight.Box(left: 0.75, top: 0.125, right: 0.875, bottom: 0.25).rect(in: CGRect(x: 100, y: 50, width: 800, height: 400))
                     == CGRect(x: 700, y: 100, width: 100, height: 50))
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
            input=$(cat)
            # A worker sent away before any request leaves a mark.
            [ -n "$input" ] || : > "$0.left"
            printf '%s\n' 'harness diagnostics' 'BOB_MASTER {"reply":"diagnostic"}'
            printf 'BOB_MASTER %s %s\n' "$2" '{"progress":"Planning…"}' "$2" "{\"reply\":\"Ready ${4:-cold}\"}"
            """#
            try fixture.write(to: script, atomically: true, encoding: .utf8)
            let bridge = MasterBridge(node: "/bin/sh", script: script.path, dataDirectory: directory.path)
            try bridge.prepare()
            try await Task.sleep(for: .milliseconds(150))
            // Only the rules answer a probe. The worker that has loaded the model code stays for the request that follows.
            let probe = try await bridge.request(.init(op: "plan", text: "Open a browser", probe: true))
            precondition(probe.reply == "Ready cold", "A probe took the worker that holds the model code")
            var progress: [String] = []
            let reply = try await bridge.request(.init(op: "plan", text: "Open a browser"), onProgress: { progress.append($0) })
            precondition(reply.reply == "Ready --warm" && progress == ["Planning…"])
            // Workers nobody asked in time leave, and the next request starts its own.
            let brief = MasterBridge(node: "/bin/sh", script: script.path, dataDirectory: directory.path, idleLimit: .milliseconds(100))
            try brief.prepare()
            for _ in 0..<500 where !FileManager.default.fileExists(atPath: script.path + ".left") {
                try await Task.sleep(for: .milliseconds(20))
            }
            let late = try await brief.request(.init(op: "plan", text: "Open a browser"))
            precondition(late.reply == "Ready cold", "A worker stayed past its time")
            // While one window decision is in flight, the bridge prepares the next worker.
            // A config read stays on the rules worker and must never steal the warm model worker.
            _ = try await bridge.request(.init(op: "interact"))
            let config = try await bridge.request(.init(op: "config"))
            precondition(config.reply == "Ready cold", "Config stole the warm model worker")
            let next = try await bridge.request(.init(op: "interact"))
            precondition(next.reply == "Ready --warm", "The next window decision would wait for a cold worker")
            bridge.discardPrepared()
            try "cat >/dev/null; sleep 12 & wait".write(to: script, atomically: true, encoding: .utf8)
            let started = ContinuousClock.now
            do {
                _ = try await bridge.request(.init(op: "config"))
                preconditionFailure("Expected the companion watchdog to end a stalled request")
            } catch {
                precondition(error.localizedDescription.contains("stopped waiting"))
                precondition(started.duration(to: .now) < .seconds(12))
            }
        } catch { preconditionFailure("Companion stream check failed: \(error.localizedDescription)") }
    }

    @MainActor private static func start(_ arguments: [String]) {
        // Joint Bob opens Bob Master again after an update. The window then shows only if the older copy showed it.
        let quiet = arguments.last == "--quiet"
        let args = quiet ? Array(arguments.dropLast()) : arguments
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
        let delegate = MasterApp(model: MasterModel(bridge: bridge, bobURL: bobURL), bridge: bridge, bridgeVersion: version, quiet: quiet)
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}

// Stands in for the microphone in --voice-test: a recording at its own pace, then silence.
final class RecordedVoice: VoiceSource {
    let needsPermission = false
    private let queue = DispatchQueue(label: "com.joint-bob.master.recorded-voice")
    private let url: URL
    private var session = 0

    init(_ url: URL) { self.url = url }

    func start(feed: VoiceFeed, cancelEcho: Bool, sample: @escaping (Float, Double) -> Void, failed: @escaping (String) -> Void) {
        queue.async {
            self.session += 1
            let session = self.session
            guard let file = try? AVAudioFile(forReading: self.url) else { failed("Missing recording."); return }
            let format = file.processingFormat
            let input = VoiceInput(format: format), meter = VoiceMeter()
            let frames = AVAudioFrameCount(format.sampleRate / 50)
            let began = DispatchTime.now()
            var chunks = 0
            func deliver() {
                guard session == self.session else { return }
                let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames)!
                if file.framePosition < file.length { try! file.read(into: buffer, frameCount: frames) }
                for channel in 0..<Int(format.channelCount) {
                    memset(buffer.floatChannelData![channel] + Int(buffer.frameLength), 0, Int(frames - buffer.frameLength) * MemoryLayout<Float>.size)
                }
                buffer.frameLength = frames
                let speech = input.speechBuffer(buffer)
                feed.append(speech)
                if let reading = meter.read(speech) { sample(reading.level, reading.seconds) }
                chunks += 1
                self.queue.asyncAfter(deadline: began + .milliseconds(chunks * 20), execute: deliver)
            }
            deliver()
        }
    }

    func stop() { queue.async { self.session += 1 } }
}
