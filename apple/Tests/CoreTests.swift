import Foundation
#if SWIFT_PACKAGE
import XCTest
@testable import PacefoldCore
#else
class XCTestCase {}
func XCTAssertEqual<T: Equatable>(_ left: @autoclosure () throws -> T, _ right: @autoclosure () throws -> T) { let a = try! left(); let b = try! right(); precondition(a == b) }
func XCTAssertNil<T>(_ value: @autoclosure () throws -> T?) { let a = try! value(); precondition(a == nil) }
func XCTAssertTrue(_ value: @autoclosure () throws -> Bool) { let a = try! value(); precondition(a) }
func XCTAssertThrowsError<T>(_ value: @autoclosure () throws -> T) {
    do { _ = try value(); preconditionFailure("Expected an error") } catch {}
}
#endif

final class CoreTests: XCTestCase {
    func date(_ string: String) -> Date { ISO8601DateFormatter().date(from: string)! }
    func testSleepUnionAndMissing() throws {
        let day = HealthWindow(now: date("2026-12-20T18:00:00Z"), timeZone: TimeZone(secondsFromGMT: 0)!).days.last!
        XCTAssertNil(day.summary(asleep: [], steps: nil, workoutStarts: []))
        let times = [DateInterval(start: date("2026-12-19T22:00:00Z"), end: date("2026-12-19T23:00:00Z")), DateInterval(start: date("2026-12-19T22:30:00Z"), end: date("2026-12-19T23:30:00Z"))]
        XCTAssertEqual(day.summary(asleep: times, steps: nil, workoutStarts: [])?.sleepMinutes, 90)
        XCTAssertNil(day.summary(asleep: times, steps: nil, workoutStarts: [])?.steps)
    }
    func testNewMetricsAndVersions() throws {
        let day = HealthWindow(now: date("2026-12-20T18:00:00Z"), timeZone: TimeZone(secondsFromGMT: 0)!).days.last!
        let summary = day.summary(asleep: [], steps: nil, workoutStarts: [], restingHeartRates: [60, 70], hrvValues: [20, 40, 30], activeEnergyKcal: 150.5, weightsKg: [70, 70, 72])!
        XCTAssertEqual(summary.restingHeartRateBpm, 65)
        XCTAssertEqual(summary.hrvSDNNMs, 30)
        XCTAssertEqual(summary.activeEnergyKcal, 150.5)
        XCTAssertEqual(summary.weightKg, 71)
        XCTAssertNil(day.summary(asleep: [], steps: nil, workoutStarts: [], weightsKg: [70, 72.1]))
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appendingPathComponent("journal.json")
        var journal = try Journal.load(from: file)
        try journal.replaceDays([summary], at: file)
        XCTAssertEqual(try Journal.load(from: file).version, 2)
        XCTAssertEqual(try Journal.load(from: file).days, [summary])
        try Data(#"{"version":1,"days":[{"date":"2026-12-20","weightKg":70}],"events":[]}"#.utf8).write(to: file)
        XCTAssertThrowsError(try Journal.load(from: file))
        try Data(#"{"version":1,"days":[{"date":"2026-12-20","weightKg":null}],"events":[]}"#.utf8).write(to: file)
        XCTAssertThrowsError(try Journal.load(from: file))
        try Data(#"{"version":2,"days":[{"date":"2026-12-20","weightKg":-1}],"events":[]}"#.utf8).write(to: file)
        XCTAssertThrowsError(try Journal.load(from: file))
        try Data(#"{"version":3,"days":[],"events":[]}"#.utf8).write(to: file)
        XCTAssertThrowsError(try Journal.load(from: file))
    }
    func testDaylightSavingCalendarBoundaries() {
        let window = HealthWindow(now: date("2026-03-09T23:00:00Z"), timeZone: TimeZone(identifier: "America/New_York")!)
        XCTAssertEqual(window.days.count, 7)
        let day = window.days.first { $0.date == "2026-03-08" }!
        XCTAssertEqual(day.activity.duration, 23 * 3600)
        XCTAssertEqual(day.sleep.duration, 23 * 3600)
    }
    func testDurabilityDuplicateAndFailures() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appendingPathComponent("journal.json")
        var journal = try Journal.load(from: file)
        let event = Event(id: UUID(), at: date("2026-12-20T10:00:00Z"), kind: .craving, trigger: nil, intensity: nil, count: nil)
        XCTAssertThrowsError(try journal.record(event, at: dir.appendingPathComponent("missing/file")))
        XCTAssertTrue(journal.events.isEmpty)
        try journal.record(event, at: file)
        journal = try Journal.load(from: file)
        try journal.record(event, at: file)
        XCTAssertEqual(try Journal.load(from: file).events, [event])
        let collision = Event(id: event.id, at: event.at, kind: .smoked, trigger: nil, intensity: nil, count: nil)
        XCTAssertThrowsError(try journal.record(collision, at: file))
        XCTAssertThrowsError(try journal.record(Event(id: UUID(), at: event.at, kind: .craving, trigger: "  ", intensity: nil, count: nil), at: file))
        XCTAssertThrowsError(try journal.acknowledge(event.id, at: dir.appendingPathComponent("missing/file")))
        XCTAssertEqual(journal.events, [event])
        try journal.acknowledge(event.id, at: file)
        XCTAssertTrue(try Journal.load(from: file).events.isEmpty)
    }
    func testFictionalInteroperability() throws {
        #if SWIFT_PACKAGE
        let fixture = try Data(contentsOf: Bundle.module.url(forResource: "fictional", withExtension: "json")!)
        #else
        let fixture = try Data(contentsOf: URL(fileURLWithPath: "apple/Tests/fictional.json"))
        #endif
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let input = dir.appendingPathComponent("sample.json")
        var journal = try Journal.load(from: input)
        let day = HealthWindow(now: date("2026-12-20T18:00:00Z"), timeZone: TimeZone(secondsFromGMT: 0)!).days.last!
        let intervals = [DateInterval(start: date("2026-12-19T22:00:00Z"), end: date("2026-12-19T23:00:00Z")), DateInterval(start: date("2026-12-19T22:30:00Z"), end: date("2026-12-19T23:30:00Z"))]
        try journal.replaceDays([day.summary(asleep: intervals, steps: 3200, workoutStarts: [])!], at: input)
        let event = Event(id: UUID(uuidString: "12345678-1234-1234-1234-123456789ABC")!, at: date("2026-12-20T10:00:00Z"), kind: .craving, trigger: nil, intensity: nil, count: nil)
        try journal.record(event, at: input)
        journal = try Journal.load(from: input)
        XCTAssertEqual(String(decoding: try journal.exported(), as: UTF8.self), String(decoding: fixture, as: UTF8.self).trimmingCharacters(in: .newlines))
        XCTAssertThrowsError(try Journal.load(from: dir))
        XCTAssertThrowsError(try journalWithBadDay(dir: dir))
    }
    func journalWithBadDay(dir: URL) throws {
        let bad = Data(#"{"version":1,"days":[{"date":"2026-02-30","steps":-1}],"events":[]}"#.utf8)
        let url = dir.appendingPathComponent("bad.json")
        try bad.write(to: url)
        _ = try Journal.load(from: url)
    }
}

#if !SWIFT_PACKAGE
@main struct TestRunner {
    static func main() throws {
        let tests = CoreTests()
        try tests.testSleepUnionAndMissing()
        try tests.testNewMetricsAndVersions()
        tests.testDaylightSavingCalendarBoundaries()
        try tests.testDurabilityDuplicateAndFailures()
        try tests.testFictionalInteroperability()
        print("PASS: sleep union, missing values, DST, durable queue, invalid input, fictional transfer")
    }
}
#endif
