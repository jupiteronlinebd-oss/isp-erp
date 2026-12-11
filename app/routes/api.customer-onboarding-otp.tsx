import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {
  customerOtpHmacHex,
  getCustomerOtpSecret,
  normalizeBangladeshMobile
} from "../lib/customer-onboarding-otp.server";
import { allowsLegacySmsInstallation, generateSmsOtp, getSmsConfig, isSmsModuleEnabled, sendSms } from "../lib/sms";

type OtpEnv = AuthEnv & {
  CUSTOMER_OTP_SECRET?: string;
  NID_ENCRYPTION_KEY?: string;
};

function json(data: Record<string, unknown>, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "Pragma": "no-cache" } });
}

async function audit(env: OtpEnv, staffId: number, action: string, challengeId: string, extra: Record<string, unknown>) {
  await env.DB.prepare(
    "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)"
  ).bind(staffId, action, "customers", "customer_onboarding_otp", challengeId, JSON.stringify(extra)).run();
}

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST" || !isSameOrigin(request)) return json({ success: false, error: "Same-origin POST required." }, 403);
  const env = context.cloudflare.env as OtpEnv;
  // Legacy challenge rows have no tenant predicate. Fence send and verify
  // before session/challenge access until managed tenant OTP is integrated.
  if (!allowsLegacySmsInstallation(env)) return json({ success: false, error: "OTP requires an isolated installation." }, 403);
  const staff = await getStaffSession(env, request);
  if (!staff) return json({ success: false, error: "Staff login required." }, 401);
  if (!hasPermission(staff, "customers.create") && !hasPermission(staff, "customers.update")) {
    return json({ success: false, error: "Customer create or update permission required." }, 403);
  }
  const secret = getCustomerOtpSecret(env);
  if (!secret) return json({ success: false, error: "OTP signing secret is not configured. Ask an administrator to configure the protected Worker secret." }, 503);
  let input: Record<string, unknown>;
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ success: false, error: "Invalid request body." }, 400);
    input = body as Record<string, unknown>;
  } catch {
    return json({ success: false, error: "Invalid JSON request." }, 400);
  }

  const intent = String(input.intent || "");
  const phone = normalizeBangladeshMobile(input.phone);
  if (!phone) return json({ success: false, error: "Enter a valid Bangladesh mobile number." }, 400);
  const phoneHash = await customerOtpHmacHex(secret, "phone:" + phone);
  const ip = (request.headers.get("CF-Connecting-IP") || "unknown").slice(0, 80);
  const ipHash = await customerOtpHmacHex(secret, "ip:" + ip);

  if (intent === "send") {
    if (!await isSmsModuleEnabled(env.DB)) return json({ success: false, error: "SMS module is disabled. No OTP was sent." }, 403);
    const sms = await getSmsConfig(env.DB);
    if (!sms?.apiUrl || !sms.apiKey) {
      return json({ success: false, error: "SMS gateway is not configured. No OTP was sent." }, 503);
    }
    try {
      const url = new URL(sms.apiUrl);
      if (url.protocol !== "https:" || url.username || url.password) {
        return json({ success: false, error: "The configured SMS gateway must use a secure HTTPS URL." }, 503);
      }
    } catch {
      return json({ success: false, error: "The configured SMS gateway URL is invalid." }, 503);
    }

    const challengeId = crypto.randomUUID();
    let code:string;
    try {
      code = generateSmsOtp(4);
    } catch {
      return json({ success: false, error: "OTP generation unavailable. No OTP was sent." }, 503);
    }
    const otpHash = await customerOtpHmacHex(secret, "code:" + challengeId + ":" + code);
    // Reserve a challenge and enforce all issuance quotas in one SQLite write.
    // Concurrent requests cannot pass a stale count before inserting.
    const reserved = await env.DB.prepare(`INSERT INTO customer_onboarding_otp_challenges(challenge_id,phone_hash,ip_hash,staff_id,otp_hash,status,attempt_count,otp_expires_at)
      SELECT ?,?,?,?,?,'pending',0,datetime('now')
      WHERE (SELECT COUNT(*) FROM customer_onboarding_otp_challenges WHERE phone_hash=? AND created_at>=datetime('now','-1 hour'))<3
        AND (SELECT COUNT(*) FROM customer_onboarding_otp_challenges WHERE staff_id=? AND created_at>=datetime('now','-1 hour'))<30
        AND (SELECT COUNT(*) FROM customer_onboarding_otp_challenges WHERE ip_hash=? AND created_at>=datetime('now','-1 hour'))<15
      RETURNING challenge_id`)
      .bind(challengeId, phoneHash, ipHash, staff.staffId, otpHash, phoneHash, staff.staffId, ipHash)
      .first<{challenge_id:string}>();
    if (!reserved) return json({ success: false, error: "OTP rate limit reached. Try again later." }, 429);
    if (reserved.challenge_id !== challengeId) return json({ success: false, error: "OTP reservation could not be confirmed. No OTP was sent." }, 503);

    let sent = false;
    try {
      // Issuance quotas and HMAC work are asynchronous. Revalidate the exact
      // staff identity and permission after reserving, before provider I/O.
      if (allowsLegacySmsInstallation(env)) {
        const current = await getStaffSession(env, request);
        if (current && current.staffId === staff.staffId &&
            (hasPermission(current, "customers.create") || hasPermission(current, "customers.update")) &&
            allowsLegacySmsInstallation(env) && await isSmsModuleEnabled(env.DB)) {
          const result = await sendSms(env.DB, phone, "e-KYC verification code: " + code + ". It expires in 5 minutes. Do not share this code.", challengeId);
          sent = result.success;
        }
      }
    } catch {
      sent = false;
    }
    if (!sent) {
      await env.DB.prepare("UPDATE customer_onboarding_otp_challenges SET status='failed' WHERE challenge_id=? AND status='pending'").bind(challengeId).run();
      await audit(env, staff.staffId, "customer.onboarding.otp.send_failed", challengeId, { phone_hash: phoneHash });
      return json({ success: false, error: "SMS could not be sent. Check the gateway configuration and try again." }, 502);
    }
    // Provider I/O may take seconds. A revoked session or disabled module
    // must not turn an already-submitted but still expired OTP into a valid one.
    let activationAuthorized = false;
    try {
      if (allowsLegacySmsInstallation(env)) {
        const current = await getStaffSession(env, request);
        activationAuthorized = !!current && current.staffId === staff.staffId &&
          (hasPermission(current, "customers.create") || hasPermission(current, "customers.update")) &&
          allowsLegacySmsInstallation(env) && await isSmsModuleEnabled(env.DB);
      }
    } catch {
      activationAuthorized = false;
    }
    if (!activationAuthorized) {
      await env.DB.prepare("UPDATE customer_onboarding_otp_challenges SET status='failed' WHERE challenge_id=? AND phone_hash=? AND staff_id=? AND otp_hash=? AND status='pending' AND attempt_count=0 AND otp_expires_at=created_at")
        .bind(challengeId, phoneHash, staff.staffId, otpHash).run();
      await audit(env, staff.staffId, "customer.onboarding.otp.activation_denied", challengeId, { phone_hash: phoneHash });
      return json({ success: false, error: "OTP authorization changed. Request a new code." }, 403);
    }
    // The reserved challenge starts expired: a pending provider call or an
    // ambiguous/failed delivery must not make an OTP verifiable. Activate
    // only this unchanged reservation after explicit provider acceptance.
    // Keep the original five-minute deadline, not a fresh retry window.
    const issued = await env.DB.prepare(
      "UPDATE customer_onboarding_otp_challenges SET otp_expires_at=datetime(created_at,'+5 minutes') WHERE challenge_id=? AND phone_hash=? AND staff_id=? AND otp_hash=? AND status='pending' AND attempt_count=0 AND otp_expires_at=created_at AND datetime(created_at,'+5 minutes')>datetime('now') RETURNING unixepoch(otp_expires_at)-unixepoch('now') AS expires_in_seconds"
    ).bind(challengeId, phoneHash, staff.staffId, otpHash).first<{expires_in_seconds:number}>().catch(() => null);
    if (!issued || !Number.isInteger(issued.expires_in_seconds) || issued.expires_in_seconds <= 0 || issued.expires_in_seconds > 300) {
      // An ambiguous RETURNING receipt can follow a committed activation.
      // Best-effort revoke only our exact still-pending challenge, never an
      // unrelated or already consumed/verified reservation.
      try {
        await env.DB.prepare("UPDATE customer_onboarding_otp_challenges SET status='failed' WHERE challenge_id=? AND phone_hash=? AND staff_id=? AND otp_hash=? AND status='pending' AND otp_expires_at IN (created_at,datetime(created_at,'+5 minutes'))")
          .bind(challengeId, phoneHash, staff.staffId, otpHash).run();
      } catch { /* A database outage may prevent revocation. Do not report success. */ }
      await audit(env, staff.staffId, "customer.onboarding.otp.activation_failed", challengeId, { phone_hash: phoneHash });
      return json({ success: false, error: "OTP could not be activated. Request a new code." }, 409);
    }
    await audit(env, staff.staffId, "customer.onboarding.otp.sent", challengeId, { phone_hash: phoneHash, expires_in_seconds: issued.expires_in_seconds });
    return json({ success: true, challengeId, expiresInSeconds: issued.expires_in_seconds });
  }

  if (intent === "verify") {
    const challengeId = String(input.challengeId || "");
    const code = String(input.code || "");
    if (!/^[0-9a-f-]{36}$/i.test(challengeId) || !/^[0-9]{4}$/.test(code)) {
      return json({ success: false, error: "Enter the 4-digit OTP sent to this number." }, 400);
    }
    const challenge = await env.DB.prepare(
      "SELECT challenge_id,otp_hash,status,attempt_count FROM customer_onboarding_otp_challenges " +
      "WHERE challenge_id=? AND phone_hash=? AND staff_id=? AND otp_expires_at>datetime('now') LIMIT 1"
    ).bind(challengeId, phoneHash, staff.staffId).first<{challenge_id:string;otp_hash:string;status:string;attempt_count:number}>();
    if (!challenge || challenge.challenge_id !== challengeId || !Number.isInteger(challenge.attempt_count) || challenge.attempt_count < 0 || challenge.attempt_count > 5) return json({ success: false, error: "OTP expired or could not be verified. Send a new code." }, 400);
    if (challenge.status !== "verified" && (challenge.status !== "pending" || Number(challenge.attempt_count) >= 5)) {
      return json({ success: false, error: "OTP is no longer valid. Send a new code." }, 400);
    }
    const submittedHash = await customerOtpHmacHex(secret, "code:" + challengeId + ":" + code);
    // HMAC and challenge reads are asynchronous: recheck authorization
    // before verifying, incrementing attempts or reporting idempotent success.
    const current = await getStaffSession(env, request);
    if (!current || current.staffId !== staff.staffId ||
        (!hasPermission(current, "customers.create") && !hasPermission(current, "customers.update")) ||
        !allowsLegacySmsInstallation(env)) {
      return json({ success: false, error: "OTP authorization changed. Sign in again." }, 403);
    }
    // Idempotent success requires the original code and a still-valid,
    // unconsumed verified challenge, not a stale SELECT snapshot.
    if (challenge.status === "verified") {
      if (submittedHash !== challenge.otp_hash) return json({ success: false, error: "The OTP does not match." }, 400);
      const stillVerified = await env.DB.prepare(
        "SELECT challenge_id FROM customer_onboarding_otp_challenges WHERE challenge_id=? AND phone_hash=? AND staff_id=? AND otp_hash=? AND status='verified' AND otp_expires_at>datetime('now') LIMIT 1"
      ).bind(challengeId, phoneHash, staff.staffId, submittedHash).first<{challenge_id:string}>();
      if (stillVerified?.challenge_id !== challengeId) return json({ success: false, error: "OTP expired or was already used. Send a new code." }, 409);
      return json({ success: true, challengeId, verified: true });
    }
    if (submittedHash !== challenge.otp_hash) {
      // Increment the persisted counter atomically: concurrent reads must not
      // overwrite one another's attempts or revive expired/consumed challenges.
      // Fence both writes against the exact hash read before the HMAC await.
      const failed = await env.DB.prepare(
        "UPDATE customer_onboarding_otp_challenges SET attempt_count=attempt_count+1,status=CASE WHEN attempt_count+1>=5 THEN 'failed' ELSE 'pending' END WHERE challenge_id=? AND phone_hash=? AND staff_id=? AND otp_hash=? AND status='pending' AND attempt_count<5 AND otp_expires_at>datetime('now') RETURNING attempt_count"
      ).bind(challengeId, phoneHash, staff.staffId, challenge.otp_hash).first<{attempt_count:number}>();
      if (!failed || !Number.isInteger(failed.attempt_count) || failed.attempt_count < 1 || failed.attempt_count > 5) return json({ success: false, error: "OTP expired or was already used. Send a new code." }, 409);
      return json({ success: false, error: failed.attempt_count >= 5 ? "Too many wrong codes. Send a new OTP." : "The OTP does not match." }, 400);
    }
    const updated = await env.DB.prepare(
      "UPDATE customer_onboarding_otp_challenges SET status='verified',verified_at=datetime('now') WHERE challenge_id=? AND phone_hash=? AND staff_id=? AND otp_hash=? AND status='pending' AND attempt_count<5 AND otp_expires_at>datetime('now')"
    ).bind(challengeId, phoneHash, staff.staffId, submittedHash).run();
    if (updated?.success !== true || updated.meta?.changes !== 1) return json({ success: false, error: "OTP expired or was already used. Send a new code." }, 409);
    await audit(env, staff.staffId, "customer.onboarding.otp.verified", challengeId, { phone_hash: phoneHash });
    return json({ success: true, challengeId, verified: true });
  }

  return json({ success: false, error: "Unknown OTP action." }, 400);
}
