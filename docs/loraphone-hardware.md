# LoRaPhone on two ESP32-C3s

The host used two instances of the actual JavaScript client and an independent USB serial connection per board. Only the sender was given the plaintext to send. The peer had to assemble and authenticate it with its own copy of the room key. The boards ran the modem at SF6, 812.5 kHz bandwidth, 2441.4 MHz, 32 copies per direction with a separate echo sync word. Board B used the standalone inbox image with SHA-256 b9a32e21bc3459e535f84a4799af6753d24afa412463b4641e6e442fc6fc06f2. Board A used a backwards-compatible C3 development build with the original ping and echo commands.

| Transfer | Fragments echoed | Result | Time to check |
| --- | ---: | --- | ---: |
| A to B, UTF-8 including an emoji | 12/12 | authenticated at B | 6.09 s |
| B to A, UTF-8 including an arrow | 12/12 | authenticated at A | 6.27 s |
| A to B, 233 ASCII bytes | 55/55 | authenticated at B | 24.90 s |
| A to B, receiving client closed | 13/13 | recovered and authenticated after reconnect | — |

The elapsed times include scheduling, the initial listen and a final half-second observation window. For the last test, the host closed B's serial session while B remained powered. A completed the transfer. A fresh B client read 80 stored frames by cursor and authenticated all three A-to-B messages. Power cycling clears the inbox. The ring stores 512 raw frames, enough for nine complete maximum-length messages before accounting for retries or unrelated traffic.

Two isolated Chromium clients also exchanged encrypted UTF-8 messages in opposite directions using the local two-board bridge. Neither POST contained plaintext or the room key. The browser bridge and direct USB are separate paths. A radio echo acknowledges reception by a modem. It does not prove that a human read a message.

The JavaScript serialization matched independently generated Meshtastic protobuf fixtures, including both sides of the 127-byte varint boundary and the 233-byte limit. This is application payload compatibility only. The physical layer, addressing, retransmission protocol and encryption differ from Meshtastic networks.

The bench did not measure range, duty-cycle compliance or performance through a physical phone or an S3 USB adapter.
