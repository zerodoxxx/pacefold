import SwiftUI
import UniformTypeIdentifiers

@main
struct PacefoldPhoneApp: App {
    @StateObject private var model = PhoneModel()
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("foregroundRefresh") private var foregroundRefresh = false

    var body: some Scene {
        WindowGroup {
            PhoneHome(model: model, foregroundRefresh: $foregroundRefresh)
                .task {
                    model.activate()
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(30))
                        if scenePhase == .active { model.sync.sync() }
                    }
                }
                .onChange(of: scenePhase, initial: true) { _, phase in
                    if phase == .active {
                        model.activate()
                        if foregroundRefresh { model.refresh() }
                    }
                }
        }
    }
}

@MainActor
final class PhoneModel: ObservableObject {
    @Published private(set) var journal = Journal()
    @Published private(set) var available = false
    @Published private(set) var refreshing = false
    @Published var message: String?
    let sync = PhoneSync()
    private var location: URL?
    private var link: CompanionLink?
    private let reader = HealthReader()

    init() {
        openJournal()
        link = CompanionLink { [weak self] event in
            guard let self, let url = self.location, self.available else { throw JournalError.invalidData }
            try self.journal.record(event, at: url)
            self.queueSync()
        }
        link?.activate()
    }

    private func openJournal() {
        do {
            let url = try Journal.fileURL()
            journal = try Journal.load(from: url)
            location = url
            available = true
            message = nil
        } catch {
            message = "The local journal could not be opened. Your existing data was left unchanged."
        }
    }

    func activate() {
        if !available { openJournal() }
        link?.activate()
        queueSync()
    }

    func syncNow() {
        if !journal.days.isEmpty || !journal.events.isEmpty {
            guard let data = try? journal.exported() else { message = "The journal could not be prepared for sync."; return }
            sync.enqueue(data)
        } else { sync.sync() }
    }

    private func queueSync() {
        if let data = try? journal.exported(), !journal.days.isEmpty || !journal.events.isEmpty { sync.enqueue(data) }
    }

    func refresh() {
        guard available, !refreshing else { return }
        refreshing = true
        Task {
            defer { refreshing = false }
            do {
                let days = try await reader.read()
                guard let url = location else { throw JournalError.invalidData }
                // Preserve the old seven-day window before replacing it.
                if !journal.days.isEmpty || !journal.events.isEmpty {
                    guard sync.enqueue(try journal.exported()) else { throw JournalError.invalidData }
                }
                // Use the current journal after the read so received Watch events remain intact.
                try journal.replaceDays(days, at: url)
                queueSync()
                message = nil
            } catch {
                message = journal.days.isEmpty
                    ? "The brief could not be refreshed. No previous brief is available."
                    : "The brief could not be refreshed. Your previous brief is still available."
            }
        }
    }

    func record(kind: Kind, trigger: String) -> Bool {
        guard let url = location, available else { return false }
        let cleaned = trigger.trimmingCharacters(in: .whitespacesAndNewlines)
        guard cleaned.utf8.count <= 60 else {
            message = "Keep the optional trigger to 60 bytes or fewer."
            return false
        }
        let event = Event(id: UUID(), at: Date(), kind: kind,
                          trigger: cleaned.isEmpty ? nil : cleaned, intensity: nil, count: nil)
        do {
            try journal.record(event, at: url)
            queueSync()
            message = nil
            return true
        } catch {
            message = "The event could not be saved. Please try again."
            return false
        }
    }

    func exportData() -> Data? {
        do {
            guard available else { throw JournalError.invalidData }
            let data = try journal.exported()
            guard data.count <= 2 * 1024 * 1024 else {
                message = "This file exceeds the Mac import limit of 2 MiB. Your journal remains on this iPhone."
                return nil
            }
            return data
        } catch {
            message = "The journal could not be prepared for export."
            return nil
        }
    }
}

struct TransferDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.json] }
    var data: Data
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        self.data = data
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

struct PhoneHome: View {
    @ObservedObject var model: PhoneModel
    @Binding var foregroundRefresh: Bool
    @State private var trigger = ""
    @State private var kind: Kind = .craving
    @State private var showExportWarning = false
    @State private var showExporter = false
    @State private var document = TransferDocument(data: Data())
    @State private var scanning = false
    @State private var scanned: PairDetails?
    @State private var confirmPair = false

    var body: some View {
        NavigationStack {
            Form {
                if let message = model.message {
                    Section { Text(message).foregroundStyle(.secondary) }
                }
                Section("Recent brief") {
                    if let day = model.journal.days.max(by: { $0.date < $1.date }) {
                        Text(day.date).font(.headline)
                        LabeledContent("Sleep", value: day.sleepMinutes.map { "\($0) min" } ?? "No data")
                        LabeledContent("Steps", value: day.steps.map(String.init) ?? "No data")
                        LabeledContent("Workouts", value: day.workouts.map(String.init) ?? "No data")
                        LabeledContent("Resting heart rate", value: day.restingHeartRateBpm.map { String(format: "%.1f bpm", $0) } ?? "No data")
                        LabeledContent("Heart rate variability", value: day.hrvSDNNMs.map { String(format: "%.1f ms", $0) } ?? "No data")
                        LabeledContent("Active energy", value: day.activeEnergyKcal.map { String(format: "%.1f kcal", $0) } ?? "No data")
                        LabeledContent("Weight", value: day.weightKg.map { String(format: "%.1f kg", $0) } ?? "No data")
                        Text("Sleep uses the 18:00 to 18:00 local day. Missing values are unknown.")
                            .font(.footnote).foregroundStyle(.secondary)
                    } else {
                        Text("No recent health data available. Refresh to request access and check for records.")
                            .foregroundStyle(.secondary)
                    }
                    Button(model.refreshing ? "Refreshing…" : "Refresh HealthKit") { model.refresh() }
                        .disabled(!model.available || model.refreshing)
                    Toggle("Refresh when active", isOn: $foregroundRefresh)
                        .disabled(!model.available)
                        .onChange(of: foregroundRefresh) { _, enabled in
                            if enabled { model.refresh() }
                        }
                    Text("Refresh reads sleep, steps, workouts, resting heart rate, heart rate variability, active energy and weight on this iPhone. An empty result does not show whether access was granted.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("Record a moment") {
                    Picker("Moment", selection: $kind) {
                        Text("Craving").tag(Kind.craving)
                        Text("Resisted").tag(Kind.resisted)
                        Text("Smoked").tag(Kind.smoked)
                    }
                    TextField("Trigger (optional)", text: $trigger, axis: .vertical)
                    Button("Save moment") {
                        if model.record(kind: kind, trigger: trigger) { trigger = "" }
                    }.disabled(!model.available)
                }
                Section("Recent moments") {
                    if model.journal.events.isEmpty {
                        Text("No moments recorded yet.").foregroundStyle(.secondary)
                    } else {
                        ForEach(Array(model.journal.events.sorted { $0.at > $1.at }.prefix(20))) { event in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(event.kind.rawValue.capitalized)
                                Text(event.at, format: .dateTime.year().month().day().hour().minute())
                                    .font(.footnote).foregroundStyle(.secondary)
                                if let trigger = event.trigger { Text(trigger).font(.footnote) }
                            }
                        }
                    }
                }
                Section("Local sync") {
                    SyncControls(sync: model.sync, scanning: $scanning, syncNow: model.syncNow)
                }
                Section("Transfer to Mac") {
                    Button("Export journal") { showExportWarning = true }
                        .disabled(!model.available || (model.journal.days.isEmpty && model.journal.events.isEmpty))
                    Text("You choose where to save the file and when to import it on your Mac.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Pacefold")
            .tint(Color(red: 0.318, green: 0.275, blue: 0.867))
            .alert("Export sensitive information?", isPresented: $showExportWarning) {
                Button("Continue") {
                    if let data = model.exportData() {
                        document = TransferDocument(data: data)
                        showExporter = true
                    }
                }
                Button("Cancel", role: .cancel) { }
            } message: {
                Text("The file contains health summaries and recorded moments, including any triggers. Share and store it carefully.")
            }
            .sheet(isPresented: $scanning) {
                NavigationStack {
                    PairScanner(onError: { message in
                        scanning = false
                        model.message = message
                    }) { value in
                        scanning = false
                        if let data = value.data(using: .utf8), let details = try? JSONDecoder().decode(PairDetails.self, from: data), details.valid {
                            scanned = details; confirmPair = true
                        } else { model.sync.invalidCode() }
                    }.navigationTitle("Scan Mac pairing code").toolbar { Button("Cancel") { scanning = false } }
                }
            }
            .alert("Pair with this Mac?", isPresented: $confirmPair) {
                Button("Pair") { if let scanned { Task { await model.sync.pair(scanned); model.activate() } } }
                Button("Cancel", role: .cancel) { scanned = nil }
            } message: { Text("Sync sends health summaries and recorded moments, including any triggers, to this Mac over your local network.") }
            .fileExporter(isPresented: $showExporter, document: document, contentType: .json, defaultFilename: "pacefold-transfer") { result in
                if case .failure = result { model.message = "The file could not be saved. Your journal is unchanged." }
            }
        }
    }
}

struct SyncControls: View {
    @ObservedObject var sync: PhoneSync
    @Binding var scanning: Bool
    let syncNow: () -> Void
    @State private var confirmDisconnect = false
    var body: some View {
        Text(sync.status).foregroundStyle(.secondary)
        if let receipt = sync.lastReceipt { LabeledContent("Last received by Mac", value: receipt.formatted(date: .abbreviated, time: .shortened)) }
        if sync.paired {
            Button("Sync now") { syncNow() }
            Button("Disconnect", role: .destructive) { confirmDisconnect = true }
                .alert("Disconnect from this Mac?", isPresented: $confirmDisconnect) {
                    Button("Disconnect", role: .destructive) { sync.disconnect() }
                    Button("Cancel", role: .cancel) { }
                } message: { Text("Pending data stays on this iPhone. It can be sent if you pair with the same Mac again. Revoke the connection on the Mac too.") }
        } else {
            Button("Scan Mac pairing code") { scanning = true }
        }
    }
}
