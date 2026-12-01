import { NextResponse } from "next/server";
import Stripe from "stripe";
import { getDb, ensureSchema } from "../../../lib/db";

import { checkPickupSlot } from "../../../lib/bakeryTime";
import { checkDeliveryAddress, DELIVERY_FEE_CENTS } from "../../../lib/delivery";

export async function POST(request) {
  await ensureSchema();
  const { items, pickup_date, pickup_time, fulfillment, delivery_address } = await request.json();
  const isDelivery = fulfillment === "delivery";

  if (!items || items.length === 0) {
    return NextResponse.json({ error: "Your cart is empty." }, { status: 400 });
  }

  const db = getDb();

  // Re-check the date and time server-side -- never trust the browser for
  // days off, the 48-hour notice or the owner's current hours.
  const slotError = await checkPickupSlot(db, pickup_date, pickup_time, isDelivery ? "delivery" : "pickup");
  if (slotError) {
    return NextResponse.json({ error: slotError }, { status: 400 });
  }

  let deliveryLabel = null;
  if (isDelivery) {
    const check = await checkDeliveryAddress(delivery_address);
    if (!check.ok) {
      return NextResponse.json({ error: check.error }, { status: 400 });
    }
    deliveryLabel = String(delivery_address).trim().slice(0, 200);
  }

  // Cart line items are keyed by "productId" or "productId::choiceValue"
  // (for items with a size/flavor picked), so look products up by the
  // underlying productId, not the cart line's own id.
  const productIds = [...new Set(items.map((i) => i.productId || i.id))];
  const placeholders = productIds.map(() => "?").join(",");
  const result = await db.execute({
    sql: `SELECT * FROM products WHERE id IN (${placeholders})`,
    args: productIds,
  });

  const productsById = Object.fromEntries(result.rows.map((p) => [p.id, p]));

  const TAX_RATE = 0.07;
  const line_items = [];
  let subtotalCents = 0;

  for (const item of items) {
    const productId = item.productId || item.id;
    const product = productsById[productId];
    if (!product || !product.available) {
      return NextResponse.json(
        { error: `"${item.name}" is no longer available. Please remove it from your cart.` },
        { status: 400 }
      );
    }

    // Always trust the database for pricing -- never the price the
    // browser sent -- including any option price adjustment.
    let unitAmount = product.price_cents;
    let displayName = product.name;

    if (item.choiceValue) {
      let optionGroup = null;
      try {
        optionGroup = product.options ? JSON.parse(product.options) : null;
      } catch (e) {
        optionGroup = null;
      }
      const matchedChoice = optionGroup?.choices?.find(
        (c) => c.label === item.choiceValue
      );
      if (!matchedChoice) {
        return NextResponse.json(
          { error: `"${item.name}" — that option isn't available anymore. Please remove it from your cart and re-add it.` },
          { status: 400 }
        );
      }
      unitAmount = product.price_cents + (matchedChoice.price_delta_cents || 0);
      displayName = `${product.name} — ${matchedChoice.label}`;
    }

    const qty = Math.max(1, Math.min(50, Math.round(item.qty)));
    subtotalCents += unitAmount * qty;
    line_items.push({
      quantity: qty,
      price_data: {
        currency: "usd",
        unit_amount: unitAmount,
        product_data: {
          name: displayName,
          images: product.image_url ? [product.image_url] : [],
        },
      },
    });
  }

  const taxCents = Math.round(subtotalCents * TAX_RATE);
  line_items.push({
    quantity: 1,
    price_data: {
      currency: "usd",
      unit_amount: taxCents,
      product_data: {
        name: "Sales tax (7%)",
      },
    },
  });

  // Delivery isn't taxed when it's listed separately on the receipt.
  if (isDelivery) {
    line_items.push({
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: DELIVERY_FEE_CENTS,
        product_data: { name: `Delivery to ${deliveryLabel}` },
      },
    });
  }

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || request.headers.get("origin");

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items,
    success_url: `${baseUrl}/success?session_id={CHECKOUT_SESSION_ID}&pickup_date=${pickup_date}&pickup_time=${pickup_time}${isDelivery ? "&delivery=1" : ""}`,
    cancel_url: `${baseUrl}/cart`,
    // Home-baked goods usually mean local pickup rather than shipping.
    // Switch this on (and add shipping_options) if you ever want to mail orders.
    phone_number_collection: { enabled: true },
    metadata: {
      pickup_date,
      pickup_time,
      fulfillment: isDelivery ? "delivery" : "pickup",
      delivery_address: deliveryLabel || "",
    },
    payment_intent_data: {
      metadata: { pickup_date, pickup_time, fulfillment: isDelivery ? "delivery" : "pickup" },
      description: `${isDelivery ? "Delivery" : "Pickup"}: ${pickup_date} at ${pickup_time}`,
    },
  });

  return NextResponse.json({ url: session.url });
}
