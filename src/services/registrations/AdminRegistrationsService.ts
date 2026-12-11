/**
 *  AdminRegistrationsService.ts
 *
 *  Staff-assisted event registration: find or create a participant record
 *  and register that person for sessions. The database functions behind this
 *  (admin_search_participants, admin_register_for_sessions) enforce admin
 *  access and every registration rule; this only calls them and turns their
 *  error hints into messages staff can read.
 *
 *  @copyright 2026 Digital Aid Seattle
 */

import { SupabaseConfiguration } from "@digitalaidseattle/supabase";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
    AdminRegistrationResult,
    ParticipantSearchResult,
    RegisterParticipantInput,
} from "./types";

const ERROR_MESSAGES: Record<string, string> = {
    NOT_AUTHORIZED: 'Only staff can register participants.',
    SESSION_REQUIRED: 'Choose at least one session.',
    PARTICIPANT_REQUIRED: 'Choose an existing participant or enter a new one.',
    PARTICIPANT_INFO_REQUIRED: 'Enter a name and an email address or phone number.',
    PROFILE_NOT_FOUND: 'That participant could not be found. Search again.',
    SESSION_UNAVAILABLE: 'One of the selected sessions is not open for registration.',
    ALREADY_REGISTERED: 'This participant is already registered for one of the selected sessions.',
    PART_ALREADY_REGISTERED: 'This participant is already registered for another session of the same part.',
    SESSION_FULL: 'This session is full.',
};

const FALLBACK_MESSAGE = 'The registration could not be completed. Please try again.';

/** Thrown with a readable message; `code` is the database error hint, if any. */
export class AdminRegistrationError extends Error {
    constructor(message: string, readonly code: string | null) {
        super(message);
        this.name = 'AdminRegistrationError';
    }
}

/** Maps a PostgREST error (hint carries the machine-readable code) to an error. */
export function toRegistrationError(error: { message?: string; hint?: string | null }): AdminRegistrationError {
    const code = error.hint ?? null;
    return new AdminRegistrationError((code && ERROR_MESSAGES[code]) || FALLBACK_MESSAGE, code);
}

export class AdminRegistrationsService {
    private static instance: AdminRegistrationsService;

    static getInstance() {
        if (!AdminRegistrationsService.instance) {
            AdminRegistrationsService.instance = new AdminRegistrationsService(
                SupabaseConfiguration.getInstance().getSupabaseClient(),
            );
        }
        return AdminRegistrationsService.instance;
    }

    constructor(private readonly client: SupabaseClient) { }

    /** Up to 20 matching participant records. A blank query finds nothing. */
    async searchParticipants(query: string): Promise<ParticipantSearchResult[]> {
        const { data, error } = await this.client.rpc('admin_search_participants', { p_query: query });
        if (error) {
            throw toRegistrationError(error);
        }
        return (data ?? []) as ParticipantSearchResult[];
    }

    /** All-or-nothing: if any session fails, nothing is saved, including a new record. */
    async registerParticipant(input: RegisterParticipantInput): Promise<AdminRegistrationResult[]> {
        const { data, error } = await this.client.rpc('admin_register_for_sessions', {
            p_session_ids: input.sessionIds,
            p_profile_id: input.profileId ?? null,
            p_new_person: input.newPerson ?? null,
        });
        if (error) {
            throw toRegistrationError(error);
        }
        return (data ?? []) as AdminRegistrationResult[];
    }
}
