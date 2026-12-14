import { describe, expect, it } from "vitest";
import { verifyRelayPaymentEvents } from "./relay-events.js";

const review = {
  contractAddress: "vault",
  signer: "card",
  target: "merchant",
  amount: "42000",
  paymentId: "a".repeat(64),
  route: ["relay3", "relay1", "relay0", "relay4", "relay2"],
  routeSlots: [3, 1, 0, 4, 2],
};

function transferEvents() {
  return review.route.map((relay, index) => {
    const next = review.route[index + 1];
    return {
      type: "wasm-ipi_payment_relay",
      attributes: Object.entries({
        _contract_address: relay,
        action: next ? "relay_forward" : "relay_deliver",
        payment_id: review.paymentId,
        vault: review.contractAddress,
        controller: review.signer,
        relay,
        slot: String(review.routeSlots[index]),
        next: next ?? review.target,
        recipient: review.target,
        amount: review.amount,
        denom: "aipi",
        remaining_hops: String(4 - index),
      }).map(([key, value]) => ({ key, value })),
    };
  });
}

function encode(events: ReturnType<typeof transferEvents>, padded = true) {
  function base64(text: string) {
    const value = Buffer.from(text).toString("base64");
    return padded ? value : value.replace(/=+$/, "");
  }
  return events.map(({ type, attributes }) => ({
    type,
    attributes: attributes.map(({ key, value }) => ({ key: base64(key), value: base64(value) })),
  }));
}

describe("public payment relay confirmations", () => {
  it("preserves plain aipi and verifies all slots even if events arrive out of order", () => {
    const events = transferEvents().reverse();
    verifyRelayPaymentEvents([{ type: "execute", attributes: [] }, ...events], review);
    for (const event of events) {
      event.type = "ipi_payment_relay";
      event.attributes = event.attributes.filter((attr) => attr.key !== "_contract_address");
    }
    verifyRelayPaymentEvents(events, review);
  });

  it("accepts encoded REST events with and without padding", () => {
    for (const padded of [true, false]) verifyRelayPaymentEvents(encode(transferEvents(), padded), review);
  });

  it.each([
    ["action", "relay_deliver"], ["remaining_hops", "0"], ["_contract_address", review.route[0]],
    ["next", review.target], ["recipient", review.signer], ["slot", "0"], ["controller", review.target],
    ["amount", "42001"], ["payment_id", "b".repeat(64)], ["vault", review.signer], ["denom", "j*b"],
  ])("rejects an incorrect %s with either encoding", (name, value) => {
    const events = transferEvents();
    events[1].attributes.find(({ key }) => key === name)!.value = value;
    for (const rows of [events, encode(events)]) expect(() => verifyRelayPaymentEvents(rows, review)).toThrow();
  });

  it("rejects duplicate fields and ambiguous encodings", () => {
    const events = transferEvents();
    events[1].attributes.push({ key: "slot", value: "1" });
    for (const rows of [events, encode(events)]) expect(() => verifyRelayPaymentEvents(rows, review)).toThrow(/duplicate/);
    const mixed = transferEvents();
    mixed[1].attributes[1] = encode(mixed)[1].attributes[1];
    expect(() => verifyRelayPaymentEvents(mixed, review)).toThrow(/Mixed/);
    const malformed = encode(transferEvents());
    malformed[1].attributes[1].value += "=";
    expect(() => verifyRelayPaymentEvents(malformed, review)).toThrow();
  });

  it("ties every slot to the reviewed address and requires all five relay events", () => {
    const events = transferEvents();
    expect(() => verifyRelayPaymentEvents(events, { ...review, routeSlots: [1, 3, 0, 4, 2] })).toThrow();
    expect(() => verifyRelayPaymentEvents(events, { ...review, routeSlots: [3, 3, 0, 4, 2] })).toThrow();
    expect(() => verifyRelayPaymentEvents(events.slice(1), review)).toThrow();
    expect(() => verifyRelayPaymentEvents([...events, events[0]], review)).toThrow();
    events[4].type = "other-ipi_payment_relay";
    expect(() => verifyRelayPaymentEvents(events, review)).toThrow();
  });
});
