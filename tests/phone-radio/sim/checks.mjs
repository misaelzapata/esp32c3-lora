// Conversation invariants shared by every scenario.
import assert from 'node:assert/strict';

// Unique synthetic text of an exact UTF-8 size.
export function text(label, bytes = label.length) {
  return (label + '-' + 'x'.repeat(Math.max(0, bytes))).slice(0, Math.max(bytes, label.length));
}

// Nothing appears that the other phone did not send, nothing appears twice,
// and inbound order follows the order the other phone sent it.
export function assertClean(world, ...phones) {
  for (const phone of phones) {
    const peer = phones.find(other => other !== phone && other.side !== phone.side);
    const inbound = phone.inbound().map(m => m.text);
    assert.equal(new Set(inbound).size, inbound.length, `duplicate on ${phone.side}\n${world.recent()}`);
    if (!peer) continue;
    const sent = peer.outbound().map(m => m.text);
    for (const t of inbound) assert(sent.includes(t), `${phone.side} shows text never sent: ${t}\n${world.recent()}`);
    const order = inbound.map(t => sent.indexOf(t));
    assert.deepEqual(order, [...order].sort((x, y) => x - y), `out of order on ${phone.side}`);
  }
}

// Every message the sender reports as sent or delivered is shown by the receiver.
export function assertSentArrived(world, sender, receiver) {
  const shown = new Set(receiver.inbound().map(m => m.text));
  for (const m of sender.outbound()) {
    if (m.status === 'sent' || m.status === 'delivered') {
      assert(shown.has(m.text), `${sender.side} reports ${m.status} but ${receiver.side} never showed it\n${world.recent()}`);
    }
  }
}

// Wait until a phone has no job, then return its last message.
export async function finish(world, phone, limit = 120000) {
  await world.until(() => !phone.connected || phone.idle(), limit);
  return phone.outbound().at(-1);
}

// The sender saw every echo. With receipts the status may already be delivered.
export function assertSent(message, note) {
  assert(message && ['sent', 'delivered'].includes(message.status), `${note ?? 'expected sent'}: ${message?.status}`);
}
