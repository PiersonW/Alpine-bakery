import Stripe from "stripe";
import { sendOwnerOrderEmail, sendOwnerNote } from "../../../../lib/email";
import { createPrepaidOrders, handleInvoicePaid } from "../../../../lib/subscriptionOrders";
import { formatPickupTime } from "../../../../lib/pickupTimes";
import { getDb, ensureSchema } from "../../../../lib/db";

// Sending email needs Node's networking, which isn't available in the
// lightweight "Edge" runtime -- this forces the regular Node runtime.
export const runtime = "nodejs";

export async function POST(request) {
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const signature = request.headers.get("stripe-signature");
  const rawBody = await request.text();

  let event;
  try {
    event = stripe.webhooks.constructEvent(
      rawBody,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    return new Response(`Webhook signature verification failed: ${err.message}`, {
      status: 400,
    });
  }

  if (event.type === "checkout.session.completed" && event.data.object.mode === "subscription") {
    // Ongoing subscriptions become orders when each charge succeeds
    // (invoice.paid below), including the first one.
    return new Response(JSON.stringify({ received: true }), { status: 200 });
  }

  if (event.type === "checkout.session.completed" && event.data.object.metadata?.kind === "prepaid") {
    const session = event.data.object;
    try {
      await ensureSchema();
      const r = await createPrepaidOrders(getDb(), session);
      const m = r.meta;
      try {
        await sendOwnerNote(
          `New ${m.recipient_name ? "gift " : ""}subscription — ${r.count} × ${m.item_description}`,
          `A prepaid ${m.recipient_name ? "gift " : ""}subscription was just paid.

${m.qty} × ${m.item_description}
${r.count} ${m.fulfillment === "delivery" ? "deliveries" : "pickups"}, ${r.dates[0]} to ${r.dates[r.dates.length - 1]}, at ${formatPickupTime(m.pickup_time)}
${m.fulfillment === "delivery" ? `Deliver to: ${m.delivery_address}\n` : ""}${m.recipient_name ? `For: ${m.recipient_name} ${m.recipient_phone || ""} ${m.recipient_email || ""}\nMessage: ${m.gift_message || "(none)"}\n` : ""}Paid by: ${r.buyer.name || ""} ${r.buyer.email || ""} ${r.buyer.phone || ""}
Total paid: $${((session.amount_total || 0) / 100).toFixed(2)}

Every date is already on your Orders calendar.`
        );
      } catch (err) {
        console.error("Failed to send subscription email:", err);
      }
    } catch (err) {
      console.error("Failed to save prepaid subscription:", err);
      // Ask Stripe to retry so the deliveries aren't lost.
      return new Response("Couldn't save the subscription", { status: 500 });
    }
    return new Response(JSON.stringify({ received: true }), { status: 200 });
  }

  if (event.type === "invoice.paid") {
    try {
      await ensureSchema();
      const r = await handleInvoicePaid(getDb(), event.data.object, stripe);
      if (r?.created) {
        const m = r.meta;
        try {
          await sendOwnerNote(
            `${r.number === 1 ? "New subscription" : "Subscription order"} — ${m.item_description}, ${r.date}`,
            `${r.number === 1 ? "A new subscription just started." : "A subscription payment just went through."}

${m.qty} × ${m.item_description}
${m.fulfillment === "delivery" ? `Delivery to ${m.delivery_address}` : "Pickup"} on ${r.date} at ${formatPickupTime(m.pickup_time)} (delivery #${r.number})
Customer: ${event.data.object.customer_name || ""} ${event.data.object.customer_email || ""} ${event.data.object.customer_phone || ""}

It's on your Orders calendar.`
          );
        } catch (err) {
          console.error("Failed to send subscription email:", err);
        }
      }
    } catch (err) {
      console.error("Failed to save subscription order:", err);
      return new Response("Couldn't save the subscription order", { status: 500 });
    }
    return new Response(JSON.stringify({ received: true }), { status: 200 });
  }

  if (event.type === "customer.subscription.deleted") {
    try {
      await ensureSchema();
      await getDb().execute({
        sql: "UPDATE subscriptions SET status = 'cancelled' WHERE id = ?",
        args: [event.data.object.id],
      });
    } catch (err) {
      console.error("Failed to mark subscription cancelled:", err);
    }
    return new Response(JSON.stringify({ received: true }), { status: 200 });
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const isDelivery = session.metadata?.fulfillment === "delivery";

    let lineItemsResult;
    try {
      lineItemsResult = await stripe.checkout.sessions.listLineItems(
        session.id,
        { limit: 100 }
      );
    } catch (err) {
      console.error("Failed to fetch line items:", err);
      lineItemsResult = { data: [] };
    }

    try {
      await sendOwnerOrderEmail({
        pickupDate: `${session.metadata?.pickup_date || "not specified"}${isDelivery ? ` (DELIVERY to ${session.metadata?.delivery_address})` : ""}`,
        pickupTime: session.metadata?.pickup_time || null,
        customerName: session.customer_details?.name,
        customerEmail: session.customer_details?.email,
        customerPhone: session.customer_details?.phone,
        lineItems: lineItemsResult.data,
        totalCents: session.amount_total,
      });
    } catch (err) {
      // Log but don't fail the webhook -- Stripe retries failed webhooks,
      // and the customer's payment already succeeded regardless.
      console.error("Failed to send owner order email:", err);
    }

    try {
      await ensureSchema();
      const db = getDb();
      const items = lineItemsResult.data.map((item) => ({
        description: item.description,
        quantity: item.quantity,
        amount_total: item.amount_total,
      }));

      await db.execute({
        sql: `INSERT OR IGNORE INTO orders
              (id, stripe_session_id, customer_name, customer_email, customer_phone, pickup_date, pickup_time, items, total_cents, status, fulfillment, delivery_address)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`,
        args: [
          session.id,
          session.id,
          session.customer_details?.name || null,
          session.customer_details?.email || null,
          session.customer_details?.phone || null,
          session.metadata?.pickup_date || null,
          session.metadata?.pickup_time || null,
          JSON.stringify(items),
          session.amount_total,
          isDelivery ? "delivery" : "pickup",
          isDelivery ? session.metadata?.delivery_address || null : null,
        ],
      });
    } catch (err) {
      // Same principle as above: log it, but never fail the webhook over this.
      console.error("Failed to save order to database:", err);
    }
  }

  return new Response(JSON.stringify({ received: true }), { status: 200 });
}
