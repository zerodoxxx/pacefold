import SwiftUI

@main
struct PacefoldWatchApp: App {
    @StateObject private var model = WatchModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            WatchHome(model: model)
                .onChange(of: scenePhase, initial: true) { _, phase in
                    if phase == .active { model.activate() }
                }
        }
    }
}

@MainActor
final class WatchModel: ObservableObject {
    @Published private(set) var pendingCount = 0
    @Published private(set) var available = false
    @Published var message: String?
    private var journal = Journal()
    private var location: URL?
    private var link: CompanionLink?

    init() {
        openJournal()
        link = CompanionLink(pending: { [weak self] in self?.journal.events ?? [] },
                             acknowledge: { [weak self] id in
            guard let self, let url = self.location, self.available else { throw JournalError.invalidData }
            try self.journal.acknowledge(id, at: url)
            self.pendingCount = self.journal.events.count
        }, report: { [weak self] message in self?.message = message })
        link?.activate()
    }

    private func openJournal() {
        do {
            let url = try Journal.fileURL()
            journal = try Journal.load(from: url)
            location = url
            pendingCount = journal.events.count
            available = true
            message = nil
        } catch {
            message = "The local journal could not be opened. Existing events were left unchanged."
        }
    }

    func activate() {
        if !available { openJournal() }
        link?.activate()
    }

    func record(_ kind: Kind) {
        guard available, let url = location else { return }
        let event = Event(id: UUID(), at: Date(), kind: kind, trigger: nil, intensity: nil, count: nil)
        do {
            try journal.record(event, at: url)
            pendingCount = journal.events.count
            message = nil
            link?.activate()
        } catch {
            message = "Could not save this event. Please try again."
        }
    }
}

struct WatchHome: View {
    @ObservedObject var model: WatchModel

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Record a moment").font(.headline)
                    Button("Craving") { model.record(.craving) }
                    Button("Resisted") { model.record(.resisted) }
                    Button("Smoked") { model.record(.smoked) }
                    Text(model.pendingCount == 1 ? "1 event waiting for iPhone" : "\(model.pendingCount) events waiting for iPhone")
                        .font(.footnote).foregroundStyle(.secondary)
                    if let message = model.message {
                        Text(message).font(.footnote).foregroundStyle(.secondary)
                    }
                    Button("Retry delivery") { model.activate() }
                }
                .disabled(!model.available)
            }
            .navigationTitle("Pacefold")
        }
        .tint(Color(red: 0.318, green: 0.275, blue: 0.867))
    }
}
