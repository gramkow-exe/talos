import SwiftUI

/// Finished runs whose result hasn't been seen yet — an inbox of results.
struct PendingView: View {
    @Environment(AppState.self) private var state
    @State private var expanded: Set<String> = []
    @State private var keep: Set<String> = [] // seen during this visit: stay visible until the page is reopened

    private var shown: [Run] { state.runs.filter { $0.isUnseen || keep.contains($0.id) } }

    var body: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 18) {
                PageHeader(title: "Pendentes", subtitle: "Resultados que você ainda não viu. Abrir um resultado o marca como visto.") {
                    if !state.unseenRuns.isEmpty {
                        Button { keep.formUnion(state.unseenRuns.map(\.id)); state.markAllSeen() } label: { Label("Marcar todos como vistos", systemImage: "checkmark.circle") }
                            .glassButtonStyle()
                    }
                }
                if shown.isEmpty {
                    ContentUnavailableView("Tudo em dia", systemImage: "tray",
                                           description: Text("Quando um agente ou fluxo terminar, o resultado aparece aqui até você ver.\nPara não abrir a janela automaticamente, escolha “Só guardar em Pendentes” no agente."))
                        .frame(minHeight: 360)
                }
                ForEach(shown) { r in
                    PendingCard(run: r, expanded: expanded.contains(r.id), seen: !r.isUnseen,
                                toggle: {
                                    if expanded.contains(r.id) { expanded.remove(r.id) } else { expanded.insert(r.id); keep.insert(r.id); state.markSeen(r.id) }
                                },
                                markSeen: { keep.insert(r.id); state.markSeen(r.id) })
                }
            }
            .padding(28)
            .frame(maxWidth: 1000)
            .frame(maxWidth: .infinity)
        }
        .navigationTitle("Pendentes")
    }
}

struct PendingCard: View {
    let run: Run
    let expanded: Bool
    var seen: Bool = false
    let toggle: () -> Void
    let markSeen: () -> Void
    @Environment(AppState.self) private var state

    var body: some View {
        let detail = state.runDetails[run.id]
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                if let f = state.flows.first(where: { $0.id == run.flowId }) {
                    let (sym, color) = flowSymbol(f, state)
                    IconTile(symbol: sym, color: color, size: 36)
                } else {
                    IconTile(symbol: "sparkles", color: .purple, size: 36)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(run.flowName).font(.headline)
                    HStack(spacing: 6) {
                        StatusBadge(status: run.status)
                        Text("\(triggerLabel(run.trigger)) · \(Dates.relative(run.finishedAt ?? run.createdAt))").font(.caption).foregroundStyle(.secondary)
                        if run.trigger.catchUp == true { Chip(text: "recuperada", color: .yellow) }
                    }
                }
                Spacer()
                Button { state.selectedRunId = run.id; state.section = .runs } label: { Label("Detalhes", systemImage: "list.bullet.rectangle") }
                    .glassButtonStyle()
                if seen {
                    Label("Visto", systemImage: "checkmark.circle.fill").font(.callout).foregroundStyle(.green)
                } else {
                    Button { markSeen() } label: { Label("Marcar como visto", systemImage: "checkmark") }
                        .prominentStyle()
                }
            }

            if let d = detail {
                if let err = d.error {
                    Label(err, systemImage: "xmark.octagon.fill").font(.callout).foregroundStyle(.red).lineLimit(expanded ? nil : 2)
                }
                if expanded {
                    RunResultView(run: d)
                } else {
                    Text(preview(d)).font(.callout).foregroundStyle(.secondary).lineLimit(3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                Button(expanded ? "Recolher" : "Ver resultado") { withAnimation(.snappy) { toggle() } }
                .buttonStyle(.link).font(.callout)
            } else {
                ProgressView().controlSize(.small)
            }
        }
        .card(padding: 16, cornerRadius: 16)
        .opacity(seen && !expanded ? 0.6 : 1)
        .task { if state.runDetails[run.id] == nil { _ = await state.loadRun(run.id) } }
    }

    /// One-paragraph plain preview of the result.
    private func preview(_ r: Run) -> String {
        let steps = r.steps ?? []
        let text = steps.last(where: { $0.nodeType.hasPrefix("ai.") && $0.status == "success" })?.output?["text"]?.stringValue
            ?? r.output?["text"]?.stringValue ?? r.output?.stringValue
        if let t = text {
            return Speaker.plain(t).replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces)
        }
        if let files = steps.last(where: { $0.nodeType == "system.file" })?.output?["path"]?.stringValue { return "Arquivo gerado: \(files)" }
        if steps.contains(where: { $0.output?["screenshots"] != nil }) { return "Captura de tela disponível" }
        return r.status == "error" ? "" : "Concluído"
    }
}
