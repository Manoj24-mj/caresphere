"use strict";

const nodemailer = require("nodemailer");

class EmailDeliveryError extends Error {
  constructor(
    message = "Unable to send login verification email right now.",
    statusCode = 503,
    code = "EMAIL_DELIVERY_FAILED"
  ) {
    super(message);
    this.name = "EmailDeliveryError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));
}

function resolveSmtpConfig(env = process.env) {
  const host = String(env.SMTP_HOST || "").trim();
  const port = Number(env.SMTP_PORT || 587);
  const secure = String(env.SMTP_SECURE || "").toLowerCase() === "true" || port === 465;
  const user = String(env.SMTP_USER || "").trim();
  const pass = String(env.SMTP_PASSWORD || env.SMTP_PASS || "").trim();
  const from = String(env.SMTP_FROM || user || "no-reply@caresphere.local").trim();
  const devMode = String(env.NODE_ENV || "").toLowerCase() !== "production" &&
    String(env.EMAIL_DEV_TRANSPORT || "").trim().toLowerCase() === "json";

  if (!host) {
    if (devMode) {
      return { configured: true, mode: "dev_json", from };
    }
    return { configured: false, reason: "SMTP_HOST is not configured." };
  }

  return {
    configured: true,
    mode: "smtp",
    host,
    port: Number.isFinite(port) && port > 0 ? port : 587,
    secure,
    auth: user && pass ? { user, pass } : undefined,
    from
  };
}

function buildLoginOtpEmailContent({ otp, recipientName = "CareSphere User", expiresInMinutes = 5 }) {
  const subject = "CareSphere — Your Login Verification Code";
  const safeName = escapeHtml(recipientName);
  const safeOtp = escapeHtml(otp);
  const safeMinutes = escapeHtml(expiresInMinutes);

  const text = [
    "CareSphere — Login Verification",
    "",
    `Hello ${recipientName},`,
    "",
    `Your CareSphere one-time verification code is: ${otp}`,
    "",
    `This code expires in ${expiresInMinutes} minutes and can only be used once.`,
    "Security Warning: CareSphere staff will never ask you for this verification code. Do not share it with anyone.",
    "",
    "If you did not request this login attempt, you can safely ignore this email and review your account password."
  ].join("\n");

  const html = `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${subject}</title></head>
<body style="margin:0;padding:24px;background:#F1F5F9;font-family:Segoe UI,Arial,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:14px;overflow:hidden;">
    <tr>
      <td style="background:#0F172A;padding:20px 24px;color:#FFFFFF;">
        <div style="font-size:20px;font-weight:700;letter-spacing:0.2px;">CareSphere</div>
        <div style="font-size:12px;color:#93C5FD;margin-top:4px;">Integrated Healthcare Platform · Security Verification</div>
      </td>
    </tr>
    <tr>
      <td style="padding:24px;">
        <h1 style="margin:0 0 12px;font-size:18px;color:#0F172A;">Login Verification</h1>
        <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#334155;">Hello ${safeName}, use the one-time verification code below to finish signing in to your CareSphere account.</p>
        <div style="margin:20px 0;padding:18px;background:#EFF6FF;border:1px solid #BFDBFE;border-radius:10px;text-align:center;">
          <div style="font-size:32px;font-weight:800;letter-spacing:8px;color:#1D4ED8;">${safeOtp}</div>
          <div style="margin-top:8px;font-size:12px;color:#475569;">Expires in ${safeMinutes} minutes · Single use only</div>
        </div>
        <div style="padding:12px 14px;background:#FFFBEB;border-left:4px solid #F59E0B;border-radius:6px;font-size:12.5px;color:#78350F;line-height:1.5;margin-bottom:14px;">
          <strong>Security Warning:</strong> Never share this code with anyone. CareSphere clinicians, support staff, and administrators will never ask you for this verification code.
        </div>
        <p style="margin:0;font-size:12.5px;color:#64748B;line-height:1.5;">If you did not initiate this sign-in request, please ignore this email and consider updating your CareSphere password.</p>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

  return { subject, text, html };
}

function createEmailService({ transporter = null, env = process.env } = {}) {
  let cachedTransport = transporter;
  let cachedSignature = "";

  function getTransport() {
    if (cachedTransport) {
      const cfg = resolveSmtpConfig(env);
      return { transport: cachedTransport, from: cfg.from || "no-reply@caresphere.local" };
    }

    const cfg = resolveSmtpConfig(env);
    if (!cfg.configured) {
      throw new EmailDeliveryError(cfg.reason || "SMTP email service is not configured.");
    }

    const sig = JSON.stringify({
      mode: cfg.mode,
      host: cfg.host || "",
      port: cfg.port || 0,
      secure: Boolean(cfg.secure),
      user: cfg.auth?.user || ""
    });

    if (!cachedTransport || sig !== cachedSignature) {
      cachedSignature = sig;
      if (cfg.mode === "dev_json") {
        cachedTransport = nodemailer.createTransport({ jsonTransport: true });
      } else {
        cachedTransport = nodemailer.createTransport({
          host: cfg.host,
          port: cfg.port,
          secure: cfg.secure,
          ...(cfg.auth ? { auth: cfg.auth } : {})
        });
      }
    }

    return { transport: cachedTransport, from: cfg.from };
  }

  async function sendLoginOtpEmail({ to, otp, recipientName, expiresInSeconds = 300 }) {
    if (!to || typeof to !== "string" || !to.includes("@")) {
      throw new EmailDeliveryError("Verified recipient email is missing for OTP delivery.", 400, "INVALID_EMAIL");
    }
    if (!/^\d{6}$/.test(String(otp || "").trim())) {
      throw new EmailDeliveryError("Invalid OTP payload for delivery.", 500, "OTP_INTERNAL_ERROR");
    }

    const { transport, from } = getTransport();
    const { subject, text, html } = buildLoginOtpEmailContent({
      otp: String(otp).trim(),
      recipientName: recipientName || "CareSphere User",
      expiresInMinutes: Math.max(1, Math.round(expiresInSeconds / 60))
    });

    try {
      const info = await transport.sendMail({
        from,
        to: to.trim().toLowerCase(),
        subject,
        text,
        html
      });
      return {
        delivered: true,
        messageId: info?.messageId || null
      };
    } catch (err) {
      throw new EmailDeliveryError(`Failed to deliver OTP email (${err?.code || "SMTP_ERROR"}).`);
    }
  }

  return {
    sendLoginOtpEmail,
    getHealthSnapshot: () => resolveSmtpConfig(env)
  };
}

module.exports = {
  EmailDeliveryError,
  resolveSmtpConfig,
  buildLoginOtpEmailContent,
  createEmailService
};
