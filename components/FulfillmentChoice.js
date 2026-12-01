"use client";

import { useState } from "react";

// Pickup or $8 local delivery, with a live check that the address is
// within the delivery area. `value` = { fulfillment, address, verified }.
export default function FulfillmentChoice({ value, onChange }) {
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState(null);

  async function check(address) {
    if (!address || address.trim().length < 6) return;
    setChecking(true);
    setMessage(null);
    try {
      const res = await fetch("/api/delivery-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address }),
      });
      const data = await res.json();
      if (data.ok) {
        setMessage({ ok: true, text: `We deliver there (about ${data.miles} miles from the bakery).` });
        onChange({ fulfillment: "delivery", address, verified: true });
      } else {
        setMessage({ ok: false, text: data.error });
        onChange({ fulfillment: "delivery", address, verified: false });
      }
    } catch (e) {
      setMessage({ ok: false, text: "Couldn't check that address. Try again." });
    }
    setChecking(false);
  }

  return (
    <div>
      <div className="choice-row" role="group" aria-label="Pickup or delivery">
        <button
          type="button"
          className="choice-pill"
          aria-pressed={value.fulfillment !== "delivery"}
          onClick={() => onChange({ ...value, fulfillment: "pickup" })}
        >
          Pickup in Alpine
        </button>
        <button
          type="button"
          className="choice-pill"
          aria-pressed={value.fulfillment === "delivery"}
          onClick={() => onChange({ ...value, fulfillment: "delivery" })}
        >
          Delivery (+$8)
        </button>
      </div>
      {value.fulfillment === "delivery" ? (
        <div className="field" style={{ maxWidth: "460px" }}>
          <label htmlFor="delivery-address">Delivery address</label>
          <input
            id="delivery-address"
            type="text"
            autoComplete="street-address"
            placeholder="123 Main St, Alpine"
            value={value.address || ""}
            onChange={(e) => {
              setMessage(null);
              onChange({ fulfillment: "delivery", address: e.target.value, verified: false });
            }}
            onBlur={(e) => check(e.target.value)}
          />
          <p className="hint-text">
            {checking ? "Checking the address…" : "We deliver within 5 miles of Alpine, Utah."}
          </p>
          {message ? <p className={message.ok ? "ok-text" : "error-text"}>{message.text}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
