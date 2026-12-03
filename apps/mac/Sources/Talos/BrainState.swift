import Foundation
import SwiftUI
import Observation

// MARK: - Models (mirror packages/daemon/src/brain/store.ts)

struct Note: Codable, Identifiable, Hashable {
    var id: String
    var kind: String
    var title: String
    var body: String
    var folder: String
    var tags: [String]
    var pinned: Bool
    var archived: Bool
    var createdAt: String
    var updatedAt: String
    var isDrawing: Bool { kind == "drawing" }
}

struct NoteSummary: Codable, Identifiable, Hashable {
    var id: String
    var kind: String
    var title: String
    var folder: String
    var tags: [String]
    var pinned: Bool
    var archived: Bool
    var createdAt: String
    var updatedAt: String
    var preview: String
    var openTasks: Int
    var snippet: String?
    var isDrawing: Bool { kind == "drawing" }
}

struct TaskItem: Codable, Identifiable, Hashable {
    var id: String
    var noteId: String
    var noteTitle: String
    var parentId: String?
    var depth: Int
    var ord: Int
    var line: Int
    var text: String
    var done: Bool
    var due: String?
    var remindAt: String?
    var priority: Int
    var `repeat`: String?
    var doneAt: String?
    var doneTime: String?

    var doneDate: Date? { doneTime.flatMap(parseISO) }
    var remindDate: Date? { remindAt.flatMap(parseISO) }
    var dueDate: Date? {
        guard let due else { return nil }
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; f.timeZone = .current
        return f.date(from: due)
    }
}

struct Reminder: Codable, Identifiable, Hashable {
    var id: String
    var taskId: String?
    var noteId: String?
    var title: String
    var body: String
    var remindAt: String
    var `repeat`: String?
    var status: String
    var firedAt: String?
    var createdAt: String
    var updatedAt: String
    var date: Date? { parseISO(remindAt) }
}

struct NoteAttachment: Codable, Identifiable, Hashable {
    var id: String
    var noteId: String
    var filename: String
    var mime: String
    var size: Int
    var path: String
    var createdAt: String
    var isImage: Bool { mime.hasPrefix("image/") }
    var url: URL { URL(fileURLWithPath: path) }
}

struct TagCount: Codable, Hashable { var tag: String; var count: Int }
struct NotesMeta: Codable { var folders: [String]; var tags: [TagCount] }

struct NtfyConfig: Codable, Hashable { var enabled: Bool; var server: String; var topic: String; var token: String?; var priority: Int? }
struct BrainSettings: Codable, Hashable { var ntfy: NtfyConfig; var defaultTime: String }

/// A task group ("agrupador"): the note the checklist lives in.
struct TaskGroup: Codable, Identifiable, Hashable {
    var id: String
    var title: String
    var folder: String
    var pinned: Bool
    var openTasks: Int
}

struct ToggleResult: Codable { var task: TaskItem?; var note: Note }
struct AddTaskResult: Codable { var task: TaskItem; var note: Note }

func parseISO(_ s: String) -> Date? {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.date(from: s) ?? ISO8601DateFormatter().date(from: s)
}

let ptBR = Locale(identifier: "pt_BR")

/// "hoje 14:30", "amanhã 09:00", "seg, 2 dez 09:00"
func friendlyDate(_ d: Date, withTime: Bool = true) -> String {
    let cal = Calendar.current
    let time = d.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute().locale(ptBR))
    var day: String
    if cal.isDateInToday(d) { day = "hoje" }
    else if cal.isDateInTomorrow(d) { day = "amanhã" }
    else if cal.isDateInYesterday(d) { day = "ontem" }
    else { day = d.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated).locale(ptBR)) }
    return withTime ? "\(day) \(time)" : day
}

// MARK: - State

@MainActor
@Observable
final class BrainState {
    let client: DaemonClient
    init(client: DaemonClient) { self.client = client }

    var notes: [NoteSummary] = []
    var meta = NotesMeta(folders: [], tags: [])
    var selectedNoteId: String?
    var folderFilter: String? // nil = todas
    var tagFilter: String?
    var search = ""
    var searchResults: [NoteSummary]?

    var tasks: [TaskItem] = []
    var taskView = "today"
    var taskGroups: [TaskGroup] = []
    var reminders: [Reminder] = []
    var settings: BrainSettings?

    /// Bumped when the daemon reports a change to a note (the editor reloads if it has no pending edits).
    var changedNoteId: String?
    var noteTick = 0

    var visibleNotes: [NoteSummary] { searchResults ?? notes }
    var activeReminders: [Reminder] { reminders.filter { $0.status != "done" } }
    var overdueCount: Int {
        let now = Date()
        return tasks.isEmpty ? 0 : tasks.filter { !$0.done && (($0.remindDate.map { $0 < now } ?? false) || ($0.dueDate.map { $0 < Calendar.current.startOfDay(for: now) } ?? false)) }.count
    }
    var todayCount = 0

    func refreshAll() async {
        async let n: () = refreshNotes()
        async let t: () = refreshTasks()
        async let r: () = refreshReminders()
        _ = await (n, t, r)
    }

    func refreshNotes() async {
        var q: [String] = []
        if let f = folderFilter { q.append("folder=\(f.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? f)") }
        if let t = tagFilter { q.append("tag=\(t.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? t)") }
        let path = "/notes" + (q.isEmpty ? "" : "?" + q.joined(separator: "&"))
        if let list: [NoteSummary] = try? await client.request("GET", path) { notes = list }
        if let m: NotesMeta = try? await client.request("GET", "/notes/meta") { meta = m }
        if !search.isEmpty { await runSearch() }
    }

    func runSearch() async {
        let q = search.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { searchResults = nil; return }
        let enc = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? q
        searchResults = (try? await client.request("GET", "/notes?q=\(enc)")) ?? []
    }

    func refreshTasks() async {
        if let list: [TaskItem] = try? await client.request("GET", "/tasks?view=\(taskView)") { tasks = list }
        if let today: [TaskItem] = try? await client.request("GET", "/tasks?view=today") { todayCount = today.filter { !$0.done }.count }
        if let groups: [TaskGroup] = try? await client.request("GET", "/tasks/groups") { taskGroups = groups }
    }

    func refreshReminders() async {
        if let list: [Reminder] = try? await client.request("GET", "/reminders") { reminders = list }
    }

    func loadSettings() async { settings = try? await client.request("GET", "/settings/brain") }

    func loadNote(_ id: String) async -> Note? { try? await client.request("GET", "/notes/\(id)") }

    func createNote(kind: String = "note", title: String = "", body: String = "", folder: String? = nil) async throws -> Note {
        var payload: [String: JSONValue] = ["kind": .string(kind), "title": .string(title), "body": .string(body)]
        if let folder = folder ?? folderFilter { payload["folder"] = .string(folder) }
        let n: Note = try await client.request("POST", "/notes", body: payload)
        selectedNoteId = n.id
        await refreshNotes()
        return n
    }

    func saveNote(id: String, title: String? = nil, body: String? = nil, folder: String? = nil, pinned: Bool? = nil, archived: Bool? = nil) async throws -> Note {
        var payload: [String: JSONValue] = [:]
        if let title { payload["title"] = .string(title) }
        if let body { payload["body"] = .string(body) }
        if let folder { payload["folder"] = .string(folder) }
        if let pinned { payload["pinned"] = .bool(pinned) }
        if let archived { payload["archived"] = .bool(archived) }
        return try await client.request("PUT", "/notes/\(id)", body: payload)
    }

    func deleteNote(_ id: String) async throws {
        try await client.send("DELETE", "/notes/\(id)")
        if selectedNoteId == id { selectedNoteId = nil }
        await refreshNotes()
    }

    func openDaily() async {
        if let n: Note = try? await client.request("GET", "/notes/daily") { selectedNoteId = n.id; await refreshNotes() }
    }

    func capture(_ text: String) async throws {
        try await client.send("POST", "/notes/capture", body: ["text": text])
    }

    func toggle(_ task: TaskItem) async {
        if let i = tasks.firstIndex(where: { $0.id == task.id }) { tasks[i].done.toggle() }
        _ = try? await client.request("POST", "/tasks/\(task.id)/toggle", body: ["done": !task.done], as: ToggleResult.self)
        await refreshTasks()
    }

    func addTask(_ text: String, when: String?, group: String? = nil) async throws {
        var payload: [String: JSONValue] = ["text": .string(text)]
        if let when, !when.isEmpty { payload["when"] = .string(when) }
        if let group, !group.trimmingCharacters(in: .whitespaces).isEmpty { payload["group"] = .string(group) }
        _ = try await client.request("POST", "/tasks", body: payload, as: AddTaskResult.self)
        await refreshTasks()
    }

    /// Moves a task (with its sub-items) before `beforeId`, or to the end of a group (by note id or by
    /// name — a new name creates the group). The list is reordered right away, then reloaded.
    func moveTask(_ id: String, before beforeId: String? = nil, toNote noteId: String? = nil, toGroup group: String? = nil) async throws {
        guard beforeId != id else { return }
        moveLocally(id, before: beforeId, toNote: noteId)
        var payload: [String: JSONValue] = [:]
        if let beforeId { payload["beforeId"] = .string(beforeId) }
        if let noteId { payload["noteId"] = .string(noteId) }
        if let group { payload["group"] = .string(group) }
        do { try await client.send("POST", "/tasks/\(id)/move", body: payload) } catch { await refreshTasks(); throw error }
        await refreshTasks()
    }

    private func moveLocally(_ id: String, before beforeId: String?, toNote noteId: String?) {
        guard let from = tasks.firstIndex(where: { $0.id == id }) else { return }
        // The task and its descendants (contiguous, deeper rows of the same note).
        var end = from + 1
        while end < tasks.count, tasks[end].noteId == tasks[from].noteId, tasks[end].depth > tasks[from].depth { end += 1 }
        var block = Array(tasks[from..<end])
        if let beforeId, block.contains(where: { $0.id == beforeId }) { return }
        tasks.removeSubrange(from..<end)
        let shift: Int
        var at: Int
        if let beforeId, let j = tasks.firstIndex(where: { $0.id == beforeId }) {
            let target = tasks[j]
            shift = target.depth - block[0].depth
            block[0].parentId = target.parentId
            for k in block.indices { block[k].noteId = target.noteId; block[k].noteTitle = target.noteTitle }
            at = j
        } else if let noteId, let last = tasks.lastIndex(where: { $0.noteId == noteId }) {
            let base = tasks.filter { $0.noteId == noteId }.map(\.depth).min() ?? 0
            shift = base - block[0].depth
            block[0].parentId = nil
            for k in block.indices { block[k].noteId = noteId; block[k].noteTitle = tasks[last].noteTitle }
            at = last + 1
        } else { tasks.insert(contentsOf: block, at: from); return }
        for k in block.indices { block[k].depth += shift }
        at = min(at, tasks.count)
        tasks.insert(contentsOf: block, at: at)
        for k in tasks.indices { tasks[k].ord = k }
    }

    func setTaskReminder(_ task: TaskItem, when: String?) async throws {
        let body: [String: JSONValue] = ["when": when.map { .string($0) } ?? .null]
        try await client.send("PUT", "/tasks/\(task.id)/reminder", body: body)
    }

    func createReminder(title: String, when: String, repeat rep: String?) async throws {
        var payload: [String: JSONValue] = ["title": .string(title), "when": .string(when)]
        if let rep, !rep.isEmpty { payload["repeat"] = .string(rep) }
        try await client.send("POST", "/reminders", body: payload)
        await refreshReminders()
    }

    func snooze(_ id: String, minutes: Int) async {
        _ = try? await client.send("POST", "/reminders/\(id)/snooze", body: ["minutes": minutes])
        await refreshReminders()
    }

    func completeReminder(_ id: String) async {
        _ = try? await client.send("POST", "/reminders/\(id)/done")
        await refreshReminders()
    }

    func deleteReminder(_ id: String) async {
        _ = try? await client.send("DELETE", "/reminders/\(id)")
        await refreshReminders()
    }

    func attachments(_ noteId: String) async -> [NoteAttachment] {
        (try? await client.request("GET", "/notes/\(noteId)/attachments")) ?? []
    }

    func upload(noteId: String, fileURL: URL? = nil, data: Data? = nil, name: String? = nil) async throws -> NoteAttachment {
        var payload: [String: JSONValue] = [:]
        if let fileURL { payload["path"] = .string(fileURL.path); payload["name"] = .string(fileURL.lastPathComponent) }
        if let data { payload["base64"] = .string(data.base64EncodedString()) }
        if let name { payload["name"] = .string(name) }
        return try await client.request("POST", "/notes/\(noteId)/attachments", body: payload)
    }

    func deleteAttachment(_ id: String) async { _ = try? await client.send("DELETE", "/attachments/\(id)") }

    /// Called from AppState's WebSocket handler.
    func handle(_ type: String, _ ev: JSONValue) {
        switch type {
        case "notes.changed":
            changedNoteId = ev["noteId"]?.stringValue
            noteTick += 1
            if ev["deleted"]?.boolValue == true, selectedNoteId == changedNoteId { selectedNoteId = nil }
            Task { await refreshNotes() }
        case "tasks.changed": Task { await refreshTasks() }
        case "reminders.changed", "reminder.fired": Task { await refreshReminders(); await refreshTasks() }
        default: break
        }
    }
}
