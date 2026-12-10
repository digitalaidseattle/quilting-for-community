/**
 * WaiverCard.tsx
 *
 * Look up a member and update whether they have accepted the waiver.
 *
 * @copyright 2026 Digital Aid Seattle
 */
import { useEffect, useRef, useState } from "react";

import { useNotifications } from "@digitalaidseattle/core";
import { useDebounce } from "@digitalaidseattle/mui";
import {
    Autocomplete,
    Button,
    Card,
    CardActions,
    CardContent,
    CardHeader,
    CircularProgress,
    FormControlLabel,
    Stack,
    Switch,
    TextField,
    Typography
} from "@mui/material";

import { Profile } from "../services/members/ProfilesDao";
import { ProfilesService } from "../services/members/ProfilesService";

const MIN_QUERY_LENGTH = 2;

type WaiverCardProps = {
    title?: string;
    onUpdated?: (profile: Profile) => void;
};

export const WaiverCard = ({ title = "Member Waiver", onUpdated }: WaiverCardProps) => {
    const service = ProfilesService.getInstance();
    const notifications = useNotifications();
    // useNotifications returns a new object each render; keep a ref so the search effect doesn't re-run
    const notificationsRef = useRef(notifications);
    useEffect(() => { notificationsRef.current = notifications; });

    const [inputValue, setInputValue] = useState("");
    const debouncedInput = useDebounce(inputValue, 300);
    const [results, setResults] = useState<{ query: string; profiles: Profile[] }>({ query: "", profiles: [] });

    const [selected, setSelected] = useState<Profile | null>(null);
    const [waiverAccepted, setWaiverAccepted] = useState(false);
    const [saving, setSaving] = useState(false);

    const query = (debouncedInput ?? "").trim();
    const canSearch = query.length >= MIN_QUERY_LENGTH;
    const searching = canSearch && results.query !== query;
    const options = canSearch ? results.profiles : [];

    // Search members by name or email as the user types
    useEffect(() => {
        if (!canSearch) {
            return;
        }

        let active = true;
        const pattern = `%${query}%`;
        Promise.all([
            service.searchBy("name", pattern),
            service.searchBy("email", pattern)
        ])
            .then(([byName, byEmail]) => {
                if (!active) return;
                const merged = new Map<string, Profile>();
                [...byName, ...byEmail].forEach(p => merged.set(String(p.id), p));
                setResults({
                    query,
                    profiles: [...merged.values()]
                        .sort((a, b) => service.profileLabel(a).localeCompare(service.profileLabel(b)))
                });
            })
            .catch(err => {
                console.error(err);
                if (!active) return;
                setResults({ query, profiles: [] });
                notificationsRef.current.error("Unable to search members.");
            });

        return () => { active = false; };
    }, [service, query, canSearch]);

    const selectMember = (profile: Profile | null) => {
        setSelected(profile);
        setWaiverAccepted(profile?.waiver_accepted ?? false);
    };

    const isDirty = selected !== null && waiverAccepted !== selected.waiver_accepted;

    const handleSave = () => {
        if (!selected || !selected.id) {
            return;
        }
        setSaving(true);
        service.update(selected.id, { waiver_accepted: waiverAccepted })
            .then(updated => {
                selectMember(updated);
                setResults(prev => ({ ...prev, profiles: prev.profiles.map(p => p.id === updated.id ? updated : p) }));
                notifications.success(`Waiver for ${service.profileLabel(updated)} has been updated.`);
                onUpdated?.(updated);
            })
            .catch(err => {
                console.error(err);
                notifications.error(`Problems updating waiver for ${service.profileLabel(selected)}.`);
            })
            .finally(() => setSaving(false));
    };

    return (
        <Card>
            <CardHeader title={title}
                subheader="Update member waiver status" />
            <CardContent>
                <Stack spacing={2}>
                    <Autocomplete
                        options={options}
                        value={selected}
                        onChange={(_event, profile) => selectMember(profile)}
                        inputValue={inputValue}
                        onInputChange={(_event, value) => setInputValue(value)}
                        getOptionLabel={(profile) => service.profileLabel(profile)}
                        isOptionEqualToValue={(a, b) => a.id === b.id}
                        filterOptions={(x) => x} // filtering is done server-side
                        loading={searching}
                        noOptionsText={inputValue.trim().length < MIN_QUERY_LENGTH
                            ? `Type at least ${MIN_QUERY_LENGTH} characters`
                            : "No members found"}
                        renderOption={(props, profile) => (
                            <li {...props} key={profile.id as string}>
                                <Stack>
                                    <Typography variant="body2">{service.profileLabel(profile)}</Typography>
                                    {profile.email && service.profileLabel(profile) !== profile.email && (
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
                                label="Find member"
                                placeholder="Search by name or email"
                                slotProps={{
                                    input: {
                                        ...params.InputProps,
                                        endAdornment: (
                                            <>
                                                {searching && <CircularProgress color="inherit" size={18} />}
                                                {params.InputProps.endAdornment}
                                            </>
                                        )
                                    }
                                }}
                            />
                        )}
                    />

                    {selected && (
                        <Stack spacing={1}>
                            <Typography variant="body2" color="text.secondary">
                                {selected.email}{selected.phone ? ` · ${selected.phone}` : ""}
                            </Typography>
                            <FormControlLabel
                                control={
                                    <Switch
                                        checked={waiverAccepted}
                                        onChange={(e) => setWaiverAccepted(e.target.checked)}
                                        disabled={saving}
                                    />
                                }
                                label="Waiver accepted"
                            />
                        </Stack>
                    )}
                </Stack>
            </CardContent>
            <CardActions sx={{ justifyContent: "flex-end" }}>
                <Button
                    disabled={!isDirty || saving}
                    onClick={() => setWaiverAccepted(selected?.waiver_accepted ?? false)}
                >
                    Reset
                </Button>
                <Button
                    variant="contained"
                    disabled={!isDirty || saving}
                    onClick={handleSave}
                >
                    {saving ? "Saving…" : "Save"}
                </Button>
            </CardActions>
        </Card>
    );
};

export default WaiverCard;
