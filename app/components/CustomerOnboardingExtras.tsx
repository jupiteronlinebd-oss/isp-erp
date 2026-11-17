import { useRef, useState } from "react";

const safeFields = [
  ["name", "Customer name"],
  ["phone", "Phone"],
  ["mobile_number", "Mobile"],
  ["district", "District"],
  ["upazila", "Thana / Upazila"],
  ["house_number", "House"],
  ["road_number", "Road"],
  ["present_address", "Address"],
  ["package_id", "Package"],
  ["client_profile", "Profile"],
  ["client_type", "Client type"],
  ["billing_status", "Billing status"],
  ["username", "PPPoE username"],
  ["device_serial", "Device MAC / serial"],
  ["latitude", "Latitude"],
  ["longitude", "Longitude"]
] as const;

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  }[char] || char));
}

function readSummary(form: HTMLFormElement) {
  const result: Record<string, string> = {};
  for (const [name, label] of safeFields) {
    const control = form.elements.namedItem(name);
    if (control instanceof HTMLSelectElement) {
      const value = control.selectedOptions[0]?.textContent?.trim() || "";
      if (value && !/^(select|no package|unassigned)/i.test(value)) result[label] = value;
    } else if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
      const value = control.value.trim();
      if (value) result[label] = value;
    }
  }
  return result;
}

function downloadSummary(form: HTMLFormElement, format: "print" | "json") {
  const customer = readSummary(form);
  const payload = {
    schema: "jupiterbd.customer-onboarding-summary.v1",
    generatedAt: new Date().toISOString(),
    customer
  };
  if (format === "json") {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "jupiterbd-onboarding-summary.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  const rows = Object.entries(customer).map(([label, value]) =>
    "<tr><th>" + escapeHtml(label) + "</th><td>" + escapeHtml(value) + "</td></tr>"
  ).join("");
  const page = "<!doctype html><html><head><meta charset=\"utf-8\"><title>JupiterBD Customer Summary</title>" +
    "<style>body{font:14px Arial,sans-serif;color:#1e293b;margin:32px}h1{color:#21465e;font-size:22px}p{color:#64748b}table{width:100%;border-collapse:collapse;margin-top:20px}th,td{text-align:left;border:1px solid #cbd5e1;padding:9px}th{width:32%;background:#f1f5f9}@media print{button{display:none}}</style>" +
    "</head><body><h1>JupiterBD Customer Onboarding Summary</h1><p>Generated " +
    escapeHtml(new Date().toLocaleString()) +
    "</p><table><tbody>" + rows + "</tbody></table><p>This summary contains no PPPoE password or document image.</p>" +
    "<button onclick=\"window.print()\">Print / Save as PDF</button></body></html>";
  const printWindow = window.open("", "_blank");
  if (!printWindow) {
    window.alert("Allow pop-ups for this site, then select Print / Save as PDF again.");
    return;
  }
  printWindow.document.open();
  printWindow.document.write(page);
  printWindow.document.close();
}

export default function CustomerOnboardingExtras() {
  const [enabled, setEnabled] = useState(false);
  const [customerType, setCustomerType] = useState("home");
  const [hasSignature, setHasSignature] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hiddenSignatureRef = useRef<HTMLInputElement>(null);
  const drawingRef = useRef(false);

  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * canvas.width / rect.width,
      y: (event.clientY - rect.top) * canvas.height / rect.height
    };
  };
  const begin = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    const p = point(event);
    if (!canvas || !ctx || !p) return;
    canvas.setPointerCapture(event.pointerId);
    ctx.strokeStyle = "#102a43";
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    drawingRef.current = true;
    setHasSignature(true);
  };
  const move = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const ctx = canvasRef.current?.getContext("2d");
    const p = point(event);
    if (!ctx || !p) return;
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  };
  const finish = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    const canvas = canvasRef.current;
    const hidden = hiddenSignatureRef.current;
    if (canvas && hidden) hidden.value = canvas.toDataURL("image/webp", 0.9);
  };
  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (hiddenSignatureRef.current) hiddenSignatureRef.current.value = "";
    setHasSignature(false);
  };

  return <section style={{ background: "#fff", border: "1px solid #e6e8eb", borderRadius: 15, overflow: "hidden", marginBottom: 16, boxShadow: "0 1px 3px rgba(15,35,55,.04)" }}>
    <header style={{ background: "#21465e", color: "#fff", padding: "12px 16px" }}>
      <strong style={{ fontSize: 13 }}>▣ Paperless e-KYC & Onboarding</strong>
      <div style={{ fontSize: 10, opacity: .85, marginTop: 3 }}>Optional signed onboarding record · existing staff client creation remains available</div>
    </header>
    <div style={{ padding: 15, display: "grid", gap: 14 }}>
      <label style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13, color: "#243448", fontWeight: 700 }}>
        <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />
        Use signed paperless e-KYC for this customer
      </label>
      <input type="hidden" name="onboarding_ekyc" value={enabled ? "1" : "0"} />
      {enabled && <>
        <label style={{ display: "grid", gap: 6, maxWidth: 420, fontSize: 11, color: "#64748b", fontWeight: 700 }}>
          CUSTOMER CATEGORY
          <select name="onboarding_type" value={customerType} onChange={event => setCustomerType(event.target.value)} style={{ padding: 11, border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff" }}>
            <option value="home">Home User</option>
            <option value="corporate_sme">Corporate / SME</option>
          </select>
        </label>
        <div role="status" style={{ padding: 12, borderRadius: 9, background: "#fff7ed", border: "1px solid #fed7aa", color: "#9a3412", fontSize: 12, lineHeight: 1.6 }}>
          Mobile OTP is currently unavailable: ERP SMS sending is disabled and no OTP will be generated or reported as verified. Do not treat this signed record as phone verification.
        </div>
        <label style={{ display: "flex", gap: 9, alignItems: "flex-start", color: "#334155", fontSize: 12, lineHeight: 1.65 }}>
          <input name="onboarding_consent" value="1" type="checkbox" required style={{ marginTop: 3 }} />
          I confirm that the information supplied for this internet connection is accurate, and I agree to the ISP service terms shown to me by the provider. I consent to processing these details for customer onboarding.
        </label>
        <div style={{ display: "grid", gap: 7 }}>
          <strong style={{ fontSize: 12, color: "#334155" }}>Customer signature · draw with finger or mouse</strong>
          <canvas ref={canvasRef} width={800} height={220} onPointerDown={begin} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} style={{ width: "100%", maxWidth: 700, height: 180, border: "1px solid #94a3b8", borderRadius: 10, background: "#fff", touchAction: "none" }} aria-label="Customer signature pad" />
          <input ref={hiddenSignatureRef} name="onboarding_signature" type="hidden" />
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" onClick={clear} style={{ padding: "9px 13px", border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff", color: "#334155" }}>Clear signature</button>
            <span style={{ fontSize: 11, color: hasSignature ? "#166534" : "#64748b" }}>{hasSignature ? "Signature captured; it will be stored privately after the customer is saved." : "Signature required for signed e-KYC."}</span>
          </div>
        </div>
      </>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 9, borderTop: "1px solid #e2e8f0", paddingTop: 12 }}>
        <button type="button" onClick={() => {
          const form = document.querySelector<HTMLFormElement>('form[enctype="multipart/form-data"]');
          if (form) downloadSummary(form, "print");
        }} style={{ padding: "9px 12px", border: "1px solid #21465e", borderRadius: 8, background: "#fff", color: "#21465e", fontWeight: 700 }}>Print / Save Summary as PDF</button>
        <button type="button" onClick={() => {
          const form = document.querySelector<HTMLFormElement>('form[enctype="multipart/form-data"]');
          if (form) downloadSummary(form, "json");
        }} style={{ padding: "9px 12px", border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff", color: "#334155", fontWeight: 700 }}>Download safe JSON summary</button>
      </div>
      <small style={{ color: "#64748b", lineHeight: 1.5 }}>Summary export excludes passwords, document numbers, images and signatures. Payment confirmation and router provisioning continue through the ERP’s existing server-side flows.</small>
    </div>
  </section>;
}
