/**
 * EventCheckinPage.tsx
 *
 * Check attendees into an event session.
 *
 * @copyright 2026 Digital Aid Seattle
 */
import { HomeOutlined } from "@ant-design/icons";
import { Breadcrumbs, IconButton, Stack, Typography } from "@mui/material";
import { useState } from "react";
import { NavLink } from "react-router-dom";

import EventLookupCard from "../components/EventLookupCard";
import RegistrationListCard from "../components/RegistrationListCard";
import { EventSession } from "../services/events/types";

import { Labels } from "../constants/Labels";
export const EventCheckinPage = () => {
    const [session, setSession] = useState<EventSession | null>(null);

    return (<>
        <Breadcrumbs aria-label="breadcrumb" sx={{ mb: 2 }}>
            <NavLink aria-label={Labels.HOME} role="button" title={Labels.HOME} to="/" >
                <IconButton size="medium">
                    <HomeOutlined />
                </IconButton>
            </NavLink>
            <NavLink to="/admin/event-management">
                {Labels.EVENTS}
            </NavLink>
            <Typography color="text.primary">{Labels.EVENT_CHECKIN}</Typography>
        </Breadcrumbs>
        <Stack spacing={2}>
            <EventLookupCard onSelect={(_event, selected) => setSession(selected)} />
            <RegistrationListCard session={session} />
        </Stack>
    </>
    );
};

export default EventCheckinPage;
