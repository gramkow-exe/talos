import SwiftUI

struct ApprovalRow: View {
    let approval: Approval
    @Environment(\.openWindow) private var openWindow
    @Environment(AppState.self) private var state

    var body: some View {
        HStack {
            Image(systemName: approval.kind == "form" ? "list.bullet.rectangle" : "checkmark.shield").foregroundStyle(.orange)
            VStack(alignment: .leading) {
                Text(approval.title).font(.callout.weight(.medium))
                Text(state.flows.first { $0.id == approval.flowId }?.name ?? "").font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Text(Dates.relative(approval.createdAt)).font(.caption).foregroundStyle(.secondary)
            if approval.kind == "approval" {
                Button("Rejeitar") { state.respond(approval, approved: false) }
                Button("Aprovar") { state.respond(approval, approved: true) }.buttonStyle(.borderedProminent)
            }
            Button("Abrir") { openWindow(id: "approval", value: approval.id) }
        }
    }
}

struct ApprovalsView: View {
    @Environment(AppState.self) private var state
    @State private var history: [Approval] = []

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if state.pendingApprovals.isEmpty {
                    EmptyState(icon: "checkmark.shield", title: "Nada aguardando você", message: "Quando um fluxo usar um nó de Aprovação ou Formulário, ele pausa aqui (e numa notificação) até você responder.")
                        .frame(height: 260)
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Pendentes").font(.headline)
                        ForEach(state.pendingApprovals) { ApprovalRow(approval: $0); Divider() }
                    }.card()
                }
                if !history.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Histórico").font(.headline)
                        ForEach(history.filter { $0.status != "pending" }.prefix(50)) { a in
                            HStack { Text(a.title); Spacer(); Text(Dates.relative(a.createdAt)).font(.caption).foregroundStyle(.secondary); StatusBadge(status: a.status) }
                        }
                    }.card()
                }
            }.padding(20)
        }
        .navigationTitle("Aprovações")
        .task(id: state.pendingApprovals.count) {
            await state.refreshApprovals()
            history = (try? await state.client.request("GET", "/approvals")) ?? []
        }
    }
}

/// Modal window for approvals and forms (opened automatically when a flow pauses).
struct ApprovalWindow: View {
    let approvalId: String
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    @State private var approval: Approval?
    @State private var values: Config = [:]
    @State private var comment = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let a = approval {
                HStack(spacing: 10) {
                    Image(systemName: a.kind == "form" ? "list.bullet.rectangle.fill" : "checkmark.shield.fill")
                        .font(.title).foregroundStyle(.orange)
                    VStack(alignment: .leading) {
                        Text(a.title).font(.title3.weight(.semibold))
                        Text(state.flows.first { $0.id == a.flowId }?.name ?? "").font(.caption).foregroundStyle(.secondary)
                    }
                }
                if !a.message.isEmpty {
                    ScrollView { RichText(text: a.message) }
                        .frame(maxHeight: 280).card()
                }
                if a.status != "pending" {
                    StatusBadge(status: a.status)
                    HStack { Spacer(); Button("Fechar") { dismiss() }.keyboardShortcut(.defaultAction) }
                } else if a.kind == "form" {
                    Form { DynamicForm(fields: a.fields, config: $values) }.formStyle(.grouped).frame(minHeight: 120)
                    HStack {
                        Button("Descartar", role: .destructive) { state.respond(a, approved: false, dismiss: true); dismiss() }
                        Spacer()
                        Button("Enviar") { state.respond(a, approved: true, values: values); dismiss() }
                            .keyboardShortcut(.defaultAction).buttonStyle(.borderedProminent)
                    }
                } else {
                    TextField("Comentário (opcional)", text: $comment).textFieldStyle(.roundedBorder)
                    HStack {
                        if let e = a.expiresAt { Text("Expira \(Dates.relative(e))").font(.caption).foregroundStyle(.secondary) }
                        Spacer()
                        Button("Rejeitar", role: .destructive) { state.respond(a, approved: false, comment: comment); dismiss() }
                            .keyboardShortcut(.cancelAction)
                        Button("Aprovar") { state.respond(a, approved: true, comment: comment); dismiss() }
                            .keyboardShortcut(.defaultAction).buttonStyle(.borderedProminent)
                    }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .padding(20)
        .frame(width: 520)
        .task {
            approval = try? await state.client.request("GET", "/approvals/\(approvalId)")
            for f in approval?.fields ?? [] { if let d = f.default { values[f.key] = d } }
        }
    }
}

/// Modal that shows a flow result (human.result node).
struct ResultWindow: View {
    let approvalId: String
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    @State private var approval: Approval?
    @State private var contentHeight: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let a = approval {
                HStack(spacing: 12) {
                    if let f = state.flows.first(where: { $0.id == a.flowId }) {
                        let (sym, color) = flowSymbol(f, state)
                        IconTile(symbol: sym, color: color, size: 40)
                    } else {
                        IconTile(symbol: "sparkles", color: .purple, size: 40)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(a.title).font(.title3.weight(.semibold))
                        Text("\(state.flows.first { $0.id == a.flowId }?.name ?? "") · \(Dates.relative(a.createdAt))").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(a.message, forType: .string) } label: { Label("Copiar", systemImage: "doc.on.doc") }
                        .glassButtonStyle()
                }
                Divider()
                PageScroll {
                    VStack(alignment: .leading, spacing: 16) {
                        if let path = a.fields.first(where: { $0.key == "image" })?.label,
                           let img = NSImage(contentsOfFile: (path as NSString).expandingTildeInPath) {
                            ResultImage(image: img, path: (path as NSString).expandingTildeInPath)
                        }
                        RichText(text: a.message)
                    }
                    .padding(4)
                    .background(GeometryReader { g in Color.clear.preference(key: ContentHeightKey.self, value: g.size.height) })
                }
                HStack {
                    Button("Ver execução") { state.section = .runs; state.selectedRunId = a.runId; state.openWindow?("main", ""); dismiss() }
                    Spacer()
                    Button("Fechar") {
                        Task { _ = try? await state.client.send("POST", "/approvals/\(a.id)/respond", body: ["dismiss": true]) }
                        dismiss()
                    }.keyboardShortcut(.defaultAction)
                }
            } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .padding(22)
        .frame(minWidth: 620, maxWidth: .infinity, minHeight: 220, maxHeight: .infinity)
        .onPreferenceChange(ContentHeightKey.self) { h in contentHeight = h }
        // header + divider + footer + paddings + title bar ≈ 190pt around the content
        .background(FitWindow(width: 880, height: min(max(contentHeight + 170, 240), modalHeight()), ready: approval != nil && contentHeight > 0))
        .task {
            approval = try? await state.client.request("GET", "/approvals/\(approvalId)")
            if let a = approval { state.markSeen(a.runId) }
        }
    }
}

/// Screenshot/image shown as the hero of a result: large, rounded, click to open in Preview.
struct ResultImage: View {
    let image: NSImage
    let path: String
    @State private var hover = false

    var body: some View {
        let ratio = image.size.height / max(image.size.width, 1)
        Image(nsImage: image)
            .resizable()
            .aspectRatio(contentMode: .fit)
            .frame(maxWidth: 520 / max(ratio, 0.01)) // card follows the image's proportions, max 520pt tall
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(.separator.opacity(0.6), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.18), radius: 10, y: 4)
            .overlay(alignment: .topTrailing) {
                HStack(spacing: 8) {
                    Button { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)]) } label: { Image(systemName: "folder") }
                        .help("Mostrar no Finder")
                    Button { NSWorkspace.shared.open(URL(fileURLWithPath: path)) } label: { Label("Abrir", systemImage: "arrow.up.left.and.arrow.down.right") }
                }
                .buttonStyle(.borderless)
                .padding(.horizontal, 12).padding(.vertical, 7)
                .glassCapsule()
                .padding(10)
                .opacity(hover ? 1 : 0.85)
            }
            .onHover { hover = $0 }
            .frame(maxWidth: .infinity)
            .onTapGesture(count: 2) { NSWorkspace.shared.open(URL(fileURLWithPath: path)) }
            .help("Clique duas vezes para abrir no Preview")
    }
}
