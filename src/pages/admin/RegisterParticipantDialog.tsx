/**
 *  RegisterParticipantDialog.tsx
 *
 *  Staff register someone for an event's sessions on their behalf: pick one
 *  session per part, then find the person or create a new record. Search
 *  results never block creating a new record, because names are not unique.
 *  No payment and no waiver here; when none is on file the participant signs
 *  a paper copy at class.
 *
 *  @copyright 2026 Digital Aid Seattle
 */

import { useEffect, useMemo, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import {
    Alert,
    Button,
    Chip,
    CircularProgress,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    FormControlLabel,
    List,
    ListItem,
    ListItemButton,
    ListItemText,
    Radio,
    RadioGroup,
    Stack,
    TextField,
    Typography,
} from "@mui/material";
import { useNotifications } from "@digitalaidseattle/core";
import { EventsService } from "../../services/events/EventsService";
import { Event } from "../../services/events/types";
import { AdminRegistrationsService } from "../../services/registrations/AdminRegistrationsService";
import { registrableSessions } from "../../services/registrations/registrableSessions";
import { NewParticipant, ParticipantSearchResult } from "../../services/registrations/types";
import { formatSessionDate } from "../../utils/date-format";

const SEARCH_DELAY_MS = 300;
const MIN_SEARCH_LENGTH = 2;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type RegisterParticipantDialogProps = {
    eventId: string;
    timeZone: string;
    onClose: () => void;
    onRegistered: () => void;
};

type NewPersonForm = { name: string; email: string; phone: string };

function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : 'Something went wrong. Please try again.';
}

/**
 * Mounted only while open, so every opening starts from a clean state. It reads
 * the event from the database instead of using the edit form, which can hold
 * unsaved changes such as a deleted session or renumbered parts.
 */
export function RegisterParticipantDialog({
    eventId,
    timeZone,
    onClose,
    onRegistered,
}: RegisterParticipantDialogProps) {
    const service = AdminRegistrationsService.getInstance();
    const notifications = useNotifications();

    const [event, setEvent] = useState<Event | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        EventsService.getInstance().getById(eventId)
            .then((loaded) => {
                if (!cancelled) {
                    setEvent(loaded ?? null);
                    setLoadError(loaded ? null : 'Event not found.');
                }
            })
            .catch((err) => {
                if (!cancelled) {
                    setLoadError(errorMessage(err));
                }
            });
        return () => {
            cancelled = true;
        };
    }, [eventId]);

    const loading = event === null && loadError === null;
    const sessions = useMemo(() => event?.event_sessions ?? [], [event]);
    const eligible = useMemo(
        () => (event?.status === 'published' ? registrableSessions(sessions) : []),
        [event, sessions],
    );
    const parts = useMemo(
        () => [...new Set(eligible.map((session) => session.part ?? 1))].sort((a, b) => a - b),
        [eligible],
    );
    const multiPart = new Set(sessions.map((session) => session.part ?? 1)).size > 1;

    // part number -> chosen session id
    const [chosen, setChosen] = useState<Record<number, string>>({});

    const [query, setQuery] = useState('');
    const [results, setResults] = useState<ParticipantSearchResult[]>([]);
    const [searching, setSearching] = useState(false);
    const [searchError, setSearchError] = useState<string | null>(null);
    const [selected, setSelected] = useState<ParticipantSearchResult | null>(null);
    const [creating, setCreating] = useState(false);

    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const { control, handleSubmit, getValues, setValue } = useForm<NewPersonForm>({
        defaultValues: { name: '', email: '', phone: '' },
    });

    const trimmedQuery = query.trim();
    const searchable = trimmedQuery.length >= MIN_SEARCH_LENGTH;

    useEffect(() => {
        if (!searchable) {
            return;
        }
        let cancelled = false;
        const timer = setTimeout(async () => {
            setSearching(true);
            try {
                const found = await service.searchParticipants(trimmedQuery);
                if (!cancelled) {
                    setResults(found);
                    setSearchError(null);
                }
            } catch (err) {
                if (!cancelled) {
                    setResults([]);
                    setSearchError(errorMessage(err));
                }
            } finally {
                if (!cancelled) {
                    setSearching(false);
                }
            }
        }, SEARCH_DELAY_MS);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [searchable, trimmedQuery, service]);

    const visibleResults = searchable ? results : [];
    const sessionIds = Object.values(chosen).filter(Boolean);
    const noWaiver = creating || (selected !== null && !selected.waiver_on_file);

    function chooseSession(part: number, sessionId: string) {
        setChosen((current) => {
            const next = { ...current };
            if (sessionId) {
                next[part] = sessionId;
            } else {
                delete next[part];
            }
            return next;
        });
    }

    function selectPerson(person: ParticipantSearchResult) {
        setSelected(person);
        setCreating(false);
        setError(null);
    }

    function startCreating() {
        setSelected(null);
        setCreating(true);
        setError(null);
        // carry over what staff already typed, if it looks like contact info
        if (!getValues('name') && trimmedQuery && !/[@\d]/.test(trimmedQuery)) {
            setValue('name', trimmedQuery);
        }
    }

    async function submit(newPerson?: NewParticipant) {
        setError(null);
        setSubmitting(true);
        try {
            if (newPerson) {
                await service.registerParticipant({ sessionIds, newPerson });
            } else if (selected) {
                await service.registerParticipant({ sessionIds, profileId: selected.id });
            }
            const who = newPerson?.name ?? selected?.name ?? 'Participant';
            notifications.success(`${who} is registered for ${event?.name ?? 'the event'}.`);
            onRegistered();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setSubmitting(false);
        }
    }

    const onSubmitNew = (values: NewPersonForm) =>
        submit({
            name: values.name.trim(),
            email: values.email.trim() || undefined,
            phone: values.phone.trim() || undefined,
        });

    const hasPerson = selected !== null || creating;
    const canSubmit = sessionIds.length > 0 && hasPerson && !submitting;

    return (
        <Dialog open onClose={submitting ? undefined : onClose} maxWidth="sm" fullWidth>
            <DialogTitle>Register participant</DialogTitle>
            <DialogContent dividers>
                <Stack spacing={3}>
                    {error && <Alert severity="error">{error}</Alert>}
                    {loadError && <Alert severity="error">{loadError}</Alert>}
                    {loading && <CircularProgress size={24} />}
                    {!loading && !loadError && eligible.length === 0 && (
                        <Alert severity="info">
                            This event has no saved, published, upcoming session to register for.
                        </Alert>
                    )}

                    <Stack spacing={1} sx={{ display: eligible.length === 0 ? 'none' : undefined }}>
                        <Typography variant="subtitle1">1. Sessions</Typography>
                        {parts.map((part) => (
                            <Stack key={part}>
                                {multiPart && <Typography variant="subtitle2">Part {part}</Typography>}
                                <RadioGroup
                                    value={chosen[part] ?? ''}
                                    onChange={(e) => chooseSession(part, e.target.value)}
                                >
                                    {eligible
                                        .filter((session) => (session.part ?? 1) === part)
                                        .map((session) => (
                                            <FormControlLabel
                                                key={session.id as string}
                                                value={session.id as string}
                                                control={<Radio size="small" />}
                                                label={formatSessionDate(session.start_at, timeZone)}
                                            />
                                        ))}
                                    {multiPart && (
                                        <FormControlLabel
                                            value=""
                                            control={<Radio size="small" />}
                                            label="Skip this part"
                                        />
                                    )}
                                </RadioGroup>
                            </Stack>
                        ))}
                        <Typography variant="caption" color="text.secondary">
                            {multiPart
                                ? 'Choose at most one session from each part.'
                                : 'Choose the session to register for.'}
                        </Typography>
                    </Stack>

                    <Stack spacing={1}>
                        <Typography variant="subtitle1">2. Participant</Typography>
                        <TextField
                            label="Search existing participants"
                            placeholder="Name, email or phone"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            disabled={submitting}
                            fullWidth
                            slotProps={{
                                input: {
                                    endAdornment: searching ? <CircularProgress size={18} /> : undefined,
                                },
                            }}
                        />
                        {searchError && <Alert severity="error">{searchError}</Alert>}
                        {visibleResults.length > 0 && (
                            <>
                                <Alert severity="info">
                                    Possible matches found. Check before creating a new record.
                                </Alert>
                                <List dense disablePadding sx={{ maxHeight: 240, overflow: 'auto' }}>
                                    {visibleResults.map((person) => (
                                        <ListItem key={person.id} disablePadding>
                                            <ListItemButton
                                                selected={selected?.id === person.id}
                                                onClick={() => selectPerson(person)}
                                            >
                                                <ListItemText
                                                    primary={person.name}
                                                    secondary={[person.email, person.phone].filter(Boolean).join(' · ') || 'No contact info'}
                                                />
                                                <Stack direction="row" spacing={0.5}>
                                                    {person.has_account && <Chip size="small" label="Has account" />}
                                                    <Chip
                                                        size="small"
                                                        variant="outlined"
                                                        color={person.waiver_on_file ? 'success' : 'default'}
                                                        label={person.waiver_on_file ? 'Waiver on file' : 'No waiver'}
                                                    />
                                                </Stack>
                                            </ListItemButton>
                                        </ListItem>
                                    ))}
                                </List>
                            </>
                        )}
                        {searchable && !searching && !searchError && visibleResults.length === 0 && (
                            <Typography variant="body2" color="text.secondary">No matching participants.</Typography>
                        )}

                        {selected && (
                            <Alert severity="success">Registering {selected.name}.</Alert>
                        )}

                        <Stack direction="row">
                            <Button
                                size="small"
                                variant={creating ? 'contained' : 'outlined'}
                                onClick={startCreating}
                                disabled={submitting}
                            >
                                Create new participant
                            </Button>
                        </Stack>

                        {creating && (
                            <Stack spacing={2} sx={{ pt: 1 }}>
                                <Controller
                                    name="name"
                                    control={control}
                                    rules={{ validate: (value) => value.trim() !== '' || 'Name is required' }}
                                    render={({ field, fieldState }) => (
                                        <TextField
                                            {...field}
                                            label="Name"
                                            required
                                            error={!!fieldState.error}
                                            helperText={fieldState.error?.message}
                                            disabled={submitting}
                                            fullWidth
                                        />
                                    )}
                                />
                                <Controller
                                    name="email"
                                    control={control}
                                    rules={{
                                        validate: (value, values) => {
                                            const email = value.trim();
                                            if (email && !EMAIL_PATTERN.test(email)) {
                                                return 'Enter a valid email address';
                                            }
                                            return !!email || values.phone.trim() !== '' || 'Enter an email or a phone number';
                                        },
                                    }}
                                    render={({ field, fieldState }) => (
                                        <TextField
                                            {...field}
                                            label="Email"
                                            error={!!fieldState.error}
                                            helperText={fieldState.error?.message}
                                            disabled={submitting}
                                            fullWidth
                                        />
                                    )}
                                />
                                <Controller
                                    name="phone"
                                    control={control}
                                    render={({ field }) => (
                                        <TextField {...field} label="Phone" disabled={submitting} fullWidth />
                                    )}
                                />
                            </Stack>
                        )}

                        {noWaiver && (
                            <Alert severity="info">
                                No waiver on file. The participant will sign a paper copy at class.
                            </Alert>
                        )}
                    </Stack>
                </Stack>
            </DialogContent>
            <DialogActions>
                <Button onClick={onClose} disabled={submitting}>Cancel</Button>
                <Button
                    variant="contained"
                    disabled={!canSubmit}
                    onClick={creating ? handleSubmit(onSubmitNew) : () => submit()}
                >
                    Register
                </Button>
            </DialogActions>
        </Dialog>
    );
}
