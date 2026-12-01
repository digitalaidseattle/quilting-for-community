import { createClient } from "@supabase/supabase-js";
import process from "node:process";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

// Covers the database side of email notifications: which registration changes
// queue an email, reminders, and claiming. Sending is covered by the
// send-notifications function tests.

const SUPABASE_URL = "http://localhost:54321";

const serviceRoleClient = createClient(SUPABASE_URL, process.env.SUPABASE_SECRET_KEY || "undefined");
const anonClient = createClient(SUPABASE_URL, process.env.VITE_SUPABASE_ANON_KEY || "undefined", {
    auth: { persistSession: false, autoRefreshToken: false },
});

const TEST_PREFIX = "NOTIFICATIONS_TEST_";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function futureIso(ms: number): string {
    return new Date(Date.now() + ms).toISOString();
}

type Notification = {
    id: string;
    type: string;
    to_address: string;
    profile_id: string | null;
    event_id: string | null;
    order_id: string | null;
    registration_ids: string[];
    status: string;
};

async function createEvent(overrides: Record<string, unknown> = {}): Promise<string> {
    const { data, error } = await serviceRoleClient
        .from("events")
        .insert({
            name: `${TEST_PREFIX}${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            status: "published",
            max_seats: 5,
            volunteer_seat_count: 1,
            price_min: 0,
            price: 0,
            price_max: 0,
            ...overrides,
        })
        .select("id")
        .single();
    if (error) throw error;
    return data.id;
}

let instructorId: string;

async function createInstructor(): Promise<string> {
    const { data, error } = await serviceRoleClient
        .from("profiles")
        .insert({ email: `${TEST_PREFIX}instructor_${Date.now()}@example.com`.toLowerCase(), name: "Test Instructor" })
        .select("id")
        .single();
    if (error) throw error;
    return data.id;
}

async function createSession(eventId: string, startInMs: number, part = 1): Promise<string> {
    instructorId ??= await createInstructor();
    const { data, error } = await serviceRoleClient
        .from("event_sessions")
        .insert({
            event_id: eventId,
            start_at: futureIso(startInMs),
            end_at: futureIso(startInMs + 2 * HOUR_MS),
            status: "published",
            part,
            instructor_id: instructorId,
        })
        .select("id")
        .single();
    if (error) throw error;
    return data.id;
}

function guest(name: string, email?: string, phone?: string) {
    return { name, email: email ? `${TEST_PREFIX}${email}`.toLowerCase() : undefined, phone };
}

function register(sessionIds: string[], guestInfo: ReturnType<typeof guest>, amount?: number) {
    return anonClient.rpc("register_for_sessions", {
        p_session_ids: sessionIds,
        p_guest: guestInfo,
        p_waiver_accepted: true,
        p_amount: amount ?? null,
        p_request_id: null,
    });
}

async function notificationsFor(eventId: string): Promise<Notification[]> {
    const { data, error } = await serviceRoleClient
        .from("notifications")
        .select("*")
        .eq("event_id", eventId)
        .order("created_at");
    if (error) throw error;
    return data as Notification[];
}

let eventCounter = 0;
async function stripeEvent(type: string, data: Record<string, unknown>) {
    const { error } = await serviceRoleClient.rpc("process_stripe_event", {
        p_event_id: `evt_test_notifications_${Date.now()}_${eventCounter++}`,
        p_event_type: type,
        p_data: data,
    });
    if (error) throw error;
}

async function cleanup(): Promise<void> {
    await serviceRoleClient.from("notifications").delete().ilike("to_address", `${TEST_PREFIX}%`);
    const { data: events } = await serviceRoleClient.from("events").select("id").ilike("name", `${TEST_PREFIX}%`);
    const eventIds = (events ?? []).map((event) => event.id);
    if (eventIds.length > 0) {
        const { data: items } = await serviceRoleClient.from("order_items").select("order_id").in("event_id", eventIds);
        const orderIds = [...new Set((items ?? []).map((i) => i.order_id))];
        const { data: sessions } = await serviceRoleClient.from("event_sessions").select("id").in("event_id", eventIds);
        await serviceRoleClient.from("event_registrations").delete().in("session_id", (sessions ?? []).map((s) => s.id));
        if (orderIds.length > 0) {
            const { data: payments } = await serviceRoleClient.from("payments").select("id").in("order_id", orderIds);
            await serviceRoleClient.from("payment_history").delete().in("payment_id", (payments ?? []).map((p) => p.id));
            await serviceRoleClient.from("payments").delete().in("order_id", orderIds);
            await serviceRoleClient.from("orders").delete().in("id", orderIds);
        }
        await serviceRoleClient.from("events").delete().in("id", eventIds);
    }
    await serviceRoleClient.from("payment_webhook_events").delete().like("event_id", "evt_test_notifications_%");
    await serviceRoleClient.from("profiles").delete().ilike("email", `${TEST_PREFIX}%`);
    instructorId = undefined as unknown as string;
    await serviceRoleClient.from("profiles").delete().eq("phone", "555-0142").is("auth_id", null);
}

describe("notifications", () => {
    beforeAll(cleanup);
    afterEach(cleanup);
    afterAll(cleanup);

    test("registering for two parts queues one confirmation listing both", async () => {
        const eventId = await createEvent();
        const partOne = await createSession(eventId, 7 * DAY_MS, 1);
        const partTwo = await createSession(eventId, 14 * DAY_MS, 2);

        const { data, error } = await register([partOne, partTwo], guest("Gwen", "Gwen@Example.com"));
        expect(error).toBeNull();

        const queued = await notificationsFor(eventId);
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({
            type: "registration_confirmed",
            to_address: `${TEST_PREFIX}gwen@example.com`.toLowerCase(),
            order_id: null,
            status: "pending",
        });
        // both parts; the email sorts them by date
        expect([...queued[0].registration_ids].sort()).toEqual(data.map((r: { id: string }) => r.id).sort());
    });

    test("a guest with only a phone number gets no email", async () => {
        const eventId = await createEvent();
        const sessionId = await createSession(eventId, 7 * DAY_MS);

        const { error } = await register([sessionId], guest("Phone Only", undefined, "555-0142"));
        expect(error).toBeNull();
        expect(await notificationsFor(eventId)).toEqual([]);
    });

    test("a paid registration is confirmed by email only once the payment succeeds", async () => {
        const eventId = await createEvent({ price_min: 20, price: 30, price_max: 50 });
        const sessionId = await createSession(eventId, 7 * DAY_MS);

        const { data } = await register([sessionId], guest("Pat", "pat@example.com"), 35);
        expect(await notificationsFor(eventId)).toEqual([]);

        await stripeEvent("checkout.session.completed", {
            payment_id: data[0].payment_id,
            checkout_session_id: "cs_test_notifications",
            payment_intent_id: "pi_test_notifications",
            customer_id: "cus_test_notifications",
            paid: true,
        });

        const queued = await notificationsFor(eventId);
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({ type: "registration_confirmed", order_id: data[0].order_id });
    });

    test("a seat hold that lapses sends nothing", async () => {
        const eventId = await createEvent({ price_min: 20, price: 30, price_max: 50 });
        const sessionId = await createSession(eventId, 7 * DAY_MS);

        const { data } = await register([sessionId], guest("Lee", "lee@example.com"), 30);
        await stripeEvent("checkout.session.expired", {
            payment_id: data[0].payment_id,
            // no Checkout was started for this payment
            checkout_session_id: null,
            payment_intent_id: null,
            customer_id: null,
            paid: false,
        });

        const { data: statuses } = await serviceRoleClient.from("event_registrations").select("status").eq("id", data[0].id);
        expect(statuses![0].status).toBe("cancelled");
        expect(await notificationsFor(eventId)).toEqual([]);
    });

    test("cancelling queues one cancellation, and registering again gets a new confirmation", async () => {
        const eventId = await createEvent();
        const partOne = await createSession(eventId, 7 * DAY_MS, 1);
        const partTwo = await createSession(eventId, 14 * DAY_MS, 2);
        const info = guest("Sam", "sam@example.com");

        const { data } = await register([partOne, partTwo], info);
        const { error } = await anonClient.rpc("cancel_registration", {
            p_registration_id: null,
            p_manage_token: data[0].manage_token,
        });
        expect(error).toBeNull();

        expect((await register([partOne], info)).error).toBeNull();

        const types = (await notificationsFor(eventId)).map((n) => [n.type, n.registration_ids.length]);
        expect(types).toEqual([
            ["registration_confirmed", 2],
            ["registration_cancelled", 2],
            ["registration_confirmed", 1],
        ]);
    });

    test("a reminder the day before, once, only for people who registered before then", async () => {
        const eventId = await createEvent();
        const soon = await createSession(eventId, 12 * HOUR_MS);

        const early = await register([soon], guest("Early", "early@example.com"));
        const late = await register([soon], guest("Late", "late@example.com"));
        // Early registered three days ago; Late registered just now, inside the window.
        await serviceRoleClient
            .from("event_registrations")
            .update({ created_at: new Date(Date.now() - 3 * DAY_MS).toISOString() })
            .eq("id", early.data[0].id);

        expect((await serviceRoleClient.rpc("queue_session_reminders")).error).toBeNull();
        expect((await serviceRoleClient.rpc("queue_session_reminders")).error).toBeNull();

        const reminders = (await notificationsFor(eventId)).filter((n) => n.type === "session_reminder");
        expect(reminders).toHaveLength(1);
        expect(reminders[0].registration_ids).toEqual([early.data[0].id]);
        expect(late.error).toBeNull();
    });

    test("overlapping claims never get the same email, and the payload has what the email needs", async () => {
        const eventId = await createEvent({ name: `${TEST_PREFIX}Intro ${Date.now()}`, price_min: 20, price: 30, price_max: 50 });
        const sessionId = await createSession(eventId, 7 * DAY_MS);
        const freeEventId = await createEvent();
        for (const name of ["a", "b", "c", "d"]) {
            const free = await register([await createSession(freeEventId, 8 * DAY_MS)], guest(name, `${name}@example.com`));
            expect(free.error).toBeNull();
        }
        const { data: paid } = await register([sessionId], guest("Pat", "pat@example.com"), 35);
        await stripeEvent("checkout.session.completed", {
            payment_id: paid[0].payment_id,
            checkout_session_id: "cs_test_notifications_claim",
            payment_intent_id: "pi_test_notifications_claim",
            customer_id: null,
            paid: true,
        });
        const ours = new Set([...await notificationsFor(eventId), ...await notificationsFor(freeEventId)].map((n) => n.id));
        expect(ours.size).toBe(5);

        const [first, second] = await Promise.all([
            serviceRoleClient.rpc("claim_notifications", { p_limit: 1000 }),
            serviceRoleClient.rpc("claim_notifications", { p_limit: 1000 }),
        ]);
        expect(first.error).toBeNull();
        expect(second.error).toBeNull();
        const firstIds = first.data.map((n: { id: string }) => n.id);
        const secondIds = second.data.map((n: { id: string }) => n.id);
        expect(firstIds.filter((id: string) => secondIds.includes(id))).toEqual([]);
        const claimed = [...first.data, ...second.data].filter((n: { id: string }) => ours.has(n.id));
        expect(claimed).toHaveLength(5);

        const paidEmail = claimed.find((n: { to: string }) => n.to === `${TEST_PREFIX}pat@example.com`.toLowerCase());
        expect(paidEmail).toMatchObject({
            type: "registration_confirmed",
            name: "Pat",
            amount_paid: 3500,
            manage_token: paid[0].manage_token,
            sessions: [{ part: 1 }],
        });
        expect(paidEmail.event_name).toMatch(/Intro/);

        const statuses = [...await notificationsFor(eventId), ...await notificationsFor(freeEventId)].map((n) => n.status);
        expect(statuses).toEqual(Array(5).fill("sending"));
        // claimed rows aren't handed out again
        const again = await serviceRoleClient.rpc("claim_notifications", { p_limit: 1000 });
        expect(again.data.filter((n: { id: string }) => ours.has(n.id))).toEqual([]);
    });

    test("people using the app can't read or write notifications", async () => {
        const eventId = await createEvent();
        await register([await createSession(eventId, 7 * DAY_MS)], guest("Gwen", "gwen@example.com"));

        const { data } = await anonClient.from("notifications").select("id");
        expect(data ?? []).toEqual([]);
        const insert = await anonClient.from("notifications").insert({
            type: "registration_confirmed", to_address: "x@example.com", registration_ids: [], dedupe_key: "x",
        });
        expect(insert.error).not.toBeNull();
        expect((await anonClient.rpc("claim_notifications", { p_limit: 10 })).error).not.toBeNull();
    });
});
