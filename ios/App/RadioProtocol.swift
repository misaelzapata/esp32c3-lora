import Foundation

/// The complete command channel. A valid id on an invalid operation still gets one error reply.
struct Request {
    enum Operation: Equatable {
        case open, resume, close, write([UInt8]), invalid
    }
    let id: Int64
    let operation: Operation

    init?(_ value: Any) {
        guard let text = value as? String, text.utf8.count <= 512,
              let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
              let number = object["id"] as? NSNumber, CFGetTypeID(number) == CFNumberGetTypeID(),
              let id = Int64(number.stringValue), (1...9_007_199_254_740_991).contains(id) else { return nil }
        self.id = id
        switch (object["op"] as? String, object.count) {
        case ("open", 2): operation = .open
        case ("resume", 2): operation = .resume
        case ("close", 2): operation = .close
        case ("write", 3):
            if let line = object["line"] as? String, let bytes = RadioProtocol.encode(line) {
                operation = .write(bytes)
            } else { operation = .invalid }
        default: operation = .invalid
        }
    }
}

enum RadioProtocol {
    static let header: [UInt8] = [0xf0, 0x7d, 0x4c, 0x50]
    static let maxPayload = 96

    private static func hex(_ s: Substring, _ count: Int, mixed: Bool = false) -> Bool {
        s.utf8.count == count && s.utf8.allSatisfy {
            (48...57).contains($0) || (97...102).contains($0) || (mixed && (65...70).contains($0))
        }
    }

    private static func number(_ s: Substring, max: UInt32 = .max) -> Bool {
        guard let n = UInt32(s) else { return false }
        return String(n) == s && n <= max
    }

    static func encode(_ line: String) -> [UInt8]? {
        guard line.utf8.count <= maxPayload + 1, line.utf8.last == 10,
              line.utf8.dropLast().allSatisfy({ (32...126).contains($0) }) else { return nil }
        let ascii = line.dropLast()
        let parts = ascii.split(separator: " ", omittingEmptySubsequences: false)
        switch ascii {
        case "", "LORA?", "LORAINBOX?", "ND?": break
        default:
            switch (parts.first, parts.count) {
            // Only gateway envelopes can be sent from the app. Board setup is USB-local in a browser.
            case ("NDQ", 3) where (parts[1] == "0" || parts[1] == "2") && hex(parts[2], 84): break
            case ("LORAPULL", 2) where hex(parts[1], 8): break
            case ("LORAPING", 3) where hex(parts[1], 16) && parts[2] == "0": break
            case ("LORAECHO", 3) where parts[1] != "0" && number(parts[1], max: 1200) && parts[2] == "0": break
            default: return nil
            }
        }
        return header + ascii.utf8 + [0xf7]
    }

    static func response(_ frame: [UInt8]) -> String? {
        guard frame.count <= header.count + maxPayload + 1,
              frame.starts(with: header), frame.last == 0xf7 else { return nil }
        let bytes = frame.dropFirst(header.count).dropLast()
        guard bytes.allSatisfy({ (32...126).contains($0) }) else { return nil }
        let line = String(decoding: bytes, as: UTF8.self)
        switch line {
        case "LORA 1 SF6 812500 2441400 8", "LORAREADY", "LORAINBOX 1", "LORANONE",
             "ND 1 gateway", "ND 1 output", "ND 1 forwarder", "ND 1 unconfigured", "NDTIMEOUT", "ERR node",
             "ERR busy", "ERR stopped", "ERR args", "ERR memory", "ERR command", "ERR command_length":
            return line
        default: break
        }
        let p = line.split(separator: " ", omittingEmptySubsequences: false)
        switch (p.first, p.count) {
        case ("NDR", 3) where number(p[1], max: 2) && hex(p[2], 84): return line
        case ("LORABUF", 3) where hex(p[1], 8) && p[1] != "00000000" && hex(p[2], 16): return line
        case ("LORADATA", 2) where hex(p[1], 16, mixed: true): return line
        case ("LORAEND", 5) where p.dropFirst().allSatisfy({ number($0) }): return line
        case ("TXFIXEND", 6) where number(p[1], max: 32) && p[2] == "cycles" && number(p[3])
            && p[4] == "for" && p[5] == "13312": return line
        default: return nil
        }
    }
}

/// Core MIDI transports SysEx7 as pairs of UMP words. F0 and F7 become start/end status nibbles.
struct SysEx7 {
    private var pending: [UInt8] = []
    private var last: TimeInterval = 0

    static func words(_ frame: [UInt8]) -> [UInt32] {
        guard frame.first == 0xf0, frame.last == 0xf7, frame.count > 2, frame.count <= 101,
              frame.dropFirst().dropLast().allSatisfy({ $0 < 128 }) else { return [] }
        let bytes = frame.dropFirst().dropLast()
        var result: [UInt32] = []
        for i in stride(from: bytes.startIndex, to: bytes.endIndex, by: 6) {
            let chunk = bytes[i...].prefix(6)
            let status: UInt8 = i == bytes.startIndex ? (bytes.count <= 6 ? 0 : 1)
                                                     : (i + 6 >= bytes.endIndex ? 3 : 2)
            let data = Array(chunk) + Array(repeating: UInt8(0), count: 6 - chunk.count)
            result.append(UInt32(0x3000 | Int(status) << 4 | chunk.count) << 16
                          | UInt32(data[0]) << 8 | UInt32(data[1]))
            result.append(UInt32(data[2]) << 24 | UInt32(data[3]) << 16
                          | UInt32(data[4]) << 8 | UInt32(data[5]))
        }
        return result
    }

    /// Core MIDI guarantees both words of a SysEx7 UMP arrive in the same packet.
    mutating func consume(_ words: [UInt32], at now: TimeInterval) -> [String] {
        var lines: [String] = []
        guard words.count.isMultiple(of: 2) else { pending = []; return [] }
        for i in stride(from: 0, to: words.count, by: 2) {
            let first = words[i], second = words[i + 1]
            let status = (first >> 20) & 15, count = Int((first >> 16) & 15)
            guard first >> 24 == 0x30, status <= 3, count <= 6 else { pending = []; continue }
            if status == 0 || status == 1 {
                pending = [0xf0]
            } else if pending.isEmpty || now < last || now - last >= 0.250 {
                pending = []
                continue
            }
            let bytes = [UInt8(truncatingIfNeeded: first >> 8), UInt8(truncatingIfNeeded: first),
                         UInt8(truncatingIfNeeded: second >> 24), UInt8(truncatingIfNeeded: second >> 16),
                         UInt8(truncatingIfNeeded: second >> 8), UInt8(truncatingIfNeeded: second)]
            guard bytes.prefix(count).allSatisfy({ $0 < 128 }), pending.count + count <= 100 else {
                pending = []
                continue
            }
            pending.append(contentsOf: bytes.prefix(count))
            last = now
            if status == 0 || status == 3 {
                if let line = RadioProtocol.response(pending + [0xf7]) { lines.append(line) }
                pending = []
            }
        }
        return lines
    }
}
