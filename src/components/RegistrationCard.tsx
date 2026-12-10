/**
 * RegistrationCard.tsx
 *
 * One registered member: name, payment status and waiver status.
 *
 * @copyright 2026 Digital Aid Seattle
 */
import { Card, CardContent, Chip, ChipProps, Stack, Typography } from "@mui/material";
import dayjs from "dayjs";

import { EventRegistration, PaymentStatus } from "../services/events/types";
import { ProfilesService } from "../services/members/ProfilesService";

const PAYMENT_CHIPS: Record<PaymentStatus, { label: string; color: ChipProps["color"] }> = {
    paid: { label: "Paid", color: "success" },
    unpaid: { label: "Unpaid", color: "warning" },
    waived: { label: "Fee waived", color: "info" }
};

type RegistrationCardProps = {
    registration: EventRegistration;
};

export const RegistrationCard = ({ registration }: RegistrationCardProps) => {
    const { profile } = registration;
    const name = profile ? ProfilesService.getInstance().profileLabel(profile) : "Unknown member";

    const payment = registration.payment_status ? PAYMENT_CHIPS[registration.payment_status] : null;

    // Registering requires accepting the waiver, so either source counts.
    const waiverAccepted = Boolean(registration.waiver_accepted_at) || Boolean(profile?.waiver_accepted);
    const waiverLabel = registration.waiver_accepted_at
        ? `Waiver signed ${dayjs(registration.waiver_accepted_at).format("MMM D, YYYY")}`
        : waiverAccepted ? "Waiver on file" : "Waiver missing";

    return (
        <Card variant="outlined">
            <CardContent>
                <Stack spacing={1}>
                    <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                        <Typography variant="subtitle1" sx={{ flexGrow: 1 }}>{name}</Typography>
                        {registration.registration_type === "volunteer" && (
                            <Chip size="small" label="Volunteer" variant="outlined" />
                        )}
                    </Stack>
                    {profile?.email && name !== profile.email && (
                        <Typography variant="body2" color="text.secondary">{profile.email}</Typography>
                    )}
                    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
                        <Chip
                            size="small"
                            label={payment?.label ?? "Payment not recorded"}
                            color={payment?.color ?? "default"}
                            variant={payment ? "filled" : "outlined"}
                        />
                        <Chip
                            size="small"
                            label={waiverLabel}
                            color={waiverAccepted ? "success" : "error"}
                        />
                    </Stack>
                </Stack>
            </CardContent>
        </Card>
    );
};

export default RegistrationCard;
