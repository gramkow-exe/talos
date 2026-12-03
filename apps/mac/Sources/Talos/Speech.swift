import Foundation
import AVFoundation
import Speech

/// Live dictation (pt-BR, on-device when available) for the chat composer.
@MainActor
@Observable
final class Dictation {
    var isRecording = false
    var transcript = ""
    var level: Float = 0
    var error: String?

    @ObservationIgnored private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "pt-BR"))
    @ObservationIgnored private let engine = AVAudioEngine()
    @ObservationIgnored private var request: SFSpeechAudioBufferRecognitionRequest?
    @ObservationIgnored private var task: SFSpeechRecognitionTask?

    func toggle() { isRecording ? stop() : start() }

    func start() {
        error = nil
        SFSpeechRecognizer.requestAuthorization { status in
            Task { @MainActor in
                guard status == .authorized else { self.error = "Permita o reconhecimento de fala em Ajustes do Sistema → Privacidade → Reconhecimento de Fala."; return }
                AVCaptureDevice.requestAccess(for: .audio) { ok in
                    Task { @MainActor in
                        guard ok else { self.error = "Permita o microfone em Ajustes do Sistema → Privacidade → Microfone."; return }
                        self.begin()
                    }
                }
            }
        }
    }

    private func begin() {
        guard let recognizer, recognizer.isAvailable else { error = "Reconhecimento de fala indisponível agora."; return }
        transcript = ""
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if recognizer.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
        request = req
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            req.append(buffer)
            guard let data = buffer.floatChannelData?[0] else { return }
            let n = Int(buffer.frameLength)
            var sum: Float = 0
            for i in 0..<n { sum += data[i] * data[i] }
            let rms = sqrt(sum / Float(max(n, 1)))
            Task { @MainActor in self?.level = min(1, rms * 12) }
        }
        do {
            engine.prepare()
            try engine.start()
        } catch {
            self.error = "Não foi possível usar o microfone: \(error.localizedDescription)"
            return
        }
        isRecording = true
        task = recognizer.recognitionTask(with: req) { [weak self] result, err in
            Task { @MainActor in
                guard let self else { return }
                if let result { self.transcript = result.bestTranscription.formattedString }
                if err != nil || result?.isFinal == true { if self.isRecording { self.stop() } }
            }
        }
    }

    func stop() {
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        task?.finish()
        request = nil
        task = nil
        isRecording = false
        level = 0
    }
}

/// Reads replies aloud with the system's pt-BR voice.
@MainActor
final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
    static let shared = Speaker()
    private let synth = AVSpeechSynthesizer()
    private(set) var speakingId: String?
    var onChange: (() -> Void)?

    override init() { super.init(); synth.delegate = self }

    func toggle(id: String, text: String) {
        if speakingId == id { synth.stopSpeaking(at: .immediate); speakingId = nil; onChange?(); return }
        synth.stopSpeaking(at: .immediate)
        let u = AVSpeechUtterance(string: Self.plain(text))
        u.voice = AVSpeechSynthesisVoice(language: "pt-BR")
        u.rate = AVSpeechUtteranceDefaultSpeechRate * 1.02
        speakingId = id
        onChange?()
        synth.speak(u)
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.speakingId = nil; self.onChange?() }
    }

    /// Markdown → speakable text (drops code/widget blocks and symbols).
    static func plain(_ md: String) -> String {
        var out: [String] = []
        var inFence = false
        for line in md.components(separatedBy: "\n") {
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix("```") { inFence.toggle(); continue }
            if inFence || t.hasPrefix("|") { continue }
            out.append(t.replacingOccurrences(of: "[!NOTE]", with: "").replacingOccurrences(of: "[!WARNING]", with: "")
                .replacingOccurrences(of: "[!TIP]", with: "").replacingOccurrences(of: "[!IMPORTANT]", with: ""))
        }
        return out.joined(separator: "\n")
            .replacingOccurrences(of: #"[#*_`>]+"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\[([^\]]+)\]\([^)]+\)"#, with: "$1", options: .regularExpression)
    }
}
