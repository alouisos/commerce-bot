import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyWebhook } from "@/lib/email/events";
import { pauseReason } from "@/lib/email/reputation";

const SECRET = `whsec_${Buffer.from("a-secret").toString("base64")}`;
const NOW = new Date("2026-12-19T10:00:00Z");
const ts = String(NOW.getTime() / 1000);
const sign = (id: string, t: string, body: string, secret = SECRET) =>
  createHmac("sha256", Buffer.from(secret.replace("whsec_", ""), "base64")).update(`${id}.${t}.${body}`).digest("base64");

describe("verifyWebhook", () => {
  const body = '{"type":"email.bounced"}';
  it("accepts a correct v1 signature, also among several", () => {
    const sig = sign("msg_1", ts, body);
    expect(verifyWebhook(body, { id: "msg_1", timestamp: ts, signature: `v1,${sig}` }, SECRET, NOW)).toBe(true);
    expect(verifyWebhook(body, { id: "msg_1", timestamp: ts, signature: `v1,AAAA v1,${sig}` }, SECRET, NOW)).toBe(true);
  });
  it("refuses a changed body, another secret, a missing header or another version", () => {
    const sig = sign("msg_1", ts, body);
    expect(verifyWebhook(`${body} `, { id: "msg_1", timestamp: ts, signature: `v1,${sig}` }, SECRET, NOW)).toBe(false);
    const other = `whsec_${Buffer.from("other").toString("base64")}`;
    expect(verifyWebhook(body, { id: "msg_1", timestamp: ts, signature: `v1,${sig}` }, other, NOW)).toBe(false);
    expect(verifyWebhook(body, { id: null, timestamp: ts, signature: `v1,${sig}` }, SECRET, NOW)).toBe(false);
    expect(verifyWebhook(body, { id: "msg_1", timestamp: ts, signature: `v2,${sig}` }, SECRET, NOW)).toBe(false);
  });
  it("refuses a timestamp more than 5 minutes away (replay)", () => {
    const old = String(NOW.getTime() / 1000 - 301);
    const sig = sign("msg_1", old, body);
    expect(verifyWebhook(body, { id: "msg_1", timestamp: old, signature: `v1,${sig}` }, SECRET, NOW)).toBe(false);
  });
});

describe("pauseReason", () => {
  it("never pauses for one complaint, fewer than 3 bounces, or bounces below 20 sends", () => {
    expect(pauseReason({ sends: 10, bounces: 0, complaints: 1 })).toBeNull();
    expect(pauseReason({ sends: 19, bounces: 5, complaints: 0 })).toBeNull();
    expect(pauseReason({ sends: 0, bounces: 0, complaints: 0 })).toBeNull();
    expect(pauseReason({ sends: 20, bounces: 2, complaints: 0 })).toBeNull();
  });
  it("pauses above 4% bounces from 20 sends, and at 2 complaints above 0.1%", () => {
    expect(pauseReason({ sends: 100, bounces: 4, complaints: 0 })).toBeNull();
    expect(pauseReason({ sends: 100, bounces: 5, complaints: 0 })).toMatch(/5 bounced addresses in 100 emails \(5\.0%\)/);
    expect(pauseReason({ sends: 500, bounces: 0, complaints: 2 })).toMatch(/2 spam complaints/);
    expect(pauseReason({ sends: 3000, bounces: 0, complaints: 2 })).toBeNull();
  });
});
