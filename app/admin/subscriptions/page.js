"use client";

import { useEffect, useState } from "react";
import { formatPickupTime } from "../../../lib/pickupTimes";
import { describeSchedule } from "../../../lib/schedule";

function formatDate(key) {
  if (!key) return "";
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export default function AdminSubscriptionsPage() {
  const [subs, setSubs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showEnded, setShowEnded] = useState(false);

  async function load() {
    setLoading(true);
    const res = await fetch("/api/subscriptions");
    setSubs(res.ok ? await res.json() : []);
    setLoading(false);
  }

  useEffect(() => {
    load();
  }, []);

  async function cancel(sub) {
    const who = sub.recipient_name || sub.customer_name || sub.customer_email || "this customer";
    const message =
      sub.kind === "ongoing"
        ? `Cancel ${who}'s subscription? Their card won't be charged again. Orders already on your calendar stay until you cancel them.`
        : `Mark ${who}'s prepaid plan as ended? This doesn't refund anything (do that in Stripe) and doesn't remove the orders already on your calendar.`;
    if (!window.confirm(message)) return;
    const res = await fetch("/api/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: sub.id, action: "cancel" }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      alert(data.error || "That didn't work. Please try again.");
    }
    load();
  }

  const active = subs.filter((s) => s.status !== "cancelled");
  const visible = showEnded ? subs : active;

  return (
    <div className="admin-shell">
      <header className="admin-header">
        <div className="container">
          <span style={{ fontFamily: "var(--font-display)", fontSize: "1.3rem" }}>Alpine Bakery — Subscriptions</span>
          <div style={{ display: "flex", gap: "16px", alignItems: "center" }}>
            <a href="/admin/orders" style={{ color: "var(--snowcap)", fontSize: "0.9rem" }}>Orders</a>
            <a href="/admin" style={{ color: "var(--snowcap)", fontSize: "0.9rem" }}>Products</a>
          </div>
        </div>
      </header>
      <main className="admin-main">
        <div className="container">
          <div className="card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
              <h2 style={{ margin: 0 }}>{showEnded ? "All subscriptions" : `Active subscriptions (${active.length})`}</h2>
              <button className="link-btn" onClick={() => setShowEnded((v) => !v)}>
                {showEnded ? "Show active only" : "Show ended too"}
              </button>
            </div>
            <p style={{ opacity: 0.75, fontSize: "0.9rem" }}>
              Each delivery shows up as its own order on the Orders page. Ongoing subscriptions add the next order each time the customer&rsquo;s card is charged. Prepaid and gift plans put every date on the calendar when they&rsquo;re bought.
            </p>
            {loading ? (
              <p>Loading…</p>
            ) : visible.length === 0 ? (
              <p>No subscriptions yet.</p>
            ) : (
              <div className="admin-product-list">
                {visible.map((s) => (
                  <div key={s.id} className="admin-product-row" style={{ flexDirection: "column", alignItems: "stretch", gap: "6px", opacity: s.status === "cancelled" ? 0.55 : 1 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                      <div className="name">
                        {s.quantity} × {s.item_description}
                        {s.status === "cancelled" ? " (ended)" : ""}
                      </div>
                      {s.status !== "cancelled" ? (
                        <button className="link-btn" onClick={() => cancel(s)}>
                          {s.kind === "ongoing" ? "Cancel subscription" : "Mark ended"}
                        </button>
                      ) : null}
                    </div>
                    <div className="price">
                      {describeSchedule(s.start_date, s.frequency)} at {formatPickupTime(s.pickup_time)} ·{" "}
                      {s.fulfillment === "delivery" ? `Delivery to ${s.delivery_address}` : "Pickup"} · $
                      {(s.per_delivery_cents / 100).toFixed(2)} each
                    </div>
                    <div className="price">
                      {s.kind === "ongoing"
                        ? `Charged before each one · ${s.deliveries_made} so far · next ${formatDate(s.next_date)}`
                        : `Prepaid ${s.deliveries_total} · ${formatDate(s.start_date)} onward`}
                    </div>
                    <div className="price">
                      {s.recipient_name ? (
                        <>
                          Gift for <strong>{s.recipient_name}</strong> {s.recipient_phone || ""} {s.recipient_email || ""} · from{" "}
                        </>
                      ) : null}
                      {s.customer_name || ""} {s.customer_email ? <a href={`mailto:${s.customer_email}`}>{s.customer_email}</a> : null}{" "}
                      {s.customer_phone ? <a href={`tel:${s.customer_phone}`}>{s.customer_phone}</a> : null}
                    </div>
                    {s.gift_message ? <div className="price">Message: &ldquo;{s.gift_message}&rdquo;</div> : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
