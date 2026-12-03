import Foundation
import UserNotifications
import AppKit

/// macOS notifications with actions (Approve / Reject / Open).
final class Notifier: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
    static let shared = Notifier()
    private let center = UNUserNotificationCenter.current()

    func setup() {
        center.delegate = self
        let approve = UNNotificationAction(identifier: "APPROVE", title: "Aprovar", options: [])
        let reject = UNNotificationAction(identifier: "REJECT", title: "Rejeitar", options: [.destructive])
        let open = UNNotificationAction(identifier: "OPEN", title: "Abrir", options: [.foreground])
        center.setNotificationCategories([
            UNNotificationCategory(identifier: "APPROVAL", actions: [approve, reject, open], intentIdentifiers: []),
            UNNotificationCategory(identifier: "FORM", actions: [open], intentIdentifiers: []),
            UNNotificationCategory(identifier: "RESULT", actions: [open], intentIdentifiers: []),
            UNNotificationCategory(identifier: "RUN", actions: [open], intentIdentifiers: []),
            UNNotificationCategory(identifier: "REMINDER", actions: [
                UNNotificationAction(identifier: "DONE", title: "Concluir", options: []),
                UNNotificationAction(identifier: "SNOOZE10", title: "Adiar 10 min", options: []),
                UNNotificationAction(identifier: "SNOOZE60", title: "Adiar 1 h", options: []),
                open,
            ], intentIdentifiers: []),
        ])
        center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
            self.authorized = granted
            AppLog.write("notificações: granted=\(granted) error=\(error.map { "\($0)" } ?? "nil")")
        }
    }

    /// nil = unknown yet; false = macOS refuses (e.g. ad-hoc signed build) → fallback via osascript.
    private(set) var authorized: Bool?
    var statusText: String {
        switch authorized { case .some(true): "Permitidas"; case .some(false): "Bloqueadas pelo macOS (usando notificação do sistema)"; case .none: "Verificando…" }
    }

    private func post(id: String, title: String, subtitle: String? = nil, body: String, category: String, info: [String: String], sound: Bool) {
        if authorized == false {
            Self.fallback(title: title, body: body, sound: sound)
            return
        }
        let c = UNMutableNotificationContent()
        c.title = title
        if let subtitle { c.subtitle = subtitle }
        c.body = String(body.prefix(400))
        c.categoryIdentifier = category
        c.userInfo = info
        if sound { c.sound = .default }
        center.add(UNNotificationRequest(identifier: id, content: c, trigger: nil)) { error in
            if let error {
                AppLog.write("notificação falhou (\(error.localizedDescription)), usando fallback")
                Self.fallback(title: title, body: body, sound: sound)
            }
        }
    }

    func approval(_ a: Approval) {
        post(id: a.id, title: a.kind == "form" ? "Formulário: \(a.title)" : "Aprovação: \(a.title)", body: a.message,
             category: a.kind == "form" ? "FORM" : "APPROVAL", info: ["approvalId": a.id, "kind": a.kind], sound: true)
    }

    func result(_ a: Approval) {
        post(id: a.id, title: a.title, body: a.message, category: "RESULT", info: ["approvalId": a.id, "kind": "result"], sound: false)
    }

    func reminder(id: String, title: String, body: String, noteId: String?) {
        var info = ["reminderId": id]
        if let noteId { info["noteId"] = noteId }
        post(id: id, title: title, body: body, category: "REMINDER", info: info, sound: true)
    }

    func notify(title: String, body: String, runId: String?, sound: Bool) {
        post(id: UUID().uuidString, title: title, body: body, category: "RUN", info: runId.map { ["runId": $0] } ?? [:], sound: sound)
    }

    /// System notification via AppleScript (works without the app's own permission).
    nonisolated static func fallback(title: String, body: String, sound: Bool) {
        let esc = { (s: String) in String(s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"").prefix(400)) }
        let script = "display notification \"\(esc(body))\" with title \"Talos\" subtitle \"\(esc(title))\"\(sound ? " sound name \"Glass\"" : "")"
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        p.arguments = ["-e", script]
        try? p.run()
    }

    func test() {
        notify(title: "Teste do Talos", body: "Se você está vendo isto, as notificações funcionam.", runId: nil, sound: true)
    }

    func remove(id: String) { center.removeDeliveredNotifications(withIdentifiers: [id]) }

    // Show banners even when the app is frontmost.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound, .list]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo as? [String: String] ?? [:]
        let action = response.actionIdentifier
        await MainActor.run {
            let state = AppState.shared
            if let rid = info["reminderId"] {
                switch action {
                case "DONE": Task { await state.brain.completeReminder(rid) }
                case "SNOOZE10": Task { await state.brain.snooze(rid, minutes: 10) }
                case "SNOOZE60": Task { await state.brain.snooze(rid, minutes: 60) }
                default:
                    if let n = info["noteId"] { state.section = .notes; state.brain.selectedNoteId = n } else { state.section = .reminders }
                    NSApp.activate(ignoringOtherApps: true)
                    state.openWindow?("main", "")
                }
            } else if let id = info["approvalId"] {
                if action == "APPROVE" || action == "REJECT" {
                    Task {
                        let body: [String: JSONValue] = ["approved": .bool(action == "APPROVE")]
                        _ = try? await state.client.send("POST", "/approvals/\(id)/respond", body: body)
                        await state.refreshApprovals()
                    }
                } else {
                    NSApp.activate(ignoringOtherApps: true)
                    state.openWindow?(info["kind"] == "result" ? "result" : "approval", id)
                }
            } else if let runId = info["runId"] {
                state.section = .runs
                state.selectedRunId = runId
                NSApp.activate(ignoringOtherApps: true)
                state.openWindow?("main", "")
            }
        }
    }
}

/// Small app-side log at ~/Library/Logs/Talos/app.log (daemon has its own daemon.log).
enum AppLog {
    static let url = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Talos/app.log")
    static func write(_ msg: String) {
        let line = "\(ISO8601DateFormatter().string(from: Date())) \(msg)\n"
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(Data(line.utf8)); try? h.close() }
        else { try? line.write(to: url, atomically: true, encoding: .utf8) }
    }
}
