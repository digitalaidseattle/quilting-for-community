import { DataAccessOptions, Identifier, PageInfo, QueryModel } from "@digitalaidseattle/core";
import { EventSessionsService } from "./EventSessionsService";
import { EventsEntityService } from "./EventsEntityService";
import {
    Event,
    EventSession,
    EventStatus,
} from "./types";

/** Builds the denormalized search blob used for generalized event filters. */
export function buildEventSearchKey(event: Pick<Event, 'name' | 'description' | 'category'>): string {
    return `${event.name ?? ''}@${event.description ?? ''}@${event.category ?? ''}`;
}

/**
 * Renumbers session parts so they stay contiguous from 1 (e.g. deleting all
 * of part 2 of 3 turns the old part 3 into part 2). Also sorts by part, then
 * start time, which is the display order everywhere.
 */
export function normalizeSessionParts(sessions: EventSession[]): EventSession[] {
    const parts = [...new Set(sessions.map((session) => session.part))].sort((a, b) => a - b);
    const renumbered = new Map(parts.map((part, index) => [part, index + 1]));
    return sessions
        .map((session) => ({ ...session, part: renumbered.get(session.part) as number }))
        .sort((a, b) => a.part - b.part || a.start_at.localeCompare(b.start_at));
}

/** A cancelled event cannot have live sessions. Force them to match on save. */
export function sessionsForCancelledEvent(
    eventStatus: EventStatus,
    sessions: EventSession[],
): EventSession[] {
    if (eventStatus !== 'cancelled') {
        return sessions;
    }
    return sessions.map((session) => (
        session.status === 'cancelled' ? session : { ...session, status: 'cancelled' }
    ));
}

/** Embedded sessions come back in insert order; keep them chronological for the edit UI. */
export function withSortedSessions(event: Event): Event {
    if (!event.event_sessions) return event;
    return {
        ...event,
        event_sessions: [...event.event_sessions].sort((a, b) =>
            a.start_at.localeCompare(b.start_at)
        ),
    };
}

// Handles both events and their sessions
export class EventsService {
    private static instance: EventsService;

    static getInstance() {
        if (!EventsService.instance) {
            EventsService.instance = new EventsService();
        }
        return EventsService.instance;
    }

    constructor(
        private readonly events = EventsEntityService.getInstance(),
        private readonly sessions = EventSessionsService.getInstance(),
    ) { }

    find(query: QueryModel, opts?: DataAccessOptions<Event>): Promise<PageInfo<Event>> {
        return this.events.find(query, opts).then((page) => ({
            ...page,
            rows: page.rows.map(withSortedSessions),
        }));
    }

    /**
     * Non-template events with a session overlapping [start, end), sorted by name.
     * The aliased `in_range` inner join does the filtering, so `event_sessions`
     * still holds every session of each event.
     */
    findWithSessionsBetween(start: Date, end: Date, pageSize = 50): Promise<Event[]> {
        const query = {
            page: 0,
            pageSize,
            sortField: 'name',
            sortDirection: 'asc',
            filterModel: {
                items: [
                    { field: 'template', operator: 'equals', value: false },
                    { field: 'in_range.start_at', operator: '<', value: end.toISOString() },
                    { field: 'in_range.end_at', operator: '>', value: start.toISOString() },
                ],
            },
        } as QueryModel;
        return this.find(query, {
            select: '*, in_range:event_sessions!inner(id), '
                + 'event_sessions(*, instructor:profiles!instructor_id(id, name, email, first_name, last_name))',
        }).then((page) => page.rows.map(({ in_range: _inRange, ...event }: Event & { in_range?: unknown }) => event as Event));
    }

    getById(id: Identifier): Promise<Event | null> {
        return this.events.getById(id).then((event) => event ? withSortedSessions(event) : event);
    }

    private async syncSessions(eventId: string, eventStatus: EventStatus, eventSessions: EventSession[]): Promise<void> {
        const normalized = normalizeSessionParts(
            sessionsForCancelledEvent(eventStatus, eventSessions),
        );
        const existing = await this.sessions.getByEventId(eventId);
        const keptIds = new Set(normalized.map((session) => session.id));

        await Promise.all([
            ...existing
                .filter((session) => !keptIds.has(session.id))
                .map((session) => this.sessions.delete(session.id as string)),
            ...normalized.map(({ instructor: _instructor, ...session }) => this.sessions.upsert({
                ...session,
                event_id: eventId,
            } as EventSession)),
        ]);
    }

    // Inserts or updates the event and its sessions
    async save(event: Event): Promise<Event> {
        const { event_sessions, ...fields } = event;
        const payload = {
            ...fields,
            search_key: buildEventSearchKey(fields),
        };
        const saved = event.id
            ? await this.events.update(event.id, payload)
            : await this.events.insert(payload as Event);

        const eventId = saved.id as string;

        if (event_sessions) {
            await this.syncSessions(eventId, fields.status, event_sessions);
        } else if (fields.status === 'cancelled' && event.id) {
            const existing = await this.sessions.getByEventId(eventId);
            await Promise.all(
                existing
                    .filter((session) => session.status !== 'cancelled')
                    .map((session) => this.sessions.update(session.id as string, { status: 'cancelled' })),
            );
        }

        return await this.getById(saved.id as string) as Event;
    }

    async saveSession(event: Event, session: EventSession): Promise<Event> {
        const eventSessions = normalizeSessionParts([
            ...(event.event_sessions ?? []).filter((existing) => existing.id !== session.id),
            session,
        ]);

        if (!event.id) {
            return this.save({
                ...event,
                event_sessions: eventSessions,
            });
        }

        const savedEvent = await this.getById(event.id as string);
        await this.syncSessions(event.id as string, savedEvent?.status ?? event.status, eventSessions);
        return await this.getById(event.id as string) as Event;
    }

    async delete(id: Identifier): Promise<void> {
        return this.events.delete(id);
    }

    async cloneEvent(id: Identifier, overrides: Partial<Event> = {}): Promise<Event> {
        const source = await this.getById(id);
        if (!source) {
            throw new Error(`Event not found: ${id}`);
        }
        const {
            id: _id,
            created_at: _createdAt,
            updated_at: _updatedAt,
            event_sessions,
            ...rest
        } = source;
        return this.save({
            ...rest,
            ...overrides,
            template: false,
            status: overrides.status ?? 'draft',
            name: overrides.name ?? `${source.name} (copy)`,
            photo_path: overrides.photo_path ?? '',
            event_sessions: (event_sessions ?? []).map((session) => {
                const { id: _sessionId, created_at: _ca, updated_at: _ua, ...sessionRest } = session;
                return {
                    ...sessionRest,
                    id: crypto.randomUUID(),
                    status: 'draft',
                } as EventSession;
            }),
        } as Event);
    }

    sessionFromEvent(event: Event, overrides: Partial<EventSession>): EventSession {
        const start = overrides.start_at ?? new Date().toISOString();
        const duration = Math.max(1, event.duration || 60);
        const end = overrides.end_at ?? new Date(new Date(start).getTime() + duration * 60000).toISOString();

        return {
            event_id: event.id as string,
            start_at: start,
            end_at: end,
            max_seats: overrides.max_seats ?? null,
            status: overrides.status ?? 'draft',
            part: overrides.part ?? 1,
            instructor_id: overrides.instructor_id ?? null,
        } as EventSession;
    }
}
