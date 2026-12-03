import SwiftUI
import AppKit

/// A run's result in its own large window, with zoom (⌘+ / ⌘- / ⌘0). Opened from "Expandir" on a result.
struct RunResultWindow: View {
    let runId: String
    @Environment(AppState.self) private var state
    @AppStorage("resultZoom") private var zoom: Double = 1.0
    @State private var contentHeight: CGFloat = 0

    private static let steps: [Double] = [0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0]
    private var run: Run? { state.runDetails[runId] }

    private func step(_ dir: Int) {
        let s = Self.steps
        if dir > 0 { zoom = s.first(where: { $0 > zoom + 0.001 }) ?? s.last! }
        else { zoom = s.last(where: { $0 < zoom - 0.001 }) ?? s.first! }
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            if let run {
                GeometryReader { geo in
                    let z = CGFloat(zoom)
                    // Content width before scaling: fills the window, but lines stay readable.
                    let w = max(min(geo.size.width / z, 900), 200)
                    ScrollView {
                        RunResultView(run: run, expandable: false)
                            .padding(.horizontal, 32).padding(.vertical, 24)
                            .frame(width: w, alignment: .topLeading)
                            .background(GeometryReader { g in Color.clear.preference(key: ResultHeightKey.self, value: g.size.height) })
                            .scaleEffect(z, anchor: .topLeading)
                            .frame(width: w * z, height: contentHeight * z, alignment: .topLeading)
                            .frame(maxWidth: .infinity)
                    }
                    .onPreferenceChange(ResultHeightKey.self) { contentHeight = $0 }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(minWidth: 600, minHeight: 400)
        .navigationTitle(run.map { "\($0.flowName) — Resultado" } ?? "Resultado")
        .background(MaximizeOnOpen())
        .task(id: state.runEventTick) { _ = await state.loadRun(runId) }
    }

    private var header: some View {
        HStack(spacing: 12) {
            if let run, let f = state.flows.first(where: { $0.id == run.flowId }) {
                let (sym, color) = flowSymbol(f, state)
                IconTile(symbol: sym, color: color, size: 32)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(run?.flowName ?? "").font(.headline)
                if let run { Text(Dates.short(run.createdAt)).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer()
            HStack(spacing: 2) {
                Button { step(-1) } label: { Image(systemName: "minus.magnifyingglass") }
                    .keyboardShortcut("-", modifiers: .command).help("Diminuir (⌘-)")
                Button { zoom = 1 } label: { Text("\(Int((zoom * 100).rounded()))%").monospacedDigit().frame(minWidth: 44) }
                    .keyboardShortcut("0", modifiers: .command).help("Tamanho real (⌘0)")
                Button { step(1) } label: { Image(systemName: "plus.magnifyingglass") }
                    .keyboardShortcut("=", modifiers: .command).help("Aumentar (⌘+)")
                // ⌘+ on keyboards where "+" is its own key.
                Button("") { step(1) }.keyboardShortcut("+", modifiers: .command).hidden().frame(width: 0)
            }
            .buttonStyle(.borderless)
            .padding(.horizontal, 6).padding(.vertical, 4)
            .background(.background.secondary, in: Capsule())
            if let text = run.flatMap(copyText) {
                Button { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(text, forType: .string) } label: { Label("Copiar", systemImage: "doc.on.doc") }
                    .glassButtonStyle()
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
    }

    private func copyText(_ run: Run) -> String? {
        if let e = run.editedResult { return e }
        let o = (run.steps ?? []).last(where: { $0.nodeType.hasPrefix("ai.") && $0.status == "success" })?.output ?? run.output
        guard let o, !o.isNull else { return nil }
        return o.stringValue ?? o["text"]?.stringValue ?? o["message"]?.stringValue ?? o["content"]?.stringValue
    }
}

private struct ResultHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// Grows the window to fill the screen (not macOS full screen) the first time it appears.
private struct MaximizeOnOpen: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView {
        let v = NSView()
        DispatchQueue.main.async {
            guard let w = v.window, let screen = w.screen ?? NSScreen.main else { return }
            w.setFrame(screen.visibleFrame, display: true, animate: false)
        }
        return v
    }
    func updateNSView(_ nsView: NSView, context: Context) {}
}
