import SwiftUI

struct RunRow: View {
    let run: Run
    @Environment(AppState.self) private var state
    var body: some View {
        HStack(spacing: 12) {
            if let f = state.flows.first(where: { $0.id == run.flowId }) {
                let (sym, color) = flowSymbol(f, state)
                IconTile(symbol: sym, color: color, size: 28)
            } else {
                IconTile(symbol: "questionmark", color: .gray, size: 28)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(run.flowName).lineLimit(1)
                HStack(spacing: 6) {
                    Text(triggerLabel(run.trigger)).font(.caption).foregroundStyle(.secondary)
                    if run.trigger.test == true { Chip(text: "teste", color: .blue) }
                    if run.trigger.catchUp == true { Chip(text: "recuperada", color: .yellow) }
                }
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                StatusBadge(status: run.status)
                Text("\(Dates.relative(run.createdAt)) · \(Dates.duration(run.startedAt, run.finishedAt))").font(.caption2).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }
}

func triggerLabel(_ t: TriggerInfo) -> String {
    switch t.type {
    case "manual", "trigger.manual": "Manual"
    case "trigger.schedule": "Agendamento"
    case "trigger.webhook": "Webhook"
    case "trigger.file": "Arquivo"
    case "trigger.system": "Sistema: \(t.payload?["event"]?.stringValue ?? "")"
    case "trigger.flow": "Encadeado"
    case "trigger.github": "GitHub"
    case "trigger.slack": "Slack"
    case "trigger.linear": "Linear"
    case "trigger.poll": "Polling"
    default: t.type
    }
}

struct RunsView: View {
    @Environment(AppState.self) private var state
    @State private var filter = "all"
    @State private var search = ""
    @State private var sort = [KeyPathComparator(\Run.createdAt, order: .reverse)]

    var filtered: [Run] {
        state.runs.filter { r in
            (filter == "all" || r.status == filter || (filter == "active" && r.isActive) || (filter == "test" && r.trigger.test == true))
                && (search.isEmpty || r.flowName.localizedCaseInsensitiveContains(search))
        }.sorted(using: sort)
    }

    var body: some View {
        @Bindable var state = state
        Table(filtered, selection: $state.selectedRunId, sortOrder: $sort) {
            TableColumn("Status", value: \.status) { r in StatusBadge(status: r.status) }
                .width(min: 100, ideal: 110, max: 130)
            TableColumn("Automação", value: \.flowName) { r in
                HStack(spacing: 8) {
                    if let f = state.flows.first(where: { $0.id == r.flowId }) {
                        let (sym, color) = flowSymbol(f, state)
                        IconTile(symbol: sym, color: color, size: 20)
                    }
                    Text(r.flowName).lineLimit(1)
                }
            }
            TableColumn("Gatilho") { r in
                HStack(spacing: 4) {
                    Text(triggerLabel(r.trigger)).foregroundStyle(.secondary)
                    if r.trigger.test == true { Chip(text: "teste", color: .blue) }
                    if r.trigger.catchUp == true { Chip(text: "recuperada", color: .yellow) }
                }
            }
            .width(min: 120, ideal: 180)
            TableColumn("Início", value: \.createdAt) { r in Text(Dates.short(r.createdAt)).monospacedDigit().foregroundStyle(.secondary) }
                .width(min: 120, ideal: 150)
            TableColumn("Duração") { r in Text(Dates.duration(r.startedAt, r.finishedAt)).monospacedDigit().foregroundStyle(.secondary) }
                .width(min: 60, ideal: 80)
        }
        .tableStyle(.inset(alternatesRowBackgrounds: true))
        .overlay {
            if filtered.isEmpty {
                ContentUnavailableView("Nenhuma execução", systemImage: "clock.arrow.circlepath",
                                       description: Text("Quando um agente rodar (ou você usar “Executar agora”), ele aparece aqui com cada passo, entrada, saída e log."))
            }
        }
        .inspector(isPresented: Binding(get: { state.selectedRunId != nil }, set: { if !$0 { state.selectedRunId = nil } })) {
            Group {
                if let id = state.selectedRunId { RunDetailView(runId: id).id(id) }
            }
            .inspectorColumnWidth(min: 380, ideal: 480, max: 720)
        }
        .searchable(text: $search, placement: .toolbar, prompt: "Buscar execuções")
        .navigationTitle("Execuções")
        .toolbar {
            ToolbarItem(placement: .principal) {
                Picker("Filtro", selection: $filter) {
                    Text("Todas").tag("all"); Text("Ativas").tag("active"); Text("Sucesso").tag("success")
                    Text("Erro").tag("error"); Text("Testes").tag("test")
                }.pickerStyle(.segmented)
            }
            ToolbarItemGroup(placement: .primaryAction) {
                Button { Task { await state.refreshRuns() } } label: { Label("Atualizar", systemImage: "arrow.clockwise") }
                Button(role: .destructive) {
                    state.perform("Histórico limpo") { try await state.client.send("DELETE", "/runs"); await state.refreshRuns() }
                } label: { Label("Limpar histórico", systemImage: "trash") }
            }
        }
    }
}

struct RunDetailView: View {
    let runId: String
    @Environment(AppState.self) private var state

    var run: Run? { state.runDetails[runId] }

    var body: some View {
        PageScroll {
            if let run {
                VStack(alignment: .leading, spacing: 16) {
                    HStack(alignment: .top, spacing: 12) {
                        if let f = state.flows.first(where: { $0.id == run.flowId }) {
                            let (sym, color) = flowSymbol(f, state)
                            IconTile(symbol: sym, color: color, size: 44)
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            Text(run.flowName).font(.title2.weight(.semibold))
                            HStack(spacing: 6) {
                                StatusBadge(status: run.status)
                                Chip(text: triggerLabel(run.trigger), symbol: "bolt")
                                if run.trigger.test == true { Chip(text: "teste", color: .blue) }
                            }
                        }
                        Spacer()
                    }

                    LabeledContent("Início", value: Dates.short(run.createdAt))
                    LabeledContent("Duração", value: Dates.duration(run.startedAt, run.finishedAt))
                    if run.trigger.catchUp == true {
                        Label("Execução perdida recuperada — prevista para \(Dates.short(run.trigger.scheduledFor))", systemImage: "clock.badge.exclamationmark")
                            .font(.callout).foregroundStyle(.yellow)
                    }

                    HStack {
                        if run.isActive {
                            Button(role: .destructive) { state.perform("Cancelando…") { try await state.client.send("POST", "/runs/\(run.id)/cancel") } } label: { Label("Cancelar", systemImage: "stop.fill") }
                        } else {
                            Button { state.perform("Executando de novo") { let r: Run = try await state.client.request("POST", "/runs/\(run.id)/retry"); state.selectedRunId = r.id } } label: { Label("Executar de novo", systemImage: "arrow.clockwise") }
                                .prominentStyle()
                        }
                        Button { state.openEditor(run.flowId) } label: { Label("Abrir no editor", systemImage: "point.3.connected.trianglepath.dotted") }
                            .glassButtonStyle()
                    }

                    if let err = run.error {
                        Label(err, systemImage: "xmark.octagon.fill").foregroundStyle(.red).textSelection(.enabled)
                            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                            .background(.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                    }

                    if !run.isActive {
                        Text("Resultado").font(.headline)
                        RunResultView(run: run)
                        if let out = run.output, !out.isNull {
                            DisclosureGroup("JSON bruto") { CodeBlock(text: out.prettyJSON) }
                                .font(.callout).foregroundStyle(.secondary)
                        }
                    }
                    Text("Passos").font(.headline).padding(.top, 4)
                    VStack(alignment: .leading, spacing: 0) {
                        let steps = run.steps ?? []
                        ForEach(Array(steps.enumerated()), id: \.element.id) { i, s in
                            StepTimelineRow(step: s, isLast: i == steps.count - 1)
                        }
                    }

                }
                .padding(20)
            } else {
                ProgressView().padding(40)
            }
        }
        .task(id: state.runEventTick) {
            if let r = await state.loadRun(runId), r.isUnseen || state.runs.first(where: { $0.id == runId })?.isUnseen == true { state.markSeen(runId) }
        }
    }
}

/// The presentable result of a run: what the "Mostrar resultado" window showed, else the agent's
/// response, else the final output — plus screenshots and files the run produced.
struct RunResultView: View {
    let run: Run
    /// Shows "Expandir" (opens the result in its own window with zoom). Off inside that window.
    var expandable = true
    @Environment(AppState.self) private var state
    @Environment(\.openWindow) private var openWindow
    @State private var resultApproval: Approval?
    @State private var editing = false
    @State private var draft = ""
    @State private var saving = false

    private var steps: [RunStep] { run.steps ?? [] }

    private var agentOutput: JSONValue? {
        guard let step = steps.last(where: { $0.nodeType.hasPrefix("ai.") && $0.status == "success" }), var out = step.output else { return nil }
        // Older runs stored the agent's narration + answer together: keep what follows the last tool call.
        if out["transcript"] == nil, let log = step.log, let r = log.range(of: "🔧", options: .backwards),
           let nl = log[r.upperBound...].firstIndex(of: "\n") {
            let tail = log[log.index(after: nl)...].split(separator: "\n", omittingEmptySubsequences: false)
                .filter { !$0.hasPrefix("[stderr]") }.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if tail.count > 20, case .object(var o) = out { o["text"] = .string(tail); out = .object(o) }
        }
        return out
    }

    private var images: [String] {
        var out: [String] = []
        if let p = resultApproval?.fields.first(where: { $0.key == "image" })?.label { out.append(p) }
        for s in steps {
            for v in s.output?["screenshots"]?.arrayValue ?? [] { if let p = v.stringValue, !out.contains(p) { out.append(p) } }
        }
        return out.filter { FileManager.default.fileExists(atPath: ($0 as NSString).expandingTildeInPath) }
    }

    private var files: [String] {
        steps.filter { $0.nodeType == "system.file" && $0.status == "success" }
            .compactMap { $0.output?["path"]?.stringValue }
            .reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
    }

    /// The text shown as the result before any edit — the starting point for editing.
    private var originalText: String {
        if let a = resultApproval, !a.message.isEmpty { return a.message }
        let o = agentOutput ?? run.output
        guard let o, !o.isNull else { return "" }
        return o.stringValue ?? o["text"]?.stringValue ?? o["message"]?.stringValue ?? o["content"]?.stringValue ?? ""
    }

    private func saveEdit(_ text: String?) {
        saving = true
        state.perform(text == nil ? "Resultado original restaurado" : "Resultado salvo") {
            defer { saving = false }
            let body: [String: JSONValue] = ["editedResult": text.map { .string($0) } ?? .null]
            let r: Run = try await state.client.request("PATCH", "/runs/\(run.id)", body: body)
            state.runDetails[run.id] = r
            editing = false
        }
    }

    @ViewBuilder private var editBar: some View {
        if !run.isActive {
            HStack(spacing: 8) {
                if editing {
                    Button("Cancelar") { editing = false }
                        .keyboardShortcut(.cancelAction)
                    Button { saveEdit(draft) } label: { Label("Salvar", systemImage: "checkmark") }
                        .prominentStyle().keyboardShortcut("s", modifiers: .command).disabled(saving)
                } else {
                    if run.editedResult != nil {
                        Chip(text: "editado", symbol: "pencil")
                            .help(run.editedAt.map { "Editado em \(Dates.short($0))" } ?? "Editado")
                    }
                    Spacer()
                    if run.editedResult != nil {
                        Button { saveEdit(nil) } label: { Label("Restaurar original", systemImage: "arrow.uturn.backward") }
                            .buttonStyle(.borderless).disabled(saving)
                    }
                    Button {
                        draft = run.editedResult ?? originalText
                        editing = true
                    } label: { Label("Editar", systemImage: "pencil") }
                        .glassButtonStyle()
                    if expandable {
                        Button { openWindow(id: "run-result", value: run.id) } label: { Label("Expandir", systemImage: "arrow.up.left.and.arrow.down.right") }
                            .glassButtonStyle().help("Abrir o resultado em janela inteira, com zoom")
                    }
                }
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            editBar
            if editing {
                TextEditor(text: $draft)
                    .font(.system(.body, design: .monospaced))
                    .scrollContentBackground(.hidden)
                    .padding(8)
                    .frame(minHeight: 320)
                    .background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                Text("Markdown: **negrito**, `código`, listas com -, títulos com #.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            ForEach(images, id: \.self) { p in
                if let img = NSImage(contentsOfFile: (p as NSString).expandingTildeInPath) {
                    ResultImage(image: img, path: (p as NSString).expandingTildeInPath)
                }
            }
            if editing {
                EmptyView()
            } else if let edited = run.editedResult {
                RichText(text: edited)
            } else if let a = resultApproval, !a.message.isEmpty {
                RichText(text: a.message)
            } else if let o = agentOutput {
                RichOutput(output: o)
            } else if let o = run.output, !o.isNull, images.isEmpty || o["text"] != nil || o["blocks"] != nil {
                RichOutput(output: o)
            } else if !run.isActive && images.isEmpty && files.isEmpty {
                Text("Sem saída").foregroundStyle(.secondary)
            }
            if !files.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Arquivos gerados").font(.caption.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
                    ForEach(files, id: \.self) { f in
                        let full = (f as NSString).expandingTildeInPath
                        HStack(spacing: 10) {
                            Image(nsImage: NSWorkspace.shared.icon(forFile: full)).resizable().frame(width: 22, height: 22)
                            Text((f as NSString).lastPathComponent).lineLimit(1)
                            Text((f as NSString).deletingLastPathComponent.replacingOccurrences(of: NSHomeDirectory(), with: "~"))
                                .font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                            Spacer()
                            Button("Abrir") { NSWorkspace.shared.open(URL(fileURLWithPath: full)) }
                            Button { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: full)]) } label: { Image(systemName: "folder") }
                                .help("Mostrar no Finder")
                        }
                        .buttonStyle(.borderless)
                        .padding(10)
                        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
            }
        }
        .onChange(of: run.id) { editing = false }
        .task(id: "\(run.id)-\(run.status)") {
            guard steps.contains(where: { $0.nodeType == "human.result" }) else { resultApproval = nil; return }
            let list: [Approval] = (try? await state.client.request("GET", "/approvals")) ?? []
            resultApproval = list.first { $0.runId == run.id && $0.kind == "result" }
        }
    }
}
