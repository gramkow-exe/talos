import SwiftUI
import UniformTypeIdentifiers

// MARK: - Helpers

let chatAgents: [(type: String, node: String)] = [("claude_code", "ai.claude"), ("cursor_agent", "ai.cursor"), ("grok", "ai.grok")]

@MainActor
func agentLabel(_ type: String, _ state: AppState) -> String {
    state.integrations.first { $0.type == type }?.name ?? state.integrationType(type)?.label ?? type
}

@MainActor
func agentIcon(_ type: String, _ state: AppState) -> String {
    state.nodeType(chatAgents.first { $0.type == type }?.node ?? "")?.icon ?? "sparkles"
}

func agentNodeColor(_ type: String) -> Color { aiColor(chatAgents.first { $0.type == type }?.node ?? "") }

/// Friendly label for a tool the agent used.
func toolLabel(_ name: String) -> (String, String) {
    let n = name.lowercased()
    if n.contains("read") { return ("Lendo arquivo", "doc.text.magnifyingglass") }
    if n.contains("glob") || n.contains("ls") || n == "list" { return ("Listando arquivos", "folder") }
    if n.contains("grep") || n.contains("search") && !n.contains("web") { return ("Buscando no código", "magnifyingglass") }
    if n.contains("websearch") || n.contains("web_search") { return ("Pesquisando na web", "globe") }
    if n.contains("fetch") || n.contains("web") { return ("Lendo página", "safari") }
    if n.contains("bash") || n.contains("shell") || n.contains("terminal") { return ("Rodando comando", "terminal") }
    if n.contains("edit") || n.contains("write") { return ("Editando arquivo", "pencil") }
    if n.contains("todo") { return ("Organizando tarefas", "checklist") }
    if n.contains("task") || n.contains("agent") { return ("Delegando subtarefa", "person.2") }
    if n.contains("playwright") || n.contains("browser") { return ("Usando o navegador", "safari") }
    return (name, "wrench.and.screwdriver")
}

// MARK: - Chat screen

struct ChatView: View {
    @Environment(AppState.self) private var state
    @State private var search = ""

    var body: some View {
        HStack(spacing: 0) {
            ChatSidebar(search: $search)
                .frame(width: 270)
            Divider()
            Group {
                if let id = state.selectedChatId, state.chats.contains(where: { $0.id == id }) {
                    ConversationView(chatId: id).id(id)
                } else {
                    NewChatHome()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .navigationTitle("Chat")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { state.selectedChatId = nil } label: { Label("Nova conversa", systemImage: "square.and.pencil") }
                    .keyboardShortcut("n", modifiers: [.command])
            }
        }
        .task { await state.refreshChats() }
    }
}

struct ChatSidebar: View {
    @Binding var search: String
    @Environment(AppState.self) private var state
    @State private var renaming: Chat?
    @State private var newTitle = ""

    private var groups: [(String, [Chat])] {
        let list = state.chats.filter { search.isEmpty || $0.title.localizedCaseInsensitiveContains(search) || ($0.lastMessage ?? "").localizedCaseInsensitiveContains(search) }
        let cal = Calendar.current
        var buckets: [(String, [Chat])] = [("Fixadas", []), ("Hoje", []), ("Ontem", []), ("Últimos 7 dias", []), ("Últimos 30 dias", []), ("Mais antigas", [])]
        for c in list {
            let d = Dates.parse(c.updatedAt) ?? .distantPast
            let idx: Int
            if c.pinned { idx = 0 }
            else if cal.isDateInToday(d) { idx = 1 }
            else if cal.isDateInYesterday(d) { idx = 2 }
            else if d > Date().addingTimeInterval(-7 * 86400) { idx = 3 }
            else if d > Date().addingTimeInterval(-30 * 86400) { idx = 4 }
            else { idx = 5 }
            buckets[idx].1.append(c)
        }
        return buckets.filter { !$0.1.isEmpty }
    }

    var body: some View {
        @Bindable var state = state
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Buscar conversas", text: $search).textFieldStyle(.plain)
            }
            .padding(9)
            .background(.background.secondary, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .padding(10)

            List(selection: $state.selectedChatId) {
                ForEach(groups, id: \.0) { title, chats in
                    SwiftUI.Section(title) {
                        ForEach(chats) { c in
                            ChatRow(chat: c).tag(c.id)
                                .contextMenu {
                                    Button("Renomear", systemImage: "pencil") { newTitle = c.title; renaming = c }
                                    Button(c.pinned ? "Desafixar" : "Fixar", systemImage: c.pinned ? "pin.slash" : "pin") {
                                        state.perform { try await state.client.send("PATCH", "/chats/\(c.id)", body: ["pinned": !c.pinned]) }
                                    }
                                    Divider()
                                    Button("Excluir", systemImage: "trash", role: .destructive) {
                                        state.perform { try await state.client.send("DELETE", "/chats/\(c.id)") }
                                    }
                                }
                        }
                    }
                }
            }
            .listStyle(.sidebar)
            .scrollContentBackground(.hidden)
            .overlay {
                if state.chats.isEmpty {
                    Text("Suas conversas aparecem aqui").font(.callout).foregroundStyle(.secondary)
                }
            }
        }
        .alert("Renomear conversa", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Título", text: $newTitle)
            Button("Salvar") {
                if let c = renaming { state.perform { try await state.client.send("PATCH", "/chats/\(c.id)", body: ["title": newTitle]) } }
                renaming = nil
            }
            Button("Cancelar", role: .cancel) { renaming = nil }
        }
    }
}

struct ChatRow: View {
    let chat: Chat
    @Environment(AppState.self) private var state
    var body: some View {
        HStack(spacing: 10) {
            IconTile(symbol: agentIcon(chat.agent, state), color: agentNodeColor(chat.agent), size: 26)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    if chat.pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.orange) }
                    Text(chat.title).lineLimit(1)
                }
                Text(chat.lastMessage?.replacingOccurrences(of: "\n", with: " ") ?? "Sem mensagens")
                    .font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            if chat.running == true { ProgressView().controlSize(.mini) }
        }
        .padding(.vertical, 3)
    }
}

// MARK: - New chat (empty state)

struct NewChatHome: View {
    @Environment(AppState.self) private var state
    @State private var agent: String = ""

    private let suggestions: [(String, String)] = [
        ("Resuma este PDF em tópicos", "doc.richtext"),
        ("Analise esta planilha e me mostre gráficos", "chart.bar"),
        ("Quais foram meus commits de ontem?", "chevron.left.forwardslash.chevron.right"),
        ("Pesquise e compare preços de um produto", "cart"),
    ]

    var body: some View {
        VStack(spacing: 0) {
            Spacer()
            VStack(spacing: 18) {
                LogoMark(size: 72)
                Text("Como posso ajudar?").font(.system(size: 30, weight: .bold, design: .rounded))
                Text("Converse com \(agentLabel(agent.isEmpty ? state.defaultChatAgent : agent, state)). Anexe arquivos, dite por voz e receba respostas com tabelas e gráficos.")
                    .foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 520)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 230), spacing: 10)], spacing: 10) {
                    ForEach(suggestions, id: \.0) { s in
                        Button { start(text: s.0) } label: {
                            HStack(spacing: 10) {
                                Image(systemName: s.1).foregroundStyle(.secondary).frame(width: 18)
                                Text(s.0).font(.callout).multilineTextAlignment(.leading)
                                Spacer(minLength: 0)
                            }
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(.background.secondary, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(.separator.opacity(0.6), lineWidth: 0.5))
                        }
                        .buttonStyle(.plain)
                    }
                }
                .frame(maxWidth: 620)
            }
            .padding(.horizontal, 40)
            Spacer()
            Composer(chatId: nil, agent: $agent, onSend: { text, files in start(text: text, files: files) })
                .frame(maxWidth: 820)
                .padding(.horizontal, 24).padding(.bottom, 20)
        }
        .onAppear { if agent.isEmpty { agent = state.defaultChatAgent } }
    }

    private func start(text: String, files: [URL] = []) {
        let a = agent.isEmpty ? state.defaultChatAgent : agent
        state.perform {
            let chat: Chat = try await state.client.request("POST", "/chats", body: ["agent": a])
            state.upsertChat(chat)
            if state.chatMessages[chat.id] == nil { state.chatMessages[chat.id] = [] }
            state.selectedChatId = chat.id
            try await state.sendChat(chat.id, text: text, files: files)
        }
    }
}

// MARK: - Conversation

struct ConversationView: View {
    let chatId: String
    @Environment(AppState.self) private var state
    @State private var agent = ""
    @State private var dropTarget = false
    @State private var droppedFiles: [URL] = []

    private var chat: Chat? { state.chats.first { $0.id == chatId } }
    private var messages: [ChatMessage] { state.chatMessages[chatId] ?? [] }

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 22) {
                        ForEach(messages) { m in
                            MessageView(message: m, isLast: m.id == messages.last?.id, chat: chat)
                                .id(m.id)
                        }
                        Color.clear.frame(height: 1).id("bottom")
                    }
                    .padding(.horizontal, 28).padding(.vertical, 22)
                    .frame(maxWidth: 860)
                    .frame(maxWidth: .infinity)
                }
                .onChange(of: messages.count) { _, _ in withAnimation(.snappy) { proxy.scrollTo("bottom", anchor: .bottom) } }
                .onChange(of: state.streaming[messages.last?.id ?? ""]?.text.count ?? 0) { _, _ in proxy.scrollTo("bottom", anchor: .bottom) }
                .onAppear { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            Composer(chatId: chatId, agent: $agent, running: chat?.running == true, extraFiles: $droppedFiles,
                     onSend: { text, files in state.perform { try await state.sendChat(chatId, text: text, files: files) } },
                     onStop: { state.perform { try await state.client.send("POST", "/chats/\(chatId)/stop") } })
                .frame(maxWidth: 860)
                .padding(.horizontal, 24).padding(.bottom, 18).padding(.top, 6)
        }
        .overlay {
            if dropTarget {
                RoundedRectangle(cornerRadius: 16).strokeBorder(Color.accentColor, style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
                    .background(Color.accentColor.opacity(0.06))
                    .overlay { Label("Solte para anexar", systemImage: "paperclip").font(.title3.weight(.semibold)).foregroundStyle(Color.accentColor) }
                    .padding(10)
            }
        }
        .onDrop(of: [.fileURL], isTargeted: $dropTarget) { providers in
            for p in providers {
                _ = p.loadObject(ofClass: URL.self) { url, _ in
                    if let url { Task { @MainActor in droppedFiles.append(url) } }
                }
            }
            return true
        }
        .task {
            agent = chat?.agent ?? state.defaultChatAgent
            await state.loadChat(chatId)
        }
        .onChange(of: agent) { _, a in
            guard let c = chat, !a.isEmpty, a != c.agent else { return }
            state.perform { try await state.client.send("PATCH", "/chats/\(chatId)", body: ["agent": a]) }
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            Text(chat?.title ?? "Conversa").font(.headline).lineLimit(1)
            Spacer()
            if let c = chat { ChatSettingsButton(chat: c) }
        }
        .padding(.horizontal, 20).padding(.vertical, 10)
    }
}

struct ChatSettingsButton: View {
    let chat: Chat
    @Environment(AppState.self) private var state
    @State private var show = false
    @State private var cwd = ""
    @State private var model = ""

    var body: some View {
        Button { show.toggle() } label: { Label("Ajustes da conversa", systemImage: "slider.horizontal.3") }
            .labelStyle(.iconOnly)
            .popover(isPresented: $show, arrowEdge: .bottom) {
                Form {
                    Picker("Permissões", selection: Binding(get: { chat.mode }, set: { v in patch(["mode": .string(v)]) })) {
                        Text("Conversar e ler arquivos").tag("read")
                        Text("Pode editar arquivos").tag("edit")
                        Text("Sem restrições").tag("full")
                    }
                    HStack {
                        TextField("Pasta de trabalho", text: $cwd, prompt: Text("~ (padrão)"))
                        Button { choose() } label: { Image(systemName: "folder") }
                    }
                    TextField("Modelo", text: $model, prompt: Text("padrão da integração"))
                    Picker("Skill", selection: Binding(get: { chat.skillId ?? "" }, set: { v in patch(["skillId": v.isEmpty ? .null : .string(v)]) })) {
                        Text("Nenhuma").tag("")
                        ForEach(state.skills) { Text($0.name).tag($0.id) }
                    }
                    HStack {
                        Spacer()
                        Button("Aplicar") { patch(["cwd": cwd.isEmpty ? .null : .string(cwd), "model": model.isEmpty ? .null : .string(model)]); show = false }
                            .keyboardShortcut(.defaultAction)
                    }
                }
                .formStyle(.grouped)
                .frame(width: 400)
                .onAppear { cwd = chat.cwd ?? ""; model = chat.model ?? "" }
            }
    }

    private func patch(_ body: [String: JSONValue]) {
        state.perform { try await state.client.send("PATCH", "/chats/\(chat.id)", body: body) }
    }

    private func choose() {
        let p = NSOpenPanel(); p.canChooseDirectories = true; p.canChooseFiles = false
        if p.runModal() == .OK, let u = p.url { cwd = u.path.replacingOccurrences(of: NSHomeDirectory(), with: "~") }
    }
}

// MARK: - Message

struct MessageView: View {
    let message: ChatMessage
    let isLast: Bool
    let chat: Chat?
    @Environment(AppState.self) private var state
    @State private var hover = false
    @State private var speaking = false

    var body: some View {
        if message.role == "user" { user } else { assistant }
    }

    private var user: some View {
        HStack {
            Spacer(minLength: 80)
            VStack(alignment: .trailing, spacing: 8) {
                if !message.attachments.isEmpty {
                    HStack { Spacer(); ForEach(message.attachments) { AttachmentChip(attachment: $0) } }
                }
                if !message.content.isEmpty {
                    Text(message.content)
                        .textSelection(.enabled)
                        .padding(.horizontal, 14).padding(.vertical, 10)
                        .background(Color.accentColor.opacity(0.14), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                }
            }
        }
    }

    private var assistant: some View {
        let live = state.streaming[message.id]
        let text = message.status == "streaming" ? (live?.text ?? "") : message.content
        let tools = message.status == "streaming" ? (live?.tools ?? []) : message.tools
        let agentType = message.meta?["agent"]?.stringValue ?? chat?.agent ?? "claude_code"
        return HStack(alignment: .top, spacing: 12) {
            IconTile(symbol: agentIcon(agentType, state), color: agentNodeColor(agentType), size: 28)
            VStack(alignment: .leading, spacing: 10) {
                if !tools.isEmpty { ToolStrip(tools: tools, live: message.status == "streaming") }
                if !text.isEmpty { RichText(text: text) }
                if message.status == "streaming" { ThinkingIndicator(since: message.createdAt, tool: tools.last, hasText: !text.isEmpty) }
                if message.status == "error" {
                    VStack(alignment: .leading, spacing: 8) {
                        Label(message.error ?? "Erro", systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red).textSelection(.enabled)
                        if isLast {
                            Button("Tentar de novo") { state.perform { try await state.client.send("POST", "/chats/\(message.chatId)/regenerate") } }
                        }
                    }
                    .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                    .background(.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
                }
                if message.status == "cancelled" { Text("Interrompido").font(.caption).foregroundStyle(.secondary) }
                if message.status == "done" || message.status == "cancelled" { actions(text: text) }
            }
            Spacer(minLength: 0)
        }
        .onHover { hover = $0 }
    }

    private func actions(text: String) -> some View {
        HStack(spacing: 14) {
            Button { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(text, forType: .string); state.flash("Copiado") } label: { Image(systemName: "doc.on.doc") }
                .help("Copiar")
            Button {
                Speaker.shared.onChange = { speaking = Speaker.shared.speakingId == message.id }
                Speaker.shared.toggle(id: message.id, text: text)
            } label: { Image(systemName: speaking ? "stop.circle" : "speaker.wave.2") }
                .help(speaking ? "Parar leitura" : "Ler em voz alta")
            if isLast {
                Button { state.perform { try await state.client.send("POST", "/chats/\(message.chatId)/regenerate") } } label: { Image(systemName: "arrow.clockwise") }
                    .help("Refazer resposta")
            }
            if let ms = message.meta?["durationMs"]?.doubleValue {
                Text("\(message.meta?["agentName"]?.stringValue ?? "") · \(String(format: ms < 60000 ? "%.0fs" : "%.1f min", ms < 60000 ? ms / 1000 : ms / 60000))")
                    .font(.caption2).foregroundStyle(.tertiary)
            }
        }
        .buttonStyle(.borderless)
        .foregroundStyle(.secondary)
        .opacity(hover || isLast ? 1 : 0)
        .animation(.easeOut(duration: 0.15), value: hover)
    }
}

struct ToolStrip: View {
    let tools: [ToolUse]
    let live: Bool
    @State private var expanded = false
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(.snappy) { expanded.toggle() } } label: {
                HStack(spacing: 6) {
                    Image(systemName: "wrench.and.screwdriver").font(.caption)
                    Text(live ? (toolLabel(tools.last?.name ?? "").0 + "…") : "Usou \(tools.count) ferramenta\(tools.count == 1 ? "" : "s")")
                        .font(.caption.weight(.medium))
                    Image(systemName: "chevron.right").font(.caption2).rotationEffect(.degrees(expanded ? 90 : 0))
                }
                .foregroundStyle(.secondary)
                .padding(.horizontal, 10).padding(.vertical, 5)
                .background(Color.primary.opacity(0.06), in: Capsule())
            }
            .buttonStyle(.plain)
            if expanded {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(tools.enumerated()), id: \.offset) { _, t in
                        let (label, icon) = toolLabel(t.name)
                        HStack(spacing: 8) {
                            Image(systemName: icon).frame(width: 16).foregroundStyle(.secondary)
                            Text(label).font(.caption)
                            if let d = t.detail { Text(d).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle) }
                        }
                    }
                }
                .padding(.leading, 10)
            }
        }
    }
}

struct ThinkingIndicator: View {
    let since: String
    let tool: ToolUse?
    let hasText: Bool
    @State private var phase = 0
    @State private var pulse = false

    private let labels = ["Pensando", "Organizando a resposta", "Conferindo os dados", "Quase lá"]

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { ctx in
            let elapsed = Int(ctx.date.timeIntervalSince(Dates.parse(since) ?? ctx.date))
            HStack(spacing: 8) {
                Circle().fill(Color.accentColor.gradient).frame(width: 9, height: 9)
                    .scaleEffect(pulse ? 1.25 : 0.8).opacity(pulse ? 1 : 0.55)
                Text(hasText ? "Escrevendo" : (tool.map { toolLabel($0.name).0 } ?? labels[(elapsed / 4) % labels.count]))
                    .font(.callout).foregroundStyle(.secondary)
                    .contentTransition(.opacity)
                if elapsed >= 6 { Text("\(elapsed)s").font(.caption.monospacedDigit()).foregroundStyle(.tertiary) }
            }
        }
        .onAppear { withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { pulse = true } }
    }
}

struct AttachmentChip: View {
    let attachment: Attachment
    var onRemove: (() -> Void)? = nil
    var body: some View {
        HStack(spacing: 8) {
            if attachment.kind == "image", let img = NSImage(contentsOfFile: attachment.path) {
                Image(nsImage: img).resizable().scaledToFill().frame(width: 34, height: 34).clipShape(RoundedRectangle(cornerRadius: 6))
            } else {
                Image(nsImage: NSWorkspace.shared.icon(forFile: attachment.path)).resizable().frame(width: 28, height: 28)
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(attachment.name).font(.caption.weight(.medium)).lineLimit(1).truncationMode(.middle)
                Text(ByteCountFormatter.string(fromByteCount: Int64(attachment.size), countStyle: .file)).font(.caption2).foregroundStyle(.secondary)
            }
            .frame(maxWidth: 160, alignment: .leading)
            if let onRemove {
                Button(action: onRemove) { Image(systemName: "xmark.circle.fill") }.buttonStyle(.plain).foregroundStyle(.secondary)
            }
        }
        .padding(6).padding(.trailing, 4)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.separator.opacity(0.6), lineWidth: 0.5))
        .onTapGesture(count: 2) { NSWorkspace.shared.open(URL(fileURLWithPath: attachment.path)) }
    }
}

// MARK: - Composer

struct Composer: View {
    let chatId: String?
    @Binding var agent: String
    var running = false
    var extraFiles: Binding<[URL]>? = nil
    let onSend: (String, [URL]) -> Void
    var onStop: (() -> Void)? = nil

    @Environment(AppState.self) private var state
    @State private var text = ""
    @State private var files: [URL] = []
    @State private var dictation = Dictation()
    @State private var baseText = ""
    @FocusState private var focused: Bool

    private var canSend: Bool { !running && (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !files.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(files, id: \.self) { u in
                            AttachmentChip(attachment: Attachment(name: u.lastPathComponent, path: u.path,
                                                                  size: (try? u.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0,
                                                                  kind: ["png", "jpg", "jpeg", "gif", "webp", "heic"].contains(u.pathExtension.lowercased()) ? "image" : "other"),
                                           onRemove: { files.removeAll { $0 == u } })
                        }
                    }
                }
            }
            ZStack(alignment: .topLeading) {
                if text.isEmpty && !dictation.isRecording {
                    Text(chatId == nil ? "Pergunte qualquer coisa…" : "Responder…").foregroundStyle(.tertiary).padding(.top, 1).padding(.leading, 5)
                        .allowsHitTesting(false)
                }
                TextEditor(text: $text)
                    .font(.body)
                    .scrollContentBackground(.hidden)
                    .frame(minHeight: 22, maxHeight: 180)
                    .fixedSize(horizontal: false, vertical: true)
                    .focused($focused)
                    .onKeyPress(.return, phases: .down) { press in
                        if press.modifiers.contains(.shift) || press.modifiers.contains(.option) { return .ignored }
                        send(); return .handled
                    }
            }
            HStack(spacing: 10) {
                Menu {
                    Button("Escolher arquivos…", systemImage: "doc.badge.plus") { pick() }
                    Button("Colar da área de transferência", systemImage: "doc.on.clipboard") { pasteFromClipboard() }
                } label: { Image(systemName: "paperclip") }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .help("Anexar arquivos (ou arraste para a conversa)")

                Menu {
                    ForEach(chatAgents, id: \.type) { a in
                        Button { agent = a.type } label: {
                            let it = state.integrations.first { $0.type == a.type }
                            Label("\(agentLabel(a.type, state))\(it?.status == "ok" ? "" : it == nil ? " (não instalado)" : " (precisa de login)")", systemImage: agentIcon(a.type, state))
                        }
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: agentIcon(agent, state))
                        Text(agentLabel(agent, state)).font(.callout)
                        Image(systemName: "chevron.down").font(.caption2)
                    }
                }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()

                if let warn = agentWarning {
                    Label(warn, systemImage: "exclamationmark.triangle.fill").font(.caption).foregroundStyle(.orange).lineLimit(1)
                }
                if let err = dictation.error { Text(err).font(.caption).foregroundStyle(.red).lineLimit(1) }

                Spacer()

                Button { toggleDictation() } label: {
                    Image(systemName: dictation.isRecording ? "waveform" : "mic")
                        .symbolEffect(.variableColor.iterative, isActive: dictation.isRecording)
                        .foregroundStyle(dictation.isRecording ? Color.red : Color.secondary)
                        .frame(width: 28, height: 28)
                        .background(dictation.isRecording ? Color.red.opacity(0.12 + Double(dictation.level) * 0.3) : .clear, in: Circle())
                }
                .buttonStyle(.plain)
                .help(dictation.isRecording ? "Parar ditado" : "Ditar por voz")

                if running {
                    Button { onStop?() } label: {
                        Image(systemName: "stop.fill").font(.system(size: 11, weight: .bold)).foregroundStyle(.white)
                            .frame(width: 30, height: 30).background(Color.primary.opacity(0.85), in: Circle())
                    }
                    .buttonStyle(.plain).help("Interromper")
                } else {
                    Button { send() } label: {
                        Image(systemName: "arrow.up").font(.system(size: 14, weight: .bold)).foregroundStyle(.white)
                            .frame(width: 30, height: 30).background(canSend ? Color.accentColor : Color.secondary.opacity(0.35), in: Circle())
                    }
                    .buttonStyle(.plain).disabled(!canSend).help("Enviar (↩)")
                }
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .glassSurface(cornerRadius: 22)
        .onAppear { focused = true }
        .onChange(of: dictation.transcript) { _, t in
            guard dictation.isRecording else { return }
            text = baseText.isEmpty ? t : baseText + " " + t
        }
        .onChange(of: extraFiles?.wrappedValue ?? []) { _, new in
            guard !new.isEmpty else { return }
            files.append(contentsOf: new.filter { !files.contains($0) })
            extraFiles?.wrappedValue = []
        }
    }

    private var agentWarning: String? {
        guard let it = state.integrations.first(where: { $0.type == agent }) else { return "não instalado" }
        if it.status == "error" || it.status == "missing_secret" {
            return it.info.contains("login") ? "precisa de login" : "com problema"
        }
        return nil
    }

    private func send() {
        guard canSend else { return }
        if dictation.isRecording { dictation.stop() }
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let f = files
        text = ""; files = []; baseText = ""
        onSend(t, f)
    }

    private func toggleDictation() {
        if dictation.isRecording { dictation.stop() }
        else { baseText = text.trimmingCharacters(in: .whitespaces); dictation.start() }
    }

    private func pick() {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = true
        p.canChooseFiles = true
        p.canChooseDirectories = false
        if p.runModal() == .OK { files.append(contentsOf: p.urls.filter { !files.contains($0) }) }
    }

    /// Pasted image (screenshot) or copied files from Finder.
    private func pasteFromClipboard() {
        let pb = NSPasteboard.general
        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
            files.append(contentsOf: urls); return
        }
        if let img = NSImage(pasteboard: pb), let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
           let png = rep.representation(using: .png, properties: [:]) {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("colado-\(Int(Date().timeIntervalSince1970)).png")
            try? png.write(to: url)
            files.append(url)
        } else {
            state.flash("Nada para colar (copie uma imagem ou arquivos)")
        }
    }
}

extension AppState {
    var defaultChatAgent: String {
        for t in ["claude_code", "cursor_agent", "grok"] where integrations.contains(where: { $0.type == t && $0.status == "ok" }) { return t }
        return integrations.first { ["claude_code", "cursor_agent", "grok"].contains($0.type) }?.type ?? "claude_code"
    }

    /// Uploads attachments into the chat folder, then sends the message.
    func sendChat(_ chatId: String, text: String, files: [URL]) async throws {
        var attachments: [JSONValue] = []
        for f in files {
            let a: JSONValue = try await client.request("POST", "/chats/\(chatId)/attachments", body: ["path": f.path])
            attachments.append(a)
        }
        let body: [String: JSONValue] = ["text": .string(text), "attachments": .array(attachments)]
        try await client.send("POST", "/chats/\(chatId)/messages", body: body)
    }
}
