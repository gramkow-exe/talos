import Foundation
import SwiftUI
import Observation

enum Section: String, CaseIterable, Identifiable, Hashable {
    case dashboard, chat, notes, tasks, reminders, bots, flows, pending, runs, approvals, integrations, skills, settings
    var id: String { rawValue }
    var title: String {
        switch self {
        case .dashboard: "Painel"
        case .chat: "Chat"
        case .notes: "Notas"
        case .tasks: "Tarefas"
        case .reminders: "Lembretes"
        case .pending: "Pendentes"
        case .bots: "Agentes"
        case .flows: "Fluxos"
        case .runs: "Execuções"
        case .approvals: "Aprovações"
        case .integrations: "Integrações"
        case .skills: "Skills"
        case .settings: "Ajustes"
        }
    }
    var icon: String {
        switch self {
        case .dashboard: "gauge.with.dots.needle.33percent"
        case .chat: "bubble.left.and.text.bubble.right"
        case .notes: "note.text"
        case .tasks: "checklist"
        case .reminders: "bell"
        case .pending: "tray.full"
        case .bots: "brain.head.profile"
        case .flows: "point.3.connected.trianglepath.dotted"
        case .runs: "clock.arrow.circlepath"
        case .approvals: "checkmark.shield"
        case .integrations: "puzzlepiece.extension"
        case .skills: "book.closed"
        case .settings: "gearshape"
        }
    }
}

@MainActor
@Observable
final class AppState {
    static let shared = AppState()

    let client = DaemonClient()
    @ObservationIgnored lazy var brain = BrainState(client: client)
    @ObservationIgnored private var stream: EventStream?
    @ObservationIgnored private var pollTask: Task<Void, Never>?

    var connected = false
    var meta: Meta?
    var flows: [Flow] = []
    var runs: [Run] = []
    var pendingApprovals: [Approval] = []
    var integrations: [Integration] = []
    var skills: [Skill] = []
    var stats: Stats?
    var daily: [DailyStat] = []
    var upcoming: [UpcomingRun] = []
    /// Flow shown in the "Executar agora" sheet.
    var runNow: Flow?
    /// Last run started from the app (the editor highlights it live).
    var lastStartedRun: Run?
    var lastError: String?
    var toast: String?

    // Navigation
    var section: Section = .dashboard
    var selectedRunId: String?
    var editingFlowId: String?

    /// Live data pushed over WebSocket: run id → refreshed detail.
    var runDetails: [String: Run] = [:]

    // Chat
    var chats: [Chat] = []
    var selectedChatId: String?
    var chatMessages: [String: [ChatMessage]] = [:]
    var streaming: [String: (text: String, tools: [ToolUse])] = [:] // assistant message id → live content
    var liveLogs: [String: String] = [:] // step id → appended log
    /// Bumped on every run/step event so open views can refresh.
    var runEventTick = 0

    /// Set by an open editor: saves pending changes before the editor is closed.
    @ObservationIgnored var editorCloser: (() async -> Void)?

    /// Opens a flow/agent in the right section (agents → Agentes, flows → Fluxos).
    func openEditor(_ flowId: String) {
        let kind = flows.first { $0.id == flowId }?.kind ?? "flow"
        section = kind == "bot" ? .bots : .flows
        editingFlowId = flowId
    }

    /// Leaves the editor (auto-saving) when the user navigates elsewhere.
    func closeEditorIfNeeded(for newSection: Section) {
        guard let id = editingFlowId else { return }
        let kind = flows.first { $0.id == id }?.kind ?? "flow"
        let host: Section = kind == "bot" ? .bots : .flows
        guard newSection != host else { return }
        let closer = editorCloser
        editingFlowId = nil
        Task { await closer?() }
    }

    /// Set by the App so state can open modal windows (approval / result).
    @ObservationIgnored var openWindow: ((String, String) -> Void)?

    var nodeTypes: [NodeType] { meta?.nodeTypes ?? [] }
    func nodeType(_ type: String) -> NodeType? { meta?.nodeTypes.first { $0.type == type } }
    func integrationType(_ type: String) -> IntegrationType? { meta?.integrationTypes.first { $0.type == type } }
    var activeRuns: [Run] { runs.filter { $0.isActive } }
    var unseenRuns: [Run] { runs.filter { $0.isUnseen } }

    /// Marks a finished run's result as seen (removes it from "Pendentes").
    func markSeen(_ runId: String) {
        guard let i = runs.firstIndex(where: { $0.id == runId }), runs[i].isUnseen else { return }
        runs[i].seenAt = ISO8601DateFormatter().string(from: Date())
        if var d = runDetails[runId] { d.seenAt = runs[i].seenAt; runDetails[runId] = d }
        Task { _ = try? await client.send("POST", "/runs/\(runId)/seen") }
    }

    func markAllSeen() {
        let ts = ISO8601DateFormatter().string(from: Date())
        for i in runs.indices where runs[i].isUnseen { runs[i].seenAt = ts }
        Task { _ = try? await client.send("POST", "/runs/seen-all") }
    }

    func flowResultMode(_ flowId: String) -> String { flows.first { $0.id == flowId }?.settings.resultMode ?? "popup" }

    func start() {
        guard stream == nil else { return }
        let s = EventStream(client: client)
        s.onEvent = { [weak self] ev in Task { @MainActor in self?.handle(ev) } }
        s.onConnection = { [weak self] ok in
            Task { @MainActor in
                guard let self else { return }
                let was = self.connected
                self.connected = ok
                if ok && !was { await self.refreshAll() }
            }
        }
        stream = s
        s.start()
        Task { await refreshAll() }
        // Fallback poll (also detects daemon coming back).
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                await self?.refreshStats()
            }
        }
    }

    // MARK: - Loading

    func refreshAll() async {
        do {
            meta = try await client.request("GET", "/meta")
            connected = true
            lastError = nil
        } catch {
            connected = false
            lastError = error.localizedDescription
            return
        }
        async let f: () = refreshFlows()
        async let r: () = refreshRuns()
        async let a: () = refreshApprovals()
        async let i: () = refreshIntegrations()
        async let s: () = refreshSkills()
        async let st: () = refreshStats()
        async let ch: () = refreshChats()
        async let br: () = brain.refreshAll()
        _ = await (f, r, a, i, s, st, ch, br)
    }

    func refreshChats() async {
        guard let list: [Chat] = try? await client.request("GET", "/chats") else { return }
        var seen = Set<String>()
        chats = list.filter { seen.insert($0.id).inserted }
    }

    /// Insert or update a conversation without ever duplicating it (API response and WS event can race).
    func upsertChat(_ c: Chat) {
        var c = c
        c.messages = nil
        if let i = chats.firstIndex(where: { $0.id == c.id }) {
            if c.lastMessage == nil { c.lastMessage = chats[i].lastMessage }
            chats[i] = c
        } else {
            chats.insert(c, at: 0)
        }
        chats.sort { ($0.pinned ? 1 : 0, $0.updatedAt) > ($1.pinned ? 1 : 0, $1.updatedAt) }
    }

    /// Insert or update a message; keeps the list ordered and the conversation preview current.
    func upsertMessage(_ m: ChatMessage) {
        var list = chatMessages[m.chatId] ?? []
        if let i = list.firstIndex(where: { $0.id == m.id }) { list[i] = m } else { list.append(m) }
        list.sort { $0.createdAt < $1.createdAt }
        chatMessages[m.chatId] = list
        if !m.content.isEmpty, let i = chats.firstIndex(where: { $0.id == m.chatId }) {
            chats[i].lastMessage = String(m.content.prefix(140))
        }
    }

    /// Loads a conversation and MERGES with what live events already delivered (a slow load must not drop new messages).
    func loadChat(_ id: String) async {
        guard let c: Chat = try? await client.request("GET", "/chats/\(id)") else { return }
        let server = c.messages ?? []
        let serverIds = Set(server.map(\.id))
        let localOnly = (chatMessages[id] ?? []).filter { !serverIds.contains($0.id) }
        var merged = server
        for m in server.indices {
            // keep the fresher copy (e.g. a reply that finished while the request was in flight)
            if let local = chatMessages[id]?.first(where: { $0.id == server[m].id }), local.status != "streaming", server[m].status == "streaming" {
                merged[m] = local
            }
        }
        chatMessages[id] = (merged + localOnly).sorted { $0.createdAt < $1.createdAt }
        upsertChat(c)
    }

    func refreshFlows() async { flows = (try? await client.request("GET", "/flows")) ?? flows }
    func refreshRuns() async { runs = (try? await client.request("GET", "/runs?limit=200")) ?? runs }
    func refreshApprovals() async {
        pendingApprovals = ((try? await client.request("GET", "/approvals?status=pending", as: [Approval].self)) ?? pendingApprovals)
            .filter { $0.kind != "result" }
    }
    func refreshIntegrations() async { integrations = (try? await client.request("GET", "/integrations")) ?? integrations }
    func refreshSkills() async { skills = (try? await client.request("GET", "/skills")) ?? skills }
    func refreshDashboard() async {
        daily = (try? await client.request("GET", "/stats/daily?days=14")) ?? daily
        upcoming = (try? await client.request("GET", "/schedule/upcoming")) ?? upcoming
    }

    func refreshStats() async {
        if let s: Stats = try? await client.request("GET", "/stats") { stats = s; if !connected { connected = true; await refreshAll() } }
        else { connected = false }
    }

    func loadRun(_ id: String) async -> Run? {
        guard let r: Run = try? await client.request("GET", "/runs/\(id)") else { return nil }
        runDetails[id] = r
        return r
    }

    // MARK: - Events

    private func handle(_ ev: JSONValue) {
        guard let type = ev["type"]?.stringValue else { return }
        switch type {
        case "run.queued", "run.started", "run.updated", "run.finished":
            if let r = decode(Run.self, ev["run"]) {
                if let i = runs.firstIndex(where: { $0.id == r.id }) { runs[i] = r } else { runs.insert(r, at: 0) }
                runEventTick += 1
                if type == "run.finished" { Task { await refreshStats() } }
            }
        case "step.started", "step.finished":
            runEventTick += 1
        case "step.log":
            if let sid = ev["stepId"]?.stringValue, let text = ev["text"]?.stringValue {
                liveLogs[sid, default: ""] += text
            }
        case "approval.requested":
            if let a = decode(Approval.self, ev["approval"]) {
                if a.kind == "result" {
                    // "Só guardar": no window/notification, the result waits in Pendentes.
                    if flowResultMode(a.flowId) != "inbox" {
                        Notifier.shared.result(a)
                        openWindow?("result", a.id)
                    }
                } else {
                    if !pendingApprovals.contains(where: { $0.id == a.id }) { pendingApprovals.insert(a, at: 0) }
                    Notifier.shared.approval(a)
                    openWindow?("approval", a.id)
                }
            }
        case "approval.resolved":
            if let a = decode(Approval.self, ev["approval"]) {
                pendingApprovals.removeAll { $0.id == a.id }
                Notifier.shared.remove(id: a.id)
            }
        case "notify":
            if ev["kind"]?.stringValue == "reminder", let rid = ev["reminderId"]?.stringValue {
                Notifier.shared.reminder(id: rid, title: ev["title"]?.stringValue ?? "Lembrete", body: ev["message"]?.stringValue ?? "", noteId: ev["noteId"]?.stringValue)
            } else {
                Notifier.shared.notify(title: ev["title"]?.stringValue ?? "Talos", body: ev["message"]?.stringValue ?? "",
                                       runId: ev["runId"]?.stringValue, sound: ev["sound"]?.boolValue ?? false)
            }
        case "notes.changed", "tasks.changed", "reminders.changed", "reminder.fired":
            brain.handle(type, ev)
        case "runs.seen":
            let ts = ISO8601DateFormatter().string(from: Date())
            for id in ev["ids"]?.arrayValue?.compactMap(\.stringValue) ?? [] {
                if let i = runs.firstIndex(where: { $0.id == id }) { runs[i].seenAt = runs[i].seenAt ?? ts }
            }
        case "chat.updated":
            if let c = decode(Chat.self, ev["chat"]) { upsertChat(c) }
        case "chat.deleted":
            if let id = ev["chatId"]?.stringValue { chats.removeAll { $0.id == id }; chatMessages[id] = nil; if selectedChatId == id { selectedChatId = nil } }
        case "chat.reset":
            if let id = ev["chatId"]?.stringValue { Task { await loadChat(id) } }
        case "chat.message":
            if let m = decode(ChatMessage.self, ev["message"]) {
                upsertMessage(m)
                if m.status != "streaming" { streaming[m.id] = nil }
            }
        case "chat.delta":
            if let mid = ev["messageId"]?.stringValue {
                let tools = (ev["tools"]?.arrayValue ?? []).compactMap { t in t["name"]?.stringValue.map { ToolUse(name: $0, detail: t["detail"]?.stringValue) } }
                streaming[mid] = (ev["text"]?.stringValue ?? "", tools)
            }
        case "flows.changed": Task { await refreshFlows() }
        case "integrations.changed": Task { await refreshIntegrations() }
        case "skills.changed": Task { await refreshSkills() }
        default: break
        }
    }

    private func decode<T: Decodable>(_ t: T.Type, _ v: JSONValue?) -> T? {
        guard let v, let d = try? JSONEncoder().encode(v) else { return nil }
        return try? JSONDecoder().decode(T.self, from: d)
    }

    // MARK: - Actions

    func perform(_ label: String? = nil, _ op: @escaping () async throws -> Void) {
        Task {
            do {
                try await op()
                if let label { flash(label) }
            } catch {
                lastError = error.localizedDescription
                flash("⚠︎ \(error.localizedDescription)")
            }
        }
    }

    func flash(_ text: String) {
        toast = text
        Task { try? await Task.sleep(for: .seconds(3)); if toast == text { toast = nil } }
    }

    @discardableResult
    func runFlow(_ flow: Flow, payload: JSONValue = .object([:])) async throws -> Run {
        let run: Run = try await client.request("POST", "/flows/\(flow.id)/run", body: ["payload": payload])
        if !runs.contains(where: { $0.id == run.id }) { runs.insert(run, at: 0) }
        lastStartedRun = run
        return run
    }

    /// "Executar agora": any trigger of the flow, with an example or edited payload.
    @discardableResult
    func runNow(_ flow: Flow, nodeId: String?, payload: JSONValue?) async throws -> Run {
        var body: [String: JSONValue] = ["test": .bool(true)]
        if let nodeId { body["nodeId"] = .string(nodeId) }
        if let payload { body["payload"] = payload }
        let run: Run = try await client.request("POST", "/flows/\(flow.id)/run", body: body)
        if !runs.contains(where: { $0.id == run.id }) { runs.insert(run, at: 0) }
        lastStartedRun = run
        _ = await loadRun(run.id)
        return run
    }

    func saveFlow(_ flow: Flow, isNew: Bool) async throws -> Flow {
        let saved: Flow = isNew
            ? try await client.request("POST", "/flows", body: flow)
            : try await client.request("PUT", "/flows/\(flow.id)", body: flow)
        await refreshFlows()
        return saved
    }

    func setEnabled(_ flow: Flow, _ enabled: Bool) {
        perform { try await self.client.send("PATCH", "/flows/\(flow.id)", body: ["enabled": enabled]); await self.refreshFlows() }
    }

    func deleteFlow(_ flow: Flow) {
        perform("Excluído") { try await self.client.send("DELETE", "/flows/\(flow.id)"); await self.refreshFlows() }
    }

    func respond(_ approval: Approval, approved: Bool, values: Config = [:], comment: String = "", dismiss: Bool = false) {
        perform {
            let body: [String: JSONValue] = ["approved": .bool(approved), "values": .object(values), "comment": .string(comment), "dismiss": .bool(dismiss)]
            try await self.client.send("POST", "/approvals/\(approval.id)/respond", body: body)
            self.pendingApprovals.removeAll { $0.id == approval.id }
        }
    }

    func sendSystemEvent(_ event: String, data: [String: String] = [:]) {
        Task {
            let body: [String: JSONValue] = ["event": .string(event), "data": .object(data.mapValues { .string($0) })]
            _ = try? await client.send("POST", "/system-events", body: body)
        }
    }

    /// Handles talos://run/<flowId or name>, talos://flow/<id>, talos://run-detail/<runId>
    func handleURL(_ url: URL) {
        guard url.scheme == "talos" else { return }
        let arg = url.pathComponents.dropFirst().first ?? ""
        switch url.host {
        case "run":
            perform("Executando…") {
                await self.refreshFlows()
                guard let f = self.flows.first(where: { $0.id == arg || $0.name.lowercased() == arg.removingPercentEncoding?.lowercased() }) else {
                    throw APIError(message: "Fluxo \(arg) não encontrado")
                }
                try await self.runFlow(f)
            }
        case "flow": openEditor(arg)
        case "runs": section = .runs; selectedRunId = arg.isEmpty ? nil : arg
        case "note": section = .notes; brain.selectedNoteId = arg.isEmpty ? nil : arg
        case "tasks": section = .tasks
        case "reminders": section = .reminders
        default: break
        }
    }
}
