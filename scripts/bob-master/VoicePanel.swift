import AppKit
import SwiftUI

final class VoiceOverlayWindow: NSPanel {
    override var canBecomeKey: Bool { true }
}

@MainActor struct MasterVoicePanel: View {
    @ObservedObject var model: MasterModel
    @Binding var typing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 10) {
            control(typing ? "keyboard.chevron.compact.down" : "square.and.pencil", "Type a command") { typing.toggle() }
            HStack(spacing: 7) {
                control(model.muted ? "mic.slash" : "mic", model.muted ? "Unmute microphone" : "Mute microphone", model.toggleMute)
                Divider().frame(height: 22)
                Button {
                    if model.busy || model.recording { model.kill() }
                    else { model.startVoiceCommand() }
                } label: {
                    ZStack {
                        Circle().fill(RadialGradient(
                            colors: [Color(red: 0.80, green: 0.92, blue: 1), Color(red: 0.37, green: 0.44, blue: 0.94), Color(red: 0.22, green: 0.23, blue: 0.50)],
                            center: .bottomLeading, startRadius: 1, endRadius: 46
                        ))
                        Circle().strokeBorder(.white.opacity(model.recording ? 0.5 : 0.18), lineWidth: 1)
                        if model.busy { ProgressView().controlSize(.small).tint(.white) }
                        else if model.recording {
                            HStack(spacing: 2) {
                                ForEach(0..<5) { index in
                                    Capsule().fill(.white.opacity(0.94))
                                        .frame(width: 2.4, height: 5 + CGFloat(model.audioLevel) * CGFloat(18 - abs(2 - index) * 5))
                                }
                            }
                        } else { Image(systemName: "waveform").font(.system(size: 17, weight: .semibold)).foregroundStyle(.white) }
                    }
                    .frame(width: 46, height: 46)
                    .scaleEffect(reduceMotion ? 1 : 1 + CGFloat(model.audioLevel) * 0.10)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: model.audioLevel)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(model.recording || model.busy ? "Stop Bob Master" : "Start listening")
                .help(model.recording || model.busy ? "Stop Bob Master" : "Start listening")
                Divider().frame(height: 22)
                control(model.speakReplies ? "speaker.wave.2" : "speaker.slash", model.speakReplies ? "Turn spoken replies off" : "Read replies aloud", model.toggleSpeech)
            }
            .padding(.vertical, 5)
            .padding(.horizontal, 6)
            .background(.black.opacity(0.26), in: Capsule())
            .overlay { Capsule().strokeBorder(.white.opacity(0.12)) }
        }
        .frame(maxWidth: .infinity)
    }

    private func control(_ icon: String, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: 16, weight: .medium))
                .frame(width: 36, height: 36)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .help(label)
    }
}
