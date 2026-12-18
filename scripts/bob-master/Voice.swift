import AVFoundation
import Accelerate
import Speech

#if compiler(>=6.2)
@available(macOS 26, *)
enum LocalDictation {
    static func installed(_ language: String) async -> Locale? {
        let wanted = Locale(identifier: language).identifier(.bcp47)
        return await DictationTranscriber.installedLocales.first { $0.identifier(.bcp47) == wanted }
    }

    static func transcribe(_ audio: AsyncStream<AVAudioPCMBuffer>, locale: Locale,
                           partial: @escaping @MainActor (String) -> Void) async throws -> String {
        let transcriber = DictationTranscriber(locale: locale, contentHints: [.farField], transcriptionOptions: [],
                                                reportingOptions: [.volatileResults], attributeOptions: [])
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let context = AnalysisContext()
        context.contextualStrings[.general] = ["Joint Bob", "Bob Master"]
        try await analyzer.setContext(context)
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
            throw CocoaError(.featureUnsupported)
        }
        let converter = SpeechConverter(format)
        let inputs = audio.map { try await converter.convert($0) }
        async let output = transcript(transcriber, partial: partial)
        do {
            if let end = try await analyzer.analyzeSequence(inputs) {
                try await analyzer.finalizeAndFinish(through: end)
            } else {
                await analyzer.cancelAndFinishNow()
            }
            return try await output
        } catch {
            await analyzer.cancelAndFinishNow()
            throw error
        }
    }

    private static func transcript(_ module: DictationTranscriber,
                                   partial: @escaping @MainActor (String) -> Void) async throws -> String {
        var committed = ""
        for try await result in module.results {
            try Task.checkCancellation()
            let current = String(result.text.characters)
            if result.isFinal { committed += current }
            await partial(result.isFinal ? committed : committed + current)
        }
        return committed.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

// The analyzer expects its own PCM format. Keep the converter for the whole
// utterance so resampling does not discard samples at every tap boundary.
@available(macOS 26, *)
private actor SpeechConverter {
    private let format: AVAudioFormat
    private var converter: AVAudioConverter?

    init(_ format: AVAudioFormat) { self.format = format }

    func convert(_ input: AVAudioPCMBuffer) throws -> AnalyzerInput {
        if input.format == format { return AnalyzerInput(buffer: input) }
        if converter == nil {
            converter = AVAudioConverter(from: input.format, to: format)
            converter?.primeMethod = .none
        }
        let capacity = ceil(Double(input.frameLength) * format.sampleRate / input.format.sampleRate)
        guard let converter, let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(capacity)) else {
            throw CocoaError(.featureUnsupported)
        }
        var error: NSError?
        var supplied = false
        let status = converter.convert(to: output, error: &error) { _, state in
            if supplied { state.pointee = .noDataNow; return nil }
            supplied = true
            state.pointee = .haveData
            return input
        }
        if let error { throw error }
        guard status != .error, output.frameLength > 0 else { throw CocoaError(.fileReadCorruptFile) }
        return AnalyzerInput(buffer: output)
    }
}
#endif

struct SpeechBoundary {
    enum Result { case keepListening, finish, noSpeech }
    private var elapsed = 0.0
    private var quiet = 0.0
    private var noiseFloor: Float = 0.016

    private var audible = 0.0
    var speechWithoutWords: Bool { audible >= 0.25 }
    private(set) var heardAudio = false

    mutating func wordsChanged() {
        quiet = 0
    }

    mutating func update(level: Float, seconds: Double, hasWords: Bool, continuous: Bool = false) -> Result {
        elapsed += seconds
        // Calibrate from the quietest input before speech. Webcam microphones
        // can deliver recognizable words below the normal speech threshold.
        if !hasWords && !heardAudio && level > 0 { noiseFloor = min(noiseFloor, level) }
        let speaking = level >= min(0.016, max(0.003, noiseFloor * 3))
        if speaking { heardAudio = true; audible += seconds }
        quiet = speaking ? 0 : quiet + seconds
        if hasWords && quiet >= (continuous ? 0.8 : 1.35) { return .finish }
        if !hasWords && ((speechWithoutWords && quiet >= (continuous ? 1.2 : 1.35))
            || elapsed >= (continuous || heardAudio ? 45 : 9)) { return .noSpeech }
        return .keepListening
    }
}

// USB microphones may put speech on a different channel from the first one.
// Give dictation and silence detection the same samples. Keep the channel
// stable when two microphones have similar levels.
final class VoiceInput {
    private let mono: AVAudioFormat
    private var channel = 0

    init(format: AVAudioFormat) {
        mono = AVAudioFormat(standardFormatWithSampleRate: format.sampleRate, channels: 1)!
    }

    func speechBuffer(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer {
        let count = Int(buffer.format.channelCount)
        guard count > 1, buffer.frameLength > 0, let data = buffer.floatChannelData,
              let output = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: buffer.frameLength) else { return buffer }
        let length = vDSP_Length(buffer.frameLength)
        let stride = vDSP_Stride(buffer.stride)
        func level(_ index: Int) -> Float {
            var rms: Float = 0
            vDSP_rmsqv(data[index], stride, &rms, length)
            return rms
        }
        var current = level(channel)
        for index in 0..<count where index != channel {
            let candidate = level(index)
            if candidate > current * 1.5 { channel = index; current = candidate }
        }
        output.frameLength = buffer.frameLength
        var gain: Float = 1
        vDSP_vsmul(data[channel], stride, &gain, output.floatChannelData![0], 1, length)
        return output
    }
}

final class VoiceMeter {
    private var samples = 0
    private var energy: Float = 0

    func read(_ buffer: AVAudioPCMBuffer) -> (level: Float, seconds: Double)? {
        guard let data = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return nil }
        let length = Int(buffer.frameLength)
        for index in 0..<length { energy += data[index] * data[index] }
        samples += length
        let seconds = Double(samples) / buffer.format.sampleRate
        guard seconds >= 0.05 else { return nil }
        let level = sqrt(energy / Float(samples))
        energy = 0
        samples = 0
        return (level, seconds)
    }
}


enum VoiceCommand {
    case start, end, interrupt, request

    init(_ text: String) {
        switch text.lowercased().trimmingCharacters(in: .punctuationCharacters.union(.whitespacesAndNewlines)) {
        case "start conversation", "start conversation mode", "conversation mode", "keep listening": self = .start
        case "stop listening", "end conversation", "end conversation mode", "hang up": self = .end
        case "stop", "cancel", "stop bob", "bob stop", "bob, stop", "never mind": self = .interrupt
        default: self = .request
        }
    }

    static func isEcho(_ text: String, reply: String) -> Bool {
        func words(_ value: String) -> String {
            value.lowercased().split { !$0.isLetter && !$0.isNumber }.joined(separator: " ")
        }
        return (" " + words(reply) + " ").contains(" " + words(text) + " ")
    }
}

// The audio tap stays installed across utterances. Only the speech request changes.
final class VoiceFeed {
    private let lock = NSLock()
    private var current: SFSpeechAudioBufferRecognitionRequest?
    private var stream: AsyncStream<AVAudioPCMBuffer>.Continuation?

    func startStream() -> AsyncStream<AVAudioPCMBuffer> {
        let pair = AsyncStream.makeStream(of: AVAudioPCMBuffer.self)
        lock.lock()
        let previous = stream
        stream = pair.continuation
        lock.unlock()
        previous?.finish()
        return pair.stream
    }

    func replace(_ next: SFSpeechAudioBufferRecognitionRequest?) {
        lock.lock()
        let old = current
        let previous = stream
        stream = nil
        current = next
        lock.unlock()
        previous?.finish()
        old?.endAudio()
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        stream?.yield(buffer)
        current?.append(buffer)
        lock.unlock()
    }
}

// Wall time keeps advancing even when Core Audio stops delivering buffers.
struct MicMonitor {
    enum State { case waiting, healthy, restart, unavailable }
    private var lastFrame: Double?
    private var started = 0.0
    private var retried = false

    mutating func frame(now: Double) {
        lastFrame = now
        if now - started >= 10 { retried = false }
    }

    mutating func poll(now: Double) -> State {
        if now - (lastFrame ?? started) < 3 { return lastFrame == nil ? .waiting : .healthy }
        if retried { return .unavailable }
        retried = true
        lastFrame = nil
        started = now
        return .restart
    }
}

// Keep hardware setup and teardown off the UI thread, including during device changes.
final class Microphone {
    private let queue = DispatchQueue(label: "com.joint-bob.master.microphone", qos: .userInitiated)
    private var engine: AVAudioEngine?

    func start(feed: VoiceFeed, sample: @escaping (Float, Double) -> Void, failed: @escaping (String) -> Void) {
        queue.async {
            let engine = AVAudioEngine()
            let node = engine.inputNode
            let format = node.outputFormat(forBus: 0)
            guard format.channelCount > 0, format.sampleRate > 0 else {
                failed("No microphone input. Check System Settings → Sound → Input.")
                return
            }
            let meter = VoiceMeter()
            let input = VoiceInput(format: format)
            node.installTap(onBus: 0, bufferSize: 1024, format: nil) { buffer, _ in
                let speech = input.speechBuffer(buffer)
                feed.append(speech)
                if let reading = meter.read(speech) { sample(reading.level, reading.seconds) }
            }
            do {
                engine.prepare()
                try engine.start()
                self.engine = engine
            } catch {
                node.removeTap(onBus: 0)
                failed("Could not start the microphone. \(error.localizedDescription)")
            }
        }
    }

    func stop() {
        queue.async {
            guard let engine = self.engine else { return }
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            self.engine = nil
        }
    }
}
