import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData, Form, useNavigation } from "react-router";
import { getStaffSession } from "../lib/auth.server";
import type { AuthEnv } from "../lib/auth.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = (context as any).cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) throw new Response("Unauthorized", { status: 401 });

  // Mock data for initial UI
  const balance = "৳ ৫৫০.০০";
  const logs = [
    { id: 1, recipient: "01711223344", message: "আপনার ইন্টারনেট বিল পরিশোধিত হয়েছে।", status: "Sent", created_at: "2023-12-01 10:30 AM" },
    { id: 2, recipient: "01911444546", message: "Welcome to SkyLink Billing system.", status: "Delivered", created_at: "2023-12-01 11:00 AM" },
  ];

  return { balance, logs };
}

export default function SmsManagementPage() {
  const { balance, logs } = useLoaderData<typeof loader>() as { balance: string; logs: any[] };
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";

  return (
    <main style={{ padding: 24, fontFamily: "sans-serif", backgroundColor: "#f8fafc", minHeight: "100vh" }}>
      <div style={{ maxWidth: 1000, margin: "0 auto" }}>
        <header style={{ marginBottom: 32 }}>
          <h1 style={{ fontSize: 28, fontWeight: 700, color: "#1e293b", margin: 0 }}>SMS Management</h1>
          <p style={{ color: "#64748b", marginTop: 8 }}>এসএমএস ব্যালেন্স এবং লগ পরিচালনা করুন</p>
        </header>

        <div style={{ display: "grid", gap: 24, gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", marginBottom: 32 }}>
          <div style={{ padding: 24, background: "#fff", borderRadius: 12, boxShadow: "0 1px 3px rgba(0,0,0,0.1)", border: "1px solid #e2e8f0" }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: "#64748b", textTransform: "uppercase", letterSpacing: "0.05em" }}>Current Balance</span>
            <div style={{ fontSize: 36, fontWeight: 800, color: "#0f172a", marginTop: 8 }}>{balance}</div>
          </div>

          <div style={{ padding: 24, background: "#fff", borderRadius: 12, boxShadow: "0 1px 3px rgba(0,0,0,0.1)", border: "1px solid #e2e8f0" }}>
            <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 16, color: "#1e293b" }}>Quick Single SMS</h2>
            <Form method="post" action="/api/sms-send" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div>
                <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 6, color: "#475569" }}>Recipient Number</label>
                <input name="phone" type="tel" placeholder="017xxxxxxxx" required style={{ width: "100%", padding: "10px 12px", borderRadius: 8, border: "1px solid #cbd5e1", fontSize: 14 }} />
              </div>
              <div>
                <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 6, color: "#475569" }}>Message Content</label>
                <textarea name="message" rows={3} placeholder="টাইপ করুন..." required style={{ width: "100%", padding: "10px 12px", borderRadius: 8, border: "1px solid #cbd5e1", fontSize: 14, resize: "none" }} />
              </div>
              <button type="submit" disabled={busy} style={{ backgroundColor: "#24465e", color: "white", padding: "12px", borderRadius: 8, border: "none", fontWeight: 600, cursor: "pointer", transition: "opacity 0.2s" }}>
                {busy ? "Sending..." : "Send Message"}
              </button>
            </Form>
          </div>
        </div>

        <section style={{ background: "#fff", borderRadius: 12, boxShadow: "0 1px 3px rgba(0,0,0,0.1)", border: "1px solid #e2e8f0", overflow: "hidden" }}>
          <div style={{ padding: "16px 24px", borderBottom: "1px solid #e2e8f0", background: "#fcfcfd" }}>
            <h2 style={{ fontSize: 16, fontWeight: 700, color: "#1e293b", margin: 0 }}>Recent SMS Logs</h2>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: 14 }}>
              <thead>
                <tr style={{ background: "#f8fafc" }}>
                  <th style={{ padding: "12px 24px", color: "#64748b", fontWeight: 600, borderBottom: "1px solid #e2e8f0" }}>Recipient</th>
                  <th style={{ padding: "12px 24px", color: "#64748b", fontWeight: 600, borderBottom: "1px solid #e2e8f0" }}>Message</th>
                  <th style={{ padding: "12px 24px", color: "#64748b", fontWeight: 600, borderBottom: "1px solid #e2e8f0" }}>Status</th>
                  <th style={{ padding: "12px 24px", color: "#64748b", fontWeight: 600, borderBottom: "1px solid #e2e8f0" }}>Time</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log: any) => (
                  <tr key={log.id} style={{ borderBottom: "1px solid #f1f5f9" }}>
                    <td style={{ padding: "16px 24px", fontWeight: 500 }}>{log.recipient}</td>
                    <td style={{ padding: "16px 24px", color: "#475569" }}>{log.message}</td>
                    <td style={{ padding: "16px 24px" }}>
                      <span style={{ padding: "4px 10px", borderRadius: 99, fontSize: 12, fontWeight: 600, backgroundColor: "#dcfce7", color: "#166534" }}>{log.status}</span>
                    </td>
                    <td style={{ padding: "16px 24px", color: "#94a3b8" }}>{log.created_at}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}
