/* =====================================================
   EVENT REMINDERS (client-only, offline-first)

   Centered in-app notification card for Events & Notices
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
    let backdropEl = null;
    let cardEl = null;
    let activeId = null;

    const ICONS = {
        date: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14v15H5zM5 10h14M9 3v4M15 3v4"/></svg>',
        time: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2"/></svg>',
        location: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s7-6 7-11a7 7 0 10-14 0c0 5 7 11 7 11zM12 12a2 2 0 100-4 2 2 0 000 4z"/></svg>',
        agenda: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h11M8 12h11M8 18h8M4 6h.01M4 12h.01M4 18h.01"/></svg>',
        check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>'
    };

    function localToday() {
        if (typeof today === "function") return today();
        const d = new Date();
        return (
            d.getFullYear() +
            "-" +
            String(d.getMonth() + 1).padStart(2, "0") +
            "-" +
            String(d.getDate()).padStart(2, "0")
        );
    }

    function localTomorrow() {
        const d = new Date();
        d.setHours(12, 0, 0, 0);
        d.setDate(d.getDate() + 1);
        return (
            d.getFullYear() +
            "-" +
            String(d.getMonth() + 1).padStart(2, "0") +
            "-" +
            String(d.getDate()).padStart(2, "0")
        );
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
            /* quota / private mode */
        }
    }

    /* "Sunday, Jan 3, 2027" from YYYY-MM-DD using local calendar fields only */
    function longDateLabel(dateStr) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || "").trim());
        if (!m) return String(dateStr || "");
        const y = +m[1],
            mo = +m[2],
            d = +m[3];
        const dt = new Date(y, mo - 1, d);
        if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) {
            return String(dateStr);
        }
        try {
            return dt.toLocaleDateString(undefined, {
                weekday: "long",
                month: "short",
                day: "numeric",
                year: "numeric"
            });
        } catch (e) {
            return String(dateStr);
        }
    }

    /* "4:00 PM" from "16:00" / "16:00:00" */
    function formatTimeLabel(timeStr) {
        const raw = String(timeStr || "").trim();
        if (!raw) return "";
        const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(raw);
        if (!m) return raw;
        let h = +m[1];
        const min = m[2];
        if (h > 23 || +min > 59) return raw;
        const suffix = h >= 12 ? "PM" : "AM";
        const h12 = h % 12 === 0 ? 12 : h % 12;
        return h12 + ":" + min + " " + suffix;
    }

    function badgeText(dateStr) {
        const t = localToday();
        if (dateStr === t) return "Upcoming Event · Today";
        if (dateStr === localTomorrow()) return "Upcoming Event · 1 Day Left";
        return "Upcoming Event";
    }

    function dateRowText(dateStr) {
        const long = longDateLabel(dateStr);
        if (dateStr === localToday()) return "Today — " + long;
        if (dateStr === localTomorrow()) return "Tomorrow — " + long;
        return long;
    }

    /* Only real note text — never booleans, "true"/"yes", or empty. */
    function safeNoteText(value) {
        if (value === null || value === undefined) return "";
        if (typeof value === "boolean") return "";
        if (typeof value === "number" && !isFinite(value)) return "";
        const s = String(value).trim();
        if (!s) return "";
        const lower = s.toLowerCase();
        if (lower === "true" || lower === "false" || lower === "yes" || lower === "no") return "";
        return s.length > 220 ? s.slice(0, 217) + "…" : s;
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
        if (backdropEl && cardEl) return;

        backdropEl = document.createElement("div");
        backdropEl.id = "eventReminderBackdrop";
        backdropEl.className = "er-backdrop rft-add-hidden";
        backdropEl.setAttribute("aria-hidden", "true");

        cardEl = document.createElement("div");
        cardEl.id = "eventReminderCard";
        cardEl.className = "er-card";
        cardEl.setAttribute("role", "dialog");
        cardEl.setAttribute("aria-modal", "true");
        cardEl.setAttribute("aria-labelledby", "erTitle");
        cardEl.innerHTML =
            '<p class="er-counter rft-add-hidden" id="erCounter"></p>' +
            '<div class="er-badge" id="erBadge">' +
            '  <span class="er-badge-icon" aria-hidden="true">📅</span>' +
            '  <span id="erBadgeText">Upcoming Event</span>' +
            "</div>" +
            '<h3 class="er-title" id="erTitle"></h3>' +
            '<div class="er-details">' +
            '  <p class="er-details-label">Event Short Details</p>' +
            '  <div class="er-row" id="erRowDate">' +
            '    <span class="er-row-icon">' +
            ICONS.date +
            "</span>" +
            '    <span class="er-row-body"><span class="er-row-key">Date</span>' +
            '    <span class="er-row-val" id="erDate"></span></span>' +
            "  </div>" +
            '  <div class="er-row" id="erRowTime">' +
            '    <span class="er-row-icon">' +
            ICONS.time +
            "</span>" +
            '    <span class="er-row-body"><span class="er-row-key">Time</span>' +
            '    <span class="er-row-val" id="erTime"></span></span>' +
            "  </div>" +
            '  <div class="er-row" id="erRowLocation">' +
            '    <span class="er-row-icon">' +
            ICONS.location +
            "</span>" +
            '    <span class="er-row-body"><span class="er-row-key">Location</span>' +
            '    <span class="er-row-val" id="erLocation"></span></span>' +
            "  </div>" +
            '  <div class="er-row" id="erRowAgenda">' +
            '    <span class="er-row-icon">' +
            ICONS.agenda +
            "</span>" +
            '    <span class="er-row-body"><span class="er-row-key">Agenda</span>' +
            '    <span class="er-row-val er-muted" id="erAgenda"></span></span>' +
            "  </div>" +
            "</div>" +
            '<div class="er-actions">' +
            '  <button type="button" class="er-btn er-btn-ack" id="erAckBtn">' +
            ICONS.check +
            " Acknowledge</button>" +
            '  <button type="button" class="er-btn er-btn-view" id="erViewBtn">' +
            'View Full Details <span class="er-arrow" aria-hidden="true">→</span></button>' +
            "</div>" +
            '<p class="er-foot">This will open the Events tab. Acknowledged notifications won\'t appear again.</p>';

        backdropEl.appendChild(cardEl);
        document.body.appendChild(backdropEl);

        backdropEl.addEventListener("click", e => {
            if (e.target === backdropEl) dismissOnly();
        });
        cardEl.querySelector("#erAckBtn").addEventListener("click", () => acknowledgeActive());
        cardEl.querySelector("#erViewBtn").addEventListener("click", () => viewActive());
    }

    function setRow(rowId, value) {
        const row = cardEl.querySelector("#" + rowId);
        if (!row) return;
        const has = !!(value && String(value).trim());
        row.classList.toggle("rft-add-hidden", !has);
    }

    function fillCard(ev, index, total) {
        cardEl.querySelector("#erTitle").textContent = ev.title || "Event";
        cardEl.querySelector("#erBadgeText").textContent = badgeText(ev.date);

        const counter = cardEl.querySelector("#erCounter");
        if (total > 1) {
            counter.textContent = "Reminder " + (index + 1) + " of " + total;
            counter.classList.remove("rft-add-hidden");
        } else {
            counter.textContent = "";
            counter.classList.add("rft-add-hidden");
        }

        cardEl.querySelector("#erDate").textContent = dateRowText(ev.date);

        const timeLabel = formatTimeLabel(ev.time);
        cardEl.querySelector("#erTime").textContent = timeLabel;
        setRow("erRowTime", timeLabel);

        const loc = (ev.location || "").trim();
        cardEl.querySelector("#erLocation").textContent = loc;
        setRow("erRowLocation", loc);

        const agenda = safeNoteText(ev.description);
        cardEl.querySelector("#erAgenda").textContent = agenda;
        setRow("erRowAgenda", agenda);
    }

    function openCard(ev, index, total) {
        ensureDom();
        activeId = String(ev.id);
        fillCard(ev, index, total);
        backdropEl.classList.remove("rft-add-hidden");
        backdropEl.setAttribute("aria-hidden", "false");
        document.body.classList.add("er-open");
        try {
            cardEl.querySelector("#erAckBtn").focus();
        } catch (e) {
            /* ignore */
        }
    }

    function closeCard() {
        if (!backdropEl) return;
        backdropEl.classList.add("rft-add-hidden");
        backdropEl.setAttribute("aria-hidden", "true");
        document.body.classList.remove("er-open");
        activeId = null;
    }

    function showNext() {
        if (!queue.length) {
            closeCard();
            return;
        }
        const total = queue._total || queue.length;
        const index = total - queue.length;
        openCard(queue[0], index, total);
    }

    function dismissOnly() {
        queue = [];
        closeCard();
    }

    function acknowledgeActive() {
        if (!activeId) {
            closeCard();
            return;
        }
        const acked = loadAcked();
        acked.add(String(activeId));
        saveAcked(acked);
        queue.shift();
        if (queue.length) showNext();
        else closeCard();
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
            try {
                card.scrollIntoView(true);
            } catch (e2) {
                /* ignore */
            }
        }
        setTimeout(() => {
            try {
                card.classList.remove("er-highlight");
            } catch (e) {
                /* ignore */
            }
        }, HIGHLIGHT_MS);
    }

    function viewActive() {
        const id = activeId;
        queue = [];
        closeCard();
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

        setTimeout(() => highlightEventCard(id), 80);
        setTimeout(() => highlightEventCard(id), 320);
    }

    function checkPendingEventReminders() {
        if (ranThisSession) return;
        ranThisSession = true;

        const login = document.getElementById("loginScreen");
        if (login) {
            const style = window.getComputedStyle ? getComputedStyle(login) : null;
            const hidden =
                login.style.display === "none" ||
                (style && (style.display === "none" || style.visibility === "hidden"));
            if (!hidden) return;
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
