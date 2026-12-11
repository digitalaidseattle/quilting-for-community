import { createClient, SupabaseClient } from "@supabase/supabase-js";
import process from "node:process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";

const SUPABASE_URL = "http://localhost:54321";

const serviceRoleClient = createClient(
    SUPABASE_URL,
    process.env.SUPABASE_SECRET_KEY || "undefined",
);

function newAnonClient(): SupabaseClient {
    return createClient(
        SUPABASE_URL,
        process.env.VITE_SUPABASE_ANON_KEY || "undefined",
        { auth: { persistSession: false, autoRefreshToken: false } },
    );
}

// distinct from registrations.test.ts, whose cleanup runs in parallel
const TEST_PREFIX = "ADMINREG_TEST_";
const TEST_PASSWORD = "password123";
const DAY_MS = 24 * 60 * 60 * 1000;

type RpcError = { message: string; hint?: string | null; code?: string } | null;

function code(error: RpcError): string | null {
    return error?.hint ?? null;
}

function testEmail(local: string): string {
    return `${TEST_PREFIX}${local}@example.com`.toLowerCase();
}

function futureIso(daysAhead: number, hoursOffset = 0): string {
    return new Date(Date.now() + daysAhead * DAY_MS + hoursOffset * 60 * 60 * 1000).toISOString();
}

let profileCount = 0;

async function createProfile(fields: Record<string, unknown> = {}): Promise<string> {
    profileCount += 1;
    const { data, error } = await serviceRoleClient
        .from("profiles")
        .insert({
            name: `${TEST_PREFIX}Person`,
            email: testEmail(`profile${profileCount}_${Date.now()}`),
            ...fields,
        })
        .select("id")
        .single();
    if (error) throw error;
    return data.id;
}

async function createEvent(overrides: Record<string, unknown> = {}): Promise<string> {
    const { data, error } = await serviceRoleClient
        .from("events")
        .insert({
            name: `${TEST_PREFIX}${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            description: "Integration test event",
            status: "published",
            max_seats: 3,
            volunteer_seat_count: 1,
            ...overrides,
        })
        .select("id")
        .single();
    if (error) throw error;
    return data.id;
}

async function createSession(eventId: string, overrides: Record<string, unknown> = {}): Promise<string> {
    const instructorId = await createProfile({ name: `${TEST_PREFIX}Instructor` });
    const { data, error } = await serviceRoleClient
        .from("event_sessions")
        .insert({
            event_id: eventId,
            start_at: futureIso(7),
            end_at: futureIso(7, 2),
            status: "published",
            part: 1,
            instructor_id: instructorId,
            ...overrides,
        })
        .select("id")
        .single();
    if (error) throw error;
    return data.id;
}

async function createUser(local: string, roles: string[]): Promise<SupabaseClient> {
    const email = testEmail(local);
    const { error } = await serviceRoleClient.auth.admin.createUser({
        email,
        password: TEST_PASSWORD,
        email_confirm: true,
        user_metadata: { name: `${TEST_PREFIX}${local}` },
        app_metadata: { roles },
    });
    if (error) throw error;

    const client = newAnonClient();
    const signIn = await client.auth.signInWithPassword({ email, password: TEST_PASSWORD });
    if (signIn.error) throw signIn.error;
    return client;
}

async function cleanup(): Promise<void> {
    // registrations cascade from sessions, sessions cascade from events
    await serviceRoleClient.from("events").delete().ilike("name", `${TEST_PREFIX}%`);

    const { data: users } = await serviceRoleClient.auth.admin.listUsers({ perPage: 1000 });
    await Promise.all(
        (users?.users ?? [])
            .filter((user) => user.email?.startsWith(TEST_PREFIX.toLowerCase()))
            .map((user) => serviceRoleClient.auth.admin.deleteUser(user.id)),
    );

    // phone-only records have no email, so match on name
    await serviceRoleClient.from("profiles").delete().ilike("name", `${TEST_PREFIX}%`);
}

async function registrationsFor(sessionId: string) {
    const { data, error } = await serviceRoleClient
        .from("event_registrations")
        .select("*")
        .eq("session_id", sessionId);
    if (error) throw error;
    return data;
}

async function profilesNamed(name: string) {
    const { data, error } = await serviceRoleClient.from("profiles").select("*").eq("name", name);
    if (error) throw error;
    return data;
}

/** Other test files create and delete users concurrently, so check one email, not a total. */
async function hasAuthUser(email: string): Promise<boolean> {
    const { data, error } = await serviceRoleClient.auth.admin.listUsers({ perPage: 1000 });
    if (error) throw error;
    return data.users.some((user) => user.email === email);
}

describe("staff-assisted registration", () => {
    let admin: SupabaseClient;
    let eventId: string;
    let sessionId: string;

    beforeAll(cleanup);
    beforeEach(async () => {
        admin = await createUser("admin", ["admin"]);
        eventId = await createEvent();
        sessionId = await createSession(eventId);
    });
    afterEach(cleanup);
    afterAll(cleanup);

    const register = (
        client: SupabaseClient,
        sessionIds: string[],
        who: { p_profile_id?: string; p_new_person?: Record<string, string> },
    ) => client.rpc("admin_register_for_sessions", { p_session_ids: sessionIds, ...who });

    const search = (client: SupabaseClient, query: string) =>
        client.rpc("admin_search_participants", { p_query: query });

    test("non-admins and anonymous callers are refused", async () => {
        const member = await createUser("member", ["participant"]);
        const profileId = await createProfile();

        expect(code((await search(member, "a")).error)).toBe("NOT_AUTHORIZED");
        expect(code((await register(member, [sessionId], { p_profile_id: profileId })).error)).toBe("NOT_AUTHORIZED");

        // anon has no execute grant at all
        const anon = newAnonClient();
        expect((await search(anon, "a")).error?.code).toBe("42501");
        expect((await register(anon, [sessionId], { p_profile_id: profileId })).error?.code).toBe("42501");

        expect(await registrationsFor(sessionId)).toHaveLength(0);
    });

    test("registers an existing profile without a waiver", async () => {
        const profileId = await createProfile();

        const { data, error } = await register(admin, [sessionId], { p_profile_id: profileId });

        expect(error).toBeNull();
        expect(data).toHaveLength(1);
        expect(data[0].status).toBe("confirmed");

        const [registration] = await registrationsFor(sessionId);
        expect(registration.profile_id).toBe(profileId);
        expect(registration.registration_type).toBe("participant");
        expect(registration.waiver_accepted_at).toBeNull();
        expect(registration.created_by).toBe(testEmail("admin"));

        const { data: profile } = await serviceRoleClient
            .from("profiles").select("waiver_accepted").eq("id", profileId).single();
        expect(profile?.waiver_accepted).toBe(false);
    });

    test("creates a second login-less record even when name and email match", async () => {
        const name = `${TEST_PREFIX}Pat Smith`;
        const email = testEmail("pat");
        const existingId = await createProfile({ name, email });

        const { error } = await register(admin, [sessionId], { p_new_person: { name, email } });

        expect(error).toBeNull();
        const profiles = await profilesNamed(name);
        expect(profiles).toHaveLength(2);
        const created = profiles.find((profile) => profile.id !== existingId)!;
        expect(created.auth_id).toBeNull();
        expect(created.waiver_accepted).toBe(false);
        expect((await registrationsFor(sessionId))[0].profile_id).toBe(created.id);
        expect(await hasAuthUser(email)).toBe(false);
    });

    test("a phone number is enough for a new person", async () => {
        const name = `${TEST_PREFIX}Phone Only`;

        const { error } = await register(admin, [sessionId], { p_new_person: { name, phone: "555-0111" } });

        expect(error).toBeNull();
        const [profile] = await profilesNamed(name);
        expect(profile.email).toBeNull();
        expect(profile.phone).toBe("555-0111");
    });

    test("requires a way to reach a new person, and exactly one participant", async () => {
        const name = `${TEST_PREFIX}No Contact`;
        const profileId = await createProfile();

        const noContact = await register(admin, [sessionId], { p_new_person: { name } });
        expect(code(noContact.error)).toBe("PARTICIPANT_INFO_REQUIRED");

        expect(code((await register(admin, [sessionId], {})).error)).toBe("PARTICIPANT_REQUIRED");
        const both = await register(admin, [sessionId], {
            p_profile_id: profileId,
            p_new_person: { name, phone: "555-0112" },
        });
        expect(code(both.error)).toBe("PARTICIPANT_REQUIRED");
        expect(code((await register(admin, [], { p_profile_id: profileId })).error)).toBe("SESSION_REQUIRED");

        expect(await profilesNamed(name)).toHaveLength(0);
    });

    test("refuses a full session and saves nothing, including the new record", async () => {
        // max_seats 3 minus 1 volunteer seat leaves 2
        await register(admin, [sessionId], { p_profile_id: await createProfile() });
        await register(admin, [sessionId], { p_profile_id: await createProfile() });
        const name = `${TEST_PREFIX}Late Comer`;

        const { error } = await register(admin, [sessionId], { p_new_person: { name, phone: "555-0113" } });

        expect(code(error)).toBe("SESSION_FULL");
        expect(await profilesNamed(name)).toHaveLength(0);
        expect(await registrationsFor(sessionId)).toHaveLength(2);
    });

    test("allows one session per part and no repeats", async () => {
        const samePart = await createSession(eventId, { start_at: futureIso(8), end_at: futureIso(8, 2) });
        const partTwo = await createSession(eventId, { part: 2, start_at: futureIso(9), end_at: futureIso(9, 2) });
        const profileId = await createProfile();

        const first = await register(admin, [sessionId, partTwo], { p_profile_id: profileId });
        expect(first.error).toBeNull();
        expect(first.data).toHaveLength(2);

        const repeat = await register(admin, [sessionId], { p_profile_id: profileId });
        expect(code(repeat.error)).toBe("ALREADY_REGISTERED");
        const sameAgain = await register(admin, [samePart], { p_profile_id: profileId });
        expect(code(sameAgain.error)).toBe("PART_ALREADY_REGISTERED");
    });

    test("refuses unpublished and past sessions", async () => {
        const draft = await createSession(eventId, { status: "draft", part: 2 });
        const past = await createSession(eventId, { part: 3, start_at: futureIso(-3), end_at: futureIso(-3, 2) });
        const profileId = await createProfile();

        for (const closed of [draft, past]) {
            const { error } = await register(admin, [closed], { p_profile_id: profileId });
            expect(code(error)).toBe("SESSION_UNAVAILABLE");
        }
    });

    test("searches by name, email and phone digits", async () => {
        const id = await createProfile({
            name: `${TEST_PREFIX}Quincy Zeller`,
            email: testEmail("quincy"),
            phone: "(206) 555-0199",
        });

        for (const query of ["quincy zel", testEmail("quincy"), "2065550199", "206-555-0199"]) {
            const { data, error } = await search(admin, query);
            expect(error).toBeNull();
            expect((data as { id: string }[]).map((row) => row.id), query).toContain(id);
        }

        const { data } = await search(admin, "Quincy Zeller");
        expect(data[0]).toMatchObject({ has_account: false, waiver_on_file: false });
    });

    test("search returns people matched through different fields, once each", async () => {
        // "marlowe" is a made-up token so pre-existing local data can't interfere
        const byName = await createProfile({ name: `${TEST_PREFIX}Marlowe Quinn`, email: testEmail("quinn") });
        const byEmail = await createProfile({ name: `${TEST_PREFIX}Zed Other`, email: testEmail("marlowe.fan") });
        const byBoth = await createProfile({ name: `${TEST_PREFIX}Marlowe Twin`, email: testEmail("marlowe.twin") });
        await createProfile({ name: `${TEST_PREFIX}Unrelated`, email: testEmail("unrelated") });

        const { data, error } = await search(admin, "marlowe");

        expect(error).toBeNull();
        // the unrelated profile is left out, and the one matching in two fields appears once.
        // ordered by display name.
        expect((data as { id: string }[]).map((row) => row.id)).toEqual([byName, byBoth, byEmail]);
    });

    test("search treats its input literally", async () => {
        await createProfile({ name: `${TEST_PREFIX}Literal Larry` });

        for (const query of ["", "   ", `${TEST_PREFIX}%Larry`, "Literal_Larry", "Larry,(", "\\"]) {
            const { data, error } = await search(admin, query);
            expect(error, query).toBeNull();
            expect(data, query).toEqual([]);
        }
    });
});
