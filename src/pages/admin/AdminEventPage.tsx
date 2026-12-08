import { ChangeEvent, useContext, useEffect, useMemo, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { NavLink, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { HomeOutlined, PlusOutlined } from "@ant-design/icons";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { TimePicker } from "@mui/x-date-pickers/TimePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import dayjs from "dayjs";
import {
    Alert,
    Autocomplete,
    Box,
    Breadcrumbs,
    Button,
    Card,
    CardContent,
    Checkbox,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    FormControlLabel,
    IconButton,
    InputAdornment,
    Link,
    MenuItem,
    Paper,
    Stack,
    TextField,
    Tooltip,
    Typography,
} from "@mui/material";
import { DataGrid } from "@mui/x-data-grid";
import { ConfirmationDialog } from "@digitalaidseattle/mui";
import { LoadingContext, QueryModel, useStorageService } from "@digitalaidseattle/core";
import { EventCategorySelect } from "../../components/EventCategorySelect";
import { NumberField } from "../../components/NumberField";
import { TimezoneSelect } from "../../components/TimezoneSelect";
import { EventsDao } from "../../services/events/EventsDao";
import { EventsService, normalizeSessionParts } from "../../services/events/EventsService";
import { Event, EventInstructor, EventSession, SessionStatus } from "../../services/events/types";
import { eventFormResolver, MAX_DURATION_MINUTES, MIN_DURATION_MINUTES } from "../../services/events/eventValidation";
import { Profile } from "../../services/members/ProfilesDao";
import { ProfilesService } from "../../services/members/ProfilesService";
import { registrableSessions } from "../../services/registrations/registrableSessions";
import { RegisterParticipantDialog } from "./RegisterParticipantDialog";
import {
    formatSessionDate,
    defaultNewSessionStart,
    loadStoredTimezone,
    nowAsWallDate,
    storeTimezone,
    utcIsoToWallDate,
    wallDateToUtcIso,
} from "../../utils/date-format";

function safePhotoFileName(fileName: string): string {
    const cleaned = fileName.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
    return cleaned || 'photo';
}

const TEMPLATES_QUERY: QueryModel = {
    page: 0,
    pageSize: 100,
    sortField: 'name',
    sortDirection: 'asc',
    filterModel: { items: [{ field: 'template', operator: 'equals', value: true }] },
};

type SessionFormValues = {
    id?: string;
    event_id: string;
    start_at: string;
    end_at: string;
    max_seats: number | null;
    status: SessionStatus;
    part: number;
    instructor_id: string | null;
    instructor?: EventInstructor | null;
    duration: number;
};

function defaultDurationMinutes(duration: number): number {
    return Math.max(1, duration || 60);
}

function durationMinutes(session: EventSession, eventDuration: number): number {
    const startMs = new Date(session.start_at).getTime();
    const endMs = new Date(session.end_at).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
        return defaultDurationMinutes(eventDuration);
    }
    return Math.max(1, Math.round((endMs - startMs) / 60000));
}

function sessionToFormValues(session: EventSession, duration: number): SessionFormValues {
    return {
        id: session.id as string | undefined,
        event_id: session.event_id,
        start_at: session.start_at,
        end_at: session.end_at,
        max_seats: session.max_seats,
        status: session.status,
        part: session.part ?? 1,
        instructor_id: session.instructor_id ?? null,
        instructor: session.instructor ?? null,
        duration,
    };
}

function toInstructor(profile: Pick<Profile, 'id' | 'name' | 'email' | 'first_name' | 'last_name'>): EventInstructor {
    return {
        id: profile.id as string,
        name: profile.name,
        email: profile.email,
        first_name: profile.first_name,
        last_name: profile.last_name,
    };
}

function applyStartAndDuration(
    values: SessionFormValues,
    wallDate: Date | null,
    timeZone: string,
): Partial<SessionFormValues> {
    if (!wallDate || Number.isNaN(wallDate.getTime())) {
        return { start_at: '', end_at: '' };
    }
    const duration = Math.max(MIN_DURATION_MINUTES, values.duration);
    return {
        start_at: wallDateToUtcIso(wallDate, timeZone),
        end_at: wallDateToUtcIso(new Date(wallDate.getTime() + duration * 60000), timeZone),
    };
}

export const AdminEventPage = () => {
    const service = EventsService.getInstance();
    const profilesService = ProfilesService.getInstance();
    const storageService = useStorageService();
    const { setLoading } = useContext(LoadingContext);
    const navigate = useNavigate();
    const { id } = useParams();
    const [searchParams, setSearchParams] = useSearchParams();
    const isNew = !id;

    const [notFound, setNotFound] = useState(false);
    const [loadedId, setLoadedId] = useState<string | undefined>();
    const [timeZone, setTimeZone] = useState(loadStoredTimezone);
    const [templateEvents, setTemplateEvents] = useState<Event[]>([]);
    const [selectedTemplateId, setSelectedTemplateId] = useState('');
    const [sessionDialogOpen, setSessionDialogOpen] = useState(false);
    const [registerDialogOpen, setRegisterDialogOpen] = useState(false);
    const [instructorOptions, setInstructorOptions] = useState<Profile[]>([]);
    const [confirmDelete, setConfirmDelete] = useState<{ type: 'event' } | { type: 'session', session: EventSession } | null>(null);
    const [selectedPhotoFile, setSelectedPhotoFile] = useState<File | null>(null);
    const [photoMarkedForRemoval, setPhotoMarkedForRemoval] = useState(false);
    const [photoPreviewUrl, setPhotoPreviewUrl] = useState('');
    const [persistedPhotoPath, setPersistedPhotoPath] = useState('');
    const loadingEvent = !isNew && !notFound && loadedId !== id;

    const {
        control,
        reset,
        setValue,
        getValues,
        watch,
        clearErrors,
        handleSubmit,
        trigger,
        formState: { errors },
    } = useForm<Event>({
        defaultValues: EventsDao.empty(),
        resolver: eventFormResolver,
    });

    const {
        control: sessionControl,
        reset: resetSession,
        setValue: setSessionValue,
        getValues: getSessionValues,
        watch: watchSession,
        handleSubmit: handleSubmitSession,
        trigger: triggerSession,
        formState: { errors: sessionErrors },
    } = useForm<SessionFormValues>({
        defaultValues: {
            event_id: id ?? '',
            start_at: '',
            end_at: '',
            max_seats: null,
            status: 'draft',
            part: 1,
            instructor_id: null,
            instructor: null,
            duration: 60,
        },
    });

    const event = watch();
    const sessions = useMemo(() => event.event_sessions ?? [], [event.event_sessions]);
    const sessionValues = watchSession();
    const selectedInstructor = instructorOptions.find((profile) => profile.id === sessionValues.instructor_id)
        ?? (sessionValues.instructor && sessionValues.instructor_id ? sessionValues.instructor as Profile : null);

    const registerDisabledReason = !event.id
        ? 'Save the event first.'
        : event.status !== 'published'
            ? 'Publish the event to register participants.'
            : registrableSessions(sessions).length === 0
                ? 'No published, upcoming session to register for.'
                : '';

    const partNumbers = [...new Set(sessions.map((session) => session.part ?? 1))].sort((a, b) => a - b);
    const maxPart = partNumbers.length > 0 ? partNumbers[partNumbers.length - 1] : 0;
    const multiPart = maxPart > 1;

    function handleTimeZoneChange(next: string) {
        setTimeZone(next);
        storeTimezone(next);
    }

    function clearPendingPhotoChange() {
        setSelectedPhotoFile(null);
        setPhotoMarkedForRemoval(false);
    }

    function handlePhotoFileChange(e: ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        if (!file) {
            return;
        }
        if (!file.type.startsWith('image/')) {
            return;
        }
        setSelectedPhotoFile(file);
        setPhotoMarkedForRemoval(false);
        e.target.value = '';
    }

    function handleRemovePhoto() {
        setSelectedPhotoFile(null);
        setPhotoMarkedForRemoval(true);
        setValue('photo_path', '', { shouldDirty: true });
    }

    /** Delete a photo only if it belongs to this event. */
    async function deleteOwnedPhoto(path: string, eventId: string) {
        if (!storageService || !path) return;
        const owned =
            path.startsWith(`events/${eventId}/`)
            || /^events\/[^/]+$/.test(path);
        if (!owned) return;
        await storageService.removeFile(path).catch(() => undefined);
    }

    useEffect(() => {
        profilesService.getInstructorCandidates()
            .then(setInstructorOptions)
            .catch(() => setInstructorOptions([]));
    }, [profilesService]);

    useEffect(() => {
        if (!isNew) {
            return;
        }
        service.find(TEMPLATES_QUERY, { select: '*' }).then((page) => setTemplateEvents(page.rows));
    }, [isNew, service]);

    useEffect(() => {
        if (isNew) {
            setNotFound(false);
            setLoadedId(undefined);
            reset(EventsDao.empty());
            clearPendingPhotoChange();
            setPersistedPhotoPath('');
            setSessionDialogOpen(false);
            setConfirmDelete(null);
            return;
        }

        let cancelled = false;
        // Keep a pending file when /new becomes /:id after saving a session.
        // Clear only when switching between two existing events.
        if (loadedId != null && loadedId !== id) {
            clearPendingPhotoChange();
        }
        setNotFound(false);
        setLoadedId(undefined);
        setLoading(true);
        reset(EventsDao.empty());
        setPersistedPhotoPath('');
        setSessionDialogOpen(false);
        setConfirmDelete(null);

        service.getById(id).then((full) => {
            if (cancelled) {
                return;
            }
            if (full) {
                setNotFound(false);
                reset(full);
                setPersistedPhotoPath(full.photo_path ?? '');
                setLoadedId(id);
            } else {
                setNotFound(true);
            }
        }).catch(() => {
            if (!cancelled) {
                setNotFound(true);
            }
        }).finally(() => {
            if (!cancelled) {
                setLoading(false);
            }
        });

        return () => {
            cancelled = true;
            setLoading(false);
        };
    }, [id, isNew, reset, service, setLoading]);

    useEffect(() => {
        if (selectedPhotoFile) {
            const objectUrl = URL.createObjectURL(selectedPhotoFile);
            setPhotoPreviewUrl(objectUrl);
            return () => URL.revokeObjectURL(objectUrl);
        }

        if (photoMarkedForRemoval || !event.photo_path || !storageService) {
            setPhotoPreviewUrl('');
            return;
        }

        setPhotoPreviewUrl(storageService.getUrl(event.photo_path));
    }, [selectedPhotoFile, photoMarkedForRemoval, event.photo_path, storageService]);

    // Calendar clicks land here with ?session=<id>
    const initialSessionId = searchParams.get('session');
    useEffect(() => {
        if (!initialSessionId) {
            return;
        }
        const session = sessions.find((s) => s.id === initialSessionId);
        if (!session) {
            return;
        }
        resetSession(sessionToFormValues(session, durationMinutes(session, event.duration)));
        setSessionDialogOpen(true);
        setSearchParams({}, { replace: true });
    }, [initialSessionId, sessions, resetSession, setSearchParams, event.duration]);

    function applyTemplate(templateId: string) {
        setSelectedTemplateId(templateId);
        const template = templateEvents.find((t) => t.id === templateId);
        if (!template) return;
        const { id: _id, created_at: _createdAt, updated_at: _updatedAt, event_sessions: _sessions, ...rest } = template;
        reset({
            ...rest,
            template: false,
            // like cloneEvent: a copy starts as a draft. A published copy with no
            // sessions fails validation, which blocks adding its first session.
            status: 'draft',
            name: `${template.name} (copy)`,
            photo_path: '',
            event_sessions: getValues('event_sessions'),
        } as Event);
        clearPendingPhotoChange();
        setPersistedPhotoPath('');
    }

    async function onSaveEvent(values: Event) {
        if (!storageService && selectedPhotoFile) {
            return;
        }

        setLoading(true);
        const previousPhotoPath = persistedPhotoPath;
        try {
            let nextValues = values;

            if (selectedPhotoFile) {
                let eventId = values.id as string | undefined;
                if (!eventId) {
                    const created = await service.save({ ...values, photo_path: '' });
                    eventId = created.id as string;
                    nextValues = {
                        ...values,
                        id: eventId,
                        event_sessions: created.event_sessions,
                    };
                }

                const path = `events/${eventId}/${crypto.randomUUID()}-${safePhotoFileName(selectedPhotoFile.name)}`;
                await storageService!.upload(path, selectedPhotoFile);
                nextValues = { ...nextValues, photo_path: path };
            } else if (photoMarkedForRemoval) {
                nextValues = { ...nextValues, photo_path: '' };
            }

            const saved = await service.save(nextValues);

            if (
                (selectedPhotoFile || photoMarkedForRemoval)
                && previousPhotoPath
                && previousPhotoPath !== saved.photo_path
                && saved.id
            ) {
                await deleteOwnedPhoto(previousPhotoPath, saved.id as string);
            }

            navigate('/admin/event-management');
        } finally {
            setLoading(false);
        }
    }

    function openNewSession(part: number) {
        const startWall = defaultNewSessionStart(timeZone);
        const duration = defaultDurationMinutes(event.duration);
        const endWall = new Date(startWall.getTime() + duration * 60000);
        const draft = service.sessionFromEvent(event, {
            start_at: wallDateToUtcIso(startWall, timeZone),
            end_at: wallDateToUtcIso(endWall, timeZone),
            part,
        });
        resetSession(sessionToFormValues(draft, duration));
        setSessionDialogOpen(true);
    }

    function openEditSession(session: EventSession) {
        resetSession(sessionToFormValues(session, durationMinutes(session, event.duration)));
        setSessionDialogOpen(true);
    }

    function sessionStartWall(): Date | null {
        if (!sessionValues.start_at) return null;
        const wallDate = utcIsoToWallDate(sessionValues.start_at, timeZone);
        return Number.isNaN(wallDate.getTime()) ? null : wallDate;
    }

    function updateSessionDate(date: Date | null) {
        if (!date || Number.isNaN(date.getTime())) {
            setSessionValue('start_at', '');
            setSessionValue('end_at', '');
            return;
        }
        const current = sessionStartWall() ?? nowAsWallDate(timeZone);
        const next = new Date(date);
        next.setHours(current.getHours(), current.getMinutes(), 0, 0);
        const nextTimes = applyStartAndDuration(getSessionValues(), next, timeZone);
        setSessionValue('start_at', nextTimes.start_at ?? '');
        setSessionValue('end_at', nextTimes.end_at ?? '');
    }

    function updateSessionTime(time: Date | null) {
        if (!time || Number.isNaN(time.getTime())) {
            return;
        }
        const current = sessionStartWall() ?? nowAsWallDate(timeZone);
        const next = new Date(current);
        next.setHours(time.getHours(), time.getMinutes(), 0, 0);
        const nextTimes = applyStartAndDuration(getSessionValues(), next, timeZone);
        setSessionValue('start_at', nextTimes.start_at ?? '');
        setSessionValue('end_at', nextTimes.end_at ?? '');
    }

    function buildNormalizedSession(values: SessionFormValues): EventSession | null {
        if (!values.start_at || values.duration < MIN_DURATION_MINUTES || values.duration > MAX_DURATION_MINUTES) return null;

        const startWall = utcIsoToWallDate(values.start_at, timeZone);
        const { duration, ...sessionFields } = values;
        return {
            ...sessionFields,
            id: values.id ?? crypto.randomUUID(),
            event_id: (event.id as string) ?? values.event_id ?? '',
            start_at: wallDateToUtcIso(startWall, timeZone),
            end_at: wallDateToUtcIso(
                new Date(startWall.getTime() + duration * 60000),
                timeZone,
            ),
        };
    }

    async function onSaveSession(values: SessionFormValues) {
        const normalized = buildNormalizedSession(values);
        if (!normalized) return;

        const currentEvent = getValues();
        if (!currentEvent.id && !(await trigger())) {
            return;
        }

        setLoading(true);
        try {
            const saved = await service.saveSession(currentEvent, normalized);
            if (currentEvent.id) {
                setValue('event_sessions', saved.event_sessions ?? [], {
                    shouldValidate: true,
                });
            } else {
                reset(saved);
            }
            setLoadedId(saved.id as string | undefined);
            clearErrors('event_sessions');
            setSessionDialogOpen(false);
            if (isNew && saved.id) {
                navigate(`/admin/event-management/${saved.id}`, { replace: true });
            }
        } finally {
            setLoading(false);
        }
    }

    async function handleConfirmDelete() {
        if (!confirmDelete) return;
        if (confirmDelete.type === 'event') {
            if (!event.id) return;
            setLoading(true);
            try {
                await service.delete(event.id);
                await deleteOwnedPhoto(persistedPhotoPath, event.id as string);
                setConfirmDelete(null);
                navigate('/admin/event-management');
            } finally {
                setLoading(false);
            }
        } else {
            setValue(
                'event_sessions',
                normalizeSessionParts(sessions.filter((session) => session.id !== confirmDelete.session.id)),
            );
            setConfirmDelete(null);
            setSessionDialogOpen(false);
        }
    }

    const sessionColumns = [
        {
            field: 'start_at',
            headerName: 'Start',
            flex: 1,
            minWidth: 0,
            valueGetter: (_: unknown, row: EventSession) => formatSessionDate(row.start_at, timeZone),
        },
        {
            field: 'end_at',
            headerName: 'End',
            flex: 1,
            minWidth: 0,
            valueGetter: (_: unknown, row: EventSession) => formatSessionDate(row.end_at, timeZone),
        },
        { field: 'status', headerName: 'Status', width: 110 },
        {
            field: 'instructor',
            headerName: 'Instructor',
            flex: 1,
            minWidth: 120,
            valueGetter: (_: unknown, row: EventSession) =>
                row.instructor ? profilesService.profileLabel(row.instructor) : '',
        },
        {
            field: 'actions',
            headerName: '',
            width: 160,
            sortable: false,
            display: 'flex' as const,
            renderCell: (params: { row: EventSession }) => (
                <Stack direction="row" spacing={1}>
                    <Button size="small" onClick={() => openEditSession(params.row)}>Edit</Button>
                    <Button size="small" color="error" onClick={() => setConfirmDelete({ type: 'session', session: params.row })}>Delete</Button>
                </Stack>
            ),
        },
    ];

    const sessionStartError = sessionErrors.start_at?.message;
    const sessionMaxSeatsError = sessionErrors.max_seats?.message;

    function renderSessionGrid(rows: EventSession[]) {
        return (
            <Box
                sx={{
                    bgcolor: 'grey.50',
                    border: 1,
                    borderColor: 'divider',
                    borderRadius: 1,
                    overflow: 'hidden',
                }}
            >
                <DataGrid
                    rows={rows}
                    columns={sessionColumns}
                    autoHeight
                    disableRowSelectionOnClick
                    hideFooter={rows.length <= 5}
                    pageSizeOptions={[5, 10]}
                    initialState={{ pagination: { paginationModel: { pageSize: 5 } } }}
                    sx={{
                        border: 'none',
                        bgcolor: 'transparent',
                        '& .MuiDataGrid-columnHeaders, & .MuiDataGrid-filler, & .MuiDataGrid-scrollbarFiller, & .MuiDataGrid-cell, & .MuiDataGrid-row': {
                            bgcolor: 'transparent',
                        },
                        '& .MuiDataGrid-cell': {
                            px: 1.5,
                        },
                        '& .MuiDataGrid-columnHeader': {
                            px: 1.5,
                        },
                    }}
                />
            </Box>
        );
    }

    if (notFound) {
        return (
            <Stack spacing={2}>
                <Alert severity="error">Event not found.</Alert>
                <Box>
                    <Button variant="contained" onClick={() => navigate('/admin/event-management')}>
                        Back to Event Management
                    </Button>
                </Box>
            </Stack>
        );
    }

    if (loadingEvent) {
        return null;
    }

    return (
        <>
            <Breadcrumbs sx={{ mb: 2 }}>
                <NavLink to="/"><IconButton size="medium"><HomeOutlined /></IconButton></NavLink>
                <Link component={NavLink} to="/admin/event-management" underline="hover" color="inherit">
                    Event Management
                </Link>
                <Typography color="text.primary">
                    {isNew ? 'New event' : (event.name || 'Edit event')}
                </Typography>
            </Breadcrumbs>

            <Card>
                <CardContent>
                    <Stack spacing={2}>
                        {isNew && templateEvents.length > 0 && (
                            <TextField
                                select
                                label="Clone from template"
                                value={selectedTemplateId}
                                onChange={(e) => applyTemplate(e.target.value)}
                                fullWidth
                            >
                                <MenuItem value="">Blank event</MenuItem>
                                {templateEvents.map((t) => (
                                    <MenuItem key={t.id as string} value={t.id as string}>{t.name}</MenuItem>
                                ))}
                            </TextField>
                        )}
                        <Controller
                            name="name"
                            control={control}
                            render={({ field, fieldState }) => (
                                <TextField
                                    {...field}
                                    label="Title"
                                    required
                                    error={Boolean(fieldState.error)}
                                    helperText={fieldState.error?.message}
                                    slotProps={{ inputLabel: { shrink: Boolean(field.value) } }}
                                    fullWidth
                                />
                            )}
                        />
                        <Box
                            sx={{
                                display: 'grid',
                                gap: 2,
                                gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1fr) 240px' },
                                alignItems: 'stretch',
                            }}
                        >
                            <Stack spacing={2} sx={{ minWidth: 0 }}>
                                <Controller
                                    name="description"
                                    control={control}
                                    render={({ field }) => (
                                        <TextField
                                            {...field}
                                            label="Description"
                                            multiline
                                            minRows={4}
                                            slotProps={{ inputLabel: { shrink: Boolean(field.value) } }}
                                            fullWidth
                                        />
                                    )}
                                />
                                <Controller
                                    name="notes"
                                    control={control}
                                    render={({ field }) => (
                                        <TextField
                                            {...field}
                                            label="Internal notes"
                                            multiline
                                            minRows={3}
                                            slotProps={{ inputLabel: { shrink: Boolean(field.value) } }}
                                            fullWidth
                                        />
                                    )}
                                />
                            </Stack>
                            <Stack spacing={1} sx={{ minWidth: 0 }}>
                                {photoPreviewUrl ? (
                                    <Box
                                        component="img"
                                        src={photoPreviewUrl}
                                        alt={event.name ? `${event.name} event photo` : 'Event photo preview'}
                                        sx={{
                                            width: '100%',
                                            height: 'auto',
                                            maxHeight: { xs: 320, md: 360 },
                                            objectFit: 'contain',
                                            display: 'block',
                                            bgcolor: 'action.hover',
                                            border: 1,
                                            borderColor: 'divider',
                                            borderRadius: 1,
                                        }}
                                    />
                                ) : (
                                    <Paper
                                        variant="outlined"
                                        sx={{
                                            height: 160,
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            bgcolor: 'action.hover',
                                            color: 'text.secondary',
                                        }}
                                    >
                                        <Typography variant="caption">No photo</Typography>
                                    </Paper>
                                )}
                                <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                                    <Button component="label" size="small" variant="outlined">
                                        {photoPreviewUrl ? 'Replace' : 'Upload'}
                                        <input
                                            type="file"
                                            accept="image/*"
                                            hidden
                                            onChange={handlePhotoFileChange}
                                        />
                                    </Button>
                                    {photoPreviewUrl && (
                                        <Button size="small" color="error" onClick={handleRemovePhoto}>
                                            Remove
                                        </Button>
                                    )}
                                </Stack>
                                {selectedPhotoFile && (
                                    <Typography variant="caption" color="text.secondary">
                                        Selected: {selectedPhotoFile.name} (saved with event)
                                    </Typography>
                                )}
                            </Stack>
                        </Box>
                        <Box
                            sx={{
                                display: 'grid',
                                gap: 2,
                                gridTemplateColumns: {
                                    xs: '1fr',
                                    sm: 'repeat(2, minmax(0, 1fr))',
                                    md: 'repeat(3, minmax(0, 1fr))',
                                    lg: 'repeat(6, minmax(0, 1fr))',
                                },
                            }}
                        >
                            <Controller
                                name="status"
                                control={control}
                                render={({ field }) => (
                                    <TextField
                                        select
                                        label="Status"
                                        value={field.value}
                                        onChange={field.onChange}
                                        fullWidth
                                    >
                                        <MenuItem value="draft">Draft</MenuItem>
                                        <MenuItem value="published">Published</MenuItem>
                                        <MenuItem value="cancelled">Cancelled</MenuItem>
                                    </TextField>
                                )}
                            />
                            <Controller
                                name="category"
                                control={control}
                                render={({ field }) => (
                                    <EventCategorySelect
                                        value={field.value}
                                        onChange={field.onChange}
                                        sx={{ width: '100%' }}
                                    />
                                )}
                            />
                            <Controller
                                name="duration"
                                control={control}
                                render={({ field, fieldState }) => (
                                    <NumberField
                                        label="Duration (min)"
                                        value={field.value}
                                        onChange={field.onChange}
                                        min={MIN_DURATION_MINUTES}
                                            max={MAX_DURATION_MINUTES}
                                            required
                                        error={Boolean(fieldState.error)}
                                        helperText={fieldState.error?.message}
                                        fullWidth
                                    />
                                )}
                            />
                            <Controller
                                name="price"
                                control={control}
                                render={({ field, fieldState }) => (
                                    <NumberField
                                        label="Price"
                                        value={field.value}
                                        onChange={field.onChange}
                                        min={0}
                                        error={Boolean(fieldState.error)}
                                        helperText={fieldState.error?.message}
                                        fullWidth
                                        InputProps={{
                                            startAdornment: <InputAdornment position="start">$</InputAdornment>,
                                        }}
                                    />
                                )}
                            />
                            <Controller
                                name="max_seats"
                                control={control}
                                render={({ field, fieldState }) => (
                                    <NumberField
                                        label="Max seats"
                                        value={field.value}
                                        onChange={field.onChange}
                                        min={1}
                                        error={Boolean(fieldState.error)}
                                        helperText={fieldState.error?.message}
                                        fullWidth
                                    />
                                )}
                            />
                            <Controller
                                name="volunteer_seat_count"
                                control={control}
                                render={({ field, fieldState }) => (
                                    <NumberField
                                        label="Volunteer seats"
                                        value={field.value}
                                        onChange={field.onChange}
                                        min={0}
                                        error={Boolean(fieldState.error)}
                                        helperText={fieldState.error?.message}
                                        fullWidth
                                    />
                                )}
                            />
                        </Box>
                        <Controller
                            name="template"
                            control={control}
                            render={({ field }) => (
                                <FormControlLabel
                                    control={
                                        <Checkbox
                                            checked={field.value}
                                            onChange={(e) => {
                                                field.onChange(e.target.checked);
                                                if (e.target.checked) {
                                                    clearErrors('event_sessions');
                                                }
                                            }}
                                        />
                                    }
                                    label="Mark as template (shows in clone picker for other events)"
                                />
                            )}
                        />

                        <Stack spacing={1}>
                            <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" useFlexGap spacing={1}>
                                <Typography variant="subtitle1">Sessions</Typography>
                                <Stack direction="row" spacing={1} alignItems="center">
                                    <TimezoneSelect value={timeZone} onChange={handleTimeZoneChange} />
                                    <Tooltip title={registerDisabledReason}>
                                        <span>
                                            <Button
                                                size="small"
                                                variant="outlined"
                                                disabled={!!registerDisabledReason}
                                                onClick={() => setRegisterDialogOpen(true)}
                                            >
                                                Register participant
                                            </Button>
                                        </span>
                                    </Tooltip>
                                    {!multiPart && (
                                        <Button size="small" startIcon={<PlusOutlined />} onClick={() => openNewSession(1)}>
                                            Add session
                                        </Button>
                                    )}
                                </Stack>
                            </Stack>
                            {typeof errors.event_sessions?.message === 'string' && errors.event_sessions.message && (
                                <Alert severity="error">{errors.event_sessions.message}</Alert>
                            )}
                            {multiPart ? (
                                <Stack spacing={2}>
                                    {partNumbers.map((part) => (
                                        <Stack key={part} spacing={1}>
                                            <Stack direction="row" justifyContent="space-between" alignItems="center">
                                                <Typography variant="subtitle2">Part {part}</Typography>
                                                <Button size="small" startIcon={<PlusOutlined />} onClick={() => openNewSession(part)}>
                                                    Add session
                                                </Button>
                                            </Stack>
                                            {renderSessionGrid(sessions.filter((session) => session.part === part))}
                                        </Stack>
                                    ))}
                                </Stack>
                            ) : (
                                renderSessionGrid(sessions)
                            )}
                            <Box>
                                <Button
                                    size="small"
                                    startIcon={<PlusOutlined />}
                                    disabled={sessions.length === 0}
                                    onClick={() => openNewSession(maxPart + 1)}
                                >
                                    Add another part
                                </Button>
                            </Box>
                            {multiPart && (
                                <Typography variant="caption" color="text.secondary">
                                    Participants will register for the whole class and pick one session from each part.
                                </Typography>
                            )}
                        </Stack>

                        <Stack direction="row" justifyContent="space-between" alignItems="center">
                            {event.id ? (
                                <Button color="error" onClick={() => setConfirmDelete({ type: 'event' })}>
                                    Delete event
                                </Button>
                            ) : (
                                <span />
                            )}
                            <Stack direction="row" spacing={1}>
                                <Button onClick={() => navigate('/admin/event-management')}>Cancel</Button>
                                <Button variant="contained" onClick={handleSubmit(onSaveEvent)}>Save event</Button>
                            </Stack>
                        </Stack>
                    </Stack>
                </CardContent>
            </Card>

            {registerDialogOpen && (
                <RegisterParticipantDialog
                    eventId={event.id as string}
                    timeZone={timeZone}
                    onClose={() => setRegisterDialogOpen(false)}
                    onRegistered={() => setRegisterDialogOpen(false)}
                />
            )}

            <Dialog
                open={sessionDialogOpen}
                onClose={() => setSessionDialogOpen(false)}
                maxWidth="sm"
                fullWidth
            >
                <DialogTitle>
                    {sessionValues.id ? 'Edit session' : 'New session'}
                    {(multiPart || sessionValues.part > 1) ? ` · Part ${sessionValues.part}` : ''}
                </DialogTitle>
                <DialogContent>
                    <LocalizationProvider dateAdapter={AdapterDayjs}>
                        <Stack spacing={2} sx={{ mt: 1 }}>
                            <Stack direction="row" spacing={2} alignItems="flex-start">
                                <Controller
                                    name="start_at"
                                    control={sessionControl}
                                    rules={{ required: 'Start date/time is required' }}
                                    render={({ field }) => (
                                        <DatePicker
                                            label="Date"
                                            value={field.value
                                                ? dayjs(utcIsoToWallDate(field.value, timeZone))
                                                : null}
                                            onChange={(value) => updateSessionDate(value?.toDate() ?? null)}
                                            slotProps={{
                                                textField: {
                                                    required: true,
                                                    error: Boolean(sessionStartError),
                                                    helperText: sessionStartError
                                                        || (field.value && sessionValues.duration >= 1
                                                            ? `Ends ${dayjs(utcIsoToWallDate(field.value, timeZone)).add(sessionValues.duration, 'minute').format('MMM D, YYYY h:mm A')}`
                                                            : undefined),
                                                    sx: { flex: 1 },
                                                },
                                            }}
                                        />
                                    )}
                                />
                                <TimePicker
                                    label="Time"
                                    ampm
                                    value={sessionValues.start_at
                                        ? dayjs(utcIsoToWallDate(sessionValues.start_at, timeZone))
                                        : null}
                                    onChange={(value) => updateSessionTime(value?.toDate() ?? null)}
                                    slotProps={{
                                        textField: {
                                            required: true,
                                            error: Boolean(sessionStartError),
                                            sx: { flex: 1 },
                                        },
                                    }}
                                />
                            </Stack>
                            <Controller
                                name="instructor_id"
                                control={sessionControl}
                                rules={{
                                    validate: (value, values) =>
                                        values.status !== 'published' || Boolean(value)
                                        || 'Assign an instructor before publishing',
                                }}
                                render={({ field, fieldState }) => (
                                    <Autocomplete
                                        options={instructorOptions}
                                        value={selectedInstructor ?? null}
                                        onChange={(_event, profile) => {
                                            field.onChange((profile?.id as string) ?? null);
                                            setSessionValue('instructor', profile ? toInstructor(profile) : null);
                                        }}
                                        getOptionLabel={(profile) => profilesService.profileLabel(profile)}
                                        isOptionEqualToValue={(a, b) => a.id === b.id}
                                        filterOptions={(options, state) => {
                                            const query = state.inputValue.trim().toLowerCase();
                                            if (!query) return options;
                                            return options.filter((profile) => {
                                                const haystack = [
                                                    profile.name,
                                                    profile.email,
                                                    profile.first_name,
                                                    profile.last_name,
                                                    profilesService.profileLabel(profile),
                                                ].filter(Boolean).join(' ').toLowerCase();
                                                return haystack.includes(query);
                                            });
                                        }}
                                        renderOption={(props, profile) => (
                                            <li {...props} key={profile.id as string}>
                                                <Stack>
                                                    <Typography variant="body2">{profilesService.profileLabel(profile)}</Typography>
                                                    {profile.email && profilesService.profileLabel(profile) !== profile.email && (
                                                        <Typography variant="caption" color="text.secondary">
                                                            {profile.email}
                                                        </Typography>
                                                    )}
                                                </Stack>
                                            </li>
                                        )}
                                        renderInput={(params) => (
                                            <TextField
                                                {...params}
                                                label="Instructor"
                                                required={sessionValues.status === 'published'}
                                                error={Boolean(fieldState.error)}
                                                helperText={fieldState.error?.message ?? 'Required to publish'}
                                                slotProps={{ inputLabel: { shrink: Boolean(selectedInstructor) || Boolean(params.inputProps?.value) } }}
                                            />
                                        )}
                                    />
                                )}
                            />
                            <Stack direction="row" spacing={2} alignItems="flex-start">
                                <Controller
                                    name="duration"
                                    control={sessionControl}
                                    rules={{
                                        required: 'Duration must be at least 1 minute',
                                        validate: (value) => {
                                            if (value < MIN_DURATION_MINUTES) {
                                                return 'Duration must be at least 1 minute';
                                            }
                                            if (value > MAX_DURATION_MINUTES) {
                                                return 'Duration cannot exceed 24 hours (1440 minutes)';
                                            }
                                            return true;
                                        },
                                    }}
                                    render={({ field, fieldState }) => (
                                        <NumberField
                                            label="Duration (minutes)"
                                            value={field.value}
                                            onChange={(minutes) => {
                                                field.onChange(minutes);
                                                if (
                                                    minutes < MIN_DURATION_MINUTES
                                                    || minutes > MAX_DURATION_MINUTES
                                                    || !getSessionValues('start_at')
                                                ) return;
                                                const startWall = utcIsoToWallDate(getSessionValues('start_at'), timeZone);
                                                setSessionValue(
                                                    'end_at',
                                                    wallDateToUtcIso(new Date(startWall.getTime() + minutes * 60000), timeZone),
                                                );
                                            }}
                                            min={MIN_DURATION_MINUTES}
                                            max={MAX_DURATION_MINUTES}
                                            required
                                            error={Boolean(fieldState.error)}
                                            helperText={fieldState.error?.message || `Event default: ${event.duration} min`}
                                            sx={{ width: 200 }}
                                        />
                                    )}
                                />
                                <Controller
                                    name="status"
                                    control={sessionControl}
                                    render={({ field }) => (
                                        <TextField
                                            select
                                            label="Status"
                                            value={field.value}
                                            onChange={(e) => {
                                                field.onChange(e);
                                                void triggerSession('instructor_id');
                                            }}
                                            sx={{ flex: 1, minWidth: 140 }}
                                        >
                                            <MenuItem value="draft">Draft</MenuItem>
                                            <MenuItem value="published">Published</MenuItem>
                                            <MenuItem value="cancelled">Cancelled</MenuItem>
                                        </TextField>
                                    )}
                                />
                            </Stack>
                            <Stack direction="row" spacing={2} alignItems="center">
                                <Controller
                                    name="max_seats"
                                    control={sessionControl}
                                    rules={{
                                        validate: (value) =>
                                            value == null || value >= 1 || 'Max seats must be at least 1',
                                    }}
                                    render={({ field }) => (
                                        <>
                                            <FormControlLabel
                                                sx={{ flexShrink: 0, mr: 0 }}
                                                control={
                                                    <Checkbox
                                                        checked={field.value != null}
                                                        onChange={(e) => {
                                                            field.onChange(e.target.checked ? Math.max(1, event.max_seats) : null);
                                                        }}
                                                    />
                                                }
                                                label={`Override max seats (default: ${event.max_seats})`}
                                            />
                                            {field.value != null && (
                                                <NumberField
                                                    label="Max seats"
                                                    value={field.value}
                                                    onChange={field.onChange}
                                                    min={1}
                                                    error={Boolean(sessionMaxSeatsError)}
                                                    helperText={sessionMaxSeatsError}
                                                    sx={{ width: 110 }}
                                                />
                                            )}
                                        </>
                                    )}
                                />
                            </Stack>
                        </Stack>
                    </LocalizationProvider>
                </DialogContent>
                <DialogActions sx={{ justifyContent: 'space-between' }}>
                    {sessionValues.id ? (
                        <Button
                            color="error"
                            onClick={() => setConfirmDelete({
                                type: 'session',
                                session: buildNormalizedSession(getSessionValues()) ?? {
                                    ...getSessionValues(),
                                    id: sessionValues.id,
                                } as EventSession,
                            })}
                        >
                            Delete session
                        </Button>
                    ) : (
                        <span />
                    )}
                    <Stack direction="row" spacing={1} alignItems="center">
                        <Button onClick={() => setSessionDialogOpen(false)}>Cancel</Button>
                        <Button variant="contained" onClick={handleSubmitSession(onSaveSession)}>Save session</Button>
                    </Stack>
                </DialogActions>
            </Dialog>

            <ConfirmationDialog
                open={confirmDelete != null}
                title={confirmDelete?.type === 'event' ? 'Delete event' : 'Delete session'}
                message={
                    confirmDelete?.type === 'event'
                        ? `Delete "${event.name}" and all of its sessions? This cannot be undone.`
                        : confirmDelete?.type === 'session'
                            ? `Remove this session starting ${formatSessionDate(confirmDelete.session.start_at, timeZone)}? It will be deleted when you save the event.`
                            : ''
                }
                handleConfirm={handleConfirmDelete}
                handleCancel={() => setConfirmDelete(null)}
            />
        </>
    );
};
