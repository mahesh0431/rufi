import Foundation

// What the Documents page and a document's page read, as the routes under
// /api/people/<person>/documents answer them (@rufi/contracts/documents).
// Only the fields the iPhone shows; a literal set (a status, a kind)
// decodes as a String.

/// A person's documents, newest first.
nonisolated struct DocumentList: Decodable, Equatable, Sendable {
    let documents: [DocumentSummary]
}

/// One document on the Documents page.
nonisolated struct DocumentSummary: Decodable, Equatable, Identifiable, Sendable {
    /// One original file: a PDF, or one photo.
    struct File: Decodable, Equatable, Sendable {
        let id: String
        let name: String
        let mediaType: String
        let pages: Int
    }

    /// Its pages in what the person added, when it is part of it.
    struct Place: Decodable, Equatable, Sendable {
        let pages: [Int]
        let of: Int
    }

    /// The latest reading: pages saved of those it reads, and its drafts.
    struct Reading: Decodable, Equatable, Sendable {
        let saved: Int
        let of: Int
        let results: Int
        let toCheck: Int
        let hasPending: Bool
        let itemsSaved: Int
        let itemsSetAside: Int
        let canRetry: Bool
    }

    let id: String
    let deleted: Bool?
    let addedAt: String
    /// What it is called, and one line about it; none until it is read.
    let title: String?
    let summary: String?
    /// The papers that came in one file share it.
    let packet: String?
    let kind: String?
    let date: String?
    let lab: String?
    let place: Place?
    let notSorted: Bool
    /// not_read, reading or done.
    let status: String
    /// The document's status in words for the list: "Not saved · 2 results".
    let statusLabel: String
    /// Retry would read something: not read yet, or a reading that can.
    let canRetry: Bool
    /// The agent Rufi AI set to read it; none when none.
    let reader: String?
    let reading: Reading?
    let files: [File]

    private enum CodingKeys: String, CodingKey {
        case id, deleted, addedAt, title, summary, packet, kind, date, lab, place, notSorted, status, statusLabel, canRetry, reader, reading, files
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        deleted = try c.decodeIfPresent(Bool.self, forKey: .deleted)
        addedAt = try c.decode(String.self, forKey: .addedAt)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        summary = try c.decodeIfPresent(String.self, forKey: .summary)
        packet = try c.decodeIfPresent(String.self, forKey: .packet)
        kind = try c.decodeIfPresent(String.self, forKey: .kind)
        date = try c.decodeIfPresent(String.self, forKey: .date)
        lab = try c.decodeIfPresent(String.self, forKey: .lab)
        place = try c.decodeIfPresent(Place.self, forKey: .place)
        notSorted = try c.decode(Bool.self, forKey: .notSorted)
        status = try c.decode(String.self, forKey: .status)
        reader = try c.decodeIfPresent(String.self, forKey: .reader)
        reading = try c.decodeIfPresent(Reading.self, forKey: .reading)
        files = try c.decode([File].self, forKey: .files)
        // Older Macs before server-side status consolidation omit these two fields.
        if let label = try c.decodeIfPresent(String.self, forKey: .statusLabel) {
            statusLabel = label
        } else if status == "reading" {
            statusLabel = "Reading…"
        } else if status == "not_read" {
            statusLabel = "Not read yet"
        } else if let reading, reading.results > 0, reading.hasPending {
            statusLabel = "Not saved · \(reading.results) \(reading.results == 1 ? "result" : "results")"
        } else {
            statusLabel = "Read"
        }
        canRetry = try c.decodeIfPresent(Bool.self, forKey: .canRetry)
            ?? (status != "reading" && (status == "not_read" || reading?.canRetry == true))
    }
}

/// What an add did: the new documents, and the files already there.
nonisolated struct Added: Decodable, Equatable, Sendable {
    struct Already: Decodable, Equatable, Sendable {
        let name: String
        let documentId: String
    }

    let added: [String]
    let already: [Already]
}

/// A document's pages and draft items, for its page.
nonisolated struct DocumentItems: Decodable, Equatable, Sendable {
    struct Page: Decodable, Equatable, Sendable {
        let position: Int
        /// read, nothing_here, unreadable or not_looked_at; none while it waits.
        let state: String?
        let why: String?
    }

    /// A visit that cites one of its pages: Saved as.
    struct SavedAs: Decodable, Equatable, Sendable {
        let id: String
        let label: String
    }

    /// What was read from a paper that isn't a lab report: a medicine, a visit.
    struct Extract: Decodable, Equatable, Identifiable, Sendable {
        struct Fields: Decodable, Equatable, Sendable {
            let display_name: String?
            let name: String?
            let substance: String?
            let title: String?
            let doctor: String?
            let place: String?
            let reason: String?
            let strength: String?
            let amount: String?
            let directions: String?
            let reaction: String?
            let severity: String?
        }

        let id: String
        let kind: String
        let page: Int
        let status: String
        let fields: Fields
        let unsure: [String]
        let outOfDate: Bool

        private enum CodingKeys: String, CodingKey {
            case id, kind, page, status, fields, unsure, outOfDate
        }

        init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            kind = try c.decode(String.self, forKey: .kind)
            page = try c.decode(Int.self, forKey: .page)
            status = try c.decode(String.self, forKey: .status)
            fields = try c.decode(Fields.self, forKey: .fields)
            unsure = try c.decodeIfPresent([String].self, forKey: .unsure) ?? []
            outOfDate = try c.decodeIfPresent(Bool.self, forKey: .outOfDate) ?? false
        }
    }

    let pages: [Page]
    let items: [DraftItem]
    var extracts: [Extract]?
    let savedAs: [SavedAs]

    /// Replaces the matching draft item when `fixed` is at least as new.
    func applying(_ fixed: DraftItem) -> DocumentItems {
        let updated = items.map { item in
            guard item.id == fixed.id else { return item }
            return (fixed.version ?? 0) >= (item.version ?? 0) ? fixed : item
        }
        return DocumentItems(pages: pages, items: updated, extracts: extracts, savedAs: savedAs)
    }
}

/// What Rufi AI drafted from a page and the person hasn't saved yet: never
/// the record.
nonisolated struct DraftItem: Decodable, Equatable, Identifiable, Sendable {
    /// A lab result's fields, as printed.
    struct Fields: Decodable, Equatable, Sendable {
        let test_name: String
        let value_text: String
        let unit: String?
        let reference_range: String?
        let flag_text: String?
        let context_text: String?
    }

    let id: String
    /// Its fixes so far: a fix names the one it was made on.
    var version: Int?
    let page: Int
    /// pending, saved or dismissed.
    let status: String
    /// The fields now: as drafted, or the person's fix.
    let fields: Fields
    /// As drafted, never changed.
    let original: Fields
    /// Why it is worth a look.
    let unsure: [String]
    /// The words it came from; none for an older reader's.
    let quote: String?
    /// Where on its page, as parts of its width and height: x, y, width, height.
    var bbox: [Double]?
    /// Its page was read again since: it can't be saved.
    let outOfDate: Bool
}

/// A document's reading as View reading shows it: the reader's work.
nonisolated struct ReadingView: Decodable, Equatable, Sendable {
    struct Page: Decodable, Equatable, Sendable {
        let position: Int
        let state: String?
        let why: String?
        /// The reader's copy of the page, as printed.
        let copy: String?
    }

    let name: String
    /// not_read, reading, done or failed.
    let status: String
    let saved: Int
    let of: Int
    let runAt: String?
    let pages: [Page]
}

/// What deleting a document would do, for its preview; `version` names it.
nonisolated struct DeletePreview: Decodable, Equatable, Sendable {
    struct File: Decodable, Equatable, Sendable {
        let name: String
        let pages: Int
    }

    /// A saved record from it, not removed: it stays or goes, as chosen.
    struct Saved: Decodable, Equatable, Sendable {
        let kind: String
        let id: String
        /// "HbA1c 6.8 %".
        let label: String
        let date: String?
        let replaced: Bool
    }

    let name: String
    let files: [File]
    /// "pages 3–4 of 5", when it is part of what was added.
    let place: String?
    /// Other documents that use its files.
    let others: Int
    /// Readings that wait or run.
    let readings: Int
    /// Draft items not saved yet.
    let unsaved: Int
    let saved: [Saved]
    let version: String
}
