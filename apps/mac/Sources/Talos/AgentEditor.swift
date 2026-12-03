import SwiftUI

/// An agent is a linear flow: triggers → (approval?) → one AI node → outputs.
struct AgentShape: Equatable {
    var triggers: [FlowNode]
    var approval: FlowNode?
    var ai: FlowNode
    var outputs: [FlowNode]

    static let outputTypes = ["human.notify", "human.result", "system.file", "output.slack", "output.email"]
    static let aiTypes = ["ai.claude", "ai.cursor", "ai.grok"]

    /// nil when the flow was customized beyond the agent shape (then it opens in the canvas).
    static func from(_ f: Flow) -> AgentShape? {
        let ais = f.nodes.filter { $0.type.hasPrefix("ai.") }
        guard ais.count == 1, let ai = ais.first else { return nil }
        let approvals = f.nodes.filter { $0.type == "human.approval" }
        guard approvals.count <= 1 else { return nil }
        var triggers: [FlowNode] = [], outputs: [FlowNode] = []
        for n in f.nodes where n.id != ai.id && n.type != "human.approval" {
            if n.type.hasPrefix("trigger.") { triggers.append(n) }
            else if outputTypes.contains(n.type) { outputs.append(n) }
            else { return nil }
        }
        return AgentShape(triggers: triggers, approval: approvals.first, ai: ai, outputs: outputs)
    }

    /// Rebuilds nodes, edges and a tidy layout.
    func apply(to base: Flow) -> Flow {
        var f = base
        var nodes: [FlowNode] = []
        var edges: [FlowEdge] = []
        func edge(_ a: FlowNode, _ b: FlowNode, _ port: String = "out") { edges.append(FlowEdge(id: "e_\(a.id)_\(b.id)", from: a.id, fromPort: port, to: b.id)) }
        let midY = 220.0
        for (i, t) in triggers.enumerated() {
            var t = t; t.position = .init(x: 60, y: midY + (Double(i) - Double(triggers.count - 1) / 2) * 130); nodes.append(t)
        }
        var x = 360.0
        var ai = ai
        if var ap = approval {
            ap.position = .init(x: x, y: midY); nodes.append(ap); x += 300
            for t in triggers { edge(t, ap) }
            ai.position = .init(x: x, y: midY); nodes.append(ai)
            edge(ap, ai, "approved")
        } else {
            ai.position = .init(x: x, y: midY); nodes.append(ai)
            for t in triggers { edge(t, ai) }
        }
        x += 320
        for (i, o) in outputs.enumerated() {
            var o = o; o.position = .init(x: x, y: midY + (Double(i) - Double(outputs.count - 1) / 2) * 130); nodes.append(o)
            edge(ai, o)
        }
        f.nodes = nodes
        f.edges = edges
        return f
    }
}

func newNodeId() -> String { "n_" + String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(8)).lowercased() }

@MainActor
func defaultConfig(_ type: String, _ state: AppState) -> Config {
    var c: Config = [:]
    for f in state.nodeType(type)?.fields ?? [] { if let d = f.default { c[f.key] = d } }
    return c
}

// MARK: - Screen

struct AgentEditorView: View {
    let flowId: String
    @Environment(AppState.self) private var state
    @State private var flow: Flow?
    @State private var saved: Flow?
    @State private var shape: AgentShape?
    @State private var loadError: String?

    var body: some View {
        Group {
            if let flow, let shape {
                AgentForm(flow: Binding(get: { self.flow ?? flow }, set: { self.flow = $0 }),
                          shape: Binding(get: { self.shape ?? shape }, set: { self.shape = $0 }),
                          saved: Binding(get: { self.saved ?? flow }, set: { self.saved = $0 }))
            } else if flow != nil {
                FlowEditorView(flowId: flowId) // customized beyond the agent shape → canvas
            } else if let loadError {
                EmptyState(icon: "exclamationmark.triangle", title: "Não foi possível abrir", message: loadError, action: ("Voltar", { state.editingFlowId = nil }))
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task {
            do {
                let f: Flow = try await state.client.request("GET", "/flows/\(flowId)")
                flow = f; saved = f; shape = AgentShape.from(f)
            } catch { loadError = error.localizedDescription }
        }
    }
}

struct AgentForm: View {
    @Binding var flow: Flow
    @Binding var shape: AgentShape
    @Binding var saved: Flow
    @Environment(AppState.self) private var state
    @State private var showLeave = false
    @State private var openTrigger: String?

    private var built: Flow { shape.apply(to: flow) }
    private var dirty: Bool {
        let b = built
        return b.nodes != saved.nodes || b.edges != saved.edges || b.name != saved.name || b.description != saved.description
            || b.enabled != saved.enabled || b.settings != saved.settings
    }

    var body: some View {
        VStack(spacing: 0) {
            AgentPipeline(shape: shape).padding(.horizontal, 24).padding(.top, 18).padding(.bottom, 8)
            Form {
                identity
                whenSection
                whatSection
                completionSection
                resultSection
                advancedSection
                recentSection
            }
            .formStyle(.grouped)
        }
        .navigationTitle(flow.name)
        .navigationSubtitle(dirty ? "Alterações não salvas" : (flow.enabled ? "Ativo" : "Pausado"))
        .toolbar { toolbar }
        .alert("Descartar alterações?", isPresented: $showLeave) {
            Button("Descartar", role: .destructive) { state.editingFlowId = nil }
            Button("Salvar") { Task { if await save() { state.editingFlowId = nil } } }
            Button("Cancelar", role: .cancel) {}
        }
        .onAppear {
            state.editorCloser = {
                if dirty { _ = await save(quiet: true) }
            }
        }
        .onDisappear { state.editorCloser = nil }
    }

    // MARK: Toolbar

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .navigation) {
            Button { if dirty { showLeave = true } else { state.editingFlowId = nil } } label: { Label("Voltar", systemImage: "chevron.backward") }
        }
        ToolbarItemGroup(placement: .primaryAction) {
            Menu {
                Button("Converter em fluxo (editor visual)", systemImage: "point.3.connected.trianglepath.dotted") { convertToFlow() }
                Button("Duplicar", systemImage: "plus.square.on.square") {
                    state.perform("Duplicado") { try await state.client.send("POST", "/flows/\(flow.id)/duplicate"); await state.refreshFlows() }
                }
            } label: { Label("Mais", systemImage: "ellipsis.circle") }
            Toggle(isOn: $flow.enabled) { Label(flow.enabled ? "Ativo" : "Pausado", systemImage: flow.enabled ? "bolt.fill" : "bolt.slash") }
            Button { Task { await save() } } label: { Label("Salvar", systemImage: "square.and.arrow.down") }
                .keyboardShortcut("s").disabled(!dirty)
            Button {
                Task {
                    if dirty { guard await save() else { return } }
                    state.runNow = state.flows.first { $0.id == flow.id } ?? built
                }
            } label: {
                Label("Executar agora", systemImage: "play.fill")
            }
            .keyboardShortcut(.return, modifiers: .command)
        }
    }

    @discardableResult
    private func save(quiet: Bool = false) async -> Bool {
        do {
            let s = try await state.saveFlow(built, isNew: false)
            saved = s; flow = s
            if let sh = AgentShape.from(s) { shape = sh }
            state.flash(quiet ? "Alterações salvas" : "Agente salvo")
            return true
        } catch { state.flash("⚠︎ \(error.localizedDescription)"); return false }
    }

    private func convertToFlow() {
        var f = built
        f.kind = "flow"
        state.perform("Agora é um fluxo") {
            _ = try await state.saveFlow(f, isNew: false)
            state.editingFlowId = nil
            state.section = .flows
            state.editingFlowId = f.id
        }
    }

    // MARK: Sections

    private var identity: some View {
        SwiftUI.Section {
            TextField("Nome", text: $flow.name)
            TextField("Descrição", text: $flow.description, prompt: Text("Opcional — o que este agente faz"))
        }
    }

    private var whenSection: some View {
        SwiftUI.Section {
            if shape.triggers.isEmpty {
                Label("Sem gatilho: só roda com “Executar agora”.", systemImage: "hand.tap").foregroundStyle(.secondary)
            }
            ForEach($shape.triggers) { $t in
                let def = state.nodeType(t.type)
                DisclosureGroup(isExpanded: Binding(get: { openTrigger == t.id }, set: { openTrigger = $0 ? t.id : nil })) {
                    DynamicForm(fields: def?.fields ?? [], config: $t.config, idPrefix: t.id)
                } label: {
                    HStack(spacing: 10) {
                        IconTile(symbol: def?.icon ?? "bolt", color: .orange, size: 24)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(def?.label ?? t.type)
                            Text(triggerSummary(t)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer()
                        Button(role: .destructive) { shape.triggers.removeAll { $0.id == t.id } } label: { Image(systemName: "minus.circle.fill") }
                            .buttonStyle(.borderless).foregroundStyle(.red.opacity(0.8)).help("Remover gatilho")
                    }
                }
            }
            Menu {
                ForEach(state.nodeTypes.filter { $0.category == "trigger" }) { def in
                    Button(def.label, systemImage: def.icon) {
                        let n = FlowNode(id: newNodeId(), type: def.type, name: def.label, position: .init(x: 0, y: 0), config: defaultConfig(def.type, state))
                        shape.triggers.append(n)
                        openTrigger = n.id
                    }
                }
            } label: { Label("Adicionar gatilho", systemImage: "plus") }
                .menuStyle(.borderlessButton).fixedSize()
        } header: {
            Label("Quando roda", systemImage: "bolt.fill")
        } footer: {
            Text("Vários gatilhos: roda quando qualquer um disparar. Execuções perdidas com o Mac desligado rodam ao ligar.").font(.caption)
        }
    }

    private var whatSection: some View {
        SwiftUI.Section {
            Picker("IA", selection: Binding(get: { shape.ai.type }, set: { switchAI($0) })) {
                ForEach(AgentShape.aiTypes, id: \.self) { t in
                    if let def = state.nodeType(t) { Label(def.label, systemImage: def.icon).tag(t) }
                }
            }
            let def = state.nodeType(shape.ai.type)
            let main = (def?.fields ?? []).filter { !["timeoutSec", "retryMax", "continueOnError", "resumeSession"].contains($0.key) }
            DynamicForm(fields: main, config: $shape.ai.config, idPrefix: shape.ai.id + shape.ai.type)
            Toggle("Pedir minha aprovação antes de executar", isOn: Binding(
                get: { shape.approval != nil },
                set: { on in
                    shape.approval = on ? FlowNode(id: newNodeId(), type: "human.approval", name: "Aprovação", position: .init(x: 0, y: 0),
                                                   config: ["title": .string("Executar \(flow.name)?"), "message": .string("O agente **\(flow.name)** quer rodar agora.")]) : nil
                }))
        } header: {
            Label("O que faz", systemImage: "sparkles")
        }
    }

    private var completionSection: some View {
        SwiftUI.Section {
            Picker("Quando terminar", selection: Binding(get: { flow.settings.resultMode }, set: { setResultMode($0) })) {
                Label("Abrir janela com o resultado", systemImage: "macwindow").tag("popup")
                Label("Só guardar em Pendentes", systemImage: "tray.full").tag("inbox")
            }
            .pickerStyle(.radioGroup)
        } header: {
            Label("Ao concluir", systemImage: "flag.checkered")
        } footer: {
            Text(flow.settings.resultMode == "inbox"
                 ? "O resultado fica em Pendentes (barra lateral) até você ver, sem abrir janela."
                 : "A janela de resultado abre assim que o agente termina. O resultado também fica em Pendentes até você ver.")
                .font(.caption)
        }
    }

    /// The result window comes from a "Mostrar resultado" node; keep one so Pendentes shows the formatted result too.
    private func setResultMode(_ mode: String) {
        flow.settings.resultMode = mode
        if !shape.outputs.contains(where: { $0.type == "human.result" }) {
            shape.outputs.insert(FlowNode(id: newNodeId(), type: "human.result", name: "Resultado", position: .init(x: 0, y: 0),
                                          config: defaultConfig("human.result", state).merging(["title": .string(flow.name), "content": .string("{{input.text}}")]) { $1 }), at: 0)
        }
    }

    private var resultSection: some View {
        SwiftUI.Section {
            outputToggle("human.notify", "Notificação do macOS", "bell.badge", ["title": .string(flow.name), "message": .string("{{input.text}}"), "sound": .bool(true)])
            outputToggle("system.file", "Salvar em arquivo", "doc.text", ["operation": .string("append"), "path": .string("~/Documents/Talos/\(flow.name).md"), "content": .string("## {{today}}\n\n{{input.text}}\n")])
            outputToggle("output.slack", "Enviar no Slack", "number", ["channel": .string(""), "text": .string("{{input.text}}")])
            outputToggle("output.email", "Enviar por e-mail (Mail.app)", "envelope", ["to": .string(""), "subject": .string(flow.name), "body": .string("{{input.text}}"), "send": .bool(false)])
        } header: {
            Label("Também enviar para", systemImage: "arrow.up.right.square")
        } footer: {
            Text("{{input.text}} é a resposta do agente. Respostas com gráficos, tabelas e KPIs aparecem desenhadas na janela de resultado.").font(.caption)
        }
    }

    private func outputToggle(_ type: String, _ label: String, _ icon: String, _ defaults: Config) -> some View {
        let idx = shape.outputs.firstIndex { $0.type == type }
        return VStack(alignment: .leading, spacing: 8) {
            Toggle(isOn: Binding(
                get: { idx != nil },
                set: { on in
                    if on { shape.outputs.append(FlowNode(id: newNodeId(), type: type, name: state.nodeType(type)?.label ?? label, position: .init(x: 0, y: 0), config: defaultConfig(type, state).merging(defaults) { $1 })) }
                    else { shape.outputs.removeAll { $0.type == type } }
                })) {
                Label(label, systemImage: icon)
            }
            if let idx, let def = state.nodeType(type) {
                let fields = def.fields.filter { !["timeoutSec", "retryMax", "continueOnError", "operation"].contains($0.key) }
                DynamicForm(fields: fields, config: $shape.outputs[idx].config, idPrefix: shape.outputs[idx].id)
                    .padding(.leading, 28)
            }
        }
    }

    private var advancedSection: some View {
        SwiftUI.Section("Avançado") {
            Picker("Notificar automaticamente", selection: $flow.settings.notifyOn) {
                Text("Nunca").tag("never"); Text("Só em erro").tag("error"); Text("Sempre").tag("always")
            }
            Stepper("Tentativas extras em caso de erro: \(flow.settings.retry.max)", value: $flow.settings.retry.max, in: 0...5)
            LabeledContent("Tempo máximo (s)") {
                TextField("", value: $flow.settings.timeoutSec, format: .number).frame(width: 90).multilineTextAlignment(.trailing)
            }
        }
    }

    @ViewBuilder private var recentSection: some View {
        let runs = state.runs.filter { $0.flowId == flow.id }.prefix(5)
        if !runs.isEmpty {
            SwiftUI.Section("Execuções recentes") {
                ForEach(Array(runs)) { r in
                    Button { state.selectedRunId = r.id; state.section = .runs } label: { RunRow(run: r) }.buttonStyle(.plain)
                }
            }
        }
    }

    private func switchAI(_ type: String) {
        guard type != shape.ai.type else { return }
        var cfg = defaultConfig(type, state)
        for k in ["prompt", "skill", "cwd", "includeInput", "expectJson", "richOutput"] { if let v = shape.ai.config[k] { cfg[k] = v } }
        shape.ai.type = type
        shape.ai.name = state.nodeType(type)?.label ?? "IA"
        shape.ai.config = cfg
    }

    private func triggerSummary(_ t: FlowNode) -> String {
        switch t.type {
        case "trigger.schedule": return cronHuman(t.config["cron"]?.stringValue ?? "")
        case "trigger.file": return "\(t.config["path"]?.stringValue ?? "") \(t.config["pattern"]?.stringValue ?? "")"
        case "trigger.system": return state.nodeType(t.type)?.fields.first { $0.key == "event" }?.options?.first { $0.value == t.config["event"]?.stringValue }?.label ?? ""
        case "trigger.github": return "\(t.config["repo"]?.stringValue ?? "") · \(t.config["event"]?.stringValue ?? "")"
        case "trigger.webhook": return "POST /hooks/…"
        default: return state.nodeType(t.type)?.description ?? ""
        }
    }
}

/// Visual signature of an agent: [gatilhos] → [IA] → [saídas].
struct AgentPipeline: View {
    let shape: AgentShape
    @Environment(AppState.self) private var state

    var body: some View {
        HStack(spacing: 10) {
            stage(title: "Quando") {
                if shape.triggers.isEmpty { Chip(text: "Manual", symbol: "hand.tap") }
                ForEach(shape.triggers.prefix(3)) { t in Chip(text: state.nodeType(t.type)?.label ?? t.type, symbol: state.nodeType(t.type)?.icon, color: .orange) }
            }
            arrow
            if shape.approval != nil {
                stage(title: "Aprovação") { Chip(text: "Você aprova", symbol: "checkmark.shield", color: .pink) }
                arrow
            }
            stage(title: "Faz") {
                HStack(spacing: 8) {
                    IconTile(symbol: state.nodeType(shape.ai.type)?.icon ?? "sparkles", color: aiColor(shape.ai.type), size: 26)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(state.nodeType(shape.ai.type)?.label ?? "IA").font(.callout.weight(.semibold))
                        Text(shape.ai.config["prompt"]?.stringValue ?? "").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
            .frame(maxWidth: 360)
            arrow
            stage(title: "Resultado") {
                if shape.outputs.isEmpty { Chip(text: "Histórico", symbol: "clock") }
                ForEach(shape.outputs) { o in Chip(text: state.nodeType(o.type)?.label ?? o.type, symbol: state.nodeType(o.type)?.icon, color: .green) }
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .glassSurface(cornerRadius: 18)
    }

    private var arrow: some View {
        Image(systemName: "arrow.right").font(.callout.weight(.semibold)).foregroundStyle(.tertiary)
    }

    private func stage<C: View>(title: String, @ViewBuilder content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.caption2.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
            HStack(spacing: 6) { content() }
        }
    }
}
