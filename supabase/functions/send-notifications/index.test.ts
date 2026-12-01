import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fakeQuery, loadFunction } from "../_shared/test_helpers.ts";
import type { Notification } from "./templates.ts";

const { admin } = vi.hoisted(() => ({ admin: { from: vi.fn(), rpc: vi.fn() } }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => admin }));

const SECRET = "test-notifications-secret";
const ENV = {
    NOTIFICATIONS_SECRET: SECRET,
    PUBLIC_SITE_URL: "https://example.org/Q4C-website/",
    NOTIFICATIONS_FROM: "Quilting for Community <classes@quilters.org>",
    NOTIFICATIONS_SEND_INTERVAL_MS: "0",
    SUPABASE_URL: "http://localhost:54321",
    SUPABASE_SERVICE_ROLE_KEY: "service-role",
};

function notification(overrides: Partial<Notification> = {}): Notification {
    return {
        id: "11111111-2222-4333-8444-555555555555",
        type: "registration_confirmed",
        to: "gwen@quilters.org",
        name: "Gwen",
        event_name: "Intro to Quilting",
        amount_paid: 3000,
        manage_token: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        sessions: [
            { part: 1, start_at: "2026-12-05T18:00:00Z", end_at: "2026-12-05T20:00:00Z" },
            { part: 2, start_at: "2026-12-12T18:00:00Z", end_at: "2026-12-12T20:00:00Z" },
        ],
        ...overrides,
    };
}

function request(secret: string | null = SECRET, method = "POST"): Request {
    return new Request("http://localhost/functions/v1/send-notifications", {
        method,
        headers: secret ? { "x-notifications-secret": secret } : {},
        body: method === "POST" ? "{}" : undefined,
    });
}

/** claim_notifications returns these batches in turn, then nothing. */
function claims(...batches: Notification[][]) {
    for (const batch of batches) admin.rpc.mockResolvedValueOnce({ data: batch, error: null });
    admin.rpc.mockResolvedValue({ data: [], error: null });
}

/** The updates recorded on the notifications table, in order. */
const updates: { values: Record<string, unknown>; id: unknown }[] = [];

const fetchMock = vi.fn();

async function load(env: Record<string, string> = ENV) {
    vi.resetModules();
    return loadFunction(() => import("./index.ts"), env);
}

describe("send-notifications", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        updates.length = 0;
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.stubGlobal("fetch", fetchMock);
        admin.from.mockImplementation(() => {
            const query = fakeQuery({ data: null, error: null });
            query.update.mockImplementation((values: Record<string, unknown>) => {
                query.eq.mockImplementation((_column: string, id: unknown) => {
                    updates.push({ values, id });
                    return query;
                });
                return query;
            });
            return query;
        });
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({ id: "re_msg_1" }), { status: 200 }));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    test("only the database, holding the shared secret, can start a run", async () => {
        const handler = await load({ ...ENV, RESEND_API_KEY: "re_test" });
        expect((await handler(request(SECRET, "GET"))).status).toBe(405);
        expect((await handler(request(null))).status).toBe(401);
        expect((await handler(request("wrong"))).status).toBe(401);
        expect(admin.rpc).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test("sends each claimed email through Resend with its id as the idempotency key", async () => {
        const handler = await load({ ...ENV, RESEND_API_KEY: "re_test" });
        claims([notification()]);

        const response = await handler(request());
        expect(await response.json()).toEqual({ sent: 1, failed: 0, skipped: 0 });

        expect(admin.rpc).toHaveBeenCalledWith("claim_notifications", { p_limit: 20 });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe("https://api.resend.com/emails");
        expect(init.headers).toMatchObject({
            Authorization: "Bearer re_test",
            "Idempotency-Key": "11111111-2222-4333-8444-555555555555",
        });
        const body = JSON.parse(init.body);
        expect(body).toMatchObject({
            from: ENV.NOTIFICATIONS_FROM,
            to: ["gwen@quilters.org"],
            subject: "You're registered: Intro to Quilting",
        });
        // both parts, in the studio's time zone, the amount and the manage link
        expect(body.text).toContain("Part 1: Saturday, December 5, 2026, 10:00 AM – 12:00 PM");
        expect(body.text).toContain("Part 2: Saturday, December 12, 2026, 10:00 AM – 12:00 PM");
        expect(body.text).toContain("Payment received: $30.00.");
        expect(body.text).toContain(
            "https://example.org/Q4C-website/classes/manage?token=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        );
        expect(body.html).toContain('<a href="https://example.org/Q4C-website/classes/manage?token=');

        expect(updates).toEqual([{
            id: "11111111-2222-4333-8444-555555555555",
            values: expect.objectContaining({ status: "sent", provider_message_id: "re_msg_1", last_error: null }),
        }]);
    });

    test("a Resend error marks the email failed so a later run retries it", async () => {
        const handler = await load({ ...ENV, RESEND_API_KEY: "re_test" });
        claims([notification({ id: "n1" }), notification({ id: "n2" })]);
        fetchMock
            .mockResolvedValueOnce(new Response('{"message":"rate limited"}', { status: 429 }))
            .mockRejectedValueOnce(new Error("network down"));

        const response = await handler(request());
        expect(await response.json()).toEqual({ sent: 0, failed: 2, skipped: 0 });
        expect(updates).toEqual([
            { id: "n1", values: { status: "failed", last_error: 'Resend 429: {"message":"rate limited"}' } },
            { id: "n2", values: { status: "failed", last_error: "Error: network down" } },
        ]);
    });

    test("without a Resend key, emails are marked skipped and nothing is sent", async () => {
        const handler = await load();
        claims([notification()]);

        const response = await handler(request());
        expect(await response.json()).toEqual({ sent: 0, failed: 0, skipped: 1 });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(updates[0].values).toEqual({ status: "skipped", last_error: "RESEND_API_KEY is not set" });
    });

    test("emails to reserved test domains are never sent, even with a redirect", async () => {
        const handler = await load({ ...ENV, RESEND_API_KEY: "re_test", NOTIFICATIONS_REDIRECT_TO: "team@quilters.org" });
        const reserved = ["a@example.com", "b@sub.example.org", "C@EXAMPLE.NET", "d@school.test", "e@x.invalid", "f@localhost"];
        claims(reserved.map((to, i) => notification({ id: `r${i}`, to })));

        const response = await handler(request());
        expect(await response.json()).toEqual({ sent: 0, failed: 0, skipped: reserved.length });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(updates.map((u) => u.values)).toEqual(
            reserved.map(() => ({ status: "skipped", last_error: "Reserved test address; not sent" })),
        );
    });

    test("only reserved domains are skipped", async () => {
        const handler = await load({ ...ENV, RESEND_API_KEY: "re_test" });
        claims([notification({ to: "someone@example.community" }), notification({ id: "n2", to: "me@notexample.com" })]);
        expect(await (await handler(request())).json()).toEqual({ sent: 2, failed: 0, skipped: 0 });
    });

    test("on dev and QA every email goes to the redirect address", async () => {
        const handler = await load({ ...ENV, RESEND_API_KEY: "re_test", NOTIFICATIONS_REDIRECT_TO: "team@quilters.org" });
        claims([notification()]);

        await handler(request());
        const body = JSON.parse(fetchMock.mock.calls[0][1].body);
        expect(body.to).toEqual(["team@quilters.org"]);
        expect(body.subject).toBe("[for gwen@quilters.org] You're registered: Intro to Quilting");
    });

    test("keeps claiming while batches come back full", async () => {
        const handler = await load({ ...ENV, RESEND_API_KEY: "re_test" });
        const full = Array.from({ length: 20 }, (_, i) => notification({ id: `a${i}` }));
        claims(full, [notification({ id: "b0" })]);

        const response = await handler(request());
        expect(await response.json()).toEqual({ sent: 21, failed: 0, skipped: 0 });
        expect(admin.rpc).toHaveBeenCalledTimes(2);
    });

    test("a claim error ends the run with a 500", async () => {
        const handler = await load({ ...ENV, RESEND_API_KEY: "re_test" });
        admin.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
        expect((await handler(request())).status).toBe(500);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test("free, cancelled and reminder emails", async () => {
        const handler = await load({ ...ENV, RESEND_API_KEY: "re_test" });
        claims([
            notification({ id: "free", amount_paid: null, sessions: [notification().sessions[0]] }),
            notification({ id: "cancelled", type: "registration_cancelled" }),
            notification({ id: "reminder", type: "session_reminder", sessions: [notification().sessions[1]], name: null }),
        ]);
        await handler(request());
        const [free, cancelled, reminder] = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));

        expect(free.text).toContain("Saturday, December 5, 2026, 10:00 AM – 12:00 PM");
        expect(free.text).not.toContain("Part 1");
        expect(free.text).not.toContain("Payment received");
        expect(free.text).toContain("To view or cancel your registration");

        expect(cancelled.subject).toBe("Registration cancelled: Intro to Quilting");
        expect(cancelled.text).not.toContain("manage?token");

        expect(reminder.subject).toBe("Reminder: Intro to Quilting is coming up");
        expect(reminder.text).toMatch(/^Hi,\n/);
        expect(reminder.text).toContain("Saturday, December 12, 2026");
    });

    test("names from the database are escaped in the HTML", async () => {
        const handler = await load({ ...ENV, RESEND_API_KEY: "re_test" });
        claims([notification({ name: "<script>x</script>", event_name: "Quilts & Co" })]);
        await handler(request());
        const body = JSON.parse(fetchMock.mock.calls[0][1].body);
        expect(body.html).toContain("Hi &lt;script&gt;x&lt;/script&gt;,");
        expect(body.html).toContain("Quilts &amp; Co");
        expect(body.html).not.toContain("<script>");
    });
});
