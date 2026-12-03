import SwiftUI
import AppKit

// MARK: - Block model

/// A parsed piece of an agent response.
indirect enum RichBlock: Identifiable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case list(items: [ListItem], ordered: Bool, start: Int)
    case quote([RichBlock])
    case callout(kind: String, title: String?, body: [RichBlock])
    case code(lang: String, text: String)
    case table(header: [String], rows: [[String]], align: [TextAlignment])
    case rule
    case widget(kind: String, json: JSONValue, raw: String)

    var id: String { UUID().uuidString }
}

struct ListItem: Identifiable {
    let id = UUID()
    var text: String
    var checked: Bool?            // task lists: - [ ] / - [x]
    var children: [RichBlock] = []
}

/// Fenced block languages rendered as widgets instead of code.
let widgetKinds: Set<String> = ["chart", "kpi", "kpis", "metrics", "table", "timeline", "steps", "progress", "card", "cards", "alert", "callout", "status"]

// MARK: - Parser (GitHub-flavored markdown subset + widget fences)

enum RichParser {
    /// Removes characters that render as "?" boxes: icon-font glyphs (Private Use Areas) and control chars.
    static func sanitize(_ text: String) -> String {
        let scalars = text.unicodeScalars.filter { s in
            let v = s.value
            if (0xE000...0xF8FF).contains(v) || (0xF0000...0x10FFFF).contains(v) { return false }
            if v < 0x20 && v != 0x0A && v != 0x09 { return false }
            return v != 0xFFFD
        }
        return String(String.UnicodeScalarView(scalars))
    }

    static func parse(_ text: String) -> [RichBlock] {
        let lines = sanitize(text).replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var i = 0
        return parseBlocks(lines, &i, indent: 0)
    }

    private static func indentOf(_ s: String) -> Int {
        var n = 0
        for c in s { if c == " " { n += 1 } else if c == "\t" { n += 4 } else { break } }
        return n
    }

    private static func listMarker(_ s: String) -> (ordered: Bool, number: Int, rest: String)? {
        let t = s.trimmingCharacters(in: .whitespaces)
        for m in ["- ", "* ", "+ ", "• "] where t.hasPrefix(m) { return (false, 0, String(t.dropFirst(m.count))) }
        if let dot = t.firstIndex(where: { $0 == "." || $0 == ")" }), let n = Int(t[t.startIndex..<dot]),
           t.index(after: dot) < t.endIndex, t[t.index(after: dot)] == " " {
            return (true, n, String(t[t.index(dot, offsetBy: 2)...]))
        }
        return nil
    }

    private static func isTableSep(_ s: String) -> Bool {
        let t = s.trimmingCharacters(in: .whitespaces)
        guard t.contains("-"), t.contains("|") || t.hasPrefix(":") || t.hasPrefix("-") else { return false }
        return t.allSatisfy { "|:- ".contains($0) }
    }

    private static func cells(_ s: String) -> [String] {
        var t = s.trimmingCharacters(in: .whitespaces)
        if t.hasPrefix("|") { t.removeFirst() }
        if t.hasSuffix("|") { t.removeLast() }
        return t.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
    }

    private static func parseBlocks(_ lines: [String], _ i: inout Int, indent: Int) -> [RichBlock] {
        var out: [RichBlock] = []
        var para: [String] = []
        func flush() { if !para.isEmpty { out.append(.paragraph(para.joined(separator: "\n"))); para = [] } }

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if indent > 0 && !trimmed.isEmpty && indentOf(line) < indent { break }
            if trimmed.isEmpty { flush(); i += 1; if indent > 0, i < lines.count, indentOf(lines[i]) < indent, !lines[i].trimmingCharacters(in: .whitespaces).isEmpty { break }; continue }

            // Fenced code / widget
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
                flush()
                let fence = String(trimmed.prefix(3))
                let lang = trimmed.dropFirst(3).trimmingCharacters(in: .whitespaces).lowercased()
                var body: [String] = []
                i += 1
                while i < lines.count && !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence) { body.append(lines[i]); i += 1 }
                i += 1
                let raw = body.joined(separator: "\n")
                let kind = lang.split(separator: " ").first.map(String.init) ?? ""
                if widgetKinds.contains(kind), let json = JSONValue.parse(raw) {
                    out.append(.widget(kind: kind, json: json, raw: raw))
                } else if kind == "json", let json = JSONValue.parse(raw), let w = json["type"]?.stringValue, widgetKinds.contains(w) {
                    out.append(.widget(kind: w, json: json, raw: raw))
                } else {
                    out.append(.code(lang: kind, text: raw))
                }
                continue
            }
            // Heading
            if trimmed.hasPrefix("#") {
                let level = trimmed.prefix(while: { $0 == "#" }).count
                if level <= 6, trimmed.dropFirst(level).first == " " {
                    flush()
                    out.append(.heading(level: level, text: trimmed.dropFirst(level + 1).trimmingCharacters(in: .whitespaces)))
                    i += 1; continue
                }
            }
            // Rule
            if ["---", "***", "___"].contains(trimmed.replacingOccurrences(of: " ", with: "")) && trimmed.count >= 3 && para.isEmpty {
                out.append(.rule); i += 1; continue
            }
            // Table
            if trimmed.contains("|"), i + 1 < lines.count, isTableSep(lines[i + 1]) {
                flush()
                let header = cells(line)
                let align: [TextAlignment] = cells(lines[i + 1]).map { c in
                    c.hasPrefix(":") && c.hasSuffix(":") ? .center : c.hasSuffix(":") ? .trailing : .leading
                }
                i += 2
                var rows: [[String]] = []
                while i < lines.count, lines[i].contains("|"), !lines[i].trimmingCharacters(in: .whitespaces).isEmpty {
                    rows.append(cells(lines[i])); i += 1
                }
                out.append(.table(header: header, rows: rows, align: align))
                continue
            }
            // Quote / callout  (> [!NOTE] Title)
            if trimmed.hasPrefix(">") {
                flush()
                var inner: [String] = []
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(">") {
                    var l = lines[i].trimmingCharacters(in: .whitespaces).dropFirst()
                    if l.first == " " { l = l.dropFirst() }
                    inner.append(String(l)); i += 1
                }
                if let first = inner.first, first.hasPrefix("[!"), let close = first.firstIndex(of: "]") {
                    let kind = first[first.index(first.startIndex, offsetBy: 2)..<close].lowercased()
                    let title = first[first.index(after: close)...].trimmingCharacters(in: .whitespaces)
                    var j = 0
                    out.append(.callout(kind: kind, title: title.isEmpty ? nil : title, body: parseBlocks(Array(inner.dropFirst()), &j, indent: 0)))
                } else {
                    var j = 0
                    out.append(.quote(parseBlocks(inner, &j, indent: 0)))
                }
                continue
            }
            // List
            if let first = listMarker(line), indentOf(line) <= indent + 3 {
                flush()
                let baseIndent = indentOf(line)
                var items: [ListItem] = []
                let ordered = first.ordered
                while i < lines.count, let m = listMarker(lines[i]), indentOf(lines[i]) == baseIndent, m.ordered == ordered {
                    var text = m.rest
                    var checked: Bool?
                    if text.hasPrefix("[ ] ") { checked = false; text = String(text.dropFirst(4)) }
                    else if text.lowercased().hasPrefix("[x] ") { checked = true; text = String(text.dropFirst(4)) }
                    i += 1
                    // continuation lines & nested blocks
                    var children: [RichBlock] = []
                    while i < lines.count {
                        let l = lines[i]; let lt = l.trimmingCharacters(in: .whitespaces)
                        if lt.isEmpty {
                            if i + 1 < lines.count, indentOf(lines[i + 1]) > baseIndent, !lines[i + 1].trimmingCharacters(in: .whitespaces).isEmpty { i += 1; continue }
                            break
                        }
                        if indentOf(l) > baseIndent {
                            if listMarker(l) != nil || lt.hasPrefix("```") || lt.hasPrefix(">") || lt.contains("|") {
                                children += parseBlocks(lines, &i, indent: indentOf(l))
                            } else { text += " " + lt; i += 1 }
                        } else { break }
                    }
                    items.append(ListItem(text: text, checked: checked, children: children))
                }
                out.append(.list(items: items, ordered: ordered, start: max(1, first.number)))
                continue
            }
            para.append(trimmed)
            i += 1
        }
        flush()
        return out
    }
}

// MARK: - Inline markdown

func inlineMarkdown(_ s: String) -> AttributedString {
    var a = (try? AttributedString(markdown: s, options: .init(allowsExtendedAttributes: true, interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible))) ?? AttributedString(s)
    // Style inline code
    for run in a.runs where run.inlinePresentationIntent?.contains(.code) == true {
        a[run.range].font = .system(.callout, design: .monospaced)
        a[run.range].backgroundColor = Color.secondary.opacity(0.14)
    }
    for run in a.runs where run.link != nil {
        a[run.range].foregroundColor = .accentColor
        a[run.range].underlineStyle = .single
    }
    return a
}

// MARK: - Renderer

/// Rich, native rendering of agent output: headings, lists, tables, callouts, code, and
/// widget blocks (charts, KPIs, timelines…) emitted as fenced JSON.
struct RichText: View {
    let text: String
    var compact = false

    var body: some View {
        let groups = Self.groupKPIs(RichParser.parse(text))
        VStack(alignment: .leading, spacing: compact ? 8 : 12) {
            ForEach(Array(groups.enumerated()), id: \.offset) { i, g in
                Group {
                    if g.count > 1 {
                        KPIGrid(items: g.compactMap { if case .widget(_, let j, _) = $0 { return j } else { return nil } })
                    } else if let b = g.first {
                        BlockView(block: b, compact: compact)
                    }
                }
                .appearStagger(i)
            }
        }
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Consecutive KPI widgets are laid out side by side.
    static func groupKPIs(_ blocks: [RichBlock]) -> [[RichBlock]] {
        var out: [[RichBlock]] = []
        func isKPI(_ b: RichBlock) -> Bool { if case .widget(let k, _, _) = b { return k == "kpi" }; return false }
        for b in blocks {
            if isKPI(b), let last = out.last?.last, isKPI(last) { out[out.count - 1].append(b) } else { out.append([b]) }
        }
        return out
    }
}

/// Renders a node/run output: rich text (`text`/`message`/string) + `blocks`, or a JSON fallback.
struct RichOutput: View {
    let output: JSONValue
    var body: some View {
        let text = output.stringValue ?? output["text"]?.stringValue ?? output["message"]?.stringValue ?? output["content"]?.stringValue
        let blocks = output["blocks"]?.arrayValue ?? []
        VStack(alignment: .leading, spacing: 14) {
            if let text, !text.isEmpty { RichText(text: text) }
            if !blocks.isEmpty { BlockList(blocks: blocks) }
            if (text ?? "").isEmpty && blocks.isEmpty { CodeCard(lang: "json", text: output.prettyJSON) }
        }
    }
}

struct BlockView: View {
    let block: RichBlock
    var compact = false

    var body: some View {
        switch block {
        case .heading(let level, let text):
            Text(inlineMarkdown(text))
                .font(level == 1 ? .title2.weight(.bold) : level == 2 ? .title3.weight(.semibold) : .headline)
                .padding(.top, level <= 2 ? 6 : 2)
        case .paragraph(let text):
            Text(inlineMarkdown(text)).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
        case .list(let items, let ordered, let start):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Group {
                            if let checked = item.checked {
                                Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(checked ? Color.green : Color.secondary)
                            } else if ordered {
                                Text("\(start + idx).").monospacedDigit().foregroundStyle(.secondary)
                            } else {
                                Circle().fill(Color.accentColor.opacity(0.8)).frame(width: 5, height: 5).offset(y: -3)
                            }
                        }
                        .frame(minWidth: 16, alignment: .trailing)
                        VStack(alignment: .leading, spacing: 6) {
                            Text(inlineMarkdown(item.text)).fixedSize(horizontal: false, vertical: true)
                                .strikethrough(item.checked == true, color: .secondary)
                                .foregroundStyle(item.checked == true ? .secondary : .primary)
                            ForEach(Array(item.children.enumerated()), id: \.offset) { _, c in BlockView(block: c, compact: true) }
                        }
                    }
                }
            }
        case .quote(let inner):
            HStack(spacing: 10) {
                RoundedRectangle(cornerRadius: 2).fill(Color.secondary.opacity(0.4)).frame(width: 3)
                VStack(alignment: .leading, spacing: 6) { ForEach(Array(inner.enumerated()), id: \.offset) { _, c in BlockView(block: c) } }
                    .foregroundStyle(.secondary)
            }
        case .callout(let kind, let title, let body):
            CalloutView(kind: kind, title: title) {
                ForEach(Array(body.enumerated()), id: \.offset) { _, c in BlockView(block: c, compact: true) }
            }
        case .code(let lang, let text):
            CodeCard(lang: lang, text: text)
        case .table(let header, let rows, let align):
            RichTable(header: header, rows: rows, align: align)
        case .rule:
            Divider().padding(.vertical, 4)
        case .widget(let kind, let json, let raw):
            WidgetView(kind: kind, json: json, raw: raw)
        }
    }
}

// MARK: - Building blocks

struct CalloutView<Content: View>: View {
    let kind: String
    let title: String?
    @ViewBuilder var content: Content

    var style: (String, Color, String) {
        switch kind {
        case "warning", "caution", "atencao", "atenção": ("exclamationmark.triangle.fill", .orange, "Atenção")
        case "danger", "error", "erro", "important": ("xmark.octagon.fill", .red, kind == "important" ? "Importante" : "Erro")
        case "success", "ok", "sucesso": ("checkmark.seal.fill", .green, "Sucesso")
        case "tip", "dica": ("lightbulb.fill", .yellow, "Dica")
        default: ("info.circle.fill", .blue, "Nota")
        }
    }

    var body: some View {
        let (icon, color, label) = style
        VStack(alignment: .leading, spacing: 6) {
            Label(title ?? label, systemImage: icon).font(.callout.weight(.semibold)).foregroundStyle(color)
            content
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            ZStack(alignment: .leading) {
                Rectangle().fill(color.opacity(0.09))
                Rectangle().fill(color).frame(width: 3)
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
    }
}

struct CodeCard: View {
    let lang: String
    let text: String
    @State private var copied = false
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(lang.isEmpty ? "código" : lang).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                Spacer()
                Button {
                    NSPasteboard.general.clearContents(); NSPasteboard.general.setString(text, forType: .string)
                    copied = true
                    Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
                } label: { Label(copied ? "Copiado" : "Copiar", systemImage: copied ? "checkmark" : "doc.on.doc").font(.caption) }
                    .buttonStyle(.borderless)
            }
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(.background.tertiary)
            Divider()
            ScrollView(.horizontal, showsIndicators: false) {
                Text(text).font(.system(.callout, design: .monospaced)).padding(12).fixedSize()
            }
        }
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.separator.opacity(0.6), lineWidth: 0.5))
    }
}

/// Pipe-table / JSON-table renderer: header band, zebra rows, numeric columns right-aligned.
struct RichTable: View {
    let header: [String]
    let rows: [[String]]
    var align: [TextAlignment] = []
    var title: String? = nil
    @State private var expanded = false

    private func isNumeric(_ col: Int) -> Bool {
        let vals = rows.compactMap { $0.indices.contains(col) ? $0[col] : nil }.filter { !$0.isEmpty }
        guard !vals.isEmpty else { return false }
        return vals.allSatisfy { v in
            let t = v.replacingOccurrences(of: "R$", with: "").replacingOccurrences(of: "%", with: "")
                .replacingOccurrences(of: ".", with: "").replacingOccurrences(of: ",", with: "").trimmingCharacters(in: .whitespaces)
            return !t.isEmpty && (Double(t.replacingOccurrences(of: "-", with: "")) != nil)
        }
    }

    private func alignment(_ c: Int) -> Alignment {
        if align.indices.contains(c), align[c] != .leading { return align[c] == .center ? .center : .trailing }
        return isNumeric(c) ? .trailing : .leading
    }

    private var grid: some View {
        Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
            GridRow {
                ForEach(header.indices, id: \.self) { c in
                    Text(inlineMarkdown(header[c])).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                        .textCase(.uppercase)
                        .frame(maxWidth: .infinity, alignment: alignment(c))
                        .padding(.horizontal, 12).padding(.vertical, 8)
                }
            }
            .background(.background.tertiary)
            ForEach(Array(rows.prefix(expanded ? rows.count : 8).indices), id: \.self) { r in
                GridRow {
                    ForEach(header.indices, id: \.self) { c in
                        Text(inlineMarkdown(rows[r].indices.contains(c) ? rows[r][c] : ""))
                            .font(isNumeric(c) ? .callout.monospacedDigit() : .callout)
                            .frame(maxWidth: .infinity, alignment: alignment(c))
                            .padding(.horizontal, 12).padding(.vertical, 7)
                    }
                }
                .background(r % 2 == 1 ? Color.primary.opacity(0.035) : .clear)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let title { Text(title).font(.headline) }
            ViewThatFits(in: .horizontal) {
                grid
                ScrollView(.horizontal, showsIndicators: false) { grid }
            }
            .background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.separator.opacity(0.6), lineWidth: 0.5))
            if rows.count > 8 {
                Button(expanded ? "Mostrar menos" : "Ver todas (\(rows.count))") { withAnimation(.snappy) { expanded.toggle() } }
                    .buttonStyle(.link).font(.callout)
            }
        }
    }
}
