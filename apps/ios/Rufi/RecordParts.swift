import MarkdownUI
import SwiftUI

// The parts My Health's pages share: a row, the lab's flag, a large value,
// a medicine's 14 marks, and where a record came from.

/// The lab's own word, as printed, in a thin outline. No colour.
struct FlagWord: View {
    let flag: String?
    @Environment(Theme.self) private var theme

    var body: some View {
        if let flag, !flag.isEmpty {
            Text(flag)
                .font(.caption.weight(.medium))
                .foregroundStyle(theme.ink)
                .padding(.horizontal, 5).padding(.vertical, 1)
                .overlay { RoundedRectangle(cornerRadius: 5).strokeBorder(theme.markInk, lineWidth: 0.75) }
                .fixedSize()
        }
    }
}

/// A row on a page: its name and a quiet line on the left, one fact on the
/// right. At the largest text the fact goes under the name.
struct RecordLine<Fact: View>: View {
    let title: String
    var detail = ""
    @ViewBuilder let fact: Fact
    @Environment(Theme.self) private var theme
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 10))
        layout {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body.weight(.medium)).foregroundStyle(theme.ink)
                if !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(theme.muted) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            fact.font(.subheadline).foregroundStyle(theme.muted)
        }
        .padding(.vertical, 2)
    }
}

extension RecordLine where Fact == Text {
    init(title: String, detail: String = "", fact: String = "") {
        self.init(title: title, detail: detail) { Text(fact) }
    }
}

/// A section's title, with a quiet note on the right.
struct SectionTitle: View {
    let title: String
    let note: String
    @Environment(Theme.self) private var theme

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title)
            Spacer(minLength: 8)
            Text(note).font(.footnote).fontWeight(.regular).foregroundStyle(theme.muted)
        }
    }
}

/// A value and its unit, the unit quieter.
struct ValueText: View {
    let value: String
    let unit: String?
    var flag: String?
    @Environment(Theme.self) private var theme

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            FlagWord(flag: flag)
            Text("\(Text(value).fontWeight(.semibold).foregroundStyle(theme.ink)) \(Text(unit ?? "").font(.caption).foregroundStyle(theme.muted))")
                .monospacedDigit()
        }
    }
}

/// A page's latest value, large, with its date.
struct HeroValue: View {
    let value: String
    let unit: String?
    var flag: String?
    let under: String
    @Environment(Theme.self) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(value).font(.largeTitle.weight(.bold).monospacedDigit()).foregroundStyle(theme.ink)
                Text(unit ?? "").font(.subheadline).foregroundStyle(theme.muted)
                FlagWord(flag: flag)
            }
            Text(under).font(.subheadline).foregroundStyle(theme.muted)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: Doses

/// One day of a medicine: its shape says how it was logged.
struct DoseMark: View {
    let mark: DoseDay.Mark
    var size: CGFloat = 13
    @Environment(Theme.self) private var theme

    var body: some View {
        ZStack {
            switch mark {
            case .taken: Circle().fill(theme.markInk)
            case .skipped: Circle().strokeBorder(theme.ink, lineWidth: 2.25)
            case .corrected:
                Circle().strokeBorder(theme.ink, lineWidth: 1.75)
                Circle().fill(theme.ink).frame(width: size * 0.4, height: size * 0.4)
            case .notLogged: Circle().strokeBorder(theme.markInk, style: StrokeStyle(lineWidth: 1, dash: [2, 2]))
            case .none: Circle().fill(theme.mark).frame(width: size * 0.3, height: size * 0.3)
            }
        }
        .frame(width: size, height: size)
    }
}

/// A medicine's last 14 days as 14 marks. With `picked`, a day can be
/// chosen, and shows its weekday and date.
struct DoseStrip: View {
    let days: [DoseDay]
    var today: String?
    var picked: Binding<String?>?
    @Environment(Theme.self) private var theme

    var body: some View {
        VStack(spacing: 5) {
            HStack(spacing: 0) {
                ForEach(days) { day in
                    if let picked {
                        Button { picked.wrappedValue = day.day } label: { column(day, chosen: picked.wrappedValue == day.day) }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(Words.weekdayDate(day.day)), \(day.mark.name)")
                            .accessibilityAddTraits(picked.wrappedValue == day.day ? .isSelected : [])
                    } else {
                        DoseMark(mark: day.mark).frame(maxWidth: .infinity)
                    }
                }
            }
            if picked == nil, let first = days.first, let last = days.last {
                HStack {
                    Text(Words.monthDay(first.day))
                    Spacer(minLength: 4)
                    if let note = DoseDay.note(days) { Text(note).foregroundStyle(theme.ink) }
                    Spacer(minLength: 4)
                    Text(last.day == today ? "Today" : Words.monthDay(last.day))
                }
                .font(.caption2)
                .foregroundStyle(theme.muted)
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .accessibilityElement(children: picked == nil ? .ignore : .contain)
        .accessibilityLabel(picked == nil ? "Last 14 days. \(DoseDay.said(days))" : "Last 14 days")
    }

    private func column(_ day: DoseDay, chosen: Bool) -> some View {
        let words = Words.weekdayDay(day.day).split(separator: " ")
        return VStack(spacing: 4) {
            DoseMark(mark: day.mark, size: 15)
            Text(words.first?.prefix(1) ?? "")
            Text(words.last ?? "")
        }
        .font(.caption2.weight(chosen ? .bold : .regular).monospacedDigit())
        .foregroundStyle(chosen ? theme.ink : theme.muted)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(chosen ? theme.chosen : .clear, in: .rect(cornerRadius: 8))
        .contentShape(.rect)
    }
}

// MARK: Sources

nonisolated extension DocumentSummary {
    var isPhoto: Bool { files.first?.mediaType.hasPrefix("image/") == true }
    /// Its own pages, by their position in what was added.
    var pageCount: Int { place?.pages.count ?? files.reduce(0) { $0 + $1.pages } }
    /// What it is called: its title, else its file's name.
    var name: String { title ?? files.first?.name ?? "Document" }
}

extension Shell {
    func document(_ id: String?) -> DocumentSummary? { documents?.first { $0.id == id } }

    /// A document's page, by its address.
    func documentPath(_ id: String, page: Int?) -> String {
        "/people/\(pairing.person.id)/documents/\(id)" + (page.map { "?page=\($0)" } ?? "")
    }
}

nonisolated extension Words {
    /// A document's chip: "Amended thyroid report · p1". The page shows when
    /// it is cited, or is the only one.
    static func chip(_ document: DocumentSummary?, file: String?, page: Int?) -> String {
        let shown = page ?? (document?.pageCount == 1 ? document?.place?.pages.first ?? 1 : nil)
        return (document?.name ?? file ?? "Document") + (shown.map { " · p\($0)" } ?? "")
    }

    /// The words a source rests on, on one line: a table's cells with dots.
    static func quoted(_ source: RecordSource) -> String? {
        guard source.type != "visit", let words = source.quote ?? (source.type == "message" ? source.text : nil) else { return nil }
        return words.replacing(/\s*\|\s*/, with: " · ").replacing(/\s+/, with: " ")
            .trimmingCharacters(in: CharacterSet(charactersIn: " ·"))
    }

    /// Two days, in the fewest words: "7–13 Sep", "28 Sep – 4 Oct", "9 Sep".
    static func days(_ first: String, _ last: String) -> String {
        if first == last { return monthDay(first) }
        return first.prefix(7) == last.prefix(7) ? "\(Int(first.suffix(2)) ?? 0)–\(monthDay(last))" : "\(monthDay(first)) – \(monthDay(last))"
    }

    /// "2026-12-12" as "12 Dec".
    static func monthDay(_ day: String) -> String {
        weekdayDate(day).split(separator: " ").dropFirst().joined(separator: " ")
    }
}

/// A short chip that opens what a record came from.
struct SourceLabel: View {
    let symbol: String
    let text: String
    var opens = true
    @Environment(Theme.self) private var theme

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: symbol).imageScale(.small).foregroundStyle(opens ? theme.accentInk : theme.muted)
            Text(text).lineLimit(1)
        }
        .font(.caption.weight(.medium))
        .foregroundStyle(opens ? theme.accentInk : theme.muted)
        .padding(.horizontal, 9).padding(.vertical, 5)
        .background(opens ? theme.accentSoft : theme.band, in: .capsule)
    }
}

/// A document's page as a chip, opening it there.
struct DocumentChip: View {
    let shell: Shell
    let id: String
    var page: Int?
    var file: String?

    var body: some View {
        let document = shell.document(id)
        Button { Task { await shell.go(shell.documentPath(id, page: page)) } } label: {
            SourceLabel(symbol: document?.isPhoto == true ? "photo" : "doc.text",
                      text: Words.chip(document, file: file, page: page))
                .padding(.vertical, 8).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.vertical, -8)
        .accessibilityHint("Opens the document")
    }
}

/// One source: its chip, and the words it rests on, on one line. A tap on
/// the words shows them all.
struct SourceRow: View {
    let shell: Shell
    let source: RecordSource
    @State private var whole = false
    @Environment(Theme.self) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            SourceChip(shell: shell, source: source)
            if let quote = Words.quoted(source), !quote.isEmpty {
                Text("“\(quote)”").font(.footnote).foregroundStyle(theme.muted)
                    .lineLimit(whole ? nil : 1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(.rect)
                    .onTapGesture { withAnimation(.snappy) { whole.toggle() } }
                    .accessibilityAddTraits(.isButton)
            }
        }
        .padding(.vertical, 3)
    }
}

/// Where a record came from, as a chip that opens it while it is there.
struct SourceChip: View {
    let shell: Shell
    let source: RecordSource

    var body: some View {
        switch source.type {
        case "document" where source.deleted != true:
            DocumentChip(shell: shell, id: source.document ?? "", page: source.page, file: source.file)
        case "document":
            SourceLabel(symbol: "doc", text: "Document deleted (\(source.file ?? ""), page \(source.page ?? 0))", opens: false)
        case "visit" where source.removed != true:
            Button { Task { await shell.go("/people/\(shell.pairing.person.id)/visits/\(source.visit ?? "")") } } label: {
                SourceLabel(symbol: "stethoscope", text: source.label ?? "Visit")
                    .padding(.vertical, 8).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .padding(.vertical, -8)
        case "visit":
            SourceLabel(symbol: "stethoscope", text: "Visit removed (\(source.label ?? ""))", opens: false)
        default:
            SourceLabel(symbol: "bubble.left", text: source.at.map { "Chat, \(Words.printedDay($0))" } ?? "Chat", opens: false)
        }
    }
}

/// A button's words with its icon close to them: in a list, a `Label` puts
/// it in the rows' icon column.
struct CloseLabel: View {
    let title: String
    let symbol: String
    let wide: Bool

    init(_ title: String, _ symbol: String, wide: Bool = false) { (self.title, self.symbol, self.wide) = (title, symbol, wide) }

    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: symbol).imageScale(.small).accessibilityHidden(true)
            Text(title)
        }
        .frame(maxWidth: wide ? .infinity : nil, minHeight: wide ? 32 : nil)
    }
}

/// Words copied from a paper or a doctor, kept as Markdown: its headings and
/// tables, and each line on its own as it was written.
struct AsWritten: View {
    let text: String

    var body: some View {
        RufiMarkdown(text: text, links: false).markdownSoftBreakMode(.lineBreak)
    }
}
