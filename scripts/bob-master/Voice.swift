import AVFoundation

struct SpeechBoundary {
    enum Result { case keepListening, finish, noSpeech }
    private var elapsed = 0.0
    private var quiet = 0.0

    private var unchanged = 0.0
    private(set) var heardAudio = false

    mutating func wordsChanged() {
        unchanged = 0
        quiet = 0
    }

    mutating func update(level: Float, seconds: Double, hasWords: Bool) -> Result {
        elapsed += seconds
        // Stable words also end a turn when background noise masks the pause.
        if hasWords { unchanged += seconds }
        if level >= 0.016 { heardAudio = true }
        quiet = level >= 0.016 ? 0 : quiet + seconds
        if hasWords && (quiet >= 0.85 || unchanged >= 2.4 || elapsed >= 35) { return .finish }
        if !hasWords && elapsed >= 9 { return .noSpeech }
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
