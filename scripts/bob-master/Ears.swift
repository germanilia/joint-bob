import AVFoundation

// Listening through OpenAI's live voice model. The helper holds the line to OpenAI. This side sends it the microphone
// and receives the words. Nothing the model says is played.
final class LiveEars {
    enum Event {
        case open, resting, handover
        case heard(String, Double)
        case failed(String)
    }

    private struct Frame: Decodable {
        let ears, heard, error: String?
        let start: Double?
        let handover: Bool?
    }

    private let process = Process()
    private let input = Pipe(), output = Pipe(), errors = Pipe()
    // Converting and writing stay off the audio thread.
    private let queue = DispatchQueue(label: "com.joint-bob.master.ears")
    private let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true)!
    private var converter: AVAudioConverter?
    private var ended = false
    private let stderrLock = NSLock()
    private var stderrData = Data()

    init(node: String, script: String, dataDirectory: String, report: @escaping @MainActor (LiveEars, Event) -> Void) throws {
        // A helper that has stopped must end the listening, not the app.
        signal(SIGPIPE, SIG_IGN)
        let id = UUID().uuidString.lowercased(), prefix = "BOB_MASTER \(id) "
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = [script, "--stream", id, "--ears"]
        var environment = ProcessInfo.processInfo.environment
        environment["JOINT_BOB_DATA_DIR"] = dataDirectory
        environment["PATH"] = (environment["PATH"] ?? "/usr/bin:/bin") + ":/opt/homebrew/bin:/usr/local/bin"
        process.environment = environment
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors
        errors.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            guard let self else { return }
            if chunk.isEmpty { handle.readabilityHandler = nil; return }
            self.stderrLock.lock()
            if self.stderrData.count < 4096 {
                self.stderrData.append(chunk.prefix(4096 - self.stderrData.count))
            }
            self.stderrLock.unlock()
        }
        var pending = Data()
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            guard let self else { return }
            func send(_ event: Event) { Task { @MainActor in report(self, event) } }
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                self.stderrLock.lock()
                let tail = String(decoding: self.stderrData, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
                self.stderrLock.unlock()
                return send(.failed(tail.isEmpty ? "The line closed." : "The line closed: \(tail.prefix(300))"))
            }
            pending.append(chunk)
            while let newline = pending.firstIndex(of: 10) {
                let line = String(decoding: pending[..<newline], as: UTF8.self)
                pending.removeSubrange(...newline)
                guard line.hasPrefix(prefix), let frame = try? JSONDecoder().decode(Frame.self, from: Data(line.dropFirst(prefix.count).utf8)) else { continue }
                if let error = frame.error { send(.failed(error)) }
                else if let words = frame.heard { send(.heard(words, frame.start ?? 0)) }
                else if frame.handover == true { send(.handover) }
                else if frame.ears == "open" { send(.open) }
                else if frame.ears == "resting" { send(.resting) }
            }
        }
        try process.run()
    }

    // Called on the audio thread with what the microphone just delivered.
    func append(_ buffer: AVAudioPCMBuffer) {
        queue.async { [self] in
            guard !ended, let samples = pcm(buffer) else { return }
            do { try input.fileHandleForWriting.write(contentsOf: samples) }
            // The helper is gone. Its closed output reports that.
            catch { ended = true }
        }
    }

    // The line takes mono 16-bit samples at 24 kHz.
    private func pcm(_ buffer: AVAudioPCMBuffer) -> Data? {
        // Another microphone can take over in the middle of a call, with its own format.
        if converter?.inputFormat != buffer.format {
            converter = AVAudioConverter(from: buffer.format, to: format)
            converter?.primeMethod = .none
        }
        let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate)) + 16
        guard let converter, let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, state in
            if supplied { state.pointee = .noDataNow; return nil }
            supplied = true
            state.pointee = .haveData
            return buffer
        }
        guard status != .error, error == nil, output.frameLength > 0, let samples = output.int16ChannelData else { return nil }
        return Data(bytes: samples[0], count: Int(output.frameLength) * 2)
    }

    // The end of the microphone ends the helper, which closes the line.
    func stop() {
        output.fileHandleForReading.readabilityHandler = nil
        errors.fileHandleForReading.readabilityHandler = nil
        queue.async { [self] in
            ended = true
            try? input.fileHandleForWriting.close()
        }
        let process = process
        DispatchQueue.global().asyncAfter(deadline: .now() + 2) { if process.isRunning { process.terminate() } }
    }
}
