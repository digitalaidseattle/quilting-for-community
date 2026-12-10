/**
 * RegistrationListCard.tsx
 *
 * Confirmed registrations for an event session, one card per member.
 *
 * @copyright 2026 Digital Aid Seattle
 */
import { useEffect, useRef, useState } from "react";

import { useNotifications } from "@digitalaidseattle/core";
import { Box, Card, CardContent, CardHeader, CircularProgress, Grid, Typography } from "@mui/material";

import { EventRegistrationsService } from "../services/events/EventRegistrationsService";
import { EventRegistration, EventSession } from "../services/events/types";
import { ProfilesService } from "../services/members/ProfilesService";
import RegistrationCard from "./RegistrationCard";

type RegistrationListCardProps = {
    title?: string;
    session: EventSession | null;
};

export const RegistrationListCard = ({ title = "Registrations", session }: RegistrationListCardProps) => {
    const service = EventRegistrationsService.getInstance();
    const notifications = useNotifications();
    // useNotifications returns a new object each render; keep a ref so the fetch effect doesn't re-run
    const notificationsRef = useRef(notifications);
    useEffect(() => { notificationsRef.current = notifications; });

    const sessionId = session?.id ? String(session.id) : null;
    const [loaded, setLoaded] = useState<{ sessionId: string | null; registrations: EventRegistration[] }>({
        sessionId: null,
        registrations: []
    });

    const loading = sessionId !== null && loaded.sessionId !== sessionId;
    const registrations = sessionId !== null && loaded.sessionId === sessionId ? loaded.registrations : [];

    useEffect(() => {
        if (!sessionId) {
            return;
        }

        let active = true;
        const profiles = ProfilesService.getInstance();
        service.getConfirmedBySessionId(sessionId)
            .then(rows => {
                if (!active) return;
                const sorted = [...rows].sort((a, b) =>
                    (a.profile ? profiles.profileLabel(a.profile) : "")
                        .localeCompare(b.profile ? profiles.profileLabel(b.profile) : ""));
                setLoaded({ sessionId, registrations: sorted });
            })
            .catch(err => {
                console.error(err);
                if (!active) return;
                setLoaded({ sessionId, registrations: [] });
                notificationsRef.current.error("Unable to load registrations.");
            });

        return () => { active = false; };
    }, [service, sessionId]);

    const subheader = !session
        ? "Select an event session to see who is registered"
        : loading ? "Loading…" : `${registrations.length} registered`;

    return (
        <Card>
            <CardHeader title={title} subheader={subheader} />
            <CardContent>
                {loading && (
                    <Box sx={{ display: "flex", justifyContent: "center", py: 2 }}>
                        <CircularProgress size={24} />
                    </Box>
                )}
                {session && !loading && registrations.length === 0 && (
                    <Typography variant="body2" color="text.secondary">
                        No one is registered for this session.
                    </Typography>
                )}
                {!loading && registrations.length > 0 && (
                    <Grid container spacing={2}>
                        {registrations.map(registration => (
                            <Grid key={registration.id as string} size={{ xs: 12, sm: 6, md: 4 }}>
                                <RegistrationCard registration={registration} />
                            </Grid>
                        ))}
                    </Grid>
                )}
            </CardContent>
        </Card>
    );
};

export default RegistrationListCard;
