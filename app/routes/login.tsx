import { useState, type FormEvent } from "react";

type Notice = { text: string; error: boolean } | null;

export default function LoginPage() {
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);

  async function submit(path: string, payload: Record<string, string>) {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json() as { success?: boolean; error?: string; message?: string };
      if (!response.ok || !result.success) {
        setNotice({ text: result.error || "Request failed. Please try again.", error: true });
        return;
      }
      window.location.assign("/");
    } catch {
      setNotice({ text: "Could not connect to the server. Please try again.", error: true });
    } finally {
      setBusy(false);
    }
  }

  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void submit("/api/login", {
      email: String(form.get("email") || ""),
      password: String(form.get("password") || ""),
    });
  }

  function setup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void submit("/api/bootstrap-admin", {
      setupToken: String(form.get("setupToken") || ""),
      name: String(form.get("name") || ""),
      email: String(form.get("setupEmail") || ""),
      phone: String(form.get("phone") || ""),
      password: String(form.get("setupPassword") || ""),
    });
  }

  return (
    <main style={{ maxWidth: 440, margin: "32px auto", background: "#fff", padding: 28, borderRadius: 16, boxShadow: "0 12px 36px #17233d12" }}>
      <div style={{ fontSize: 12, fontWeight: 800, color: "#2563eb", letterSpacing: 1.5 }}>JUPITERBD ISP ERP</div>
      <h1 style={{ margin: "10px 0 6px", fontSize: 25, color: "#17233d" }}>Administrator sign in</h1>
      <p style={{ color: "#74809a", lineHeight: 1.6, marginTop: 0 }}>Sign in to access the protected management system.</p>
      {notice && <p role="alert" style={{ padding: 12, borderRadius: 8, background: notice.error ? "#fff1f0" : "#eaf8f1", color: notice.error ? "#b42318" : "#087443" }}>{notice.text}</p>}
      <form onSubmit={login}>
        <label style={{ display: "block", fontWeight: 700, margin: "14px 0 6px" }}>Email</label>
        <input name="email" type="email" autoComplete="username" required maxLength={254} style={{ width: "100%", padding: 12, border: "1px solid #d9e0eb", borderRadius: 8 }} />
        <label style={{ display: "block", fontWeight: 700, margin: "14px 0 6px" }}>Password</label>
        <input name="password" type="password" autoComplete="current-password" required maxLength={256} style={{ width: "100%", padding: 12, border: "1px solid #d9e0eb", borderRadius: 8 }} />
        <button disabled={busy} style={{ width: "100%", marginTop: 18, padding: 12, border: 0, borderRadius: 8, background: "#2563eb", color: "#fff", fontWeight: 800, cursor: "pointer" }}>{busy ? "Please wait..." : "Sign in"}</button>
      </form>
      <details style={{ marginTop: 26, borderTop: "1px solid #e8edf5", paddingTop: 18 }}>
        <summary style={{ cursor: "pointer", fontWeight: 700, color: "#34415a" }}>First-time administrator setup</summary>
        <p style={{ color: "#74809a", fontSize: 12, lineHeight: 1.6 }}>This can be completed only once. First configure the ADMIN_SETUP_TOKEN secret in Cloudflare Worker settings. Use a unique token of at least 32 characters.</p>
        <form onSubmit={setup}>
          <label style={{ display: "block", fontWeight: 700, margin: "10px 0 6px" }}>Setup token</label>
          <input name="setupToken" type="password" autoComplete="off" required style={{ width: "100%", padding: 12, border: "1px solid #d9e0eb", borderRadius: 8 }} />
          <label style={{ display: "block", fontWeight: 700, margin: "10px 0 6px" }}>Administrator name</label>
          <input name="name" required maxLength={150} style={{ width: "100%", padding: 12, border: "1px solid #d9e0eb", borderRadius: 8 }} />
          <label style={{ display: "block", fontWeight: 700, margin: "10px 0 6px" }}>Email</label>
          <input name="setupEmail" type="email" required maxLength={254} style={{ width: "100%", padding: 12, border: "1px solid #d9e0eb", borderRadius: 8 }} />
          <label style={{ display: "block", fontWeight: 700, margin: "10px 0 6px" }}>Phone (optional)</label>
          <input name="phone" type="tel" maxLength={30} style={{ width: "100%", padding: 12, border: "1px solid #d9e0eb", borderRadius: 8 }} />
          <label style={{ display: "block", fontWeight: 700, margin: "10px 0 6px" }}>Password (minimum 14 characters)</label>
          <input name="setupPassword" type="password" autoComplete="new-password" required minLength={14} maxLength={256} style={{ width: "100%", padding: 12, border: "1px solid #d9e0eb", borderRadius: 8 }} />
          <button disabled={busy} style={{ width: "100%", marginTop: 14, padding: 12, border: 0, borderRadius: 8, background: "#17233d", color: "#fff", fontWeight: 800, cursor: "pointer" }}>{busy ? "Please wait..." : "Create administrator once"}</button>
        </form>
      </details>
    </main>
  );
}
