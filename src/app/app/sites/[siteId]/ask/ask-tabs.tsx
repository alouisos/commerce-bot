import Link from "next/link";

/** The Ask section's two tabs. */
export function AskTabs({ siteId, current }: { siteId: string; current: "insights" | "test" }) {
  const tabs = [
    { id: "insights", label: "Conversation insights", href: `/app/sites/${siteId}/ask` },
    { id: "test", label: "Test the assistant", href: `/app/sites/${siteId}/ask/test` },
  ] as const;
  return (
    <nav aria-label="Ask" className="tabs">
      {tabs.map((t) => (
        <Link key={t.id} href={t.href} aria-current={t.id === current ? "page" : undefined}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
