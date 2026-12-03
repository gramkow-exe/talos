import SwiftUI
import WebKit

/// Excalidraw-style whiteboard (bundled Excalidraw, MIT) stored as a note of kind "drawing".
/// The scene JSON is the note body; a PNG preview is kept as the attachment "preview.png" so notes can embed it with ![[Título]].
struct DrawingEditor: View {
    @Environment(AppState.self) private var state
    let note: Note
    @Binding var title: String
    var onTitleCommit: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "scribble.variable").foregroundStyle(.purple)
                TextField("Título do desenho", text: $title)
                    .textFieldStyle(.plain)
                    .font(.system(size: 22, weight: .bold))
                    .onSubmit(onTitleCommit)
                    .onChange(of: title) { _, _ in onTitleCommit() }
                Spacer()
                Text("Embuta numa nota com ![[\(title)]]").font(.caption).foregroundStyle(.tertiary).textSelection(.enabled)
            }
            .padding(.horizontal, 20).padding(.vertical, 12)
            Divider()
            if let url = DrawingWeb.indexURL {
                DrawingWeb(noteId: note.id, scene: note.body, indexURL: url, brain: state.brain)
            } else {
                EmptyState(icon: "exclamationmark.triangle", title: "Editor de desenho não encontrado",
                           message: "Gere o bundle com: npm run build -w @talos/draw-web e recompile o app (npm run mac:build).")
            }
        }
    }
}

struct DrawingWeb: NSViewRepresentable {
    let noteId: String
    let scene: String
    let indexURL: URL
    let brain: BrainState
    @Environment(\.colorScheme) private var colorScheme

    /// Talos.app/Contents/Resources/draw, or the repo build when running from SwiftPM (TALOS_DRAW_DIR).
    static var indexURL: URL? {
        var candidates: [URL] = []
        if let r = Bundle.main.resourceURL { candidates.append(r.appendingPathComponent("draw/index.html")) }
        if let d = ProcessInfo.processInfo.environment["TALOS_DRAW_DIR"] { candidates.append(URL(fileURLWithPath: d).appendingPathComponent("index.html")) }
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../packages/draw-web/dist/index.html").standardized
        candidates.append(repo)
        return candidates.first { FileManager.default.fileExists(atPath: $0.path) }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.add(context.coordinator, name: "talos")
        cfg.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")
        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.setValue(false, forKey: "drawsBackground")
        context.coordinator.webView = wv
        wv.loadFileURL(indexURL, allowingReadAccessTo: indexURL.deletingLastPathComponent())
        return wv
    }

    func updateNSView(_ wv: WKWebView, context: Context) {
        context.coordinator.parent = self
        wv.evaluateJavaScript("window.talosTheme && window.talosTheme('\(colorScheme == .dark ? "dark" : "light")')")
    }

    static func dismantleNSView(_ wv: WKWebView, coordinator: Coordinator) {
        wv.configuration.userContentController.removeScriptMessageHandler(forName: "talos")
        coordinator.flush()
    }

    @MainActor
    final class Coordinator: NSObject, WKScriptMessageHandler {
        var parent: DrawingWeb
        weak var webView: WKWebView?
        private var pendingScene: String?
        private var saveTask: Task<Void, Never>?

        init(_ p: DrawingWeb) { parent = p }

        func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
            switch type {
            case "ready":
                let json = (try? JSONSerialization.data(withJSONObject: [parent.scene], options: [.fragmentsAllowed]))
                    .flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
                let theme = parent.colorScheme == .dark ? "dark" : "light"
                webView?.evaluateJavaScript("window.talosLoad(\(json)[0], '\(theme)')")
            case "change":
                guard let scene = body["scene"] as? String else { return }
                pendingScene = scene
                saveTask?.cancel()
                saveTask = Task { [weak self] in
                    try? await Task.sleep(for: .milliseconds(400))
                    guard !Task.isCancelled else { return }
                    self?.flush()
                }
            case "preview":
                guard let b64 = body["png"] as? String, let data = Data(base64Encoded: b64) else { return }
                let brain = parent.brain, id = parent.noteId
                Task {
                    let payload: [String: JSONValue] = ["name": .string("preview.png"), "base64": .string(data.base64EncodedString()), "replace": .bool(true)]
                    _ = try? await brain.client.send("POST", "/notes/\(id)/attachments", body: payload)
                }
            case "log":
                AppLog.write("draw: \(body["text"] as? String ?? "")")
            default: break
            }
        }

        func flush() {
            guard let scene = pendingScene else { return }
            pendingScene = nil
            let brain = parent.brain, id = parent.noteId
            Task { _ = try? await brain.saveNote(id: id, body: scene) }
        }
    }
}
