/** One row from admin_search_participants */
export type ParticipantSearchResult = {
    id: string;
    name: string;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    phone: string | null;
    /** true when the person has a login */
    has_account: boolean;
    waiver_on_file: boolean;
};

/** A participant record to create. Needs a name plus an email, a phone, or both. */
export type NewParticipant = {
    name: string;
    email?: string;
    phone?: string;
};

/** Register an existing profile, or create a new login-less one, for these sessions. */
export type RegisterParticipantInput = {
    sessionIds: string[];
} & (
    | { profileId: string; newPerson?: undefined }
    | { newPerson: NewParticipant; profileId?: undefined }
);

/** One row of the admin_register_for_sessions result */
export type AdminRegistrationResult = {
    id: string;
    session_id: string;
    manage_token: string;
    status: string;
};
