import AVFoundation
import Accelerate
import Speech

#if compiler(>=6.2)
@available(macOS 26, *)
enum LocalDictation {
    struct Update: Sendable {
        let text: String
        let final: Bool
        // Seconds into the microphone stream at which the phrase began.
        let start: Double
    }

    static func installed(_ language: String) async -> Locale? {
        let wanted = Locale(identifier: language).identifier(.bcp47)
        if SpeechTranscriber.isAvailable,
           let locale = await SpeechTranscriber.installedLocales.first(where: { $0.identifier(.bcp47) == wanted }) { return locale }
        return await DictationTranscriber.installedLocales.first { $0.identifier(.bcp47) == wanted }
    }

    // One analyzer serves the whole microphone session and ends with the audio.
    // The model closes a phrase by itself about a second after a pause. Asking
    // it to finalize sooner makes it lose the words that follow.
    static func transcribe(_ audio: AsyncStream<AVAudioPCMBuffer>, locale: Locale,
                           update: @escaping @MainActor (Update) -> Void) async throws {
        if SpeechTranscriber.isAvailable, await SpeechTranscriber.installedLocales.contains(locale) {
            // Without fast results the words arrive in four-second batches.
            let speech = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
            return try await analyze(audio, with: speech, text: { $0.text }, update: update)
        }
        let dictation = DictationTranscriber(locale: locale, contentHints: [.farField], transcriptionOptions: [],
                                             reportingOptions: [.volatileResults], attributeOptions: [])
        return try await analyze(audio, with: dictation, text: { $0.text }, update: update)
    }

    private static func analyze<Module: SpeechModule>(_ audio: AsyncStream<AVAudioPCMBuffer>, with transcriber: Module,
                                                       text: @escaping @Sendable (Module.Result) -> AttributedString,
                                                       update: @escaping @MainActor (Update) -> Void) async throws {
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
            throw CocoaError(.featureUnsupported)
        }
        let converter = SpeechConverter(format)
        let inputs = audio.map { try await converter.convert($0) }
        async let output: Void = results(transcriber, text: text, update: update)
        do {
            if let end = try await analyzer.analyzeSequence(inputs) {
                try await analyzer.finalizeAndFinish(through: end)
            } else {
                await analyzer.cancelAndFinishNow()
            }
            try await output
        } catch {
            await analyzer.cancelAndFinishNow()
            throw error
        }
    }

    private static func results<Module: SpeechModule>(_ module: Module, text: @Sendable (Module.Result) -> AttributedString,
                                                      update: @escaping @MainActor (Update) -> Void) async throws {
        for try await result in module.results {
            try Task.checkCancellation()
            await update(Update(text: String(text(result).characters), final: result.isFinal, start: result.range.start.seconds))
        }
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
        // Another microphone can take over in the middle of the stream, with its own format.
        if converter?.inputFormat != input.format {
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

// The words of one spoken request. The recognizer closes a phrase at every
// pause, so a request can span several phrases.
struct TurnText {
    private var phrases: [String] = []
    private var open = ""
    // The words that last counted as new.
    private var counted = ""

    init(_ earlier: String = "") {
        if !earlier.isEmpty { phrases = [earlier] }
    }

    var text: String { Self.join(phrases + [open]) }
    // The words since the last pause. After a question they are the answer.
    var last: String { open.isEmpty ? phrases.last ?? "" : open }
    // Every phrase heard so far is closed and nothing new has started.
    var settled: Bool { open.isEmpty && !phrases.isEmpty }
    // A request that ends in a connecting word is waiting for the rest. A question may end in "about" or "for".
    var unfinished: Bool {
        let words = text.lowercased().trimmingCharacters(in: .whitespaces)
        let bare = words.trimmingCharacters(in: .punctuationCharacters)
        return words.hasSuffix(",")
            || bare.contains(#/(?:^| )(?:and|then|or|but|so|because|the|a|an|my|your|their|our|to|i want|i need|i would like|can you|could you|called|named)$/#)
            || (bare.contains(#/ (?:about|for|with|of|from|into|onto)$/#) && !bare.contains(#/^(?:what|who|whom|whose|which|where)\b/#))
    }

    // Takes what the recognizer makes of the phrase now, and says whether it brought new words. The recognizer reads
    // a phrase again as it goes: a full stop, or a word it cuts short for a moment, is no new word.
    @discardableResult
    mutating func accept(_ words: String, final: Bool) -> Bool {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        if final {
            if !words.isEmpty { phrases.append(words) }
            open = ""
        } else {
            open = words
        }
        let heard = text.lowercased().split { !$0.isLetter && !$0.isNumber }.joined(separator: " ")
        guard !counted.hasPrefix(heard) else { return false }
        counted = heard
        return true
    }

    // These words go on with an earlier request.
    mutating func follow(_ earlier: String) { phrases.insert(earlier, at: 0) }

    // The recognizer did not close the phrase itself.
    mutating func close() { accept(open, final: true) }

    // Words that can only finish the sentence before them: "for ten minutes", "in Chrome".
    static func finishes(_ words: String) -> Bool {
        let first = words.trimmingCharacters(in: .whitespacesAndNewlines).prefix { $0.isLetter }.lowercased()
        return addsOn(words) || ["or", "of", "in", "on", "at", "to", "for", "with", "from", "into", "about", "by", "called", "named", "using", "inside"].contains(first)
    }

    // "And …" or "then …" adds to the request before it.
    static func addsOn(_ words: String) -> Bool {
        // The recognizer starts every phrase but the first with a space.
        let first = words.trimmingCharacters(in: .whitespacesAndNewlines).prefix { $0.isLetter }.lowercased()
        return ["and", "then", "also", "plus", "next", "after", "afterwards", "finally"].contains(first)
    }

    // A place where the person may have gone from one instruction to the next: before a word that adds on, after the end
    // of a sentence, or before "I want you to …", as a recognizer can leave out the full stop. A comma is no such place:
    // it also ends "after that," and every name in a list. `said` holds the words before the place, and `next` the ones
    // that follow as far as the place after it.
    struct Cut: Equatable { let said, next: String }

    static func cuts(_ text: String) -> [Cut] {
        let words = text.split(whereSeparator: \.isWhitespace).map(String.init)
        let places = words.indices.dropFirst().filter { place in
            (!addsOn(words[place - 1]) && (addsOn(words[place]) || asks(words[place...]))) || ".;!?".contains(words[place - 1].last!)
        }
        return places.enumerated().compactMap { index, place in
            let next = words[place..<(index + 1 < places.count ? places[index + 1] : words.count)]
            var said = words[..<place].joined(separator: " ")
            while let last = said.last, ".,;!?".contains(last) { said.removeLast() }
            // Two words make the shortest instruction, and "and then" alone goes on to nothing yet.
            guard place >= 2, next.contains(where: { !addsOn($0) }), !TurnText(said).unfinished else { return nil }
            return Cut(said: said, next: next.joined(separator: " "))
        }
    }

    private static func asks(_ words: ArraySlice<String>) -> Bool {
        words.prefix(5).joined(separator: " ")
            .contains(#/^(?i:(?:i (?:want|need|would like) you to|i['’]d like you to|(?:can|could) you)(?: |$))/#)
    }

    // A pause puts a full stop in the middle of a sentence. Remove it when the
    // next phrase carries the sentence on.
    static func join(_ parts: [String]) -> String {
        var sentence = ""
        for part in parts.map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) }) where !part.isEmpty {
            guard !sentence.isEmpty else { sentence = part; continue }
            let first = part.prefix { $0.isLetter || $0 == "'" || $0 == "’" }.lowercased()
            let carriesOn = addsOn(part) || ["or", "but", "so", "of", "in", "on", "at", "to", "for", "with", "from", "into", "about",
                                             "the", "a", "an", "my", "it", "that", "this", "them", "those", "these",
                                             "called", "named", "please", "using", "inside"].contains(first)
            if carriesOn || TurnText(sentence).unfinished {
                while let last = sentence.last, ".!,;".contains(last) { sentence.removeLast() }
                sentence += " " + (carriesOn ? part.prefix(1).lowercased() + part.dropFirst() : part)
            } else {
                sentence += " " + part
            }
        }
        return sentence
    }
}

// Whether someone is audibly speaking. The floor follows the room, so one rule
// serves a quiet built-in microphone and a noisy USB webcam.
struct SpeechActivity {
    private var floor: Float = 0.01
    private(set) var quiet = 0.0
    private(set) var audible = 0.0

    mutating func update(level: Float, seconds: Double) {
        guard level > 0 else { quiet += seconds; return }
        let speaking = level >= max(floor * 2.5, 0.006)
        // Follow the room down quickly and up slowly, so speech does not raise the floor.
        floor += (level - floor) * Float(min(1, seconds * (speaking ? 0.01 : 2)))
        if speaking {
            quiet = 0
            audible += seconds
        } else {
            quiet += seconds
        }
    }
}

struct SpeechBoundary {
    enum Result { case keepListening, finish, noSpeech }
    private var elapsed = 0.0
    private var quiet = 0.0
    private var noiseFloor: Float = 0.016
    private var threshold: Float = 0.016

    private var audible = 0.0
    var speechWithoutWords: Bool { audible >= 0.25 }
    private(set) var heardAudio = false

    private var pause = 1.35

    mutating func wordsChanged(_ text: String = "") {
        // Results can arrive well after the samples they describe. Do not
        // restart a full silence timer for punctuation or a late correction.
        quiet = min(quiet, 0.45)
        let words = text.lowercased().trimmingCharacters(in: .punctuationCharacters.union(.whitespaces))
        if words.contains(#/(?:^| )(?:and|then|the|to|for|with|about|of|in|into|my|open|search|find|put|show me|i want|i need)$/#) {
            pause = 2.5
        } else if VoiceCommand(text) != .request || words.wholeMatch(of: #/(?:please )?(?:open|launch|switch to) [^ ,]+(?: [^ ,]+)?/#) != nil {
            pause = 0.7
        } else {
            pause = 1.35
        }
    }

    mutating func update(level: Float, seconds: Double, hasWords: Bool, continuous: Bool = false) -> Result {
        elapsed += seconds
        // Calibrate from the quietest input before speech. Webcam microphones
        // can deliver recognizable words below the normal speech threshold.
        if !hasWords && !heardAudio && level > 0 { noiseFloor = min(noiseFloor, level) }
        // USB start-up spikes can make the first frame look like speech.
        // Keep enough headroom above steady room noise on those devices.
        if elapsed <= 0.5 && level > 0.25 { threshold = 0.032 }
        let speaking = level >= min(threshold, max(0.003, noiseFloor * 3))
        if speaking { heardAudio = true; audible += seconds }
        quiet = speaking ? 0 : quiet + seconds
        if hasWords && quiet >= pause { return .finish }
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

    private static let fillers = ["um", "uh", "hmm", "mm", "oh", "ah", "aah", "ugh", "oops", "well", "so", "bob", "hey", "hi", "damn", "dammit", "shit", "crap", "fuck"]

    // One of the answers that stand after a question: "… whether to keep it? Delete, Cancel, Save". The buttons of a window that is only a picture
    // are not read out with the question of its app.
    static func offered(_ text: String, in told: String) -> Bool {
        let parts = told.lowercased().components(separatedBy: "?"), said = text.lowercased().split { !$0.isLetter }
        if parts.count > 1, parts.last!.allSatisfy(\.isWhitespace), told.contains(" asks: ") { return said == ["cancel"] }
        return parts.count > 1 && !said.isEmpty && said.allSatisfy(Set(parts.last!.split { !$0.isLetter }).contains)
    }

    // Only sounds a person makes before speaking, a stray noise heard as one, or a yes, no or thanks when Bob asked nothing.
    static func asksNothing(_ text: String, asked: Bool = false, retry: Bool = false) -> Bool {
        let words = text.lowercased().split { !$0.isLetter }.map(String.init).filter { !fillers.contains($0) }
        // A retry after a failed task is a new request, and so is more of the scrolling. A bare yes never authorizes another attempt.
        if retry && ["do it", "please do", "go ahead", "go on", "keep going", "carry on", "continue", "proceed"].contains(words.joined(separator: " ")) { return false }
        return words.isEmpty || (!asked && (answer(text) != nil || words.allSatisfy { ["thanks", "thank", "you", "please"].contains($0) }))
    }

    // What people say to end the slow scrolling, and nothing more than that: "stop, go back up" and "pause the music" are requests of their own, and "don't stop" is no end.
    static func ends(_ text: String) -> Bool {
        let said = text.lowercased().replacingOccurrences(of: "’", with: "'")
        guard said.range(of: "\\b(?:don't|do not) (?:stop|pause|wait)\\b", options: .regularExpression) == nil else { return false }
        let words = Set(said.split { !$0.isLetter && $0 != "'" }.map(String.init)).subtracting(fillers)
        let stops = ["stop", "enough", "pause", "hold", "halt", "freeze", "wait", "cancel", "never", "no", "nope", "nah", "don't", "not"]
        let small = ["scrolling", "more", "further", "the", "it", "that", "that's", "is", "there", "here", "right", "now", "just", "please", "ok", "okay", "on", "a", "second", "moment", "for",
                     "do", "mind", "thanks", "thank", "you"]
        return !words.isDisjoint(with: stops) && words.subtracting(stops).isSubset(of: small)
    }

    // A spoken answer to a confirmation or a paused task: true to go on, false to refuse.
    // The whole phrase must be the answer. "Okay, now open Safari" is a new request, and it must not confirm an action.
    static func answer(_ text: String) -> Bool? {
        let words = text.lowercased().replacingOccurrences(of: "’", with: "'")
            .split { !$0.isLetter && $0 != "'" }.map(String.init).filter { !fillers.contains($0) }
        let refuses = ["no", "nope", "nah", "don't", "not", "cancel", "stop", "deny", "decline", "never", "wait"]
        let agrees = ["yes", "yeah", "yep", "yup", "sure", "ok", "okay", "alright", "fine", "confirm", "confirmed", "approve", "approved",
                      "allow", "always", "absolutely", "definitely", "correct", "resume", "continue", "proceed"]
        let extra = ["go", "ahead", "on", "carry", "keep", "going", "do", "it", "of", "course", "please", "thanks", "thank", "you",
                     "that", "this", "mind", "now", "just", "then"]
        guard !words.isEmpty, words.allSatisfy({ refuses.contains($0) || agrees.contains($0) || extra.contains($0) }) else { return nil }
        if words.contains(where: refuses.contains) { return false }
        let phrase = " " + words.joined(separator: " ") + " "
        let goesOn = [" go ahead ", " go on ", " carry on ", " keep going ", " do it ", " of course ", " please do "].contains { phrase.contains($0) }
        return goesOn || words.contains(where: agrees.contains) ? true : nil
    }

    // Bob's spoken reply reaches the microphone. Drop the opening words of a
    // phrase that repeat it, even when a few sounds were misheard.
    static func withoutEcho(_ text: String, reply: String) -> String {
        func sounds(_ value: Substring) -> [Character] { value.lowercased().filter { $0.isLetter || $0.isNumber } }
        let spoken = sounds(reply[...])
        let words = text.split(separator: " ")
        guard !spoken.isEmpty, !words.isEmpty else { return text }
        // Edit distance between the words heard so far and any part of the reply.
        var distance = [Int](repeating: 0, count: spoken.count + 1)
        var heard = 0, echoed = 0
        for (index, word) in words.enumerated() {
            let before = distance.min()!, letters = sounds(word)
            for sound in letters {
                var next = [distance[0] + 1]
                for column in 1...spoken.count {
                    next.append(min(distance[column - 1] + (sound == spoken[column - 1] ? 0 : 1), distance[column] + 1, next[column - 1] + 1))
                }
                distance = next
            }
            heard += letters.count
            // The word itself must fit the reply, and so must everything before it.
            let total = distance.min()!
            if total - before <= letters.count / 2 && total <= heard / 4 { echoed = index + 1 }
        }
        if echoed == words.count { return "" }
        // A word or two can match by chance. A longer run is Bob.
        return echoed >= 3 ? words[echoed...].joined(separator: " ") : text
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
    private var pending: [AVAudioPCMBuffer]?
    private var stream: AsyncStream<AVAudioPCMBuffer>.Continuation?
    // The line to OpenAI takes the same samples the Mac's recognizer would.
    private var line: ((AVAudioPCMBuffer) -> Void)?

    func send(to line: ((AVAudioPCMBuffer) -> Void)?) {
        lock.lock()
        self.line = line
        lock.unlock()
    }

    func startStream() -> AsyncStream<AVAudioPCMBuffer> {
        let pair = AsyncStream.makeStream(of: AVAudioPCMBuffer.self)
        lock.lock()
        let previous = stream
        stream = pair.continuation
        if let pending { for buffer in pending { pair.continuation.yield(buffer) } }
        pending = nil
        lock.unlock()
        previous?.finish()
        return pair.stream
    }

    func replace(_ next: SFSpeechAudioBufferRecognitionRequest?, buffering: Bool = false) {
        lock.lock()
        let old = current
        let previous = stream
        stream = nil
        current = next
        if let next, let pending { for buffer in pending { next.append(buffer) } }
        pending = buffering ? [] : nil
        lock.unlock()
        previous?.finish()
        old?.endAudio()
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        pending?.append(buffer)
        stream?.yield(buffer)
        current?.append(buffer)
        line?(buffer)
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

protocol VoiceSource: AnyObject {
    var needsPermission: Bool { get }
    func start(feed: VoiceFeed, cancelEcho: Bool, sample: @escaping (Float, Double) -> Void, failed: @escaping (String) -> Void)
    func stop()
}

// Keep hardware setup and teardown off the UI thread, including during device changes.
final class Microphone: VoiceSource {
    let needsPermission = true
    private let queue = DispatchQueue(label: "com.joint-bob.master.microphone", qos: .userInitiated)
    private var engine: AVAudioEngine?
    private var deviceChange: NSObjectProtocol?

    func start(feed: VoiceFeed, cancelEcho: Bool, sample: @escaping (Float, Double) -> Void, failed: @escaping (String) -> Void) {
        queue.async { self.open(feed: feed, cancelEcho: cancelEcho, sample: sample, failed: failed) }
    }

    func stop() {
        queue.async { self.close() }
    }

    private func open(feed: VoiceFeed, cancelEcho: Bool, sample: @escaping (Float, Double) -> Void, failed: @escaping (String) -> Void) {
        let engine = AVAudioEngine()
        let node = engine.inputNode
        // The system removes Bob's spoken reply from the microphone, so the
        // person can talk over it.
        if cancelEcho {
            do {
                try node.setVoiceProcessingEnabled(true)
                if #available(macOS 14, *) {
                    node.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
                }
            } catch {
                failed("Echo cancellation is unavailable. \(error.localizedDescription)")
                return
            }
        }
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
        } catch {
            node.removeTap(onBus: 0)
            failed("Could not start the microphone. \(error.localizedDescription)")
            return
        }
        self.engine = engine
        // Another speaker or microphone taking over stops the engine. Carry on with the new one.
        deviceChange = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
            self?.queue.async {
                guard let self, self.engine === engine else { return }
                self.close()
                self.open(feed: feed, cancelEcho: cancelEcho, sample: sample, failed: failed)
            }
        }
    }

    private func close() {
        guard let engine else { return }
        if let deviceChange { NotificationCenter.default.removeObserver(deviceChange) }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        self.engine = nil
    }
}
