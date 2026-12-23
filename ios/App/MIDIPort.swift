import CoreMIDI
import Foundation

enum RadioEvent {
    case line(String)
    case disconnected
}

enum RadioFailure: String, Error {
    case busy = "Ya hay un enlace abierto."
    case unavailable = "Conectá un único adaptador LoRaPhone USB MIDI."
    case lost = "Se interrumpió la conexión con el adaptador."
    case invalid = "Solicitud de radio inválida."
}

protocol RadioPort: AnyObject {
    var event: ((RadioEvent) -> Void)? { get set }
    func open() throws
    func write(_ frame: [UInt8]) throws
    func close()
}

/// Only accept one physical Core MIDI device with a paired source and destination on one entity.
struct MIDIAdapter: Equatable {
    let device: MIDIDeviceRef
    let source: MIDIEndpointRef
    let destination: MIDIEndpointRef

    private static func value(_ object: MIDIObjectRef, _ property: CFString) -> String? {
        var value: Unmanaged<CFString>?
        guard MIDIObjectGetStringProperty(object, property, &value) == noErr else { return nil }
        return value?.takeRetainedValue() as String?
    }

    private static func online(_ object: MIDIObjectRef) -> Bool {
        var offline: Int32 = 0
        return object != 0 && (MIDIObjectGetIntegerProperty(object, kMIDIPropertyOffline, &offline) != noErr
            || offline == 0)
    }

    static func find() -> MIDIAdapter? {
        var result: MIDIAdapter?
        for i in 0..<MIDIGetNumberOfDevices() {
            let device = MIDIGetDevice(i)
            guard online(device),
                  value(device, kMIDIPropertyModel) == "LoRaPhone" || value(device, kMIDIPropertyName) == "LoRaPhone"
            else { continue }
            for j in 0..<MIDIDeviceGetNumberOfEntities(device) {
                let entity = MIDIDeviceGetEntity(device, j)
                guard online(entity), MIDIEntityGetNumberOfSources(entity) == 1,
                      MIDIEntityGetNumberOfDestinations(entity) == 1 else { continue }
                let source = MIDIEntityGetSource(entity, 0), destination = MIDIEntityGetDestination(entity, 0)
                guard online(source), online(destination) else { continue }
                if result != nil { return nil }
                result = MIDIAdapter(device: device, source: source, destination: destination)
            }
        }
        return result
    }
}

/// Main-queue owner of a MIDI 1.0 port. Each input callback copies only its bounded UMP words.
final class MIDIRadio: RadioPort {
    var event: ((RadioEvent) -> Void)?
    private var client: MIDIClientRef = 0
    private var input: MIDIPortRef = 0
    private var output: MIDIPortRef = 0
    private var adapter: MIDIAdapter?
    private var generation = 0
    private var decoder = SysEx7()

    func open() throws {
        guard adapter == nil else { throw RadioFailure.busy }
        if client == 0 {
            let status = MIDIClientCreateWithBlock("LoRaPhone" as CFString, &client) { [weak self] _ in
                DispatchQueue.main.async { self?.verifyDevice() }
            }
            guard status == noErr else { throw RadioFailure.unavailable }
        }
        guard let pair = MIDIAdapter.find() else { throw RadioFailure.unavailable }
        generation &+= 1
        let token = generation
        let status = MIDIInputPortCreateWithProtocol(client, "LoRaPhone RX" as CFString, ._1_0, &input) {
            [weak self] events, _ in
            let now = ProcessInfo.processInfo.systemUptime
            for packet in events.unsafeSequence() {
                let words = Array(packet.words().prefix(129))
                DispatchQueue.main.async {
                    guard let self, self.generation == token, self.adapter != nil else { return }
                    for line in self.decoder.consume(words, at: now) { self.event?(.line(line)) }
                }
            }
        }
        guard status == noErr,
              MIDIOutputPortCreate(client, "LoRaPhone TX" as CFString, &output) == noErr,
              MIDIPortConnectSource(input, pair.source, nil) == noErr else {
            close()
            throw RadioFailure.unavailable
        }
        adapter = pair
    }

    private func verifyDevice() {
        if let adapter, adapter != MIDIAdapter.find() {
            close()
            event?(.disconnected)
        }
    }

    static func eventList(for frame: [UInt8]) throws -> MIDIEventList {
        let words = SysEx7.words(frame)
        // NDQ needs 32 UMP words. A stack MIDIEventList holds 64.
        guard !words.isEmpty && words.count <= 64 else { throw RadioFailure.invalid }
        var events = MIDIEventList()
        withUnsafeMutablePointer(to: &events) { list in
            let first = MIDIEventListInit(list, ._1_0)
            _ = MIDIEventListAdd(list, MemoryLayout<MIDIEventList>.size, first, 0, words.count, words)
        }
        guard events.numPackets == 1, events.packet.wordCount == words.count else { throw RadioFailure.invalid }
        return events
    }

    func write(_ frame: [UInt8]) throws {
        guard let pair = adapter else { throw RadioFailure.unavailable }
        var events = try Self.eventList(for: frame)
        guard MIDISendEventList(output, pair.destination, &events) == noErr else { close(); throw RadioFailure.lost }
    }

    func close() {
        generation &+= 1
        if let adapter { MIDIPortDisconnectSource(input, adapter.source) }
        adapter = nil
        if input != 0 { MIDIPortDispose(input); input = 0 }
        if output != 0 { MIDIPortDispose(output); output = 0 }
        decoder = SysEx7()
    }

    deinit {
        close()
        if client != 0 { MIDIClientDispose(client) }
    }
}
