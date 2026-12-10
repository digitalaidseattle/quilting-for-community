/**
 * EventLookupCard.tsx
 *
 * Look up an event and pick the session to check attendees into.
 *
 * @copyright 2026 Digital Aid Seattle
 */
import { useEffect, useRef, useState } from "react";

import { QueryModel, useNotifications } from "@digitalaidseattle/core";
import { useDebounce } from "@digitalaidseattle/mui";
import {
    Autocomplete,
    Card,
    CardContent,
    CardHeader,
    Chip,
    CircularProgress,
    MenuItem,
    Stack,
    TextField,
    Typography
} from "@mui/material";
import dayjs from "dayjs";

import { EventsService } from "../services/events/EventsService";
import { Event, EventSession } from "../services/events/types";
import { escapeIlikePattern } from "../utils/ilike";

const MIN_QUERY_LENGTH = 2;
const MAX_RESULTS = 25;

type EventLookupCardProps = {
    title?: string;
    onSelect?: (event: Event | null, session: EventSession | null) => void;
};

function formatSessionTime(session: EventSession): string {
    const start = dayjs(session.start_at);
    const end = dayjs(session.end_at);
    return `${start.format("ddd, MMM D, YYYY · h:mm A")} – ${end.format("h:mm A")}`;
}

function sessionDetails(session: EventSession, showPart: boolean): string {
    return [
        showPart ? `Part ${session.part}` : null,
        session.instructor?.name ? `Instructor: ${session.instructor.name}` : null
    ].filter(Boolean).join(" · ");
}

/** Sessions that can still be checked into, sorted by start time. */
function activeSessions(event: Event | null): EventSession[] {
    return (event?.event_sessions ?? [])
        .filter(s => s.status !== "cancelled")
        .sort((a, b) => a.start_at.localeCompare(b.start_at));
}

/** The session happening now, else the next upcoming one, else the most recent. */
function defaultSession(sessions: EventSession[]): EventSession | null {
    const now = dayjs();
    return sessions.find(s => dayjs(s.end_at).isAfter(now)) ?? sessions[sessions.length - 1] ?? null;
}

export const EventLookupCard = ({ title = "Event Lookup", onSelect }: EventLookupCardProps) => {
    const service = EventsService.getInstance();
    const notifications = useNotifications();
    // useNotifications returns a new object each render; keep a ref so the search effect doesn't re-run
    const notificationsRef = useRef(notifications);
    useEffect(() => { notificationsRef.current = notifications; });

    const [inputValue, setInputValue] = useState("");
    const debouncedInput = useDebounce(inputValue, 300);
    const [results, setResults] = useState<{ query: string; events: Event[] }>({ query: "", events: [] });

    const [selectedEvent, setSelectedEvent] = useState<Event | null>(null);
    const [selectedSession, setSelectedSession] = useState<EventSession | null>(null);

    const query = (debouncedInput ?? "").trim();
    const canSearch = query.length >= MIN_QUERY_LENGTH;
    const searching = canSearch && results.query !== query;
    const [todaysEvents, setTodaysEvents] = useState<Event[] | null>(null);
    const loadingToday = !canSearch && todaysEvents === null;
    const options = canSearch ? results.events : (todaysEvents ?? []);
    const sessions = activeSessions(selectedEvent);

    // Suggest today's events until the user types a search
    useEffect(() => {
        let active = true;
        service.findWithSessionsBetween(dayjs().startOf("day").toDate(), dayjs().endOf("day").toDate())
            .then(events => {
                if (!active) return;
                setTodaysEvents(events.filter(e => e.status !== "cancelled"));
            })
            .catch(err => {
                console.error(err);
                if (!active) return;
                setTodaysEvents([]);
                notificationsRef.current.error("Unable to load today's events.");
            });
        return () => { active = false; };
    }, [service]);

    // Search non-template events by name, description or category as the user types
    useEffect(() => {
        if (!canSearch) {
            return;
        }

        let active = true;
        const queryModel = {
            page: 0,
            pageSize: MAX_RESULTS,
            sortField: "name",
            sortDirection: "asc",
            filterModel: {
                items: [
                    { field: "template", operator: "equals", value: false },
                    { field: "search_key", operator: "contains", value: escapeIlikePattern(query) }
                ]
            }
        } as QueryModel;

        service.find(queryModel)
            .then(page => {
                if (!active) return;
                setResults({ query, events: page.rows.filter(e => e.status !== "cancelled") });
            })
            .catch(err => {
                console.error(err);
                if (!active) return;
                setResults({ query, events: [] });
                notificationsRef.current.error("Unable to search events.");
            });

        return () => { active = false; };
    }, [service, query, canSearch]);

    const selectEvent = (event: Event | null) => {
        const session = defaultSession(activeSessions(event));
        setSelectedEvent(event);
        setSelectedSession(session);
        onSelect?.(event, session);
    };

    const selectSession = (session: EventSession) => {
        setSelectedSession(session);
        onSelect?.(selectedEvent, session);
    };

    return (
        <Card>
            <CardHeader title={title}
                subheader="Find the event and session for check-in" />
            <CardContent>
                <Stack spacing={2}>
                    <Autocomplete
                        options={options}
                        value={selectedEvent}
                        onChange={(_event, value) => selectEvent(value)}
                        inputValue={inputValue}
                        onInputChange={(_event, value) => setInputValue(value)}
                        getOptionLabel={(event) => event.name}
                        isOptionEqualToValue={(a, b) => a.id === b.id}
                        filterOptions={(x) => x} // filtering is done server-side
                        loading={searching || loadingToday}
                        groupBy={canSearch ? undefined : () => "Today's events"}
                        noOptionsText={canSearch
                            ? "No events found"
                            : `No events today. Type at least ${MIN_QUERY_LENGTH} characters to search.`}
                        renderOption={(props, event) => {
                            const next = defaultSession(activeSessions(event));
                            return (
                                <li {...props} key={event.id as string}>
                                    <Stack>
                                        <Typography variant="body2">{event.name}</Typography>
                                        <Typography variant="caption" color="text.secondary">
                                            {next ? formatSessionTime(next) : "No sessions scheduled"}
                                        </Typography>
                                    </Stack>
                                </li>
                            );
                        }}
                        renderInput={(params) => (
                            <TextField
                                {...params}
                                label="Find event"
                                placeholder="Search by name, description or category"
                                slotProps={{
                                    input: {
                                        ...params.InputProps,
                                        endAdornment: (
                                            <>
                                                {(searching || loadingToday) && <CircularProgress color="inherit" size={18} />}
                                                {params.InputProps.endAdornment}
                                            </>
                                        )
                                    }
                                }}
                            />
                        )}
                    />

                    {selectedEvent && (
                        sessions.length === 0
                            ? (
                                <Typography variant="body2" color="text.secondary">
                                    This event has no active sessions.
                                </Typography>
                            )
                            : (
                                <TextField
                                    select
                                    label="Session"
                                    value={selectedSession?.id ?? ""}
                                    onChange={(e) => {
                                        const session = sessions.find(s => s.id === e.target.value);
                                        if (session) selectSession(session);
                                    }}
                                >
                                    {sessions.map(session => (
                                        <MenuItem key={session.id as string} value={session.id as string}>
                                            <Stack direction="row" spacing={1} sx={{ alignItems: "center", width: "100%" }}>
                                                <Stack sx={{ flexGrow: 1 }}>
                                                    <Typography variant="body2">{formatSessionTime(session)}</Typography>
                                                    {sessionDetails(session, sessions.length > 1) && (
                                                        <Typography variant="caption" color="text.secondary">
                                                            {sessionDetails(session, sessions.length > 1)}
                                                        </Typography>
                                                    )}
                                                </Stack>
                                                {session.status === "draft" && (
                                                    <Chip size="small" label="Draft" variant="outlined" />
                                                )}
                                            </Stack>
                                        </MenuItem>
                                    ))}
                                </TextField>
                            )
                    )}
                </Stack>
            </CardContent>
        </Card>
    );
};

export default EventLookupCard;
