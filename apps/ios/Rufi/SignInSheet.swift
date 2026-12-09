import Observation
import SafariServices
import SwiftUI
import UIKit

/// Drives Codex device-code sign-in over the remote door, scoped to one
/// pairing so unpairing stops it cleanly and never updates a new pairing.
@Observable
final class SignInModel {
    enum Phase: Equatable {
        case starting
        case waiting(link: String?, code: String?)
        case done
        case failed(String)
    }

    static let securitySettingsURL = URL(string: "https://chatgpt.com/#settings/Security")!

    let mac: String
    private(set) var phase: Phase = .starting
    private(set) var shouldDismiss = false

    private let door: Door
    private let isCurrent: () -> Bool
    private let pollInterval: Duration
    private let unpaired: () -> Void
    private let onDone: () -> Void

    @ObservationIgnored private var pollTask: Task<Void, Never>?
    @ObservationIgnored private var ended = false
    /// True only while this sheet owns a waiting sign-in on the Mac.
    @ObservationIgnored private var ownsWaiting = false

    init(
        door: Door,
        pairing: Pairing,
        isCurrent: (() -> Bool)? = nil,
        pollInterval: Duration = .milliseconds(1500),
        unpaired: @escaping () -> Void = {},
        onDone: @escaping () -> Void = {}
    ) {
        self.door = door
        self.mac = pairing.mac
        self.isCurrent = isCurrent ?? { Pairing.saved()?.app == pairing.app }
        self.pollInterval = pollInterval
        self.unpaired = unpaired
        self.onDone = onDone
    }

    /// Starts Codex device-code sign-in on the Mac and begins polling.
    func start() async {
        guard !ended, isCurrent() else { return }
        pollTask?.cancel()
        pollTask = nil
        phase = .starting
        do throws(Door.Problem) {
            let state = try await door.startSignIn(provider: "codex")
            guard !ended, isCurrent() else { return }
            apply(state)
        } catch .unpaired {
            handleUnpaired()
        } catch .unreachable {
            guard !ended, isCurrent() else { return }
            ownsWaiting = false
            phase = .failed("Can't reach Rufi")
        } catch let .refused(message) {
            guard !ended, isCurrent() else { return }
            ownsWaiting = false
            if message == "Already signed in." {
                finish()
            } else {
                phase = .failed(message)
            }
        } catch {
            guard !ended, isCurrent() else { return }
            ownsWaiting = false
            phase = .failed("Update Rufi on your Mac.")
        }
    }

    /// Clears a stuck Mac sign-in, then starts device-code sign-in again.
    func cancelMacAndRetry() async {
        guard !ended, isCurrent() else { return }
        phase = .starting
        do throws(Door.Problem) {
            _ = try await door.cancelSignIn()
        } catch .unpaired {
            handleUnpaired()
            return
        } catch {
            // Proceed to start(); it reports unreachable or any remaining error.
        }
        await start()
    }

    /// Cancels a waiting sign-in on the Mac (best-effort) and marks this sheet ended.
    func cancel() {
        let shouldCancel = ownsWaiting && !ended && isCurrent()
        ended = true
        ownsWaiting = false
        pollTask?.cancel()
        pollTask = nil
        shouldDismiss = true
        if shouldCancel {
            let door = self.door
            Task { _ = try? await door.cancelSignIn() }
        }
    }

    /// Called when the sheet closes: cancels on the Mac if still waiting.
    func disappear() {
        if phase != .done { cancel() }
    }

    static func isDeviceCodeDisabled(_ message: String) -> Bool {
        message.localizedCaseInsensitiveContains("Settings › Security")
            || message.localizedCaseInsensitiveContains("device code")
    }

    static func isMacWaitingConflict(_ message: String) -> Bool {
        message.localizedCaseInsensitiveContains("already waiting on your Mac")
    }

    static func httpsURL(_ string: String?) -> URL? {
        guard let string, let url = URL(string: string),
              url.scheme?.lowercased() == "https", url.host() != nil
        else { return nil }
        return url
    }

    private func apply(_ state: Door.SignInState) {
        switch state.state {
        case "waiting":
            ownsWaiting = true
            let next: Phase = .waiting(link: state.link, code: state.code)
            if phase != next { phase = next }
            startPolling()
        case "done":
            ownsWaiting = false
            finish()
        case "failed":
            ownsWaiting = false
            phase = .failed(state.error ?? "The sign-in didn't finish. Try again.")
        default:
            ownsWaiting = false
            phase = .failed("Sign-in cancelled.")
        }
    }

    private func startPolling() {
        guard pollTask == nil else { return }
        pollTask = Task { [weak self] in
            while let self, !Task.isCancelled, !self.ended, self.isCurrent() {
                try? await Task.sleep(for: self.pollInterval)
                guard !Task.isCancelled, !self.ended, self.isCurrent() else { return }
                do throws(Door.Problem) {
                    let state = try await self.door.signInState()
                    guard !Task.isCancelled, !self.ended, self.isCurrent() else { return }
                    switch state.state {
                    case "waiting":
                        let next: Phase = .waiting(link: state.link, code: state.code)
                        if self.phase != next { self.phase = next }
                    case "done":
                        self.ownsWaiting = false
                        self.finish()
                        return
                    case "failed":
                        self.ownsWaiting = false
                        self.phase = .failed(state.error ?? "The sign-in didn't finish. Try again.")
                        return
                    default:
                        self.ownsWaiting = false
                        self.phase = .failed("Sign-in cancelled.")
                        return
                    }
                } catch .unpaired {
                    self.handleUnpaired()
                    return
                } catch .unreachable {
                    // Keep waiting across brief background/Safari transitions.
                    continue
                } catch let .refused(message) {
                    self.ownsWaiting = false
                    self.phase = .failed(message)
                    return
                } catch {
                    self.ownsWaiting = false
                    self.phase = .failed("Update Rufi on your Mac.")
                    return
                }
            }
        }
    }

    private func finish() {
        guard !ended, isCurrent() else { return }
        ended = true
        pollTask?.cancel()
        pollTask = nil
        phase = .done
        shouldDismiss = true
        onDone()
    }

    private func handleUnpaired() {
        guard !ended else { return }
        ended = true
        ownsWaiting = false
        pollTask?.cancel()
        pollTask = nil
        shouldDismiss = true
        unpaired()
    }
}

/// Native sheet for signing in to ChatGPT (Codex) from a paired iPhone using
/// OpenAI's device-code flow and an in-app `SFSafariViewController`.
struct SignInSheet: View {
    let shell: Shell
    let onDone: () -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(Theme.self) private var theme
    @State private var model: SignInModel
    @State private var safari: SafariURL?
    @State private var copied = false

    init(shell: Shell, onDone: @escaping () -> Void) {
        self.shell = shell
        self.onDone = onDone
        _model = State(initialValue: SignInModel(
            door: shell.door,
            pairing: shell.pairing,
            unpaired: { shell.chat.unpaired() },
            onDone: onDone
        ))
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Spacer(minLength: 0)
                content
                Spacer(minLength: 0)
            }
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(theme.side)
            .navigationTitle("Sign in with ChatGPT")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") {
                        model.cancel()
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .task {
            if !shell.away { await model.start() }
        }
        .onChange(of: model.shouldDismiss) { _, shouldDismiss in
            if shouldDismiss { dismiss() }
        }
        .onDisappear {
            model.disappear()
        }
        .sheet(item: $safari) { item in
            SafariSheet(url: item.url)
                .ignoresSafeArea()
        }
    }

    @ViewBuilder
    private var content: some View {
        if shell.away {
            awayView
        } else {
            switch model.phase {
            case .starting:
                startingView
            case let .waiting(link, code):
                if let code {
                    waitingView(link: link, code: code)
                } else {
                    startingView
                }
            case .done:
                Label("Signed in", systemImage: "checkmark.circle")
                    .font(.headline)
                    .foregroundStyle(.secondary)
            case let .failed(message):
                failedView(message)
            }
        }
    }

    private var awayView: some View {
        VStack(spacing: 14) {
            Text("Can't reach Rufi")
                .font(.headline)
                .foregroundStyle(.secondary)
            Button("Try again", systemImage: "arrow.clockwise") {
                Task {
                    await shell.check()
                    if !shell.away { await model.start() }
                }
            }
            .buttonStyle(.bordered)
        }
    }

    private var startingView: some View {
        VStack(spacing: 12) {
            ProgressView()
            Text("Starting sign-in…")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
    }

    private func waitingView(link: String?, code: String) -> some View {
        VStack(spacing: 18) {
            Text("Enter this code on ChatGPT to sign in Rufi on \(model.mac).")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)

            Button {
                copy(code)
            } label: {
                VStack(spacing: 6) {
                    Text(code)
                        .font(.system(.largeTitle, design: .monospaced, weight: .bold))
                        .tracking(2)
                        .foregroundStyle(.primary)
                        .textSelection(.enabled)
                    Label(copied ? "Copied" : "Tap to copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
                .frame(maxWidth: .infinity)
                .background(theme.surface, in: .rect(cornerRadius: 16))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Sign-in code \(code)")
            .accessibilityHint("Copies the code")

            if let url = SignInModel.httpsURL(link) {
                Button {
                    copy(code)
                    safari = SafariURL(url: url)
                } label: {
                    Label("Copy code & open ChatGPT", systemImage: "safari")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(theme.accent)
                .controlSize(.large)
            }

            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Waiting for ChatGPT…")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .padding(.top, 4)
        }
    }

    private func failedView(_ message: String) -> some View {
        VStack(spacing: 16) {
            Text(message)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)

            if SignInModel.isDeviceCodeDisabled(message) {
                Button {
                    safari = SafariURL(url: SignInModel.securitySettingsURL)
                } label: {
                    Label("Open ChatGPT Settings", systemImage: "safari")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(theme.accent)
                .controlSize(.large)
            } else if SignInModel.isMacWaitingConflict(message) {
                Button {
                    Task { await model.cancelMacAndRetry() }
                } label: {
                    Label("Cancel Mac sign-in", systemImage: "xmark.circle")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(theme.accent)
                .controlSize(.large)
            }

            Button("Try again", systemImage: "arrow.clockwise") {
                Task { await model.start() }
            }
            .buttonStyle(.bordered)
        }
    }

    private func copy(_ code: String) {
        UIPasteboard.general.string = code
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }
}

private struct SafariURL: Identifiable {
    let id = UUID()
    let url: URL
}

private struct SafariSheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> SFSafariViewController {
        SFSafariViewController(url: url)
    }

    func updateUIViewController(_ uiViewController: SFSafariViewController, context: Context) {}
}
