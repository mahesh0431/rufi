import SwiftUI

/// A page a reply cites, open over the chat. Each tap is its own, so the
/// same citation opens on its page again.
struct CitedSource: Identifiable, Equatable {
    let id = UUID()
    let document: String
    /// The page cited, by its position in the document; none: the document.
    let page: Int?
}

nonisolated extension DocumentSummary {
    /// Its pages' positions, in order.
    var positions: [Int] { place?.pages ?? (pageCount > 0 ? Array(1...pageCount) : []) }

    /// Where it opens for a page cited: that page, or its first when none is
    /// cited or it has no such page.
    func opening(on page: Int?) -> Int? {
        positions.first { $0 == page } ?? positions.first
    }
}

/// A document's page over the chat: the conversation, where it was read to
/// and the words not sent stay as they were.
struct SourceSheet: View {
    let shell: Shell
    let source: CitedSource
    @State private var shown: Int?
    @State private var detent = PresentationDetent.fraction(0.73)
    @Environment(\.dismiss) private var dismiss
    private var theme: Theme { shell.theme }

    var body: some View {
        let document = shell.document(source.document)
        VStack(spacing: 0) {
            header(document)
            if let document, document.deleted != true, !document.positions.isEmpty {
                PagePager(shell: shell, document: document, shown: $shown, zooms: true)
                    .padding(.horizontal, 12)
                Button("Open document", systemImage: "doc.text") {
                    let path = shell.documentPath(document.id, page: shown)
                    dismiss()
                    Task { await shell.go(path) }
                }
                .font(.subheadline.weight(.medium))
                .frame(minHeight: 44)
            } else if document?.deleted == true || (document == nil && shell.documents != nil && !shell.away) {
                ContentUnavailableView("Document deleted", systemImage: "doc")
            } else if shell.away {
                ContentUnavailableView("Can't reach Rufi", systemImage: "wifi.slash")
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(theme.page)
        .presentationDetents([.fraction(0.73), .large], selection: $detent)
        .presentationDragIndicator(.visible)
        .onChange(of: document?.positions, initial: true) {
            if shown == nil { shown = document?.opening(on: source.page) }
        }
        .task { if document == nil { await shell.refreshPages([.documents]) } }
    }

    private func header(_ document: DocumentSummary?) -> some View {
        HStack(alignment: .center, spacing: 8) {
            round("Close", "xmark") { dismiss() }
            VStack(spacing: 2) {
                Text(document?.name ?? "Document").font(.headline).foregroundStyle(theme.ink)
                if let document {
                    Text(under(document)).font(.caption).foregroundStyle(theme.muted)
                }
            }
            .multilineTextAlignment(.center)
            .lineLimit(2)
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            let large = detent == .large
            round(large ? "Smaller" : "Larger", large ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right") {
                detent = large ? .fraction(0.73) : .large
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 18)
        .padding(.bottom, 10)
    }

    private func under(_ document: DocumentSummary) -> String {
        let at = shown.flatMap(document.positions.firstIndex).map { "page \($0 + 1) of \(document.positions.count)" }
        return [document.lab, document.date.map(Words.printed), at].compactMap(\.self).joined(separator: " · ")
    }

    private func round(_ name: String, _ symbol: String, _ action: @escaping () -> Void) -> some View {
        Button(name, systemImage: symbol, action: action)
            .labelStyle(.iconOnly)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(theme.ink)
            .frame(width: 44, height: 44)
            .background(theme.band, in: .circle)
            .buttonStyle(.plain)
    }
}

/// A document's pages, one at a time, swiped between: "1 of 2".
struct PagePager: View {
    let shell: Shell
    let document: DocumentSummary
    /// The page shown, by its position.
    @Binding var shown: Int?
    var zooms = false

    var body: some View {
        let pages = document.positions
        TabView(selection: Binding { shown ?? pages.first ?? 1 } set: { shown = $0 }) {
            ForEach(Array(pages.enumerated()), id: \.element) { index, position in
                PageImage(shell: shell, document: document.id, position: position,
                          label: "Page \(index + 1) of \(pages.count)", zooms: zooms)
                    .tag(position)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .overlay(alignment: .bottomTrailing) {
            if pages.count > 1, let at = pages.firstIndex(of: shown ?? pages[0]) {
                Text("\(at + 1) of \(pages.count)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.white)
                    .padding(.horizontal, 9).padding(.vertical, 4)
                    .background(.black.opacity(0.62), in: .capsule)
                    .padding(10)
                    .accessibilityHidden(true)
            }
        }
    }
}

/// A page as Rufi AI saw it, read with the key and kept in memory while
/// Rufi is open.
struct PageImage: View {
    let shell: Shell
    let document: String
    let position: Int
    let label: String
    var zooms = false
    @State private var image: UIImage?
    @State private var problem: String?

    var body: some View {
        Group {
            if let image {
                if zooms {
                    ZoomingImage(image: image, label: label)
                } else {
                    Image(uiImage: image).resizable().scaledToFit()
                        .clipShape(.rect(cornerRadius: 12))
                        .accessibilityLabel(label)
                }
            } else if let problem = problem ?? (shell.away ? "Can't reach Rufi" : nil) {
                Text(problem).font(.subheadline).foregroundStyle(shell.theme.muted).padding()
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: "\(document):\(position):\(shell.fresh)") {
            guard image == nil else { return }
            problem = nil
            do throws(Door.Problem) {
                image = UIImage(data: try await shell.keptPage(of: document, at: position))
                if image == nil { problem = "Can't show this page." }
            } catch {
                problem = error.shown
            }
        }
    }
}

extension Shell {
    /// A document's page as an image, kept in memory once read.
    func keptPage(of document: String, at position: Int) async throws(Door.Problem) -> Data {
        let key = "page:\(document):\(position)"
        if let data = kept[key] as? Data { return data }
        let data = try await page(of: document, at: position)
        kept[key] = data
        return data
    }
}

/// An image that fits its place, and grows under two fingers or a double tap.
private struct ZoomingImage: UIViewRepresentable {
    let image: UIImage
    let label: String

    func makeUIView(context: Context) -> ZoomView { ZoomView(image) }
    func updateUIView(_ view: ZoomView, context: Context) { view.picture.accessibilityLabel = label }

    final class ZoomView: UIScrollView, UIScrollViewDelegate {
        let picture: UIImageView

        init(_ image: UIImage) {
            picture = UIImageView(image: image)
            super.init(frame: .zero)
            picture.contentMode = .scaleAspectFit
            picture.isAccessibilityElement = true
            addSubview(picture)
            delegate = self
            maximumZoomScale = 4
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            let twice = UITapGestureRecognizer(target: self, action: #selector(toggle(_:)))
            twice.numberOfTapsRequired = 2
            addGestureRecognizer(twice)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("Not from a file") }

        override func layoutSubviews() {
            super.layoutSubviews()
            if zoomScale == 1, picture.bounds.size != bounds.size {
                picture.frame = bounds
                contentSize = bounds.size
            }
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

        @objc private func toggle(_ tap: UITapGestureRecognizer) {
            if zoomScale > 1 {
                setZoomScale(1, animated: !UIAccessibility.isReduceMotionEnabled)
            } else {
                let at = tap.location(in: picture)
                let size = CGSize(width: bounds.width / 2.5, height: bounds.height / 2.5)
                zoom(to: CGRect(x: at.x - size.width / 2, y: at.y - size.height / 2, width: size.width, height: size.height),
                     animated: !UIAccessibility.isReduceMotionEnabled)
            }
        }
    }
}
