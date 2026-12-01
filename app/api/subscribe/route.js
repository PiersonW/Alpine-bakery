import { NextResponse } from "next/server";
import Stripe from "stripe";
import { getDb, ensureSchema } from "../../../lib/db";
import { checkPickupSlot } from "../../../lib/bakeryTime";
import { checkDeliveryAddress, DELIVERY_FEE_CENTS } from "../../../lib/delivery";
import { FREQUENCIES, describeSchedule } from "../../../lib/schedule";

const TAX_RATE = 0.07;
const clip = (v, n) => String(v || "").trim().slice(0, n);

// Starts a subscription checkout. Two plans:
// - ongoing: a Stripe subscription, charged once per delivery until cancelled
// - prepaid: one payment for a set number of deliveries (made for gifts)
export async function POST(request) {
  await ensureSchema();
  const body = await request.json().catch(() => ({}));
  const plan = body.plan === "prepaid" ? "prepaid" : "ongoing";
  const frequency = FREQUENCIES[body.frequency] ? body.frequency : null;
  const isDelivery = body.fulfillment === "delivery";
  const qty = Math.max(1, Math.min(10, Math.round(Number(body.qty) || 1)));
  const deliveries = Math.max(2, Math.min(52, Math.round(Number(body.deliveries) || 0)));

  if (!frequency) {
    return NextResponse.json({ error: "Choose how often." }, { status: 400 });
  }
  if (plan === "prepaid" && !body.deliveries) {
    return NextResponse.json({ error: "Choose how many deliveries to prepay." }, { status: 400 });
  }

  const db = getDb();
  const product = (
    await db.execute({ sql: "SELECT * FROM products WHERE id = ?", args: [String(body.product_id || "")] })
  ).rows[0];
  if (!product || !product.available || product.hidden || !product.subscribable) {
    return NextResponse.json({ error: "That item isn't available as a subscription right now." }, { status: 400 });
  }

  // Price always comes from the database, including any size/flavor choice.
  let unitCents = product.price_cents;
  let itemDescription = product.name;
  if (body.choice_value) {
    let group = null;
    try {
      group = product.options ? JSON.parse(product.options) : null;
    } catch (e) {
      group = null;
    }
    const choice = group?.choices?.find((c) => c.label === body.choice_value);
    if (!choice) {
      return NextResponse.json({ error: "That option isn't available anymore. Please choose again." }, { status: 400 });
    }
    unitCents += choice.price_delta_cents || 0;
    itemDescription = `${product.name} — ${choice.label}`;
  }

  const word = isDelivery ? "delivery" : "pickup";
  const slotError = await checkPickupSlot(db, body.start_date, body.pickup_time, `first ${word}`);
  if (slotError) {
    return NextResponse.json({ error: slotError }, { status: 400 });
  }

  let deliveryAddress = "";
  if (isDelivery) {
    const check = await checkDeliveryAddress(body.delivery_address);
    if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400 });
    deliveryAddress = clip(body.delivery_address, 200);
  }

  const recipientName = plan === "prepaid" ? clip(body.recipient_name, 80) : "";
  if (plan === "prepaid" && body.is_gift && !recipientName) {
    return NextResponse.json({ error: "Add the name of the person receiving the gift." }, { status: 400 });
  }

  const subtotal = unitCents * qty;
  const taxCents = Math.round(subtotal * TAX_RATE);
  const deliveryCents = isDelivery ? DELIVERY_FEE_CENTS : 0;
  const perDelivery = subtotal + taxCents + deliveryCents;
  const schedule = describeSchedule(body.start_date, frequency);

  // Everything the webhook needs to create the bake orders later.
  const metadata = {
    kind: plan,
    item_description: clip(itemDescription, 200),
    qty: String(qty),
    unit_cents: String(unitCents),
    tax_cents: String(taxCents),
    delivery_cents: String(deliveryCents),
    frequency,
    start_date: body.start_date,
    pickup_time: body.pickup_time,
    fulfillment: isDelivery ? "delivery" : "pickup",
    delivery_address: deliveryAddress,
    deliveries: plan === "prepaid" ? String(deliveries) : "",
    recipient_name: recipientName,
    recipient_phone: plan === "prepaid" ? clip(body.recipient_phone, 30) : "",
    recipient_email: plan === "prepaid" ? clip(body.recipient_email, 120) : "",
    gift_message: plan === "prepaid" ? clip(body.gift_message, 450) : "",
  };

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || request.headers.get("origin");
  const successUrl = `${baseUrl}/success?session_id={CHECKOUT_SESSION_ID}&kind=${plan}&pickup_date=${body.start_date}&pickup_time=${body.pickup_time}${isDelivery ? "&delivery=1" : ""}`;
  const image = product.image_url ? [product.image_url] : [];

  let session;
  if (plan === "ongoing") {
    const recurring = { interval: "week", interval_count: FREQUENCIES[frequency].weeks };
    const line_items = [
      {
        quantity: qty,
        price_data: {
          currency: "usd",
          unit_amount: unitCents,
          recurring,
          product_data: { name: `${itemDescription} (${schedule})`, images: image },
        },
      },
      {
        quantity: 1,
        price_data: { currency: "usd", unit_amount: taxCents, recurring, product_data: { name: "Sales tax (7%)" } },
      },
    ];
    if (isDelivery) {
      line_items.push({
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: DELIVERY_FEE_CENTS,
          recurring,
          product_data: { name: `Delivery to ${deliveryAddress}` },
        },
      });
    }
    session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items,
      success_url: successUrl,
      cancel_url: `${baseUrl}/subscribe?product=${product.id}`,
      phone_number_collection: { enabled: true },
      metadata,
      subscription_data: {
        metadata,
        description: `${itemDescription} × ${qty}, ${schedule}, starting ${body.start_date}`,
      },
    });
  } else {
    const line_items = [
      {
        quantity: qty * deliveries,
        price_data: {
          currency: "usd",
          unit_amount: unitCents,
          product_data: {
            name: `${itemDescription} — ${deliveries} ${word}s, ${schedule}`,
            images: image,
          },
        },
      },
      {
        quantity: 1,
        price_data: { currency: "usd", unit_amount: taxCents * deliveries, product_data: { name: "Sales tax (7%)" } },
      },
    ];
    if (isDelivery) {
      line_items.push({
        quantity: deliveries,
        price_data: {
          currency: "usd",
          unit_amount: DELIVERY_FEE_CENTS,
          product_data: { name: `Delivery to ${deliveryAddress}` },
        },
      });
    }
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items,
      success_url: successUrl,
      cancel_url: `${baseUrl}/subscribe?product=${product.id}`,
      phone_number_collection: { enabled: true },
      metadata,
      payment_intent_data: {
        metadata: { kind: "prepaid", start_date: body.start_date },
        description: `Prepaid: ${deliveries} × ${itemDescription}, ${schedule}`,
      },
    });
  }

  return NextResponse.json({ url: session.url, per_delivery_cents: perDelivery });
}
