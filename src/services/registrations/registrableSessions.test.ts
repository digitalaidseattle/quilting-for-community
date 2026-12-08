import { EventSession } from "../events/types";
import { registrableSessions } from "./registrableSessions";

const NOW = Date.parse('2026-12-01T12:00:00Z');

function session(id: string, overrides: Partial<EventSession> = {}): EventSession {
    return {
        id,
        event_id: 'event-1',
        start_at: '2026-12-08T17:00:00.000Z',
        end_at: '2026-12-08T19:00:00.000Z',
        max_seats: null,
        status: 'published',
        part: 1,
        instructor_id: 'instructor-1',
        ...overrides,
    };
}

describe("registrableSessions", () => {
    test("keeps published sessions that have not started", () => {
        const sessions = [session('upcoming')];

        expect(registrableSessions(sessions, NOW)).toEqual(sessions);
    });

    test("drops draft, cancelled and past sessions", () => {
        const sessions = [
            session('draft', { status: 'draft' }),
            session('cancelled', { status: 'cancelled' }),
            session('past', { start_at: '2026-11-20T17:00:00.000Z' }),
            session('started', { start_at: '2026-12-01T12:00:00.000Z' }),
            session('ok'),
        ];

        expect(registrableSessions(sessions, NOW).map((s) => s.id)).toEqual(['ok']);
    });
});
