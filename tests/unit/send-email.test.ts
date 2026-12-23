import { afterEach, describe, expect, it } from "vitest";
import { applyTestEnv } from "../test-env";

applyTestEnv();
process.env.RESEND_API_KEY = "re_test";
process.env.EMAIL_FROM = "Concierge <notify@concierge.test>";

import { sendEmail } from "@/lib/email";
import { setProviderForTests, type OutgoingEmail } from "@/lib/email/provider";

let sent: OutgoingEmail[] = [];
const capture = () => {
  sent = [];
  setProviderForTests({ send: async (m) => (sent.push(m), { id: "re_1" }) });
};
afterEach(() => setProviderForTests(null));

describe("sendEmail fromName", () => {
  it("keeps EMAIL_FROM without a fromName", async () => {
    capture();
    await sendEmail({ to: "a@b.test", subject: "Hi", text: "Body" });
    expect(sent[0].from).toBe("Concierge <notify@concierge.test>");
    expect(sent[0]).not.toHaveProperty("fromName");
  });

  it("puts the name in front of EMAIL_FROM's address", async () => {
    capture();
    await sendEmail({ to: "a@b.test", subject: "Hi", text: "Body", fromName: "Smile Dental" });
    expect(sent[0].from).toBe('"Smile Dental" <notify@concierge.test>');
  });

  it("drops quotes, backslashes and line breaks from the name", async () => {
    capture();
    await sendEmail({ to: "a@b.test", subject: "Hi", text: "Body", fromName: 'Evil" <x@y>\r\nBcc: z@w\\' });
    expect(sent[0].from).toBe('"Evil <x@y> Bcc: z@w" <notify@concierge.test>');
  });

  it("falls back to EMAIL_FROM when the name is empty after cleaning", async () => {
    capture();
    await sendEmail({ to: "a@b.test", subject: "Hi", text: "Body", fromName: ' "\r\n ' });
    expect(sent[0].from).toBe("Concierge <notify@concierge.test>");
  });
});
