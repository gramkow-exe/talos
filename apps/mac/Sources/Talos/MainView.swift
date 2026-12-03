import SwiftUI
import Charts

struct MainView: View {
    @Environment(AppState.self) private var state

    var body: some View {
        @Bindable var state = state
        NavigationSplitView {
            List(selection: $state.section) {
                Label(Section.dashboard.title, systemImage: Section.dashboard.icon).tag(Section.dashboard)
                Label(Section.chat.title, systemImage: Section.chat.icon).tag(Section.chat)
                SwiftUI.Section("Cérebro") {
                    row(.notes)
                    row(.tasks, badge: state.brain.todayCount)
                    row(.reminders, badge: state.brain.reminders.filter { $0.status == "fired" }.count)
                }
                SwiftUI.Section("Automação") {
                    row(.bots, count: state.flows.filter { $0.kind == "bot" }.count)
                    row(.flows, count: state.flows.filter { $0.kind == "flow" }.count)
                }
                SwiftUI.Section("Atividade") {
                    row(.pending, badge: state.unseenRuns.count)
                    row(.runs, badge: state.activeRuns.count)
                    row(.approvals, badge: state.pendingApprovals.count)
                }
                SwiftUI.Section("Configurar") {
                    row(.integrations)
                    row(.skills)
                    row(.settings)
                }
            }
            .listStyle(.sidebar)
            .navigationSplitViewColumnWidth(min: 200, ideal: 220)
            .safeAreaInset(edge: .bottom) { DaemonStatusFooter() }
        } detail: {
            detail
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .overlay(alignment: .top) { OfflineBanner() }
        }
        .sheet(item: $state.runNow) { f in RunNowSheet(flow: f) }
        .onChange(of: state.section) { _, s in state.closeEditorIfNeeded(for: s) }
        .overlay(alignment: .bottom) {
            if let t = state.toast {
                Label(t, systemImage: t.hasPrefix("⚠︎") ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                    .font(.callout.weight(.medium))
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .glassCapsule()
                    .padding(.bottom, 22)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.spring(duration: 0.35), value: state.toast)
    }

    private func row(_ s: Section, badge: Int = 0, count: Int? = nil) -> some View {
        Label(s.title, systemImage: s.icon)
            .badge(badge > 0 ? Text("\(badge)").foregroundStyle(.white) : count.map { Text("\($0)") })
            .tag(s)
    }

    @ViewBuilder private var detail: some View {
        switch state.section {
        case .dashboard: DashboardView()
        case .chat: ChatView()
        case .notes: NotesView()
        case .tasks: TasksView()
        case .reminders: RemindersView()
        case .bots: FlowListView(kind: "bot")
        case .flows: FlowListView(kind: "flow")
        case .pending: PendingView()
        case .runs: RunsView()
        case .approvals: ApprovalsView()
        case .integrations: IntegrationsView()
        case .skills: SkillsView()
        case .settings: SettingsView()
        }
    }
}

struct DaemonStatusFooter: View {
    @Environment(AppState.self) private var state
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: state.connected ? "bolt.horizontal.circle.fill" : "bolt.slash.circle.fill")
                .foregroundStyle(state.connected ? .green : .red)
                .symbolEffect(.pulse, isActive: !state.activeRuns.isEmpty)
            VStack(alignment: .leading, spacing: 0) {
                Text(state.connected ? "Em segundo plano" : "Daemon offline").font(.caption.weight(.semibold))
                Text(state.connected ? (state.activeRuns.isEmpty ? "Tudo em dia" : "\(state.activeRuns.count) rodando agora") : "talosd não responde")
                    .font(.caption2).foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
    }
}

// MARK: - Dashboard

struct DashboardView: View {
    @Environment(AppState.self) private var state

    private var greeting: String {
        let h = Calendar.current.component(.hour, from: Date())
        return h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite"
    }

    var body: some View {
        PageScroll {
            VStack(alignment: .leading, spacing: 22) {
                PageHeader(title: greeting, subtitle: Date().formatted(.dateTime.weekday(.wide).day().month(.wide).locale(Locale(identifier: "pt_BR")))) {
                    Button { state.section = .bots } label: { Label("Novo agente", systemImage: "plus") }.prominentStyle().controlSize(.large)
                }

                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 14), count: 4), spacing: 14) {
                    StatTile(title: "Automações ativas", value: state.stats?.enabledFlows ?? 0, suffix: "de \(state.stats?.flows ?? 0)", symbol: "bolt.fill", color: .blue)
                    StatTile(title: "Rodando agora", value: state.activeRuns.count, symbol: "play.circle.fill", color: .purple, pulsing: !state.activeRuns.isEmpty)
                    StatTile(title: "Sucesso em 24h", value: state.stats?.last24h["success"] ?? 0, symbol: "checkmark.seal.fill", color: .green)
                    StatTile(title: "Erros em 24h", value: state.stats?.last24h["error"] ?? 0, symbol: "exclamationmark.triangle.fill", color: .red)
                }

                if !state.pendingApprovals.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Label("Precisa de você", systemImage: "hand.raised.fill").font(.headline).foregroundStyle(.orange)
                        ForEach(state.pendingApprovals) { a in ApprovalRow(approval: a); if a.id != state.pendingApprovals.last?.id { Divider() } }
                    }
                    .card()
                    .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(.orange.opacity(0.5)))
                }

                HStack(alignment: .top, spacing: 16) {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack { Text("Atividade").font(.headline); Spacer(); Text("últimos 14 dias").font(.caption).foregroundStyle(.secondary) }
                        ActivityChart(data: state.daily).frame(height: 180)
                    }
                    .frame(maxHeight: .infinity, alignment: .top)
                    .card()
                    .frame(maxWidth: .infinity)

                    VStack(alignment: .leading, spacing: 10) {
                        Text("Próximas execuções").font(.headline)
                        if state.upcoming.isEmpty {
                            Text("Nenhum agendamento ativo").font(.callout).foregroundStyle(.secondary).frame(maxHeight: .infinity)
                        }
                        ForEach(state.upcoming.prefix(5)) { u in
                            HStack(spacing: 10) {
                                IconTile(symbol: "clock.fill", color: .orange, size: 26)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(u.flowName).font(.callout).lineLimit(1)
                                    Text(Dates.short(u.at)).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text(Dates.relative(u.at)).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .card()
                    .frame(width: 320)
                }
                .fixedSize(horizontal: false, vertical: true)

                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("Execuções recentes").font(.headline)
                        Spacer()
                        Button("Ver todas") { state.section = .runs }.buttonStyle(.link)
                    }.padding(.bottom, 6)
                    if state.runs.isEmpty {
                        Text("Nenhuma execução ainda. Abra um agente e use “Executar agora”.").foregroundStyle(.secondary).padding(.vertical, 8)
                    }
                    ForEach(state.runs.prefix(8)) { r in
                        Button { state.selectedRunId = r.id; state.section = .runs } label: { RunRow(run: r) }.buttonStyle(.plain)
                        if r.id != state.runs.prefix(8).last?.id { Divider() }
                    }
                }
                .card()
            }
            .padding(28)
            .frame(maxWidth: 1200)
            .frame(maxWidth: .infinity)
        }
        .navigationTitle("Painel")
        .task(id: state.runEventTick / 5) { await state.refreshStats(); await state.refreshDashboard() }
    }
}

struct StatTile: View {
    let title: String
    let value: Int
    var suffix: String? = nil
    let symbol: String
    let color: Color
    var pulsing = false

    var body: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(.callout).foregroundStyle(.secondary)
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("\(value)")
                        .font(.system(size: 34, weight: .bold, design: .rounded))
                        .contentTransition(.numericText(value: Double(value)))
                        .animation(.snappy, value: value)
                    if let suffix { Text(suffix).font(.callout).foregroundStyle(.secondary) }
                }
            }
            Spacer()
            Image(systemName: symbol)
                .font(.title2)
                .foregroundStyle(color.gradient)
                .symbolEffect(.pulse, isActive: pulsing)
        }
        .card()
    }
}

struct ChartRow: Identifiable {
    let day: String; let status: String; let count: Int
    var id: String { day + status }
}

struct ActivityChart: View {
    let data: [DailyStat]

    private var days: [String] {
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"
        return (0..<14).reversed().map { f.string(from: Calendar.current.date(byAdding: .day, value: -$0, to: Date())!) }
    }

    private func label(_ s: String) -> String {
        switch s { case "success": "Sucesso"; case "error": "Erro"; default: "Outros" }
    }

    var body: some View {
        let rows = days.flatMap { day -> [ChartRow] in
            let items = data.filter { $0.day == day }
            let success = items.filter { $0.status == "success" }.reduce(0) { $0 + $1.count }
            let error = items.filter { $0.status == "error" }.reduce(0) { $0 + $1.count }
            let other = items.reduce(0) { $0 + $1.count } - success - error
            let label = String(day.suffix(5)).split(separator: "-").reversed().joined(separator: "/")
            return [ChartRow(day: label, status: "Sucesso", count: success), ChartRow(day: label, status: "Erro", count: error), ChartRow(day: label, status: "Outros", count: other)]
        }
        Chart(rows) { row in
            BarMark(x: .value("Dia", row.day), y: .value("Execuções", row.count), width: .ratio(0.6))
                .foregroundStyle(by: .value("Status", row.status))
                .cornerRadius(3)
        }
        .chartForegroundStyleScale(["Sucesso": Color.green.gradient, "Erro": Color.red.gradient, "Outros": Color.gray.opacity(0.5).gradient])
        .chartLegend(position: .top, alignment: .trailing)
        .chartXAxis { AxisMarks(values: .automatic(desiredCount: 7)) }
        .overlay { if data.isEmpty { Text("Sem execuções ainda").font(.callout).foregroundStyle(.secondary) } }
    }
}

// MARK: - Menu bar

struct MenuBarView: View {
    @Environment(AppState.self) private var state
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                LogoMark(size: 34)
                VStack(alignment: .leading, spacing: 1) {
                    Text("Talos").font(.headline)
                    Text(state.connected ? (state.activeRuns.isEmpty ? "Tudo em dia" : "\(state.activeRuns.count) rodando") : "Daemon offline")
                        .font(.caption).foregroundStyle(state.connected ? Color.secondary : Color.red)
                }
                Spacer()
                Button { openMain() } label: { Image(systemName: "macwindow") }.buttonStyle(.borderless).help("Abrir Talos")
            }

            QuickCaptureField()

            if !state.pendingApprovals.isEmpty {
                section("Precisa de você") {
                    ForEach(state.pendingApprovals.prefix(4)) { a in
                        menuRow(symbol: "hand.raised.fill", color: .orange, title: a.title, trailing: Dates.relative(a.createdAt)) {
                            openWindow(id: "approval", value: a.id); NSApp.activate(ignoringOtherApps: true)
                        }
                    }
                }
            }

            section("Executar agora") {
                let flows = state.flows.sorted { ($0.enabled ? 0 : 1, $0.name) < ($1.enabled ? 0 : 1, $1.name) }.prefix(6)
                if flows.isEmpty { Text("Nenhum agente ainda").font(.caption).foregroundStyle(.secondary) }
                ForEach(Array(flows)) { f in
                    let (sym, color) = flowSymbol(f, state)
                    menuRow(symbol: sym, color: color, title: f.name, trailing: nil, systemTrailing: "play.fill") {
                        openMain(); state.runNow = f
                    }
                }
            }

            section("Recentes") {
                if state.runs.isEmpty { Text("Nenhuma execução").font(.caption).foregroundStyle(.secondary) }
                ForEach(state.runs.prefix(5)) { r in
                    Button { state.section = .runs; state.selectedRunId = r.id; openMain() } label: {
                        HStack(spacing: 8) {
                            StatusDot(status: r.status)
                            Text(r.flowName).lineLimit(1)
                            Spacer()
                            Text(Dates.relative(r.createdAt)).font(.caption2).foregroundStyle(.secondary)
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }

            Divider()
            HStack {
                Button("Abrir Talos") { openMain() }.keyboardShortcut("o")
                Spacer()
                Button("Sair") { NSApp.terminate(nil) }.keyboardShortcut("q")
            }
            .buttonStyle(.borderless)
        }
        .padding(16)
        .frame(width: 340)
    }

    private func openMain() { openWindow(id: "main"); NSApp.activate(ignoringOtherApps: true) }

    @ViewBuilder private func section<C: View>(_ title: String, @ViewBuilder content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
            content()
        }
    }

    private func menuRow(symbol: String, color: Color, title: String, trailing: String?, systemTrailing: String? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                IconTile(symbol: symbol, color: color, size: 22)
                Text(title).lineLimit(1)
                Spacer()
                if let trailing { Text(trailing).font(.caption2).foregroundStyle(.secondary) }
                if let systemTrailing { Image(systemName: systemTrailing).font(.caption).foregroundStyle(.secondary) }
            }
            .padding(.vertical, 3).padding(.horizontal, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(MenuRowStyle())
    }
}

struct MenuRowStyle: ButtonStyle {
    @State private var hover = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(RoundedRectangle(cornerRadius: 6).fill(Color.primary.opacity(configuration.isPressed ? 0.12 : hover ? 0.06 : 0)))
            .onHover { hover = $0 }
    }
}
