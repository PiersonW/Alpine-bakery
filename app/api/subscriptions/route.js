import { NextResponse } from "next/server";
import Stripe from "stripe";
import { getDb, ensureSchema } from "../../../lib/db";

export const dynamic = "force-dynamic";

// Owner only (see middleware.js).
export async function GET() {
  await ensureSchema();
  const result = await getDb().execute("SELECT * FROM subscriptions ORDER BY created_at DESC");
  return NextResponse.json(result.rows, { headers: { "Cache-Control": "no-store" } });
}

// Cancels an ongoing subscription: no more charges and no more orders.
// Orders already on the calendar stay, so the owner can keep or cancel them.
export async function POST(request) {
  await ensureSchema();
  const { id, action } = await request.json().catch(() => ({}));
  if (action !== "cancel" || !id) {
    return NextResponse.json({ error: "Unknown request" }, { status: 400 });
  }
  const db = getDb();
  const sub = (await db.execute({ sql: "SELECT * FROM subscriptions WHERE id = ?", args: [id] })).rows[0];
  if (!sub) return NextResponse.json({ error: "That subscription wasn't found." }, { status: 404 });
  if (sub.kind === "ongoing" && sub.status !== "cancelled") {
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    try {
      await stripe.subscriptions.cancel(id);
    } catch (err) {
      if (err?.code !== "resource_missing") {
        return NextResponse.json({ error: "Stripe couldn't cancel it. Try again." }, { status: 502 });
      }
    }
  }
  await db.execute({ sql: "UPDATE subscriptions SET status = 'cancelled' WHERE id = ?", args: [id] });
  return NextResponse.json({ success: true });
}
