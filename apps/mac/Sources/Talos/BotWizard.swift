import SwiftUI

/// Creates a "bot": trigger → (approval?) → AI agent → outputs. Saved as a regular flow (kind = bot).
struct BotWizard: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss

    @State private var name = "Meu agente"
    @State private var description = ""
    @State private var triggerType = "trigger.schedule"
    @State private var triggerConfig: Config = [:]
    @State private var agentType = "ai.claude"
    @State private var agentConfig: Config = [:]
    @State private var requireApproval = false
    @State private var outNotify = true
    @State private var outResult = true
    @State private var outFile = false
    @State private var filePath = "~/Documents/Talos/{{run.flowName}}-{{today}}.md"
    @State private var outSlack = false
    @State private var slackChannel = ""
    @State private var saving = false
    @State private var error: String?

    private let triggerChoices = ["trigger.manual", "trigger.schedule", "trigger.webhook", "trigger.file", "trigger.system", "trigger.github", "trigger.slack", "trigger.linear", "trigger.poll", "trigger.flow"]
    private let agentChoices = ["ai.claude", "ai.cursor", "ai.grok"]
    private let agentFieldKeys: Set<String> = ["integration", "skill", "prompt", "cwd", "model", "permissionMode", "browser", "force", "includeInput"]

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Image(systemName: "cpu").font(.title2).foregroundStyle(.purple)
                VStack(alignment: .leading) {
                    Text("Novo agente").font(.headline)
                    Text("Gatilho → IA → resultado. Depois você pode abrir no editor de fluxos.").font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
            }.padding()
            Divider()
            Form {
                SwiftUI.Section("1. Identidade") {
                    TextField("Nome", text: $name)
                    TextField("Descrição (opcional)", text: $description)
                }
                SwiftUI.Section("2. Quando rodar") {
                    Picker("Gatilho", selection: $triggerType) {
                        ForEach(triggerChoices, id: \.self) { t in
                            if let def = state.nodeType(t) { Label(def.label, systemImage: def.icon).tag(t) }
                        }
                    }
                    if let def = state.nodeType(triggerType) {
                        Text(def.description).font(.caption).foregroundStyle(.secondary)
                        DynamicForm(fields: def.fields, config: $triggerConfig, idPrefix: triggerType)
                    }
                }
                SwiftUI.Section("3. O que fazer") {
                    Picker("IA", selection: $agentType) {
                        ForEach(agentChoices, id: \.self) { t in
                            if let def = state.nodeType(t) { Label(def.label, systemImage: def.icon).tag(t) }
                        }
                    }
                    if let def = state.nodeType(agentType) {
                        DynamicForm(fields: def.fields.filter { agentFieldKeys.contains($0.key) }, config: $agentConfig, idPrefix: agentType)
                    }
                    Toggle("Pedir minha aprovação antes de executar", isOn: $requireApproval)
                }
                SwiftUI.Section("4. Resultado") {
                    Toggle("Notificação do macOS", isOn: $outNotify)
                    Toggle("Abrir modal com o resultado", isOn: $outResult)
                    Toggle("Salvar em arquivo", isOn: $outFile)
                    if outFile { TextField("Caminho", text: $filePath) }
                    Toggle("Enviar no Slack", isOn: $outSlack)
                    if outSlack { TextField("Canal (ID ou #nome)", text: $slackChannel) }
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .formStyle(.grouped)
            Divider()
            HStack {
                Button("Cancelar") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                Button("Criar e abrir no editor") { save(openEditor: true) }.disabled(saving)
                Button("Criar agente") { save(openEditor: false) }.keyboardShortcut(.defaultAction).buttonStyle(.borderedProminent).disabled(saving)
            }.padding()
        }
        .frame(width: 640, height: 760)
        .onAppear { applyDefaults() }
        .onChange(of: triggerType) { _, _ in triggerConfig = defaults(for: triggerType) }
        .onChange(of: agentType) { _, _ in
            let prompt = agentConfig["prompt"]
            agentConfig = defaults(for: agentType)
            if let prompt { agentConfig["prompt"] = prompt }
        }
    }

    private func defaults(for type: String) -> Config {
        var c: Config = [:]
        for f in state.nodeType(type)?.fields ?? [] { if let d = f.default { c[f.key] = d } }
        return c
    }

    private func applyDefaults() {
        triggerConfig = defaults(for: triggerType)
        agentConfig = defaults(for: agentType)
        agentConfig["prompt"] = .string("Resuma as novidades de hoje sobre …")
        if !state.integrations.contains(where: { $0.type == "claude_code" }) {
            if state.integrations.contains(where: { $0.type == "cursor_agent" }) { agentType = "ai.cursor" }
            else if state.integrations.contains(where: { $0.type == "grok" }) { agentType = "ai.grok" }
        }
    }

    private func node(_ type: String, _ name: String, _ x: Double, _ y: Double, _ config: Config) -> FlowNode {
        FlowNode(id: "n_" + String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(8)).lowercased(), type: type, name: name, position: .init(x: x, y: y), config: config)
    }

    private func save(openEditor: Bool) {
        guard !name.trimmingCharacters(in: .whitespaces).isEmpty else { error = "Dê um nome ao agente"; return }
        guard agentConfig["prompt"]?.stringValue?.isEmpty == false else { error = "Escreva o prompt"; return }
        var nodes: [FlowNode] = []
        var edges: [FlowEdge] = []
        func link(_ a: FlowNode, _ b: FlowNode, _ port: String = "out") { edges.append(FlowEdge(id: "e_\(a.id)_\(b.id)", from: a.id, fromPort: port, to: b.id)) }

        let trig = node(triggerType, state.nodeType(triggerType)?.label ?? "Gatilho", 60, 220, triggerConfig)
        nodes.append(trig)
        var prev = trig
        var x = 340.0
        if requireApproval {
            let ap = node("human.approval", "Aprovação", x, 220, ["title": .string("Executar \(name)?"), "message": .string("O agente **\(name)** quer rodar agora.")])
            nodes.append(ap); link(prev, ap); prev = ap; x += 280
        }
        var agentCfg = agentConfig
        if triggerType != "trigger.manual" && triggerType != "trigger.schedule" { agentCfg["includeInput"] = .bool(true) }
        let agent = node(agentType, state.nodeType(agentType)?.label ?? "IA", x, 220, agentCfg)
        nodes.append(agent)
        link(prev, agent, requireApproval ? "approved" : "out")
        x += 300
        var y = 80.0
        func output(_ n: FlowNode) { nodes.append(n); link(agent, n); y += 130 }
        if outNotify { output(node("human.notify", "Notificação", x, y, ["title": .string(name), "message": .string("{{input.text}}"), "sound": .bool(true)])) }
        if outResult { output(node("human.result", "Resultado", x, y, ["title": .string(name), "content": .string("{{input.text}}")])) }
        if outFile { output(node("system.file", "Salvar arquivo", x, y, ["operation": .string("write"), "path": .string(filePath), "content": .string("{{input.text}}")])) }
        if outSlack { output(node("output.slack", "Slack", x, y, ["channel": .string(slackChannel), "text": .string("{{input.text}}")])) }

        var settings = FlowSettings()
        settings.notifyOn = "error"
        let flow = Flow(id: "", name: name, description: description, kind: "bot", enabled: true, nodes: nodes, edges: edges, settings: settings, createdAt: "", updatedAt: "")
        saving = true
        Task {
            do {
                let saved: Flow = try await state.client.request("POST", "/flows", body: NewFlowBody(flow))
                await state.refreshFlows()
                if openEditor { state.editingFlowId = saved.id }
                state.flash("Agente \(name) criado")
                dismiss()
            } catch { self.error = error.localizedDescription }
            saving = false
        }
    }
}
