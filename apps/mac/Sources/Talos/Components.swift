import SwiftUI
import AppKit

// MARK: - Status

struct StatusBadge: View {
    let status: String
    var body: some View {
        Label(label, systemImage: icon)
            .font(.caption.weight(.medium))
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(color.opacity(0.15), in: Capsule())
            .foregroundStyle(color)
            .labelStyle(.titleAndIcon)
    }
    var label: String {
        switch status {
        case "queued": "Na fila"; case "running": "Rodando"; case "waiting": "Aguardando"; case "success": "Sucesso"
        case "error": "Erro"; case "cancelled": "Cancelado"; case "interrupted": "Interrompido"; case "skipped": "Pulado"
        case "ok": "Conectado"; case "missing_secret": "Falta segredo"; case "unknown": "Não testado"
        case "pending": "Pendente"; case "approved": "Aprovado"; case "rejected": "Rejeitado"; case "submitted": "Enviado"
        case "expired": "Expirado"; case "dismissed": "Descartado"
        default: status
        }
    }
    var icon: String {
        switch status {
        case "queued": "tray"; case "running": "play.circle"; case "waiting", "pending": "hourglass"
        case "success", "ok", "approved", "submitted": "checkmark.circle"; case "error", "rejected": "xmark.octagon"
        case "cancelled", "dismissed": "stop.circle"; case "interrupted", "expired": "exclamationmark.triangle"
        case "missing_secret": "key"; default: "circle"
        }
    }
    var color: Color {
        switch status {
        case "running": .blue; case "waiting", "pending", "missing_secret": .orange
        case "success", "ok", "approved", "submitted": .green; case "error", "rejected": .red
        case "interrupted", "expired": .yellow; default: .secondary
        }
    }
}

struct StatusDot: View {
    let status: String
    var body: some View {
        Circle().fill(StatusBadge(status: status).color).frame(width: 8, height: 8)
            .overlay { if status == "running" { Circle().stroke(Color.blue.opacity(0.4), lineWidth: 3).scaleEffect(1.6) } }
    }
}

// MARK: - JSON / text viewers

struct CodeBlock: View {
    let text: String
    var maxHeight: CGFloat = 260
    var body: some View {
        ScrollView([.vertical, .horizontal]) {
            Text(text.isEmpty ? "—" : text)
                .font(.system(.caption, design: .monospaced))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(8)
        }
        .frame(maxHeight: maxHeight)
        .background(.background.tertiary, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(.separator.opacity(0.5), lineWidth: 0.5))
    }
}

struct Toast: View {
    let text: String
    var body: some View {
        Text(text).font(.callout).padding(.horizontal, 14).padding(.vertical, 8)
            .background(.regularMaterial, in: Capsule()).shadow(radius: 4)
    }
}

struct EmptyState: View {
    let icon: String; let title: String; let message: String
    var action: (String, () -> Void)? = nil
    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: icon)
        } description: {
            Text(message)
        } actions: {
            if let action { Button(action.0, action: action.1).prominentStyle() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct OfflineBanner: View {
    @Environment(AppState.self) private var state
    var body: some View {
        if !state.connected {
            HStack(spacing: 12) {
                Image(systemName: "bolt.slash.fill").font(.title3).foregroundStyle(.orange)
                VStack(alignment: .leading, spacing: 2) {
                    Text("O daemon do Talos não está respondendo").font(.callout.weight(.semibold))
                    Text("npm run talos -- service install").font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                }
                Spacer()
                Button("Tentar de novo") { Task { await state.refreshAll() } }.glassButtonStyle()
            }
            .padding(12)
            .glassSurface(cornerRadius: 14)
            .padding(12)
        }
    }
}

// MARK: - Simple markdown

struct MarkdownText: View {
    let text: String
    var body: some View {
        if let a = try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
            Text(a).textSelection(.enabled)
        } else {
            Text(text).textSelection(.enabled)
        }
    }
}

// MARK: - Dynamic form generated from daemon field schema

struct DynamicForm: View {
    let fields: [FieldDef]
    @Binding var config: Config
    var idPrefix: String = ""

    var body: some View {
        ForEach(fields) { f in
            FieldEditor(field: f, value: binding(f.key))
                .id(idPrefix + f.key)
        }
    }

    private func binding(_ key: String) -> Binding<JSONValue?> {
        Binding(get: { config[key] }, set: { v in
            if let v, !v.isNull { config[key] = v } else { config.removeValue(forKey: key) }
        })
    }
}

struct FieldEditor: View {
    let field: FieldDef
    @Binding var value: JSONValue?
    @Environment(AppState.self) private var state

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if field.type != "boolean" {
                HStack(spacing: 4) {
                    Text(field.label).font(.caption.weight(.semibold))
                    if field.required == true { Text("*").foregroundStyle(.red).font(.caption) }
                }
            }
            editor
            if let help = field.help { Text(help).font(.caption2).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
        }
        .padding(.vertical, 2)
    }

    private var stringBinding: Binding<String> {
        Binding(get: { value?.display ?? "" }, set: { value = $0.isEmpty ? nil : .string($0) })
    }

    @ViewBuilder private var editor: some View {
        switch field.type {
        case "text":
            BufferedTextEditor(text: stringBinding, minHeight: 90, maxHeight: 260)
        case "code":
            BufferedTextEditor(text: stringBinding, monospaced: true, minHeight: 60, maxHeight: 260)
        case "number":
            TextField(field.placeholder ?? "", text: Binding(
                get: { value?.display ?? "" },
                set: { s in value = s.isEmpty ? nil : Double(s.replacingOccurrences(of: ",", with: ".")).map { .number($0) } ?? .string(s) }
            )).textFieldStyle(.roundedBorder)
        case "boolean":
            Toggle(field.label, isOn: Binding(get: { value?.boolValue ?? field.default?.boolValue ?? false }, set: { value = .bool($0) }))
        case "select":
            Picker("", selection: Binding(get: { value?.stringValue ?? field.default?.stringValue ?? "" }, set: { value = .string($0) })) {
                ForEach(field.options ?? [], id: \.value) { Text($0.label).tag($0.value) }
            }.labelsHidden()
        case "json", "keyvalue":
            JSONFieldEditor(value: $value)
        case "list":
            BufferedTextEditor(text: Binding(
                get: { value?.arrayValue?.map(\.display).joined(separator: "\n") ?? "" },
                set: { s in value = .array(s.split(separator: "\n", omittingEmptySubsequences: false).map { .string(String($0)) }) }
            ), monospaced: true, minHeight: 60, maxHeight: 140)
        case "integration":
            let types = field.integrationTypes ?? []
            let list = state.integrations.filter { types.isEmpty || types.contains($0.type) }
            Picker("", selection: Binding(get: { value?.stringValue ?? "" }, set: { value = $0.isEmpty ? nil : .string($0) })) {
                Text("Automático (primeira disponível)").tag("")
                ForEach(list) { i in Text("\(i.name) — \(i.status == "ok" ? "✓" : "!")").tag(i.id) }
            }.labelsHidden()
            if list.isEmpty { Text("Nenhuma integração deste tipo. Cadastre em Integrações.").font(.caption2).foregroundStyle(.orange) }
        case "skill":
            Picker("", selection: Binding(get: { value?.stringValue ?? "" }, set: { value = $0.isEmpty ? nil : .string($0) })) {
                Text("Nenhuma").tag("")
                ForEach(state.skills) { Text($0.name).tag($0.id) }
            }.labelsHidden()
        case "flow":
            Picker("", selection: Binding(get: { value?.stringValue ?? "" }, set: { value = $0.isEmpty ? nil : .string($0) })) {
                Text("Selecione…").tag("")
                ForEach(state.flows) { Text($0.name).tag($0.id) }
            }.labelsHidden()
        case "path":
            HStack {
                TextField(field.placeholder ?? "", text: stringBinding).textFieldStyle(.roundedBorder)
                Button { choosePath() } label: { Image(systemName: "folder") }.help("Escolher…")
            }
        case "cron":
            CronField(value: stringBinding)
        case "secret":
            SecureField(field.placeholder ?? "", text: stringBinding).textFieldStyle(.roundedBorder)
        default:
            TextField(field.placeholder ?? "", text: stringBinding).textFieldStyle(.roundedBorder)
        }
    }

    private func choosePath() {
        let p = NSOpenPanel()
        p.canChooseDirectories = true
        p.canChooseFiles = true
        p.allowsMultipleSelection = false
        if p.runModal() == .OK, let url = p.url {
            let home = FileManager.default.homeDirectoryForCurrentUser.path
            value = .string(url.path.replacingOccurrences(of: home, with: "~"))
        }
    }
}

struct JSONFieldEditor: View {
    @Binding var value: JSONValue?
    @State private var text = ""
    @State private var valid = true

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            TextEditor(text: $text).font(.system(.callout, design: .monospaced)).frame(minHeight: 70, maxHeight: 260)
                .scrollContentBackground(.hidden).padding(4)
                .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(valid ? Color.secondary.opacity(0.2) : .red))
                .onChange(of: text) { _, t in commit(t) }
            if !valid { Text("JSON inválido — salvo como texto").font(.caption2).foregroundStyle(.red) }
        }
        .onAppear {
            if let v = value { text = v.stringValue ?? v.prettyJSON } else { text = "" }
        }
    }

    private func commit(_ t: String) {
        let trimmed = t.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { value = nil; valid = true; return }
        if let parsed = JSONValue.parse(trimmed), trimmed.first == "{" || trimmed.first == "[" { value = parsed; valid = true }
        else { value = .string(t); valid = trimmed.contains("{{") }
    }
}

struct CronField: View {
    @Binding var value: String
    @Environment(AppState.self) private var state
    @State private var preview: [String] = []
    @State private var error: String?

    static let presets: [(String, String)] = [
        ("A cada 5 minutos", "*/5 * * * *"), ("A cada hora", "0 * * * *"), ("Todo dia às 9h", "0 9 * * *"),
        ("Dias úteis às 9h", "0 9 * * 1-5"), ("Dias úteis às 18h", "0 18 * * 1-5"), ("Segunda às 8h", "0 8 * * 1"),
        ("Dia 1 do mês às 8h", "0 8 1 * *"),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                TextField("0 9 * * 1-5", text: $value).textFieldStyle(.roundedBorder).font(.system(.body, design: .monospaced))
                Menu("Presets") { ForEach(Self.presets, id: \.1) { p in Button(p.0) { value = p.1 } } }.fixedSize()
            }
            if let error { Text(error).font(.caption2).foregroundStyle(.red) }
            else if !preview.isEmpty {
                Text("Próximas: " + preview.prefix(3).map { Dates.short($0) }.joined(separator: " · ")).font(.caption2).foregroundStyle(.secondary)
            }
        }
        .task(id: value) {
            try? await Task.sleep(for: .milliseconds(300))
            guard let r: JSONValue = try? await state.client.request("POST", "/cron/preview", body: ["cron": value]) else { return }
            error = r["error"]?.stringValue
            preview = r["next"]?.arrayValue?.compactMap(\.stringValue) ?? []
        }
    }
}


func categoryColor(_ c: String) -> Color {
    switch c {
    case "trigger": .orange; case "ai": .purple; case "browser": .teal; case "http": .blue
    case "system": .gray; case "logic": .indigo; case "human": .pink; case "output": .green
    default: .secondary
    }
}

func categoryLabel(_ c: String) -> String {
    switch c {
    case "trigger": "Gatilhos"; case "ai": "IA / Agentes"; case "browser": "Navegador"; case "http": "HTTP"
    case "system": "Sistema"; case "logic": "Lógica"; case "human": "Humano"; case "output": "Saída"
    default: c
    }
}

/// TextEditor with a local buffer. Binding a TextEditor straight to model state makes macOS reset
/// the caret to the end whenever the parent re-renders; this keeps typing local and only pulls
/// external changes (undo, another field, reload) when they actually differ.
struct BufferedTextEditor: View {
    @Binding var text: String
    var monospaced = false
    var minHeight: CGFloat = 80
    var maxHeight: CGFloat = 240
    @State private var local = ""
    @State private var loaded = false

    var body: some View {
        TextEditor(text: $local)
            .font(monospaced ? .system(.callout, design: .monospaced) : .body)
            .frame(minHeight: minHeight, maxHeight: maxHeight)
            .scrollContentBackground(.hidden)
            .padding(6)
            .background(.background, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(.separator.opacity(0.7), lineWidth: 0.5))
            .onAppear { if !loaded { local = text; loaded = true } }
            .onChange(of: local) { _, v in if v != text { text = v } }
            .onChange(of: text) { _, v in if v != local { local = v } }
    }
}
