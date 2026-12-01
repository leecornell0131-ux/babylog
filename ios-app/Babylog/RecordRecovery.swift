import Foundation

enum RecordRecovery {
    private static let queue = DispatchQueue(label: "kr.babylog.record-recovery")

    static func handle(operation: String, data: String?, completion: @escaping ([String: Any]) -> Void) {
        queue.async {
            let reply: [String: Any]
            do {
                reply = try request(operation: operation, data: data)
            } catch {
                reply = ["ok": false]
            }
            DispatchQueue.main.async { completion(reply) }
        }
    }

    private static func request(operation: String, data: String?) throws -> [String: Any] {
        let files = FileManager.default
        guard let support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return ["ok": false]
        }
        var directory = support.appendingPathComponent("BabyNoteRecovery", isDirectory: true)
        let latest = directory.appendingPathComponent("latest.json")
        let previous = directory.appendingPathComponent("previous.json")
        if operation == "read" {
            var damaged = false
            for file in [latest, previous] {
                do {
                    let bytes = try Data(contentsOf: file)
                    if valid(bytes), let text = String(data: bytes, encoding: .utf8) { return ["ok": true, "data": text] }
                    damaged = true
                } catch let error as NSError {
                    let missing = error.domain == NSCocoaErrorDomain
                        && [CocoaError.fileReadNoSuchFile.rawValue, CocoaError.fileNoSuchFile.rawValue].contains(error.code)
                    if !missing { damaged = true }
                }
            }
            return ["ok": !damaged]
        }

        guard operation == "save" || operation == "reset", let data, let bytes = data.data(using: .utf8), valid(bytes) else {
            return ["ok": false]
        }
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        var properties = URLResourceValues()
        properties.isExcludedFromBackup = true
        try directory.setResourceValues(properties)
        let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        if operation == "reset" {
            try bytes.write(to: previous, options: options)
        } else if let old = try? Data(contentsOf: latest), valid(old) {
            if old == bytes { return ["ok": true] }
            try old.write(to: previous, options: options)
        }
        try bytes.write(to: latest, options: options)
        return ["ok": true]
    }

    private static func valid(_ bytes: Data) -> Bool {
        guard let envelope = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any],
              envelope["version"] as? Int == 1, envelope["savedAt"] is NSNumber,
              let state = envelope["state"] as? [String: Any] else { return false }
        return state["onboarded"] as? Bool == true && state["sample"] as? Bool != true
            && state["baby"] is [String: Any] && state["events"] is [[String: Any]]
    }
}
