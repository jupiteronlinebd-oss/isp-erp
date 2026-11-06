
import type {
  LoaderFunctionArgs,
  ActionFunctionArgs
} from "react-router";

import {
  getCustomersPaginated,
  createCustomer
} from "../lib/db";

export async function loader({
  context,
  request
}: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const url = new URL(request.url);

  const search = url.searchParams.get("q") || "";
  const page = Number(url.searchParams.get("page") || 1);
  const pageSize = Number(url.searchParams.get("limit") || 20);

  if (
    !Number.isInteger(page) ||
    page < 1 ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100
  ) {
    return Response.json(
      { success: false, message: "Invalid pagination values" },
      { status: 400 }
    );
  }

  try {
    const result = await getCustomersPaginated(
      env.DB,
      search,
      page,
      pageSize
    );

    return Response.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error("Customer API error:", error);

    return Response.json(
      { success: false, message: "Failed to load customers" },
      { status: 500 }
    );
  }
}

export async function action({
  request,
  context
}: ActionFunctionArgs) {
  const env = context.cloudflare.env as Env;

  try {
    const data = await request.json() as Record<string, unknown>;

    if (
      typeof data.name !== "string" ||
      !data.name.trim() ||
      typeof data.phone !== "string" ||
      !data.phone.trim()
    ) {
      return Response.json(
        { success: false, message: "Name and phone are required" },
        { status: 400 }
      );
    }

    await createCustomer(env.DB, data);

    return Response.json({
      success: true,
      message: "Customer created"
    });
  } catch (error) {
    console.error("Customer creation error:", error);

    return Response.json(
      { success: false, message: "Failed to create customer" },
      { status: 500 }
    );
  }
}
