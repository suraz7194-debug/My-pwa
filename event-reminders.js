/* =====================================================
   EVENT REMINDERS (client-only, offline-first)

   Surfaces in-app bottom-sheet reminders for Events & Notices
   whose date is today or tomorrow (device-local calendar days).
   No push, no permission prompts, no server.

   Depends on globals from script.js after load:
     events, today, showSection, selectEventsView, renderEvents,
     currentUserId, escapeHTML (optional)
   ===================================================== */
(function () {
    "use strict";

    const ACK_PREFIX = "rftEventRemindersAck:";
    const HIGHLIGHT_MS = 2600;
    let ranThisSession = false;
    let queue = [];
    let sheetEl = null;
    let backdropEl = null;
    let activeId = null;

    function esc(value) {
        if (typeof escapeHTML === "function") return escapeHTML(value);
        return String(value == null ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function localToday() {
        if (typeof today === "function") return today();
        const d = new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, "0");
        const day = String(d.getDate()).padStart(2, "0");
        return y + "-" + m + "-" + day;
    }

    function localTomorrow() {
        const d = new Date();
        d.setHours(12, 0, 0, 0);
        d.setDate(d.getDate() + 1);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, "0");
        const day = String(d.getDate()).padStart(2, "0");
        return y + "-" + m + "-" + day;
    }

    function ackKey() {
        const uid =
            (typeof currentUserId !== "undefined" && currentUserId) ||
            (typeof localStorage !== "undefined" && localStorage.getItem("rftUserId")) ||
            "device";
        return ACK_PREFIX + String(uid);
    }

    function loadAcked() {
        try {
            const raw = localStorage.getItem(ackKey());
            if (!raw) return new Set();
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) return new Set();
            return new Set(arr.map(String));
        } catch (e) {
            return new Set();
        }
    }

    function saveAcked(set) {
        try {
            localStorage.setItem(ackKey(), JSON.stringify(Array.from(set)));
        } catch (e) {
            /* quota / private mode – best effort */
        }
    }

    function formatDateLabel(dateStr) {
        if (typeof formatEventDate === "function") return formatEventDate(dateStr);
        if (!dateStr) return "";
        try {
            return new Date(dateStr + "T00:00:00").toLocaleDateString(undefined, {
                year: "numeric",
                month: "short",
                day: "numeric"
            });
        } catch (e) {
            return dateStr;
        }
    }

    function whenLabel(dateStr) {
        const t = localToday();
        if (dateStr === t) return "Today";
        if (dateStr === localTomorrow()) return "Tomorrow";
        return formatDateLabel(dateStr);
    }

    function eligibleEvents() {
        const list = Array.isArray(events) ? events : [];
        const t = localToday();
        const tm = localTomorrow();
        const acked = loadAcked();
        return list
            .filter(ev => {
                if (!ev || !ev.id || !ev.date) return false;
                if (acked.has(String(ev.id))) return false;
                return ev.date === t || ev.date === tm;
            })
            .sort((a, b) => {
                const dc = String(a.date).localeCompare(String(b.date));
                if (dc !== 0) return dc;
                return String(a.time || "").localeCompare(String(b.time || ""));
            });
    }

    function ensureDom() {
        if (sheetEl && backdropEl) return;

        backdropEl = document.createElement("div");
        backdropEl.id = "eventReminderBackdrop";
        backdropEl.className = "er-backdrop rft-add-hidden";
        backdropEl.setAttribute("aria-hidden", "true");

        sheetEl = document.createElement("div");
        sheetEl.id = "eventReminderSheet";
        sheetEl.className = "er-sheet rft-add-hidden";
        sheetEl.setAttribute("role", "dialog");
        sheetEl.setAttribute("aria-modal", "true");
        sheetEl.setAttribute("aria-labelledby", "erTitle");
        sheetEl.innerHTML =
            '<span class="er-handle" aria-hidden="true"></span>' +
            '<div class="er-head">' +
            '  <div class="er-icon" aria-hidden="true">📢</div>' +
            '  <div class="er-head-text">' +
            '    <p class="er-eyebrow" id="erCounter"></p>' +
            '    <h3 id="erTitle">Upcoming event</h3>' +
            "  </div>" +
            '  <button type="button" class="er-close" aria-label="Dismiss" id="erCloseBtn">✕</button>' +
            "</div>" +
            '<div class="er-body">' +
            '  <p class="er-when" id="erWhen"></p>' +
            '  <p class="er-meta" id="erMeta"></p>' +
            '  <p class="er-summary" id="erSummary"></p>' +
            "</div>" +
            '<div class="er-actions">' +
            '  <button type="button" class="er-btn er-btn-primary" id="erAckBtn">Acknowledge</button>' +
            '  <button type="button" class="er-btn er-btn-secondary" id="erViewBtn">View Full Details</button>' +
            "</div>";

        document.body.appendChild(backdropEl);
        document.body.appendChild(sheetEl);

        backdropEl.addEventListener("click", () => dismissOnly());
        sheetEl.querySelector("#erCloseBtn").addEventListener("click", () => dismissOnly());
        sheetEl.querySelector("#erAckBtn").addEventListener("click", () => acknowledgeActive());
        sheetEl.querySelector("#erViewBtn").addEventListener("click", () => viewActive());
    }

    function fillSheet(ev, index, total) {
        const title = ev.title || "Event";
        sheetEl.querySelector("#erTitle").textContent = title;
        sheetEl.querySelector("#erCounter").textContent =
            total > 1 ? "Reminder " + (index + 1) + " of " + total : "Event reminder";
        sheetEl.querySelector("#erWhen").textContent = whenLabel(ev.date);

        const bits = [];
        bits.push(formatDateLabel(ev.date));
        if (ev.time) bits.push(String(ev.time));
        if (ev.location) bits.push(String(ev.location));
        if (ev.type) bits.push(String(ev.type));
        sheetEl.querySelector("#erMeta").textContent = bits.join(" · ");

        const summary = (ev.description || "").trim();
        const sumEl = sheetEl.querySelector("#erSummary");
        if (summary) {
            sumEl.textContent = summary.length > 180 ? summary.slice(0, 177) + "…" : summary;
            sumEl.classList.remove("rft-add-hidden");
        } else {
            sumEl.textContent = "";
            sumEl.classList.add("rft-add-hidden");
        }
    }

    function openSheet(ev, index, total) {
        ensureDom();
        activeId = String(ev.id);
        fillSheet(ev, index, total);
        backdropEl.classList.remove("rft-add-hidden");
        sheetEl.classList.remove("rft-add-hidden");
        document.body.classList.add("er-open");
        backdropEl.setAttribute("aria-hidden", "false");
        try {
            sheetEl.querySelector("#erAckBtn").focus();
        } catch (e) { /* ignore */ }
    }

    function closeSheet() {
        if (!sheetEl) return;
        sheetEl.classList.add("rft-add-hidden");
        if (backdropEl) {
            backdropEl.classList.add("rft-add-hidden");
            backdropEl.setAttribute("aria-hidden", "true");
        }
        document.body.classList.remove("er-open");
        activeId = null;
    }

    function showNext() {
        if (!queue.length) {
            closeSheet();
            return;
        }
        const total = queue._total || queue.length;
        const index = total - queue.length;
        const ev = queue[0];
        openSheet(ev, index, total);
    }

    function dismissOnly() {
        // Close without acknowledging — will show again next app open.
        queue = [];
        closeSheet();
    }

    function acknowledgeActive() {
        if (!activeId) {
            closeSheet();
            return;
        }
        const acked = loadAcked();
        acked.add(String(activeId));
        saveAcked(acked);
        queue.shift();
        if (queue.length) {
            showNext();
        } else {
            closeSheet();
        }
    }

    function highlightEventCard(eventId) {
        const id = String(eventId);
        const card =
            document.getElementById("event-card-" + id) ||
            document.querySelector('.event-card[data-event-id="' + id.replace(/"/g, "") + '"]');
        if (!card) return;
        card.classList.add("er-highlight");
        try {
            card.scrollIntoView({ behavior: "smooth", block: "center" });
        } catch (e) {
            try { card.scrollIntoView(true); } catch (e2) { /* ignore */ }
        }
        setTimeout(() => {
            try { card.classList.remove("er-highlight"); } catch (e) { /* ignore */ }
        }, HIGHLIGHT_MS);
    }

    function viewActive() {
        const id = activeId;
        queue = [];
        closeSheet();
        if (!id) return;

        const navBtn = document.querySelector(
            'nav button[onclick^="showSection(\'events\'"]'
        );
        if (typeof showSection === "function" && navBtn) {
            showSection("events", navBtn);
        } else {
            const section = document.getElementById("events");
            if (section) {
                document.querySelectorAll(".section").forEach(s => s.classList.remove("active"));
                section.classList.add("active");
            }
        }

        if (typeof selectEventsView === "function") {
            selectEventsView("upcoming");
        } else if (typeof renderEvents === "function") {
            if (typeof eventsView !== "undefined") eventsView = "upcoming";
            renderEvents();
        }

        // Allow render to paint cards before scrolling.
        setTimeout(() => highlightEventCard(id), 80);
        setTimeout(() => highlightEventCard(id), 320);
    }

    /**
     * Entry point. Call once after IndexedDB hydration + renderAll()
     * (from initApp). Safe to call more than once; only runs the
     * reminder pass once per page load.
     */
    function checkPendingEventReminders() {
        if (ranThisSession) return;
        ranThisSession = true;

        // Sheet must not open over the login screen.
        const login = document.getElementById("loginScreen");
        if (login && login.style.display !== "none" && getComputedStyle(login).display !== "none") {
            return;
        }

        const eligible = eligibleEvents();
        if (!eligible.length) return;

        queue = eligible.slice();
        queue._total = queue.length;
        ensureDom();
        showNext();
    }

    window.checkPendingEventReminders = checkPendingEventReminders;
})();
