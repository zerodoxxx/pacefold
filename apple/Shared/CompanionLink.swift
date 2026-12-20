import Foundation
import WatchConnectivity

@MainActor
final class CompanionLink: NSObject, WCSessionDelegate {
    #if os(iOS)
    private let receive: (Event) throws -> Void

    init(receive: @escaping (Event) throws -> Void) {
        self.receive = receive
        super.init()
    }
    #else
    private let pending: () -> [Event]
    private let acknowledge: (UUID) throws -> Void
    private let report: (String?) -> Void

    init(pending: @escaping () -> [Event], acknowledge: @escaping (UUID) throws -> Void,
         report: @escaping (String?) -> Void) {
        self.pending = pending
        self.acknowledge = acknowledge
        self.report = report
        super.init()
    }
    #endif

    func activate() {
        guard WCSession.isSupported() else {
            #if os(watchOS)
            report("Phone connection is unavailable. Events stay on this Watch.")
            #endif
            return
        }
        let session = WCSession.default
        session.delegate = self
        if session.activationState == .activated {
            #if os(watchOS)
            sendPending()
            #endif
        } else if session.activationState == .notActivated {
            session.activate()
        }
    }

    #if os(watchOS)
    func sendPending() {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated else { return }
        let session = WCSession.default
        let outstanding = Set(session.outstandingUserInfoTransfers.compactMap { $0.userInfo["eventID"] as? String })
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        for event in pending() where !outstanding.contains(event.id.uuidString) {
            do {
                let data = try encoder.encode(event.canonical())
                session.transferUserInfo(["eventID": event.id.uuidString, "event": data])
            } catch {
                report("An event could not be queued. It remains on this Watch.")
            }
        }
    }
    #endif

    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        #if os(watchOS)
        let failed = error != nil || activationState != .activated
        Task { @MainActor [weak self] in
            guard let self else { return }
            if failed { self.report("Phone connection is unavailable. Events stay on this Watch.") }
            else { self.sendPending() }
        }
        #endif
    }

    #if os(iOS)
    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    nonisolated func sessionDidDeactivate(_ session: WCSession) {
        Task { @MainActor [weak self] in self?.activate() }
    }
    #endif

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        #if os(iOS)
        guard let data = userInfo["event"] as? Data,
              let idString = userInfo["eventID"] as? String,
              let id = UUID(uuidString: idString) else { return }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        guard let event = try? decoder.decode(Event.self, from: data), event.id == id else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                try self.receive(event)
                guard WCSession.default.activationState == .activated else { return }
                WCSession.default.transferUserInfo(["ack": id.uuidString])
            } catch {
                // No acknowledgement is sent if the durable save failed.
            }
        }
        #else
        guard let rawID = userInfo["ack"] as? String, let id = UUID(uuidString: rawID) else { return }
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                try self.acknowledge(id)
                self.report(nil)
            } catch {
                self.report("Could not update the queue. Events remain on this Watch.")
            }
        }
        #endif
    }

    #if os(watchOS)
    nonisolated func session(_ session: WCSession, didFinish userInfoTransfer: WCSessionUserInfoTransfer, error: Error?) {
        guard error != nil else { return }
        Task { @MainActor [weak self] in
            self?.report("Delivery is waiting. Events remain on this Watch.")
        }
    }
    #endif
}
