import Foundation
import Combine
import CryptoKit
import Security

struct PairDetails: Codable {
    let version: Int
    let address: String
    let hostname: String
    let port: Int
    let pin: String
    let code: String

    var valid: Bool {
        let parts = address.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4, parts.allSatisfy({ !$0.isEmpty && ($0.count == 1 || $0.first != "0") && $0.allSatisfy(\.isNumber) && Int($0).map { $0 >= 0 && $0 <= 255 } == true }),
              let a = Int(parts[0]), let b = Int(parts[1]),
              a == 10 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168),
              (1...65535).contains(port), version == 1,
              pin.count == 64, code.count == 64,
              (pin + code).allSatisfy({ "0123456789abcdef".contains($0) }) else { return false }
        return hostname.isEmpty || (hostname.lowercased().hasSuffix(".local") && hostname.count <= 253 && hostname.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == ".") })
    }
}

private struct Credentials: Codable {
    let address: String
    let hostname: String
    let port: Int
    let pin: String
    let key: String
}

private final class PinnedSession: NSObject, URLSessionDelegate, URLSessionTaskDelegate {
    let pin: String
    init(pin: String) { self.pin = pin }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let certificate = chain.first else {
            completionHandler(.cancelAuthenticationChallenge, nil); return
        }
        let digest = SHA256.hash(data: SecCertificateCopyData(certificate) as Data).map { String(format: "%02x", $0) }.joined()
        guard digest == pin else { completionHandler(.cancelAuthenticationChallenge, nil); return }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

@MainActor
final class PhoneSync: ObservableObject {
    @Published private(set) var paired = false
    @Published private(set) var status = "Not connected"
    private var credentials: Credentials?
    private var working = false
    private var activeSession: URLSession?
    private var generation = UUID()
    @Published private(set) var lastReceipt: Date?
    private let service = "Pacefold.phone-sync"
    private var queueURL: URL? {
        guard let credentials else { return nil }
        let identity = credentials.pin
        return try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true).appendingPathComponent("Pacefold/sync-queue-\(identity).json")
    }
    private var receiptURL: URL? { queueURL?.deletingPathExtension().appendingPathExtension("receipt") }
    private func loadReceipt() {
        guard let url = receiptURL, let data = try? Data(contentsOf: url) else { lastReceipt = nil; return }
        lastReceipt = try? JSONDecoder().decode(Date.self, from: data)
    }
    init() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecReturnData as String: true]
        var result: CFTypeRef?
        if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data {
            credentials = try? JSONDecoder().decode(Credentials.self, from: data)
        }
        paired = credentials != nil
        if paired { status = "Paired. Ready to sync."; loadReceipt() }
    }
    private func store(_ value: Credentials) throws {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        let encoded = try JSONEncoder().encode(value)
        let update = SecItemUpdate(query as CFDictionary, [kSecValueData as String: encoded] as CFDictionary)
        if update == errSecItemNotFound {
            var item = query
            item[kSecValueData as String] = encoded
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw CocoaError(.fileWriteUnknown) }
        } else if update != errSecSuccess { throw CocoaError(.fileWriteUnknown) }
        credentials = value; paired = true; loadReceipt()
    }
    func invalidCode() { status = "That pairing code is invalid." }
    func disconnect() {
        let result = SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { status = "Could not disconnect. Try again when the phone is unlocked."; return }
        generation = UUID(); activeSession?.invalidateAndCancel(); activeSession = nil
        credentials = nil; lastReceipt = nil; paired = false; status = "Disconnected on this iPhone. Revoke it on the Mac too."
    }
    private func request(address: String, port: Int, pin: String, path: String, body: Data, key: String? = nil) async throws -> (Data, Int) {
        guard let url = URL(string: "https://\(address):\(port)/\(path)") else { throw URLError(.badURL) }
        var request = URLRequest(url: url); request.httpMethod = "POST"; request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let key { request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 10
        let delegate = PinnedSession(pin: pin)
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        activeSession = session
        defer { session.invalidateAndCancel(); activeSession = nil }
        let (data, response) = try await session.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        return (data, response.statusCode)
    }
    func pair(_ details: PairDetails) async {
        guard details.valid else { status = "That pairing code is invalid."; return }
        do {
            let body = try JSONEncoder().encode(["code": details.code])
            let (data, code) = try await request(address: details.address, port: details.port, pin: details.pin, path: "pair", body: body)
            guard code == 200, let result = try JSONSerialization.jsonObject(with: data) as? [String: String], let key = result["key"], key.count == 64, key.allSatisfy({ "0123456789abcdef".contains($0) }) else { throw URLError(.badServerResponse) }
            try store(Credentials(address: details.address, hostname: details.hostname, port: details.port, pin: details.pin, key: key))
            status = "Paired. Ready to sync."
        } catch { status = "Pairing failed. Generate a new code on your Mac and try again." }
    }
    private func queue() throws -> [Data] {
        guard let url = queueURL else { throw CocoaError(.fileReadUnknown) }
        guard FileManager.default.fileExists(atPath: url.path) else { return [] }
        return try JSONDecoder().decode([Data].self, from: Data(contentsOf: url))
    }
    private func save(_ values: [Data]) throws {
        guard let url = queueURL else { throw CocoaError(.fileWriteUnknown) }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(values).write(to: url, options: [.atomic, .completeFileProtectionUnlessOpen])
    }
    @discardableResult
    func enqueue(_ snapshot: Data) -> Bool {
        guard paired else { return true }
        do {
            var values = try queue()
            if values.last != snapshot { values.append(snapshot); try save(values) }
            sync()
            return true
        } catch { status = "Could not save pending sync. Your journal remains on this iPhone."; return false }
    }
    func sync() {
        guard !working, let credentials else { return }
        do {
            guard !(try queue()).isEmpty else { status = "No pending data to send."; return }
        } catch { status = "Could not read pending sync on this iPhone."; return }
        working = true; status = "Syncing…"
        let currentGeneration = generation
        Task {
            defer { working = false }
            do {
                while currentGeneration == generation, let snapshot = try queue().first {
                    var response: (Data, Int)?
                    for address in [credentials.address, credentials.hostname].filter({ !$0.isEmpty }) {
                        guard currentGeneration == generation else { return }
                        do { response = try await request(address: address, port: credentials.port, pin: credentials.pin, path: "inbox", body: snapshot, key: credentials.key); break } catch { if currentGeneration != generation { return }; continue }
                    }
                    guard currentGeneration == generation else { return }
                    guard let (data, code) = response else { throw URLError(.cannotConnectToHost) }
                    switch code {
                    case 401: status = "Mac rejected this pairing. Pair again on both devices."; return
                    case 409: status = "The Mac is processing an earlier transfer. This iPhone will retry."; return
                    case 413: status = "This transfer exceeds the Mac size limit. Pending data stays on this iPhone."; return
                    case 200, 202: break
                    default: throw URLError(.badServerResponse)
                    }
                    guard let body = try JSONSerialization.jsonObject(with: data) as? [String: String],
                          body["status"] == (code == 202 ? "pending" : "applied") else { throw URLError(.badServerResponse) }
                    var values = try queue()
                    guard values.first == snapshot else { throw CocoaError(.fileWriteUnknown) }
                    values.removeFirst(); try save(values)
                    let receipt = Date()
                    if let url = receiptURL, let data = try? JSONEncoder().encode(receipt) {
                        try? data.write(to: url, options: [.atomic, .completeFileProtectionUnlessOpen])
                    }
                    lastReceipt = receipt
                }
                if currentGeneration == generation { status = "Sent to Mac. Review any changed readings there." }
            } catch { if currentGeneration == generation { status = "Waiting to sync. Pending data stays on this iPhone." } }
        }
    }
}
