import XCTest
@testable import LoRaPhone

final class RadioProtocolTests: XCTestCase {
    private let envelope = String(repeating: "a0f1", count: 21)

    func testGatewayOnlyDeviceCommands() {
        for command in ["ND?", "NDQ 0 " + envelope, "NDQ 2 " + envelope] {
            let bytes = RadioProtocol.encode(command + "\n")
            XCTAssertEqual(bytes, RadioProtocol.header + Array(command.utf8) + [0xf7])
            XCTAssertLessThanOrEqual(SysEx7.words(bytes ?? []).count, 64)
            XCTAssertNil(RadioProtocol.encode(command))
            XCTAssertNil(RadioProtocol.encode(command + "\r\n"))
            XCTAssertNil(RadioProtocol.encode(command + " \n"))
            XCTAssertNil(RadioProtocol.encode(command + "\n" + command + "\n"))
        }
        for command in ["NDSET G", "NDSET F", "NDSET O 010401 " + String(envelope.prefix(64)),
                        "NDCFG " + envelope, "ND? 1", "NDQ 1 " + envelope, "NDQ 3 " + envelope,
                        "NDQ 00 " + envelope, "NDQ 2  " + envelope, "NDQ 0 " + envelope + "f",
                        "NDQ 2 " + String(envelope.dropFirst()), "NDQ 0 " + envelope.uppercased(),
                        "NDR 0 " + envelope, "NDTIMEOUT"] {
            XCTAssertNil(RadioProtocol.encode(command + "\n"))
        }
    }

    func testCommandsAreRestrictedAndIncludeExactlyOneLineFeed() {
        XCTAssertEqual(RadioProtocol.encode("LORA?\n"), [0xf0, 0x7d, 0x4c, 0x50, 0x4c, 0x4f, 0x52, 0x41, 0x3f, 0xf7])
        XCTAssertEqual(RadioProtocol.encode("\n"), [0xf0, 0x7d, 0x4c, 0x50, 0xf7])
        for cmd in ["LORAINBOX?", "LORAPULL 00000000", "LORAPULL 012abcde", "LORAECHO 1 0",
                    "LORAECHO 1200 0", "LORAPING 0123456789abcdef 0"] {
            XCTAssertNotNil(RadioProtocol.encode(cmd + "\n"), cmd)
            XCTAssertNil(RadioProtocol.encode(cmd), cmd)
        }
        for cmd in ["LORA?\r", "LORA?\nLORA?", "LORAINBOX? ", "LORAPULL 011ABC99", "LORAPULL 0000000",
                    "LORAECHO 0 0", "LORAECHO 02 0", "LORAECHO 1201 0", "LORAECHO 1 1", "LORAECHO +1 0",
                    "LORAPING 0000000000000000 1", "LORAPING 00 0", "¡Hola!", "A\0B"] {
            XCTAssertNil(RadioProtocol.encode(cmd + "\n"), cmd)
        }
    }

    func testRequestEnvelope() {
        XCTAssertEqual(Request(#"{"id":1,"op":"resume"}"#)?.operation, .resume)
        XCTAssertEqual(Request(#"{"id":2,"op":"open"}"#)?.operation, .open)
        XCTAssertEqual(Request(#"{"id":3,"op":"close"}"#)?.operation, .close)
        XCTAssertEqual(Request(#"{"id":4,"op":"write","line":"\n"}"#)?.operation,
                       .write([0xf0, 0x7d, 0x4c, 0x50, 0xf7]))
        XCTAssertEqual(Request(#"{"id":5,"op":"close","line":"\n"}"#)?.operation, .invalid)
        XCTAssertEqual(Request(#"{"id":6,"op":"write","line":"LORA?"}"#)?.operation, .invalid)
        XCTAssertNil(Request(#"{"id":false,"op":"open"}"#))
        XCTAssertNil(Request(#"{"id":0.5,"op":"open"}"#))
        XCTAssertNil(Request(#"{"id":9007199254740992,"op":"open"}"#))
        XCTAssertNil(Request(String(repeating: "a", count: 513)))
        XCTAssertNil(Request(["id": 1, "op": "open"] as [String: Any]))
    }

    private func words(_ reply: String) -> [UInt32] {
        SysEx7.words(RadioProtocol.header + Array(reply.utf8) + [0xf7])
    }

    func testFramingAndSplitUSBResponses() {
        XCTAssertEqual(SysEx7.words(RadioProtocol.encode("\n")!), [0x30037d4c, 0x50000000])
        XCTAssertEqual(SysEx7.words(RadioProtocol.encode("LORA?\n")!),
                       [0x30167d4c, 0x504c4f52, 0x3032413f, 0x00000000])
        var decoder = SysEx7()
        for line in ["LORA 1 SF6 812500 2441400 8", "LORAINBOX 1", "LORANONE",
                     "ND 1 gateway", "ND 1 forwarder", "ND 1 output", "ND 1 unconfigured",
                     "NDR 0 " + envelope, "NDR 1 " + envelope, "NDR 2 " + envelope, "NDTIMEOUT", "ERR node",
                     "LORABUF 00000001 0011223344556677", "LORAREADY", "LORADATA 00001111AAAA2222",
                     "TXFIXEND 32 cycles 532484 for 13312", "LORAEND 8 2 2 0", "ERR command"] {
            let data = words(line)
            XCTAssertEqual(decoder.consume(data, at: 1), [line])
            for split in stride(from: 2, to: data.count, by: 2) {
                XCTAssertEqual(decoder.consume(Array(data[..<split]), at: 2), [])
                XCTAssertEqual(decoder.consume(Array(data[split...]), at: 2.249), [line])
            }
        }
        XCTAssertEqual(decoder.consume(words("LORAREADY") + words("LORANONE"), at: 4), ["LORAREADY", "LORANONE"])
    }

    func testMalformedDroppedAndDecoderRecovers() {
        var decoder = SysEx7()
        for bad in ["LORA?", "LORADATA 123", "LORAINBOX 0", "LORAEND 01 1 1 1", "LORANONE\n",
                    "ND 1 gateway key", "ND 2 gateway", "ND?", "NDCFG", "NDQ 0 " + envelope,
                    "NDR 3 " + envelope, "NDR 2 " + String(envelope.dropFirst()), "NDR 1 " + envelope.uppercased(),
                    "ERR node details", "NDTIMEOUT 2",
                    "TXFIXEND 33 cycles 0 for 13312", "LORABUF 00000000 1234567890abcdef",
                    "LORABUF 00000001 ABCDEFabcdef1234", "LORAEND 4294967296 0 0 0", "ERR other"] {
            XCTAssertEqual(decoder.consume(words(bad), at: 0), [], bad)
        }
        let good = words("LORANONE")
        XCTAssertEqual(decoder.consume(Array(good.prefix(2)), at: 2), [])
        XCTAssertEqual(decoder.consume(Array(good.dropFirst(2)), at: 2.25), [])
        for mask: UInt32 in [0x01000000, 0x00010000, 0x00000001, 0x00400000] {
            var wrong = good
            wrong[0] ^= mask
            XCTAssertEqual(decoder.consume(wrong, at: 3), [])
        }
        XCTAssertEqual(decoder.consume(Array(good.dropLast()), at: 4), [])
        XCTAssertNil(RadioProtocol.response(RadioProtocol.header + Array(repeating: 65, count: 97) + [0xf7]))
        XCTAssertEqual(decoder.consume(good, at: 5), ["LORANONE"])
    }

    func testLocalOriginAndMainFrameOnly() {
        XCTAssertTrue(LocalSite.allows(LocalSite.home))
        XCTAssertTrue(LocalSite.allows(LocalSite.devices))
        XCTAssertTrue(LocalSite.trusted(main: true, scheme: "https", domain: LocalSite.host, port: 443,
                                        url: LocalSite.devices))
        XCTAssertTrue(LocalSite.allows(URL(string: "https://loraphone.invalid/index.html?side=B&demo=1")))
        for url in ["http://loraphone.invalid/index.html", "https://other.invalid/index.html",
                    "https://loraphone.invalid/index.html?side=B&side=A", "https://loraphone.invalid/index.html?token=1",
                    "https://loraphone.invalid:9000/index.html", "https://loraphone.invalid/index.html#fragment",
                    "https://u@loraphone.invalid/index.html", "https://loraphone.invalid/flash.html",
                    "https://loraphone.invalid/devices.html?token=secret", "https://loraphone.invalid/devices.html?side=B",
                    "https://loraphone.invalid/devices.html#key", "https://loraphone.invalid/device-crypto.js",
                    "https://loraphone.invalid/%64evices.html", "file:///index.html", "data:text/html,hi"] {
            XCTAssertFalse(LocalSite.allows(URL(string: url)), url)
        }
        XCTAssertFalse(LocalSite.trusted(main: false, scheme: "https", domain: LocalSite.host, port: 0, url: LocalSite.home))
        XCTAssertFalse(LocalSite.trusted(main: true, scheme: "https", domain: "other.invalid", port: 0, url: LocalSite.home))
        XCTAssertTrue(LocalSite.trusted(main: true, scheme: "https", domain: LocalSite.host, port: 443, url: LocalSite.home))
    }
}
