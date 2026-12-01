// Sends queued notification emails through Resend.
//
// The database starts this function, never a browser: pg_net calls it when a
// confirmation or cancellation is queued, and pg_cron every minute as the
// backstop (see the notifications migration). Both send the shared secret in
// x-notifications-secret, so JWT verification is off (supabase/config.toml).
//
// Each run claims batches with claim_notifications, which never hands the same
// row to two overlapping runs, and records each email as sent, failed (retried
// by a later run) or skipped. 

import { createClient } from "@supabase/supabase-js";
import { requireEnv } from "../_shared/http.ts";
import { type Notification, render } from "./templates.ts";

const secret = requireEnv("NOTIFICATIONS_SECRET");
// The public site's address, base path included; the manage link is built on it.
const siteUrl = requireEnv("PUBLIC_SITE_URL");
const resendKey = Deno.env.get("RESEND_API_KEY") || null;
// e.g. "Quilting for Community <classes@mail.quiltingforcommunity.org>"
const from = resendKey ? requireEnv("NOTIFICATIONS_FROM") : "";
// Set on dev and QA so test registrations never email real people.
const redirectTo = Deno.env.get("NOTIFICATIONS_REDIRECT_TO") || null;
// Pause between sends, to stay under Resend's per-second rate limit.
const sendIntervalMs = Number(Deno.env.get("NOTIFICATIONS_SEND_INTERVAL_MS") ?? 500);

// Domains reserved for examples and testing. Mail to them can
// never be delivered, and every test registration uses one, so they are skipped
// even when a Resend key and a redirect address are set.
const RESERVED_DOMAIN = /^(?:.+\.)?(?:example\.(?:com|net|org)|test|example|invalid|localhost)$/i;

function isReserved(address: string): boolean {
    return RESERVED_DOMAIN.test(address.slice(address.lastIndexOf("@") + 1));
}

const BATCH_SIZE = 20;
const MAX_BATCHES = 5;

const admin = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
});

type Outcome = "sent" | "failed" | "skipped";

function reply(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function record(id: string, outcome: Outcome, details: Record<string, unknown>): Promise<void> {
    const { error } = await admin.from("notifications").update({ status: outcome, ...details }).eq("id", id);
    if (error) console.error(`send-notifications: could not record ${outcome} for ${id}`, error);
}

async function deliver(n: Notification): Promise<Outcome> {
    if (isReserved(n.to)) {
        await record(n.id, "skipped", { last_error: "Reserved test address; not sent" });
        return "skipped";
    }
    if (!resendKey) {
        await record(n.id, "skipped", { last_error: "RESEND_API_KEY is not set" });
        return "skipped";
    }

    try {
        const email = render(n, siteUrl);
        const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${resendKey}`,
                "Content-Type": "application/json",
                "Idempotency-Key": n.id,
            },
            body: JSON.stringify({
                from,
                to: [redirectTo ?? n.to],
                subject: redirectTo ? `[for ${n.to}] ${email.subject}` : email.subject,
                text: email.text,
                html: email.html,
            }),
        });
        const body = await response.text();
        if (!response.ok) {
            await record(n.id, "failed", { last_error: `Resend ${response.status}: ${body.slice(0, 500)}` });
            return "failed";
        }
        const messageId = (JSON.parse(body) as { id?: string }).id ?? null;
        await record(n.id, "sent", { sent_at: new Date().toISOString(), provider_message_id: messageId, last_error: null });
        return "sent";
    } catch (error) {
        await record(n.id, "failed", { last_error: String(error).slice(0, 500) });
        return "failed";
    }
}

Deno.serve(async (req) => {
    if (req.method !== "POST") {
        return reply({ error: "Method not allowed" }, 405);
    }
    if (req.headers.get("x-notifications-secret") !== secret) {
        return reply({ error: "Unauthorized" }, 401);
    }

    const counts: Record<Outcome, number> = { sent: 0, failed: 0, skipped: 0 };
    try {
        for (let batch = 0; batch < MAX_BATCHES; batch++) {
            const { data, error } = await admin.rpc("claim_notifications", { p_limit: BATCH_SIZE });
            if (error) throw error;
            const notifications = (data ?? []) as Notification[];

            for (const n of notifications) {
                const outcome = await deliver(n);
                counts[outcome]++;
                if (outcome !== "skipped" && sendIntervalMs > 0) {
                    await new Promise((resolve) => setTimeout(resolve, sendIntervalMs));
                }
            }
            if (notifications.length < BATCH_SIZE) break;
        }
    } catch (error) {
        console.error("send-notifications: could not claim notifications", error);
        return reply({ error: "Claim failed", ...counts }, 500);
    }
    return reply(counts);
});
