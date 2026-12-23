"use client";

import { useEffect, useState } from "react";

type Lamp = "ok" | "warn" | "crit";
type Item = {
  id: string;
  label: string;
  lamp?: { tone: Lamp; text: string } | null;
};

const DOMAIN_LAMP: Record<string, Item["lamp"]> = {
  pending: { tone: "warn", text: "waiting for DNS" },
  verified: { tone: "ok", text: "verified" },
  failed: { tone: "crit", text: "check failed" },
};

/** Every card on the page, in order. */
const IDS = [
  "bookings",
  "website",
  "widget",
  "button-image",
  "email",
  "sending-domain",
  "buyer-emails",
  "sales-tracking",
  "delete",
];

/**
 * The settings page's own index: grouped links to each card. A rail beside the cards on wide screens
 * (the card in view is marked), a scrolling strip above them on narrow ones.
 */
export function SettingsNav({
  domainStatus,
  store,
  booking = false,
}: {
  booking?: boolean;
  domainStatus: "none" | "pending" | "verified" | "failed";
  store: "connected" | "failing" | null;
}) {
  type Group = { label: string; items: Item[] };
  const groups: Group[] = [
    {
      label: "Website",
      items: [
        { id: "bookings", label: "Appointment requests" },
        { id: "website", label: "Name and address" },
      ],
    },
    ...(booking
      ? []
      : ([
          {
            label: "Chat widget",
            items: [
              { id: "widget", label: "Bot and greetings" },
              { id: "button-image", label: "Chat button image" },
            ],
          },
          {
            label: "Email",
            items: [
              { id: "email", label: "Email & privacy" },
              {
                id: "sending-domain",
                label: "Sending domain",
                lamp: DOMAIN_LAMP[domainStatus] ?? null,
              },
              { id: "buyer-emails", label: "Buyer emails" },
            ],
          },
          {
            label: "Store",
            items: [
              {
                id: "sales-tracking",
                label: "Sales tracking",
                lamp:
                  store === "connected"
                    ? { tone: "ok", text: "connected" }
                    : store === "failing"
                      ? { tone: "crit", text: "failing" }
                      : null,
              },
            ],
          },
        ] as Group[])),
    {
      label: "Danger zone",
      items: [{ id: "delete", label: "Delete website" }],
    },
  ];
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      // The current card is the last one whose top has reached the top of the screen.
      const line = Math.min(window.innerHeight * 0.3, 140);
      let found = IDS[0];
      for (const id of IDS) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= line) found = id;
      }
      setCurrent(found);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <nav aria-label="Settings sections" className="settings-nav">
      {groups.map((g) => (
        <div key={g.label} className="settings-nav-group">
          <p className="settings-nav-label">{g.label}</p>
          <ul>
            {g.items.map((i) => (
              <li key={i.id}>
                <a
                  href={`#${i.id}`}
                  aria-current={current === i.id ? "true" : undefined}
                >
                  <span>{i.label}</span>
                  {i.lamp && (
                    <>
                      <span
                        className={`lamp lamp-${i.lamp.tone}`}
                        aria-hidden="true"
                      />
                      <span className="sr-only">({i.lamp.text})</span>
                    </>
                  )}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}
