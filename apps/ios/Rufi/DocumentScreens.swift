import SwiftUI

// Documents and a document's page, drawn here (NativePage). As on the Mac,
// what a page asks of Rufi goes through the chat: adding puts the files'
// chips in the box, and Retry, Ask Rufi and Save put their chip there too
// (Shell.ask); the chat then opens on them.

/// Papers added together, in page order; most are one paper alone.
nonisolated struct Packet: Equatable, Identifiable, Sendable {
    let id: String
    let parts: [DocumentSummary]

    /// Its newest paper's date, else when it was added.
    var date: String { parts.map { $0.date ?? String($0.addedAt.prefix(10)) }.max() ?? "" }
    /// Something in it is left for the person.
    var waits: Bool { parts.contains(where: \.waits) }
    /// "Paperboat Lab packet".
    var name: String { parts.lazy.compactMap(\.lab).first.map { "\($0) packet" } ?? "One file" }

    /// The list's sections: To check, then by year, newest first.
    static func sections(_ documents: [DocumentSummary]) -> [(title: String, packets: [Packet])] {
        // In the order they came, for those of one date.
        var ids: [String] = []
        var groups: [String: [DocumentSummary]] = [:]
        for document in documents {
            let id = document.packet ?? document.id
            if groups[id] == nil { ids.append(id) }
            groups[id, default: []].append(document)
        }
        var packets = ids.map { id in
            Packet(id: id, parts: (groups[id] ?? []).sorted { ($0.place?.pages.first ?? 0) < ($1.place?.pages.first ?? 0) })
        }
        packets.sort { $0.date > $1.date }
        let waiting = packets.filter(\.waits)
        let years = Dictionary(grouping: packets.filter { !$0.waits }) { String($0.date.prefix(4)) }
        let sections = years.keys.sorted(by: >).map { (title: $0, packets: years[$0] ?? []) }
        return waiting.isEmpty ? sections : [(title: "To check", packets: waiting)] + sections
    }
}

nonisolated extension DocumentSummary {
    /// Not read yet, couldn't be read, or read and not saved or set aside.
    var waits: Bool { status != "done" || canRetry || notSorted || (reading?.results ?? 0) > 0 }
    /// It was read, and a page of it couldn't be.
    var unreadable: Bool { status == "done" && canRetry }
}

/// Documents: what is left to check, then by year; the Kind filter and Add.
struct DocumentsView: View {
    let shell: Shell
    /// The Kind filter: none for all kinds.
    @State private var kind: String?
    @State private var adding: AddFrom?
    @State private var reading: DocumentSummary?

    var body: some View {
        SavedList(shell: shell, page: .documents) {
            (list: DocumentList, _: Date) in
            if list.documents.isEmpty {
                List {}.overlay {
                    ContentUnavailableView {
                        Label("No documents yet", systemImage: "doc.text")
                    } description: {
                        Text("Add a lab report or another document as a PDF, or as photos (JPEG, PNG or HEIC). Rufi keeps each original exactly as it came.")
                    } actions: {
                        add.buttonStyle(.bordered)
                    }
                }
            } else {
                let shown = list.documents.filter { kind == nil || $0.kind == kind }
                List {
                    if shown.isEmpty {
                        let name = Words.kindFilters.first { $0.0 == kind }?.1 ?? ""
                        Text("No \(name.lowercased()) yet.").foregroundStyle(.secondary).listRowBackground(shell.theme.surface)
                    }
                    ForEach(Packet.sections(shown), id: \.title) { section in
                        self.section(section.title, section.packets)
                    }
                }
            }
        }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                filter
                add
            }
        }
        .addingDocuments(shell: shell, from: $adding)
        .sheet(item: $reading) { ReadingSheet(shell: shell, document: $0) }
    }

    /// Papers alone share a card; those of one file have their own.
    @ViewBuilder private func section(_ title: String, _ packets: [Packet]) -> some View {
        let runs = packets.reduce(into: [[Packet]]()) { runs, packet in
            if packet.parts.count == 1, let last = runs.last, last[0].parts.count == 1 { runs[runs.count - 1].append(packet) }
            else { runs.append([packet]) }
        }
        ForEach(runs, id: \.[0].id) { run in
            Section {
                ForEach(run) { packet in
                    if packet.parts.count > 1 {
                        HStack(alignment: .firstTextBaseline) {
                            Text(packet.name).font(.headline).foregroundStyle(shell.theme.ink)
                            Spacer(minLength: 8)
                            Text("\(packet.parts.count) parts").font(.subheadline).foregroundStyle(shell.theme.muted)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    ForEach(packet.parts) { document in
                        DocumentLine(shell: shell, document: document, part: packet.parts.count > 1) { reading = document }
                    }
                }
            } header: {
                if run[0].id == packets.first?.id { Text(title) }
            }
            .listRowBackground(shell.theme.surface)
        }
    }

    private var filter: some View {
        Menu {
            Picker("Kind", selection: $kind) {
                Text("All kinds").tag(String?.none)
                ForEach(Words.kindFilters, id: \.0) { Text($0.1).tag(Optional($0.0)) }
            }
        } label: {
            Label("Kind", systemImage: kind == nil ? "line.3.horizontal.decrease.circle"
                : "line.3.horizontal.decrease.circle.fill")
        }
    }

    /// Add: as the chat box's `+`, while the box can take files.
    private var add: some View {
        Menu {
            AddFrom.choices { adding = $0 }
        } label: {
            Label("Add", systemImage: "plus")
        }
        .menuOrder(.fixed)
        .disabled(!shell.canAddDocuments)
    }
}

/// A paper on the list: what it is called, what is in it or left to do, and
/// its date. Retry, View reading and Ask Rufi are in its menu.
private struct DocumentLine: View {
    let shell: Shell
    let document: DocumentSummary
    /// One of the papers of a file.
    let part: Bool
    let viewReading: () -> Void

    var body: some View {
        let place = part ? document.place.map { "\($0.pages.count == 1 ? "Page" : "Pages") \(Words.ranges($0.pages))" } : nil
        Opens { Task { await shell.go(shell.documentPath(document.id, page: nil)) } } label: {
            HStack(spacing: 12) {
                RowIcon(symbol: document.isPhoto ? "photo" : "doc.text").accessibilityHidden(true)
                RecordLine(title: document.name,
                           detail: [place, document.waits ? Words.waits(document) : document.summary ?? document.lab]
                               .compactMap(\.self).joined(separator: " · "),
                           fact: part ? "" : Words.monthDay(document.date ?? String(document.addedAt.prefix(10))))
            }
        }
        .contextMenu {
            if document.canRetry, !(document.unreadable && document.isPhoto) {
                Button("Retry", systemImage: "arrow.clockwise") { Task { await retry(shell, document) } }
            }
            if document.reading != nil { Button("View reading", systemImage: "text.viewfinder", action: viewReading) }
            if document.status != "reading" {
                Button("Ask Rufi", systemImage: "message") {
                    Task { await shell.ask([Chip(type: "document", id: document.id, label: document.name)]) }
                }
            }
        }
    }
}

/// Retry: the document's chip, to read again, in the chat's box; nothing is
/// read until the person sends.
private func retry(_ shell: Shell, _ document: DocumentSummary) async {
    await shell.ask([Chip(type: "document", id: document.id, readAgain: true, label: "")])
}

// MARK: - A document's page

/// What its page reads: what was read from it, and for any paper but a lab
/// report's results, the reader's copy of its words.
nonisolated struct DocumentRead: Sendable, Decodable {
    let items: DocumentItems
    let reading: ReadingView?

    func applying(_ fixed: DraftItem) -> DocumentRead {
        DocumentRead(items: items.applying(fixed), reading: reading)
    }
}

/// One confirmation of a drafted result, bound to the exact revision and
/// fields the person confirmed so a newer version never inherits it.
nonisolated struct DraftConfirmation: Equatable, Sendable {
    let version: Int?
    let value: String
    let fields: DraftItem.Fields

    init(_ item: DraftItem) {
        version = item.version
        value = item.fields.value_text
        fields = item.fields
    }

    func matches(_ item: DraftItem) -> Bool {
        item.savable && version == item.version && value == item.fields.value_text && fields == item.fields
    }
}

/// A document's page: the original, what was read from it and what is left
/// to check; Delete and the rest are in its menu.
struct DocumentView: View {
    let shell: Shell
    let screen: Screen
    let id: String
    /// The page a record cites, by its position.
    let cited: Int?

    private var summary: DocumentSummary? { shell.document(id) }

    var body: some View {
        Reading(shell: shell, path: "documents/\(id)/items", revision: shell.documentRevision,
                again: { _ in summary?.status == "reading" },
                load: { shell async throws(Door.Problem) -> DocumentRead in
                    let items: DocumentItems = try await shell.read("documents/\(id)/items")
                    let words = shell.document(id)?.kind != "lab_report" || items.items.isEmpty
                    let reading: ReadingView? = words ? try await shell.read("documents/\(id)/reading") : nil
                    return DocumentRead(items: items, reading: reading)
                }) { (read: DocumentRead, _: Date, update: @escaping (DocumentRead) -> Void) in
            if let document = summary {
                DocumentPage(shell: shell, screen: screen, document: document, items: read.items, reading: read.reading,
                             reconcile: { fixed in
                                 update(read.applying(fixed))
                                 shell.reconcile(document: id, fixed: fixed)
                             },
                             shown: document.opening(on: cited))
            } else if shell.documents == nil {
                Waiting(shell: shell, problem: shell.pageProblems[.documents])
            } else {
                List {}.overlay {
                    Text("There is no such document. It may have been deleted.").foregroundStyle(.secondary).padding()
                }
            }
        }
    }
}

private struct DocumentPage: View {
    let shell: Shell
    let screen: Screen
    let document: DocumentSummary
    let items: DocumentItems
    let reading: ReadingView?
    let reconcile: (DraftItem) -> Void
    /// The page shown, by its position: a result tapped shows its own.
    @State var shown: Int?
    /// The results the person confirmed, bound to the exact revision and fields seen.
    @State private var sure: [String: DraftConfirmation] = [:]
    /// The ones changed here, until the page is read again.
    @State private var fixed: [String: DraftItem] = [:]
    @State private var changing: DraftItem?
    @State private var viewing = false
    @State private var deleting = false
    @State private var retaking: AddFrom?

    private var theme: Theme { shell.theme }
    private func confirmed(_ item: DraftItem) -> Bool { sure[item.id]?.matches(item) == true }

    var body: some View {
        let results = items.items.map { item in fixed[item.id].map { ($0.version ?? 0) > (item.version ?? 0) ? $0 : item } ?? item }
        let checks = results.filter { $0.toCheck && !confirmed($0) }
        ScrollViewReader { scroll in
            List {
                if checks.isEmpty { original }
                heading
                unread
                if !checks.isEmpty {
                    ForEach(checks) { item in
                        Section {
                            CheckCard(shell: shell, document: document.id, item: item) {
                                sure[item.id] = DraftConfirmation(item)
                            } change: { changing = item }
                        }
                        .listRowBackground(theme.surface)
                    }
                }
                let clear = results.filter { item in !checks.contains { $0.id == item.id } }
                if !clear.isEmpty {
                    Section {
                        ForEach(clear) { item in
                            ResultLine(item: item, sure: confirmed(item))
                                .contentShape(.rect)
                                .onTapGesture {
                                    shown = item.page
                                    withAnimation { scroll.scrollTo("page", anchor: .top) }
                                }
                                .contextMenu { choices(item) }
                        }
                    } header: {
                        Text(Words.plural(clear.count, "result", "results"))
                    }
                    .listRowBackground(theme.surface)
                }
                save(results, waiting: checks.count)
                found
                words
                if !checks.isEmpty { original }
            }
        }
        .onChange(of: items.items) { _, latest in
            let byID = Dictionary(uniqueKeysWithValues: latest.map { ($0.id, $0) })
            sure = sure.filter { id, confirmation in byID[id].map(confirmation.matches) == true }
            fixed = fixed.filter { id, item in
                guard let current = byID[id] else { return false }
                return (item.version ?? 0) > (current.version ?? 0)
            }
        }
        .onChange(of: document.name, initial: true) { _, name in shell.titled(screen, name) }
        .toolbar { ToolbarItem(placement: .topBarTrailing) { menu } }
        .sheet(isPresented: $viewing) { ReadingSheet(shell: shell, document: document) }
        .sheet(isPresented: $deleting) { DeleteSheet(shell: shell, document: document) }
        .sheet(item: $changing) { item in
            ChangeSheet(shell: shell, document: document.id, item: item) { updated in
                sure[updated.id] = nil
                fixed[updated.id] = updated
                reconcile(updated)
            }
        }
        .addingDocuments(shell: shell, from: $retaking,
                         replacing: Chip(type: "document", id: document.id, label: document.name))
    }

    /// Its pages as they came, one at a time.
    @ViewBuilder private var original: some View {
        if !document.positions.isEmpty {
            Section {
                PagePager(shell: shell, document: document, shown: $shown)
                    .frame(height: 340)
                    .contentShape(.rect)
                    .onTapGesture(perform: view)
                    .accessibilityAction(named: "View original", view)
                    .id("page")
            }
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        }
    }

    private var heading: some View {
        Section {
            Text([document.lab, document.date.map(Words.printed) ?? "Added \(Words.printedDay(document.addedAt))"]
                .compactMap(\.self).joined(separator: " · "))
                .font(.subheadline).foregroundStyle(theme.muted)
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
    }

    /// Pages Rufi has no words from: why, and the one thing to do about it.
    @ViewBuilder private var unread: some View {
        let missed = items.pages.filter { $0.state == "unreadable" || $0.state == "not_looked_at" }
        if document.status == "reading" {
            Section { Label("Reading…", systemImage: "text.viewfinder") }.listRowBackground(theme.surface)
        } else if document.canRetry || document.status == "not_read" {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(document.status == "not_read" ? "Not read yet" : "Couldn't be read").font(.headline).foregroundStyle(theme.ink)
                        ForEach(missed, id: \.position) { page in
                            if let why = page.why {
                                Text(items.pages.count > 1 ? "Page \(page.position): \(why)" : why).font(.subheadline).foregroundStyle(theme.muted)
                            }
                        }
                    }
                    if document.unreadable, document.isPhoto {
                        Menu { AddFrom.choices { retaking = $0 } } label: {
                            CloseLabel("Retake", "camera", wide: true).foregroundStyle(theme.onAccent)
                        }
                        .menuOrder(.fixed)
                        .buttonStyle(.borderedProminent)
                        .disabled(!shell.canAddDocuments)
                    } else if document.canRetry {
                        Button { Task { await retry(shell, document) } } label: {
                            CloseLabel("Retry", "arrow.clockwise", wide: true)
                        }
                        .buttonStyle(.bordered)
                    }
                }
                .padding(.vertical, 6)
            }
            .listRowBackground(theme.surface)
        }
    }

    /// What the reader found in a paper that isn't a lab report, and the
    /// visit it was saved as.
    @ViewBuilder private var found: some View {
        let extracts = (items.extracts ?? []).filter { $0.status != "dismissed" }
        if !extracts.isEmpty || !items.savedAs.isEmpty {
            Section("Found in it") {
                ForEach(extracts) { extract in
                    let words = Words.found(extract)
                    HStack(alignment: words.warnings.isEmpty ? .center : .top, spacing: 12) {
                        RowIcon(symbol: Place(rawValue: extract.kind)?.symbol ?? "text.document").accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 3) {
                            RecordLine(title: words.title, detail: words.detail, fact: words.status)
                            ForEach(words.warnings, id: \.self) { warning in
                                Text(warning).font(.footnote).foregroundStyle(theme.muted)
                            }
                        }
                    }
                    .opacity(extract.outOfDate ? 0.6 : 1)
                    .contentShape(.rect)
                    .onTapGesture { shown = extract.page }
                }
                ForEach(items.savedAs, id: \.id) { visit in
                    Opens { Task { await shell.go(shell.path("visits/\(visit.id)")) } } label: {
                        HStack(spacing: 12) {
                            RowIcon(symbol: "stethoscope").accessibilityHidden(true)
                            RecordLine(title: visit.label, detail: "Visit")
                        }
                    }
                }
            }
            .listRowBackground(theme.surface)
        }
    }

    /// The words on the pages Rufi could read, as the reader copied them.
    @ViewBuilder private var words: some View {
        let read = Set(items.pages.filter { $0.state == "read" }.map(\.position))
        let copies = (reading?.pages ?? []).filter { read.contains($0.position) && $0.copy?.isEmpty == false }
        if !copies.isEmpty {
            Section("What it says") {
                ForEach(copies, id: \.position) { page in
                    VStack(alignment: .leading, spacing: 6) {
                        if copies.count > 1 {
                            Text("Page \(page.position)").font(.footnote).foregroundStyle(theme.muted)
                        }
                        AsWritten(text: page.copy ?? "")
                    }
                    .padding(.vertical, 4)
                }
            }
            .listRowBackground(theme.surface)
        }
    }

    /// Save, in the chat: once each result to check has its answer.
    @ViewBuilder private func save(_ results: [DraftItem], waiting: Int) -> some View {
        let pending = results.filter(\.savable)
        if !pending.isEmpty {
            Section {
                Button {
                    let said = pending.filter { confirmed($0) }.map { "I checked \($0.fields.test_name), it says \($0.fields.value_text)." }
                    let text = ([pending.count == 1 ? "Save this result." : "Save these \(pending.count) results."] + said).joined(separator: " ")
                    Task { await shell.ask([Chip(type: "document", id: document.id, label: document.name)], text: text) }
                } label: {
                    CloseLabel("Save \(Words.plural(pending.count, "result", "results"))", "message", wide: true).fontWeight(.medium)
                }
                .disabled(waiting > 0)
            }
            .listRowBackground(theme.surface)
        }
    }

    @ViewBuilder private func choices(_ item: DraftItem) -> some View {
        if item.savable { Button("Change", systemImage: "pencil") { changing = item } }
        if item.status == "pending" {
            Button("Ask Rufi", systemImage: "message") {
                let label = [item.fields.test_name, item.fields.value_text, item.fields.unit ?? ""].filter { !$0.isEmpty }.joined(separator: " ")
                Task { await shell.ask([Chip(type: "draft_item", id: item.id, label: label)]) }
            }
        }
    }

    private var menu: some View {
        Menu {
            Section(document.files.map(\.name).joined(separator: ", ")) {
                Button("View original", systemImage: "doc", action: view)
                if document.reading != nil { Button("View reading", systemImage: "text.viewfinder") { viewing = true } }
            }
            if document.status != "reading" {
                Button("Ask Rufi", systemImage: "message") {
                    Task { await shell.ask([Chip(type: "document", id: document.id, label: document.name)]) }
                }
            }
            Button("Delete", systemImage: "trash", role: .destructive) { deleting = true }
        } label: {
            Label("More", systemImage: "ellipsis")
        }
        .menuOrder(.fixed)
    }

    private func view() {
        Task { await shell.show(document.id, document.files.map { (id: $0.id, name: $0.name) }) }
    }
}

extension DraftItem {
    /// It waits to be saved, and can be.
    nonisolated var savable: Bool { status == "pending" && !outOfDate }
    /// The reader wasn't sure of its value, and the value hasn't been changed since.
    nonisolated var toCheck: Bool { savable && !unsure.isEmpty && fields.value_text == original.value_text }

    /// Its value as the reader copied it, with the part it wasn't sure of:
    /// "9[8?]" is ("9", "8?", ""). None when it marked no part.
    nonisolated var unclear: (before: String, part: String, after: String)? {
        for cell in (quote ?? "").split(separator: "|") {
            guard let match = cell.wholeMatch(of: /\s*([^\[\]]*)\[([^\[\]]+)\?\]([^\[\]]*?)\s*/),
                  "\(match.1)\(match.2)\(match.3)" == fields.value_text else { continue }
            return (String(match.1), "\(match.2)?", String(match.3))
        }
        return nil
    }
}

/// A result the reader wasn't sure of: its row on the page, enlarged, the
/// value with the unclear part marked, why, and It's 98 or Change.
private struct CheckCard: View {
    let shell: Shell
    let document: String
    let item: DraftItem
    let agree: () -> Void
    let change: () -> Void

    var body: some View {
        let theme = shell.theme
        let fields = item.fields
        VStack(alignment: .leading, spacing: 10) {
            if let box = item.bbox, box.count == 4 { Closer(shell: shell, document: document, item: item, box: box) }
            HStack(alignment: .firstTextBaseline) {
                Text(fields.test_name).font(.headline).foregroundStyle(theme.ink)
                Spacer(minLength: 8)
                if let range = fields.reference_range { Text("Lab range \(range)").font(.footnote).foregroundStyle(theme.muted) }
            }
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                HStack(spacing: 1) {
                    if let unclear = item.unclear {
                        Text(unclear.before)
                        Text(unclear.part).foregroundStyle(theme.accentInk).padding(.horizontal, 4)
                            .background(theme.accentSoft, in: .rect(cornerRadius: 7))
                            .overlay { RoundedRectangle(cornerRadius: 7).strokeBorder(theme.accent, lineWidth: 1.5) }
                        Text(unclear.after)
                    } else {
                        Text(fields.value_text)
                    }
                }
                .font(.largeTitle.weight(.bold).monospacedDigit()).foregroundStyle(theme.ink)
                Text(fields.unit ?? "").font(.subheadline).foregroundStyle(theme.muted)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([fields.value_text, fields.unit].compactMap(\.self).joined(separator: " "))
            ForEach(item.unsure, id: \.self) { Text($0).font(.subheadline).foregroundStyle(theme.muted) }
            HStack(spacing: 10) {
                Button(action: agree) {
                    CloseLabel("It's \(fields.value_text)", "checkmark", wide: true).foregroundStyle(theme.onAccent)
                }
                .buttonStyle(.borderedProminent)
                Button(action: change) {
                    CloseLabel("Change", "pencil", wide: true)
                }
                .buttonStyle(.bordered)
            }
            .fontWeight(.medium)
            .lineLimit(1)
        }
        .padding(.vertical, 6)
    }
}

/// A result's row on its page, enlarged to the width there is.
private struct Closer: View {
    let shell: Shell
    let document: String
    let item: DraftItem
    let box: [Double]
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                Color.clear.frame(height: 56)
            }
        }
        .frame(maxWidth: .infinity)
        .background(shell.theme.band)
        .clipShape(.rect(cornerRadius: 10))
        .accessibilityLabel("\(item.fields.test_name) on the page, enlarged")
        .task(id: shell.fresh) {
            guard image == nil, let data = try? await shell.keptPage(of: document, at: item.page) else { return }
            image = Self.cropped(data, to: box)
        }
    }

    /// The part of a page in `box`, with a little above and below it.
    private static func cropped(_ data: Data, to box: [Double]) -> UIImage? {
        guard let page = UIImage(data: data)?.cgImage else { return nil }
        let (wide, tall) = (Double(page.width), Double(page.height))
        let room = box[3] * 0.25
        let part = CGRect(x: box[0] * wide, y: (box[1] - room) * tall, width: box[2] * wide, height: (box[3] + 2 * room) * tall)
        return page.cropping(to: part.intersection(CGRect(x: 0, y: 0, width: wide, height: tall))).map { UIImage(cgImage: $0) }
    }
}

/// A result read clearly, or answered: its name, range and value as printed.
private struct ResultLine: View {
    let item: DraftItem
    let sure: Bool

    var body: some View {
        let fields = item.fields
        let state: String? = item.outOfDate ? "This page was read again"
            : item.status == "dismissed" ? "Set aside" : sure ? "Checked by you" : Words.drafted(item)
        RecordLine(title: fields.test_name,
                   detail: [fields.context_text, fields.reference_range.map { "Lab range \($0)" }, state]
                       .compactMap(\.self).joined(separator: " · ")) {
            ValueText(value: fields.value_text, unit: fields.unit, flag: fields.flag_text)
        }
        .opacity(item.status == "dismissed" || item.outOfDate ? 0.6 : 1)
    }
}

/// Change: the value as the person reads it on the paper. The draft keeps
/// what it said before.
private struct ChangeSheet: View {
    let shell: Shell
    let document: String
    let item: DraftItem
    let changed: (DraftItem) -> Void
    @State private var value = ""
    @State private var saving = false
    @State private var problem: String?
    @FocusState private var typing: Bool
    @Environment(\.dismiss) private var dismiss

    private nonisolated struct Fix: Encodable, Sendable {
        let version: Int
        let fields: [String: String]
    }

    var body: some View {
        let words = value.trimmingCharacters(in: .whitespacesAndNewlines)
        NavigationStack {
            Form {
                Section {
                    LabeledContent {
                        Text(item.fields.unit ?? "")
                    } label: {
                        TextField(item.fields.test_name, text: $value)
                            .font(.title2.weight(.semibold).monospacedDigit())
                            .focused($typing)
                            .autocorrectionDisabled()
                            .submitLabel(.done)
                            .onSubmit { if !words.isEmpty { save(words) } }
                    }
                } footer: {
                    if let problem { Text(problem) }
                }
                .listRowBackground(shell.theme.surface)
            }
            .navigationTitle(item.fields.test_name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { save(words) }.disabled(words.isEmpty || saving)
                }
            }
            .themed(shell.theme)
        }
        .presentationDetents([.height(220), .medium])
        .onAppear {
            value = item.fields.value_text
            typing = true
        }
    }

    private func save(_ words: String) {
        saving = true
        Task {
            defer { saving = false }
            do throws(Door.Problem) {
                let fixed: DraftItem = try await shell.post("documents/\(document)/items/\(item.id)/fix",
                                                            body: Fix(version: item.version ?? 1, fields: ["value_text": words]))
                changed(fixed)
                dismiss()
            } catch {
                problem = error.shown ?? "Can't reach Rufi"
            }
        }
    }
}

/// View reading: the reader's work on each page, as it read it.
struct ReadingSheet: View {
    let shell: Shell
    let document: DocumentSummary
    @Environment(\.dismiss) private var dismiss

    nonisolated struct Read: Decodable, Sendable {
        let reading: ReadingView
        let items: DocumentItems
    }

    var body: some View {
        let id = document.id
        let current = shell.documents?.first { $0.id == id } ?? document
        NavigationStack {
            // Read again every 3 seconds while a reader is at work on it, or
            // an older one's reading goes on.
            Reading(shell: shell, path: "documents/\(id)/reading", revision: shell.documentRevision,
                    again: { $0.reading.status == "reading" || current.status == "reading" },
                    load: { shell async throws(Door.Problem) -> Read in
                        let reading: ReadingView = try await shell.read("documents/\(id)/reading")
                        let items: DocumentItems = try await shell.read("documents/\(id)/items")
                        return Read(reading: reading, items: items)
                    }) { (read: Read, _: Date, _: @escaping (Read) -> Void) in
                pages(read.reading, read.items, current)
            }
            .navigationTitle(document.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
            .listStyle(.insetGrouped)
            .themed(shell.theme)
        }
    }

    private func pages(_ reading: ReadingView, _ items: DocumentItems, _ document: DocumentSummary) -> some View {
        let surface = shell.theme.surface
        // A photo that couldn't be read needs a new one, on its page.
        let photo = document.unreadable && document.isPhoto
        let canRetry = !photo && document.status != "reading" && (reading.status == "failed" || (reading.status == "done"
            && reading.pages.contains { $0.state == "unreadable" || $0.state == "not_looked_at" }))
        return List {
            Section {
                Text(Words.status(of: reading, document: document)).fontWeight(.semibold)
                Text(Words.settled(items) ?? "What the reader read, not saved: these become part of your health record only when you save them in the chat.")
                    .font(.footnote).foregroundStyle(.secondary)
                if canRetry { Button("Retry", systemImage: "arrow.clockwise") { again(document) } }
            }
            .listRowBackground(surface)
            ForEach(reading.pages, id: \.position) { page in
                Section {
                    if let copy = page.copy, !copy.isEmpty {
                        Text(copy).font(.footnote.monospaced()).textSelection(.enabled)
                    }
                    if let why = page.why { Text(why) }
                } header: {
                    HStack {
                        Text("Page \(page.position) · \(Words.summary(page))")
                        if !photo, document.status != "reading", page.state == "unreadable" || page.state == "not_looked_at" {
                            Spacer()
                            Button("Retry", systemImage: "arrow.clockwise") { again(document) }.textCase(nil)
                        }
                    }
                }
                .listRowBackground(surface)
            }
        }
    }

    /// Retry: closes, and the chip goes in the chat's box.
    private func again(_ document: DocumentSummary) {
        dismiss()
        Task { await retry(shell, document) }
    }
}

/// Delete: what it would do, then the delete made on that preview. With
/// saved records from it, the person chooses whether they stay or go.
struct DeleteSheet: View {
    let shell: Shell
    let document: DocumentSummary
    @Environment(\.dismiss) private var dismiss
    @State private var preview: DeletePreview?
    @State private var changed = false
    @State private var problem: String?
    /// The delete running: the choice it was made with.
    @State private var deleting: Words.DeleteChoice?

    var body: some View {
        NavigationStack {
            List {
                if changed {
                    Section { Text("Something changed since you opened this. Nothing was deleted. Here is how it is now.") }
                }
                if let preview {
                    what(preview)
                    Section {
                        ForEach(Words.deleteChoices(preview), id: \.title) { choice in
                            Button(deleting == choice ? "Deleting…" : choice.title, systemImage: choice.symbol, role: .destructive) {
                                Task { await delete(choice, on: preview) }
                            }
                            .foregroundStyle(.red)
                            .disabled(deleting != nil)
                        }
                    }
                } else if problem == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
                if let problem { Section { Text(problem).foregroundStyle(.secondary) } }
            }
            .listRowBackground(shell.theme.surface)
            .navigationTitle("Delete \(document.name)?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }
                }
            }
            .listStyle(.insetGrouped)
            .themed(shell.theme)
        }
        .task { await read() }
    }

    /// What goes and what stays, as the Mac's preview says it.
    @ViewBuilder
    private func what(_ preview: DeletePreview) -> some View {
        let part = preview.others > 0 ? preview.place : nil
        if preview.saved.isEmpty {
            Section("Goes from Rufi") {
                Text(part.map { "Its part of the file: \($0)" } ?? "The file: \(Words.files(in: preview))")
                if preview.unsaved > 0 {
                    Text("What the reader read: \(Words.plural(preview.unsaved, "unsaved item", "unsaved items"))")
                }
                if preview.readings > 0 { Text("The reading under way stops") }
            }
            Section("Stays") {
                if preview.others > 0 { Text("The file: \(Words.othersUse(preview.others))") }
                Text("Your health record and its history")
                Text("The chat. Where it points at this document, it says \"document deleted\".")
            }
        } else {
            Section {
                ForEach(preview.saved, id: \.id) { saved in
                    LabeledContent {
                        Text(saved.date ?? "")
                    } label: {
                        Text(saved.label) + Text(saved.replaced ? " · replaced" : "").foregroundStyle(.secondary)
                    }
                }
            } header: {
                Text(Words.savedFrom(preview.saved)).textCase(nil)
            } footer: {
                if preview.saved.contains(where: { $0.kind == "visit" }) {
                    Text("Medicines or follow-ups saved from a visit here aren't listed; Rufi AI goes through them with you.")
                }
            }
            Section {
                if let part {
                    Text("Its part of the file: \(part)")
                    Text("The file stays: \(Words.othersUse(preview.others))")
                }
                Text("**Delete file**: the results stay in your health record. Where they came from says \"document deleted\".")
                Text("**Delete file and results**: the chat opens, and the AI goes through the results with you. It removes each one only when you say yes.")
            }
        }
        Section {
            Text("Rufi can't reach copies outside it. Its backups keep this document until they age out, in about 5 weeks. Backups from before an update keep it until you remove them. Exports you saved, Time Machine, and what the AI already read keep theirs.")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func read() async {
        do throws(Door.Problem) {
            preview = try await shell.read("documents/\(document.id)/delete")
        } catch {
            problem = error.shown
        }
    }

    private func delete(_ choice: Words.DeleteChoice, on shown: DeletePreview) async {
        deleting = choice
        defer { deleting = nil }
        var body = ["version": shown.version]
        if let saved = choice.saved { body["saved"] = saved }
        do throws(Door.Problem) {
            let _: Deleted = try await shell.post("documents/\(document.id)/delete", body: body)
        } catch {
            // A preview that changed meanwhile refuses the delete: it shows as it is now.
            if case .refused = error, let now: DeletePreview = try? await shell.read("documents/\(document.id)/delete"),
               now.version != shown.version {
                preview = now
                changed = true
                problem = nil
            } else {
                problem = error.shown
            }
            return
        }
        shell.changed(.documents)
        dismiss()
        // The results to remove: the AI goes through them in the chat.
        await shell.choose(choice.saved == "remove" ? .chat : .documents)
    }

    private struct Deleted: Decodable {
        let deleted: Bool
    }
}
