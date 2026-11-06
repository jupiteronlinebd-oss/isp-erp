import { useState, type FormEvent } from "react";

type Notice = { text: string; error: boolean } | null;

export default function LoginPage() {
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);

  async function submit(path: string, payload: Record<string, string>) {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json() as { success?: boolean; error?: string };
      if (!response.ok || !result.success) { setNotice({ text: result.error || "Request failed. Please try again.", error: true }); return; }
      window.location.assign("/");
    } catch { setNotice({ text: "Could not connect to the server. Please try again.", error: true }); }
    finally { setBusy(false); }
  }

  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void submit("/api/login", { email: String(form.get("email") || ""), password: String(form.get("password") || "") });
  }

  function setup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void submit("/api/bootstrap-admin", {
      setupToken: String(form.get("setupToken") || ""), name: String(form.get("name") || ""),
      email: String(form.get("setupEmail") || ""), phone: String(form.get("phone") || ""),
      password: String(form.get("setupPassword") || ""),
    });
  }

  return (
    <main className="login-page">
      <style>{`
        .login-page{min-height:100vh;width:100%;display:grid;grid-template-columns:minmax(250px,32%) 1fr;background:#f4f4f4;color:#20242b}
        .login-brand{min-height:100vh;background:#21445d;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:34px 22px;color:#fff;text-align:center}
        .login-logo{width:154px;height:154px;border-radius:50%;background:#fff;display:grid;place-items:center;margin-bottom:14px;box-shadow:0 8px 28px #102d4326}
        .login-logo-inner{width:76px;height:76px;border-radius:13px;background:#f8fafc;color:#21445d;display:flex;flex-direction:column;align-items:center;justify-content:center;font-weight:900;letter-spacing:.4px}
        .login-logo-mark{font-size:32px;line-height:1;color:#1689a5}.login-logo-caption{font-size:9px;margin-top:5px;letter-spacing:1px}
        .login-brand-name{font-size:19px;font-weight:600;letter-spacing:.4px}
        .login-main{min-width:0;display:flex;align-items:center;justify-content:center;padding:44px 28px;position:relative}
        .login-register{position:absolute;right:26px;top:24px;border:1px solid #aeb8c2;border-radius:4px;padding:7px 12px;color:#536170;font-size:11px;background:transparent}
        .login-card{width:min(100%,520px);margin:auto}.login-title{font-size:25px;font-weight:700;margin:0 0 24px;color:#20242b}
        .login-field{display:flex;margin:0 0 14px;height:52px}.login-field-icon{width:52px;flex:0 0 52px;display:grid;place-items:center;background:#21445d;color:#fff;border-radius:3px 0 0 3px;font-size:16px}
        .login-field input{min-width:0;flex:1;border:1px solid #d6d9dc;border-left:0;border-radius:0 3px 3px 0;padding:0 15px;background:#fff;font-size:15px;outline:none}
        .login-field input:focus{border-color:#3b83ad;box-shadow:0 0 0 2px #3b83ad18}
        .login-actions{display:flex;align-items:center;justify-content:space-between;margin:5px 0 18px;font-size:14px;color:#687582}
        .login-remember{display:flex;align-items:center;gap:6px}.login-remember input{margin:0}
        .login-forgot{color:#4387ac}.login-submit{border:0;border-radius:3px;background:#21445d;color:#fff;padding:12px 19px;font-size:15px;cursor:pointer}
        .login-submit:disabled{opacity:.65;cursor:wait}.login-notice{padding:10px 12px;border-radius:5px;font-size:12px;line-height:1.5;margin:0 0 15px}
        .login-notice.error{background:#fff0ef;color:#a33b35}.login-notice.success{background:#eaf8f1;color:#087443}
        .login-setup{margin-top:30px;border-top:1px solid #dfe2e5;padding-top:18px}.login-setup summary{font-size:14px;font-weight:700;cursor:pointer;color:#43515e}
        .login-setup p{font-size:13px;line-height:1.55;color:#77828d}.login-setup label{display:block;font-size:13px;font-weight:700;margin:10px 0 5px}
        .login-setup input{width:100%;height:44px;border:1px solid #d6d9dc;border-radius:4px;padding:0 10px;background:#fff}
        .login-setup button{width:100%;margin-top:16px;padding:13px;border:0;border-radius:4px;background:#172b43;color:#fff;font-weight:700;cursor:pointer}
        @media(max-width:640px){.login-page{grid-template-columns:1fr}.login-brand{min-height:190px;padding:22px 16px}.login-logo{width:94px;height:94px;margin-bottom:9px}.login-logo-inner{width:55px;height:55px}.login-logo-mark{font-size:24px}.login-logo-caption{font-size:7px}.login-brand-name{font-size:16px}.login-main{min-height:calc(100vh - 190px);padding:72px 22px 36px}.login-register{top:16px;right:16px}.login-card{width:min(100%,520px)}}
      `}</style>
      <aside className="login-brand">
        <div className="login-logo"><div className="login-logo-inner"><span className="login-logo-mark">J</span><span className="login-logo-caption">JUPITER</span></div></div>
        <div className="login-brand-name">Jupiter Online Services</div>
      </aside>
      <section className="login-main">
        <div className="login-register">JupiterBD ISP ERP</div>
        <div className="login-card">
          <h1 className="login-title">Login To Your Account</h1>
          {notice && <p role="alert" className={`login-notice ${notice.error ? "error" : "success"}`}>{notice.text}</p>}
          <form onSubmit={login}>
            <div className="login-field"><span className="login-field-icon" aria-hidden="true">♟</span><input name="email" type="email" autoComplete="username" placeholder="Email / Username" aria-label="Email or username" required maxLength={254}/></div>
            <div className="login-field"><span className="login-field-icon" aria-hidden="true">⚿</span><input name="password" type="password" autoComplete="current-password" placeholder="Password" aria-label="Password" required maxLength={256}/></div>
            <div className="login-actions"><label className="login-remember"><input type="checkbox" disabled/> Remember Me</label><span className="login-forgot" title="Password reset is not enabled yet">Forgot Password?</span></div>
            <button className="login-submit" disabled={busy}>{busy ? "Please wait..." : "Login"}</button>
          </form>
          <details className="login-setup">
            <summary>First-time administrator setup</summary>
            <p>This can be completed only once. Configure the ADMIN_SETUP_TOKEN secret in Cloudflare Worker settings first. Use a unique token of at least 32 characters.</p>
            <form onSubmit={setup}>
              <label>Setup token</label><input name="setupToken" type="password" autoComplete="off" required/>
              <label>Administrator name</label><input name="name" required maxLength={150}/>
              <label>Email</label><input name="setupEmail" type="email" required maxLength={254}/>
              <label>Phone (optional)</label><input name="phone" type="tel" maxLength={30}/>
              <label>Password (minimum 10 characters)</label><input name="setupPassword" type="password" autoComplete="new-password" required minLength={10} maxLength={256}/>
              <button disabled={busy}>{busy ? "Please wait..." : "Create administrator once"}</button>
            </form>
          </details>
        </div>
      </section>
    </main>
  );
}
