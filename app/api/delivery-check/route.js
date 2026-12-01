import { NextResponse } from "next/server";
import { checkDeliveryAddress } from "../../../lib/delivery";

export async function POST(request) {
  const { address } = await request.json().catch(() => ({}));
  return NextResponse.json(await checkDeliveryAddress(address));
}
