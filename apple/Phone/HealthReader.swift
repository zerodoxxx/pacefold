import Foundation
import HealthKit

struct HealthReader {
    private let store = HKHealthStore()

    enum ReadError: Error {
        case unavailable
        case authorizationFailed
        case invalidResult
    }

    func read(now: Date = Date()) async throws -> [Day] {
        guard HKHealthStore.isHealthDataAvailable(),
              let sleep = HKObjectType.categoryType(forIdentifier: .sleepAnalysis),
              let steps = HKObjectType.quantityType(forIdentifier: .stepCount) else {
            throw ReadError.unavailable
        }
        let workouts = HKObjectType.workoutType()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            store.requestAuthorization(toShare: [], read: [sleep, steps, workouts]) { success, error in
                if let error { continuation.resume(throwing: error) }
                else if success { continuation.resume() }
                else { continuation.resume(throwing: ReadError.authorizationFailed) }
            }
        }
        let window = HealthWindow(now: now, timeZone: .current)
        var days: [Day] = []
        for day in window.days {
            let samples = try await categorySamples(type: sleep, interval: day.sleep)
            let asleepValues: Set<Int> = [HKCategoryValueSleepAnalysis.asleepUnspecified.rawValue,
                                           HKCategoryValueSleepAnalysis.asleepCore.rawValue,
                                           HKCategoryValueSleepAnalysis.asleepDeep.rawValue,
                                           HKCategoryValueSleepAnalysis.asleepREM.rawValue]
            let intervals = samples.filter { asleepValues.contains($0.value) && $0.endDate > $0.startDate }
                .map { DateInterval(start: $0.startDate, end: $0.endDate) }
            let total = try await stepTotal(type: steps, interval: day.activity)
            let starts = try await workoutStarts(type: workouts, interval: day.activity)
            if let result = day.summary(asleep: intervals, steps: total, workoutStarts: starts) {
                days.append(result)
            }
        }
        return days
    }

    private func predicate(_ interval: DateInterval, strictStart: Bool = false) -> NSPredicate {
        HKQuery.predicateForSamples(withStart: interval.start, end: interval.end,
                                    options: strictStart ? .strictStartDate : [])
    }

    private static func isNoData(_ error: Error) -> Bool {
        let error = error as NSError
        return error.domain == HKErrorDomain && error.code == HKError.Code.errorNoData.rawValue
    }

    private func categorySamples(type: HKCategoryType, interval: DateInterval) async throws -> [HKCategorySample] {
        guard interval.duration > 0 else { return [] }
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(sampleType: type, predicate: predicate(interval), limit: HKObjectQueryNoLimit, sortDescriptors: nil) { _, samples, error in
                if let error, Self.isNoData(error) { continuation.resume(returning: []) }
                else if let error { continuation.resume(throwing: error) }
                else if let samples = samples as? [HKCategorySample] { continuation.resume(returning: samples) }
                else { continuation.resume(throwing: ReadError.invalidResult) }
            }
            store.execute(query)
        }
    }

    private func stepTotal(type: HKQuantityType, interval: DateInterval) async throws -> Int? {
        guard interval.duration > 0 else { return nil }
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKStatisticsQuery(quantityType: type, quantitySamplePredicate: predicate(interval, strictStart: true), options: .cumulativeSum) { _, statistics, error in
                if let error, Self.isNoData(error) { continuation.resume(returning: nil); return }
                if let error { continuation.resume(throwing: error); return }
                guard let quantity = statistics?.sumQuantity() else { continuation.resume(returning: nil); return }
                let value = quantity.doubleValue(for: .count())
                guard value.isFinite, value >= 0, value < Double(Int.max) else {
                    continuation.resume(throwing: ReadError.invalidResult); return
                }
                continuation.resume(returning: Int(value.rounded()))
            }
            store.execute(query)
        }
    }

    private func workoutStarts(type: HKWorkoutType, interval: DateInterval) async throws -> [Date] {
        guard interval.duration > 0 else { return [] }
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(sampleType: type, predicate: predicate(interval, strictStart: true), limit: HKObjectQueryNoLimit, sortDescriptors: nil) { _, samples, error in
                if let error, Self.isNoData(error) { continuation.resume(returning: []) }
                else if let error { continuation.resume(throwing: error) }
                else if let samples = samples as? [HKWorkout] { continuation.resume(returning: samples.map(\.startDate)) }
                else { continuation.resume(throwing: ReadError.invalidResult) }
            }
            store.execute(query)
        }
    }
}
