import { deliveryDates, nextDeliveryDate, describeSchedule } from "./schedule";

const num = (v) => Number(v) || 0;

// The items on one delivery's order, in the same shape as Stripe orders.
function orderItems(meta) {
  const qty = num(meta.qty) || 1;
  const items = [
    { description: meta.item_description, quantity: qty, amount_total: num(meta.unit_cents) * qty },
    { description: "Sales tax (7%)", quantity: 1, amount_total: num(meta.tax_cents) },
  ];
  if (meta.fulfillment === "delivery") {
    items.push({
      description: `Delivery to ${meta.delivery_address}`,
      quantity: 1,
      amount_total: num(meta.delivery_cents),
    });
  }
  return items;
}

function perDeliveryCents(meta) {
  return num(meta.unit_cents) * (num(meta.qty) || 1) + num(meta.tax_cents) + num(meta.delivery_cents);
}

async function isDayOff(db, date) {
  const r = await db.execute({ sql: "SELECT 1 FROM blocked_dates WHERE date = ?", args: [date] });
  return r.rows.length > 0;
}

async function insertOrder(db, o) {
  const r = await db.execute({
    sql: `INSERT OR IGNORE INTO orders
          (id, stripe_session_id, customer_name, customer_email, customer_phone, pickup_date, pickup_time,
           items, total_cents, status, fulfillment, delivery_address, notes, subscription_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?)`,
    args: [
      o.id,
      o.stripe_session_id || null,
      o.customer_name || null,
      o.customer_email || null,
      o.customer_phone || null,
      o.pickup_date,
      o.pickup_time || null,
      JSON.stringify(o.items),
      o.total_cents,
      o.fulfillment || "pickup",
      o.delivery_address || null,
      o.notes || null,
      o.subscription_id || null,
    ],
  });
  return r.rowsAffected > 0;
}

// A prepaid plan (usually a gift) was paid: record it and put every
// delivery on the calendar right away.
export async function createPrepaidOrders(db, session) {
  const meta = session.metadata || {};
  const count = Math.max(1, num(meta.deliveries));
  const buyer = session.customer_details || {};
  const isGift = Boolean(meta.recipient_name);
  const dates = deliveryDates(meta.start_date, meta.frequency, count);
  const per = perDeliveryCents(meta);

  await db.execute({
    sql: `INSERT OR IGNORE INTO subscriptions
          (id, kind, status, customer_name, customer_email, customer_phone, recipient_name, recipient_phone,
           recipient_email, gift_message, item_description, quantity, per_delivery_cents, frequency, start_date,
           next_date, pickup_time, fulfillment, delivery_address, deliveries_total, deliveries_made)
          VALUES (?, 'prepaid', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
    args: [
      session.id,
      buyer.name || null,
      buyer.email || null,
      buyer.phone || null,
      meta.recipient_name || null,
      meta.recipient_phone || null,
      meta.recipient_email || null,
      meta.gift_message || null,
      meta.item_description,
      num(meta.qty) || 1,
      per,
      meta.frequency,
      meta.start_date,
      meta.pickup_time || null,
      meta.fulfillment || "pickup",
      meta.delivery_address || null,
      count,
      count,
    ],
  });

  const giverBits = [buyer.name, buyer.email, buyer.phone].filter(Boolean).join(", ");
  for (let i = 0; i < dates.length; i++) {
    const notes = [
      isGift ? `Gift from ${giverBits || "a customer"}.` : null,
      isGift && meta.gift_message ? `Message: "${meta.gift_message}"` : null,
      `Prepaid ${i + 1} of ${count} (${describeSchedule(meta.start_date, meta.frequency)}).`,
      (await isDayOff(db, dates[i])) ? "This date is marked as a day off. Reschedule with the customer." : null,
    ]
      .filter(Boolean)
      .join(" ");
    await insertOrder(db, {
      id: `${session.id}_${i + 1}`,
      customer_name: isGift ? meta.recipient_name : buyer.name,
      customer_email: (isGift && meta.recipient_email) || buyer.email,
      customer_phone: (isGift && meta.recipient_phone) || buyer.phone,
      pickup_date: dates[i],
      pickup_time: meta.pickup_time,
      items: orderItems(meta),
      total_cents: per,
      fulfillment: meta.fulfillment,
      delivery_address: meta.delivery_address,
      notes,
      subscription_id: session.id,
    });
  }
  return { count, dates, per, buyer, meta };
}

function invoiceSubscriptionId(invoice) {
  const s = invoice.subscription || invoice.parent?.subscription_details?.subscription;
  return typeof s === "string" ? s : s?.id || null;
}

function invoiceSubscriptionMetadata(invoice) {
  return invoice.subscription_details?.metadata || invoice.parent?.subscription_details?.metadata || null;
}

// An ongoing subscription was charged: that payment covers the next
// delivery, so add one order for it. Safe to receive the same event twice.
export async function handleInvoicePaid(db, invoice, stripe) {
  const subId = invoiceSubscriptionId(invoice);
  if (!subId) return null;

  let meta = invoiceSubscriptionMetadata(invoice);
  if (!meta?.kind && stripe) {
    meta = (await stripe.subscriptions.retrieve(subId)).metadata;
  }
  if (meta?.kind !== "ongoing") return null;

  await db.execute({
    sql: `INSERT OR IGNORE INTO subscriptions
          (id, kind, status, customer_name, customer_email, customer_phone, item_description, quantity,
           per_delivery_cents, frequency, start_date, next_date, pickup_time, fulfillment, delivery_address)
          VALUES (?, 'ongoing', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      subId,
      invoice.customer_name || null,
      invoice.customer_email || null,
      invoice.customer_phone || null,
      meta.item_description,
      num(meta.qty) || 1,
      perDeliveryCents(meta),
      meta.frequency,
      meta.start_date,
      meta.start_date,
      meta.pickup_time || null,
      meta.fulfillment || "pickup",
      meta.delivery_address || null,
    ],
  });
  const sub = (await db.execute({ sql: "SELECT * FROM subscriptions WHERE id = ?", args: [subId] })).rows[0];
  const date = sub.next_date || meta.start_date;
  const number = num(sub.deliveries_made) + 1;
  const notes = [
    `Subscription ${describeSchedule(meta.start_date, meta.frequency)}, delivery #${number}.`,
    (await isDayOff(db, date)) ? "This date is marked as a day off. Reschedule with the customer." : null,
  ]
    .filter(Boolean)
    .join(" ");

  const created = await insertOrder(db, {
    id: invoice.id,
    customer_name: invoice.customer_name || sub.customer_name,
    customer_email: invoice.customer_email || sub.customer_email,
    customer_phone: invoice.customer_phone || sub.customer_phone,
    pickup_date: date,
    pickup_time: meta.pickup_time,
    items: orderItems(meta),
    total_cents: invoice.amount_paid || perDeliveryCents(meta),
    fulfillment: meta.fulfillment,
    delivery_address: meta.delivery_address,
    notes,
    subscription_id: subId,
  });
  if (created) {
    await db.execute({
      sql: `UPDATE subscriptions
            SET next_date = ?, deliveries_made = deliveries_made + 1,
                customer_name = COALESCE(customer_name, ?), customer_phone = COALESCE(customer_phone, ?)
            WHERE id = ?`,
      args: [nextDeliveryDate(date, meta.frequency), invoice.customer_name || null, invoice.customer_phone || null, subId],
    });
  }
  return { created, date, number, meta, sub };
}
