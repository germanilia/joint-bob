import AVFoundation
import Speech

struct SpeechBoundary {
    enum Result { case keepListening, finish, noSpeech }
    private var elapsed = 0.0
    private var quiet = 0.0
    private var speechDuration = 0.0

    private var unchanged = 0.0
    private var audible = 0.0
    private var awaitingWords = 0.0
    var speechWithoutWords: Bool { audible >= 0.25 }
    private(set) var heardAudio = false

    mutating func wordsChanged() {
        unchanged = 0
        quiet = 0
    }

    mutating func update(level: Float, seconds: Double, hasWords: Bool, continuous: Bool = false) -> Result {
        elapsed += seconds
        // Stable words also end a turn when background noise masks the pause.
        if hasWords { unchanged += seconds; speechDuration += seconds }
        if level >= 0.016 { heardAudio = true }
        quiet = level >= 0.016 ? 0 : quiet + seconds
        if hasWords && (quiet >= 0.48 || unchanged >= 1.45 || speechDuration >= 35) { return .finish }
        if level >= 0.016 { audible += seconds }
        if speechWithoutWords { awaitingWords += seconds }
        if !hasWords && (awaitingWords >= 4 || (speechWithoutWords && quiet >= 1.2) || elapsed >= (continuous ? 45 : 9)) { return .noSpeech }
        return .keepListening
    }
}

final class VoiceMeter {
    private var samples = 0

    func read(_ buffer: AVAudioPCMBuffer) -> (level: Float, seconds: Double)? {
        samples += Int(buffer.frameLength)
        let rate = buffer.format.sampleRate
        guard Double(samples) >= rate / 20 else { return nil }
        let seconds = Double(samples) / rate
        samples = 0
        guard let data = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return (0, seconds) }
        var sum: Float = 0
        var count: Float = 0
        for index in stride(from: 0, to: Int(buffer.frameLength), by: 4) {
            let sample = data[index]
            sum += sample * sample
            count += 1
        }
        return (sqrt(sum / count), seconds)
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

    func replace(_ next: SFSpeechAudioBufferRecognitionRequest?) {
        lock.lock()
        let old = current
        current = next
        lock.unlock()
        old?.endAudio()
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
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
            node.installTap(onBus: 0, bufferSize: 1024, format: nil) { buffer, _ in
                if let reading = meter.read(buffer) { sample(reading.level, reading.seconds) }
                feed.append(buffer)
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
