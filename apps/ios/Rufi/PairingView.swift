import SwiftUI
import Vision
import VisionKit

/// The first screen: pair this iPhone with Rufi on the Mac, by its QR code
/// or its link pasted.
struct PairingView: View {
    let app: AppModel
    @State private var scanning = false
    @State private var unsent = false
    @State private var problem: String?
    @State private var pairing = false

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 0)
            card.peeking(.greeting, up: true)
        }
        .padding(.horizontal, 14)
        .padding(.bottom, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(app.theme.page)
        .disabled(pairing)
        .sheet(isPresented: $unsent) {
            NavigationStack {
                List { UnsentSection(outbox: app.outbox, pairing: nil) }
                    .navigationTitle("Not on Your Mac Yet")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done", systemImage: "checkmark") { unsent = false }
                        }
                    }
            }
        }
        .fullScreenCover(isPresented: $scanning) {
            ScannerView { text in
                scanning = false
                Task { await pair(text) }
            }
        }
    }

    /// What to do, on a card Rufi looks over.
    private var card: some View {
        VStack(spacing: 14) {
            Text("Rufi").font(.largeTitle.bold())
            Text("Rufi keeps your health record on your Mac. Pair this iPhone to open it here.")
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
                .padding(.bottom, 8)
            if let problem {
                Text(problem).multilineTextAlignment(.center).foregroundStyle(.red)
            }
            if pairing { ProgressView() }
            if Scanner.available {
                Button("Scan Code", systemImage: "qrcode.viewfinder") { scanning = true }
                    .buttonStyle(.glassProminent)
                    .controlSize(.large)
            }
            PasteButton(payloadType: String.self) { texts in
                guard let text = texts.first else { return }
                Task { await pair(text) }
            }
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            Text("On your Mac: Rufi › Settings › iPhone › Pair an iPhone.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            if !app.outbox.logs.isEmpty {
                Button(UnsentSection.count(app.outbox.logs.count)) { unsent = true }
                    .font(.footnote)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 22)
        .padding(.vertical, 26)
        .background {
            RoundedRectangle(cornerRadius: 36).fill(app.theme.surface)
                .strokeBorder(app.theme.hairline, lineWidth: 1)
                .shadow(color: .black.opacity(0.1), radius: 20, y: 10)
        }
    }

    private func pair(_ text: String) async {
        pairing = true
        problem = await app.pair(text)
        pairing = false
    }
}

/// Paired: whose record this iPhone opens, then the reminders' setup.
struct PairedView: View {
    let app: AppModel
    let pairing: Pairing
    @State private var askingReminders = false

    var body: some View {
        VStack(spacing: 16) {
            Spacer()
            Image(systemName: askingReminders ? "bell.badge" : "checkmark.circle.fill")
                .font(.system(size: 64))
                .foregroundStyle(.tint)
            if askingReminders {
                Text("Medicine Reminders").font(.title.bold())
                Text("Rufi can remind you at your medicines' times, and you can log each dose from the reminder.")
                    .multilineTextAlignment(.center).foregroundStyle(.secondary)
                Spacer()
                Button("Turn On Reminders", systemImage: "bell") {
                    Task {
                        await app.allowNotifications()
                        app.finishSetup()
                    }
                }
                .buttonStyle(.glassProminent).controlSize(.large)
                Button("Not Now") { app.finishSetup() }
                    .controlSize(.large)
                Text("You can turn them on later in This iPhone.").font(.footnote).foregroundStyle(.secondary)
            } else {
                Text("Paired").font(.title.bold())
                Text("Paired with Rufi on **\(pairing.mac)**. This iPhone opens **\(pairing.person.name)**'s record.")
                    .multilineTextAlignment(.center)
                Spacer()
                Button("Continue", systemImage: "arrow.right") {
                    askingReminders = true
                }
                .buttonStyle(.glassProminent).controlSize(.large)
                Text("Wrong person? Unpair on your Mac and pair again.").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(24)
    }
}

/// The Mac unpaired this iPhone: one screen, no tabs.
struct UnpairedView: View {
    let app: AppModel

    var body: some View {
        VStack {
            ContentUnavailableView {
                Label("Unpaired", systemImage: "iphone.slash")
            } description: {
                Text("This iPhone was unpaired on your Mac. Pair again to open Rufi here. Rufi's reminders were removed from this iPhone.")
            } actions: {
                Button("Pair Again", systemImage: "qrcode") { app.pairAgain() }
                    .buttonStyle(.glassProminent)
            }
            if !app.outbox.logs.isEmpty {
                List { UnsentSection(outbox: app.outbox, pairing: nil) }
            }
        }
    }
}

/// VisionKit's scanner, QR codes only.
enum Scanner {
    static var available: Bool {
        DataScannerViewController.isSupported && DataScannerViewController.isAvailable
    }
}

struct ScannerView: View {
    let found: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZStack(alignment: .topTrailing) {
            ScannerCamera(found: found).ignoresSafeArea()
            Button("Close", systemImage: "xmark") { dismiss() }
                .labelStyle(.iconOnly)
                .buttonStyle(.glass)
                .padding()
        }
        .overlay(alignment: .bottom) {
            Text("Point at the code in Rufi on your Mac.")
                .padding()
                .glassEffect()
                .padding(.bottom, 32)
        }
    }
}

private struct ScannerCamera: UIViewControllerRepresentable {
    let found: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced, isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        try? scanner.startScanning()
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator {
        Coordinator(found: found)
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: (String) -> Void
        private var done = false

        init(found: @escaping (String) -> Void) {
            self.found = found
        }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem],
                         allItems: [RecognizedItem]) {
            for case let .barcode(code) in items {
                guard !done, let text = code.payloadStringValue else { continue }
                done = true
                scanner.stopScanning()
                found(text)
            }
        }
    }
}
