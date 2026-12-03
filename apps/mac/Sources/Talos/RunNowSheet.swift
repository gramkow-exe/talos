import SwiftUI

/// "Executar agora": runs any bot/flow immediately, simulating any of its triggers
/// with an example payload (editable), then shows live progress.
struct RunNowSheet: View {
    let flow: Flow
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss

    @State private var triggers: [TestTrigger] = []
    @State private var selected: String = ""
    @State private var payloadText = ""
    @State private var inputValues: Config = [:]
    @State private var payloadError: String?
    @State private var runId: String?
    @State private var starting = false
    @State private var loading = true
    @State private var contentHeight: CGFloat = 120
    /// Header + footer ≈ 150pt; the body scrolls beyond 85% of the screen.
    private var maxBodyHeight: CGFloat { modalHeight(max: 900) - 150 }

    private var trigger: TestTrigger? { triggers.first { $0.nodeId == selected } }
    private var run: Run? {
        guard let id = runId else { return nil }
        return state.runDetails[id] ?? state.runs.first { $0.id == id }
    }

    private var inputFields: [FieldDef] {
        guard let node = flow.nodes.first(where: { $0.id == selected }), node.type == "trigger.manual",
              let arr = node.config["inputFields"]?.arrayValue else { return [] }
        return arr.compactMap { v in
            guard let key = v["key"]?.stringValue else { return nil }
            return FieldDef(key: key, label: v["label"]?.stringValue ?? key, type: v["type"]?.stringValue ?? "string",
                            required: v["required"]?.boolValue, default: nil, options: nil,
                            placeholder: v["placeholder"]?.stringValue, help: nil, integrationTypes: nil, secret: nil)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            PageScroll {
                Group {
                    if let runId { progressContent(runId) } else { setup }
                }
                .background(GeometryReader { g in Color.clear.preference(key: ContentHeightKey.self, value: g.size.height) })
            }
            .frame(maxWidth: .infinity)
            .frame(height: min(contentHeight, maxBodyHeight))
            .onPreferenceChange(ContentHeightKey.self) { h in contentHeight = h }
            Divider()
            footer
        }
        .frame(width: 720)
        .fixedSize(horizontal: false, vertical: true)
        .task { await load() }
    }

    // MARK: Header / footer

    private var header: some View {
        let (sym, color) = flowSymbol(flow, state)
        return HStack(spacing: 12) {
            IconTile(symbol: sym, color: color, size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(runId == nil ? "Executar agora" : (run?.isActive ?? true ? "Executando…" : "Execução concluída"))
                    .font(.title3.weight(.semibold))
                Text(flow.name).foregroundStyle(.secondary)
            }
            Spacer()
            if let run { StatusBadge(status: run.status).font(.body) }
        }
        .padding(20)
    }

    private var footer: some View {
        HStack {
            if let runId {
                Button("Ver execução completa") {
                    state.selectedRunId = runId; state.section = .runs; dismiss()
                }
                Spacer()
                if run?.isActive == true {
                    Button("Cancelar execução", role: .destructive) {
                        state.perform { try await state.client.send("POST", "/runs/\(runId)/cancel") }
                    }
                } else {
                    Button("Executar de novo") { self.runId = nil }
                }
                Button("Fechar") { dismiss() }.keyboardShortcut(.cancelAction)
            } else {
                Button("Cancelar") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                Button { start() } label: {
                    Label("Executar agora", systemImage: "play.fill").padding(.horizontal, 6)
                }
                .prominentStyle()
                .controlSize(.large)
                .keyboardShortcut(.defaultAction)
                .disabled(starting || loading)
            }
        }
        .padding(16)
    }

    // MARK: Setup

    /// Measured (not Form/List) so the sheet can size itself to the content.
    private var setup: some View {
        VStack(alignment: .leading, spacing: 16) {
            if !flow.enabled {
                Label("Este fluxo está pausado. A execução manual funciona mesmo assim; os gatilhos automáticos continuam desligados.", systemImage: "pause.circle")
                    .font(.callout).foregroundStyle(.orange)
            }
            sheetSection("Gatilho") {
                if loading {
                    ProgressView().controlSize(.small)
                } else if triggers.isEmpty {
                    Label("Sem gatilho: começa pelos primeiros nós do fluxo.", systemImage: "arrow.right.circle").foregroundStyle(.secondary)
                } else {
                    Picker("Simular gatilho", selection: $selected) {
                        ForEach(triggers) { t in Label(t.name, systemImage: state.nodeType(t.type)?.icon ?? "bolt").tag(t.nodeId) }
                    }
                    .onChange(of: selected) { _, _ in resetPayload() }
                    if let t = trigger, let def = state.nodeType(t.type) {
                        Text(def.description).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            if !inputFields.isEmpty {
                sheetSection("Entradas") { DynamicForm(fields: inputFields, config: $inputValues, idPrefix: "runnow") }
            } else if trigger != nil {
                sheetSection("Dados do gatilho (exemplo editável)", trailing: AnyView(Button("Restaurar exemplo") { resetPayload() }.buttonStyle(.link).font(.caption))) {
                    BufferedTextEditor(text: $payloadText, monospaced: true, minHeight: 120, maxHeight: 320)
                    if let payloadError { Label(payloadError, systemImage: "exclamationmark.triangle").foregroundStyle(.red).font(.caption) }
                    Text("Os nós recebem isto em {{trigger.…}}. Execuções de teste aparecem no histórico com a etiqueta “teste”.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .padding(20)
    }

    private func sheetSection<C: View>(_ title: String, trailing: AnyView? = nil, @ViewBuilder content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
                Spacer()
                if let trailing { trailing }
            }
            VStack(alignment: .leading, spacing: 8) { content() }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.separator.opacity(0.6), lineWidth: 0.5))
        }
    }

    private func load() async {
        triggers = (try? await state.client.request("GET", "/flows/\(flow.id)/test-info")) ?? []
        selected = triggers.first(where: { $0.type == "trigger.manual" })?.nodeId ?? triggers.first?.nodeId ?? ""
        resetPayload()
        loading = false
    }

    private func resetPayload() {
        payloadError = nil
        payloadText = trigger?.sample.prettyJSON ?? "{}"
        inputValues = [:]
    }

    private func start() {
        var payload: JSONValue?
        if !inputFields.isEmpty {
            payload = .object(inputValues)
        } else if trigger != nil {
            guard let p = JSONValue.parse(payloadText.isEmpty ? "{}" : payloadText) else { payloadError = "JSON inválido"; return }
            payload = p
        }
        starting = true
        Task {
            do {
                let r = try await state.runNow(flow, nodeId: selected.isEmpty ? nil : selected, payload: payload)
                withAnimation(.snappy) { runId = r.id }
            } catch { payloadError = error.localizedDescription }
            starting = false
        }
    }

    // MARK: Live progress

    @ViewBuilder private func progressContent(_ id: String) -> some View {
        Group {
            VStack(alignment: .leading, spacing: 0) {
                let steps = run?.steps ?? []
                if steps.isEmpty { HStack { ProgressView().controlSize(.small); Text("Iniciando…").foregroundStyle(.secondary) }.padding(.vertical, 8) }
                ForEach(Array(steps.enumerated()), id: \.element.id) { i, s in
                    StepTimelineRow(step: s, isLast: i == steps.count - 1 && !(run?.isActive ?? false), compact: true)
                }
                if run?.isActive == true && !steps.isEmpty {
                    HStack(spacing: 10) {
                        ProgressView().controlSize(.small).frame(width: 28)
                        Text(run?.status == "waiting" ? "Aguardando sua resposta…" : "Rodando…").foregroundStyle(.secondary)
                    }.padding(.vertical, 6)
                }
                if let run, !run.isActive {
                    if let err = run.error {
                        Label(err, systemImage: "xmark.octagon.fill").foregroundStyle(.red).textSelection(.enabled)
                            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                            .background(.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 10)).padding(.top, 10)
                    }
                    Text("Resultado").font(.headline).padding(.top, 14).padding(.bottom, 6)
                    RunResultView(run: run)
                }
            }
            .padding(20)
        }
        .task(id: state.runEventTick) {
            // Watching it finish here counts as seen.
            if let r = await state.loadRun(id), !r.isActive { state.markSeen(id) }
        }
    }
}

/// One step in a vertical timeline (used by the run sheet and run details).
struct StepTimelineRow: View {
    let step: RunStep
    var isLast: Bool = false
    var compact: Bool = false
    @Environment(AppState.self) private var state
    @State private var open = false

    var body: some View {
        let def = state.nodeType(step.nodeType)
        let color = statusColor(step.status)
        HStack(alignment: .top, spacing: 12) {
            VStack(spacing: 0) {
                ZStack {
                    Circle().fill(color.opacity(0.15)).frame(width: 28, height: 28)
                    Image(systemName: symbol)
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(color)
                        .symbolEffect(.pulse, isActive: step.status == "running" || step.status == "waiting")
                }
                if !isLast { Rectangle().fill(.separator).frame(width: 1.5).frame(maxHeight: .infinity) }
            }
            .frame(width: 28)

            VStack(alignment: .leading, spacing: 6) {
                Button { withAnimation(.snappy) { open.toggle() } } label: {
                    HStack(spacing: 8) {
                        Image(systemName: def?.icon ?? "square").foregroundStyle(categoryColor(def?.category ?? "")).frame(width: 18)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(step.nodeName).font(.callout.weight(.semibold))
                            Text(def?.label ?? step.nodeType).font(.caption).foregroundStyle(.secondary)
                        }
                        if step.attempt > 1 { Chip(text: "tentativa \(step.attempt)", color: .orange) }
                        if step.stepKey.contains("@") { Chip(text: "item \(step.stepKey.split(separator: ":").last ?? "")") }
                        Spacer()
                        Text(Dates.duration(step.startedAt, step.finishedAt)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if let e = step.error { Text(e).font(.caption).foregroundStyle(.red).textSelection(.enabled) }

                let live = state.liveLogs[step.id] ?? ""
                let log = live.count > (step.log ?? "").count ? live : (step.log ?? "")
                if (open || step.status == "running") && !log.isEmpty {
                    CodeBlock(text: log, maxHeight: compact ? 140 : 220)
                }
                if open {
                    HStack(alignment: .top, spacing: 10) {
                        VStack(alignment: .leading, spacing: 4) { Text("Entrada").font(.caption.weight(.semibold)).foregroundStyle(.secondary); CodeBlock(text: step.input?.prettyJSON ?? "", maxHeight: 180) }
                        VStack(alignment: .leading, spacing: 4) { Text("Saída").font(.caption.weight(.semibold)).foregroundStyle(.secondary); CodeBlock(text: step.output?.prettyJSON ?? "", maxHeight: 180) }
                    }
                }
            }
            .padding(.bottom, 16)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var symbol: String {
        switch step.status {
        case "success": "checkmark"
        case "error": "xmark"
        case "running": "circle.dotted"
        case "waiting": "hourglass"
        case "skipped": "arrow.turn.down.right"
        default: "circle"
        }
    }
}
