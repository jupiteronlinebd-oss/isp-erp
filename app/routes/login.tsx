import { useState, type FormEvent } from "react";

type Notice = { text: string; error: boolean } | null;

export default function LoginPage() {
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);

  async function submit(path: string, payload: Record<string, string>) {
    setBusy(true); setNotice(null);
    try {
      const response = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json() as { success?: boolean; error?: string };
      if (!response.ok || !result.success) { setNotice({ text: result.error || "Request failed. Please try again.", error: true }); return; }
      window.location.assign("/");
    } catch { setNotice({ text: "Could not connect to the server. Please try again.", error: true }); }
    finally { setBusy(false); }
  }

  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    void submit("/api/login", { email: String(form.get("email") || ""), password: String(form.get("password") || "") });
  }
  function setup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    void submit("/api/bootstrap-admin", { setupToken: String(form.get("setupToken") || ""), name: String(form.get("name") || ""), email: String(form.get("setupEmail") || ""), phone: String(form.get("phone") || ""), password: String(form.get("setupPassword") || "") });
  }

  return (
    <main className="j-login">
      <style>{`
        .j-login{--ink:#142b3b;--muted:#718394;--aqua:#12a9a5;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:28px 18px;background:#0d2432;position:relative;overflow:hidden;color:var(--ink);font-family:Inter,system-ui,sans-serif}
        .j-login:before,.j-login:after{content:"";position:absolute;border:1px solid #8de5df20;border-radius:50%;pointer-events:none}
        .j-login:before{width:620px;height:620px;left:-310px;top:-360px}.j-login:after{width:780px;height:780px;right:-430px;bottom:-500px}
        .j-login-glow{position:absolute;width:460px;height:460px;border-radius:50%;background:#0da9a344;filter:blur(90px);left:50%;top:48%;transform:translate(-50%,-50%);pointer-events:none}
        .j-login-shell{position:relative;z-index:1;width:min(100%,470px)}
        .j-login-brand{display:flex;align-items:center;justify-content:center;gap:13px;color:#f4ffff;margin:0 auto 24px;text-align:left}
        .j-login-mark{width:58px;height:58px;border-radius:18px;background:#fff;display:grid;place-items:center;box-shadow:0 10px 30px #06131d55;flex:none}
        .j-login-mark img{width:45px;height:45px;object-fit:contain}
        .j-login-brand strong{display:block;font-size:18px;letter-spacing:.2px}.j-login-brand small{display:block;color:#a9c5cc;font-size:11px;letter-spacing:2px;text-transform:uppercase;margin-top:5px}
        .j-login-card{background:#f9fcfc;border:1px solid #d8eeee;border-radius:26px;padding:clamp(24px,6vw,38px);box-shadow:0 28px 90px #03121c66}
        .j-login-kicker{display:flex;align-items:center;gap:8px;color:#0c8587;font-size:11px;font-weight:800;letter-spacing:1.7px;text-transform:uppercase;margin-bottom:13px}
        .j-login-kicker:before{content:"";width:23px;height:2px;background:#14aaa5;border-radius:4px}
        .j-login-title{font-size:28px;line-height:1.15;letter-spacing:-.8px;margin:0;color:#142f40;font-weight:800}
        .j-login-sub{font-size:13px;color:#718394;line-height:1.6;margin:9px 0 25px}
        .j-login-field{display:grid;gap:8px;margin:0 0 16px}.j-login-field label{font-size:12px;font-weight:700;color:#385365}
        .j-login-input{height:52px;width:100%;box-sizing:border-box;border:1px solid #d8e4e8;border-radius:12px;background:#fff;padding:0 15px;color:#173448;font-size:14px;outline:none;transition:border .15s,box-shadow .15s}
        .j-login-input:focus{border-color:#0da5a1;box-shadow:0 0 0 4px #0da5a11b}
        .j-login-options{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:4px 0 21px;font-size:12px;color:#738693}
        .j-login-remember{display:flex;align-items:center;gap:7px}.j-login-remember input{accent-color:#078f91}
        .j-login-forgot{color:#087f83;font-weight:700}.j-login-submit{height:52px;width:100%;border:0;border-radius:12px;background:linear-gradient(105deg,#087f87,#12aaa3);color:#fff;font-size:14px;font-weight:800;letter-spacing:.2px;cursor:pointer;box-shadow:0 9px 22px #078f9133;transition:transform .15s,filter .15s}
        .j-login-submit:hover{filter:brightness(1.06);transform:translateY(-1px)}.j-login-submit:disabled{opacity:.65;cursor:wait;transform:none}
        .j-login-notice{padding:11px 13px;border-radius:10px;font-size:12px;line-height:1.5;margin:0 0 16px}.j-login-notice.error{background:#fff0ef;color:#a33b35}.j-login-notice.success{background:#eaf8f1;color:#087443}
        .j-login-foot{display:flex;justify-content:center;gap:7px;align-items:center;color:#8ba0a9;font-size:11px;margin-top:19px}.j-login-foot i{width:6px;height:6px;border-radius:50%;background:#17aaa1}
        .j-login-setup{margin-top:18px;border-top:1px solid #e4eeee;padding-top:15px}.j-login-setup summary{font-size:12px;font-weight:700;cursor:pointer;color:#28616a}
        .j-login-setup p{font-size:12px;line-height:1.55;color:#718394}.j-login-setup label{display:block;font-size:12px;font-weight:700;margin:10px 0 5px}
        .j-login-setup input{width:100%;height:43px;box-sizing:border-box;border:1px solid #d6e3e9;border-radius:9px;padding:0 10px;background:#fff}
        .j-login-setup button{width:100%;margin-top:14px;padding:13px;border:0;border-radius:9px;background:#123c56;color:#fff;font-weight:700;cursor:pointer}
        @media(max-width:420px){.j-login{padding:20px 15px}.j-login-brand{margin-bottom:18px}.j-login-mark{width:50px;height:50px;border-radius:15px}.j-login-mark img{width:39px;height:39px}.j-login-brand strong{font-size:16px}.j-login-card{border-radius:22px}.j-login-title{font-size:25px}}
      `}</style>
      <div className="j-login-glow" />
      <div className="j-login-shell">
        <header className="j-login-brand">
          <span className="j-login-mark"><img src="/jupiter-logo.png" alt="Jupiter logo" /></span>
          <span><strong>Jupiter Online Services</strong><small>ISP operations platform</small></span>
        </header>
        <section className="j-login-card">
          <div className="j-login-kicker">Secure access</div>
          <h1 className="j-login-title">Welcome back.</h1>
          <p className="j-login-sub">Sign in to continue to your JupiterBD management workspace.</p>
          {notice && <p role="alert" className={`j-login-notice ${notice.error ? "error" : "success"}`}>{notice.text}</p>}
          <form onSubmit={login}>
            <div className="j-login-field"><label htmlFor="j-login-email">Email or username</label><input className="j-login-input" id="j-login-email" name="email" type="email" autoComplete="username" placeholder="Enter your email address" required maxLength={254}/></div>
            <div className="j-login-field"><label htmlFor="j-login-password">Password</label><input className="j-login-input" id="j-login-password" name="password" type="password" autoComplete="current-password" placeholder="Enter your password" required maxLength={256}/></div>
            <div className="j-login-options"><label className="j-login-remember"><input type="checkbox" disabled/> Remember me</label><span className="j-login-forgot" title="Password reset is not enabled yet">Forgot password?</span></div>
            <button className="j-login-submit" disabled={busy}>{busy ? "Signing in…" : "Sign in to dashboard"}</button>
          </form>
          <details className="j-login-setup">
            <summary>First-time administrator setup</summary>
            <p>This can be completed only once. Configure the ADMIN_SETUP_TOKEN secret in Cloudflare Worker settings first. Use a unique token of at least 32 characters.</p>
            <form onSubmit={setup}>
              <label>Setup token</label><input name="setupToken" type="password" autoComplete="off" required/>
              <label>Administrator name</label><input name="name" required maxLength={150}/>
              <label>Email</label><input name="setupEmail" type="email" required maxLength={254}/>
              <label>Phone (optional)</label><input name="phone" type="tel" maxLength={30}/>
              <label>Password (minimum 10 characters)</label><input name="setupPassword" type="password" autoComplete="new-password" required minLength={10} maxLength={256}/>
              <button disabled={busy}>{busy ? "Please wait…" : "Create administrator once"}</button>
            </form>
          </details>
        </section>
        <footer className="j-login-foot"><i/> JupiterBD ERP <span>·</span> Authorized personnel only</footer>
      </div>
    </main>
  );
}
