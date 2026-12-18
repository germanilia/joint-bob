import AVFoundation
import Speech

// Opt-in local regression test. Pass generated speech files, never microphone
// input or credentials. This does not run actions or download language models.
@main struct SpeechReplay {
    @available(macOS 26, *)
    static func replay(_ path: String, locale: Locale) async throws {
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
        let feed = VoiceFeed()
        let audio = feed.startStream()
        let input = VoiceInput(format: file.processingFormat)
        while file.framePosition < file.length {
            let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 1024)!
            try file.read(into: buffer)
            feed.append(input.speechBuffer(buffer))
        }
        feed.replace(nil)
        let words = try await LocalDictation.transcribe(audio, locale: locale) { _ in }
        precondition(!words.isEmpty, "No final transcript")
        print(file.url.lastPathComponent, words)
    }

    static func main() async throws {
        guard #available(macOS 26, *), let locale = await LocalDictation.installed("en-US") else {
            print("Requires macOS 26 and installed US English speech assets.")
            exit(2)
        }
        for path in CommandLine.arguments.dropFirst() { try await replay(path, locale: locale) }
    }
}
