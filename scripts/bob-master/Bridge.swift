import AppKit
import Carbon

struct MasterConfig: Decodable {
    struct Shortcuts: Decodable { let show, mute, kill: String }
    let planner, plannerKey, verifier: String?
    let voice, language: String
    let shortcuts: Shortcuts
    let allowAllApps: Bool
    let allowedApps: [String]
    func permits(_ id: String) -> Bool { allowAllApps || allowedApps.contains(id) }
    let speak, readInbox: Bool
    // Jev decides the standard Mac actions, so a request can be read ahead of the pause.
    let jev: Bool?
    // The person lets Jev look at a picture of the window Bob works in.
    let sight: Bool?
    // The planner reads a picture of the window with each decision.
    let pictures: Bool?
    // The apps that have built-in flows, by identifier. The Mac says which of them it has.
    let flowApps: [String]?
}

struct MasterResponse: Decodable {
    let linkIndices: [Int]?
    let decision: AppDecision?
    let progress: String?
    let reply: String?
    let earlyStep: Step?
    let steps: [Step]?
    let error: String?
    let config: MasterConfig?
    // The rules that read the request, in order. The last one answered it.
    let route: [String]?
    // Where Jev sees a control in a picture of the window.
    let place: Sight.Place?
    // The whole request, when the words carry on the one before them: that request and the words said after it.
    var request: String? = nil
    var destination: Step? = nil
    var continuing: Bool? = nil
    var reuseLinks: Bool? = nil
    var editor: Step? = nil
    // The built-in flow the steps are, by name, and the work in the app's own window that stands in for it when the
    // app lacks what the flow uses.
    var flow: String? = nil
    var fallback: Step? = nil
    // After a turn is saved: the flow Bob learned from it, by what it does, or why Bob kept none.
    var learned: String? = nil
    var notLearned: String? = nil
    var memory: String? = nil
}

// One thing that happened to a request, for the flow view in Joint Bob.
struct FlowEvent: Encodable {
    // Milliseconds from the moment the request was sent. Hearing it comes first, below zero.
    let at: Int
    let kind, text: String
    let detail: String?
    let ms: Int?
    let failed: Bool?
}

// What happens to each request. Words heard before a request is sent lead up to it.
struct FlowLog {
    private struct Entry {
        let start: Date
        let kind, text: String
        let detail: String?
        let ms: Int?
        let failed: Bool
    }
    // Speech Bob did not act on, timed from the first thing it missed.
    struct Missed {
        let start: Date
        let durationMs: Int
        let events: [FlowEvent]
    }
    private var waiting: [Entry] = []
    private var turns: [UUID: [Entry]] = [:]
    // The request in progress owns what happens now.
    private var current: UUID?
    // When the words that may become the next request began.
    private var spoke: Date?

    // An event that took time starts at "since" and ends now, or at "until" when it was over before it was noted.
    // A request that was stopped no longer owns what happens now, so it names itself.
    mutating func note(_ kind: String, _ text: String, detail: String? = nil, since start: Date? = nil, until end: Date? = nil,
                       failed: Bool = false, turn: UUID? = nil) {
        let now = end ?? Date()
        let entry = Entry(start: start ?? now, kind: kind, text: String(text.prefix(500)), detail: detail.map { String($0.prefix(2_000)) },
                          ms: start.map { max(0, Int(now.timeIntervalSince($0) * 1000)) }, failed: failed)
        // A stored turn holds 200 events.
        if let id = turn ?? current {
            if turns[id, default: []].count < 200 { turns[id, default: []].append(entry) }
        } else {
            waiting.append(entry)
            if waiting.count > 150 { waiting.removeFirst() }
        }
    }

    // The first words after a silence.
    mutating func firstWords(_ phrase: String) {
        spoke = Date()
        note("heard", "First words", detail: phrase)
    }

    // A request takes what led up to it, from ten seconds before its first words. Sounds from long before have
    // nothing to do with it: they come back on their own when Bob missed something among them.
    mutating func begin(_ id: UUID) -> Missed? {
        let from = (spoke ?? Date()).addingTimeInterval(-10)
        let older = waiting.filter { $0.start < from }
        turns[id] = waiting.filter { $0.start >= from }
        waiting = []
        current = id
        spoke = nil
        return Self.missed(older)
    }

    // An interrupted request stops collecting. What follows leads up to the next one.
    mutating func release() { current = nil }

    mutating func end(_ id: UUID, origin: Date) -> [FlowEvent] {
        if current == id { current = nil }
        return Self.events(turns.removeValue(forKey: id) ?? [], origin: origin)
    }

    // What was heard since the last request, when the call ends.
    mutating func rest() -> Missed? {
        defer { waiting = [] }
        return Self.missed(waiting)
    }

    private static func missed(_ entries: [Entry]) -> Missed? {
        guard let first = entries.filter(\.failed).map(\.start).min() else { return nil }
        let events = events(entries, origin: first)
        return Missed(start: first, durationMs: events.last!.at, events: events)
    }

    private static func events(_ entries: [Entry], origin: Date) -> [FlowEvent] {
        entries.sorted { $0.start < $1.start }.map {
            let at = Int($0.start.timeIntervalSince(origin) * 1000)
            return FlowEvent(at: min(max(at, -3_600_000), 3_600_000), kind: $0.kind, text: $0.text, detail: $0.detail,
                             ms: $0.ms, failed: $0.failed ? true : nil)
        }
    }
}

struct MasterTurn: Encodable {
    let sessionId: UUID
    let request: String
    var planner: String
    let id = UUID()
    var startedAt = Date.now.ISO8601Format(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    var durationMs = 0
    var result = ""
    var status = "interrupted"
    var error: String?
    var actions: [String] = []
    var trace: [FlowEvent] = []
}

struct MasterRequest: Encodable {
    struct Message: Encodable { let role, text: String }
    let op: String
    var text: String? = nil
    var history: [Message]? = nil
    var steps: [Step]? = nil
    var apps: [DesktopApp]? = nil
    var interaction: Interaction? = nil
    var lastApp: String? = nil
    var lastBrowser: Step? = nil
    struct Unfinished: Encodable { let request, app: String }
    var unfinished: Unfinished? = nil
    var heldLinks: Bool? = nil
    var page: [String]? = nil
    var plannerKey: String? = nil
    var linkTitles: [String]? = nil
    var limit: Int? = nil
    var turn: MasterTurn? = nil
    // Only the built-in rules answer, at once. Asked while the person may still be speaking.
    var probe: Bool? = nil
    // The commands in the menus of the app in front, for a request that names one.
    var menu: [String]? = nil
    // The app in front by name, the installed apps the request names, and the apps that come with macOS.
    var front: String? = nil
    var named: [String]? = nil
    var systemApps: [SystemApp]? = nil
    // The apps that are open and that Bob can work inside, for the planning model.
    var open: [DesktopApp]? = nil
    // The browser a web page of this request is in, by its identifier.
    var browser: String? = nil
    // The apps of the built-in flows that this Mac has.
    var have: [DesktopApp.Known]? = nil
    // The website of the page in front in that browser, by its host. Nothing else of the address is passed on.
    var site: String? = nil
    // That page is Joint Bob's own. Its built-in flows then count as in front.
    var bobPage: Bool? = nil
    // A probe that can wait a moment for Jev. Only a whole plan counts, and nothing starts early.
    var ahead: Bool? = nil
    // Asked in the middle of a sentence: the words that follow `text`. Its plan counts only once Jev is sure the
    // person has gone on to a further instruction.
    var rest: String? = nil
    // A picture of the window Bob works in, a PNG in base64, for Jev to find the control `wanted` describes in it.
    // A close-up comes with the first look.
    var wanted: String? = nil
    var image: String? = nil
    var first: Sight.FirstLook? = nil
}

struct MasterError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

@MainActor final class MasterBridge {
    let node, script, dataDirectory: String

    private struct Worker {
        let process: Process
        let input: Pipe
        let output: Pipe
        let prefix: String
    }
    private var rulesWorker: Worker?
    private var modelWorker: Worker?
    private let idleLimit: Duration
    private var idle: Task<Void, Never>?

    init(node: String, script: String, dataDirectory: String, idleLimit: Duration = .seconds(120)) {
        self.node = node
        self.script = script
        self.dataDirectory = dataDirectory
        self.idleLimit = idleLimit
    }

    // Start loading the CLI on partial speech. No request or action is sent until the pause. One worker answers from
    // the built-in rules, which come first. The other takes the request the rules leave open, and loads the model code
    // while it waits, which takes half a second.
    func prepare() throws {
        if rulesWorker == nil { rulesWorker = try start() }
        if modelWorker == nil { modelWorker = try start(warm: true) }
        // Workers nobody asked in time leave, so the model code does not stay in memory.
        idle?.cancel()
        idle = Task { [weak self, idleLimit] in
            do { try await Task.sleep(for: idleLimit) } catch { return }
            self?.discardPrepared()
        }
    }

    func discardPrepared() {
        for worker in [rulesWorker, modelWorker] { worker?.input.fileHandleForWriting.closeFile() }
        rulesWorker = nil
        modelWorker = nil
    }

    private func start(warm: Bool = false) throws -> Worker {
        let process = Process(), input = Pipe(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: node)
        let streamId = UUID().uuidString.lowercased()
        let prefix = "BOB_MASTER \(streamId) "
        process.arguments = [script, "--stream", streamId, "--steps"] + (warm ? ["--warm"] : [])
        var environment = ProcessInfo.processInfo.environment
        environment["JOINT_BOB_DATA_DIR"] = dataDirectory
        environment["PATH"] = (environment["PATH"] ?? "/usr/bin:/bin") + ":/opt/homebrew/bin:/usr/local/bin"
        process.environment = environment
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        return Worker(process: process, input: input, output: output, prefix: prefix)
    }

    func request(_ value: MasterRequest,
                 onStep: (@MainActor (Step, MasterConfig) async throws -> Void)? = nil,
                 onProgress: (String) -> Void = { _ in }) async throws -> MasterResponse {
        try Task.checkCancellation()
        // Only the rules answer a plain probe. The worker that holds the model code stays for the request that follows.
        let rulesOnly = value.probe == true && value.ahead != true
        var ready: Worker?
        if rulesOnly { (ready, rulesWorker) = (rulesWorker, nil) }
        else if ["plan", "interact", "config", "locate"].contains(value.op) { (ready, modelWorker) = (modelWorker, nil) }
        let worker = try ready.flatMap { $0.process.isRunning ? $0 : nil } ?? start()
        // Open the next connection while this decision is in flight. The next window is read only after the action.
        if value.probe == true || value.op == "locate" || value.op == "interact" { try prepare() }
        let process = worker.process, input = worker.input, output = worker.output, prefix = worker.prefix
        let encoded = try JSONEncoder().encode(value)
        return try await withTaskCancellationHandler {
            let stream = AsyncThrowingStream<Data, Error>.makeStream()
            let reader = output.fileHandleForReading
            reader.readabilityHandler = { handle in
                let chunk = handle.availableData
                if chunk.isEmpty { stream.continuation.finish() }
                else { stream.continuation.yield(chunk) }
            }
            let deadline = Task {
                // Saving a turn may ask the planning model what Bob learned from it.
                do { try await Task.sleep(for: .seconds(value.op == "plan" ? 14 : ["interact", "readPage", "selectLinks", "locate", "record"].contains(value.op) ? 30 : 8)) }
                catch { return }
                stream.continuation.finish(throwing: MasterError("Bob Master stopped waiting for Joint Bob. Try again."))
                await Self.stop(process)
            }
            defer {
                deadline.cancel()
                reader.readabilityHandler = nil
                try? reader.close()
            }
            do {
                try input.fileHandleForWriting.write(contentsOf: encoded)
                try input.fileHandleForWriting.close()
            } catch {
                await Self.stop(process)
                throw MasterError("Couldn't send the request to Joint Bob. Reopen Bob Master from Settings.")
            }
            var pending = Data()
            for try await chunk in stream.stream {
                try Task.checkCancellation()
                pending.append(chunk)
                while let newline = pending.firstIndex(of: 10) {
                    let line = String(decoding: pending[..<newline], as: UTF8.self)
                    pending.removeSubrange(...newline)
                    guard line.hasPrefix(prefix) else { continue }
                    let frame = Data(line.dropFirst(prefix.count).utf8)
                    let response: MasterResponse
                    do { response = try JSONDecoder().decode(MasterResponse.self, from: frame) }
                    catch { throw MasterError("Joint Bob sent a reply this companion couldn't read. Reopen Bob Master from Settings.") }
                    if let error = response.error { throw MasterError(error) }
                    if let progress = response.progress { onProgress(progress); continue }
                    if let step = response.earlyStep {
                        guard value.op == "plan", let config = response.config, let onStep, step.startsEarly else {
                            await Self.stop(process)
                            throw MasterError("Unexpected early action from Joint Bob.")
                        }
                        do {
                            try Task.checkCancellation()
                            try await onStep(step, config)
                        } catch {
                            await Self.stop(process)
                            throw error
                        }
                        continue
                    }
                    return response
                }
                if pending.count > 1_048_576 {
                    await Self.stop(process)
                    throw MasterError("The reply from Joint Bob exceeded the size limit.")
                }
            }
            try Task.checkCancellation()
            throw MasterError("Joint Bob didn't send a reply. Reopen Bob Master from Settings.")
        } onCancel: {
            Task { @MainActor in await Self.stop(process) }
        }
    }

    private static func stop(_ process: Process) async {
        guard process.isRunning else { return }
        process.terminate()
        // The CLI normally cancels its provider. Close a stuck local CLI after giving it time to stop.
        try? await Task.sleep(for: .seconds(1))
        if process.isRunning { Darwin.kill(process.processIdentifier, SIGKILL) }
    }
}

struct HotKeyChord {
    let key, modifiers: UInt32
    static func parse(_ text: String) -> HotKeyChord? {
        let parts = text.lowercased().split(separator: "+")
        let keys = [
            "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D,
            "e": kVK_ANSI_E, "f": kVK_ANSI_F, "g": kVK_ANSI_G, "h": kVK_ANSI_H,
            "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L,
            "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O, "p": kVK_ANSI_P,
            "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T,
            "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X,
            "y": kVK_ANSI_Y, "z": kVK_ANSI_Z, "0": kVK_ANSI_0, "1": kVK_ANSI_1,
            "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4, "5": kVK_ANSI_5,
            "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
            "space": kVK_Space, "escape": kVK_Escape
        ]
        guard let last = parts.last, let key = keys[String(last)] else { return nil }
        let modifiers: Int
        switch parts.dropLast().joined(separator: "+") {
        case "ctrl+option": modifiers = controlKey | optionKey
        case "ctrl+option+shift": modifiers = controlKey | optionKey | shiftKey
        case "ctrl+shift": modifiers = controlKey | shiftKey
        default: return nil
        }
        return HotKeyChord(key: UInt32(key), modifiers: UInt32(modifiers))
    }
}

@MainActor final class MasterHotKeys {
    private var refs: [EventHotKeyRef] = []
    private var handler: EventHandlerRef?
    private var names: [String] = []
    var onPress: ((UInt32) -> Void)?

    func configure(_ next: [String]) -> [String] {
        if next == names && refs.count == next.count { return [] }
        for ref in refs { UnregisterEventHotKey(ref) }
        refs.removeAll()
        names = next
        if handler == nil { install() }
        guard handler != nil else { return next }
        return next.enumerated().compactMap { index, text in
            guard let chord = HotKeyChord.parse(text) else { return text }
            let id = EventHotKeyID(signature: 0x4a424d53, id: UInt32(index + 1))
            var ref: EventHotKeyRef?
            guard RegisterEventHotKey(chord.key, chord.modifiers, id, GetApplicationEventTarget(), OptionBits(kEventHotKeyExclusive), &ref) == noErr,
                  let ref else { return text }
            refs.append(ref)
            return nil
        }
    }

    // Exercise the registered event handler without posting a global keystroke.
    func testEventDelivery() async -> Bool {
        install()
        guard handler != nil else { return false }
        var event: EventRef?
        guard CreateEvent(nil, OSType(kEventClassKeyboard), UInt32(kEventHotKeyPressed),
                          GetCurrentEventTime(), EventAttributes(kEventAttributeNone), &event) == noErr,
              let event else { return false }
        defer { ReleaseEvent(event) }
        var key = EventHotKeyID(signature: 0x4a424d53, id: 1)
        guard SetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                                MemoryLayout<EventHotKeyID>.size, &key) == noErr else { return false }
        return await withCheckedContinuation { continuation in
            onPress = { id in continuation.resume(returning: id == 1) }
            if SendEventToEventTarget(event, GetApplicationEventTarget()) != noErr {
                onPress = nil
                continuation.resume(returning: false)
            }
        }
    }

    private func install() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let context = Unmanaged.passUnretained(self).toOpaque()
        InstallEventHandler(GetApplicationEventTarget(), { _, event, data in
            guard let event, let data else { return OSStatus(eventNotHandledErr) }
            var key = EventHotKeyID()
            let status = GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                                           nil, MemoryLayout<EventHotKeyID>.size, nil, &key)
            guard status == noErr, key.signature == 0x4a424d53 else { return OSStatus(eventNotHandledErr) }
            let owner = Unmanaged<MasterHotKeys>.fromOpaque(data).takeUnretainedValue()
            let id = key.id
            DispatchQueue.main.async { owner.onPress?(id) }
            return noErr
        }, 1, &spec, context, &handler)
    }
}
