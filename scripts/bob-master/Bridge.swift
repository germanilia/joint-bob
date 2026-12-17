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
}

struct MasterTurn: Encodable {
    let sessionId: UUID
    let request: String
    var planner: String
    let id = UUID()
    let startedAt = Date.now.ISO8601Format(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    var durationMs = 0
    var result = ""
    var status = "interrupted"
    var error: String?
    var actions: [String] = []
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
    var page: [String]? = nil
    var plannerKey: String? = nil
    var linkTitles: [String]? = nil
    var limit: Int? = nil
    var turn: MasterTurn? = nil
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
    private var prepared: Worker?

    init(node: String, script: String, dataDirectory: String) {
        self.node = node
        self.script = script
        self.dataDirectory = dataDirectory
    }

    // Start loading the CLI on partial speech. No request or action is sent until the pause.
    func prepare() throws {
        if prepared == nil { prepared = try start() }
    }

    func discardPrepared() {
        guard let worker = prepared else { return }
        prepared = nil
        worker.input.fileHandleForWriting.closeFile()
    }

    private func start() throws -> Worker {
        let process = Process(), input = Pipe(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: node)
        let streamId = UUID().uuidString.lowercased()
        let prefix = "BOB_MASTER \(streamId) "
        process.arguments = [script, "--stream", streamId, "--steps"]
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
        let worker: Worker
        if ["plan", "interact", "config"].contains(value.op), let ready = prepared, ready.process.isRunning {
            prepared = nil
            worker = ready
        } else {
            worker = try start()
        }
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
                do { try await Task.sleep(for: .seconds(value.op == "plan" ? 14 : ["interact", "readPage", "selectLinks"].contains(value.op) ? 30 : 8)) }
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
                        guard value.op == "plan", let config = response.config, let onStep,
                              ["open", "browser", "bob"].contains(step.kind), step.goal == nil else {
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
