import { SupabaseClient } from "@supabase/supabase-js";
import { AdminRegistrationError, AdminRegistrationsService } from "./AdminRegistrationsService";

function serviceWith(rpc: ReturnType<typeof vi.fn>) {
    return new AdminRegistrationsService({ rpc } as unknown as SupabaseClient);
}

describe("AdminRegistrationsService", () => {
    test("searchParticipants calls the search function and returns its rows", async () => {
        const rows = [{ id: 'p1', name: 'Pat', has_account: false, waiver_on_file: true }];
        const rpc = vi.fn().mockResolvedValue({ data: rows, error: null });

        const result = await serviceWith(rpc).searchParticipants('pat');

        expect(rpc).toHaveBeenCalledWith('admin_search_participants', { p_query: 'pat' });
        expect(result).toEqual(rows);
    });

    test("registerParticipant sends an existing profile and no new person", async () => {
        const rpc = vi.fn().mockResolvedValue({ data: [{ id: 'r1' }], error: null });

        const result = await serviceWith(rpc).registerParticipant({ sessionIds: ['s1', 's2'], profileId: 'p1' });

        expect(rpc).toHaveBeenCalledWith('admin_register_for_sessions', {
            p_session_ids: ['s1', 's2'],
            p_profile_id: 'p1',
            p_new_person: null,
        });
        expect(result).toEqual([{ id: 'r1' }]);
    });

    test("registerParticipant sends a new person and no profile", async () => {
        const rpc = vi.fn().mockResolvedValue({ data: [], error: null });

        await serviceWith(rpc).registerParticipant({
            sessionIds: ['s1'],
            newPerson: { name: 'Pat Smith', phone: '555-0100' },
        });

        expect(rpc).toHaveBeenCalledWith('admin_register_for_sessions', {
            p_session_ids: ['s1'],
            p_profile_id: null,
            p_new_person: { name: 'Pat Smith', phone: '555-0100' },
        });
    });

    test.each([
        ['SESSION_FULL', 'This session is full.'],
        ['ALREADY_REGISTERED', 'This participant is already registered for one of the selected sessions.'],
        ['PARTICIPANT_INFO_REQUIRED', 'Enter a name and an email address or phone number.'],
    ])("maps the %s hint to a readable message", async (hint, message) => {
        const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: 'raw db text', hint } });

        const failure = serviceWith(rpc).registerParticipant({ sessionIds: ['s1'], profileId: 'p1' });

        await expect(failure).rejects.toMatchObject({ message, code: hint });
        await expect(failure).rejects.toBeInstanceOf(AdminRegistrationError);
    });

    test("an unknown error does not leak database text", async () => {
        const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: 'relation "x" does not exist', hint: null } });

        const failure = serviceWith(rpc).searchParticipants('pat');

        await expect(failure).rejects.toMatchObject({
            message: 'The registration could not be completed. Please try again.',
            code: null,
        });
    });
});
