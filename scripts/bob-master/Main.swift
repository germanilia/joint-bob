import AppKit
import ApplicationServices
import AVFoundation
import Speech
import SwiftUI

@MainActor final class MasterModel: ObservableObject {
    @Published var draft = ""
    @Published var result = ""
    @Published var status = "Ready"
    @Published var hotKeyWarning = ""
    @Published var permissionStatus = ""
    @Published var recording = false
    @Published var muted = false
    @Published var busy = false
    @Published var pending: Step?
    @Published var voiceEnabled = false
    @Published var workflowName = ""
    @Published var lastRun: [Step] = []
    private var config: MasterConfig?
    private var history: [MasterRequest.Message] = []
    private var turn: Task<Void, Never>?
    private var loading: Task<Void, Never>?
    private var approval: CheckedContinuation<Bool, Never>?
    private var voiceSession = UUID()
    private var recognition: SFSpeechRecognitionTask?
    private var audioRequest: SFSpeechAudioBufferRecognitionRequest?
    private let engine = AVAudioEngine()
    private let speaker = AVSpeechSynthesizer()
    private let bridge: MasterBridge
    private let bobURL: URL
    var onConfig: ((MasterConfig) -> Void)?

    init(bridge: MasterBridge, bobURL: URL) {
        self.bridge = bridge
        self.bobURL = bobURL
    }

    func refresh() {
        guard loading == nil else { return }
        loading = Task {
            defer { loading = nil }
            do { try await refreshConfig() }
            catch { if turn == nil { status = error.localizedDescription } }
        }
    }

    private func refreshConfig() async throws {
        guard let settings = try await bridge.request(.init(op: "config")).config else {
            throw MasterError("Bob Master settings are unavailable.")
        }
        config = settings
        voiceEnabled = settings.voice != "off"
        if !voiceEnabled { stopVoice() }
        onConfig?(settings)
    }

    func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, turn == nil else { return }
        guard text.count <= 4_000 else { status = "Use 4,000 characters or fewer."; return }
        stopVoice()
        speaker.stopSpeaking(at: .immediate)
        draft = ""
        result = ""
        busy = true
        status = "Working…"
        turn = Task { await handle(text) }
    }

    private func handle(_ text: String) async {
        defer { turn = nil; busy = false }
        do {
            let response = try await bridge.request(.init(op: "plan", text: text, history: history))
            let desktop = Desktop(bobURL: bobURL, allowedApps: response.config?.allowedApps ?? [])
            var lines = [response.reply].compactMap { $0 }
            for step in response.steps ?? [] {
                try Task.checkCancellation()
                lines.append(try await desktop.execute(step, approve: approve))
                result = lines.joined(separator: "\n")
            }
            try Task.checkCancellation()
            result = lines.joined(separator: "\n")
            if let steps = response.steps, !steps.isEmpty { lastRun = steps }
            history += [.init(role: "user", text: String(text.prefix(1_000))), .init(role: "assistant", text: String(result.prefix(1_000)))]
            history = Array(history.suffix(8))
            status = "Ready"
            if config?.speak == true, !result.isEmpty {
                let speech = AVSpeechUtterance(string: result)
                speech.voice = config.flatMap { AVSpeechSynthesisVoice(language: $0.language) }
                speaker.speak(speech)
            }
        } catch is CancellationError {
            status = "Stopped"
        } catch {
            if !Task.isCancelled { status = error.localizedDescription }
        }
    }

    func remember() {
        let name = workflowName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !lastRun.isEmpty, turn == nil else { return }
        busy = true
        turn = Task {
            defer { turn = nil; busy = false }
            do {
                let response = try await bridge.request(.init(op: "remember", text: name, steps: lastRun))
                status = response.reply ?? "Workflow saved"
                workflowName = ""
            } catch {
                if !Task.isCancelled { status = error.localizedDescription }
            }
        }
    }

    private func approve(_ step: Step) async -> Bool {
        if Task.isCancelled { return false }
        return await withCheckedContinuation { continuation in
            approval = continuation
            pending = step
        }
    }

    func resolveApproval(_ approved: Bool) {
        let continuation = approval
        approval = nil
        pending = nil
        continuation?.resume(returning: approved)
    }

    func kill() {
        turn?.cancel()
        resolveApproval(false)
        stopVoice()
        speaker.stopSpeaking(at: .immediate)
        status = "Stopped"
    }

    func toggleMute() {
        muted.toggle()
        if muted { stopVoice() }
        if !busy { status = muted ? "Microphone muted" : "Ready" }
    }

    func toggleRecording() {
        if recording { finishVoice(); return }
        if muted || !voiceEnabled || busy { return }
        stopVoice()
        speaker.stopSpeaking(at: .immediate)
        let session = voiceSession
        Task { await beginVoice(session) }
    }

    private func beginVoice(_ session: UUID) async {
        let permission = await AVCaptureDevice.requestAccess(for: .audio)
        guard session == voiceSession else { return }
        let authorized = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
        }
        guard session == voiceSession else { return }
        guard permission, authorized else { status = "Allow Microphone and Speech Recognition in System Settings."; return }
        guard let settings = config, let recognizer = SFSpeechRecognizer(locale: Locale(identifier: settings.language)),
              recognizer.isAvailable else { status = "Speech recognition is unavailable for this language."; return }
        if settings.voice == "on-device" && !recognizer.supportsOnDeviceRecognition {
            status = "On-device speech recognition is unavailable for this language."
            return
        }
        do { try startVoice(recognizer, session: session, local: settings.voice == "on-device") }
        catch { stopVoice(); status = "Could not start the microphone." }
    }

    private func startVoice(_ recognizer: SFSpeechRecognizer, session: UUID, local: Bool) throws {
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = local
        audioRequest = request
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0 else { throw MasterError("No microphone input.") }
        let prefix = draft.isEmpty ? "" : draft + " "
        input.installTap(onBus: 0, bufferSize: 1_024, format: format) { buffer, _ in request.append(buffer) }
        recording = true
        recognition = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let transcript = result?.bestTranscription.formattedString
            let finished = result?.isFinal == true || error != nil
            Task { @MainActor in
                guard let self, self.voiceSession == session else { return }
                if let transcript { self.draft = prefix + transcript }
                if finished {
                    self.stopVoice()
                    self.status = "Review the transcript, then send."
                }
            }
        }
        try engine.start()
        status = "Listening…"
    }

    private func finishVoice() {
        if recording { engine.stop(); engine.inputNode.removeTap(onBus: 0) }
        recording = false
        audioRequest?.endAudio()
        status = "Review the transcript, then send."
    }

    private func stopVoice() {
        voiceSession = UUID()
        if recording { engine.stop(); engine.inputNode.removeTap(onBus: 0) }
        recording = false
        audioRequest?.endAudio()
        audioRequest = nil
        recognition?.cancel()
        recognition = nil
    }

    func checkPermissions() {
        let microphone = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        let speech = SFSpeechRecognizer.authorizationStatus() == .authorized
        permissionStatus = "Microphone \(microphone ? "allowed" : "needed") · Speech \(speech ? "allowed" : "needed") · Accessibility \(AXIsProcessTrusted() ? "allowed" : "needed")"
    }

    func requestAccessibility() {
        let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
        _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
        checkPermissions()
    }
}

@MainActor struct MasterView: View {
    @ObservedObject var model: MasterModel
    @FocusState private var focus: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Bob Master").font(.headline)
                Spacer()
                Text(model.status).foregroundStyle(.secondary)
            }
            if !model.hotKeyWarning.isEmpty { Text(model.hotKeyWarning).foregroundStyle(.orange).font(.caption) }
            if !model.result.isEmpty {
                ScrollView { Text(model.result).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
                    .frame(maxHeight: 120)
            }
            if let pending = model.pending {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Allow \(pending.kind) in \(pending.target)?").fontWeight(.semibold)
                    ScrollView {
                        Text([pending.control, pending.value].compactMap { $0 }.map { String(reflecting: $0) }.joined(separator: " · "))
                            .textSelection(.enabled)
                    }.frame(maxHeight: 130)
                    HStack {
                        Button("Cancel action") { model.resolveApproval(false) }
                        Button("Allow once") { model.resolveApproval(true) }
                    }
                }.padding(8)
            }
            HStack {
                TextField("Type a command", text: $model.draft).focused($focus).onSubmit(model.send)
                Button("Send", action: model.send).disabled(model.busy || model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            HStack {
                Button(model.recording ? "Finish dictation" : "Dictate", action: model.toggleRecording)
                    .disabled(model.muted || model.busy || !model.voiceEnabled)
                Button(model.muted ? "Unmute" : "Mute", action: model.toggleMute)
                Button("Stop", action: model.kill)
                Spacer()
                Button("Permissions", action: model.checkPermissions)
            }
            if !model.lastRun.isEmpty {
                HStack {
                    TextField("Name the last run", text: $model.workflowName)
                    Button("Save as workflow", action: model.remember)
                        .disabled(model.busy || model.workflowName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            if !model.permissionStatus.isEmpty {
                HStack {
                    Text(model.permissionStatus).font(.caption)
                    Button("Request accessibility", action: model.requestAccessibility)
                }
            }
        }
        .padding(16)
        .frame(width: 540, alignment: .leading)
        .onAppear { focus = true }
    }
}

@MainActor final class MasterApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let model: MasterModel
    private let hotKeys = MasterHotKeys()
    private var panel: NSPanel?
    private var statusItem: NSStatusItem?

    private let statusFile: URL

    init(model: MasterModel, dataDirectory: String) {
        self.model = model
        self.statusFile = URL(fileURLWithPath: dataDirectory).appendingPathComponent("bob-master-shortcuts.json")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "Bob"
        let menu = NSMenu()
        for (title, action) in [("Open Bob Master", #selector(show)), ("Mute or unmute microphone", #selector(mute)),
                                ("Stop Bob Master", #selector(stop)), ("Quit Bob Master", #selector(quit))] {
            let entry = NSMenuItem(title: title, action: action, keyEquivalent: "")
            entry.target = self
            menu.addItem(entry)
        }
        item.menu = menu
        statusItem = item
        hotKeys.onPress = { [weak self] id in
            switch id {
            case 1: self?.toggle()
            case 2: self?.mute()
            case 3: self?.stop()
            default: break
            }
        }
        model.onConfig = { [weak self] config in self?.register([config.shortcuts.show, config.shortcuts.mute, config.shortcuts.kill]) }
        register(["ctrl+option+b", "ctrl+option+m", "ctrl+option+escape"])
        show()
    }

    private func register(_ chords: [String]) {
        let failed = hotKeys.configure(chords)
        model.hotKeyWarning = failed.isEmpty ? "" : "Shortcuts unavailable: \(failed.joined(separator: ", ")). Use the Bob menu."
        do {
            let status = try JSONSerialization.data(withJSONObject: ["pid": ProcessInfo.processInfo.processIdentifier, "failed": failed, "show": chords[0]])
            try status.write(to: statusFile, options: .atomic)
        } catch { NSLog("Could not save Bob Master shortcut status: %@", error.localizedDescription) }
    }

    @objc private func toggle() {
        if let panel, panel.isKeyWindow, NSApp.isActive { panel.orderOut(nil); model.kill(); return }
        show()
    }

    @objc private func show() {
        if panel == nil {
            let controller = NSHostingController(rootView: MasterView(model: model))
            let window = NSPanel(contentViewController: controller)
            window.title = "Bob Master"
            window.styleMask = [.titled, .closable, .utilityWindow]
            window.isReleasedWhenClosed = false
            window.isFloatingPanel = true
            window.hidesOnDeactivate = false
            window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            window.delegate = self
            window.center()
            panel = window
        }
        model.refresh()
        NSApplication.shared.activate(ignoringOtherApps: true)
        panel?.orderFrontRegardless()
        panel?.makeKeyAndOrderFront(nil)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        show()
        return true
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool { sender.orderOut(nil); model.kill(); return false }
    @objc private func mute() { model.toggleMute() }
    @objc private func stop() { model.kill() }
    @objc private func quit() { model.kill(); NSApplication.shared.terminate(nil) }
}

@main struct BobMaster {
    @MainActor static func main() {
        let args = CommandLine.arguments
        if args == [args[0], "--self-test"] {
            Task { @MainActor in await selfTest(); exit(0) }
            dispatchMain()
        }
        start(args)
    }

    @MainActor private static func selfTest() async {
        precondition(HotKeyChord.parse("ctrl+option+b") != nil)
        precondition(HotKeyChord.parse("ctrl+option+8") != nil)
        precondition(HotKeyChord.parse("ctrl+option+shift+b") != nil)
        precondition(HotKeyChord.parse("ctrl+ctrl+b") == nil)
        let fixture = URL(fileURLWithPath: "/Applications/Test Player.app")
        precondition(Desktop.matches("test player", app: fixture))
        precondition(!Desktop.matches("test", app: fixture))
        let desktop = Desktop(bobURL: URL(string: "file:///Applications")!, allowedApps: [])
        let restricted = Step(kind: "expect", target: "com.example.fixture", control: "Apply", value: nil, ifMissing: nil)
        do {
            _ = try await desktop.execute(restricted) { _ in preconditionFailure("Invalid request reached approval") }
            preconditionFailure("Expected desktop request to fail")
        } catch { precondition(error.localizedDescription.contains("Settings → Bob Master")) }
        let received = await MasterHotKeys().testEventDelivery()
        precondition(received, "The application must receive its registered shortcut event")
        print("Bob Master native checks passed")
    }

    @MainActor private static func start(_ args: [String]) {
        let defaults = UserDefaults.standard
        let launch = args.count == 5 ? Array(args.dropFirst()) : defaults.stringArray(forKey: "launchConfiguration")
        guard let launch, launch.count == 4, let bobURL = URL(string: launch[2]),
              ["http", "https"].contains(bobURL.scheme ?? ""), bobURL.host != nil,
              bobURL.user == nil, bobURL.password == nil,
              FileManager.default.isExecutableFile(atPath: launch[0]), FileManager.default.isReadableFile(atPath: launch[1]) else {
            let alert = NSAlert()
            alert.messageText = "Open Bob Master from Joint Bob"
            alert.informativeText = "Choose Settings → Bob Master → Open Bob Master to reconnect the companion."
            alert.runModal()
            return
        }
        if args.count == 5 { defaults.set(launch, forKey: "launchConfiguration") }
        let bridge = MasterBridge(node: launch[0], script: launch[1], dataDirectory: launch[3])
        let delegate = MasterApp(model: MasterModel(bridge: bridge, bobURL: bobURL), dataDirectory: launch[3])
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
