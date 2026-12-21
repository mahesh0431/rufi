import SwiftUI
import UserNotifications

/// Settings tab root (and recovery sheet when connection/mismatch errors replace the tabs):
/// whose record and paired Mac connection state, Apple Health & Reminders links, Appearance,
/// Chat options, AI provider status, and Unpair.
struct ThisIPhoneView: View {
    let app: AppModel
    let shell: Shell
    var inSheet = false
    @Environment(\.colorScheme) private var colorScheme
    @Environment(Theme.self) private var theme
    @State private var unpairing = false
    @State private var signingIn = false
    @AppStorage(Appearance.stored) private var appearance = Appearance.system
    @AppStorage(ChatBoxView.showContextUsedKey) private var showContextUsed = false
    /// Whether iOS lets Rufi ring: unknown until read.
    @State private var notifications: UNAuthorizationStatus?

    private var pairing: Pairing { shell.pairing }
    /// Only read notifications and provider status while Settings is actually visible
    /// so the always-mounted hidden Settings tab never fires duplicate reads on launch or reconnect.
    private var visible: Bool { inSheet || shell.tab == .settings }

    private var statusGreen: Color {
        let hex = Theme.chartHex(dark: colorScheme == .dark)[3]
        return Color(uiColor: UIColor(hex: hex) ?? .systemGreen)
    }

    private static let topAnchorID = "settings-top"

    var body: some View {
        ScrollViewReader { proxy in
            Form {
                if !inSheet {
                    Section {
                        Text("Settings")
                            .font(.system(size: 32, weight: .bold))
                            .foregroundStyle(theme.ink)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .listRowBackground(Color.clear)
                            .listRowInsets(EdgeInsets(top: 6, leading: 2, bottom: 0, trailing: 2))
                    }
                    .id(Self.topAnchorID)
                }

                Group {
                    Section {
                        HStack(spacing: 13) {
                            Initials(name: pairing.person.name, size: 48)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(pairing.person.name)
                                    .font(.headline)
                                    .foregroundStyle(theme.ink)
                                connectionLine
                            }
                        }
                        .padding(.vertical, 2)
                    }
                    .id(inSheet ? Self.topAnchorID : "settings-person")

                Section {
                    if let health = app.health {
                        if inSheet {
                            NavigationLink {
                                HealthView(health: health, person: pairing.person.name)
                            } label: {
                                LabeledContent("Apple Health", value: health.compactStatusText)
                            }
                        } else {
                            Button {
                                Task { await shell.go(Navigator.healthPath(pairing.person.id)) }
                            } label: {
                                settingsNavRow(title: "Apple Health", value: health.compactStatusText)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    if inSheet {
                        NavigationLink {
                            ProfileRemindersScreen(app: app, pairing: pairing)
                        } label: {
                            LabeledContent("Reminders", value: remindersStatusSummary)
                        }
                    } else {
                        Button {
                            Task { await shell.go(Navigator.remindersPath(pairing.person.id)) }
                        } label: {
                            settingsNavRow(title: "Reminders", value: remindersStatusSummary)
                        }
                        .buttonStyle(.plain)
                    }
                    if inSheet {
                        NavigationLink("Widgets") { WidgetsGalleryView(shell: shell) }
                    } else {
                        Button {
                            Task { await shell.go(Navigator.widgetsPath(pairing.person.id)) }
                        } label: {
                            settingsNavRow(title: "Widgets", value: "")
                        }
                        .buttonStyle(.plain)
                    }
                }

                Section("Appearance") {
                    Picker("Appearance", selection: $appearance) {
                        ForEach(Appearance.allCases) { Text($0.name).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }

                Section("Chat") {
                    Toggle("Show context used", isOn: $showContextUsed)
                }

                Section("AI") {
                    aiRow(name: "ChatGPT", provider: "codex")
                    aiRow(name: "Claude", provider: "claude")
                    aiRow(name: "Antigravity", provider: "antigravity")
                }

                Section {
                    Button("Unpair This iPhone", role: .destructive) { unpairing = true }
                        .confirmationDialog("Unpair This iPhone?", isPresented: $unpairing, titleVisibility: .hidden) {
                            Button("Unpair This iPhone", role: .destructive) {
                                app.unpair()
                            }
                        } message: {
                            Text("This iPhone can't open Rufi any more, and its reminders are removed. What it sent stays on your Mac.")
                        }
                } footer: {
                    Text("Rufi isn't a doctor; check with yours before medical decisions. Version \(version).")
                }
            }
            .listRowBackground(theme.surface)
            }
            .themed(theme)
            .onChange(of: shell.rootReselections[.settings]) { _, _ in
                withAnimation(.snappy(duration: 0.3)) {
                    proxy.scrollTo(Self.topAnchorID, anchor: .top)
                }
            }
        }
        .task(id: visible) {
            guard visible else { return }
            await readNotifications()
            await readAI()
        }
        .onChange(of: app.active) { _, active in
            if active, visible { Task { await readNotifications() } }
        }
        .onChange(of: shell.away) { _, away in
            if !away, visible { Task { await readAI() } }
        }
        .onChange(of: shell.navigator.stack(for: .settings).isEmpty) { _, isRoot in
            if isRoot, visible { Task { await readNotifications() } }
        }
        .sheet(isPresented: $signingIn) {
            SignInSheet(shell: shell) {
                Task { await shell.chat.readStatus(confirmed: ["codex"]) }
            }
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(inSheet ? .visible : .hidden, for: .navigationBar)
    }

    private func settingsNavRow(title: String, value: String) -> some View {
        HStack(spacing: 8) {
            LabeledContent(title, value: value)
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.tertiary)
        }
        .contentShape(.rect)
    }

    private var connectionLine: some View {
        let statusText = shell.away ? "Offline" : "Connected"
        let statusColor = shell.away ? theme.muted : statusGreen
        return (
            Text("Paired with \(pairing.mac) · ")
                .foregroundStyle(theme.muted)
            + Text(statusText)
                .fontWeight(.semibold)
                .foregroundStyle(statusColor)
        )
        .font(.subheadline)
        .lineLimit(2)
    }

    private var allowed: Bool {
        notifications == .authorized || notifications == .provisional || notifications == .ephemeral
    }

    private var remindersStatusSummary: String {
        guard notifications != nil else { return "" }
        let base: String
        if !allowed {
            base = "Off"
        } else if let until = app.reminders?.until {
            base = "On · \(until.reminderWords)"
        } else if app.reminders?.ring == .mac {
            base = "On · Mac"
        } else {
            base = "On"
        }
        if !app.outbox.logs.isEmpty {
            return "\(base) · \(app.outbox.logs.count) pending"
        }
        return base
    }

    private func readNotifications() async {
        notifications = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    private func readAI() async {
        guard !shell.away else { return }
        await shell.chat.readStatus()
    }

    @ViewBuilder
    private func aiRow(name: String, provider: String) -> some View {
        if shell.away || shell.providers.state == .unreachable {
            LabeledContent(name, value: "Can't reach Rufi")
        } else if case let .loaded(map) = shell.providers.state, let status = map[provider] {
            switch status.state {
            case "signed_in":
                if provider == "codex", let account = status.account, !account.isEmpty {
                    LabeledContent(name) {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(statusGreen)
                                .frame(width: 7, height: 7)
                            Text(account)
                                .foregroundStyle(theme.muted)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                } else {
                    LabeledContent(name) {
                        HStack(spacing: 5) {
                            Circle()
                                .fill(statusGreen)
                                .frame(width: 6.5, height: 6.5)
                            Text("Signed in")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(statusGreen)
                        }
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(statusGreen.opacity(0.12), in: .capsule)
                    }
                }
            case "signed_out":
                if provider == "codex" {
                    LabeledContent(name) {
                        Button("Sign in", systemImage: "key") { signingIn = true }
                            .buttonStyle(.borderless)
                            .disabled(shell.away)
                    }
                } else {
                    LabeledContent(name, value: "Sign in on your Mac")
                }
            default:
                LabeledContent(name, value: "Unavailable")
            }
        } else if shell.providers.state == .loading {
            LabeledContent(name) { ProgressView().controlSize(.small) }
        } else {
            LabeledContent(name, value: "")
        }
    }

    private var version: String {
        let info = Bundle.main.infoDictionary
        return "\(info?["CFBundleShortVersionString"] as? String ?? "") (\(info?["CFBundleVersion"] as? String ?? ""))"
    }
}

/// Pushed from Settings › Reminders: notification permission controls, schedule status,
/// and any unsent dose logs waiting for the Mac.
struct ProfileRemindersScreen: View {
    let app: AppModel
    let pairing: Pairing
    @State private var notifications: UNAuthorizationStatus?
    @Environment(\.openURL) private var openURL
    @Environment(Theme.self) private var theme

    private var allowed: Bool {
        notifications == .authorized || notifications == .provisional || notifications == .ephemeral
    }

    var body: some View {
        Form {
            Group {
                Section {
                    LabeledContent("Notifications", value: notifications == nil ? "" : allowed ? "On" : "Off")
                    if notifications == .notDetermined {
                        Button("Turn On Reminders", systemImage: "bell") {
                            Task {
                                await app.allowNotifications()
                                await readNotifications()
                                await app.refresh()
                            }
                        }
                    } else if notifications == .denied,
                              let settings = URL(string: UIApplication.openNotificationSettingsURLString) {
                        Button("Turn On in Settings", systemImage: "gear") { openURL(settings) }
                    }
                    if let until = app.reminders?.until {
                        LabeledContent("Set until", value: until.reminderWords)
                    } else if app.reminders?.ring == .mac {
                        LabeledContent("Reminders ring on", value: "Your Mac")
                    } else {
                        LabeledContent("Set until", value: "Nothing set")
                    }
                } footer: {
                    Text("What a reminder shows and where it rings: the bell on Medicines.")
                }

                if !app.outbox.logs.isEmpty {
                    UnsentSection(outbox: app.outbox, pairing: pairing)
                }
            }
            .listRowBackground(theme.surface)
        }
        .themed(theme)
        .navigationTitle("Reminders")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await readNotifications()
        }
        .onChange(of: app.active) { _, active in
            if active { Task { await readNotifications() } }
        }
    }

    private func readNotifications() async {
        notifications = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }
}

/// The person's picture: their initials, until Rufi has a photo of them.
struct Initials: View {
    let name: String
    let size: CGFloat
    // The theme's own accent: a list's rows don't always take the tint.
    @Environment(Theme.self) private var theme

    var body: some View {
        Text(letters)
            .font(.system(size: size * 0.38, weight: .semibold))
            .foregroundStyle(theme.accent)
            .frame(width: size, height: size)
            .background(theme.accent.opacity(0.18), in: .circle)
            .accessibilityHidden(true)
    }

    private var letters: String {
        name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased()
    }
}
