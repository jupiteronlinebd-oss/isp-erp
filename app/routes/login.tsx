import { useState, type FormEvent } from "react";

type Notice = { text: string; error: boolean } | null;

export default function LoginPage() {
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function submit(path: string, payload: Record<string, string>) {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json() as { success?: boolean; error?: string };
      if (!response.ok || !result.success) {
        setNotice({ text: result.error || "Login করা যায়নি। আবার চেষ্টা করুন।", error: true });
        return;
      }
      window.location.assign("/");
    } catch {
      setNotice({ text: "সার্ভারের সঙ্গে সংযোগ করা যাচ্ছে না। ইন্টারনেট পরীক্ষা করে আবার চেষ্টা করুন।", error: true });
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
    <main className="jb-login">
      <style>{`
        .jb-login{--jb-deep:#17142f;--jb-mid:#45205f;--jb-accent:#9b238f;--jb-ink:#172d3d;--jb-muted:#718394;min-height:100vh;min-height:100dvh;display:grid;grid-template-columns:minmax(300px,.9fr) 1.1fr;background:#f3f7fa;color:var(--jb-ink);font-family:Inter,'Hind Siliguri',Arial,sans-serif}
        .jb-login *{box-sizing:border-box}
        .jb-brand{position:relative;isolation:isolate;overflow:hidden;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:48px 34px;background:linear-gradient(145deg,#17142f 0%,#382052 52%,#075d7b 100%);color:#fff;text-align:center}
        .jb-brand:before,.jb-brand:after{content:"";position:absolute;z-index:-1;border:1px solid #ffffff20;border-radius:50%;pointer-events:none}
        .jb-brand:before{width:570px;height:570px;right:-350px;top:-300px;box-shadow:0 0 0 34px #ffffff08,0 0 0 70px #ffffff06}
        .jb-brand:after{width:420px;height:420px;left:-290px;bottom:-240px;box-shadow:0 0 0 32px #ffffff08}
        .jb-brand-inner{display:flex;flex-direction:column;align-items:center;max-width:390px}
        .jb-logo-frame{width:158px;height:158px;display:grid;place-items:center;margin-bottom:25px;padding:17px;border:1px solid #ffffff70;border-radius:34px;background:#fff;box-shadow:0 20px 55px #061b2d55}
        .jb-logo-frame img{width:100%;height:100%;object-fit:contain}
        .jb-brand h2{margin:0;font-size:25px;line-height:1.25;font-weight:800;letter-spacing:.1px}
        .jb-brand .jb-tagline{margin:12px 0 0;color:#e8e1f2;font-size:14px;line-height:1.7}
        .jb-brand-rule{width:44px;height:3px;margin:24px auto 0;border-radius:5px;background:linear-gradient(90deg,#bd35a5,#00a9df)}
        .jb-main{position:relative;display:flex;align-items:center;justify-content:center;min-width:0;padding:76px 34px 42px}
        .jb-top-label{position:absolute;top:27px;right:32px;color:#64798a;font-size:11px;font-weight:800;letter-spacing:1.7px}
        .jb-card{width:min(100%,440px);margin:auto}
        .jb-eyebrow{margin:0 0 9px;color:var(--jb-accent);font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase}
        .jb-title{margin:0;color:var(--jb-ink);font-size:30px;line-height:1.2;font-weight:800;letter-spacing:-.8px}
        .jb-subtitle{margin:11px 0 29px;color:var(--jb-muted);font-size:14px;line-height:1.7}
        .jb-alert{display:flex;gap:10px;align-items:flex-start;margin:0 0 18px;padding:12px 14px;border:1px solid #f1c9c5;border-radius:12px;background:#fff4f2;color:#a33d35;font-size:13px;line-height:1.5}
        .jb-field{margin:0 0 18px}
        .jb-field label{display:block;margin:0 0 8px;color:#30495b;font-size:12px;font-weight:750}
        .jb-input-wrap{position:relative}
        .jb-input{display:block;width:100%;height:52px;border:1px solid #d9e3e9;border-radius:12px;outline:none;padding:0 15px;background:#fff;color:var(--jb-ink);font-size:14px;transition:border-color .18s,box-shadow .18s}
        .jb-input::placeholder{color:#a1afba}
        .jb-input:focus{border-color:#a72b9a;box-shadow:0 0 0 4px #a72b9a18}
        .jb-input.has-toggle{padding-right:76px}
        .jb-show{position:absolute;top:50%;right:9px;transform:translateY(-50%);border:0;border-radius:8px;padding:7px 9px;background:#f7eefa;color:#85247f;font-size:11px;font-weight:800;cursor:pointer}
        .jb-submit{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;height:52px;margin-top:9px;border:0;border-radius:12px;background:linear-gradient(105deg,#92278f 0%,#a72b9a 48%,#078fbd 100%);box-shadow:0 9px 22px #762b8528;color:#fff;font-size:14px;font-weight:800;cursor:pointer;transition:transform .18s,box-shadow .18s}
        .jb-submit:hover:not(:disabled){transform:translateY(-1px);box-shadow:0 12px 24px #762b8538}
        .jb-submit:disabled{opacity:.65;cursor:wait}
        .jb-submit:focus-visible,.jb-show:focus-visible{outline:3px solid #11a6d2;outline-offset:3px}
        .jb-security{display:flex;align-items:center;justify-content:center;gap:7px;margin:19px 0 0;color:#8494a0;font-size:11px}
        .jb-footer{margin:32px 0 0;text-align:center;color:#9aa7b1;font-size:11px}
        .jb-setup{margin-top:25px;border-top:1px solid #e1e9ee;padding-top:17px}
        .jb-setup summary{color:#557082;font-size:12px;font-weight:750;cursor:pointer}
        .jb-setup p{color:#7d8d98;font-size:12px;line-height:1.6}
        .jb-setup label{display:block;margin:11px 0 5px;color:#40586a;font-size:12px;font-weight:700}
        .jb-setup input{width:100%;height:43px;border:1px solid #d9e3e9;border-radius:9px;padding:0 11px;background:#fff;color:var(--jb-ink)}
        .jb-setup button{width:100%;height:45px;margin-top:15px;border:0;border-radius:9px;background:linear-gradient(100deg,#92278f,#078fbd);color:#fff;font-weight:750;cursor:pointer}
        @media(max-width:760px){.jb-login{grid-template-columns:1fr}.jb-brand{min-height:auto;padding:24px 18px 22px}.jb-brand-inner{max-width:100%}.jb-logo-frame{width:82px;height:82px;padding:10px;margin-bottom:11px;border-radius:20px}.jb-brand h2{font-size:18px}.jb-brand .jb-tagline{margin-top:5px;font-size:11px}.jb-brand-rule{margin-top:12px;width:32px}.jb-main{min-height:calc(100dvh - 185px);padding:67px 22px 32px}.jb-top-label{top:19px;right:22px;font-size:9px}.jb-card{max-width:440px}.jb-title{font-size:27px}.jb-subtitle{margin-bottom:23px}}
        @media(max-width:380px){.jb-main{padding-left:17px;padding-right:17px}.jb-title{font-size:25px}.jb-brand{padding-top:19px;padding-bottom:18px}}
        @media(prefers-reduced-motion:reduce){.jb-login *{transition:none!important}}
      `}</style>

      <aside className="jb-brand">
        <div className="jb-brand-inner">
          <div className="jb-logo-frame">
            <img src="/jupiter-logo.png" alt="Jupiter Online Services logo" />
          </div>
          <h2>Jupiter Online Services</h2>
          <p className="jb-tagline">Reliable connectivity. Smarter network management.</p>
          <div className="jb-brand-rule" />
        </div>
      </aside>

      <section className="jb-main">
        <div className="jb-top-label">JUPITERBD · ISP ERP</div>
        <div className="jb-card">
          <p className="jb-eyebrow">SECURE ACCESS</p>
          <h1 className="jb-title">Welcome back</h1>
          <p className="jb-subtitle">আপনার ERP অ্যাকাউন্টে প্রবেশ করতে লগইন করুন।</p>

          {notice && (
            <div role="alert" aria-live="polite" className="jb-alert">
              <span aria-hidden="true">!</span><span>{notice.text}</span>
            </div>
          )}

          <form onSubmit={login}>
            <div className="jb-field">
              <label htmlFor="jb-email">Email address</label>
              <input className="jb-input" id="jb-email" name="email" type="email" autoComplete="username" placeholder="আপনার ইমেইল লিখুন" required maxLength={254} />
            </div>
            <div className="jb-field">
              <label htmlFor="jb-password">Password</label>
              <div className="jb-input-wrap">
                <input className="jb-input has-toggle" id="jb-password" name="password" type={showPassword ? "text" : "password"} autoComplete="current-password" placeholder="আপনার পাসওয়ার্ড লিখুন" required maxLength={256} />
                <button className="jb-show" type="button" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? "লুকান" : "দেখুন"}</button>
              </div>
            </div>
            <button className="jb-submit" type="submit" disabled={busy}>
              {busy ? "যাচাই করা হচ্ছে..." : "লগইন করুন"}
              <span aria-hidden="true">→</span>
            </button>
          </form>

          <div className="jb-security"><span aria-hidden="true">▣</span> সুরক্ষিত লগইন · আপনার সেশন ব্যক্তিগত</div>

          <details className="jb-setup">
            <summary>প্রথমবার Administrator সেটআপ</summary>
            <p>এটি শুধু একবার করা যাবে। Cloudflare Worker settings-এ অন্তত ৩২ অক্ষরের গোপন ADMIN_SETUP_TOKEN সেট করার পর ব্যবহার করুন।</p>
            <form onSubmit={setup}>
              <label htmlFor="jb-token">Setup token</label><input id="jb-token" name="setupToken" type="password" autoComplete="off" required />
              <label htmlFor="jb-name">Administrator name</label><input id="jb-name" name="name" required maxLength={150} />
              <label htmlFor="jb-setup-email">Email</label><input id="jb-setup-email" name="setupEmail" type="email" required maxLength={254} />
              <label htmlFor="jb-phone">Phone (optional)</label><input id="jb-phone" name="phone" type="tel" maxLength={30} />
              <label htmlFor="jb-setup-password">Password (minimum 10 characters)</label><input id="jb-setup-password" name="setupPassword" type="password" autoComplete="new-password" required minLength={10} maxLength={256} />
              <button type="submit" disabled={busy}>{busy ? "অপেক্ষা করুন..." : "Administrator তৈরি করুন"}</button>
            </form>
          </details>

          <p className="jb-footer">© Jupiter Online Services · JupiterBD ISP ERP</p>
        </div>
      </section>
    </main>
  );
}
