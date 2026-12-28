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
    // A part of the drawing the request asked for. The next ones follow.
    var part: DrawnPart? = nil
    let steps: [Step]?
    let error: String?
    let config: MasterConfig?
    // The rules that read the request, in order. The last one answered it.
    let route: [String]?
    // Where Jev sees a control in a picture of the window.
    let place: Sight.Place?
    // The whole request, when the words carry on the one before them: that request and the words said after it.
    var request: String? = nil
    // How many of the steps are complete while the person still speaks, in a request with words to write down.
    var ready: Int? = nil
    // The words have nothing to do with the work in progress: what they ask for, if anything, is done beside it.
    var aside: Bool? = nil
    // Words said during another request: how much they lean on it, from 0 to 1, and whether it stays wanted after them.
    var leans: Double? = nil
    var wanted: Bool? = nil
    var destination: Step? = nil
    var continuing: Bool? = nil
    var reuseLinks: Bool? = nil
    // The menu command that opens an empty editor for the text to write, whether that is an empty email, and whether it is
    // needed only where the editor in front holds a text already.
    var editor: Step? = nil
    var mail: Bool? = nil
    var overText: Bool? = nil
    // The built-in flow the steps are, by name, and the work in the app's own window that stands in for it when the
    // app lacks what the flow uses.
    var flow: String? = nil
    var fallback: Step? = nil
    // After a turn is saved: the flow Bob learned from it, by what it does, or why Bob kept none.
    var learned: String? = nil
    var notLearned: String? = nil
    // What Bob noted about how an app or a website works.
    var noted: String? = nil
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
    // `quick`: Bob has not begun to work in a window for it.
    struct Unfinished: Encodable { let request, app: String; var quick: Bool? = nil }
    var unfinished: Unfinished? = nil
    var heldLinks: Bool? = nil
    var page: [String]? = nil
    var plannerKey: String? = nil
    var linkTitles: [String]? = nil
    var limit: Int? = nil
    var turn: MasterTurn? = nil
    // What Bob did for that turn in each app and on each website, with what came of it.
    var work: [PlaceWork]? = nil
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
    // Bob goes by himself to a place in an app that he knows, see `Way`.
    var goes: Bool? = nil
    // What Bob has drawn on the screen, by the names of its parts, and whether the last command was about it.
    var drawn: [String]? = nil
    var drewLast: Bool? = nil
    // How the last command scrolled, when it did.
    var scrolled: Step? = nil
    // Where the words the person dictates go on: the field the last ones went into, and the end of its text. `ended`: the person has said all of them.
    struct Writing: Encodable { var field, text: String?, ended: Bool? }
    var writing: Writing? = nil
    // The first day of the week on this Mac, 1 for Sunday.
    var weekStart: Int? = nil
    // The page that came up from work in another app, such as a link in a message.
    var linked: URL? = nil
    // For a drawing: how high the screen is as a share of its width, and the parts it holds already.
    var ratio: Double? = nil
    var parts: [DrawnPart]? = nil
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
    // Work in a window goes on after such a failure: the planner hears it and may find another way.
    let recoverable: Bool
    init(_ message: String, recoverable: Bool = false) {
        self.message = message
        self.recoverable = recoverable
    }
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
    private final class Daemon: @unchecked Sendable {
        let process: Process
        let input: Pipe
        let output: Pipe
        let writeQueue = DispatchQueue(label: "com.joint-bob.master.bridge.write")
        private let lock = NSLock()
        private var buffer = Data()
        private var pending: [String: AsyncThrowingStream<Data, Error>.Continuation] = [:]
        private var closed = false
        var onExit: (() -> Void)?

        init(process: Process, input: Pipe, output: Pipe) {
            signal(SIGPIPE, SIG_IGN)
            self.process = process
            self.input = input
            self.output = output
            output.fileHandleForReading.readabilityHandler = { [weak self] handle in
                let chunk = handle.availableData
                guard let self else { return }
                if chunk.isEmpty {
                    handle.readabilityHandler = nil
                    self.failAll(MasterError("Joint Bob didn't send a reply. Reopen Bob Master from Settings."))
                    self.onExit?()
                    return
                }
                self.consume(chunk)
            }
        }

        func register(_ id: String, continuation: AsyncThrowingStream<Data, Error>.Continuation) -> Bool {
            lock.lock()
            defer { lock.unlock() }
            if closed { return false }
            pending[id] = continuation
            return true
        }

        func remove(_ id: String) {
            lock.lock()
            pending.removeValue(forKey: id)
            lock.unlock()
        }

        var hasPending: Bool {
            lock.lock()
            defer { lock.unlock() }
            return !pending.isEmpty
        }

        func send(_ data: Data) {
            writeQueue.async { [weak self, input] in
                do { try input.fileHandleForWriting.write(contentsOf: data) }
                catch {
                    guard let self else { return }
                    self.failAll(MasterError("Couldn't send the request to Joint Bob. Reopen Bob Master from Settings."))
                    self.onExit?()
                }
            }
        }

        private func consume(_ chunk: Data) {
            lock.lock()
            buffer.append(chunk)
            if buffer.count > 4_194_304 {
                buffer.removeAll()
                let continuations = Array(pending.values)
                pending.removeAll()
                closed = true
                lock.unlock()
                let error = MasterError("The reply from Joint Bob exceeded the size limit.")
                for continuation in continuations { continuation.finish(throwing: error) }
                onExit?()
                return
            }
            var frames: [(AsyncThrowingStream<Data, Error>.Continuation, Data)] = []
            while let newline = buffer.firstIndex(of: 10) {
                let lineData = Data(buffer[..<newline])
                buffer.removeSubrange(...newline)
                let line = String(decoding: lineData, as: UTF8.self)
                guard line.hasPrefix("BOB_MASTER ") else { continue }
                let rest = line.dropFirst(11)
                guard let space = rest.firstIndex(of: " ") else { continue }
                let id = String(rest[..<space])
                guard let continuation = pending[id] else { continue }
                frames.append((continuation, Data(rest[rest.index(after: space)...].utf8)))
            }
            lock.unlock()
            for (continuation, frame) in frames { continuation.yield(frame) }
        }

        func failAll(_ error: Error) {
            lock.lock()
            closed = true
            let continuations = Array(pending.values)
            pending.removeAll()
            lock.unlock()
            for continuation in continuations { continuation.finish(throwing: error) }
        }

        func stop() {
            output.fileHandleForReading.readabilityHandler = nil
            failAll(MasterError("Joint Bob closed. Reopen Bob Master from Settings."))
            writeQueue.async { [input] in
                try? input.fileHandleForWriting.close()
            }
            let process = process
            Task { @MainActor in await MasterBridge.stop(process) }
        }
    }

    private let persistent: Bool
    private var daemon: Daemon?
    private var rulesWorker: Worker?
    private var modelWorker: Worker?
    private let idleLimit: Duration
    private var idle: Task<Void, Never>?
    // The helper stays while the person uses Bob, so words after a long silence need not wait for it to start. After an
    // update, Joint Bob opens Bob Master again once the helper is gone.
    var inUse: () -> Bool = { false }

    init(node: String, script: String, dataDirectory: String, idleLimit: Duration = .seconds(120)) {
        self.node = node
        self.script = script
        self.dataDirectory = dataDirectory
        self.idleLimit = idleLimit
        self.persistent = !node.hasSuffix("/sh")
    }

    private func resetIdle() {
        idle?.cancel()
        idle = Task { [weak self, idleLimit] in
            do { try await Task.sleep(for: idleLimit) } catch { return }
            guard let self else { return }
            if self.persistent {
                if self.daemon?.hasPending == true || self.inUse() {
                    self.resetIdle()
                    return
                }
                self.stopDaemon()
            } else {
                self.discardPrepared()
            }
        }
    }

    private func ensureDaemon() throws -> Daemon {
        if let daemon, daemon.process.isRunning { return daemon }
        daemon?.stop()
        let process = Process(), input = Pipe(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = [script, "--serve", "--steps"]
        var environment = ProcessInfo.processInfo.environment
        environment["JOINT_BOB_DATA_DIR"] = dataDirectory
        environment["PATH"] = (environment["PATH"] ?? "/usr/bin:/bin") + ":/opt/homebrew/bin:/usr/local/bin"
        process.environment = environment
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        let created = Daemon(process: process, input: input, output: output)
        created.onExit = { [weak self, weak created] in
            Task { @MainActor in
                guard let self, self.daemon === created else { return }
                self.daemon = nil
            }
        }
        daemon = created
        return created
    }

    private func stopDaemon() {
        let current = daemon
        daemon = nil
        current?.stop()
    }

    // Start loading the CLI on partial speech. No request or action is sent until the pause.
    // Pass warm: true only when entering a multi-step model loop so plain voice commands never open unused WebSockets.
    func prepare(warm: Bool = false) throws {
        if persistent {
            let active = try ensureDaemon()
            if warm {
                let id = UUID().uuidString.lowercased()
                active.send(Data("{\"req\":\"\(id)\",\"warm\":true}\n".utf8))
            }
            resetIdle()
            return
        }
        if rulesWorker == nil { rulesWorker = try start() }
        if modelWorker == nil { modelWorker = try start(warm: true) }
        resetIdle()
    }

    func discardPrepared() {
        if persistent {
            if let daemon, daemon.process.isRunning {
                let id = UUID().uuidString.lowercased()
                daemon.send(Data("{\"req\":\"\(id)\",\"cool\":true}\n".utf8))
            }
            return
        }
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

    private func deadlineSeconds(for op: String) -> Int {
        if op == "plan" { return 24 }
        if ["interact", "readPage", "selectLinks", "locate", "record", "draw"].contains(op) { return 40 }
        return 10
    }

    // Ends a wait that takes too long. News from the helper, such as that it waits at a limit of the model, starts it anew.
    @MainActor private final class Deadline {
        private let seconds: Int, over: () async -> Void
        private var task: Task<Void, Never>?

        init(seconds: Int, over: @escaping () async -> Void) {
            (self.seconds, self.over) = (seconds, over)
            restart()
        }

        func restart() {
            cancel()
            task = Task { [seconds, over] in
                do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
                await over()
            }
        }

        func cancel() { task?.cancel() }
    }

    private func handleFrame(_ frame: Data, value: MasterRequest,
                             onStep: (@MainActor (Step, MasterConfig) async throws -> Void)?,
                             onPart: (DrawnPart) -> Void,
                             onProgress: (String) -> Void) async throws -> MasterResponse? {
        let response: MasterResponse
        do { response = try JSONDecoder().decode(MasterResponse.self, from: frame) }
        catch { throw MasterError("Joint Bob sent a reply this companion couldn't read. Reopen Bob Master from Settings.") }
        if let error = response.error { throw MasterError(error) }
        if let progress = response.progress { onProgress(progress); return nil }
        if let part = response.part { onPart(part); return nil }
        if let step = response.earlyStep {
            guard value.op == "plan", let config = response.config, let onStep, step.startsEarly else {
                throw MasterError("Unexpected early action from Joint Bob.")
            }
            try Task.checkCancellation()
            try await onStep(step, config)
            return nil
        }
        return response
    }

    private func requestPersistent(_ value: MasterRequest,
                                   onStep: (@MainActor (Step, MasterConfig) async throws -> Void)?,
                                   onPart: (DrawnPart) -> Void,
                                   onProgress: (String) -> Void) async throws -> MasterResponse {
        let active = try ensureDaemon()
        resetIdle()
        let reqId = UUID().uuidString.lowercased()
        let payloadData = try JSONEncoder().encode(value)
        var envelope = Data("{\"req\":\"\(reqId)\",\"payload\":".utf8)
        envelope.append(payloadData)
        envelope.append(Data("}\n".utf8))
        let stream = AsyncThrowingStream<Data, Error>.makeStream()
        guard active.register(reqId, continuation: stream.continuation) else {
            stopDaemon()
            throw MasterError("Joint Bob didn't send a reply. Reopen Bob Master from Settings.")
        }
        let cancelEnvelope = Data("{\"req\":\"\(reqId)\",\"cancel\":true}\n".utf8)
        return try await withTaskCancellationHandler {
            let deadline = Deadline(seconds: deadlineSeconds(for: value.op)) { [weak self, weak active] in
                guard let active else { return }
                active.remove(reqId)
                active.send(cancelEnvelope)
                stream.continuation.finish(throwing: MasterError("Bob Master stopped waiting for Joint Bob. Try again."))
                if value.op == "config", self?.daemon === active { self?.stopDaemon() }
            }
            defer {
                deadline.cancel()
                active.remove(reqId)
                resetIdle()
            }
            active.send(envelope)
            for try await frame in stream.stream {
                try Task.checkCancellation()
                do {
                    if let response = try await handleFrame(frame, value: value, onStep: onStep, onPart: onPart, onProgress: { deadline.restart(); onProgress($0) }) {
                        return response
                    }
                } catch {
                    active.send(cancelEnvelope)
                    throw error
                }
            }
            try Task.checkCancellation()
            throw MasterError("Joint Bob didn't send a reply. Reopen Bob Master from Settings.")
        } onCancel: {
            active.remove(reqId)
            active.send(cancelEnvelope)
            stream.continuation.finish(throwing: CancellationError())
        }
    }

    func request(_ value: MasterRequest,
                 onStep: (@MainActor (Step, MasterConfig) async throws -> Void)? = nil,
                 onPart: (DrawnPart) -> Void = { _ in },
                 onProgress: (String) -> Void = { _ in }) async throws -> MasterResponse {
        try Task.checkCancellation()
        if persistent { return try await requestPersistent(value, onStep: onStep, onPart: onPart, onProgress: onProgress) }
        // Only the rules answer a plain probe and config reads. The worker that holds the model code stays ready.
        let rulesOnly = (value.probe == true && value.ahead != true) || value.op == "config"
        var ready: Worker?
        if rulesOnly { (ready, rulesWorker) = (rulesWorker, nil) }
        else if ["plan", "interact", "locate"].contains(value.op) { (ready, modelWorker) = (modelWorker, nil) }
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
            let deadline = Deadline(seconds: deadlineSeconds(for: value.op)) {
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
                    do {
                        if let response = try await handleFrame(frame, value: value, onStep: onStep, onPart: onPart, onProgress: { deadline.restart(); onProgress($0) }) {
                            return response
                        }
                    } catch {
                        await Self.stop(process)
                        throw error
                    }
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
