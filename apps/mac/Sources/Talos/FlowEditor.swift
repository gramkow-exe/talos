import SwiftUI
import AppKit

// MARK: - Layout

enum NodeLayout {
    static let width: CGFloat = 220
    static let header: CGFloat = 36
    static let subtitle: CGFloat = 22
    static let portRow: CGFloat = 22

    static func ports(_ node: FlowNode, _ def: NodeType?) -> [String] { def?.ports(for: node) ?? ["out"] }

    static func size(_ node: FlowNode, _ def: NodeType?) -> CGSize {
        let outs = ports(node, def).count
        let extra = outs > 1 ? CGFloat(outs) * portRow + 4 : 0
        return CGSize(width: width, height: header + subtitle + extra + 8)
    }

    /// Port positions in world coordinates.
    static func inputPoint(_ node: FlowNode) -> CGPoint { CGPoint(x: node.position.x, y: node.position.y + header / 2) }

    static func outputPoint(_ node: FlowNode, _ def: NodeType?, port: String) -> CGPoint {
        let list = ports(node, def)
        let i = list.firstIndex(of: port) ?? 0
        if list.count <= 1 { return CGPoint(x: node.position.x + width, y: node.position.y + header / 2) }
        return CGPoint(x: node.position.x + width, y: node.position.y + header + subtitle + 4 + CGFloat(i) * portRow + portRow / 2)
    }

    /// Local (inside the node card) y of an output port.
    static func localOutputY(_ index: Int, count: Int) -> CGFloat {
        count <= 1 ? header / 2 : header + subtitle + 4 + CGFloat(index) * portRow + portRow / 2
    }
}

// MARK: - Model

@MainActor
@Observable
final class EditorModel {
    var flow: Flow
    var saved: Flow
    var selectedNode: String?
    var selectedEdge: String?
    var zoom: CGFloat = 1
    var offset: CGSize = .init(width: 40, height: 40)
    var connecting: (from: String, port: String, point: CGPoint)?
    var dragStart: [String: Position] = [:]
    var liveRunId: String?
    private var undoStack: [Flow] = []
    private var redoStack: [Flow] = []

    init(flow: Flow) { self.flow = flow; self.saved = flow }

    var dirty: Bool { flow.nodes != saved.nodes || flow.edges != saved.edges || flow.name != saved.name || flow.description != saved.description || flow.settings != saved.settings || flow.kind != saved.kind || flow.enabled != saved.enabled }
    var canUndo: Bool { !undoStack.isEmpty }
    var canRedo: Bool { !redoStack.isEmpty }

    func checkpoint() { undoStack.append(flow); if undoStack.count > 100 { undoStack.removeFirst() }; redoStack.removeAll() }
    func undo() { guard let f = undoStack.popLast() else { return }; redoStack.append(flow); flow = f }
    func redo() { guard let f = redoStack.popLast() else { return }; undoStack.append(flow); flow = f }

    func node(_ id: String) -> FlowNode? { flow.nodes.first { $0.id == id } }
    func index(_ id: String) -> Int? { flow.nodes.firstIndex { $0.id == id } }

    func toWorld(_ p: CGPoint) -> CGPoint { CGPoint(x: (p.x - offset.width) / zoom, y: (p.y - offset.height) / zoom) }
    func toScreen(_ p: CGPoint) -> CGPoint { CGPoint(x: p.x * zoom + offset.width, y: p.y * zoom + offset.height) }

    func uniqueName(_ base: String) -> String {
        let names = Set(flow.nodes.map(\.name))
        if !names.contains(base) { return base }
        var i = 2
        while names.contains("\(base) \(i)") { i += 1 }
        return "\(base) \(i)"
    }

    func addNode(_ def: NodeType, at world: CGPoint) {
        checkpoint()
        var config: Config = [:]
        for f in def.fields { if let d = f.default { config[f.key] = d } }
        let n = FlowNode(id: "n_" + String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(8)).lowercased(),
                         type: def.type, name: uniqueName(def.label), position: .init(x: world.x, y: world.y), config: config)
        // Auto-connect from the selected node for a fast "next step" workflow.
        if let sel = selectedNode, let from = node(sel), def.inputs {
            flow.edges.append(FlowEdge(id: "e_" + UUID().uuidString.prefix(8).lowercased(), from: from.id, fromPort: "out", to: n.id))
            if let i = flow.nodes.firstIndex(where: { $0.id == sel }) {
                _ = i
            }
        }
        flow.nodes.append(n)
        selectedNode = n.id
        selectedEdge = nil
    }

    func connect(from: String, port: String, to: String) {
        guard from != to, !flow.edges.contains(where: { $0.from == from && $0.fromPort == port && $0.to == to }) else { return }
        checkpoint()
        flow.edges.append(FlowEdge(id: "e_" + UUID().uuidString.prefix(8).lowercased(), from: from, fromPort: port, to: to))
    }

    func deleteSelection() {
        if let e = selectedEdge { checkpoint(); flow.edges.removeAll { $0.id == e }; selectedEdge = nil; return }
        if let n = selectedNode { checkpoint(); flow.nodes.removeAll { $0.id == n }; flow.edges.removeAll { $0.from == n || $0.to == n }; selectedNode = nil }
    }

    func duplicate(_ id: String) {
        guard let n = node(id) else { return }
        checkpoint()
        var c = n
        c.id = "n_" + String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(8)).lowercased()
        c.name = uniqueName(n.name)
        c.position = .init(x: n.position.x + 40, y: n.position.y + 60)
        flow.nodes.append(c)
        selectedNode = c.id
    }

    func fit(in size: CGSize, defs: (String) -> NodeType?) {
        guard !flow.nodes.isEmpty, size.width > 0 else { return }
        var minX = CGFloat.infinity, minY = CGFloat.infinity, maxX = -CGFloat.infinity, maxY = -CGFloat.infinity
        for n in flow.nodes {
            let s = NodeLayout.size(n, defs(n.type))
            minX = min(minX, n.position.x); minY = min(minY, n.position.y)
            maxX = max(maxX, n.position.x + s.width); maxY = max(maxY, n.position.y + s.height)
        }
        let pad: CGFloat = 80
        let z = min(1.0, max(0.4, min(size.width / (maxX - minX + pad * 2), size.height / (maxY - minY + pad * 2))))
        zoom = z
        offset = CGSize(width: (size.width - (maxX - minX) * z) / 2 - minX * z, height: (size.height - (maxY - minY) * z) / 2 - minY * z)
    }
}

// MARK: - Editor view

struct FlowEditorView: View {
    let flowId: String
    @Environment(AppState.self) private var state
    @State private var model: EditorModel?
    @State private var loadError: String?

    var body: some View {
        Group {
            if let model { FlowEditorContent(model: model) }
            else if let loadError { EmptyState(icon: "exclamationmark.triangle", title: "Não foi possível abrir", message: loadError, action: ("Voltar", { state.editingFlowId = nil })) }
            else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .task {
            do { let f: Flow = try await state.client.request("GET", "/flows/\(flowId)"); model = EditorModel(flow: f) }
            catch { loadError = error.localizedDescription }
        }
    }
}

struct FlowEditorContent: View {
    @Bindable var model: EditorModel
    @Environment(AppState.self) private var state
    @State private var canvasSize: CGSize = .zero
    @State private var paletteSearch = ""
    @State private var showPalette = false
    @State private var showInspector = false
    @State private var showLeaveAlert = false
    @State private var zoomBase: CGFloat?
    @State private var panStart: CGSize?
    @State private var didFit = false

    var liveRun: Run? { model.liveRunId.flatMap { state.runDetails[$0] } }

    var liveStatuses: [String: String] {
        var m: [String: String] = [:]
        for s in liveRun?.steps ?? [] { m[s.nodeId] = s.status }
        return m
    }

    var body: some View {
        canvas
            .overlay(alignment: .topLeading) {
                if showPalette { palette.padding(12).transition(.move(edge: .leading).combined(with: .opacity)) }
            }
            .overlay(alignment: .bottomTrailing) { zoomControls.padding(14) }
            .overlay(alignment: .bottom) { if let run = liveRun { LiveRunHUD(run: run, flow: model.flow).padding(.bottom, 16) } }
            .animation(.snappy, value: showPalette)
            .inspector(isPresented: $showInspector) {
                Inspector(model: model).inspectorColumnWidth(min: 300, ideal: 340, max: 460)
            }
            .navigationTitle(model.flow.name)
            .navigationSubtitle(model.dirty ? "Alterações não salvas" : (model.flow.enabled ? "Ativo" : "Pausado"))
            .toolbar { toolbar }
            .onKeyPress(.escape) { if showPalette { showPalette = false; return .handled }; return .ignored }
            .onChange(of: model.selectedNode) { _, id in if id != nil { showInspector = true } }
            .onAppear { state.editorCloser = { [model] in
                if model.dirty, let saved = try? await state.saveFlow(model.flow, isNew: false) { model.saved = saved; state.flash("Alterações salvas") }
            } }
            .onDisappear { state.editorCloser = nil }
            .onKeyPress(.delete) { model.deleteSelection(); return .handled }
            .onKeyPress(.deleteForward) { model.deleteSelection(); return .handled }
            .alert("Descartar alterações?", isPresented: $showLeaveAlert) {
                Button("Descartar", role: .destructive) { state.editingFlowId = nil }
                Button("Salvar") { Task { if await save() { state.editingFlowId = nil } } }
                Button("Cancelar", role: .cancel) {}
            } message: { Text("Existem alterações não salvas neste fluxo.") }
            .task(id: state.runEventTick) { if let id = model.liveRunId { _ = await state.loadRun(id) } }
            .onChange(of: state.lastStartedRun?.id) { _, _ in
                if let r = state.lastStartedRun, r.flowId == model.flow.id { model.liveRunId = r.id }
            }
    }

    // MARK: Toolbar

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .navigation) {
            Button { if model.dirty { showLeaveAlert = true } else { state.editingFlowId = nil } } label: { Label("Voltar", systemImage: "chevron.backward") }
        }
        ToolbarItemGroup(placement: .principal) {
            Button { model.undo() } label: { Label("Desfazer", systemImage: "arrow.uturn.backward") }.disabled(!model.canUndo).keyboardShortcut("z")
            Button { model.redo() } label: { Label("Refazer", systemImage: "arrow.uturn.forward") }.disabled(!model.canRedo).keyboardShortcut("z", modifiers: [.command, .shift])

        }
        ToolbarItem(placement: .principal) {
            Button { showPalette.toggle() } label: { Label("Adicionar nó", systemImage: "plus") }
                .keyboardShortcut("k")
                .help("Adicionar nó (⌘K)")
        }
        ToolbarItemGroup(placement: .primaryAction) {
            Toggle(isOn: $model.flow.enabled) { Label(model.flow.enabled ? "Ativo" : "Pausado", systemImage: model.flow.enabled ? "bolt.fill" : "bolt.slash") }
                .help("Ativo: os gatilhos disparam sozinhos")
            Button { Task { await save() } } label: { Label("Salvar", systemImage: "square.and.arrow.down") }
                .keyboardShortcut("s").disabled(!model.dirty)
            Button { Task { await runNow() } } label: { Label("Executar agora", systemImage: "play.fill") }
                .keyboardShortcut(.return, modifiers: .command)
                .help("Salva e abre “Executar agora” (⌘↩)")
            Toggle(isOn: $showInspector) { Label("Configurações", systemImage: "sidebar.trailing") }
                .help("Configurações do fluxo / do nó selecionado")
        }
    }

    @discardableResult
    private func save() async -> Bool {
        do {
            let saved = try await state.saveFlow(model.flow, isNew: false)
            model.flow = saved
            model.saved = saved
            state.flash("Fluxo salvo")
            return true
        } catch { state.flash("⚠︎ \(error.localizedDescription)"); return false }
    }

    private func runNow() async {
        if model.dirty { guard await save() else { return } }
        state.runNow = model.flow
    }

    // MARK: Floating palette

    private var filteredNodes: [NodeType] {
        state.nodeTypes.filter { paletteSearch.isEmpty || $0.label.localizedCaseInsensitiveContains(paletteSearch) || $0.description.localizedCaseInsensitiveContains(paletteSearch) }
    }

    private var palette: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Buscar nós…", text: $paletteSearch).textFieldStyle(.plain)
                    .onSubmit { if let first = filteredNodes.first { add(first) } }
                Button { showPalette = false } label: { Image(systemName: "xmark.circle.fill") }.buttonStyle(.plain).foregroundStyle(.secondary).help("Fechar (Esc)")
            }
            .padding(10)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(["trigger", "ai", "browser", "http", "system", "logic", "human", "output"], id: \.self) { cat in
                        let items = state.nodeTypes.filter { $0.category == cat && (paletteSearch.isEmpty || $0.label.localizedCaseInsensitiveContains(paletteSearch) || $0.description.localizedCaseInsensitiveContains(paletteSearch)) }
                        if !items.isEmpty {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(categoryLabel(cat)).font(.caption.weight(.semibold)).foregroundStyle(.secondary).padding(.horizontal, 6)
                                ForEach(items) { def in PaletteRow(def: def) { add(def) } }
                            }
                        }
                    }
                }
                .padding(8)
            }
        }
        .frame(width: 250)
        .frame(maxHeight: 560)
        .glassSurface(cornerRadius: 18)
    }

    private func add(_ def: NodeType) {
        var world: CGPoint
        if let sel = model.selectedNode, let n = model.node(sel), def.inputs {
            world = CGPoint(x: n.position.x + NodeLayout.width + 80, y: n.position.y)
            world.y += CGFloat(model.flow.edges.filter { $0.from == sel }.count) * 110
        } else {
            world = model.toWorld(CGPoint(x: canvasSize.width / 2 - NodeLayout.width / 2, y: canvasSize.height / 2 - 40))
        }
        model.addNode(def, at: world)
        showPalette = false
        paletteSearch = ""
    }

    // MARK: Zoom controls

    private var zoomControls: some View {
        HStack(spacing: 2) {
            Button { withAnimation(.snappy) { model.zoom = max(0.3, model.zoom - 0.1) } } label: { Image(systemName: "minus").frame(width: 26, height: 22) }
            Text("\(Int(model.zoom * 100))%").font(.caption.monospacedDigit()).frame(width: 42)
            Button { withAnimation(.snappy) { model.zoom = min(2, model.zoom + 0.1) } } label: { Image(systemName: "plus").frame(width: 26, height: 22) }
            Divider().frame(height: 16)
            Button { withAnimation(.snappy) { model.fit(in: canvasSize, defs: state.nodeType) } } label: { Image(systemName: "arrow.up.left.and.down.right.magnifyingglass").frame(width: 30, height: 22) }
                .help("Ajustar à tela")
        }
        .buttonStyle(.borderless)
        .padding(.horizontal, 8).padding(.vertical, 6)
        .glassCapsule()
    }

    // MARK: Canvas

    private var canvas: some View {
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                GridBackground(zoom: model.zoom, offset: model.offset)
                    .contentShape(Rectangle())
                    .gesture(DragGesture(minimumDistance: 2)
                        .onChanged { v in
                            if panStart == nil { panStart = model.offset }
                            model.offset = CGSize(width: panStart!.width + v.translation.width, height: panStart!.height + v.translation.height)
                        }
                        .onEnded { _ in panStart = nil })
                    .onTapGesture { model.selectedNode = nil; model.selectedEdge = nil }

                ForEach(model.flow.edges) { e in edgeView(e) }

                if let c = model.connecting, let from = model.node(c.from) {
                    let a = model.toScreen(NodeLayout.outputPoint(from, state.nodeType(from.type), port: c.port))
                    EdgeShape(from: a, to: c.point).stroke(Color.accentColor, style: StrokeStyle(lineWidth: 2.5, lineCap: .round, dash: [6, 5])).allowsHitTesting(false)
                }

                ForEach(model.flow.nodes) { n in
                    NodeCard(node: n, def: state.nodeType(n.type), selected: model.selectedNode == n.id, status: liveStatuses[n.id], model: model)
                        .scaleEffect(model.zoom, anchor: .topLeading)
                        .offset(x: n.position.x * model.zoom + model.offset.width, y: n.position.y * model.zoom + model.offset.height)
                }

                if model.flow.nodes.isEmpty {
                    ContentUnavailableView {
                        Label("Fluxo vazio", systemImage: "point.3.connected.trianglepath.dotted")
                    } description: { Text("Comece por um gatilho.") } actions: {
                        Button("Adicionar nó") { showPalette = true }.prominentStyle()
                    }
                }
            }
            .coordinateSpace(name: "canvas")
            .clipped()
            .gesture(MagnifyGesture()
                .onChanged { v in
                    if zoomBase == nil { zoomBase = model.zoom }
                    model.zoom = min(2, max(0.3, zoomBase! * v.magnification))
                }
                .onEnded { _ in zoomBase = nil })
            .onAppear { canvasSize = geo.size; fitOnce(geo.size) }
            .onChange(of: geo.size) { _, s in canvasSize = s; fitOnce(s) }
        }
        .background(Color(nsColor: .underPageBackgroundColor))
    }

    /// Fit the flow to the canvas the first time it has a real size (at onAppear it can still be zero).
    private func fitOnce(_ size: CGSize) {
        guard !didFit, size.width > 300, size.height > 200, !state.nodeTypes.isEmpty else { return }
        didFit = true
        model.fit(in: size, defs: state.nodeType)
    }

    @ViewBuilder private func edgeView(_ e: FlowEdge) -> some View {
        if let from = model.node(e.from), let to = model.node(e.to) {
            let a = model.toScreen(NodeLayout.outputPoint(from, state.nodeType(from.type), port: e.fromPort))
            let b = model.toScreen(NodeLayout.inputPoint(to))
            let selected = model.selectedEdge == e.id
            let st = liveStatuses[to.id]
            let color: Color = selected ? .accentColor : st == "success" ? .green : st == "running" ? .blue : st == "error" ? .red : .secondary.opacity(0.55)
            EdgeView(from: a, to: b, port: e.fromPort, color: color, selected: selected, zoom: model.zoom, animated: st == "running")
                .contentShape(EdgeShape(from: a, to: b).stroke(lineWidth: 14))
                .onTapGesture { model.selectedEdge = e.id; model.selectedNode = nil }
                .contextMenu { Button("Remover conexão", systemImage: "scissors", role: .destructive) { model.selectedEdge = e.id; model.deleteSelection() } }
        }
    }
}

struct PaletteRow: View {
    let def: NodeType
    let action: () -> Void
    @State private var hover = false
    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                IconTile(symbol: def.icon, color: categoryColor(def.category), size: 26)
                VStack(alignment: .leading, spacing: 1) {
                    Text(def.label).font(.callout.weight(.medium))
                    Text(def.description).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 0)
                Image(systemName: "plus").font(.caption.weight(.bold)).foregroundStyle(.secondary).opacity(hover ? 1 : 0)
            }
            .padding(6)
            .background(RoundedRectangle(cornerRadius: 8).fill(Color.primary.opacity(hover ? 0.07 : 0)))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(def.description)
    }
}

/// Floating pill showing the live run on the canvas.
struct LiveRunHUD: View {
    let run: Run
    let flow: Flow
    @Environment(AppState.self) private var state
    var body: some View {
        let steps = run.steps ?? []
        let done = steps.filter { $0.status == "success" || $0.status == "skipped" }.count
        HStack(spacing: 10) {
            Image(systemName: run.isActive ? "play.circle.fill" : run.status == "success" ? "checkmark.circle.fill" : "xmark.circle.fill")
                .foregroundStyle(statusColor(run.status))
                .symbolEffect(.pulse, isActive: run.isActive)
            Text(run.isActive ? (run.status == "waiting" ? "Aguardando você" : "Executando… \(done) passos") : "\(StatusBadge(status: run.status).label) em \(Dates.duration(run.startedAt, run.finishedAt))")
                .font(.callout.weight(.medium))
            Button("Detalhes") { state.selectedRunId = run.id; state.section = .runs }
                .buttonStyle(.link)
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        .glassCapsule()
    }
}

func portLabel(_ p: String) -> String {
    switch p {
    case "true": "sim"; case "false": "não"; case "approved": "aprovado"; case "rejected": "rejeitado"
    case "each": "cada item"; case "done": "concluído"; case "error": "erro"; default: p
    }
}

struct EdgeShape: Shape {
    var from: CGPoint
    var to: CGPoint
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: from)
        let dx = max(60, abs(to.x - from.x) * 0.5)
        p.addCurve(to: to, control1: CGPoint(x: from.x + dx, y: from.y), control2: CGPoint(x: to.x - dx, y: to.y))
        return p
    }
}

struct EdgeView: View {
    let from: CGPoint
    let to: CGPoint
    let port: String
    let color: Color
    let selected: Bool
    let zoom: CGFloat
    var animated = false
    @State private var phase: CGFloat = 0

    var body: some View {
        ZStack {
            EdgeShape(from: from, to: to)
                .stroke(color, style: StrokeStyle(lineWidth: selected ? 3 : 2, lineCap: .round, dash: animated ? [8, 6] : [], dashPhase: phase))
            Circle().fill(color).frame(width: 7, height: 7).position(to)
            if port != "out" {
                Text(portLabel(port))
                    .font(.system(size: 10 * max(zoom, 0.8), weight: .medium))
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background(.regularMaterial, in: Capsule())
                    .overlay(Capsule().strokeBorder(color.opacity(0.4), lineWidth: 0.5))
                    .foregroundStyle(.secondary)
                    .position(x: (from.x + to.x) / 2, y: (from.y + to.y) / 2)
            }
        }
        .onAppear { if animated { withAnimation(.linear(duration: 0.8).repeatForever(autoreverses: false)) { phase = -14 } } }
    }
}

struct GridBackground: View {
    let zoom: CGFloat
    let offset: CGSize
    var body: some View {
        Canvas { ctx, size in
            let step = 22 * zoom
            guard step > 6 else { return }
            let ox = offset.width.truncatingRemainder(dividingBy: step)
            let oy = offset.height.truncatingRemainder(dividingBy: step)
            let dot = max(1.2, 1.6 * zoom)
            var x = ox
            while x < size.width {
                var y = oy
                while y < size.height {
                    ctx.fill(Path(ellipseIn: CGRect(x: x - dot / 2, y: y - dot / 2, width: dot, height: dot)), with: .color(.secondary.opacity(0.28)))
                    y += step
                }
                x += step
            }
        }
    }
}

// MARK: - Node card

struct NodeCard: View {
    let node: FlowNode
    let def: NodeType?
    let selected: Bool
    let status: String?
    @Bindable var model: EditorModel
    @Environment(AppState.self) private var state

    var body: some View {
        let size = NodeLayout.size(node, def)
        let ports = NodeLayout.ports(node, def)
        let color = categoryColor(def?.category ?? "")
        let isTrigger = def?.category == "trigger"
        ZStack(alignment: .topLeading) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    IconTile(symbol: def?.icon ?? "questionmark", color: color, size: 24)
                    Text(node.name).font(.system(size: 12.5, weight: .semibold)).lineLimit(1)
                    Spacer(minLength: 0)
                    if let status {
                        Image(systemName: status == "success" ? "checkmark.circle.fill" : status == "error" ? "xmark.circle.fill" : status == "waiting" ? "hourglass.circle.fill" : "circle.dotted.circle")
                            .foregroundStyle(statusColor(status))
                            .symbolEffect(.pulse, isActive: status == "running" || status == "waiting")
                    } else if isTrigger {
                        Image(systemName: "bolt.fill").font(.caption2).foregroundStyle(.orange)
                    }
                }
                .padding(.horizontal, 8).frame(height: NodeLayout.header)
                Text(subtitle).font(.system(size: 10.5)).foregroundStyle(.secondary).lineLimit(1)
                    .padding(.horizontal, 10).frame(height: NodeLayout.subtitle, alignment: .top)
                if ports.count > 1 {
                    VStack(alignment: .trailing, spacing: 0) {
                        ForEach(ports, id: \.self) { p in
                            Text(portLabel(p)).font(.system(size: 10, weight: .medium)).foregroundStyle(.secondary)
                                .frame(height: NodeLayout.portRow).frame(maxWidth: .infinity, alignment: .trailing).padding(.trailing, 14)
                        }
                    }.padding(.top, 4)
                }
            }
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .background {
                ZStack(alignment: .leading) {
                    Rectangle().fill(.background)
                    Rectangle().fill(color.gradient).frame(width: 4)
                }
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(borderColor, lineWidth: selected || status != nil ? 2 : 0.5))
            .opacity(node.disabled == true ? 0.45 : 1)
            .shadow(color: glowColor, radius: selected || status == "running" ? 12 : 4, y: selected ? 4 : 2)
            .contentShape(RoundedRectangle(cornerRadius: 14))
            .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .named("canvas"))
                .onChanged { v in
                    if model.dragStart[node.id] == nil { model.checkpoint(); model.dragStart[node.id] = node.position; model.selectedNode = node.id; model.selectedEdge = nil }
                    guard let start = model.dragStart[node.id], let i = model.index(node.id) else { return }
                    let nx = start.x + v.translation.width / model.zoom
                    let ny = start.y + v.translation.height / model.zoom
                    model.flow.nodes[i].position = .init(x: (nx / 4).rounded() * 4, y: (ny / 4).rounded() * 4)
                }
                .onEnded { _ in model.dragStart[node.id] = nil })
            .onTapGesture { model.selectedNode = node.id; model.selectedEdge = nil }
            .contextMenu {
                Button("Duplicar", systemImage: "plus.square.on.square") { model.duplicate(node.id) }
                Button(node.disabled == true ? "Ativar" : "Desativar", systemImage: node.disabled == true ? "eye" : "eye.slash") {
                    if let i = model.index(node.id) { model.checkpoint(); model.flow.nodes[i].disabled = !(node.disabled ?? false) }
                }
                Divider()
                Button("Excluir", systemImage: "trash", role: .destructive) { model.selectedNode = node.id; model.deleteSelection() }
            }

            if def?.inputs ?? true {
                Circle().fill(.background).overlay(Circle().strokeBorder(color, lineWidth: 2))
                    .frame(width: 12, height: 12)
                    .offset(x: -6, y: NodeLayout.header / 2 - 6)
            }
            ForEach(Array(ports.enumerated()), id: \.offset) { i, p in
                Circle().fill(color.gradient).frame(width: 12, height: 12)
                    .overlay(Circle().strokeBorder(.white.opacity(0.9), lineWidth: 1.5))
                    .frame(width: 24, height: 24).contentShape(Circle())
                    .offset(x: size.width - 12, y: NodeLayout.localOutputY(i, count: ports.count) - 12)
                    .highPriorityGesture(DragGesture(minimumDistance: 1, coordinateSpace: .named("canvas"))
                        .onChanged { v in model.connecting = (node.id, p, v.location) }
                        .onEnded { v in finishConnection(port: p, at: v.location) })
                    .help("Arraste para conectar (\(portLabel(p)))")
            }
        }
        .frame(width: size.width, height: size.height, alignment: .topLeading)
    }

    private var borderColor: Color {
        if let status { return statusColor(status) }
        return selected ? .accentColor : Color.primary.opacity(0.12)
    }

    private var glowColor: Color {
        if status == "running" { return .blue.opacity(0.45) }
        return selected ? Color.accentColor.opacity(0.35) : .black.opacity(0.10)
    }

    private var subtitle: String {
        let c = node.config
        switch node.type {
        case "trigger.schedule": return cronHuman(c["cron"]?.stringValue ?? "")
        case "trigger.file": return c["path"]?.stringValue ?? ""
        case "trigger.system": return c["event"]?.stringValue ?? ""
        case "trigger.github": return "\(c["repo"]?.stringValue ?? "") · \(c["event"]?.stringValue ?? "")"
        case "http.request": return "\(c["method"]?.stringValue ?? "GET") \(c["url"]?.stringValue ?? "")"
        case "system.shell": return c["command"]?.stringValue ?? ""
        case "logic.if": return c["condition"]?.stringValue ?? ""
        default:
            if let p = c["prompt"]?.stringValue { return p }
            if let t = c["title"]?.stringValue { return t }
            return def?.label ?? node.type
        }
    }

    private func finishConnection(port: String, at screen: CGPoint) {
        defer { model.connecting = nil }
        let world = model.toWorld(screen)
        var best: (String, CGFloat)?
        for n in model.flow.nodes where n.id != node.id && (state.nodeType(n.type)?.inputs ?? true) {
            let ip = NodeLayout.inputPoint(n)
            let d = hypot(ip.x - world.x, ip.y - world.y)
            let rect = CGRect(origin: CGPoint(x: n.position.x, y: n.position.y), size: NodeLayout.size(n, state.nodeType(n.type)))
            if rect.contains(world) || d < 30 / model.zoom {
                if best == nil || d < best!.1 { best = (n.id, d) }
            }
        }
        if let target = best?.0 { model.connect(from: node.id, port: port, to: target) }
    }
}


// MARK: - Inspector

struct Inspector: View {
    @Bindable var model: EditorModel
    @Environment(AppState.self) private var state

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let id = model.selectedNode, let i = model.index(id) { nodeInspector(i) }
                else if let eid = model.selectedEdge { edgeInspector(eid) }
                else { flowInspector }
            }.padding(14)
        }
    }

    @ViewBuilder private func nodeInspector(_ i: Int) -> some View {
        let node = model.flow.nodes[i]
        let def = state.nodeType(node.type)
        HStack(spacing: 8) {
            Image(systemName: def?.icon ?? "square").foregroundStyle(.white).frame(width: 28, height: 28)
                .background(categoryColor(def?.category ?? ""), in: RoundedRectangle(cornerRadius: 6))
            VStack(alignment: .leading) {
                Text(def?.label ?? node.type).font(.headline)
                Text(categoryLabel(def?.category ?? "")).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Button(role: .destructive) { model.deleteSelection() } label: { Image(systemName: "trash") }.buttonStyle(.borderless)
        }
        if let d = def?.description { Text(d).font(.caption).foregroundStyle(.secondary) }
        VStack(alignment: .leading, spacing: 4) {
            Text("Nome").font(.caption.weight(.semibold))
            TextField("Nome", text: Binding(get: { model.flow.nodes[safe: i]?.name ?? "" }, set: { if model.flow.nodes.indices.contains(i) { model.flow.nodes[i].name = $0 } }))
                .textFieldStyle(.roundedBorder)
            Text("Use em templates: {{steps.\(node.name).campo}}").font(.caption2).foregroundStyle(.secondary).textSelection(.enabled)
        }
        Toggle("Desativado (passa a entrada adiante)", isOn: Binding(get: { node.disabled ?? false }, set: { model.flow.nodes[i].disabled = $0 }))
        Divider()
        if let def {
            let main = def.fields.filter { !["timeoutSec", "retryMax", "continueOnError"].contains($0.key) }
            let adv = def.fields.filter { ["timeoutSec", "retryMax", "continueOnError"].contains($0.key) }
            DynamicForm(fields: main, config: Binding(get: { model.flow.nodes[safe: i]?.config ?? [:] }, set: { if model.flow.nodes.indices.contains(i) { model.flow.nodes[i].config = $0 } }), idPrefix: node.id)
            if !adv.isEmpty {
                DisclosureGroup("Avançado") {
                    DynamicForm(fields: adv, config: Binding(get: { model.flow.nodes[safe: i]?.config ?? [:] }, set: { if model.flow.nodes.indices.contains(i) { model.flow.nodes[i].config = $0 } }), idPrefix: node.id + "adv")
                }.font(.callout)
            }
        }
        if node.type == "trigger.webhook", let hook = model.saved.webhooks?.first(where: { $0.nodeId == node.id }) {
            VStack(alignment: .leading, spacing: 8) {
                if let lan = hook.lanUrl {
                    WebhookURLRow(title: "Na rede local", subtitle: "Outros aparelhos na mesma rede", icon: "wifi", url: lan)
                    if let ip = hook.ipUrl { WebhookURLRow(title: "Pelo IP", subtitle: "Se o nome .local não resolver", icon: "number", url: ip) }
                } else {
                    Label("Acesso pela rede desligado (Ajustes → Rede)", systemImage: "wifi.slash").font(.caption).foregroundStyle(.secondary)
                }
                WebhookURLRow(title: "Neste Mac", subtitle: "Scripts e apps locais", icon: "desktopcomputer", url: hook.url)
                Text("curl -X POST '\(hook.lanUrl ?? hook.url)' -H 'Content-Type: application/json' -d '{\"url\":\"https://example.com\"}'")
                    .font(.caption2.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                Divider().padding(.vertical, 2)
                Text("Como os dados chegam").font(.caption.weight(.semibold))
                Text("Cada campo do JSON enviado (ou da URL, ?campo=valor) vira **{{trigger.campo}}** nos próximos nós. Ex.: `{\"url\": \"…\"}` → `{{trigger.url}}`.\nTambém disponíveis: `{{trigger.body}}`, `{{trigger.query}}`, `{{trigger.headers}}`.")
                    .font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                Text("Para receber o resultado na resposta HTTP, escolha Resposta = “Aguardar resultado do fluxo”. A chave na URL protege o webhook: não compartilhe fora da rede.")
                    .font(.caption).foregroundStyle(.secondary)
            }.card(padding: 12)
        } else if node.type == "trigger.webhook" {
            Text("Salve o fluxo para gerar a URL do webhook.").font(.caption).foregroundStyle(.secondary)
        }
        connections(node)
        if let runId = model.liveRunId, let step = state.runDetails[runId]?.steps?.last(where: { $0.nodeId == node.id }) {
            Divider()
            HStack { Text("Última execução").font(.caption.weight(.semibold)); Spacer(); StatusBadge(status: step.status) }
            if let e = step.error { Text(e).font(.caption).foregroundStyle(.red).textSelection(.enabled) }
            if let out = step.output { CodeBlock(text: out.prettyJSON, maxHeight: 220) }
            let log = state.liveLogs[step.id] ?? step.log ?? ""
            if !log.isEmpty { CodeBlock(text: log, maxHeight: 160) }
        }
    }

    @ViewBuilder private func connections(_ node: FlowNode) -> some View {
        let incoming = model.flow.edges.filter { $0.to == node.id }
        let outgoing = model.flow.edges.filter { $0.from == node.id }
        if !incoming.isEmpty || !outgoing.isEmpty {
            Divider()
            Text("Conexões").font(.caption.weight(.semibold))
            ForEach(incoming) { e in edgeRow(e, label: "← \(model.node(e.from)?.name ?? "?")\(e.fromPort == "out" ? "" : " (\(portLabel(e.fromPort)))")") }
            ForEach(outgoing) { e in edgeRow(e, label: "→ \(model.node(e.to)?.name ?? "?")\(e.fromPort == "out" ? "" : " (\(portLabel(e.fromPort)))")") }
        }
    }

    private func edgeRow(_ e: FlowEdge, label: String) -> some View {
        HStack {
            Text(label).font(.caption)
            Spacer()
            Button { model.checkpoint(); model.flow.edges.removeAll { $0.id == e.id } } label: { Image(systemName: "xmark.circle") }.buttonStyle(.borderless)
        }
    }

    @ViewBuilder private func edgeInspector(_ id: String) -> some View {
        if let e = model.flow.edges.first(where: { $0.id == id }) {
            Text("Conexão").font(.headline)
            Text("\(model.node(e.from)?.name ?? "?") (\(portLabel(e.fromPort))) → \(model.node(e.to)?.name ?? "?")")
            Button("Remover conexão", role: .destructive) { model.deleteSelection() }
        }
    }

    @ViewBuilder private var flowInspector: some View {
        Text("Configurações do fluxo").font(.headline)
        VStack(alignment: .leading, spacing: 4) {
            Text("Descrição").font(.caption.weight(.semibold))
            BufferedTextEditor(text: $model.flow.description, minHeight: 60, maxHeight: 120)
        }
        Picker("Tipo", selection: $model.flow.kind) { Text("Agente").tag("bot"); Text("Fluxo").tag("flow") }
        Stepper("Execuções simultâneas: \(model.flow.settings.concurrency)", value: $model.flow.settings.concurrency, in: 1...20)
        LabeledContent("Timeout por nó (s)") {
            TextField("", value: $model.flow.settings.timeoutSec, format: .number).textFieldStyle(.roundedBorder).frame(width: 90)
        }
        Stepper("Tentativas extras: \(model.flow.settings.retry.max)", value: $model.flow.settings.retry.max, in: 0...10)
        LabeledContent("Intervalo entre tentativas (s)") {
            TextField("", value: $model.flow.settings.retry.backoffSec, format: .number).textFieldStyle(.roundedBorder).frame(width: 90)
        }
        Toggle("Retomar execuções interrompidas ao ligar o Mac", isOn: $model.flow.settings.resumeOnBoot)
        Picker("Ao concluir", selection: $model.flow.settings.resultMode) {
            Text("Abrir janela com o resultado").tag("popup")
            Text("Só guardar em Pendentes").tag("inbox")
        }
        .help("Vale para nós “Mostrar resultado”. Em ambos os casos o resultado fica em Pendentes até você ver.")
        Picker("Notificar", selection: $model.flow.settings.notifyOn) {
            Text("Nunca").tag("never"); Text("Só em erro").tag("error"); Text("Sempre").tag("always")
        }
        Divider()
        Text("Dicas").font(.caption.weight(.semibold))
        Text("""
        • Arraste da bolinha de saída até outro nó para conectar.
        • Clique numa conexão e aperte Delete para remover.
        • Templates: {{trigger.campo}}, {{input.campo}}, {{steps.Nome.text}}, {{vars.x}}, {{item}} (dentro de loops).
        • ⌘S salva, ⌘↩ executa, ⌘Z desfaz.
        """).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
    }
}

extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}

struct WebhookURLRow: View {
    let title: String
    let subtitle: String
    let icon: String
    let url: String
    @State private var copied = false
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Label(title, systemImage: icon).font(.caption.weight(.semibold))
                Text(subtitle).font(.caption2).foregroundStyle(.secondary)
                Spacer()
                Button(copied ? "Copiado" : "Copiar") {
                    NSPasteboard.general.clearContents(); NSPasteboard.general.setString(url, forType: .string)
                    copied = true
                    Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
                }
                .buttonStyle(.borderless).font(.caption)
            }
            Text(url).font(.caption2.monospaced()).foregroundStyle(.secondary).textSelection(.enabled).lineLimit(3)
        }
    }
}
