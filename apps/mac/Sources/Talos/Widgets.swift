import SwiftUI
import Charts

// Native widgets for rich agent output. Contract mirrors Atena (texpa-one):
//   kpi   { titulo?, valor, formato?, subtitulo?, comparacao?{rotulo,valor,variacao}, meta?{valor,atingido} }
//   chart { titulo?, grafico: barra|linha|rosca, formato?, rotulos[], series[{nome, valores[]}] }
//   table { titulo?, colunas[{chave, rotulo, tipo?}], linhas[{chave: valor}], total? }
// formato/tipo: moeda | numero | percentual (fração: 0.125 = 12,5%) | texto | data (AAAA-MM-DD)

// MARK: - Formatting (pt-BR)

enum Fmt {
    static let locale = Locale(identifier: "pt_BR")

    static func value(_ v: Double, _ formato: String?) -> String {
        switch formato {
        case "moeda": return v.formatted(.currency(code: "BRL").locale(locale))
        case "percentual": return (v).formatted(.percent.precision(.fractionLength(0...1)).locale(locale))
        default:
            return v.formatted(.number.precision(.fractionLength(0...2)).locale(locale))
        }
    }

    static func compact(_ v: Double, _ formato: String?) -> String {
        if formato == "percentual" { return value(v, formato) }
        let a = abs(v)
        let (div, suf): (Double, String) = a >= 1e9 ? (1e9, "bi") : a >= 1e6 ? (1e6, "M") : a >= 1e3 ? (1e3, "k") : (1, "")
        let n = (v / div).formatted(.number.precision(.fractionLength(0...1)).locale(locale))
        return (formato == "moeda" ? "R$ " : "") + n + suf
    }

    static func cell(_ v: JSONValue?, _ tipo: String?) -> String {
        guard let v, !v.isNull else { return "—" }
        if let d = v.doubleValue, tipo == "moeda" || tipo == "numero" || tipo == "percentual" || v.stringValue == nil { return value(d, tipo) }
        if tipo == "data", let s = v.stringValue, s.count >= 10 {
            let p = s.prefix(10).split(separator: "-")
            if p.count == 3 { return "\(p[2])/\(p[1])/\(p[0])" }
        }
        if let b = v.boolValue { return b ? "Sim" : "Não" }
        return v.display
    }
}

let seriesPalette: [Color] = [.indigo, .teal, .orange, .pink, .green, .purple, .blue, .yellow]

// MARK: - Dispatcher

struct WidgetView: View {
    let kind: String
    let json: JSONValue
    var raw: String = ""

    var body: some View {
        switch kind {
        case "kpi": KPICard(json: json)
        case "kpis", "metrics":
            KPIGrid(items: json.arrayValue ?? json["itens"]?.arrayValue ?? json["items"]?.arrayValue ?? [])
        case "chart": ChartCard(json: json)
        case "table": DataTableCard(json: json)
        case "alert", "callout":
            CalloutView(kind: json["nivel"]?.stringValue ?? json["kind"]?.stringValue ?? "note", title: json["titulo"]?.stringValue) {
                Text(inlineMarkdown(json["texto"]?.stringValue ?? json["text"]?.stringValue ?? ""))
            }
        default: CodeCard(lang: kind, text: raw)
        }
    }
}

/// Renders a `blocks` array (from a node output), grouping consecutive KPIs side by side.
struct BlockList: View {
    let blocks: [JSONValue]
    var body: some View {
        let groups = group(blocks)
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(groups.enumerated()), id: \.offset) { i, g in
                Group {
                    if g.count > 1 || g.first?["type"]?.stringValue == "kpi" { KPIGrid(items: g) }
                    else if let b = g.first { WidgetView(kind: b["type"]?.stringValue ?? "", json: b, raw: b.prettyJSON) }
                }
                .appearStagger(i)
            }
        }
    }

    private func group(_ list: [JSONValue]) -> [[JSONValue]] {
        var out: [[JSONValue]] = []
        for b in list {
            if b["type"]?.stringValue == "kpi", let last = out.last, last.first?["type"]?.stringValue == "kpi" { out[out.count - 1].append(b) }
            else { out.append([b]) }
        }
        return out
    }
}

// MARK: - Card frame

struct WidgetCard<Content: View>: View {
    var title: String?
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let title, !title.isEmpty { Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase) }
            content
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(.separator.opacity(0.6), lineWidth: 0.5))
    }
}

// MARK: - KPI

struct KPICard: View {
    let json: JSONValue
    var body: some View {
        let formato = json["formato"]?.stringValue
        WidgetCard(title: json["titulo"]?.stringValue) {
            VStack(alignment: .leading, spacing: 6) {
                Text(json["valor"]?.doubleValue.map { Fmt.value($0, formato) } ?? json["valor"]?.display ?? "—")
                    .font(.system(size: 28, weight: .bold, design: .rounded))
                    .minimumScaleFactor(0.5).lineLimit(1)
                    .contentTransition(.numericText())
                if let sub = json["subtitulo"]?.stringValue { Text(sub).font(.callout).foregroundStyle(.secondary) }
                if let c = json["comparacao"], let varia = c["variacao"]?.doubleValue {
                    HStack(spacing: 6) {
                        Label(Fmt.value(abs(varia), "percentual"), systemImage: varia >= 0 ? "arrowtriangle.up.fill" : "arrowtriangle.down.fill")
                            .font(.callout.weight(.semibold))
                            .foregroundStyle(varia >= 0 ? .green : .red)
                            .labelStyle(.titleAndIcon)
                        Text("\(c["rotulo"]?.stringValue ?? "")\(c["valor"]?.doubleValue.map { ": " + Fmt.value($0, formato) } ?? "")")
                            .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                if let m = json["meta"], let at = m["atingido"]?.doubleValue {
                    VStack(alignment: .leading, spacing: 4) {
                        ProgressView(value: min(max(at, 0), 1))
                            .tint(at >= 1 ? .green : .accentColor)
                        Text("\(Fmt.value(at, "percentual")) da meta\(m["valor"]?.doubleValue.map { " de " + Fmt.value($0, formato) } ?? "")")
                            .font(.caption).foregroundStyle(at >= 1 ? .green : .secondary)
                    }
                    .padding(.top, 2)
                }
            }
        }
    }
}

struct KPIGrid: View {
    let items: [JSONValue]
    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 200), spacing: 12, alignment: .top)], alignment: .leading, spacing: 12) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, k in KPICard(json: k) }
        }
    }
}

// MARK: - Chart

struct ChartPoint: Identifiable {
    let id = UUID()
    let label: String
    let serie: String
    let value: Double
    let order: Int
}

struct ChartCard: View {
    let json: JSONValue
    @State private var appeared = false

    private var formato: String? { json["formato"]?.stringValue }
    private var labels: [String] { json["rotulos"]?.arrayValue?.map(\.display) ?? [] }
    private var series: [(String, [Double])] {
        (json["series"]?.arrayValue ?? []).enumerated().map { i, s in
            (s["nome"]?.stringValue ?? "Série \(i + 1)", s["valores"]?.arrayValue?.compactMap(\.doubleValue) ?? [])
        }
    }
    private var points: [ChartPoint] {
        series.flatMap { name, vals in vals.enumerated().compactMap { i, v in i < labels.count ? ChartPoint(label: labels[i], serie: name, value: v, order: i) : nil } }
    }
    private var kind: String {
        let g = (json["grafico"]?.stringValue ?? "barra").lowercased()
        if ["linha", "line", "area", "área"].contains(g) { return "linha" }
        if ["rosca", "pizza", "pie", "donut"].contains(g) { return "rosca" }
        return "barra"
    }
    private var horizontal: Bool {
        guard kind == "barra", series.count == 1, labels.count <= 15, !labels.isEmpty else { return false }
        return Double(labels.reduce(0) { $0 + $1.count }) / Double(labels.count) > 6
    }

    var body: some View {
        WidgetCard(title: json["titulo"]?.stringValue) {
            Group {
                switch kind {
                case "rosca": donut
                case "linha": line
                default: horizontal ? AnyView(hbars) : AnyView(bars)
                }
            }
            .opacity(appeared ? 1 : 0)
            .onAppear { withAnimation(.easeOut(duration: 0.26)) { appeared = true } }
        }
    }

    private var colorScale: KeyValuePairs<String, Color> { [:] }

    private func styled<C: View>(_ c: C) -> some View {
        c.chartForegroundStyleScale(domain: series.map(\.0), range: Array(seriesPalette.prefix(max(1, series.count))))
            .chartLegend(series.count > 1 ? .visible : .hidden)
    }

    private var bars: some View {
        styled(Chart(points) { p in
            BarMark(x: .value("Rótulo", p.label), y: .value("Valor", p.value), width: .ratio(series.count > 1 ? 0.8 : 0.6))
                .foregroundStyle(by: .value("Série", p.serie))
                .position(by: .value("Série", p.serie))
                .cornerRadius(4)
        }
        .chartYAxis { AxisMarks(values: .automatic(desiredCount: 3)) { v in
            AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
            AxisValueLabel { if let d = v.as(Double.self) { Text(Fmt.compact(d, formato)) } }
        } }
        .chartXAxis { AxisMarks(values: .automatic(desiredCount: 6)) })
        .frame(height: 180)
    }

    private var hbars: some View {
        let s = series.first?.1 ?? []
        let maxV = max(s.max() ?? 1, 1)
        return VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(labels.enumerated()), id: \.offset) { i, l in
                let v = i < s.count ? s[i] : 0
                HStack(spacing: 10) {
                    Text(l).font(.callout).lineLimit(1).frame(width: 140, alignment: .leading)
                    GeometryReader { g in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Color.primary.opacity(0.07))
                            Capsule().fill(seriesPalette[0].gradient).frame(width: appeared ? g.size.width * CGFloat(v / maxV) : 0)
                        }
                    }
                    .frame(height: 10)
                    Text(Fmt.value(v, formato)).font(.callout.monospacedDigit()).frame(minWidth: 90, alignment: .trailing)
                }
            }
        }
        .animation(.easeOut(duration: 0.5), value: appeared)
    }

    private var line: some View {
        styled(Chart(points) { p in
            LineMark(x: .value("Rótulo", p.label), y: .value("Valor", p.value))
                .foregroundStyle(by: .value("Série", p.serie))
                .interpolationMethod(.catmullRom)
                .lineStyle(StrokeStyle(lineWidth: 2.4, dash: p.serie == series.first?.0 ? [] : [6, 5]))
            if series.count == 1 {
                AreaMark(x: .value("Rótulo", p.label), y: .value("Valor", p.value))
                    .interpolationMethod(.catmullRom)
                    .foregroundStyle(LinearGradient(colors: [seriesPalette[0].opacity(0.25), .clear], startPoint: .top, endPoint: .bottom))
            }
            if p.order == labels.count - 1 {
                PointMark(x: .value("Rótulo", p.label), y: .value("Valor", p.value))
                    .foregroundStyle(by: .value("Série", p.serie))
                    .annotation(position: .top) { Text(Fmt.compact(p.value, formato)).font(.caption2.weight(.semibold)).foregroundStyle(.secondary) }
            }
        }
        .chartYAxis { AxisMarks(values: .automatic(desiredCount: 3)) { v in
            AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
            AxisValueLabel { if let d = v.as(Double.self) { Text(Fmt.compact(d, formato)) } }
        } }
        .chartXAxis { AxisMarks(values: .automatic(desiredCount: 6)) })
        .frame(height: 180)
    }

    private var donut: some View {
        let vals = series.first?.1 ?? []
        let total = max(vals.reduce(0, +), .leastNonzeroMagnitude)
        let slices = labels.enumerated().map { i, l in (l, i < vals.count ? vals[i] : 0, i) }
        return HStack(spacing: 24) {
            Chart(slices, id: \.2) { s in
                SectorMark(angle: .value("Valor", s.1), innerRadius: .ratio(0.62), angularInset: 1.5)
                    .cornerRadius(3)
                    .foregroundStyle(seriesPalette[s.2 % seriesPalette.count].gradient)
            }
            .frame(width: 150, height: 150)
            .overlay {
                VStack(spacing: 0) {
                    Text("Total").font(.caption2).foregroundStyle(.secondary)
                    Text(Fmt.compact(total, formato)).font(.callout.weight(.bold))
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                ForEach(slices, id: \.2) { s in
                    HStack(spacing: 8) {
                        Circle().fill(seriesPalette[s.2 % seriesPalette.count]).frame(width: 9, height: 9)
                        Text(s.0).font(.callout).lineLimit(1)
                        Spacer(minLength: 8)
                        Text(Fmt.value(s.1 / total, "percentual")).font(.callout.monospacedDigit()).foregroundStyle(.secondary)
                    }
                }
            }
            .frame(maxWidth: 280)
        }
    }
}

// MARK: - Data table (JSON)

struct DataTableCard: View {
    let json: JSONValue
    @State private var expanded = false

    var body: some View {
        let cols = (json["colunas"]?.arrayValue ?? []).map { c in
            (key: c["chave"]?.stringValue ?? c.display, label: c["rotulo"]?.stringValue ?? c["chave"]?.stringValue ?? c.display, tipo: c["tipo"]?.stringValue)
        }
        let rows = json["linhas"]?.arrayValue ?? []
        let shown = expanded ? rows : Array(rows.prefix(8))
        let numeric: (String?) -> Bool = { ["moeda", "numero", "percentual", "data"].contains($0 ?? "") }

        let table =
                Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    ForEach(cols.indices, id: \.self) { i in
                        Text(cols[i].label).font(.caption.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
                            .frame(maxWidth: .infinity, alignment: numeric(cols[i].tipo) ? .trailing : .leading)
                            .padding(.horizontal, 10).padding(.vertical, 8)
                    }
                }
                Divider()
                ForEach(shown.indices, id: \.self) { r in
                    GridRow {
                        ForEach(cols.indices, id: \.self) { i in
                            Text(Fmt.cell(shown[r][cols[i].key], cols[i].tipo))
                                .font(numeric(cols[i].tipo) ? .callout.monospacedDigit() : .callout)
                                .lineLimit(2)
                                .frame(maxWidth: .infinity, alignment: numeric(cols[i].tipo) ? .trailing : .leading)
                                .padding(.horizontal, 10).padding(.vertical, 8)
                        }
                    }
                    .background(r % 2 == 1 ? Color.primary.opacity(0.035) : .clear)
                }
                if let total = json["total"] {
                    Divider()
                    GridRow {
                        ForEach(cols.indices, id: \.self) { i in
                            Text(Fmt.cell(total[cols[i].key], i == 0 && total[cols[i].key]?.stringValue != nil ? "texto" : cols[i].tipo))
                                .font(.callout.weight(.bold).monospacedDigit())
                                .frame(maxWidth: .infinity, alignment: numeric(cols[i].tipo) ? .trailing : .leading)
                                .padding(.horizontal, 10).padding(.vertical, 8)
                        }
                    }
                }
            }
        WidgetCard(title: json["titulo"]?.stringValue) {
            ViewThatFits(in: .horizontal) {
                table
                ScrollView(.horizontal, showsIndicators: false) { table }
            }
            if rows.count > 8 {
                Button(expanded ? "Mostrar menos" : "Ver todas (\(rows.count))") { withAnimation(.snappy) { expanded.toggle() } }
                    .buttonStyle(.link).font(.callout)
            }
        }
    }
}

// MARK: - Motion

extension View {
    /// Fade + 8pt rise with a 30ms stagger (capped), like Atena's `enter(i)`.
    func appearStagger(_ index: Int) -> some View { modifier(AppearStagger(index: index)) }
}

struct AppearStagger: ViewModifier {
    let index: Int
    @State private var shown = Snapshotter.active
    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            .offset(y: shown ? 0 : 8)
            .onAppear {
                withAnimation(.easeOut(duration: 0.26).delay(Double(min(index, 6)) * 0.03)) { shown = true }
            }
    }
}
