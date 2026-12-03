import AppKit
import SwiftUI

/// Dev tool: `TALOS_SNAPSHOT=/dir Talos.app/Contents/MacOS/Talos` renders key screens (light + dark)
/// to PNGs with ImageRenderer. Native AppKit-backed controls (List, Table, TextField) render as
/// placeholders, but layout, cards, charts and the flow canvas are captured.
@MainActor
enum Snapshotter {
    static let active = !(ProcessInfo.processInfo.environment["TALOS_SNAPSHOT"] ?? "").isEmpty
    static func runIfRequested() {
        guard let dir = ProcessInfo.processInfo.environment["TALOS_SNAPSHOT"], !dir.isEmpty else { return }
        Task { await run(dir: dir) }
    }

    static func run(dir: String) async {
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let state = AppState.shared
        try? await Task.sleep(for: .seconds(2))
        await state.refreshAll()
        await state.refreshDashboard()
        if let r = state.runs.first { _ = await state.loadRun(r.id) }
        let agentRun = state.runs.first { r in r.status == "success" && state.flows.first { $0.id == r.flowId }?.kind == "bot" }
        if let r = agentRun { _ = await state.loadRun(r.id) }
        let chat = state.chats.first
        if let c = chat { await state.loadChat(c.id) }
        let demo = state.flows.first { $0.id == "flow_demo_ola" } ?? state.flows.first

        for scheme in [ColorScheme.light, .dark] {
            let s = scheme == .light ? "light" : "dark"
            render(DashboardView(), "\(dir)/dashboard-\(s).png", CGSize(width: 1140, height: 1100), scheme)
            render(PageScroll { LazyVGrid(columns: [GridItem(.adaptive(minimum: 320), spacing: 16)], spacing: 16) {
                ForEach(state.flows) { FlowCard(flow: $0) } }.padding(28) },
                   "\(dir)/cards-\(s).png", CGSize(width: 1140, height: 820), scheme)
            if let r = state.runs.first {
                render(RunDetailView(runId: r.id), "\(dir)/rundetail-\(s).png", CGSize(width: 520, height: 1100), scheme, wait: 1)
            }
            if let r = agentRun {
                render(RunDetailView(runId: r.id), "\(dir)/rundetail-agent-\(s).png", CGSize(width: 560, height: 1800), scheme, wait: 1)
            }
            if let demo {
                render(RunNowSheet(flow: demo).frame(width: 720), "\(dir)/runnow-\(s).png", CGSize(width: 720, height: 700), scheme, wait: 1.5)
                let model = EditorModel(flow: demo)
                model.zoom = 0.8
                model.offset = CGSize(width: 40, height: 60)
                render(FlowCanvasPreview(model: model), "\(dir)/canvas-\(s).png", CGSize(width: 1100, height: 520), scheme)
            }
            if let agent = state.flows.first(where: { $0.kind == "bot" && AgentShape.from($0) != nil }), let shape = AgentShape.from(agent) {
                render(AgentPipeline(shape: shape).padding(20), "\(dir)/pipeline-\(s).png", CGSize(width: 1000, height: 130), scheme)
            }
            if let c = chat {
                render(VStack(alignment: .leading, spacing: 22) {
                    ForEach(state.chatMessages[c.id] ?? []) { m in MessageView(message: m, isLast: false, chat: c) }
                }.padding(28), "\(dir)/chat-\(s).png", CGSize(width: 860, height: 1300), scheme)
            }
            render(PendingView(), "\(dir)/pending-\(s).png", CGSize(width: 1000, height: 700), scheme)
            render(NewChatHome(), "\(dir)/chathome-\(s).png", CGSize(width: 1000, height: 760), scheme)
            render(MenuBarView(), "\(dir)/menubar-\(s).png", CGSize(width: 340, height: 560), scheme)
            render(VStack { RichText(text: sampleRich) }.padding(24), "\(dir)/rich-\(s).png", CGSize(width: 760, height: 2300), scheme)
        }
        if ProcessInfo.processInfo.environment["TALOS_SNAPSHOT_QUIT"] == "1" { NSApp.terminate(nil) }
    }

    static func render<V: View>(_ view: V, _ path: String, _ size: CGSize, _ scheme: ColorScheme, wait: Double = 0) {
        let content = view
            .environment(AppState.shared)
            .environment(\.colorScheme, scheme)
            .frame(width: size.width, height: size.height)
            .background(scheme == .dark ? Color(white: 0.12) : Color(white: 0.97))
        let r = ImageRenderer(content: content)
        r.scale = 2
        guard let img = r.cgImage else { return }
        try? NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path))
    }
}

/// Canvas only (no palette/inspector) for snapshots.
struct FlowCanvasPreview: View {
    let model: EditorModel
    @Environment(AppState.self) private var state
    var body: some View {
        ZStack(alignment: .topLeading) {
            GridBackground(zoom: model.zoom, offset: model.offset)
            ForEach(model.flow.edges) { e in
                if let from = model.node(e.from), let to = model.node(e.to) {
                    let a = model.toScreen(NodeLayout.outputPoint(from, state.nodeType(from.type), port: e.fromPort))
                    let b = model.toScreen(NodeLayout.inputPoint(to))
                    EdgeView(from: a, to: b, port: e.fromPort, color: .secondary.opacity(0.6), selected: false, zoom: model.zoom)
                }
            }
            ForEach(model.flow.nodes) { n in
                NodeCard(node: n, def: state.nodeType(n.type), selected: n.id == model.flow.nodes.dropFirst().first?.id, status: nil, model: model)
                    .scaleEffect(model.zoom, anchor: .topLeading)
                    .offset(x: n.position.x * model.zoom + model.offset.width, y: n.position.y * model.zoom + model.offset.height)
            }
        }
    }
}

let sampleRich = """
## Resumo de vendas — novembro
O faturamento cresceu **27%** sobre outubro, puxado pela campanha de Black Friday. A meta mensal está em 76%.

```kpi
{"titulo":"Faturamento","valor":152340.5,"formato":"moeda","subtitulo":"novembro","comparacao":{"rotulo":"vs. outubro","valor":120000,"variacao":0.27},"meta":{"valor":200000,"atingido":0.76}}
```
```kpi
{"titulo":"Pedidos","valor":1284,"formato":"numero","comparacao":{"rotulo":"vs. outubro","valor":1390,"variacao":-0.076}}
```
```kpi
{"titulo":"Ticket médio","valor":118.64,"formato":"moeda","subtitulo":"por pedido"}
```

```chart
{"titulo":"Faturamento por semana","grafico":"barra","formato":"moeda","rotulos":["S1","S2","S3","S4"],"series":[{"nome":"2026","valores":[28000,31000,47000,46340]},{"nome":"2025","valores":[25000,27000,33000,35000]}]}
```

```chart
{"titulo":"Evolução diária","grafico":"linha","formato":"moeda","rotulos":["24/11","25/11","26/11","27/11","28/11","29/11","30/11"],"series":[{"nome":"Vendido","valores":[4200,5100,4800,6900,15400,12100,7300]}]}
```

```chart
{"titulo":"Vendas por canal","grafico":"rosca","formato":"moeda","rotulos":["Loja física","E-commerce","Representantes","Marketplace"],"series":[{"nome":"Vendas","valores":[52000,61000,24000,15340]}]}
```

```chart
{"titulo":"Top regiões","grafico":"barra","formato":"moeda","rotulos":["Sul — Santa Catarina","Sudeste — São Paulo","Sul — Paraná","Nordeste — Bahia"],"series":[{"nome":"Vendas","valores":[61000,48000,27000,16340]}]}
```

```table
{"titulo":"Top clientes","colunas":[{"chave":"cliente","rotulo":"Cliente"},{"chave":"pedidos","rotulo":"Pedidos","tipo":"numero"},{"chave":"valor","rotulo":"Valor","tipo":"moeda"},{"chave":"part","rotulo":"Part.","tipo":"percentual"}],"linhas":[{"cliente":"ACME Têxtil","pedidos":42,"valor":18200,"part":0.12},{"cliente":"Malharia Sul","pedidos":31,"valor":14350.9,"part":0.094},{"cliente":"Confecções Vale","pedidos":18,"valor":9800,"part":0.064}],"total":{"cliente":"Total","pedidos":91,"valor":42350.9,"part":0.278}}
```

### Próximos passos
1. Reforçar estoque das **3 referências** mais vendidas
2. Revisar preço do marketplace (margem abaixo de `12%`)
   - checar frete grátis
   - comparar com concorrência
3. Agendar reunião com representantes

- [x] Relatório enviado ao financeiro
- [ ] Aprovar campanha de dezembro

> [!WARNING] Estoque baixo
> A referência **TX-2041** cobre só 6 dias de venda.

| Referência | Estoque | Cobertura |
|---|---:|---:|
| TX-2041 | 120 | 6 dias |
| TX-1987 | 940 | 31 dias |

```sql
SELECT cliente, SUM(valor) FROM vendas GROUP BY cliente;
```
"""
