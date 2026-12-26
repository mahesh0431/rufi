import Foundation

// The Mac's words for Documents and a document's page, ported from
// documents.tsx, document-page.tsx, reading.tsx and delete-document.tsx.

extension Words {
    nonisolated static let kinds = ["lab_report": "Lab report", "prescription": "Prescription", "letter": "Letter", "discharge_summary": "Discharge summary", "imaging": "Imaging", "referral": "Referral", "bill": "Bill", "other": "Other"]
    /// The Kind filter: its choices, in order.
    static let kindFilters = [("lab_report", "Lab reports"), ("prescription", "Prescriptions"), ("letter", "Letters"),
                              ("discharge_summary", "Discharge summaries"), ("imaging", "Imaging"), ("referral", "Referrals"), ("bill", "Bills"), ("other", "Other")]

    /// An instant's day on this iPhone: "4 Oct 2026".
    static func printedDay(_ iso: String, calendar: Calendar = .current) -> String {
        guard let at = instant(iso) else { return iso }
        let parts = calendar.dateComponents([.year, .month, .day], from: at)
        return "\(parts.day ?? 0) \(months[(parts.month ?? 1) - 1]) \(parts.year ?? 0)"
    }

    /// Positions, consecutive ones joined: [1, 2, 3, 5] → "1–3, 5".
    nonisolated static func ranges(_ positions: [Int]) -> String {
        var runs: [(Int, Int)] = []
        for position in positions.sorted() {
            if let last = runs.last, position == last.1 + 1 { runs[runs.count - 1].1 = position } else { runs.append((position, position)) }
        }
        return runs.map { $0 == $1 ? String($0) : "\($0)–\($1)" }.joined(separator: ", ")
    }

    /// What is left to do with a document: "1 to check · Paperboat Lab".
    static func waits(_ document: DocumentSummary) -> String {
        let what: String = if document.unreadable { document.summary ?? "Couldn't be read" }
            else if let check = document.reading?.toCheck, check > 0 { "\(check) to check" }
            else { document.statusLabel }
        return [what, document.unreadable ? nil : document.lab].compactMap(\.self).joined(separator: " · ")
    }

    /// What was found in a paper that isn't a lab report: its name, how it is
    /// written there, its status, and any uncertainty or stale-copy warnings.
    nonisolated static func found(_ extract: DocumentItems.Extract) -> (title: String, detail: String, status: String, warnings: [String]) {
        let fields = extract.fields
        let title = fields.display_name ?? fields.name ?? fields.substance ?? fields.title ?? fields.reason ?? fields.doctor
        let detail = [fields.strength, fields.amount, fields.directions, fields.reaction, fields.severity,
                      fields.reason == title ? nil : fields.reason, fields.doctor == title ? nil : fields.doctor, fields.place]
            .compactMap(\.self).joined(separator: " · ")
        let status = extract.outOfDate ? "Out of date"
            : extract.status == "saved" ? "Saved"
            : extract.status == "dismissed" ? "Set aside"
            : "Not saved"
        var warnings: [String] = []
        if extract.outOfDate { warnings.append("This page was read again") }
        warnings.append(contentsOf: extract.unsure.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
        return (title ?? noun(kind: extract.kind), detail, status, warnings)
    }

    /// Once nothing waits: whether anything was saved; none while something waits.
    static func settled(_ items: DocumentItems) -> String? {
        let states = items.items.map(\.status)
        if states.isEmpty || states.contains("pending") { return nil }
        return states.contains("saved") ? "These results were saved to your health record."
            : "Nothing from this document was saved to your health record."
    }

    /// A delete's buttons: with saved records from it, whether they stay
    /// (`keep`) or go (`remove`); without, one Delete.
    struct DeleteChoice: Equatable {
        let title: String
        let symbol: String
        let saved: String?
    }

    static func deleteChoices(_ preview: DeletePreview) -> [DeleteChoice] {
        preview.saved.isEmpty ? [DeleteChoice(title: "Delete", symbol: "trash", saved: nil)] : [
            DeleteChoice(title: "Delete file", symbol: "xmark.bin", saved: "keep"),
            DeleteChoice(title: "Delete file and results", symbol: "trash", saved: "remove"),
        ]
    }

    /// The fields a fix changed, as drafted: "Drafted: value 13.2".
    static func drafted(_ item: DraftItem) -> String? {
        let fields: [(String, (DraftItem.Fields) -> String?)] = [
            ("test", \.test_name), ("value", \.value_text), ("unit", \.unit), ("range", \.reference_range),
            ("flag", \.flag_text), ("context", \.context_text),
        ]
        let fixed = fields.filter { $0.1(item.fields) != $0.1(item.original) }
        guard !fixed.isEmpty else { return nil }
        let words = fixed.map { "\($0.0) \($0.1(item.original) ?? "(empty)")" }.joined(separator: " · ")
        return "\(item.quote == nil ? "The reader read" : "Drafted"): \(words)"
    }

    /// View reading's status: "reading · read 1 of 2", "read", "failed · read 1 of 2".
    static func status(of reading: ReadingView, document: DocumentSummary?) -> String {
        if document?.status == "reading", document?.reader != nil { return "reading" }
        return switch reading.status {
        case "reading": "reading · read \(reading.saved) of \(reading.of)"
        case "failed": "failed · read \(reading.saved) of \(reading.of)"
        case "done": "read"
        default: "not read yet"
        }
    }

    /// A page's line in View reading: "read", "nothing here".
    static func summary(_ page: ReadingView.Page) -> String {
        outcome(page.state)
    }

    /// A page in View reading: "read", "nothing here".
    static func outcome(_ state: String?) -> String {
        switch state {
        case "read": "read"
        case "nothing_here": "nothing here"
        case "unreadable": "couldn't be read"
        case "not_looked_at": "not looked at"
        default: "not read yet"
        }
    }

    /// A document's files in its delete preview: "1 PDF, 2 pages", "2 photos".
    static func files(in preview: DeletePreview) -> String {
        let pages = preview.files.reduce(0) { $0 + $1.pages }
        let pdfs = preview.files.filter { $0.name.lowercased().hasSuffix(".pdf") }.count
        let photos = preview.files.count - pdfs
        return ((pdfs > 0 ? [plural(pdfs, "PDF", "PDFs")] : []) + (photos > 0 ? [plural(photos, "photo", "photos")] : [])
            + (pdfs > 0 ? [plural(pages, "page", "pages")] : [])).joined(separator: ", ")
    }

    /// The other documents that keep its file: "1 other document uses it".
    static func othersUse(_ others: Int) -> String {
        others == 1 ? "1 other document uses it" : "\(others) other documents use it"
    }

    /// The saved records a delete asks about: "5 records in your health record come from it:".
    static func savedFrom(_ saved: [DeletePreview.Saved]) -> String {
        let noun = saved.allSatisfy { $0.kind == "result" } ? "result" : "record"
        return saved.count == 1 ? "1 \(noun) in your health record comes from it:"
            : "\(saved.count) \(noun)s in your health record come from it:"
    }
}
