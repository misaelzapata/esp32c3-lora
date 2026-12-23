"""Check the actual S3 USB descriptors in the linked ELF. Requires ESP-IDF's pyelftools."""
from pathlib import Path
import struct
import sys
from elftools.elf.elffile import ELFFile


def check(elf):
    def symbol(name):
        sym, = elf.get_section_by_name(".symtab").get_symbol_by_name(name)
        section = elf.get_section(sym["st_shndx"])
        offset = sym["st_value"] - section["sh_addr"]
        return section.data()[offset:offset + sym["st_size"]]

    def string_at(address):
        for section in elf.iter_sections():
            offset = address - section["sh_addr"]
            if 0 <= offset < section["sh_size"]:
                return section.data()[offset:].split(b"\0", 1)[0]
        raise ValueError("missing string")

    assert elf["e_machine"] == "EM_XTENSA"
    device = symbol("usb_device")
    assert len(device) == 18 and device[:2] == bytes([18, 1]) and device[17] == 1
    strings = struct.unpack("<III", symbol("strings"))
    assert string_at(strings[device[15]]) == b"LoRaPhone"
    assert device[16] == 0  # No serial number or chip identifier.
    config = symbol("configuration")
    assert int.from_bytes(config[2:4], "little") == len(config)
    parts = []
    while config:
        assert 2 <= config[0] <= len(config)
        parts.append(config[:config[0]])
        config = config[config[0]:]
    assert len(parts) == 13 and parts[0][4] == 2
    assert parts[1][4:8] == bytes([0, 1, 1, 0])  # Audio Control.
    assert parts[3][4:8] == bytes([2, 1, 3, 0])  # MIDI Streaming.
    assert parts[4][1:5] == bytes([0x24, 1, 0, 1])  # MIDI 1.0.
    assert all(string_at(strings[jack[-1]]) == b"LoRaPhone" for jack in parts[5:9])
    for endpoint, address, jack_id in ((9, 0x01, 1), (11, 0x81, 3)):
        assert parts[endpoint][1:6] == bytes([5, address, 2, 64, 0])
        assert parts[endpoint + 1] == bytes([5, 0x25, 1, 1, jack_id])
    print("OK: LoRaPhone, USB MIDI 1.0, cable 0, one 64-byte bulk OUT and one 64-byte bulk IN")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O so checks are enabled")
    default = Path(__file__).resolve().parents[2] / "build/adapter/idf/loraphone_adapter.elf"
    with (Path(sys.argv[1]) if len(sys.argv) > 1 else default).open("rb") as source:
        check(ELFFile(source))
