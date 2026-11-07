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
        .login-page{min-height:100vh;width:100%;display:grid;grid-template-columns:minmax(280px,36%) 1fr;background:linear-gradient(135deg,#f3f8fb,#eef6f8 55%,#f7f4fc);color:#173047}
        .login-brand{min-height:100vh;background:radial-gradient(circle at 25% 20%,#168da7 0,#12617c 35%,#123c56 78%);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:34px 22px;color:#fff;text-align:center;position:relative;overflow:hidden}
        .login-brand:before,.login-brand:after{content:"";position:absolute;border:1px solid #ffffff20;border-radius:50%;width:420px;height:420px;pointer-events:none}.login-brand:before{top:-240px;left:-180px}.login-brand:after{bottom:-260px;right:-210px}
        .login-logo{width:190px;height:190px;border-radius:50%;background:#fff;display:grid;place-items:center;margin-bottom:18px;box-shadow:0 14px 40px #071d2d55;position:relative;z-index:1}
        .login-logo img{width:132px;height:132px;object-fit:contain;object-position:center;border-radius:18px;display:block}
        .login-brand-name{font-size:20px;font-weight:700;letter-spacing:.3px;position:relative;z-index:1}
        .login-main{min-width:0;display:flex;align-items:center;justify-content:center;padding:44px 28px;position:relative}
        .login-register{position:absolute;right:26px;top:24px;border:1px solid #c7dbe3;border-radius:999px;padding:7px 13px;color:#1d708b;font-size:11px;background:#ffffffa8}
        .login-card{width:min(100%,480px);margin:auto;background:#fff;padding:34px;border:1px solid #e0eaf0;border-radius:22px;box-shadow:0 18px 55px #143c5614}.login-title{font-size:27px;font-weight:800;margin:0 0 24px;color:#123c56;letter-spacing:-.5px}
        .login-field{display:flex;margin:0 0 14px;height:54px}.login-field-icon{width:52px;flex:0 0 52px;display:grid;place-items:center;background:linear-gradient(145deg,#12617c,#0c9eaa);color:#fff;border-radius:11px 0 0 11px;font-size:16px}
        .login-field input{min-width:0;flex:1;border:1px solid #d9e5eb;border-left:0;border-radius:0 11px 11px 0;padding:0 15px;background:#fbfdfe;font-size:15px;outline:none}
        .login-field input:focus{border-color:#1599a7;box-shadow:0 0 0 3px #1599a71a}
        .login-actions{display:flex;align-items:center;justify-content:space-between;margin:5px 0 18px;font-size:13px;color:#687d8b}
        .login-remember{display:flex;align-items:center;gap:6px}.login-remember input{margin:0;accent-color:#0d8e9e}
        .login-forgot{color:#16829b}.login-submit{border:0;border-radius:10px;background:linear-gradient(110deg,#123c56,#087f99 65%,#16a7a7);color:#fff;padding:13px 25px;font-size:15px;font-weight:700;cursor:pointer;box-shadow:0 7px 18px #087f9928}
        .login-submit:disabled{opacity:.65;cursor:wait}.login-notice{padding:10px 12px;border-radius:9px;font-size:12px;line-height:1.5;margin:0 0 15px}
        .login-notice.error{background:#fff0ef;color:#a33b35}.login-notice.success{background:#eaf8f1;color:#087443}
        .login-setup{margin-top:24px;border-top:1px solid #e4edf1;padding-top:16px}.login-setup summary{font-size:13px;font-weight:700;cursor:pointer;color:#246078}
        .login-setup p{font-size:13px;line-height:1.55;color:#778b97}.login-setup label{display:block;font-size:13px;font-weight:700;margin:10px 0 5px}
        .login-setup input{width:100%;height:44px;border:1px solid #d6e3e9;border-radius:8px;padding:0 10px;background:#fff}
        .login-setup button{width:100%;margin-top:16px;padding:13px;border:0;border-radius:9px;background:#123c56;color:#fff;font-weight:700;cursor:pointer}
        @media(max-width:820px){.login-page{grid-template-columns:1fr;min-height:100dvh}.login-brand{min-height:220px;padding:20px 16px}.login-logo{width:112px;height:112px;margin-bottom:9px}.login-logo img{width:78px;height:78px;border-radius:11px}.login-brand-name{font-size:16px}.login-main{min-height:calc(100dvh - 220px);padding:64px 18px 28px}.login-register{top:14px;right:16px}.login-card{width:min(100%,480px);padding:26px 22px}.login-title{font-size:23px;margin-bottom:20px}}
        @media(max-width:380px){.login-brand{min-height:190px}.login-main{min-height:calc(100dvh - 190px);padding:58px 14px 22px}.login-card{padding:22px 17px}.login-title{font-size:21px}}
      `}</style>
      <aside className="login-brand">
        <div className="login-logo"><img src="/jupiter-logo.png" alt="Jupiter Online Services" /></div>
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
