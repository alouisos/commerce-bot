import { redirect } from "next/navigation";
import { relativeTime } from "@/lib/format";
import { listBookings } from "@/lib/bookings/list";
import { DeletePersonForm } from "../emails/delete-person-form";
import { loadSite } from "../load-site";

const CLINIC_EMAIL = {
  sent: "Sent",
  pending: "Sending…",
  failed: "Not delivered to everyone",
} as const;

export default async function BookingsPage({ params }: PageProps<"/app/sites/[siteId]/bookings">) {
  const { siteId } = await params;
  // requireUser + requireSiteAccess (404 otherwise), checked here and not only in the layout.
  const site = await loadSite(siteId);
  if (site.purpose !== "booking") redirect(`/app/sites/${site.id}/overview`);
  const rows = await listBookings(site.id);
  const now = new Date();

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-2xl">Bookings</h2>
      <p className="max-w-[72ch] text-sm text-ink-muted">
        Appointment requests from the form on your website. Call the visitor to agree a time; nothing is booked until you do. Newest first.
      </p>
      {rows.length === 0 ? (
        <p className="notice">No appointment requests yet.</p>
      ) : (
        <div className="panel table-wrap table-stack">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Name</th>
                <th>Phone</th>
                <th>Email</th>
                <th>Best time</th>
                <th>Clinic email</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id}>
                  <td data-label="When" className="whitespace-nowrap text-ink-muted">
                    <time dateTime={b.createdAt.toISOString()}>{relativeTime(b.createdAt, now)}</time>
                  </td>
                  <td className="stack-lead break-words font-medium">{b.name}</td>
                  <td data-label="Phone" className="whitespace-nowrap">
                    <a href={`tel:${b.phone.replace(/[^0-9+]/g, "")}`}>{b.phone}</a>
                  </td>
                  <td data-label="Email" className="break-words">
                    {b.email}
                  </td>
                  <td data-label="Best time" className="text-ink-muted">
                    {b.bestTime || "—"}
                  </td>
                  <td data-label="Clinic email" className="whitespace-nowrap text-ink-muted">
                    {CLINIC_EMAIL[b.clinicEmailStatus]}
                  </td>
                  <td>
                    <DeletePersonForm siteId={site.id} email={b.email} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
