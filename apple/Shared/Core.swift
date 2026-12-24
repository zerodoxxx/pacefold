import Foundation

enum JournalError: Error {
    case invalidData
    case conflictingEvent
}

struct Day: Codable, Equatable {
    var date: String
    var sleepMinutes: Int?
    var steps: Int?
    var workouts: Int?
    var restingHeartRateBpm: Double? = nil
    var hrvSDNNMs: Double? = nil
    var activeEnergyKcal: Double? = nil
    var weightKg: Double? = nil

    enum CodingKeys: String, CodingKey {
        case date, sleepMinutes, steps, workouts, restingHeartRateBpm, hrvSDNNMs, activeEnergyKcal, weightKg
    }

    init(date: String, sleepMinutes: Int?, steps: Int?, workouts: Int?, restingHeartRateBpm: Double? = nil,
         hrvSDNNMs: Double? = nil, activeEnergyKcal: Double? = nil, weightKg: Double? = nil) {
        self.date = date
        self.sleepMinutes = sleepMinutes
        self.steps = steps
        self.workouts = workouts
        self.restingHeartRateBpm = restingHeartRateBpm
        self.hrvSDNNMs = hrvSDNNMs
        self.activeEnergyKcal = activeEnergyKcal
        self.weightKg = weightKg
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        date = try container.decode(String.self, forKey: .date)
        func optional<T: Decodable>(_ type: T.Type, _ key: CodingKeys) throws -> T? {
            try container.contains(key) ? container.decode(T.self, forKey: key) : nil
        }
        sleepMinutes = try optional(Int.self, .sleepMinutes)
        steps = try optional(Int.self, .steps)
        workouts = try optional(Int.self, .workouts)
        restingHeartRateBpm = try optional(Double.self, .restingHeartRateBpm)
        hrvSDNNMs = try optional(Double.self, .hrvSDNNMs)
        activeEnergyKcal = try optional(Double.self, .activeEnergyKcal)
        weightKg = try optional(Double.self, .weightKg)
    }

    var hasNewMetrics: Bool {
        restingHeartRateBpm != nil || hrvSDNNMs != nil || activeEnergyKcal != nil || weightKg != nil
    }

    func validate() throws {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(secondsFromGMT: 0)!
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.isLenient = false
        guard date.count == 10, let parsed = formatter.date(from: date),
              formatter.string(from: parsed) == date,
              sleepMinutes.map({ (0...1440).contains($0) }) ?? true,
              steps.map({ $0 >= 0 }) ?? true,
              workouts.map({ $0 >= 0 }) ?? true,
              restingHeartRateBpm.map({ $0.isFinite && $0 > 0 }) ?? true,
              hrvSDNNMs.map({ $0.isFinite && $0 >= 0 }) ?? true,
              activeEnergyKcal.map({ $0.isFinite && $0 >= 0 }) ?? true,
              weightKg.map({ $0.isFinite && $0 > 0 }) ?? true else { throw JournalError.invalidData }
    }
}

enum Kind: String, Codable, CaseIterable {
    case craving, resisted, smoked
}

struct Event: Codable, Equatable, Identifiable {
    var id: UUID
    var at: Date
    var kind: Kind
    var trigger: String?
    var intensity: Int?
    var count: Int?

    func canonical() throws -> Event {
        var result = self
        guard at.timeIntervalSince1970.isFinite else { throw JournalError.invalidData }
        result.at = Date(timeIntervalSince1970: floor(at.timeIntervalSince1970))
        if let trigger {
            let cleaned = trigger.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !cleaned.isEmpty, cleaned.utf8.count <= 60 else { throw JournalError.invalidData }
            result.trigger = cleaned
        }
        guard intensity.map({ (1...10).contains($0) }) ?? true,
              count.map({ $0 > 0 }) ?? true else { throw JournalError.invalidData }
        return result
    }
}

struct Journal: Codable {
    private(set) var version = 1
    private(set) var days: [Day] = []
    private(set) var events: [Event] = []

    static func fileURL() throws -> URL {
        var directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("Pacefold", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        return directory.appendingPathComponent("journal.json")
    }

    static func load(from url: URL) throws -> Journal {
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return Journal()
        }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        var journal = try decoder.decode(Journal.self, from: data)
        try journal.validate()
        journal.events = try journal.events.map { try $0.canonical() }
        return journal
    }

    private func validate() throws {
        guard (version == 1 || version == 2), (version != 1 || !days.contains(where: \.hasNewMetrics)), Set(days.map(\.date)).count == days.count,
              Set(events.map(\.id)).count == events.count else { throw JournalError.invalidData }
        for day in days { try day.validate() }
        for event in events { _ = try event.canonical() }
    }

    func exported() throws -> Data {
        try validate()
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(self)
    }

    private func persist(to url: URL) throws {
        let data = try exported()
        #if os(iOS) || os(watchOS)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUnlessOpen])
        #else
        try data.write(to: url, options: .atomic)
        #endif
    }

    mutating func record(_ event: Event, at url: URL) throws {
        let event = try event.canonical()
        if let existing = events.first(where: { $0.id == event.id }) {
            guard try existing.canonical() == event else { throw JournalError.conflictingEvent }
            return
        }
        var next = self
        next.events.append(event)
        try next.persist(to: url)
        self = next
    }

    mutating func replaceDays(_ days: [Day], at url: URL) throws {
        var next = self
        next.days = days.sorted { $0.date < $1.date }
        next.version = days.contains(where: \.hasNewMetrics) ? 2 : 1
        try next.persist(to: url)
        self = next
    }

    mutating func acknowledge(_ id: UUID, at url: URL) throws {
        var next = self
        next.events.removeAll { $0.id == id }
        try next.persist(to: url)
        self = next
    }
}

struct HealthDay {
    let date: String
    let activity: DateInterval
    let sleep: DateInterval

    func summary(asleep: [DateInterval], steps: Int?, workoutStarts: [Date],
                 restingHeartRates: [Double] = [], hrvValues: [Double] = [],
                 activeEnergyKcal: Double? = nil, weightsKg: [Double] = []) -> Day? {
        let clipped = asleep.compactMap { interval -> DateInterval? in
            let start = max(interval.start, sleep.start)
            let end = min(interval.end, sleep.end)
            return start < end ? DateInterval(start: start, end: end) : nil
        }.sorted { $0.start < $1.start }
        var total: TimeInterval = 0
        var current: DateInterval?
        for interval in clipped {
            if let previous = current {
                if interval.start <= previous.end {
                    current = DateInterval(start: previous.start, end: max(previous.end, interval.end))
                } else {
                    total += previous.duration
                    current = interval
                }
            } else { current = interval }
        }
        if let current { total += current.duration }
        let minutes = clipped.isEmpty ? nil : Int((total / 60).rounded())
        let validMinutes = minutes.flatMap { (0...1440).contains($0) ? $0 : nil }
        let validSteps = steps.flatMap { $0 >= 0 ? $0 : nil }
        let count = workoutStarts.filter { $0 >= activity.start && $0 < activity.end }.count
        let resting = Self.median(restingHeartRates.filter { $0.isFinite && $0 > 0 })
        let hrv = Self.median(hrvValues.filter { $0.isFinite && $0 >= 0 })
        let energy = activeEnergyKcal.flatMap { $0.isFinite && $0 >= 0 ? $0 : nil }
        let weights = Array(Set(weightsKg.filter { $0.isFinite && $0 > 0 })).sorted()
        let weight = weights.isEmpty || weights.last! - weights.first! > 2 ? nil : Self.median(weights)
        guard validMinutes != nil || validSteps != nil || count > 0 || resting != nil || hrv != nil || energy != nil || weight != nil else { return nil }
        return Day(date: date, sleepMinutes: validMinutes, steps: validSteps, workouts: count > 0 ? count : nil,
                   restingHeartRateBpm: resting, hrvSDNNMs: hrv, activeEnergyKcal: energy, weightKg: weight)
    }

    private static func median(_ values: [Double]) -> Double? {
        let sorted = values.sorted()
        guard !sorted.isEmpty else { return nil }
        let middle = sorted.count / 2
        return sorted.count.isMultiple(of: 2) ? sorted[middle - 1] / 2 + sorted[middle] / 2 : sorted[middle]
    }
}

struct HealthWindow {
    let days: [HealthDay]

    init(now: Date, timeZone: TimeZone) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let today = calendar.startOfDay(for: now)
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        days = (-6...0).map { offset in
            let start = calendar.date(byAdding: .day, value: offset, to: today)!
            let next = calendar.date(byAdding: .day, value: 1, to: start)!
            let previous = calendar.date(byAdding: .day, value: -1, to: start)!
            let sleepStart = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: previous)!
            let sleepEnd = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: start)!
            return HealthDay(date: formatter.string(from: start),
                             activity: DateInterval(start: start, end: min(next, now)),
                             sleep: DateInterval(start: sleepStart, end: min(sleepEnd, now)))
        }
    }
}
