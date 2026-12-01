"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import Navbar from "../../components/Navbar";
import DatePicker from "../../components/DatePicker";
import FulfillmentChoice from "../../components/FulfillmentChoice";
import { generatePickupTimes, formatPickupTime } from "../../lib/pickupTimes";
import { FREQUENCIES, deliveryDates, describeSchedule } from "../../lib/schedule";

const MIN_NOTICE_HOURS = 48;
const PREPAY_COUNTS = [4, 6, 8, 12, 13, 26, 52];
const money = (cents) => `$${(cents / 100).toFixed(2)}`;

function toDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function toTimeValue(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function shortDate(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function parseOptions(p) {
  try {
    return p?.options ? JSON.parse(p.options) : null;
  } catch (e) {
    return null;
  }
}

function SubscribeForm() {
  const params = useSearchParams();
  const [products, setProducts] = useState(null);
  const [productId, setProductId] = useState(params.get("product") || "");
  const [choice, setChoice] = useState("");
  const [qty, setQty] = useState(1);
  const [frequency, setFrequency] = useState("monthly");
  const [startDate, setStartDate] = useState(null);
  const [time, setTime] = useState("");
  const [fulfillment, setFulfillment] = useState({ fulfillment: "pickup", address: "", verified: false });
  const [plan, setPlan] = useState("ongoing");
  const [deliveries, setDeliveries] = useState(12);
  const [isGift, setIsGift] = useState(false);
  const [recipient, setRecipient] = useState({ name: "", phone: "", email: "", message: "" });
  const [blocked, setBlocked] = useState(new Set());
  const [hours, setHours] = useState({ pickup_start: "08:00", pickup_end: "18:00", pickup_interval_minutes: 30 });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetch("/api/products")
      .then((r) => r.json())
      .then((rows) => setProducts(rows.filter((p) => p.subscribable && p.available && !p.hidden)))
      .catch(() => setProducts([]));
    fetch("/api/blocked-dates")
      .then((r) => r.json())
      .then((rows) => setBlocked(new Set(rows.map((b) => b.date))))
      .catch(() => {});
    fetch("/api/settings")
      .then((r) => r.json())
      .then(setHours)
      .catch(() => {});
  }, []);

  const product = products?.find((p) => p.id === productId) || null;
  const group = parseOptions(product);
  useEffect(() => {
    setChoice(group?.choices?.[0]?.label || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId]);

  const chosen = group?.choices?.find((c) => c.label === choice);
  const unit = product ? product.price_cents + (chosen?.price_delta_cents || 0) : 0;
  const subtotal = unit * qty;
  const tax = Math.round(subtotal * 0.07);
  const isDelivery = fulfillment.fulfillment === "delivery";
  const perDelivery = subtotal + tax + (isDelivery ? 800 : 0);
  const word = isDelivery ? "delivery" : "pickup";

  const cutoff = new Date(Date.now() + MIN_NOTICE_HOURS * 3600 * 1000);
  const cutoffKey = toDateKey(cutoff);
  const allTimes = generatePickupTimes(hours.pickup_start, hours.pickup_end, hours.pickup_interval_minutes);
  const times = startDate === cutoffKey ? allTimes.filter((t) => t.value >= toTimeValue(cutoff)) : allTimes;
  const preview = useMemo(
    () => (startDate ? deliveryDates(startDate, frequency, plan === "prepaid" ? deliveries : 4) : []),
    [startDate, frequency, plan, deliveries]
  );

  async function submit() {
    setError("");
    if (!product) return setError("Choose what you'd like.");
    if (!startDate || !time) return setError(`Choose the first ${word} date and time.`);
    if (isDelivery && !fulfillment.verified) return setError("Enter a delivery address within 5 miles of Alpine, or choose pickup.");
    if (plan === "prepaid" && isGift && !recipient.name.trim()) return setError("Add the name of the person receiving the gift.");
    setLoading(true);
    try {
      const res = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          product_id: product.id,
          choice_value: group ? choice : null,
          qty,
          frequency,
          start_date: startDate,
          pickup_time: time,
          fulfillment: fulfillment.fulfillment,
          delivery_address: isDelivery ? fulfillment.address : "",
          plan,
          deliveries,
          is_gift: plan === "prepaid" && isGift,
          recipient_name: isGift ? recipient.name : "",
          recipient_phone: isGift ? recipient.phone : "",
          recipient_email: isGift ? recipient.email : "",
          gift_message: isGift ? recipient.message : "",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Something went wrong. Please try again.");
        setLoading(false);
        return;
      }
      window.location.href = data.url;
    } catch (e) {
      setError("Couldn't reach checkout. Check your connection and try again.");
      setLoading(false);
    }
  }

  if (products === null) return <p style={{ marginTop: "24px" }}>Loading…</p>;
  if (products.length === 0) {
    return <div className="empty-state">Subscriptions are coming soon. Check back shortly.</div>;
  }

  return (
    <>
      <div className="card">
        <h2>1. What would you like?</h2>
        <div className="field">
          <label htmlFor="sub-product">Item</label>
          <select id="sub-product" value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">Choose…</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {money(p.price_cents)}
              </option>
            ))}
          </select>
        </div>
        {group ? (
          <div className="field">
            <label htmlFor="sub-choice">{group.label}</label>
            <select id="sub-choice" value={choice} onChange={(e) => setChoice(e.target.value)}>
              {group.choices.map((c) => (
                <option key={c.label} value={c.label}>
                  {c.label}
                  {c.price_delta_cents ? ` (${c.price_delta_cents > 0 ? "+" : "-"}${money(Math.abs(c.price_delta_cents))})` : ""}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="field" style={{ maxWidth: "160px" }}>
          <label htmlFor="sub-qty">How many each time</label>
          <select id="sub-qty" value={qty} onChange={(e) => setQty(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="card">
        <h2>2. How often?</h2>
        <div className="choice-row">
          {Object.entries(FREQUENCIES).map(([key, f]) => (
            <button key={key} type="button" className="choice-pill" aria-pressed={frequency === key} onClick={() => setFrequency(key)}>
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        <h2>3. Pickup or delivery</h2>
        <FulfillmentChoice value={fulfillment} onChange={setFulfillment} />
        <h2 style={{ marginTop: "8px" }}>First {word}</h2>
        <p className="hint-text" style={{ marginTop: "-6px", marginBottom: "10px" }}>
          The day you pick sets the weekday for every {word}. We need at least 48 hours&rsquo; notice.
        </p>
        <DatePicker
          selected={startDate}
          onSelect={setStartDate}
          disabledDates={blocked}
          blockedDates={blocked}
          minDateKey={cutoffKey}
          monthsAhead={2}
        />
        <div className="field" style={{ marginTop: "16px", maxWidth: "220px" }}>
          <label htmlFor="sub-time">{isDelivery ? "Delivery time (about)" : "Pickup time"}</label>
          <select id="sub-time" value={time} onChange={(e) => setTime(e.target.value)} disabled={!startDate}>
            <option value="">Choose a time…</option>
            {times.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        {startDate ? (
          <p className="pickup-summary">
            <strong>
              {describeSchedule(startDate, frequency)}
              {time ? ` at ${formatPickupTime(time)}` : ""}
            </strong>
            : {preview.slice(0, 4).map(shortDate).join(", ")}
            {preview.length > 4 ? `, … ${shortDate(preview[preview.length - 1])}` : ", …"}
          </p>
        ) : null}
      </div>

      <div className="card">
        <h2>4. How to pay</h2>
        <div className="choice-row">
          <button type="button" className="choice-pill" aria-pressed={plan === "ongoing"} onClick={() => setPlan("ongoing")}>
            Pay as you go
          </button>
          <button type="button" className="choice-pill" aria-pressed={plan === "prepaid"} onClick={() => setPlan("prepaid")}>
            Prepay or give as a gift
          </button>
        </div>
        {plan === "ongoing" ? (
          <p className="hint-text">
            Your card is charged {money(perDelivery)} before each {word}. Contact us any time to skip, change or cancel.
          </p>
        ) : (
          <>
            <div className="field" style={{ maxWidth: "220px" }}>
              <label htmlFor="sub-count">Number of {word === "delivery" ? "deliveries" : "pickups"}</label>
              <select id="sub-count" value={deliveries} onChange={(e) => setDeliveries(Number(e.target.value))}>
                {PREPAY_COUNTS.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="availability-toggle">
                <input type="checkbox" checked={isGift} onChange={(e) => setIsGift(e.target.checked)} />
                This is a gift for someone else
              </label>
            </div>
            {isGift ? (
              <>
                <div className="field">
                  <label htmlFor="gift-name">Their name</label>
                  <input id="gift-name" type="text" value={recipient.name} onChange={(e) => setRecipient({ ...recipient, name: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="gift-phone">Their phone (so we can reach them)</label>
                  <input id="gift-phone" type="text" inputMode="tel" value={recipient.phone} onChange={(e) => setRecipient({ ...recipient, phone: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="gift-email">Their email (optional)</label>
                  <input id="gift-email" type="text" inputMode="email" value={recipient.email} onChange={(e) => setRecipient({ ...recipient, email: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="gift-message">Gift message (optional)</label>
                  <textarea id="gift-message" maxLength={300} rows={3} value={recipient.message} onChange={(e) => setRecipient({ ...recipient, message: e.target.value })} />
                </div>
                {isDelivery ? null : (
                  <p className="hint-text">For a gift, you may want delivery to their address above.</p>
                )}
              </>
            ) : null}
          </>
        )}
      </div>

      <div className="cart-summary" style={{ flexDirection: "column", alignItems: "stretch", gap: "6px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.95rem", color: "rgba(38,55,42,0.75)" }}>
          <span>Each {word}: {qty} × {product ? product.name : "item"}{chosen ? ` — ${chosen.label}` : ""}</span>
          <span>{money(subtotal)}</span>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.95rem", color: "rgba(38,55,42,0.75)" }}>
          <span>Sales tax (7%)</span>
          <span>{money(tax)}</span>
        </div>
        {isDelivery ? (
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.95rem", color: "rgba(38,55,42,0.75)" }}>
            <span>Delivery</span>
            <span>$8.00</span>
          </div>
        ) : null}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "6px", gap: "12px", flexWrap: "wrap" }}>
          <span className="cart-total">
            {plan === "prepaid" ? `Total for ${deliveries}: ${money(perDelivery * deliveries)}` : `${money(perDelivery)} each time`}
          </span>
          <button className="btn btn-primary" onClick={submit} disabled={loading}>
            {loading ? "Redirecting to Stripe…" : plan === "prepaid" ? "Pay with Stripe" : "Subscribe with Stripe"}
          </button>
        </div>
      </div>
      {error ? <p className="error-text">{error}</p> : null}
    </>
  );
}

export default function SubscribePage() {
  return (
    <>
      <Navbar />
      <div className="container subscribe-page">
        <div className="page-header">
          <h1>Subscriptions &amp; gifts</h1>
        </div>
        <p className="shop-sub">
          Fresh bread on a schedule: every week, every 2 weeks or every 4 weeks. Pay as you go, or prepay a set number as a gift. Pick up in Alpine, or get it delivered within 5 miles for $8.
        </p>
        <Suspense fallback={null}>
          <SubscribeForm />
        </Suspense>
      </div>
    </>
  );
}
