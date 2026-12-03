import SwiftUI
import UniformTypeIdentifiers

struct FlowListView: View {
    let kind: String
    @Environment(AppState.self) private var state
    @State private var search = ""
    @State private var filter = "all"
    @State private var showWizard = false

    var flows: [Flow] {
        state.flows.filter { f in
            f.kind == kind
                && (filter == "all" || (filter == "on" && f.enabled) || (filter == "off" && !f.enabled))
                && (search.isEmpty || f.name.localizedCaseInsensitiveContains(search) || f.description.localizedCaseInsensitiveContains(search))
        }
    }

    var body: some View {
        Group {
            if let id = state.editingFlowId {
                if state.flows.first(where: { $0.id == id })?.kind == "bot" {
                    AgentEditorView(flowId: id).id(id)
                } else {
                    FlowEditorView(flowId: id).id(id)
                }
            } else {
                list
            }
        }
        .sheet(isPresented: $showWizard) { BotWizard() }
    }

    private var list: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 20) {
                PageHeader(title: kind == "bot" ? "Agentes" : "Fluxos",
                           subtitle: kind == "bot"
                           ? "Uma IA que faz uma tarefa: quando roda → o que faz → para onde vai o resultado. Configurado num formulário simples."
                           : "Automações com vários passos, ramificações, loops e aprovações, montadas no editor visual (canvas).") {
                    Picker("", selection: $filter) {
                        Text("Todos").tag("all"); Text("Ativos").tag("on"); Text("Pausados").tag("off")
                    }
                    .pickerStyle(.segmented).labelsHidden().frame(width: 230)
                }

                if flows.isEmpty {
                    ContentUnavailableView {
                        Label(search.isEmpty ? (kind == "bot" ? "Nenhum agente ainda" : "Nenhum fluxo ainda") : "Nada encontrado",
                              systemImage: kind == "bot" ? "cpu" : "point.3.connected.trianglepath.dotted")
                    } description: {
                        Text(kind == "bot" ? "Crie um agente em poucos passos: escolha quando roda, o agente e para onde vai o resultado." : "Comece um fluxo e monte no editor visual.")
                    } actions: {
                        Button(kind == "bot" ? "Criar agente" : "Novo fluxo") { create() }.prominentStyle()
                    }
                    .frame(minHeight: 360)
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 320, maximum: 520), spacing: 16)], spacing: 16) {
                        ForEach(flows) { f in FlowCard(flow: f) }
                    }
                }
            }
            .padding(28)
        }
        .searchable(text: $search, placement: .toolbar, prompt: kind == "bot" ? "Buscar agentes" : "Buscar fluxos")
        .navigationTitle(kind == "bot" ? "Agentes" : "Fluxos")
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Menu {
                    Button("Importar arquivo…", systemImage: "square.and.arrow.down") { importFile() }
                    Button("Exportar tudo…", systemImage: "square.and.arrow.up") { exportAll() }
                } label: { Label("Importar/Exportar", systemImage: "arrow.up.arrow.down.circle") }
                Button { create() } label: { Label(kind == "bot" ? "Novo agente" : "Novo fluxo", systemImage: "plus") }
            }
        }
    }

    private func create() {
        if kind == "bot" { showWizard = true; return }
        state.perform {
            let trigger = FlowNode(id: "n_" + String(UUID().uuidString.prefix(6)).lowercased(), type: "trigger.manual", name: "Manual", position: .init(x: 80, y: 200), config: [:])
            let flow = Flow(id: "", name: "Novo fluxo", description: "", kind: "flow", enabled: true, nodes: [trigger], edges: [], settings: FlowSettings(), createdAt: "", updatedAt: "")
            let saved: Flow = try await state.client.request("POST", "/flows", body: NewFlowBody(flow))
            await state.refreshFlows()
            state.editingFlowId = saved.id
        }
    }

    private func importFile() {
        let p = NSOpenPanel()
        p.allowedContentTypes = [.json]
        guard p.runModal() == .OK, let url = p.url, let data = try? Data(contentsOf: url), let json = try? JSONDecoder().decode(JSONValue.self, from: data) else { return }
        state.perform {
            let r = try await state.client.send("POST", "/import", body: json)
            await state.refreshAll()
            state.flash("Importado: \(r["flows"]?.display ?? "0") fluxos, \(r["skills"]?.display ?? "0") skills")
        }
    }

    private func exportAll() { saveExport(state, path: "/export", name: "talos-export.json") }
}

@MainActor
func saveExport(_ state: AppState, path: String, name: String) {
    let p = NSSavePanel()
    p.nameFieldStringValue = name
    p.allowedContentTypes = [.json]
    guard p.runModal() == .OK, let url = p.url else { return }
    state.perform("Exportado") {
        let data = try await state.client.raw("GET", path)
        let pretty = (try? JSONSerialization.data(withJSONObject: JSONSerialization.jsonObject(with: data), options: [.prettyPrinted, .sortedKeys])) ?? data
        try pretty.write(to: url)
    }
}

struct FlowCard: View {
    let flow: Flow
    @Environment(AppState.self) private var state
    @State private var hover = false

    var body: some View {
        let (sym, color) = flowSymbol(flow, state)
        let last = state.runs.first { $0.flowId == flow.id }
        let triggers = flow.nodes.filter { $0.type.hasPrefix("trigger.") }

        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 12) {
                IconTile(symbol: sym, color: color, size: 44)
                VStack(alignment: .leading, spacing: 3) {
                    Text(flow.name).font(.headline).lineLimit(1)
                    Text(flow.description.isEmpty ? (flow.kind == "bot" ? (state.nodeType(flow.nodes.first { $0.type.hasPrefix("ai.") }?.type ?? "")?.label ?? "Agente") : "\(flow.nodes.count) nós") : flow.description)
                        .font(.callout).foregroundStyle(.secondary).lineLimit(2, reservesSpace: true)
                }
                Spacer(minLength: 0)
                Toggle("", isOn: Binding(get: { flow.enabled }, set: { state.setEnabled(flow, $0) }))
                    .toggleStyle(.switch).labelsHidden().controlSize(.small)
                    .help(flow.enabled ? "Ativo: os gatilhos disparam sozinhos" : "Pausado")
            }

            if flow.kind == "bot" {
                if let prompt = flow.nodes.first(where: { $0.type.hasPrefix("ai.") })?.config["prompt"]?.stringValue, !prompt.isEmpty {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "quote.opening").font(.caption).foregroundStyle(.tertiary)
                        Text(prompt).font(.callout).italic().foregroundStyle(.secondary).lineLimit(2, reservesSpace: true)
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(color.opacity(0.07), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                HStack(spacing: 6) {
                    if let t = triggers.first { Chip(text: triggerChipText(t), symbol: state.nodeType(t.type)?.icon, color: .orange).fixedSize() }
                    else { Chip(text: "Manual", symbol: "hand.tap").fixedSize() }
                    if triggers.count > 1 { Chip(text: "+\(triggers.count - 1)", color: .orange).fixedSize() }
                    Image(systemName: "arrow.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary)
                    let outs = flow.nodes.filter { AgentShape.outputTypes.contains($0.type) }
                    if outs.isEmpty { Chip(text: "Histórico", symbol: "clock").fixedSize() }
                    ForEach(outs) { o in
                        Image(systemName: state.nodeType(o.type)?.icon ?? "square")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.green)
                            .frame(width: 24, height: 22)
                            .background(Color.green.opacity(0.12), in: Capsule())
                            .help(state.nodeType(o.type)?.label ?? "")
                    }
                    Spacer(minLength: 0)
                }
            } else {
                FlowThumbnail(flow: flow)
                    .frame(height: 74)
                    .frame(maxWidth: .infinity)
                    .background(Color.primary.opacity(0.03), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                HStack(spacing: 6) {
                    if triggers.isEmpty { Chip(text: "Sem gatilho", symbol: "bolt.slash") }
                    ForEach(triggers.prefix(2)) { t in Chip(text: triggerChipText(t), symbol: state.nodeType(t.type)?.icon, color: .orange) }
                    Chip(text: "\(flow.nodes.count) nós", symbol: "square.grid.3x3")
                    if flow.nodes.contains(where: { $0.type == "logic.if" || $0.type == "logic.switch" }) { Chip(text: "ramificações", symbol: "arrow.triangle.branch", color: .indigo) }
                }
            }

            Divider()

            HStack(spacing: 8) {
                if let last {
                    StatusDot(status: last.status)
                    Text("\(StatusBadge(status: last.status).label) · \(Dates.relative(last.createdAt))")
                        .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        .layoutPriority(-1)
                } else {
                    Text("Nunca executado").font(.caption).foregroundStyle(.tertiary)
                }
                Spacer()
                Menu {
                    Button("Editar", systemImage: "slider.horizontal.3") { state.openEditor(flow.id) }
                    Button("Duplicar", systemImage: "plus.square.on.square") { state.perform("Duplicado") { try await state.client.send("POST", "/flows/\(flow.id)/duplicate"); await state.refreshFlows() } }
                    Button("Exportar…", systemImage: "square.and.arrow.up") { saveExport(state, path: "/flows/\(flow.id)/export", name: "\(flow.name).talos.json") }
                    Button("Ver execuções", systemImage: "clock.arrow.circlepath") { state.section = .runs }
                    Divider()
                    Button("Excluir", systemImage: "trash", role: .destructive) { state.deleteFlow(flow) }
                } label: { Image(systemName: "ellipsis") }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                Button { state.openEditor(flow.id) } label: { Image(systemName: "slider.horizontal.3") }
                    .glassButtonStyle()
                    .help("Editar")
                Button { state.runNow = flow } label: { Label("Executar", systemImage: "play.fill").lineLimit(1) }
                    .prominentStyle()
                    .fixedSize()
                    .help("Executar agora (testar)")
            }
            .controlSize(.regular)
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .card(padding: 18, cornerRadius: 16)
        .opacity(flow.enabled ? 1 : 0.85)
        .scaleEffect(hover ? 1.01 : 1)
        .shadow(color: .black.opacity(hover ? 0.12 : 0), radius: 12, y: 6)
        .animation(.snappy(duration: 0.2), value: hover)
        .onHover { hover = $0 }
        .contentShape(Rectangle())
        .onTapGesture(count: 2) { state.openEditor(flow.id) }
        .contextMenu {
            Button("Executar agora", systemImage: "play.fill") { state.runNow = flow }
            Button("Editar", systemImage: "slider.horizontal.3") { state.openEditor(flow.id) }
            Button(flow.enabled ? "Pausar" : "Ativar", systemImage: flow.enabled ? "pause" : "play") { state.setEnabled(flow, !flow.enabled) }
            Divider()
            Button("Excluir", systemImage: "trash", role: .destructive) { state.deleteFlow(flow) }
        }
    }

    private func triggerChipText(_ n: FlowNode) -> String {
        switch n.type {
        case "trigger.schedule": return cronHuman(n.config["cron"]?.stringValue ?? "")
        case "trigger.system": return n.name
        case "trigger.github": return n.config["repo"]?.stringValue ?? "GitHub"
        default: return state.nodeType(n.type)?.label ?? n.name
        }
    }
}

/// Friendly text for common cron expressions.
func cronHuman(_ c: String) -> String {
    if let p = CronField.presets.first(where: { $0.1 == c }) { return p.0 }
    let parts = c.split(separator: " ").map(String.init)
    if parts.count == 5, let m = Int(parts[0]), let h = Int(parts[1]) {
        let time = String(format: "%02d:%02d", h, m)
        if parts[2] == "*" && parts[3] == "*" {
            if parts[4] == "*" { return "Todo dia \(time)" }
            if parts[4] == "1-5" { return "Dias úteis \(time)" }
        }
    }
    return c
}

/// Body for POST /flows (no id → daemon generates one).
struct NewFlowBody: Encodable {
    let flow: Flow
    init(_ f: Flow) { flow = f }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: K.self)
        try c.encode(flow.name, forKey: .name); try c.encode(flow.description, forKey: .description)
        try c.encode(flow.kind, forKey: .kind); try c.encode(flow.enabled, forKey: .enabled)
        try c.encode(flow.nodes, forKey: .nodes); try c.encode(flow.edges, forKey: .edges)
        try c.encode(flow.settings, forKey: .settings)
    }
    enum K: String, CodingKey { case name, description, kind, enabled, nodes, edges, settings }
}

/// Mini drawing of a flow's graph (nodes colored by category, bezier links).
struct FlowThumbnail: View {
    let flow: Flow
    @Environment(AppState.self) private var state

    var body: some View {
        Canvas { ctx, size in
            guard !flow.nodes.isEmpty else { return }
            let xs = flow.nodes.map(\.position.x), ys = flow.nodes.map(\.position.y)
            let minX = xs.min()!, maxX = xs.max()! + 220, minY = ys.min()!, maxY = ys.max()! + 70
            let pad: CGFloat = 10
            let scale = min((size.width - pad * 2) / max(maxX - minX, 1), (size.height - pad * 2) / max(maxY - minY, 1), 0.35)
            let ox = (size.width - (maxX - minX) * scale) / 2, oy = (size.height - (maxY - minY) * scale) / 2
            func pt(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: ox + (x - minX) * scale, y: oy + (y - minY) * scale) }
            let w = 220 * scale, h = max(52 * scale, 8)
            let byId = Dictionary(uniqueKeysWithValues: flow.nodes.map { ($0.id, $0) })
            for e in flow.edges {
                guard let a = byId[e.from], let b = byId[e.to] else { continue }
                let p1 = pt(a.position.x, a.position.y); let p2 = pt(b.position.x, b.position.y)
                let s = CGPoint(x: p1.x + w, y: p1.y + h / 2), t = CGPoint(x: p2.x, y: p2.y + h / 2)
                var path = Path(); path.move(to: s)
                let dx = max(10, abs(t.x - s.x) / 2)
                path.addCurve(to: t, control1: CGPoint(x: s.x + dx, y: s.y), control2: CGPoint(x: t.x - dx, y: t.y))
                ctx.stroke(path, with: .color(.secondary.opacity(0.45)), lineWidth: 1.2)
            }
            for n in flow.nodes {
                let p = pt(n.position.x, n.position.y)
                let r = CGRect(x: p.x, y: p.y, width: w, height: h)
                let color = categoryColor(state.nodeType(n.type)?.category ?? "")
                ctx.fill(Path(roundedRect: r, cornerRadius: min(4, h / 3)), with: .color(color.opacity(0.18)))
                ctx.fill(Path(roundedRect: CGRect(x: r.minX, y: r.minY, width: max(2, w * 0.12), height: h), cornerRadius: min(4, h / 3)), with: .color(color))
            }
        }
    }
}
