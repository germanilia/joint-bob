import AppKit
import SwiftUI

final class VoiceOverlayWindow: NSPanel {
    override var canBecomeKey: Bool { true }
    private var dismiss: (() -> Void)?

    convenience init(model: MasterModel, dismiss: @escaping () -> Void) {
        self.init(contentRect: NSRect(x: 0, y: 0, width: 392, height: 128), styleMask: [.borderless, .nonactivatingPanel],
                  backing: .buffered, defer: false)
        self.dismiss = dismiss
        isMovableByWindowBackground = true
        isReleasedWhenClosed = false
        let view = MasterView(model: model, dismiss: dismiss) { [weak self] size in
            self?.resize(to: size)
        }
        let host = NSHostingView(rootView: view)
        host.sizingOptions = [.intrinsicContentSize]
        contentView = host
        resize(to: host.fittingSize)
    }

    // Keep the controls anchored when a transcript, approval, or reply changes height.
    private func resize(to size: CGSize) {
        var next = NSRect(origin: frame.origin, size: NSSize(width: ceil(size.width), height: ceil(size.height)))
        if let visible = screen?.visibleFrame {
            next.origin.y = max(visible.minY, min(next.minY, visible.maxY - next.height))
            next.origin.x = max(visible.minX, min(next.minX, visible.maxX - next.width))
        }
        if next != frame { setFrame(next, display: true) }
    }

    override func cancelOperation(_ sender: Any?) { dismiss?() }
}

private struct WindowGrip: NSViewRepresentable {
    final class Handle: NSView {
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
        override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    }

    func makeNSView(context: Context) -> Handle { Handle() }
    func updateNSView(_ view: Handle, context: Context) {}
}

@MainActor struct VoicePanelHeader: View {
    @ObservedObject var model: MasterModel
    let dismiss: () -> Void
    var body: some View {
        ZStack(alignment: .trailing) {
            Capsule().fill(.secondary.opacity(0.5)).frame(width: 44, height: 4)
                .frame(maxWidth: .infinity, minHeight: 24)
                .overlay { WindowGrip().help("Drag to move Bob Master") }
            HStack {
                Button(action: model.toggleConversation) {
                    Label(model.conversation ? (model.muted ? "Paused" : "End call") : "Conversation",
                          systemImage: model.conversation ? "phone.down.fill" : "phone.fill")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(model.conversation ? Color.red : Color.primary)
                        .padding(.horizontal, 9).frame(height: 24)
                        .background(.secondary.opacity(0.12), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(model.reviewingVoice || model.pauseReason != nil || model.pending != nil)
                .help(model.conversation ? "End conversation" : "Keep listening while Bob works")
                Spacer()
                if model.pauseReason != nil {
                    Label("Paused", systemImage: "pause.circle").font(.caption.weight(.medium)).foregroundStyle(.orange)
                } else if model.conversation && model.recording {
                    Label("Live", systemImage: "mic.fill").font(.caption.weight(.medium)).foregroundStyle(.green)
                }
                Button(action: dismiss) {
                    Image(systemName: "xmark").font(.system(size: 11, weight: .semibold))
                        .frame(width: 24, height: 24).background(.secondary.opacity(0.15), in: Circle())
                }
                .buttonStyle(.plain).help("Close Bob Master").accessibilityLabel("Close Bob Master")
            }
        }
    }
}

@MainActor struct MasterVoicePanel: View {
    @ObservedObject var model: MasterModel
    @Binding var typing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 10) {
            control(typing ? "keyboard.chevron.compact.down" : "square.and.pencil", "Type a command") {
                if model.conversation || model.recording || model.openingMic { model.kill() }
                typing.toggle()
            }
            HStack(spacing: 7) {
                control(model.muted ? "mic.slash" : "mic", model.muted ? "Unmute microphone" : "Mute microphone", model.toggleMute)
                Divider().frame(height: 22)
                Button {
                    if model.reviewingVoice { model.recordForReview() }
                    else if model.busy || model.recording || model.openingMic { model.kill() }
                    else { model.startVoiceCommand() }
                } label: {
                    ZStack {
                        Circle().fill(RadialGradient(
                            colors: [Color(red: 0.80, green: 0.92, blue: 1), Color(red: 0.37, green: 0.44, blue: 0.94), Color(red: 0.22, green: 0.23, blue: 0.50)],
                            center: .bottomLeading, startRadius: 1, endRadius: 46
                        ))
                        Circle().strokeBorder(.white.opacity(model.recording ? 0.5 : 0.18), lineWidth: 1)
                        if model.busy || model.openingMic { ProgressView().controlSize(.small).tint(.white) }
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
                .accessibilityLabel(model.reviewingVoice ? "Finish and review" : model.recording || model.openingMic || model.busy ? "Stop Bob Master" : "Start listening")
                .help(model.reviewingVoice ? "Finish and review" : model.recording || model.openingMic || model.busy ? "Stop Bob Master" : "Start listening")
                Divider().frame(height: 22)
                control("record.circle", "Record for review (⌃⌥R)", model.recordForReview)
                    .disabled(model.busy || model.reviewingVoice)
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
