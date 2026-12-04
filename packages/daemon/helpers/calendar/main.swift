// TalosCalendar — tiny EventKit bridge for the Talos daemon.
//
//   TalosCalendar <command> [json] [--from ISO --to ISO --calendars id,id] [--out file]
//
// Prints one JSON value on stdout ({"error": "..."} + exit 1 on failure). It lives in an app bundle
// (TalosCalendar.app, LSUIElement) so macOS attributes the Calendar permission (TCC) to the bundle
// and not to the Node process that runs it: on start it re-spawns itself "disclaimed" (the child
// becomes its own responsible process), which is what Terminal/iTerm do for the tools they launch.
//
// Commands: status | request-access | calendars | events | create-event | update-event |
//           delete-event | create-calendar | delete-calendar (the last two only for "No Meu Mac").
import AppKit
import EventKit
import Foundation

// ── output ───────────────────────────────────────────────────────────────────
var outPath: String? = nil

func emit(_ value: Any, code: Int32 = 0) -> Never {
  let data = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])) ?? Data("{}".utf8)
  if let p = outPath { FileManager.default.createFile(atPath: p, contents: data) } else {
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
  }
  exit(code)
}
func fail(_ message: String) -> Never { emit(["error": message], code: 1) }

// ── re-spawn disclaimed (TCC attribution to this bundle) ─────────────────────
typealias DisclaimFn = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>?, Int32) -> Int32

func respawnDisclaimedIfNeeded() {
  let env = ProcessInfo.processInfo.environment
  if env["TALOS_CAL_CHILD"] == "1" || getppid() == 1 { return } // already disclaimed / launched by LaunchServices
  guard let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim"),
        let exe = Bundle.main.executablePath else { return }
  let disclaim = unsafeBitCast(sym, to: DisclaimFn.self)
  var attr: posix_spawnattr_t? = nil
  posix_spawnattr_init(&attr)
  defer { posix_spawnattr_destroy(&attr) }
  guard disclaim(&attr, 1) == 0 else { return }
  let args = [exe] + CommandLine.arguments.dropFirst()
  var cargs: [UnsafeMutablePointer<CChar>?] = args.map { strdup($0) } + [nil]
  var envs = env.map { "\($0.key)=\($0.value)" } + ["TALOS_CAL_CHILD=1"]
  envs = envs.filter { !$0.hasPrefix("TALOS_CAL_CHILD=") || $0 == "TALOS_CAL_CHILD=1" }
  var cenv: [UnsafeMutablePointer<CChar>?] = envs.map { strdup($0) } + [nil]
  defer { cargs.forEach { free($0) }; cenv.forEach { free($0) } }
  var pid: pid_t = 0
  guard posix_spawn(&pid, exe, nil, &attr, &cargs, &cenv) == 0 else { return }
  var status: Int32 = 0
  while waitpid(pid, &status, 0) == -1 && errno == EINTR {}
  let exited = (status & 0x7f) == 0
  exit(exited ? (status >> 8) & 0xff : 1)
}

// ── helpers ──────────────────────────────────────────────────────────────────
let isoOut: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
let isoIn: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime]; return f }()
func parseDate(_ s: Any?) -> Date? {
  guard let s = s as? String else { return nil }
  if let d = isoOut.date(from: s) ?? isoIn.date(from: s) { return d }
  // Plain date (all-day): local midnight.
  let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; f.timeZone = .current
  return f.date(from: String(s.prefix(10)))
}
func iso(_ d: Date?) -> Any { d.map { isoOut.string(from: $0) } ?? NSNull() }

func statusName(_ s: EKAuthorizationStatus) -> String {
  switch s {
  case .notDetermined: return "notDetermined"
  case .restricted: return "restricted"
  case .denied: return "denied"
  case .fullAccess: return "fullAccess"
  case .writeOnly: return "writeOnly"
  @unknown default: return "unknown"
  }
}

func hex(_ cg: CGColor?) -> Any {
  guard let cg, let c = NSColor(cgColor: cg)?.usingColorSpace(.sRGB) else { return NSNull() }
  return String(format: "#%02X%02X%02X", Int(round(c.redComponent * 255)), Int(round(c.greenComponent * 255)), Int(round(c.blueComponent * 255)))
}
func color(from hex: String) -> CGColor? {
  var s = hex.trimmingCharacters(in: .whitespaces); if s.hasPrefix("#") { s.removeFirst() }
  guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
  return CGColor(srgbRed: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
}

func sourceTypeName(_ t: EKSourceType) -> String {
  switch t {
  case .local: return "local"
  case .exchange: return "exchange"
  case .calDAV: return "caldav"
  case .mobileMe: return "icloud"
  case .subscribed: return "subscribed"
  case .birthdays: return "birthdays"
  @unknown default: return "other"
  }
}

func calendarJSON(_ c: EKCalendar) -> [String: Any] {
  [
    "id": c.calendarIdentifier, "title": c.title, "color": hex(c.cgColor),
    "source": c.source?.title ?? "", "sourceType": c.source.map { sourceTypeName($0.sourceType) } ?? "other",
    "writable": c.allowsContentModifications, "subscribed": c.isSubscribed,
  ]
}

func participantStatus(_ s: EKParticipantStatus) -> String {
  switch s {
  case .accepted: return "accepted"
  case .declined: return "declined"
  case .tentative: return "tentative"
  case .pending: return "needsAction"
  default: return "unknown"
  }
}

func eventJSON(_ e: EKEvent) -> [String: Any] {
  let base = e.calendarItemExternalIdentifier ?? e.calendarItemIdentifier
  let recurring = e.hasRecurrenceRules
  let occ = e.occurrenceDate ?? e.startDate
  // Recurring events are expanded: each occurrence gets its own stable id (series id + original start).
  let externalId = recurring ? "\(base)@\(isoOut.string(from: occ ?? Date(timeIntervalSince1970: 0)))" : base
  var end = e.endDate
  if e.isAllDay, let ed = e.endDate {
    // EventKit reports all-day ends as 23:59:59 of the last day; use the exclusive next midnight.
    end = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: ed))
  }
  let attendees: [[String: Any]] = (e.attendees ?? []).map { p in
    var email: Any = NSNull()
    let u = p.url.absoluteString
    if u.lowercased().hasPrefix("mailto:") { email = String(u.dropFirst(7)) }
    return ["name": p.name ?? NSNull(), "email": email, "status": participantStatus(p.participantStatus), "self": p.isCurrentUser]
  }
  let status: String = { switch e.status { case .canceled: return "cancelled"; case .tentative: return "tentative"; default: return "confirmed" } }()
  return [
    "externalId": externalId, "seriesId": base, "localId": e.calendarItemIdentifier,
    "calendarId": e.calendar?.calendarIdentifier ?? "", "title": e.title ?? "",
    "notes": e.notes ?? "", "location": e.location ?? NSNull(), "url": e.url?.absoluteString ?? NSNull(),
    "start": iso(e.startDate), "end": iso(end), "allDay": e.isAllDay,
    "timeZone": e.timeZone?.identifier ?? NSNull(), "recurring": recurring, "occurrenceDate": iso(occ),
    "lastModified": iso(e.lastModifiedDate), "created": iso(e.creationDate),
    "status": status, "attendees": attendees,
  ]
}

func requireAccess() {
  let s = EKEventStore.authorizationStatus(for: .event)
  if s != .fullAccess { fail("sem acesso ao Calendário (\(statusName(s))). Rode: talos calendar apple access") }
}

func parseInput(_ s: String?) -> [String: Any] {
  guard let s, let d = s.data(using: .utf8), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { fail("JSON de entrada inválido") }
  return o
}

func apply(_ input: [String: Any], to e: EKEvent) {
  if let t = input["title"] as? String { e.title = t }
  if input.keys.contains("notes") { e.notes = input["notes"] as? String }
  if input.keys.contains("location") { e.location = input["location"] as? String }
  if input.keys.contains("url") { e.url = (input["url"] as? String).flatMap { URL(string: $0) } }
  let allDay = (input["allDay"] as? Bool) ?? e.isAllDay
  e.isAllDay = allDay
  if let tz = input["timeZone"] as? String, let z = TimeZone(identifier: tz), !allDay { e.timeZone = z }
  if let s = parseDate(input["start"]) { e.startDate = allDay ? Calendar.current.startOfDay(for: s) : s }
  if let en = parseDate(input["end"]) {
    // Input ends are exclusive; for all-day EventKit wants the last second of the last day.
    e.endDate = allDay ? max(e.startDate, en.addingTimeInterval(-1)) : en
  }
}

func findEvent(_ store: EKEventStore, _ input: [String: Any]) -> EKEvent? {
  let calId = input["calendarId"] as? String
  if let lid = input["localId"] as? String, let e = store.calendarItem(withIdentifier: lid) as? EKEvent,
     calId == nil || e.calendar.calendarIdentifier == calId { return e }
  guard var ext = input["externalId"] as? String else { return nil }
  if let at = ext.range(of: "@", options: .backwards), ext[at.upperBound...].contains("T") { ext = String(ext[..<at.lowerBound]) }
  return store.calendarItems(withExternalIdentifier: ext).compactMap { $0 as? EKEvent }
    .first { calId == nil || $0.calendar.calendarIdentifier == calId }
}

// ── main ─────────────────────────────────────────────────────────────────────
var args = Array(CommandLine.arguments.dropFirst())
var flags: [String: String] = [:]
var positional: [String] = []
var i = 0
while i < args.count {
  if args[i].hasPrefix("--"), i + 1 < args.count { flags[String(args[i].dropFirst(2))] = args[i + 1]; i += 2 }
  else { positional.append(args[i]); i += 1 }
}
outPath = flags["out"]
let command = positional.first ?? "status"
if command != "request-access" { respawnDisclaimedIfNeeded() }

let store = EKEventStore()

switch command {
case "status":
  let s = EKEventStore.authorizationStatus(for: .event)
  let r = EKEventStore.authorizationStatus(for: .reminder)
  emit(["status": statusName(s), "reminders": statusName(r), "bundleId": Bundle.main.bundleIdentifier ?? ""])

case "request-access":
  // Launched through `open` (LaunchServices) so the prompt belongs to this app.
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  app.activate(ignoringOtherApps: true)
  var done = false, granted = false
  var errText: String? = nil
  store.requestFullAccessToEvents { ok, err in granted = ok; errText = err?.localizedDescription; done = true }
  let deadline = Date().addingTimeInterval(300)
  while !done && Date() < deadline { RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.1)) }
  var out: [String: Any] = ["granted": granted, "status": statusName(EKEventStore.authorizationStatus(for: .event))]
  if let errText { out["error"] = errText }
  if !done { out["error"] = "tempo esgotado esperando a resposta" }
  emit(out)

case "calendars":
  requireAccess()
  emit(store.calendars(for: .event).map(calendarJSON))

case "events":
  requireAccess()
  guard let from = parseDate(flags["from"]), let to = parseDate(flags["to"]) else { fail("uso: events --from ISO --to ISO [--calendars id,id]") }
  var cals: [EKCalendar]? = nil
  if let ids = flags["calendars"], !ids.isEmpty {
    let set = Set(ids.split(separator: ",").map(String.init))
    cals = store.calendars(for: .event).filter { set.contains($0.calendarIdentifier) }
    if cals!.isEmpty { emit([] as [Any]) }
  }
  // EventKit caps a predicate at 4 years; split the range in yearly chunks to be safe.
  var out: [[String: Any]] = []
  var seen = Set<String>()
  var cur = from
  while cur < to {
    let next = min(to, Calendar.current.date(byAdding: .year, value: 1, to: cur)!)
    for e in store.events(matching: store.predicateForEvents(withStart: cur, end: next, calendars: cals)) {
      let j = eventJSON(e)
      let key = "\(j["calendarId"]!)|\(j["externalId"]!)"
      if seen.insert(key).inserted { out.append(j) }
    }
    cur = next
  }
  emit(out)

case "create-event":
  requireAccess()
  let input = parseInput(positional.dropFirst().first)
  guard let calId = input["calendarId"] as? String, let cal = store.calendar(withIdentifier: calId) else { fail("calendário não encontrado") }
  guard cal.allowsContentModifications else { fail("o calendário \(cal.title) é somente leitura") }
  let e = EKEvent(eventStore: store)
  e.calendar = cal
  apply(input, to: e)
  if e.startDate == nil || e.endDate == nil { fail("start e end são obrigatórios") }
  do { try store.save(e, span: .thisEvent, commit: true) } catch { fail("falha ao criar: \(error.localizedDescription)") }
  emit(eventJSON(e))

case "update-event":
  requireAccess()
  let input = parseInput(positional.dropFirst().first)
  guard let e = findEvent(store, input) else { fail("evento não encontrado") }
  if e.hasRecurrenceRules { fail("eventos recorrentes não são editados pelo Talos") }
  apply(input, to: e)
  do { try store.save(e, span: .thisEvent, commit: true) } catch { fail("falha ao salvar: \(error.localizedDescription)") }
  emit(eventJSON(e))

case "delete-event":
  requireAccess()
  let input = parseInput(positional.dropFirst().first)
  guard let e = findEvent(store, input) else { emit(["ok": true, "missing": true]) }
  if e.hasRecurrenceRules { fail("eventos recorrentes não são apagados pelo Talos") }
  do { try store.remove(e, span: .thisEvent, commit: true) } catch { fail("falha ao apagar: \(error.localizedDescription)") }
  emit(["ok": true])

case "create-calendar":
  // Only in the local ("No Meu Mac") source; used by tests and never touches iCloud accounts.
  requireAccess()
  let input = parseInput(positional.dropFirst().first)
  guard let src = store.sources.first(where: { $0.sourceType == .local }) else { fail("sem fonte local (No Meu Mac) disponível") }
  let c = EKCalendar(for: .event, eventStore: store)
  c.title = (input["title"] as? String) ?? "Talos"
  c.source = src
  if let h = input["color"] as? String, let cg = color(from: h) { c.cgColor = cg }
  do { try store.saveCalendar(c, commit: true) } catch { fail("falha ao criar calendário: \(error.localizedDescription)") }
  emit(calendarJSON(c))

case "delete-calendar":
  requireAccess()
  let input = parseInput(positional.dropFirst().first)
  guard let id = input["id"] as? String, let c = store.calendar(withIdentifier: id) else { fail("calendário não encontrado") }
  guard c.source?.sourceType == .local else { fail("só calendários locais (No Meu Mac) podem ser apagados por aqui") }
  do { try store.removeCalendar(c, commit: true) } catch { fail("falha ao apagar calendário: \(error.localizedDescription)") }
  emit(["ok": true])

default:
  fail("comando desconhecido: \(command)")
}
