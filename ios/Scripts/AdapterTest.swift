// Compile with the real ESP32-S3 C parser via test-adapter.sh. No MIDI I/O is opened.
import Foundation
import CoreMIDI

@main
enum AdapterTest {
    static func bytes(_ packets: [UInt8], _ count: Int) -> [UInt8] {
        var frame: [UInt8] = []
        for i in 0..<count {
            let cin = Int(packets[i * 4])
            precondition((4...7).contains(cin))
            let used = cin == 4 ? 3 : cin - 4
            frame.append(contentsOf: packets[(i * 4 + 1)...(i * 4 + used)])
        }
        return frame
    }

    static func main() {
        var packets = Array(repeating: UInt8(0), count: 4 * ((Int(LP_MAX) + 7) / 3))
        var decoded = Array(repeating: CChar(0), count: Int(LP_MAX + 1))
        let envelope = String(repeating: "a0f1", count: 21)
        let commands = ["ND?", "NDQ 0 " + envelope, "NDQ 2 " + envelope,
                        "", "LORA?", "LORAINBOX?", "LORAPULL 00000000", "LORAPULL abcdef12",
                        "LORAPING 0123456789abcdef 0"] + (1...1200).map { "LORAECHO \($0) 0" }
        for command in commands {
            let count = lp_pack(command, command.utf8.count, &packets)
            precondition(count > 0)
            precondition(RadioProtocol.encode(command + "\n") == bytes(packets, count))
            let frame = bytes(packets, count)
            let words = SysEx7.words(frame)
            let events = try! MIDIRadio.eventList(for: frame)
            let transmitted = withUnsafePointer(to: events) { list in
                list.unsafeSequence().flatMap { Array($0.words()) }
            }
            precondition(transmitted == words)
            if command.hasPrefix("NDQ ") { precondition(count == 32 && words.count == 32) }
            var parser = lp_midi_t()
            var used = 0
            for i in 0..<count {
                let event = Array(packets[(4 * i)..<(4 * i + 4)])
                used = lp_midi_packet(&parser, event, UInt32(i), &decoded)
            }
            precondition(used == command.utf8.count + 1)
            precondition(decoded.prefix(used).map { UInt8(bitPattern: $0) } == Array((command + "\n").utf8))
        }
        let replies = ["ND 1 gateway", "ND 1 output", "ND 1 forwarder", "ND 1 unconfigured",
                       "NDR 0 " + envelope, "NDR 1 " + envelope, "NDR 2 " + envelope, "NDTIMEOUT", "ERR node",
                       "LORA 1 SF6 812500 2441400 8", "LORAREADY", "LORAINBOX 1", "LORANONE",
                       "LORABUF 00000001 0000111122223333", "LORADATA 0123456789abcdef",
                       "TXFIXEND 32 cycles 1234 for 13312", "LORAEND 100 2 2 0", "ERR busy",
                       "ERR command", "ERR memory", "ERR args", "ERR stopped", "ERR command_length"]
        for line in replies {
            var parser = lp_uart_t()
            var count = 0
            for b in (line + "\n").utf8 { count = lp_uart_byte(&parser, b, &packets) }
            precondition(count > 0)
            var midi = SysEx7()
            let words = SysEx7.words(bytes(packets, count))
            precondition(midi.consume(words, at: 1.0) == [line])
        }
        print("Swift ↔ S3 parser passed for \(commands.count) commands and \(replies.count) responses.")
    }
}
