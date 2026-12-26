import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Where documents are added from: the floating `+` button and Documents' Add offer the same four.
enum AddFrom: Hashable {
    case scan, camera, photos, files

    /// The four choices, for a menu.
    @ViewBuilder
    static func choices(_ choose: @escaping (AddFrom) -> Void) -> some View {
        Button("Scan Document", systemImage: "doc.viewfinder") { choose(.scan) }
        Button("Take Photo", systemImage: "camera") { choose(.camera) }
        Button("Photo Library", systemImage: "photo.on.rectangle") { choose(.photos) }
        Button("Choose File", systemImage: "folder") { choose(.files) }
    }
}

/// Circular `+` button inside the floating composer pill:
/// - Tap opens a compact popover menu (`Scan Document`, `Take Photo`, `Photo Library`, `Choose File`).
/// - Long-press triggers instant Photo Library picker (Claude iOS shortcut).
struct AttachButton: View {
    let disabled: Bool
    let choose: (AddFrom) -> Void
    @State private var menuShown = false
    @State private var tapHaptic = 0

    var body: some View {
        Image(systemName: "plus")
            .font(.system(size: 16, weight: .medium))
            .foregroundStyle(Color(.label).opacity(disabled ? 0.35 : 0.85))
            .frame(width: 34, height: 34)
            .background(Color(.tertiarySystemFill), in: .circle)
            .contentShape(.circle)
            .onTapGesture {
                guard !disabled else { return }
                tapHaptic += 1
                menuShown = true
            }
            .sensoryFeedback(.impact(flexibility: .soft, intensity: 0.45), trigger: tapHaptic)
            .onLongPressGesture(minimumDuration: 0.4) {
                guard !disabled else { return }
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                choose(.photos)
            }
            .accessibilityElement()
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel("Add Document")
            .accessibilityHint("Opens options. Hold for Photo Library.")
            .popover(isPresented: $menuShown, attachmentAnchor: .rect(.bounds), arrowEdge: .bottom) {
                AttachPopover { picked in
                    menuShown = false
                    guard !disabled else { return }
                    choose(picked)
                }
                .presentationCompactAdaptation(.popover)
            }
            .onChange(of: disabled) { _, isDisabled in
                if isDisabled { menuShown = false }
            }
    }
}

private struct AttachPopover: View {
    let choose: (AddFrom) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            row("Scan Document", symbol: "doc.viewfinder", from: .scan)
            row("Take Photo", symbol: "camera", from: .camera)
            row("Photo Library", symbol: "photo.on.rectangle", from: .photos)
            row("Choose File", symbol: "folder", from: .files)
            Divider()
                .padding(.vertical, 6)
            Text("Hold + for instant Photos")
                .font(.caption)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 14)
                .padding(.bottom, 8)
        }
        .padding(.top, 6)
        .frame(minWidth: 210)
    }

    private func row(_ title: String, symbol: String, from: AddFrom) -> some View {
        Button {
            choose(from)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: symbol)
                    .font(.system(size: 16))
                    .frame(width: 22)
                    .foregroundStyle(.primary)
                Text(title)
                    .font(.body)
                    .foregroundStyle(.primary)
                Spacer(minLength: 8)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

extension View {
    /// Adds documents from where `from` says, then sets it back to none:
    /// Photos and Files read what was chosen, two or more photos ask first
    /// whether they are one document, Scan opens the document camera, and
    /// Camera takes a photo.
    /// `replacing`: the document a better photo is taken of.
    func addingDocuments(shell: Shell, from: Binding<AddFrom?>, replacing: Chip? = nil) -> some View {
        modifier(AddingDocuments(shell: shell, from: from, replacing: replacing))
    }
}

private struct AddingDocuments: ViewModifier {
    let shell: Shell
    @Binding var from: AddFrom?
    let replacing: Chip?
    @State private var picked: [PhotosPickerItem] = []
    /// Two or more photos, waiting to be added as one document or each its own.
    @State private var grouping: [Door.Upload] = []

    func body(content: Content) -> some View {
        content
            .photosPicker(isPresented: showing(.photos), selection: $picked, maxSelectionCount: 20, matching: .images)
            .onChange(of: picked) { _, items in
                guard !items.isEmpty else { return }
                picked = []
                Task { await chose(await Chosen.photos(items)) }
            }
            .fileImporter(isPresented: showing(.files), allowedContentTypes: [.pdf, .jpeg, .png, .heic, .heif],
                          allowsMultipleSelection: true) { result in
                switch result {
                case let .success(urls): Task { await chose(Chosen.files(urls)) }
                case .failure: Task { await chose(nil) }
                }
            }
            .onChange(of: from) { _, now in
                guard let now else { return }
                guard shell.canAddDocuments else {
                    from = nil
                    return
                }
                switch now {
                case .scan:
                    from = nil
                    shell.scan(replacing: replacing)
                case .camera:
                    from = nil
                    shell.takePhoto(replacing: replacing)
                default:
                    break
                }
            }
            .confirmationDialog("Add \(grouping.count) photos", isPresented: groupingShown, titleVisibility: .visible) {
                Button("\(grouping.count) photos → one document") { add(grouping, together: true) }
                Button("\(grouping.count) documents") { add(grouping, together: false) }
            } message: {
                Text("Usually one report, photographed page by page.")
            }
    }

    private func showing(_ place: AddFrom) -> Binding<Bool> {
        Binding { from == place && shell.canAddDocuments } set: { if !$0, from == place { from = nil } }
    }

    private var groupingShown: Binding<Bool> {
        Binding { !grouping.isEmpty } set: { if !$0 { grouping = [] } }
    }

    /// Files chosen: added now, or first asked how when two or more are photos.
    /// When one couldn't be read, none are added: a report must not go in
    /// part, so the person chooses them again.
    private func chose(_ files: [Door.Upload]?) async {
        guard let files else {
            shell.addProblem = "Rufi couldn't read one of them, so it added none. Choose them again."
            return
        }
        guard !files.isEmpty else { return }
        if files.filter({ $0.type.hasPrefix("image/") }).count >= 2 {
            grouping = files
        } else {
            add(files, together: true)
        }
    }

    private func add(_ files: [Door.Upload], together: Bool) {
        grouping = []
        Task { await shell.attach(files, together: together, replacing: replacing) }
    }
}

/// What the person chose in Photos or Files, read into memory: all of it,
/// or nothing when one couldn't be read.
enum Chosen {
    /// The chosen photos as they are kept, named by their kind.
    static func photos(_ items: [PhotosPickerItem]) async -> [Door.Upload]? {
        var files: [Door.Upload] = []
        for (index, item) in items.enumerated() {
            guard let data = try? await item.loadTransferable(type: Data.self) else { return nil }
            let type = item.supportedContentTypes.first(where: { $0.conforms(to: .image) }) ?? .jpeg
            files.append(Door.Upload(name: "Photo \(index + 1).\(type.preferredFilenameExtension ?? "jpg")",
                                     type: type.preferredMIMEType ?? "image/jpeg", data: data))
        }
        return files
    }

    /// The chosen files, read while Files lets the app see them.
    static func files(_ urls: [URL]) -> [Door.Upload]? {
        var files: [Door.Upload] = []
        for url in urls {
            let seen = url.startAccessingSecurityScopedResource()
            defer { if seen { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { return nil }
            let type = UTType(filenameExtension: url.pathExtension) ?? .data
            files.append(Door.Upload(name: url.lastPathComponent,
                                     type: type.preferredMIMEType ?? "application/octet-stream", data: data))
        }
        return files
    }
}
