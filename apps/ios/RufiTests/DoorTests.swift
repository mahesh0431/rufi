import Foundation
import Testing
@testable import Rufi

/// The door's refusals reach the app as what they are: an expired code, an
/// unpaired iPhone, the door's own words. Only an answer the app can't read
/// says to update Rufi.
struct DoorTests {
    init() {
        Door.standIn = StandInDoor.self
    }

    @Test func refusalsKeepTheirReason() async {
        let link = PairingLink("https://door.test/pair#code=used-code")!
        let door = Door(origin: link.origin, key: "a-key")

        await #expect(throws: Door.Problem.codeExpired) {
            try await Door.pair(link, name: "Asha's iPhone")
        }
        await #expect(throws: Door.Problem.unpaired) {
            try await door.me()
        }
        await #expect(throws: Door.Problem.refused("That page isn't Asha Fictional's.")) {
            _ = try await door.brief(person: "ravi", id: "brief-r1")
        }
        await #expect(throws: Door.Problem.mismatch) {
            try await door.unpair()
        }
        let oldHost = "me-old-\(UUID().uuidString.lowercased()).test"
        StandInDoor.register(host: oldHost) { _ in
            (200, #"{"person":{"id":"asha","name":"Asha Fictional"},"mac":"Mac","api":1}"#)
        }
        defer { StandInDoor.unregister(host: oldHost) }
        await #expect(throws: Door.Problem.mismatch) {
            _ = try await Door(origin: URL(string: "https://\(oldHost)")!, key: "a-key").me()
        }
    }

    /// Gzip compresses and decompresses empty and JSON payloads with RFC 1952 headers.
    @Test func gzipRoundTripsEmptyAndJSONPayloads() throws {
        let emptyCompressed = try Gzip.compress(Data())
        #expect(emptyCompressed.prefix(2) == Data([0x1f, 0x8b]))
        #expect(try Gzip.decompress(emptyCompressed) == Data())

        let sample = Data(String(repeating: #"{"metric":"heart_rate","avg":72}"#, count: 64).utf8)
        let compressed = try Gzip.compress(sample)
        #expect(compressed.prefix(2) == Data([0x1f, 0x8b]))
        #expect(compressed.count < sample.count)
        #expect(try Gzip.decompress(compressed) == sample)
    }

    /// `Door.sync` sends gzipped JSON to `/api/device/sync` with Bearer auth,
    /// refuses redirects (`NoRedirects`), and preserves refusal reasons.
    @Test func syncSendsGzippedJSONRefusesRedirectsAndKeepsReasons() async throws {
        func door(_ host: String) -> Door { Door(origin: URL(string: "https://\(host)")!, key: "sync-key") }

        let okHost = "sync-ok-\(UUID().uuidString.lowercased()).test"
        let lock = NSLock()
        nonisolated(unsafe) var sawAuth: String?
        nonisolated(unsafe) var sawEncoding: String?
        nonisolated(unsafe) var sawContentType: String?
        nonisolated(unsafe) var sawBody: Data?
        StandInDoor.register(host: okHost) { request in
            let raw = StandInDoor.body(of: request)
            lock.withLock {
                sawAuth = request.value(forHTTPHeaderField: "Authorization")
                sawEncoding = request.value(forHTTPHeaderField: "Content-Encoding")
                sawContentType = request.value(forHTTPHeaderField: "Content-Type")
                sawBody = raw
            }
            return (200, #"{"ok":true,"syncedAt":"2026-12-09T18:05:00.000Z","counts":{"summaries":10,"readings":2,"workouts":1,"deleted":0},"guarded":[]}"#)
        }
        defer { StandInDoor.unregister(host: okHost) }

        let input = Data(#"{"syncId":"s-1","policyVersion":1}"#.utf8)
        let answer = try await door(okHost).sync(input)
        #expect(answer == Door.SyncAnswer(
            ok: true,
            syncedAt: "2026-12-09T18:05:00.000Z",
            counts: .init(summaries: 10, readings: 2, workouts: 1, deleted: 0),
            guarded: []
        ))
        #expect(lock.withLock { sawAuth } == "Bearer sync-key")
        #expect(lock.withLock { sawEncoding } == "gzip")
        #expect(lock.withLock { sawContentType } == "application/json")
        let wire = try #require(lock.withLock { sawBody })
        #expect(wire.prefix(2) == Data([0x1f, 0x8b]))
        #expect(try Gzip.decompress(wire) == input)

        // Redirects are never followed (key never leaves the door).
        await #expect(throws: Door.Problem.refused("Rufi on your Mac refused (302).")) {
            try await door("sync-redirect.test").sync(input)
        }
        await #expect(throws: Door.Problem.unpaired) {
            try await door("sync-unpaired.test").sync(input)
        }
        await #expect(throws: Door.Problem.refused("Rufi on your Mac couldn't store this.")) {
            try await door("sync-full.test").sync(input)
        }
        await #expect(throws: Door.Problem.refused("Rufi on your Mac refused this sync payload.")) {
            try await door("sync-refused.test").sync(input)
        }
        await #expect(throws: Door.Problem.mismatch) {
            try await door("sync-old.test").sync(input)
        }
    }

    @Test func unpairUsesItsShortWait() async throws {
        try await Door(origin: URL(string: "https://unpair.test")!, key: "a-key").unpair()
    }

    @Test func signInDecodesStatesAndHandles404And409AndCancel() async throws {
        func door(_ host: String) -> Door { Door(origin: URL(string: "https://\(host)")!, key: "a-key") }

        let startHost = "signin-start-\(UUID().uuidString.lowercased()).test"
        let lock = NSLock()
        nonisolated(unsafe) var sawAuth: String?
        nonisolated(unsafe) var sawBody: [String: String]?
        StandInDoor.register(host: startHost) { request in
            let body = StandInDoor.body(of: request).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) }
            lock.withLock {
                sawAuth = request.value(forHTTPHeaderField: "Authorization")
                sawBody = body
            }
            return (200, #"{"provider":"codex","state":"waiting","link":"https://auth.openai.com/codex/device","code":"FICT-1234","error":null}"#)
        }
        defer { StandInDoor.unregister(host: startHost) }

        let waiting = try await door(startHost).startSignIn(provider: "codex")
        #expect(waiting == Door.SignInState(
            provider: "codex",
            state: "waiting",
            link: "https://auth.openai.com/codex/device",
            code: "FICT-1234",
            error: nil
        ))
        #expect(lock.withLock { sawAuth } == "Bearer a-key")
        #expect(lock.withLock { sawBody } == ["provider": "codex"])

        let done = try await door("signin-done.test").signInState()
        #expect(done == Door.SignInState(provider: "codex", state: "done", link: nil, code: nil, error: nil))

        let failed = try await door("signin-failed.test").signInState()
        #expect(failed.state == "failed")
        #expect(failed.error == "Turn on device code sign-in in ChatGPT Settings › Security, then try again.")

        let cancelled = try await door("signin-cancel.test").cancelSignIn()
        #expect(cancelled == Door.SignInState(provider: nil, state: "idle", link: nil, code: nil, error: nil))

        await #expect(throws: Door.Problem.refused("Update Rufi on your Mac.")) {
            try await door("signin-old.test").startSignIn(provider: "codex")
        }
        await #expect(throws: Door.Problem.refused("Already signed in.")) {
            try await door("signin-already.test").startSignIn(provider: "codex")
        }
        await #expect(throws: Door.Problem.refused("Can't check ChatGPT sign-in right now. Try again.")) {
            try await door("signin-503-json.test").startSignIn(provider: "codex")
        }
        await #expect(throws: Door.Problem.unreachable) {
            try await door("signin-503-proxy.test").startSignIn(provider: "codex")
        }
        await #expect(throws: Door.Problem.unpaired) {
            try await door("signin-unpaired.test").signInState()
        }
    }

    @Test func briefAndSettingsUseBearerAuthAndDecode() async throws {
        let host = "brief-settings-\(UUID().uuidString.lowercased()).test"
        let lock = NSLock()
        nonisolated(unsafe) var sawPaths: [(String, String?)] = []
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Fixtures/brief.json")
        let briefJSON = try String(contentsOf: fixture, encoding: .utf8)
        StandInDoor.register(host: host) { request in
            let path = request.url?.path() ?? ""
            lock.withLock { sawPaths.append((path, request.value(forHTTPHeaderField: "Authorization"))) }
            if path == "/api/settings" {
                return (200, #"{"colour":"plum","activity":"working","whileReplying":"steer","replyFlow":"paragraphs"}"#)
            }
            if path == "/api/people/asha/briefs/brief-a1" {
                return (200, briefJSON)
            }
            return (404, #"{"error":"Not found."}"#)
        }
        defer { StandInDoor.unregister(host: host) }

        let door = Door(origin: URL(string: "https://\(host)")!, key: "secret-key")
        let settings = try await door.settings()
        #expect(settings == Door.Settings(colour: "plum", activity: "working", whileReplying: "steer", replyFlow: "paragraphs"))
        let brief = try await door.brief(person: "asha", id: "brief-a1")
        #expect(brief.id == "brief-a1")
        #expect(brief.changedSince)
        let seen = lock.withLock { sawPaths }
        #expect(seen.count == 2)
        #expect(seen.allSatisfy { $0.1 == "Bearer secret-key" })
    }

    @Test func sendMessageIncludesMobileDevice() async throws {
        let host = "send-device-\(UUID().uuidString.lowercased()).test"
        let lock = NSLock()
        nonisolated(unsafe) var sawBody: [String: Any]?
        StandInDoor.register(host: host) { request in
            let parsed = StandInDoor.body(of: request).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            lock.withLock { sawBody = parsed }
            return (202, #"{"id":"019a0000-0000-7000-8000-000000000001","draft":{"text":"","refs":[]}}"#)
        }
        defer { StandInDoor.unregister(host: host) }

        let door = Door(origin: URL(string: "https://\(host)")!, key: "a-key")
        let pending = PendingMessage(id: "019a0000-0000-7000-8000-000000000001", text: "How is my sleep?", refs: [], kind: "steer")
        try await door.send(pending, for: "asha")

        let payload = try #require(lock.withLock { sawBody })
        #expect(payload["device"] as? String == "mobile")
        #expect(payload["draft"] as? String == "keep")
        #expect(payload["text"] as? String == "How is my sleep?")
    }

    @Test @MainActor func decodeStreamLinesRunsOffMainPreservesOrderUTF8AndCancelsCleanly() async throws {
        // 1. Ordered NDJSON with multi-byte UTF-8 (emoji, accents, CJK), CRLF, empty & malformed lines.
        let payloadLines = [
            #"{"type":"caught_up","revision":10}"#,
            "",
            "not-valid-json",
            #"{"type":"delta","revision":11,"entryId":"e1","text":"Asha 🩺 café","updatedAt":"2026-12-12T10:00:00Z"}"#,
            #"{"type":"delta","revision":12,"entryId":"e1","text":" 脈拍 72\r\n","updatedAt":"2026-12-12T10:00:01Z","status":"done"}"#,
            #"{"type":"ping"}"#,
            #"{"type":"queue"}"#,
        ]
        let rawBytes = Array((payloadLines.joined(separator: "\n") + "\r\n").utf8)
        let lock = NSLock()
        nonisolated(unsafe) var sawMainThread = false
        nonisolated(unsafe) var readCount = 0

        let observedBytes = ObservedBytes(bytes: rawBytes) { isMain in
            lock.withLock {
                readCount += 1
                if isMain { sawMainThread = true }
            }
        }

        var decoded: [StreamLine] = []
        for try await line in Door.decodeStreamLines(from: observedBytes) {
            decoded.append(line)
        }

        #expect(lock.withLock { readCount } == rawBytes.count)
        #expect(lock.withLock { sawMainThread } == false)
        #expect(decoded == [
            .caughtUp(revision: 10),
            .delta(revision: 11, entryId: "e1", text: "Asha 🩺 café", updatedAt: "2026-12-12T10:00:00Z", status: nil),
            .delta(revision: 12, entryId: "e1", text: " 脈拍 72\r\n", updatedAt: "2026-12-12T10:00:01Z", status: "done"),
            .ping,
            .queue,
        ])

        // 2. Cancelling the consumer while suspended awaiting the next line
        //    propagates structured cancellation straight into the upstream byte stream.
        let (neverEndingBytes, byteContinuation) = AsyncStream<UInt8>.makeStream()
        let (gotPingStream, gotPingContinuation) = AsyncStream<Void>.makeStream()
        let (cancelledStream, cancelledContinuation) = AsyncStream<Void>.makeStream()
        byteContinuation.onTermination = { _ in
            cancelledContinuation.yield(())
            cancelledContinuation.finish()
        }
        for byte in Array((#"{"type":"ping"}"# + "\n").utf8) {
            byteContinuation.yield(byte)
        }

        let decodedStream = Door.decodeStreamLines(from: neverEndingBytes)
        let consumer = Task {
            for try await line in decodedStream {
                if line == .ping {
                    gotPingContinuation.yield(())
                    gotPingContinuation.finish()
                }
            }
        }
        for await _ in gotPingStream { break }
        // Yield briefly so the consumer suspends awaiting the next line, then cancel it.
        await Task.yield()
        consumer.cancel()

        let readerCancelled = await withTaskGroup(of: Bool.self) { group in
            group.addTask {
                for await _ in cancelledStream { return true }
                return false
            }
            group.addTask {
                try? await Task.sleep(for: .seconds(2))
                return false
            }
            let first = await group.next() ?? false
            group.cancelAll()
            return first
        }
        _ = await consumer.result
        #expect(readerCancelled)
    }
}

/// Feeds raw UTF-8 bytes without `@MainActor` isolation so tests can assert
/// that `Door.decodeStreamLines` actually reads and decodes off the main thread.
nonisolated private struct ObservedBytes: AsyncSequence, Sendable {
    typealias Element = UInt8

    let bytes: [UInt8]
    let onRead: @Sendable (Bool) -> Void

    private static func isOnMainThread() -> Bool { Thread.isMainThread }

    struct AsyncIterator: AsyncIteratorProtocol {
        let bytes: [UInt8]
        var index = 0
        let onRead: @Sendable (Bool) -> Void

        mutating func next() async -> UInt8? {
            guard index < bytes.count else { return nil }
            onRead(ObservedBytes.isOnMainThread())
            let byte = bytes[index]
            index += 1
            return byte
        }
    }

    func makeAsyncIterator() -> AsyncIterator {
        AsyncIterator(bytes: bytes, onRead: onRead)
    }
}

/// Answers each call as the door would refuse it; unpair succeeds with a body
/// the app can't read. Tests may register a per-host responder for stateful flows.
nonisolated final class StandInDoor: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var responders: [String: @Sendable (URLRequest, @escaping @Sendable (Int, String) -> Void) -> Void] = [:]

    nonisolated(unsafe) private static var tags: [String: String] = [:]

    static func register(host: String, etag: String? = nil, responder: @escaping @Sendable (URLRequest) -> (Int, String)) {
        lock.withLock {
            tags[host] = etag
            responders[host] = { request, reply in
                let (status, body) = responder(request)
                reply(status, body)
            }
        }
    }

    static func registerAsync(
        host: String,
        responder: @escaping @Sendable (URLRequest, @escaping @Sendable (Int, String) -> Void) -> Void
    ) {
        lock.withLock { responders[host] = responder }
    }

    static func unregister(host: String) {
        lock.withLock { responders[host] = nil; tags[host] = nil }
    }

    static func body(of request: URLRequest) -> Data? {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count > 0 { data.append(buffer, count: count) } else { break }
        }
        return data
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let host = request.url?.host()
        let custom = host.flatMap { h in Self.lock.withLock { Self.responders[h] } }
        let tag = host.flatMap { h in Self.lock.withLock { Self.tags[h] } }
        let finish: @Sendable (Int, String) -> Void = { status, body in
            var headers = ["Content-Type": "application/json"]
            headers["ETag"] = tag
            let response = HTTPURLResponse(url: self.request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                           headerFields: headers)!
            self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            self.client?.urlProtocol(self, didLoad: Data(body.utf8))
            self.client?.urlProtocolDidFinishLoading(self)
        }
        if let custom {
            custom(request, finish)
            return
        }
        if request.url?.path() == "/api/device/sync", host == "sync-redirect.test" {
            let redirect = HTTPURLResponse(
                url: self.request.url!,
                statusCode: 302,
                httpVersion: "HTTP/1.1",
                headerFields: ["Location": "https://evil.test/steal"]
            )!
            self.client?.urlProtocol(
                self,
                wasRedirectedTo: URLRequest(url: URL(string: "https://evil.test/steal")!),
                redirectResponse: redirect
            )
            self.client?.urlProtocol(self, didReceive: redirect, cacheStoragePolicy: .notAllowed)
            self.client?.urlProtocolDidFinishLoading(self)
            return
        }
        let (status, body): (Int, String) = switch (request.httpMethod, request.url?.path(), host) {
        case ("GET", "/api/signin", "signin-done.test"):
            (200, #"{"provider":"codex","state":"done","link":null,"code":null,"error":null}"#)
        case ("GET", "/api/signin", "signin-failed.test"):
            (200, #"{"provider":"codex","state":"failed","link":null,"code":null,"error":"Turn on device code sign-in in ChatGPT Settings › Security, then try again."}"#)
        case ("POST", "/api/signin/cancel", "signin-cancel.test"):
            (200, #"{"provider":null,"state":"idle","link":null,"code":null,"error":null}"#)
        case (_, "/api/signin", "signin-old.test"):
            (404, #"{"error":"Not found."}"#)
        case ("POST", "/api/signin", "signin-already.test"):
            (409, #"{"error":"Already signed in."}"#)
        case ("POST", "/api/signin", "signin-503-json.test"):
            (503, #"{"error":"Can't check ChatGPT sign-in right now. Try again."}"#)
        case ("POST", "/api/signin", "signin-503-proxy.test"):
            (503, "")
        case (_, "/api/signin", "signin-unpaired.test"):
            (401, #"{"error":"This app isn't paired.","problem":"unpaired"}"#)
        case (_, "/api/device/sync", "sync-unpaired.test"):
            (401, #"{"error":"This app isn't paired.","problem":"unpaired"}"#)
        case (_, "/api/device/sync", "sync-full.test"):
            (503, #"{"error":"Rufi on your Mac couldn't store this.","problem":"couldnt_store","reason":"disk_full"}"#)
        case (_, "/api/device/sync", "sync-refused.test"):
            (422, #"{"problem":"invalid_sync","reason":"invalid_schema","error":"Rufi on your Mac refused this sync payload."}"#)
        case (_, "/api/device/sync", _): (404, #"{"error":"Not found."}"#)
        case (_, "/api/pair", _): (410, #"{"error":"That code was used or is too old.","problem":"code_expired"}"#)
        case (_, "/api/me", _): (401, #"{"error":"This iPhone isn't paired.","problem":"unpaired"}"#)
        case (_, "/api/people/ravi/briefs/brief-r1", _): (403, #"{"error":"That page isn't Asha Fictional's."}"#)
        case (_, "/api/unpair", "unpair.test"):
            request.timeoutInterval == 5
                ? (200, "{}")
                : (400, #"{"error":"unexpected timeout: \#(request.timeoutInterval)"}"#)
        default: (200, "<html>not the door</html>")
        }
        finish(status, body)
    }

    override func stopLoading() {}
}
