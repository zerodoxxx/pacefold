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
              let steps = HKObjectType.quantityType(forIdentifier: .stepCount),
              let resting = HKObjectType.quantityType(forIdentifier: .restingHeartRate),
              let hrv = HKObjectType.quantityType(forIdentifier: .heartRateVariabilitySDNN),
              let energy = HKObjectType.quantityType(forIdentifier: .activeEnergyBurned),
              let weight = HKObjectType.quantityType(forIdentifier: .bodyMass) else {
            throw ReadError.unavailable
        }
        let workouts = HKObjectType.workoutType()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            store.requestAuthorization(toShare: [], read: [sleep, steps, workouts, resting, hrv, energy, weight]) { success, error in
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
            let restingValues = try await quantitySamples(type: resting, interval: day.activity,
                                                          unit: HKUnit.count().unitDivided(by: .minute()), positive: true)
            let hrvValues = try await quantitySamples(type: hrv, interval: day.activity,
                                                      unit: .secondUnit(with: .milli), positive: false)
            let energyValue = try await energyTotal(type: energy, interval: day.activity)
            let weights = try await quantitySamples(type: weight, interval: day.activity,
                                                    unit: .gramUnit(with: .kilo), positive: true)
            if let result = day.summary(asleep: intervals, steps: total, workoutStarts: starts,
                                        restingHeartRates: restingValues, hrvValues: hrvValues,
                                        activeEnergyKcal: energyValue, weightsKg: weights) {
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

    private func quantitySamples(type: HKQuantityType, interval: DateInterval, unit: HKUnit, positive: Bool) async throws -> [Double] {
        guard interval.duration > 0 else { return [] }
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(sampleType: type, predicate: predicate(interval, strictStart: true), limit: HKObjectQueryNoLimit, sortDescriptors: nil) { _, samples, error in
                if let error, Self.isNoData(error) { continuation.resume(returning: []); return }
                if let error { continuation.resume(throwing: error); return }
                guard let samples = samples as? [HKQuantitySample] else {
                    continuation.resume(throwing: ReadError.invalidResult); return
                }
                let values = samples.filter { $0.startDate >= interval.start && $0.startDate < interval.end }
                    .map { $0.quantity.doubleValue(for: unit) }
                guard values.allSatisfy({ $0.isFinite && (positive ? $0 > 0 : $0 >= 0) }) else {
                    continuation.resume(throwing: ReadError.invalidResult); return
                }
                continuation.resume(returning: values)
            }
            store.execute(query)
        }
    }

    private func energyTotal(type: HKQuantityType, interval: DateInterval) async throws -> Double? {
        guard interval.duration > 0 else { return nil }
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKStatisticsQuery(quantityType: type, quantitySamplePredicate: predicate(interval, strictStart: true), options: .cumulativeSum) { _, statistics, error in
                if let error, Self.isNoData(error) { continuation.resume(returning: nil); return }
                if let error { continuation.resume(throwing: error); return }
                guard let quantity = statistics?.sumQuantity() else { continuation.resume(returning: nil); return }
                let value = quantity.doubleValue(for: .kilocalorie())
                guard value.isFinite, value >= 0 else { continuation.resume(throwing: ReadError.invalidResult); return }
                continuation.resume(returning: value)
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
