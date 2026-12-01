// The emails send-notifications sends. Each is rendered from what
// claim_notifications returns (see public.notification_payload).

export type Notification = {
    id: string;
    type: "registration_confirmed" | "registration_cancelled" | "session_reminder";
    to: string;
    name: string | null;
    event_name: string | null;
    /** cents, when the registration was paid for */
    amount_paid: number | null;
    manage_token: string | null;
    sessions: { part: number; start_at: string; end_at: string }[];
};

export type Email = { subject: string; text: string; html: string };

// Times are shown in the studio's time zone, like the public site.
const STUDIO_TIME_ZONE = "America/Los_Angeles";

const dateFormat = new Intl.DateTimeFormat("en-US", {
    timeZone: STUDIO_TIME_ZONE,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
});
const timeFormat = new Intl.DateTimeFormat("en-US", {
    timeZone: STUDIO_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
});

function sessionLine(session: Notification["sessions"][number], showPart: boolean): string {
    const start = new Date(session.start_at);
    const end = new Date(session.end_at);
    const when = `${dateFormat.format(start)}, ${timeFormat.format(start)} – ${timeFormat.format(end)}`;
    return showPart ? `Part ${session.part}: ${when}` : when;
}

function dollars(cents: number): string {
    return `$${(cents / 100).toFixed(2)}`;
}

function escapeHtml(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}

/** A paragraph is a string; a list is an array of strings. Links are written out in full. */
type Block = string | string[];

function toText(blocks: Block[]): string {
    return blocks
        .map((block) => (Array.isArray(block) ? block.map((item) => `- ${item}`).join("\n") : block))
        .join("\n\n") + "\n";
}

function toHtml(blocks: Block[]): string {
    const linked = (value: string) =>
        escapeHtml(value).replace(/https?:\/\/\S+/g, (url) => `<a href="${url}">${url}</a>`);
    return blocks
        .map((block) =>
            Array.isArray(block)
                ? `<ul>${block.map((item) => `<li>${linked(item)}</li>`).join("")}</ul>`
                : `<p>${linked(block)}</p>`
        )
        .join("\n");
}

export function render(n: Notification, siteUrl: string): Email {
    const eventName = n.event_name ?? "your class";
    const greeting = n.name ? `Hi ${n.name},` : "Hi,";
    const sessions = n.sessions.map((s) => sessionLine(s, n.sessions.length > 1));
    const manageUrl = n.manage_token
        ? `${siteUrl.replace(/\/+$/, "")}/classes/manage?token=${encodeURIComponent(n.manage_token)}`
        : null;
    const signOff = "Quilting for Community";

    let subject: string;
    let blocks: Block[];
    switch (n.type) {
        case "registration_confirmed":
            subject = `You're registered: ${eventName}`;
            blocks = [
                greeting,
                `We've saved your spot in ${eventName}:`,
                sessions,
                ...(n.amount_paid ? [`Payment received: ${dollars(n.amount_paid)}.`] : []),
                ...(manageUrl
                    ? [`To view${n.amount_paid ? "" : " or cancel"} your registration, use this link: ${manageUrl}`,
                        "Anyone with the link can manage your registration, so keep it private."]
                    : []),
                signOff,
            ];
            break;
        case "registration_cancelled":
            subject = `Registration cancelled: ${eventName}`;
            blocks = [
                greeting,
                `Your registration for ${eventName} has been cancelled:`,
                sessions,
                "If you didn't mean to cancel, you're welcome to register again while seats are available.",
                signOff,
            ];
            break;
        case "session_reminder":
            subject = `Reminder: ${eventName} is coming up`;
            blocks = [
                greeting,
                `This is a reminder that ${eventName} is coming up:`,
                sessions,
                ...(manageUrl ? [`Your registration: ${manageUrl}`] : []),
                "See you soon!",
                signOff,
            ];
            break;
    }

    return { subject, text: toText(blocks), html: toHtml(blocks) };
}
