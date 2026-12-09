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
            try await door.open("/people/ravi/chat")
        }
        await #expect(throws: Door.Problem.mismatch) {
            try await door.unpair()
        }
    }

    /// A batch's answer: had it, or why not, in the Mac's words; an iPhone
    /// unpaired on the Mac hears so, and a Rufi without batches says update.
    @Test func batchAnswersKeepTheirReason() async throws {
        func door(_ host: String) -> Door { Door(origin: URL(string: "https://\(host)")!, key: "a-key") }

        #expect(try await door("got.test").batch(Data("{}".utf8)) == .gotIt)
        await #expect(throws: Door.Problem.unpaired) {
            try await door("unpaired.test").batch(Data("{}".utf8))
        }
        await #expect(throws: Door.Problem.refused("Rufi on your Mac couldn't store this.")) {
            try await door("full.test").batch(Data("{}".utf8))
        }
        await #expect(throws: Door.Problem.refused("Rufi on your Mac refused a batch (no_batch_id).")) {
            try await door("refused.test").batch(Data("{}".utf8))
        }
        await #expect(throws: Door.Problem.mismatch) {
            try await door("old.test").batch(Data("{}".utf8))
        }
    }

    @Test func unpairUsesItsShortWait() async throws {
        try await Door(origin: URL(string: "https://unpair.test")!, key: "a-key").unpair()
    }

    @Test func signInDecodesStatesAndHandles404And409AndCancel() async throws {
        func door(_ host: String) -> Door { Door(origin: URL(string: "https://\(host)")!, key: "a-key") }

        let waiting = try await door("signin-waiting.test").startSignIn(provider: "codex")
        #expect(waiting == Door.SignInState(
            provider: "codex",
            state: "waiting",
            link: "https://auth.openai.com/codex/device",
            code: "FICT-1234",
            error: nil
        ))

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
        await #expect(throws: Door.Problem.unpaired) {
            try await door("signin-unpaired.test").signInState()
        }
    }
}

/// Answers each call as the door would refuse it; unpair succeeds with a body
/// the app can't read. Tests may register a per-host responder for stateful flows.
nonisolated final class StandInDoor: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var responders: [String: @Sendable (URLRequest) -> (Int, String)] = [:]

    static func register(host: String, responder: @escaping @Sendable (URLRequest) -> (Int, String)) {
        lock.withLock { responders[host] = responder }
    }

    static func unregister(host: String) {
        lock.withLock { responders[host] = nil }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let host = request.url?.host()
        let custom = host.flatMap { h in Self.lock.withLock { Self.responders[h] } }
        let (status, body): (Int, String) = if let custom {
            custom(request)
        } else {
            switch (request.httpMethod, request.url?.path(), host) {
            case ("POST", "/api/signin", "signin-waiting.test"):
                (200, #"{"provider":"codex","state":"waiting","link":"https://auth.openai.com/codex/device","code":"FICT-1234","error":null}"#)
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
            case (_, "/api/signin", "signin-unpaired.test"):
                (401, #"{"error":"This app isn't paired.","problem":"unpaired"}"#)
            case (_, "/api/batches", "got.test"): (200, #"{"answer":"got_it"}"#)
            case (_, "/api/batches", "unpaired.test"): (401, #"{"error":"This app isn't paired.","problem":"unpaired"}"#)
            case (_, "/api/batches", "full.test"):
                (503, #"{"error":"Rufi on your Mac couldn't store this.","problem":"couldnt_store","reason":"disk_full"}"#)
            case (_, "/api/batches", "refused.test"):
                (422, #"{"answer":"refused","problems":["no_batch_id"],"error":"Rufi on your Mac refused a batch (no_batch_id)."}"#)
            case (_, "/api/batches", _): (404, #"{"error":"Not found."}"#)
            case (_, "/api/pair", _): (410, #"{"error":"That code was used or is too old.","problem":"code_expired"}"#)
            case (_, "/api/me", _): (401, #"{"error":"This iPhone isn't paired.","problem":"unpaired"}"#)
            case (_, "/api/open", _): (403, #"{"error":"That page isn't Asha Fictional's."}"#)
            case (_, "/api/unpair", "unpair.test"):
                request.timeoutInterval == 5
                    ? (200, "{}")
                    : (400, #"{"error":"unexpected timeout: \#(request.timeoutInterval)"}"#)
            default: (200, "<html>not the door</html>")
            }
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
