# Short-term real-time attention

Residents enter a requirement and select a camera. The planner generates a bounded plan:
duration, review interval, montage frame count, visual criteria, an uncertainty label,
finite result labels, confirmation/cooldown settings, ordered steps, and localReminder.
Advanced Settings can edit every plan field and the initiating resident. Editing the
requirement regenerates the plan; editing Advanced Settings validates a revision before
saving. Speaker identity is copied from confirmed conversation metadata, never invented.

The recurring request contains the compact criteria and a chronological image montage.
It has no portrait references, family records, conversation history, tools, audio or
full video-analysis schema. Output is limited to one configured label and 32 tokens.
A single request per task runs at a time; slow requests do not build a catch-up queue.
Missing or stale frames and malformed replies never become a normal result.

Shared decisions live in core/mesh-rules.js. Windows/macOS use desktop/src/attention.mjs;
Android uses AttentionChecks.kt with the same rules through Rhino. iPhone samples its
foreground camera and forwards authenticated attention frames to a desktop or Android analysis
host, independently of normal motion-gated/harness analysis. Existing active legacy
attention records are planned lazily. Ordinary motion gating keeps its previous behavior.

Steps are restricted to record, review, notify and stop. Review runs a read-only task;
only an exact confirmation allows subsequent steps. State changes invalidate pending
notices. Each notice includes the actual triggering screenshot and judgment. Notification
routing is shared by the desktop and Android coordinators:

1. Notify every other online terminal actively viewing this camera, visually and by voice.
   Viewing requires recent frames, a visible viewport and a renewable 12-second session.
2. With no viewers, locate the confirmed initiating resident and speak in their room.
3. If that resident cannot be located, push the screenshot and result to all other online
   notification-capable terminals, without broadcasting voice into unidentified rooms.
4. Independently add the monitoring terminal only when localReminder is true. For an
   external camera, its owning terminal is the monitoring terminal.

Receivers deduplicate per delivery, show an overlay or popup, and retain an unread inbox
so notifications received while the UI is hidden can be shown when it becomes visible.
An unavailable terminal cannot display a notification until it reconnects.

The monitoring terminal displays task details, active elapsed/remaining time, recent
verdict, latency, and provider-reported input/output/total token counters. Counts include
planning, quick checks and tagged follow-up model requests when usage is returned.
They are not estimates and do not include charges whose provider supplied no usage.

Backgrounding pauses the terminal's attention tasks and invalidates their revisions.
An in-flight cloud request may finish and incur usage, but its verdict and steps are
discarded. Remaining active duration and usage totals survive a pause. Foregrounding
never resumes automatically: the screen asks Resume or End. Android Activity lifecycle,
iPhone suspension, and shared UI visibility/page lifecycle all enforce this behavior.

Relevant operations: attention, attention.configure, attention.stop, attention.lifecycle,
attention.foreground, attention.focus, monitor.view, attention.deliver, attention.inbox,
attention.ack. Delivery is an authenticated mesh command; UI foreground/viewer reports
are local-terminal operations.
