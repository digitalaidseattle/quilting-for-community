import { EventSession } from "../events/types";

/** Sessions staff can register someone for: published and not yet started. */
export function registrableSessions(sessions: EventSession[], now: number = Date.now()): EventSession[] {
    return sessions.filter((session) =>
        session.status === 'published'
        && new Date(session.start_at).getTime() > now,
    );
}
