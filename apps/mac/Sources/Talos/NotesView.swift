import SwiftUI
import AppKit
import QuickLookUI

// MARK: - Notes (list + live-preview editor)

struct NotesView: View {
    @Environment(AppState.self) private var state
    private var brain: BrainState { state.brain }

    var body: some View {
        @Bindable var brain = state.brain
        HSplitView {
            NotesSidebar()
                .frame(minWidth: 240, idealWidth: 290, maxWidth: 380)
            Group {
                if let id = brain.selectedNoteId {
                    NoteDetail(noteId: id).id(id)
                } else {
                    EmptyState(icon: "note.text", title: "Seu segundo cérebro", message: "Crie uma nota, um checklist ou um desenho. Digite em Markdown: # título, - [ ] tarefa, [[link]], (@amanhã 9h) para lembrar.",
                               action: ("Nova nota", { state.perform { _ = try await brain.createNote() } }))
                }
            }
            .frame(minWidth: 480, maxWidth: .infinity, maxHeight: .infinity)
        }
        .task { await brain.refreshNotes() }
    }
}

struct NotesSidebar: View {
    @Environment(AppState.self) private var state

    var body: some View {
        @Bindable var brain = state.brain
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Buscar notas", text: $brain.search)
                    .textFieldStyle(.plain)
                    .onChange(of: brain.search) { _, _ in Task { await brain.runSearch() } }
                if !brain.search.isEmpty { Button { brain.search = ""; brain.searchResults = nil } label: { Image(systemName: "xmark.circle.fill") }.buttonStyle(.plain).foregroundStyle(.secondary) }
                Menu {
                    Button { state.perform { _ = try await brain.createNote() } } label: { Label("Nota", systemImage: "note.text") }
                    Button { state.perform { _ = try await brain.createNote(body: "# Checklist\n\n- [ ] ") } } label: { Label("Checklist", systemImage: "checklist") }
                    Button { state.perform { _ = try await brain.createNote(kind: "drawing", title: "Desenho") } } label: { Label("Desenho", systemImage: "scribble.variable") }
                    Divider()
                    Button { Task { await brain.openDaily() } } label: { Label("Nota do dia", systemImage: "calendar") }
                } label: { Image(systemName: "square.and.pencil") }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .help("Nova nota")
            }
            .padding(10)
            .background(.background.secondary, in: RoundedRectangle(cornerRadius: 9))
            .padding(10)

            if !brain.meta.folders.isEmpty || !brain.meta.tags.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        filterChip("Todas", active: brain.folderFilter == nil && brain.tagFilter == nil) { brain.folderFilter = nil; brain.tagFilter = nil }
                        ForEach(brain.meta.folders, id: \.self) { f in
                            filterChip(f, symbol: "folder", active: brain.folderFilter == f) { brain.folderFilter = brain.folderFilter == f ? nil : f; brain.tagFilter = nil }
                        }
                        ForEach(brain.meta.tags.prefix(12), id: \.tag) { t in
                            filterChip("#\(t.tag)", active: brain.tagFilter == t.tag) { brain.tagFilter = brain.tagFilter == t.tag ? nil : t.tag; brain.folderFilter = nil }
                        }
                    }
                    .padding(.horizontal, 10)
                }
                .padding(.bottom, 6)
                .onChange(of: brain.folderFilter) { _, _ in Task { await brain.refreshNotes() } }
                .onChange(of: brain.tagFilter) { _, _ in Task { await brain.refreshNotes() } }
            }

            List(selection: $brain.selectedNoteId) {
                ForEach(brain.visibleNotes) { n in
                    NoteRow(note: n).tag(n.id)
                        .contextMenu {
                            Button(n.pinned ? "Desafixar" : "Fixar") { state.perform { _ = try await brain.saveNote(id: n.id, pinned: !n.pinned); await brain.refreshNotes() } }
                            Button("Arquivar") { state.perform { _ = try await brain.saveNote(id: n.id, archived: true); await brain.refreshNotes() } }
                            Divider()
                            Button("Excluir", role: .destructive) { state.perform("Nota excluída") { try await brain.deleteNote(n.id) } }
                        }
                }
            }
            .listStyle(.sidebar)
            .overlay {
                if brain.visibleNotes.isEmpty {
                    Text(brain.searchResults != nil ? "Nada encontrado" : "Nenhuma nota ainda").foregroundStyle(.secondary)
                }
            }
        }
    }

    private func filterChip(_ text: String, symbol: String? = nil, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Chip(text: text, symbol: symbol, color: active ? .accentColor : .secondary)
        }.buttonStyle(.plain)
    }
}

struct NoteRow: View {
    let note: NoteSummary
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 5) {
                if note.pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.orange) }
                if note.isDrawing { Image(systemName: "scribble.variable").font(.caption).foregroundStyle(.purple) }
                Text(note.title).font(.body.weight(.semibold)).lineLimit(1)
                Spacer(minLength: 0)
                if note.openTasks > 0 { Text("\(note.openTasks)").font(.caption2.weight(.semibold)).padding(.horizontal, 6).padding(.vertical, 1).background(.blue.opacity(0.15), in: Capsule()).foregroundStyle(.blue) }
            }
            Text(snippetText).font(.caption).foregroundStyle(.secondary).lineLimit(2)
            HStack(spacing: 6) {
                if !note.folder.isEmpty { Label(note.folder, systemImage: "folder").labelStyle(.titleAndIcon) }
                Text(parseISO(note.updatedAt).map { friendlyDate($0, withTime: false) } ?? "")
            }
            .font(.caption2).foregroundStyle(.tertiary)
        }
        .padding(.vertical, 3)
    }
    private var snippetText: AttributedString {
        guard let s = note.snippet, !s.isEmpty else { return AttributedString(note.preview) }
        var out = AttributedString()
        for (i, part) in s.components(separatedBy: "«").enumerated() {
            if i == 0 { out += AttributedString(part); continue }
            let pieces = part.components(separatedBy: "»")
            var hit = AttributedString(pieces[0]); hit.font = .caption.bold(); hit.foregroundColor = .primary
            out += hit
            if pieces.count > 1 { out += AttributedString(pieces[1...].joined(separator: "»")) }
        }
        return out
    }
}

// MARK: - Detail

struct NoteDetail: View {
    @Environment(AppState.self) private var state
    let noteId: String

    @State private var note: Note?
    @State private var title = ""
    @State private var text = ""
    @State private var lastSaved = ""
    @State private var lastSavedTitle = ""
    @State private var saveTask: Task<Void, Never>?
    @State private var attachments: [NoteAttachment] = []
    @State private var backlinks: [NoteSummary] = []
    @State private var showInspector = false
    @State private var imageCache: [String: NSImage] = [:]
    @State private var saving = false

    private var brain: BrainState { state.brain }

    var body: some View {
        Group {
            if let note {
                if note.isDrawing {
                    DrawingEditor(note: note, title: $title, onTitleCommit: saveTitle)
                } else {
                    editor
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task { await load() }
        .onChange(of: brain.noteTick) { _, _ in
            guard brain.changedNoteId == noteId || brain.changedNoteId == nil else { return }
            Task { await reloadIfClean() }
        }
        .onDisappear { flush() }
    }

    private var editor: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                TextField("Título", text: $title)
                    .textFieldStyle(.plain)
                    .font(.system(size: 26, weight: .bold))
                    .onSubmit(saveTitle)
                    .onChange(of: title) { _, _ in scheduleSave() }
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                Button { pickFiles() } label: { Image(systemName: "paperclip") }.help("Anexar arquivo")
                Button { showInspector.toggle() } label: { Image(systemName: "sidebar.right") }.help("Anexos e backlinks")
                Menu {
                    Button(note?.pinned == true ? "Desafixar" : "Fixar") { toggle(\.pinned) }
                    Menu("Mover para pasta") {
                        Button("Sem pasta") { move("") }
                        ForEach(brain.meta.folders, id: \.self) { f in Button(f) { move(f) } }
                        Divider()
                        Button("Nova pasta…") { promptFolder() }
                    }
                    Button("Arquivar") { toggle(\.archived) }
                    Divider()
                    Button("Excluir", role: .destructive) { state.perform("Nota excluída") { try await brain.deleteNote(noteId) } }
                } label: { Image(systemName: "ellipsis.circle") }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            }
            .buttonStyle(.borderless)
            .padding(.horizontal, 28).padding(.top, 18).padding(.bottom, 4)

            HStack(spacing: 8) {
                if let f = note?.folder, !f.isEmpty { Chip(text: f, symbol: "folder") }
                ForEach(note?.tags ?? [], id: \.self) { Chip(text: "#\($0)", color: .accentColor) }
                Spacer()
                Text("⌘↩ checkbox · Tab aninha · [[ link · (@ lembrete").font(.caption2).foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 28).padding(.bottom, 2)

            HStack(spacing: 0) {
                MarkdownEditor(
                    text: $text, resetKey: noteId,
                    noteTitles: { brain.notes.map(\.title).filter { $0 != title } },
                    imageFor: image(for:),
                    onOpenLink: openLink,
                    onOpenFile: openAttachment,
                    onDropFiles: { urls in await upload(urls) },
                    onPasteImage: { data in await uploadImage(data) }
                )
                .onChange(of: text) { _, _ in scheduleSave() }

                if showInspector {
                    Divider()
                    NoteInspector(attachments: attachments, backlinks: backlinks, onOpenNote: { brain.selectedNoteId = $0 }, onOpenFile: openAttachment, onDelete: { a in
                        Task { await brain.deleteAttachment(a.id); attachments = await brain.attachments(noteId) }
                    })
                    .frame(width: 250)
                }
            }
        }
    }

    // MARK: load / save

    private func load() async {
        guard let n = await brain.loadNote(noteId) else { return }
        note = n; title = n.title; text = n.body; lastSaved = n.body; lastSavedTitle = n.title
        attachments = await brain.attachments(noteId)
        backlinks = (try? await state.client.request("GET", "/notes/\(noteId)/backlinks")) ?? []
        preloadImages()
    }

    private func reloadIfClean() async {
        attachments = await brain.attachments(noteId)
        preloadImages()
        guard saveTask == nil, text == lastSaved, let n = await brain.loadNote(noteId) else { return }
        note = n
        if n.isDrawing { text = n.body; lastSaved = n.body; return }
        if n.body != text { text = n.body; lastSaved = n.body }
        if n.title != title && title == lastSavedTitle { title = n.title; lastSavedTitle = n.title }
    }

    private func scheduleSave() {
        guard note != nil, text != lastSaved || title != lastSavedTitle else { return }
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(700))
            guard !Task.isCancelled else { return }
            await save()
        }
    }

    private func save() async {
        let sentBody = text, sentTitle = title
        saving = true
        defer { saving = false; saveTask = nil }
        let drawing = note?.isDrawing == true
        guard let n = try? await brain.saveNote(id: noteId, title: sentTitle, body: drawing ? nil : sentBody) else { return }
        if drawing { lastSavedTitle = sentTitle; note = n; text = n.body; lastSaved = n.body; return }
        lastSavedTitle = sentTitle
        note = n
        // Apply server normalization (new ^ids, rewritten reminders) only if the user hasn't typed since.
        if text == sentBody { lastSaved = n.body; if n.body != text { text = n.body } } else { lastSaved = sentBody }
        if text != lastSaved { scheduleSave() }
    }

    private func flush() {
        guard note != nil, text != lastSaved || title != lastSavedTitle else { return }
        let id = noteId, t = title, b = text, br = brain
        let drawing = note?.isDrawing == true
        Task { _ = try? await br.saveNote(id: id, title: t, body: drawing ? nil : b) }
    }

    private func saveTitle() { scheduleSave() }

    private func toggle(_ kp: KeyPath<Note, Bool>) {
        guard let n = note else { return }
        state.perform {
            if kp == \Note.pinned { _ = try await brain.saveNote(id: n.id, pinned: !n.pinned) }
            else { _ = try await brain.saveNote(id: n.id, archived: !n.archived); brain.selectedNoteId = nil }
            await brain.refreshNotes()
        }
    }

    private func move(_ folder: String) {
        state.perform { note = try await brain.saveNote(id: noteId, folder: folder); await brain.refreshNotes() }
    }

    private func promptFolder() {
        let alert = NSAlert()
        alert.messageText = "Nova pasta"
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 240, height: 24))
        alert.accessoryView = field
        alert.addButton(withTitle: "Mover"); alert.addButton(withTitle: "Cancelar")
        if alert.runModal() == .alertFirstButtonReturn, !field.stringValue.isEmpty { move(field.stringValue) }
    }

    // MARK: links / attachments

    private func openLink(_ target: String) {
        Task {
            await brain.refreshNotes()
            if let n = brain.notes.first(where: { $0.title.lowercased() == target.lowercased() }) { brain.selectedNoteId = n.id }
            else if let n = try? await brain.createNote(title: target, body: "# \(target)\n\n") { brain.selectedNoteId = n.id }
        }
    }

    private func openAttachment(_ id: String) {
        guard let a = attachments.first(where: { $0.id == id }) else { return }
        NSWorkspace.shared.open(a.url)
    }

    private func image(for key: String) -> NSImage? {
        if let img = imageCache[key] { return img }
        return nil
    }

    private func preloadImages() {
        var cache = imageCache
        for a in attachments where a.isImage && cache["att:\(a.id)"] == nil {
            if let img = NSImage(contentsOf: a.url) { cache["att:\(a.id)"] = img }
        }
        // Embedded drawings: ![[Título]] → that drawing's preview.png attachment.
        let ns = text as NSString
        let embedRE = try! NSRegularExpression(pattern: #"!\[\[([^\]|#^]+)"#)
        let embeds = embedRE.matches(in: text, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range(at: 1)) }
        let pending = embeds.filter { cache["embed:\($0)"] == nil }
        imageCache = cache
        guard !pending.isEmpty else { return }
        Task {
            for title in pending {
                guard let n = brain.notes.first(where: { $0.title.lowercased() == title.lowercased() && $0.isDrawing }) else { continue }
                let atts = await brain.attachments(n.id)
                if let p = atts.last(where: { $0.filename.hasPrefix("preview") }), let img = NSImage(contentsOf: p.url) { imageCache["embed:\(title)"] = img }
            }
        }
    }

    private func pickFiles() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        guard panel.runModal() == .OK else { return }
        Task {
            let mds = await upload(panel.urls)
            if !mds.isEmpty { text += (text.hasSuffix("\n") || text.isEmpty ? "" : "\n") + mds.joined(separator: "\n") + "\n" }
        }
    }

    private func upload(_ urls: [URL]) async -> [String] {
        var out: [String] = []
        for u in urls {
            do {
                let a = try await brain.upload(noteId: noteId, fileURL: u)
                attachments.append(a)
                if a.isImage, let img = NSImage(contentsOf: a.url) { imageCache["att:\(a.id)"] = img }
                out.append(a.isImage ? "![\(a.filename)](attachment:\(a.id))" : "[\(a.filename)](attachment:\(a.id))")
            } catch { state.flash("⚠︎ \(error.localizedDescription)") }
        }
        return out
    }

    private func uploadImage(_ data: Data) async -> String? {
        do {
            let a = try await brain.upload(noteId: noteId, data: data, name: "colado-\(Int(Date().timeIntervalSince1970)).png")
            attachments.append(a)
            if let img = NSImage(data: data) { imageCache["att:\(a.id)"] = img }
            return "![\(a.filename)](attachment:\(a.id))"
        } catch { state.flash("⚠︎ \(error.localizedDescription)"); return nil }
    }
}

struct NoteInspector: View {
    let attachments: [NoteAttachment]
    let backlinks: [NoteSummary]
    var onOpenNote: (String) -> Void
    var onOpenFile: (String) -> Void
    var onDelete: (NoteAttachment) -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Anexos").font(.headline)
                    if attachments.isEmpty { Text("Arraste arquivos para a nota ou cole uma imagem.").font(.caption).foregroundStyle(.secondary) }
                    ForEach(attachments) { a in
                        HStack(spacing: 8) {
                            if a.isImage, let img = NSImage(contentsOf: a.url) {
                                Image(nsImage: img).resizable().scaledToFill().frame(width: 34, height: 34).clipShape(RoundedRectangle(cornerRadius: 6))
                            } else {
                                Image(nsImage: NSWorkspace.shared.icon(forFile: a.path)).resizable().frame(width: 30, height: 30)
                            }
                            VStack(alignment: .leading, spacing: 1) {
                                Text(a.filename).font(.callout).lineLimit(1)
                                Text(ByteCountFormatter.string(fromByteCount: Int64(a.size), countStyle: .file)).font(.caption2).foregroundStyle(.secondary)
                            }
                            Spacer()
                        }
                        .contentShape(Rectangle())
                        .onTapGesture(count: 2) { onOpenFile(a.id) }
                        .contextMenu {
                            Button("Abrir") { onOpenFile(a.id) }
                            Button("Mostrar no Finder") { NSWorkspace.shared.activateFileViewerSelecting([a.url]) }
                            Button("Remover", role: .destructive) { onDelete(a) }
                        }
                    }
                }
                Divider()
                VStack(alignment: .leading, spacing: 8) {
                    Text("Backlinks").font(.headline)
                    if backlinks.isEmpty { Text("Nenhuma nota aponta para esta. Use [[Título]] em outra nota.").font(.caption).foregroundStyle(.secondary) }
                    ForEach(backlinks) { b in
                        Button { onOpenNote(b.id) } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(b.title).font(.callout.weight(.medium))
                                Text(b.preview).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }.buttonStyle(.plain)
                    }
                }
            }
            .padding(16)
        }
        .background(.background.secondary.opacity(0.5))
    }
}
