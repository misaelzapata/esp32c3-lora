# Phone radio simulation

Reliability tests for the direct chat (`loraphone/direct.js`, `wire.js`,
`serial.js`'s command allowlist) between two phones, each with its own C3,
with no boards, ports or network. Node 22 or later, no dependencies.

```sh
node --test tests/phone-radio/*.test.mjs
PHONE_RADIO_SEEDS=30 node --test tests/phone-radio/*.test.mjs   # more seeds
PHONE_RADIO_SEED_BASE=1000 node --test tests/phone-radio/*.test.mjs   # other seeds
```

One test marked `# TODO` exercises a third nearby C3 responding at the same time as the intended receiver. The model treats both echoes as lost. This case is recorded as an unresolved multi-receiver limitation and does not count as a passing test. The phone setup uses one C3 per endpoint.

## Model

| Module | Stands in for |
| --- | --- |
| `sim/clock.mjs` | Virtual time. Every wait goes through one queue, so a run is deterministic. |
| `sim/random.mjs` | Seeded `crypto.getRandomValues`, for transfer numbers and backoff jitter. |
| `sim/air.mjs` | One channel: 32 copies of 4 ms per train, sync word plus two clean copies to decode, half duplex, any overlap corrupts, per-train loss or corruption. |
| `sim/c3.mjs` | Gateway firmware serial contract from `firmware/src/lora_peer.h` and `peer_inbox.h`: `LORA?`, `LORAINBOX?`, `LORAPULL` ring with rollover, background capture and echo, `LORAPING`, `LORAECHO`, foreground cancel on any host line. |
| `sim/usb.mjs` | `Serial` from `serial.js`: allowlist, 96-byte line filter, 32-line queue, read timeout and loss errors, open handshake. Loss with or without board power. |
| `sim/room.mjs` | An envelope with the `CryptoBox` shape that only binds room and direction. Not encryption. |
| `sim/world.mjs` | One world per test; `Phone` mirrors `app.js` and `mobile/native/engine.js`: a new `Direct` per connection, earlier messages kept and their receipt IDs passed as `seenReceiptIds`. |
| `sim/checks.mjs` | Invariants: nothing fabricated, duplicated or reordered; sent implies shown. |

The air model has no capture effect, so simultaneous transmissions always
collide. Timing constants come from the firmware. Real radio loss is not calibrated.


## Repeated loss experiment

```sh
PHONE_RADIO_SEEDS=25 node --test tests/phone-radio/receipts.test.mjs
```

For the 10% independent train-loss scenario, each seed sends four alternating messages of 30, 70, 110 and 150 bytes, with up to 15 seconds of virtual time for an application receipt after the local send. The earlier client with three attempts per fragment and two per receipt fragment returned 50 simulated application receipts, 33 radio-only sends and 17 unconfirmed transfers. With up to five attempts after the first text fragment, four attempts per receipt fragment and handling of a missed final echo, the same seeds yielded **93 application receipts, 4 radio-only sends and 3 unconfirmed transfers**. The simulator substitutes a fake room for speed. Separate tests in `loraphone/tests` use Web Crypto. These figures describe the model only.

## Prueba de pérdidas simuladas

Con 25 semillas y cuatro mensajes por semilla, el modelo con 10 % de pérdida independiente por transmisión pasó de 50 a 93 confirmaciones de aplicación sobre 100 mensajes. Los otros siete fueron cuatro envíos con eco de placa y tres sin confirmar. Los intentos se limitan por fragmento. La prueba usa una sala simulada. Las pruebas con Web Crypto se ejecutan por separado. Estos datos no miden el alcance ni la fiabilidad en campo.
