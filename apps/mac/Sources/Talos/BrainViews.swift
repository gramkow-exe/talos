import SwiftUI

// MARK: - Tasks (aggregated checklists from every note)

struct TasksView: View {
    @Environment(AppState.self) private var state
    @State private var newText = ""
    @State private var newWhen = ""
    @AppStorage("tasks.lastGroup") private var newGroup = "Inbox"
    @State private var dropTargetGroup: String?
    /// Day sections in "Concluídas" whose open/closed state differs from the default (only today open).
    @State private var toggledDays: Set<String> = []

    private let views: [(String, String)] = [("today", "Hoje"), ("overdue", "Atrasadas"), ("upcoming", "Próximas"), ("open", "Abertas"), ("done", "Concluídas")]

    var body: some View {
        @Bindable var brain = state.brain
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 14) {
                PageHeader(title: "Tarefas", subtitle: "Todos os checklists das suas notas, num lugar só") {
                    Picker("", selection: $brain.taskView) { ForEach(views, id: \.0) { Text($0.1).tag($0.0) } }
                        .pickerStyle(.segmented).fixedSize()
                }
                HStack(spacing: 8) {
                    Image(systemName: "plus.circle.fill").foregroundStyle(Color.accentColor).font(.title3)
                    TextField("Nova tarefa", text: $newText).textFieldStyle(.plain).onSubmit(add)
                    Divider().frame(height: 18)
                    Image(systemName: "folder").foregroundStyle(.secondary)
                    GroupComboBox(text: $newGroup, options: brain.taskGroups.map(\.title), placeholder: "Agrupador (digite para criar)", onSubmit: add)
                        .frame(width: 190)
                        .help("Escolha um agrupador ou digite um nome novo para criá-lo")
                    Divider().frame(height: 18)
                    Image(systemName: "bell").foregroundStyle(.orange)
                    TextField("quando? ex: amanhã 9h", text: $newWhen).textFieldStyle(.plain).frame(width: 170).onSubmit(add)
                    Button("Adicionar", action: add).disabled(newText.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                .padding(10)
                .background(.background.secondary, in: RoundedRectangle(cornerRadius: 10))
            }
            .padding(24)

            let groups = brain.taskView == "done" ? groupedByDay(brain.tasks) : grouped(brain.tasks)
            if groups.isEmpty {
                EmptyState(icon: brain.taskView == "done" ? "checkmark.circle" : "sun.max", title: emptyTitle, message: "Escreva - [ ] numa nota, use ⌘↩ no editor ou adicione acima.")
            } else {
                List {
                    ForEach(groups, id: \.noteId) { g in
                        SwiftUI.Section {
                            if g.byDay {
                                if isExpanded(g.noteId) {
                                    ForEach(byNote(g.items), id: \.noteId) { sg in
                                        HStack(spacing: 6) {
                                            Image(systemName: "note.text"); Text(sg.title).font(.subheadline.weight(.semibold))
                                            Text("\(sg.items.count)").font(.caption).foregroundStyle(.tertiary)
                                        }
                                        .foregroundStyle(.secondary)
                                        .padding(.top, 4)
                                        ForEach(sg.items) { t in TaskRow(task: t, baseDepth: t.depth, showNote: true, movable: false) }
                                    }
                                }
                            } else {
                                ForEach(g.items) { t in TaskRow(task: t, baseDepth: g.baseDepth) }
                            }
                        } header: {
                            if g.byDay {
                                Button { toggleDay(g.noteId) } label: {
                                    HStack(spacing: 6) {
                                        Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                                            .rotationEffect(.degrees(isExpanded(g.noteId) ? 90 : 0))
                                        Image(systemName: "calendar"); Text(g.title).font(.headline)
                                        Text("\(g.items.count)").font(.caption).foregroundStyle(.tertiary)
                                        Spacer()
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .foregroundStyle(.secondary)
                            } else {
                                HStack(spacing: 6) {
                                    Button { state.section = .notes; brain.selectedNoteId = g.noteId } label: {
                                        HStack(spacing: 6) { Image(systemName: "note.text"); Text(g.title).font(.headline); Image(systemName: "chevron.right").font(.caption2) }
                                    }.buttonStyle(.plain).foregroundStyle(.secondary)
                                    Text("\(g.items.filter { !$0.done }.count)").font(.caption).foregroundStyle(.tertiary)
                                    Spacer()
                                    if dropTargetGroup == g.noteId { Text("Soltar no fim de \(g.title)").font(.caption).foregroundStyle(Color.accentColor) }
                                }
                                .contentShape(Rectangle())
                                .padding(.vertical, 2)
                                .background(dropTargetGroup == g.noteId ? Color.accentColor.opacity(0.12) : .clear, in: RoundedRectangle(cornerRadius: 6))
                                .dropDestination(for: String.self) { ids, _ in
                                    guard let id = ids.first, brain.tasks.contains(where: { $0.id == id }) else { return false }
                                    state.perform { try await brain.moveTask(id, toNote: g.noteId) }
                                    return true
                                } isTargeted: { dropTargetGroup = $0 ? g.noteId : (dropTargetGroup == g.noteId ? nil : dropTargetGroup) }
                            }
                        }
                    }
                }
                .listStyle(.inset)
                .scrollContentBackground(.hidden)
            }
        }
        .onChange(of: brain.taskView) { _, _ in Task { await brain.refreshTasks() } }
        .task { await brain.refreshTasks() }
    }

    private var emptyTitle: String {
        switch state.brain.taskView {
        case "today": "Nada para hoje 🎉"
        case "overdue": "Nada atrasado"
        case "upcoming": "Nada agendado"
        case "done": "Nenhuma concluída"
        default: "Nenhuma tarefa aberta"
        }
    }

    private var todayKey: String {
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; f.timeZone = .current
        return "day-" + f.string(from: Date())
    }
    private func isExpanded(_ key: String) -> Bool { (key == todayKey) != toggledDays.contains(key) }
    private func toggleDay(_ key: String) {
        withAnimation(.easeInOut(duration: 0.15)) {
            if toggledDays.contains(key) { toggledDays.remove(key) } else { toggledDays.insert(key) }
        }
    }

    /// Splits a day's tasks by group, keeping the order (groups by their most recent completion).
    private func byNote(_ items: [TaskItem]) -> [Group] {
        var order: [String] = []
        var map: [String: [TaskItem]] = [:]
        for t in items { if map[t.noteId] == nil { order.append(t.noteId) }; map[t.noteId, default: []].append(t) }
        return order.map { id in Group(noteId: id, title: map[id]!.first?.noteTitle ?? "", items: map[id]!, baseDepth: 0) }
    }

    private struct Group { let noteId: String; let title: String; let items: [TaskItem]; let baseDepth: Int; var byDay = false }

    /// "Concluídas": one section per completion day (newest first), newest completion first inside it.
    /// Tasks completed before the time was recorded have only a day: they go after the timed ones.
    private func groupedByDay(_ tasks: [TaskItem]) -> [Group] {
        let done = tasks.filter(\.done)
        var order: [String] = []
        var map: [String: [TaskItem]] = [:]
        for t in done {
            let key = t.doneAt ?? ""
            if map[key] == nil { order.append(key) }
            map[key, default: []].append(t)
        }
        order.sort { a, b in a.isEmpty ? false : b.isEmpty ? true : a > b }
        return order.map { key in
            let items = map[key]!.sorted { a, b in
                switch (a.doneTime, b.doneTime) {
                case let (x?, y?): return x > y
                case (.some, nil): return true
                case (nil, .some): return false
                default: return a.noteTitle == b.noteTitle ? a.ord < b.ord : a.noteTitle < b.noteTitle
                }
            }
            return Group(noteId: "day-\(key)", title: dayTitle(key), items: items, baseDepth: 0, byDay: true)
        }
    }

    private func dayTitle(_ ymd: String) -> String {
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; f.timeZone = .current
        guard let d = f.date(from: ymd) else { return "Sem data" }
        let cal = Calendar.current
        let out = DateFormatter(); out.locale = Locale(identifier: "pt_BR")
        out.dateFormat = cal.isDate(d, equalTo: Date(), toGranularity: .year) ? "EEEE, d 'de' MMMM" : "EEEE, d 'de' MMMM 'de' yyyy"
        let full = out.string(from: d)
        if cal.isDateInToday(d) { return "Hoje · \(full)" }
        if cal.isDateInYesterday(d) { return "Ontem · \(full)" }
        return full.prefix(1).uppercased() + full.dropFirst()
    }
    private func grouped(_ tasks: [TaskItem]) -> [Group] {
        var order: [String] = []
        var map: [String: [TaskItem]] = [:]
        for t in tasks { if map[t.noteId] == nil { order.append(t.noteId) }; map[t.noteId, default: []].append(t) }
        return order.map { id in
            let items = map[id]!.sorted { $0.ord < $1.ord }
            return Group(noteId: id, title: items.first?.noteTitle ?? "", items: items, baseDepth: items.map(\.depth).min() ?? 0)
        }
    }

    private func add() {
        let text = newText.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return }
        let when = newWhen.trimmingCharacters(in: .whitespaces)
        state.perform("Tarefa adicionada") {
            let group = newGroup.trimmingCharacters(in: .whitespaces)
            try await state.brain.addTask(text, when: when.isEmpty ? nil : when, group: group.isEmpty ? nil : group)
            newText = ""; newWhen = ""
        }
    }
}

struct TaskRow: View {
    @Environment(AppState.self) private var state
    let task: TaskItem
    var baseDepth = 0
    /// Shows the completion time and the note the task lives in (used when grouped by day).
    var showNote = false
    /// Can be dragged to reorder / change group, and accepts drops (not in the by-day view).
    var movable = true
    @State private var dropTarget = false
    @State private var showInfo = false
    @State private var askNewGroup = false
    @State private var newGroupName = ""

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Button { Task { await state.brain.toggle(task) } } label: {
                Image(systemName: task.done ? "checkmark.square.fill" : "square")
                    .font(.system(size: 16))
                    .foregroundStyle(task.done ? Color.accentColor : .secondary)
            }.buttonStyle(.plain)
            VStack(alignment: .leading, spacing: 4) {
                Text(task.text.isEmpty ? "(sem texto)" : task.text)
                    .foregroundStyle(task.done ? .secondary : .primary)
                HStack(spacing: 6) {
                    if let p = priorityLabel { Chip(text: p.0, color: p.1) }
                    if let d = task.dueDate { Chip(text: friendlyDate(d, withTime: false), symbol: "calendar", color: isOverdue(d, dayOnly: true) ? .red : .blue) }
                    if let r = task.remindDate { Chip(text: friendlyDate(r), symbol: "bell.fill", color: isOverdue(r) && !task.done ? .red : .orange) }
                    if let rep = task.repeat { Chip(text: repeatLabel(rep), symbol: "repeat", color: .purple) }
                }
            }
            Spacer()
            if showNote && task.doneDate != nil {
                Button { showInfo.toggle() } label: { Image(systemName: "info.circle").foregroundStyle(.secondary) }
                    .buttonStyle(.plain)
                    .help("Detalhes")
                    .popover(isPresented: $showInfo, arrowEdge: .trailing) {
                        HStack(spacing: 6) {
                            if let d = task.doneDate { Chip(text: d.formatted(date: .omitted, time: .shortened), symbol: "checkmark", color: .green) }
                        }
                        .padding(10)
                    }
            }
        }
        .padding(.leading, CGFloat(max(0, task.depth - baseDepth)) * 22)
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .overlay(alignment: .top) {
            if dropTarget {
                Capsule().fill(Color.accentColor).frame(height: 2)
                    .padding(.leading, CGFloat(max(0, task.depth - baseDepth)) * 22)
                    .offset(y: -4)
            }
        }
        .modifier(TaskDragDrop(task: task, enabled: movable, dropTarget: $dropTarget))
        .alert("Novo agrupador", isPresented: $askNewGroup) {
            TextField("Nome", text: $newGroupName)
            Button("Mover") {
                let name = newGroupName.trimmingCharacters(in: .whitespaces)
                guard !name.isEmpty else { return }
                state.perform("Movida para \(name)") { try await state.brain.moveTask(task.id, toGroup: name) }
            }
            Button("Cancelar", role: .cancel) {}
        } message: { Text("A tarefa vai para uma nota nova com esse nome, na pasta Tarefas.") }
        .contextMenu {
            if movable {
                Menu("Mover para") {
                    ForEach(state.brain.taskGroups.filter { $0.id != task.noteId }) { g in
                        Button(g.title) { state.perform("Movida para \(g.title)") { try await state.brain.moveTask(task.id, toNote: g.id) } }
                    }
                    Divider()
                    Button("Novo agrupador…") { newGroupName = ""; askNewGroup = true }
                }
            }
            Menu("Lembrar…") {
                ForEach(["daqui 1 h", "hoje 18:00", "amanhã 09:00", "seg 09:00"], id: \.self) { w in
                    Button(w) { state.perform("Lembrete definido") { try await state.brain.setTaskReminder(task, when: w) } }
                }
                if task.remindAt != nil { Divider(); Button("Remover lembrete") { state.perform { try await state.brain.setTaskReminder(task, when: nil) } } }
            }
            Button("Abrir nota") { state.section = .notes; state.brain.selectedNoteId = task.noteId }
        }
    }

    private var priorityLabel: (String, Color)? {
        switch task.priority {
        case 3: ("Urgente", .red)
        case 2: ("Alta", .orange)
        case 1: ("Média", .yellow)
        case -1, -2: ("Baixa", .gray)
        default: nil
        }
    }
    private func isOverdue(_ d: Date, dayOnly: Bool = false) -> Bool {
        dayOnly ? d < Calendar.current.startOfDay(for: Date()) : d < Date()
    }
}

/// Drag a task row (its id) and drop another one on it to put it right above, as a sibling.
private struct TaskDragDrop: ViewModifier {
    @Environment(AppState.self) private var state
    let task: TaskItem
    let enabled: Bool
    @Binding var dropTarget: Bool

    func body(content: Content) -> some View {
        if enabled {
            content
                .draggable(task.id) {
                    Label(task.text, systemImage: "checklist").padding(6)
                        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 6))
                }
                .dropDestination(for: String.self) { ids, _ in
                    guard let id = ids.first, id != task.id, state.brain.tasks.contains(where: { $0.id == id }) else { return false }
                    state.perform { try await state.brain.moveTask(id, before: task.id) }
                    return true
                } isTargeted: { dropTarget = $0 }
        } else {
            content
        }
    }
}

/// Editable combo box: pick an existing option or type a new value.
struct GroupComboBox: NSViewRepresentable {
    @Binding var text: String
    var options: [String]
    var placeholder = ""
    var onSubmit: () -> Void = {}

    func makeNSView(context: Context) -> NSComboBox {
        let c = NSComboBox()
        c.isEditable = true
        c.completes = true
        c.isBordered = false
        c.drawsBackground = false
        c.focusRingType = .none
        c.numberOfVisibleItems = 12
        c.placeholderString = placeholder
        c.delegate = context.coordinator
        c.target = context.coordinator
        c.action = #selector(Coordinator.submit(_:))
        return c
    }

    func updateNSView(_ c: NSComboBox, context: Context) {
        context.coordinator.parent = self
        if c.objectValues as? [String] != options { c.removeAllItems(); c.addItems(withObjectValues: options) }
        if c.stringValue != text, c.currentEditor() == nil { c.stringValue = text }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, NSComboBoxDelegate {
        var parent: GroupComboBox
        init(_ p: GroupComboBox) { parent = p }
        func controlTextDidChange(_ n: Notification) {
            if let c = n.object as? NSComboBox { parent.text = c.stringValue }
        }
        func comboBoxSelectionDidChange(_ n: Notification) {
            guard let c = n.object as? NSComboBox, c.indexOfSelectedItem >= 0,
                  let v = c.itemObjectValue(at: c.indexOfSelectedItem) as? String else { return }
            parent.text = v
        }
        @objc func submit(_ sender: NSComboBox) {
            parent.text = sender.stringValue
            // Enter in the field (not picking from the list) adds the task.
            if NSApp.currentEvent?.type == .keyDown { parent.onSubmit() }
        }
    }
}

func repeatLabel(_ r: String) -> String {
    switch r {
    case "daily": "todo dia"
    case "weekdays": "dias úteis"
    case "weekly": "toda semana"
    case "monthly": "todo mês"
    case "yearly": "todo ano"
    default: r
    }
}

// MARK: - Reminders

struct RemindersView: View {
    @Environment(AppState.self) private var state
    @State private var title = ""
    @State private var when = ""
    @State private var rep = ""
    @State private var showSettings = false

    var body: some View {
        let brain = state.brain
        let active = brain.reminders.filter { $0.status == "pending" }
        let fired = brain.reminders.filter { $0.status == "fired" }
        let done = brain.reminders.filter { $0.status == "done" }
        PageScroll {
            VStack(alignment: .leading, spacing: 20) {
                PageHeader(title: "Lembretes", subtitle: "Notificam no Mac e no iPhone (ntfy)") {
                    Button { showSettings.toggle() } label: { Label("Notificações", systemImage: "iphone.radiowaves.left.and.right") }
                }
                if showSettings { NtfySettingsCard() }

                HStack(spacing: 8) {
                    Image(systemName: "bell.badge.fill").foregroundStyle(.orange).font(.title3)
                    TextField("Me lembre de…", text: $title).textFieldStyle(.plain).onSubmit(create)
                    Divider().frame(height: 18)
                    TextField("quando? ex: daqui 30 min, sex 17h", text: $when).textFieldStyle(.plain).frame(width: 210).onSubmit(create)
                    Picker("", selection: $rep) {
                        Text("Uma vez").tag("")
                        Text("Todo dia").tag("daily")
                        Text("Dias úteis").tag("weekdays")
                        Text("Toda semana").tag("weekly")
                        Text("Todo mês").tag("monthly")
                    }.fixedSize()
                    Button("Criar", action: create).prominentStyle().disabled(title.isEmpty || when.isEmpty)
                }
                .padding(10)
                .background(.background.secondary, in: RoundedRectangle(cornerRadius: 10))

                if !fired.isEmpty { section("Disparados", fired, color: .red) }
                section("Agendados", active, color: .orange)
                if !done.isEmpty { section("Concluídos", Array(done.suffix(20)), color: .secondary) }
            }
            .padding(24)
        }
        .task { await brain.refreshReminders() }
    }

    @ViewBuilder private func section(_ name: String, _ items: [Reminder], color: Color) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(name).font(.headline).foregroundStyle(color)
            if items.isEmpty { Text("Nenhum").font(.callout).foregroundStyle(.secondary) }
            ForEach(items) { r in
                ReminderRow(reminder: r)
                if r.id != items.last?.id { Divider() }
            }
        }
        .card()
    }

    private func create() {
        guard !title.isEmpty, !when.isEmpty else { return }
        state.perform("Lembrete criado") {
            try await state.brain.createReminder(title: title, when: when, repeat: rep)
            title = ""; when = ""; rep = ""
        }
    }
}

struct ReminderRow: View {
    @Environment(AppState.self) private var state
    let reminder: Reminder

    var body: some View {
        HStack(spacing: 12) {
            IconTile(symbol: reminder.taskId != nil ? "checklist" : "bell.fill", color: reminder.status == "fired" ? .red : reminder.status == "done" ? .gray : .orange, size: 30)
            VStack(alignment: .leading, spacing: 3) {
                Text(reminder.title).font(.body.weight(.medium)).strikethrough(reminder.status == "done")
                HStack(spacing: 6) {
                    if let d = reminder.date { Text(friendlyDate(d)) }
                    if let r = reminder.repeat { Text("· \(repeatLabel(r))") }
                    if reminder.taskId != nil, !reminder.body.isEmpty { Text("· \(reminder.body)") }
                }
                .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if reminder.status != "done" {
                Menu {
                    Button("10 minutos") { Task { await state.brain.snooze(reminder.id, minutes: 10) } }
                    Button("1 hora") { Task { await state.brain.snooze(reminder.id, minutes: 60) } }
                    Button("3 horas") { Task { await state.brain.snooze(reminder.id, minutes: 180) } }
                    Button("Amanhã") { Task { await state.brain.snooze(reminder.id, minutes: 24 * 60) } }
                } label: { Label("Adiar", systemImage: "clock.arrow.circlepath") }
                    .fixedSize()
                Button { Task { await state.brain.completeReminder(reminder.id) } } label: { Image(systemName: "checkmark") }.help("Concluir")
            }
            Menu {
                if let n = reminder.noteId { Button("Abrir nota") { state.section = .notes; state.brain.selectedNoteId = n } }
                Button("Testar notificação") { state.perform("Enviado") { try await state.client.send("POST", "/reminders/\(reminder.id)/test") } }
                Divider()
                Button("Excluir", role: .destructive) { Task { await state.brain.deleteReminder(reminder.id) } }
            } label: { Image(systemName: "ellipsis") }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        }
    }
}

struct NtfySettingsCard: View {
    @Environment(AppState.self) private var state
    @State private var cfg = NtfyConfig(enabled: true, server: "https://ntfy.sh", topic: "", token: nil, priority: 4)
    @State private var defaultTime = "09:00"
    @State private var loaded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("iPhone via ntfy", systemImage: "iphone").font(.headline)
                Spacer()
                Toggle("", isOn: $cfg.enabled).toggleStyle(.switch).labelsHidden()
            }
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 8) {
                GridRow { Text("Servidor").foregroundStyle(.secondary); TextField("https://ntfy.sh", text: $cfg.server) }
                GridRow { Text("Tópico").foregroundStyle(.secondary); TextField("meu-topico", text: $cfg.topic) }
                GridRow { Text("Token").foregroundStyle(.secondary); SecureField("opcional (tópico protegido)", text: Binding(get: { cfg.token ?? "" }, set: { cfg.token = $0.isEmpty ? nil : $0 })) }
                GridRow { Text("Hora padrão").foregroundStyle(.secondary); TextField("09:00", text: $defaultTime).frame(width: 80) }
            }
            .textFieldStyle(.roundedBorder)
            Text("No iPhone, instale o app ntfy e assine o tópico. Tópicos do ntfy.sh são públicos: quem souber o nome pode ler. Use um nome difícil de adivinhar ou um token. \"Hora padrão\" é usada quando você escreve só a data, ex. (@sexta).")
                .font(.caption).foregroundStyle(.secondary)
            HStack {
                Button("Enviar teste") { save(); state.perform("Teste enviado ao ntfy") { try await state.client.send("POST", "/settings/brain/test-ntfy") } }
                Spacer()
                Button("Salvar") { save() }.prominentStyle()
            }
        }
        .card()
        .task {
            guard !loaded else { return }
            await state.brain.loadSettings()
            if let s = state.brain.settings { cfg = s.ntfy; defaultTime = s.defaultTime }
            loaded = true
        }
    }

    private func save() {
        let body: [String: JSONValue] = [
            "ntfy": .object(["enabled": .bool(cfg.enabled), "server": .string(cfg.server), "topic": .string(cfg.topic), "token": cfg.token.map { .string($0) } ?? .null]),
            "defaultTime": .string(defaultTime),
        ]
        state.perform("Salvo") { try await state.client.send("PUT", "/settings/brain", body: body) }
    }
}

// MARK: - Quick capture (menu bar)

struct QuickCaptureField: View {
    @Environment(AppState.self) private var state
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "tray.and.arrow.down").foregroundStyle(.secondary)
            TextField("Capturar na Inbox… (- [ ] tarefa (@amanhã 9h))", text: $text)
                .textFieldStyle(.plain)
                .focused($focused)
                .onSubmit(save)
        }
        .padding(8)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 8))
    }

    private func save() {
        let t = text.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty else { return }
        state.perform("Capturado na Inbox") {
            try await state.brain.capture(t)
            text = ""
        }
    }
}
