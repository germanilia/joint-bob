const CACHE_NAME = "joint-bob-v691";
const APP_SHELL = ["/", "/index.html", "/styles.css", "/focus.css", "/settings-page.css", "/workspace.css", "/phone.css", "/paper.css", "/native.css", "/fonts/dm-sans.woff2", "/fonts/young-serif.woff2", "/app/focus-ui.js", "/app/recent-projects.js", "/app/focus-secrets.js", "/app/focus-creation-gestures.js", "/app/focus-project-controls.js", "/boot.js", "/client-logs.js", "/app.js", "/browser.html", "/browser.css", "/app/browser.js", "/app/browser-viewer.js", "/app/browser-login.js", "/app/browser-login-card.js", "/app/browser-panel.js", "/app/browser-profile-access.js", "/app/browser-profiles-settings.js", "/app/api.js", "/app/usage-dashboard.js", "/app/usage-request.js", "/app/usage-format.js", "/app/usage-charts.js", "/app/usage-periods.js", "/app/usage-compare.js", "/app/usage-insights.js", "/app/usage-feature-reports.js", "/app/usage-insight-data.js", "/app/usage-skill-detail.js", "/app/usage-skill-suggestions-view.js", "/app/usage-changes.js", "/app/usage-changes-data.js", "/app/usage-progress.js", "/app/by-the-way.js", "/app/conversation-chat.js", "/app/attachments.js", "/app/auth.js", "/app/auto-respond.js", "/app/transcript-conflict.js", "/app/mfa.js", "/app/background-tasks.js", "/app/chat-controls.js", "/app/chat-time.js", "/app/classification.js", "/app/label-icons.js", "/app/automation-groups.js", "/app/automation-tags.js", "/app/automation-tag-picker.js", "/app/automation-editor.js", "/app/automation-flow.js", "/app/automation-trigger.js", "/app/automation-run.js", "/app/automation-context.js", "/app/automation-files.js", "/app/automation-skills.js", "/app/automation-memory.js", "/app/automation-ui.js", "/automation-editor.css", "/automation-trigger.css", "/automation-run.css", "/automation-context.css", "/app/dashboards.js", "/app/dashboard-github.js", "/app/dashboard-picker.js", "/app/dashboard-creator.js", "/dashboards.css", "/app/chat-shortcuts.js", "/app/chat-transcript.js", "/app/activity-panel.js", "/app/summary-model-settings.js", "/app/cluster-panel.js", "/app/cluster-overview.js", "/app/cluster-sharing.js", "/app/cluster-budget.js", "/app/budget-dialog.js", "/app/cluster-canvas.js", "/app/cluster-twins.js", "/app/machine-link.js", "/app/twin-skill-sync.js", "/app/cluster-filters.js", "/app/relay-ui.js", "/app/relay-serving.js", "/app/relay-memberships.js", "/app/qr.js", "/app/fuzzy.js", "/app/multi-select.js", "/app/composer-dialogs.js", "/app/composer.js", "/app/saved-commands.js", "/app/command-sharing.js", "/app/elements.js", "/app/icons.js", "/app/layout.js", "/app/list-shortcuts.js", "/app/list-scroll.js", "/app/model-allocation.js", "/app/worktree-indicator.js", "/app/list-pager.js", "/app/new-session.js", "/app/ntfy.js", "/app/ntfy-manage.js", "/app/optimistic-sessions.js", "/app/ownership.js", "/app/project-files.js", "/app/project-explorer.js", "/app/git-review.js", "/app/project-git.js", "/app/project-git-url.js", "/app/project-issues.js", "/app/git-diff-view.js", "/app/git-story.js", "/app/git-story-diagram.js", "/app/git-story-dom.js", "/app/git-story-video.js", "/app/activity-overview.js", "/app/voice-choice.js", "/app/git-story-podcast.js", "/app/git-story-sketch.js", "/app/git-story-rooms.js", "/app/git-story-board.js", "/app/sketch/ink.js", "/app/sketch/camera.js", "/app/sketch/people.js", "/app/sketch/things.js", "/app/git-story-slides.js", "/app/story-settings.js", "/app/voice-settings.js", "/app/composer-voice.js", "/app/git-story-notes.js", "/app/git-story-export.js", "/git-story-video.css", "/git-story-podcast.css", "/app/git-reviewer-options.js", "/app/git-hosting.js", "/app/project-forms.js", "/app/project-list.js", "/app/project-filter.js", "/app/project-selection.js", "/app/quick-notes.js", "/app/focus-input.js", "/app/key-capture.js", "/app/recents.js", "/app/conversation-switcher.js", "/app/conversation-sharing.js", "/app/context-reference-draft.js", "/app/context-references.js", "/app/running.js", "/app/shortcut-settings.js", "/app/shortcut-hints.js", "/app/quick-tooltips.js", "/app/spotlight.js", "/app/reviews.js", "/app/resources.js", "/app/managed-mcp.js", "/app/routing-configs.js", "/app/guardian-settings.js", "/app/aidlc-settings.js", "/app/guardian-review.js", "/app/row-menu.js", "/app/searchable-select.js", "/app/choice-popover.js", "/app/select-search.js", "/learning.css", "/app/learning.js", "/app/organize-rules.js", "/app/settings-page.js", "/app/settings-autosave.js", "/app/workspace.js", "/app/board-snapshot.js", "/app/action-feedback.js", "/app/phone-ui.js", "/app/review-check-note.js", "/app/home.js", "/app/home-sections.js", "/app/bob-master-navigation.js", "/app/bob-master-settings.js", "/app/inbox-master.js", "/app/inbox-master-flow.js", "/app/bob-page.js", "/app/bob-settings-ui.js", "/app/bob-subject.js", "/app/bob-hands.js", "/app/bob-voice.js", "/app/current-screen.js", "/app/control-panel.js", "/app/alerts-bar.js", "/app/recents-bar.js", "/home.css", "/bob-page.css", "/workspace-cards.css", "/phone-inbox.css", "/app/conversation-details.js", "/app/details-git.js", "/app/details-story.js", "/app/secrets.js", "/app/ssh-session-import.js", "/app/session-identity.js", "/app/session-list.js", "/app/session-transfer.js", "/app/conversation-feedback.js", "/app/session-rows.js", "/app/settings.js", "/app/system-ai-settings.js", "/app/settings-search.js", "/app/shell.js", "/app/socket.js", "/app/open-timing.js", "/app/transcript-diagnostics.js", "/app/error-reporting.js", "/app/error-publication.js", "/app/error-publication-settings.js", "/app/dialog-layout.js", "/app/error-reporting-settings.js", "/app/state.js", "/app/terminal.js", "/app/updates.js", "/app/automatic-update.js", "/app/workspaces.js", "/app/workspace-cleanup-settings.js", "/app/workspace-sharing.js", "/app/worktrees.js", "/keymap.js", "/control-center.css", "/app/control-center.js", "/app/control-chat.js", "/app/control-views.js", "/app/control-cards.js", "/app/control-snooze.js", "/app/control-lease.js", "/app/story-voice-preparation.js", "/app/motion.js", "/app/control-marks.js", "/app/control-system.js", "/app/inbox-search.js", "/app/inbox-filters.js", "/app/mine-filter.js", "/app/takeback-notice.js", "/app/inbox-folders.js", "/app/inbox-modes.js", "/app/inbox-system.js", "/app/inbox-reply.js", "/app/card-reply.js", "/app/bob-float.js", "/app/control-vanish.js", "/app/control-automations.js", "/app/control-dashboards.js", "/app/control-my-dashboards.js", "/app/control-assistant-setup.js", "/app/control-cluster-assistants.js", "/app/control-memory.js", "/app/control-triggers.js", "/app/control-assistants.js", "/app/control-assistants-chat.js", "/app/control-moves.js", "/app/control-phone.js", "/app/control-telegram.js", "/app/control-team.js", "/app/control-team-modals.js", "/app/control-team-telegram.js", "/app/control-team-report-link.js", "/app/control-team-agents.js", "/app/control-team-subteams.js", "/app/control-team-work.js", "/app/control-team-storage.js", "/app/team-phone-bar.js", "/app/team-voice.js", "/app/team-mentions.js", "/app/team-files.js", "/app/teams-view.js", "/control-team.css", "/control-automations.css", "/control-dashboards.css", "/control-memory.css", "/control-triggers.css", "/control-assistants.css", "/control-moves.css", "/control-phone.css", "/control-telegram.css", "/app/shortcuts.js", "/harness-metadata.js", "/composer-commands.js", "/markdown.js", "/file-view.js", "/vendor/codemirror/lib/codemirror.css", "/vendor/codemirror/addon/dialog/dialog.css", "/vendor/codemirror/lib/codemirror.js", "/vendor/codemirror/addon/dialog/dialog.js", "/vendor/codemirror/addon/search/searchcursor.js", "/vendor/codemirror/keymap/vim.js", "/vendor/codemirror/addon/mode/loadmode.js", "/vendor/codemirror/addon/mode/overlay.js", "/vendor/codemirror/addon/mode/multiplex.js", "/vendor/codemirror/addon/mode/simple.js", "/vendor/codemirror/mode/meta.js", "/vendor/codemirror/mode/xml/xml.js", "/vendor/codemirror/mode/markdown/markdown.js", "/vendor/codemirror/mode/gfm/gfm.js", "/vendor/xterm/xterm.js", "/vendor/xterm/xterm.css", "/vendor/xterm/addon-fit.js", "/manifest.webmanifest", "/assistant.html", "/assistant.js", "/assistant/assistant.css", "/assistant/api.js", "/assistant/dom.js", "/assistant/context.js", "/assistant/chat.js", "/assistant/settings.js", "/assistant/saved.js", "/assistant/resources.js", "/assistant/actions.js", "/assistant/activity.js", "/assistant/people.js", "/assistant/groups.js", "/assistant/threads.js", "/assistant/theme.js", "/icon.svg", "/icon-mark.svg", "/icon-192.png", "/icon-512.png", "/typesafe-ai-logo.png", "/app/node-admin.js", "/app/roaming.js", "/app/file-sync-settings.js", "/app/provider-profiles.js", "/app/antigravity-login.js", "/app/codex-login.js", "/app/pi-profile-providers.js", "/app/provider-profile-picker.js", "/app/appearance.js", "/app/long-scroll.js", "/app/needs-detail.js", "/app/cluster-policy.js", "/app/error-report.js", "/app/release-version.js", "/app/nav-destinations.js", "/app/paced.js", "/app/running-signature.js", "/app/delivery-alerts.js", "/app/model-order.js", "/app/aidlc-flow.js", "/app/aidlc-framework.js", "/app/aidlc-import.js", "/app/aidlc-intake.js", "/app/aidlc-version-notice.js", "/app/aidlc-progress.js", "/app/aidlc-stage-picker.js", "/app/aidlc-assessment.js", "/app/aidlc-listen.js", "/app/aidlc-plan.js", "/app/aidlc-reader.js", "/app/aidlc-sources.js", "/app/aidlc-workspace.js", "/app/aidlc.js", "/aidlc.css", "/aws-cost-charts.css", "/aws-costs.css", "/app/aws-cost-charts.js", "/app/aws-costs-access.js", "/app/aws-costs-accounts.js", "/app/aws-costs-activity.js", "/app/aws-costs-advice.js", "/app/aws-costs-alerts.js", "/app/aws-costs-anomalies.js", "/app/aws-costs-bob.js", "/app/aws-costs-breakdown.js", "/app/aws-costs-chart.js", "/app/aws-costs-events.js", "/app/aws-costs-fields.js", "/app/aws-costs-format.js", "/app/aws-costs-kill.js", "/app/aws-costs-open.js", "/app/aws-costs-projects.js", "/app/aws-costs-quiet.js", "/app/aws-costs-monitors.js", "/app/aws-costs-monitor-fields.js", "/app/aws-costs-move.js", "/app/aws-costs-overview.js", "/app/aws-costs-panels.js", "/app/aws-costs-reports.js", "/app/aws-costs-settings.js", "/app/aws-costs-tune.js", "/app/aws-costs.js"];


self.addEventListener("install", (event) => {
  // "reload" skips the browser's HTTP cache, so a new cache never stores an older file. Each file is
  // cached on its own: one refused or timed-out request (a busy relay gateway, a slow link) must not
  // fail the install and leave the previous worker, with its older cache, in charge.
  // Only the app page itself is required: without it the network is down, and the old worker stays.
  event.waitUntil(caches.open(CACHE_NAME).then(async (cache) => {
    const results = await Promise.allSettled(APP_SHELL.map((url) => cache.add(new Request(url, { cache: "reload" }))));
    const page = results[APP_SHELL.indexOf("/")];
    if (page?.status === "rejected") throw page.reason;
  }));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const staleKeys = keys.filter((key) => key.startsWith("joint-bob-") && key !== CACHE_NAME);
    await Promise.all(staleKeys.map((key) => caches.delete(key)));
    await self.clients.claim();
    if (!staleKeys.length) return;
    const clients = await self.clients.matchAll({ type: "window" });
    await Promise.all(clients.map((client) => client.navigate(client.url)));
  })());
});

self.addEventListener("push", (event) => {
  const payload = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification(payload.title || "Conversation finished", {
    body: payload.body || "Tap to open the conversation.",
    tag: payload.url || "/",
    renotify: true,
    // A phone with the app closed only announces a conversation through the notification itself, so
    // it must ring and buzz rather than arrive silently.
    silent: false,
    vibrate: [200, 100, 200],
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    data: { url: payload.url || "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((openClients) => {
    const client = openClients.find((candidate) => candidate.url === targetUrl) || openClients[0];
    if (!client) return self.clients.openWindow(targetUrl);
    return client.navigate(targetUrl).then(() => client.focus());
  }));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method === "POST" && url.pathname === "/assistant-share") {
    event.respondWith((async () => {
      try {
        const data = await request.formData();
        const images = data.getAll("images").filter(file => file instanceof File && file.size);
        if (images.length > 4 || images.reduce((total, file) => total + file.size, 0) > 20 * 1024 * 1024) throw new Error("Too many screenshots (limit: four, 20 MiB)");
        const database = await new Promise((resolve, reject) => {
          const open = indexedDB.open("joint-bob-assistant-shares", 1);
          open.onupgradeneeded = () => open.result.createObjectStore("pending");
          open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
        });
        const id = crypto.randomUUID();
        await new Promise((resolve, reject) => {
          const transaction = database.transaction("pending", "readwrite");
          transaction.objectStore("pending").put({ title: String(data.get("title") || ""), text: String(data.get("text") || ""), url: String(data.get("url") || ""), images, createdAt: Date.now() }, id);
          transaction.oncomplete = resolve; transaction.onerror = () => reject(transaction.error);
        });
        database.close();
        return Response.redirect(`/assistant.html?share=${encodeURIComponent(id)}`, 303);
      } catch (error) { return new Response(`Could not receive share: ${error.message}`, { status: 400, headers: { "Content-Type": "text/plain" } }); }
    })());
    return;
  }
  if (request.method !== "GET" || url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws")) return;
  // Offline answers come only from this release's cache. Another release's stylesheet under this
  // release's scripts draws a broken page, and the app page is no answer to a script or stylesheet.
  event.respondWith(fetch(request).catch(async () => {
    const cache = await caches.open(CACHE_NAME);
    // The app page names its files with a fingerprint (?v=…); this release's cache holds them without one.
    return (await cache.match(request)) || (await cache.match(request, { ignoreSearch: true })) || (request.mode === "navigate" && await cache.match("/")) || Response.error();
  }));
});
