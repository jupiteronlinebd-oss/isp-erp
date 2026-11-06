import { Form, Link, redirect, useLoaderData, useActionData } from "react-router";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { createCustomer } from "../lib/db";

export async function loader({ context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const { results } = await env.DB.prepare(
    "SELECT id, name, speed_mbps, price FROM packages WHERE is_active = 1 ORDER BY price ASC"
  ).all();
  return { packages: results };
}

export async function action({ context, request }: ActionFunctionArgs) {
  const form = await request.formData();
  const input = {
    name: form.get("name"),
    phone: form.get("phone"),
    email: form.get("email"),
    address: form.get("address"),
    package_id: form.get("package_id"),
    connection_date: form.get("connection_date")
  };
  try {
    const env = context.cloudflare.env as Env;
    await createCustomer(env.DB, input);
    return redirect("/customers");
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Customer could not be created"
    };
  }
}

export default function NewCustomerPage() {
  const { packages } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const field: React.CSSProperties = {
    width: "100%", boxSizing: "border-box", padding: "11px 12px",
    border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff"
  };
  return <main style={{ maxWidth: 760, margin: "0 auto", color: "#1e293b" }}>
    <div style={{ marginBottom: 20 }}>
      <Link to="/customers" style={{ color: "#2563eb", fontSize: 13 }}>← Customers</Link>
      <h1 style={{ fontSize: 25, margin: "10px 0 5px" }}>Add Customer</h1>
      <p style={{ color: "#64748b", margin: 0 }}>Create a customer profile. Billing balance and portal credentials are assigned separately.</p>
    </div>
    <Form method="post" style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: 20, display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 14 }}>
      {result?.error && <p role="alert" style={{ color: "#b91c1c", gridColumn: "1 / -1" }}>{result.error}</p>}
      <label style={{ display: "grid", gap: 6, fontSize: 13 }}>Customer name *
        <input name="name" required maxLength={150} style={field} />
      </label>
      <label style={{ display: "grid", gap: 6, fontSize: 13 }}>Phone *
        <input name="phone" required maxLength={30} inputMode="tel" style={field} />
      </label>
      <label style={{ display: "grid", gap: 6, fontSize: 13 }}>Email
        <input name="email" type="email" maxLength={254} style={field} />
      </label>
      <label style={{ display: "grid", gap: 6, fontSize: 13 }}>Package
        <select name="package_id" defaultValue="" style={field}>
          <option value="">Select later</option>
          {packages.map((pkg: any) => <option key={pkg.id} value={pkg.id}>{pkg.name} · {pkg.speed_mbps} Mbps · ৳{pkg.price}</option>)}
        </select>
      </label>
      <label style={{ display: "grid", gap: 6, fontSize: 13 }}>Connection date
        <input name="connection_date" type="date" style={field} />
      </label>
      <label style={{ display: "grid", gap: 6, fontSize: 13, gridColumn: "1 / -1" }}>Address
        <textarea name="address" maxLength={500} rows={3} style={{ ...field, resize: "vertical" }} />
      </label>
      <div style={{ display: "flex", gap: 10, gridColumn: "1 / -1", flexWrap: "wrap" }}>
        <button type="submit" style={{ padding: "11px 18px", border: 0, borderRadius: 8, background: "#2563eb", color: "#fff", fontWeight: 700 }}>Create Customer</button>
        <Link to="/customers" style={{ padding: "11px 18px", border: "1px solid #cbd5e1", borderRadius: 8 }}>Cancel</Link>
      </div>
    </Form>
  </main>;
}
