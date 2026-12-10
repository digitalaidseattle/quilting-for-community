import { EventRegistrationsDao } from "./EventRegistrationsDao";
import { EventRegistration } from "./types";

export class EventRegistrationsService {
    private static instance: EventRegistrationsService;

    static getInstance() {
        if (!EventRegistrationsService.instance) {
            EventRegistrationsService.instance = new EventRegistrationsService();
        }
        return EventRegistrationsService.instance;
    }

    constructor(private readonly dao = EventRegistrationsDao.getInstance()) { }

    /** Confirmed registrations for a session. */
    async getConfirmedBySessionId(sessionId: string): Promise<EventRegistration[]> {
        const registrations = await this.dao.getBySessionId(sessionId);
        return registrations.filter((r) => r.status === 'confirmed');
    }
}
