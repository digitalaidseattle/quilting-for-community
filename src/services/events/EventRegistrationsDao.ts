import { SupabaseConfiguration, SupabaseDAO } from "@digitalaidseattle/supabase";
import { EventRegistration } from "./types";

const REGISTRATION_SELECT =
    '*, profile:profiles!profile_id(id, name, email, first_name, last_name, phone, waiver_accepted)';

export class EventRegistrationsDao extends SupabaseDAO<EventRegistration> {
    private static instance: EventRegistrationsDao;

    static getInstance() {
        if (!EventRegistrationsDao.instance) {
            EventRegistrationsDao.instance = new EventRegistrationsDao(
                SupabaseConfiguration.getInstance().getSupabaseClient(),
                'event_registrations',
                { select: REGISTRATION_SELECT }
            );
        }
        return EventRegistrationsDao.instance;
    }

    async getBySessionId(sessionId: string): Promise<EventRegistration[]> {
        const { data, error } = await this.client
            .from(this.tableName)
            .select(this.select)
            .eq('session_id', sessionId)
            .order('created_at');

        if (error) {
            throw error;
        }

        return (data ?? []).map((row) => this.mapJson(row));
    }
}
