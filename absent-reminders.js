/* =====================================================
   ABSENT REMINDERS (client-only, offline-first)

   Bottom-sheet in-app alert for students with a current
   absence streak of 7+ consecutive RECORDED sessions
   (same rules as absence-streak.js / Stage 10).

   Reuses window.RFTAbsence and, when present,
   computeLocalAbsenceStreaks() from script.js.

   No server writes, no push, no permission prompts.
   ===================================================== */
(function () {
    "use strict";

    const ACK_PREFIX = "rftAbsentRemindersAck:";
    const THRESHOLD = 7;
    let ranThisSession = false;
    let queueItems = []; // list of { student, streak, key }
    let backdropEl = null;
    let sheetEl = null;
    let eventWaitTimer = null;

    function userScope() {
        return (
            (typeof currentUserId !== "undefined" && currentUserId) ||
            (typeof localStorage !== "undefined" && localStorage.getItem("rftUserId")) ||
            "device"
        );
    }

    function ackStorageKey() {
        return ACK_PREFIX + String(userScope());
    }

    function streakKey(studentId, streak) {
        return (
            String(studentId) +
            "|" +
            String(streak.absenceStartDate || "") +
            "|" +
            String(streak.lastAbsentDate || "")
        );
    }

    function loadAcked() {
        try {
            const raw = localStorage.getItem(ackStorageKey());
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
            localStorage.setItem(ackStorageKey(), JSON.stringify(Array.from(set)));
        } catch (e) {
            /* quota / private mode */
        }
    }

    function safeText(value) {
        if (value === null || value === undefined) return "";
        if (typeof value === "boolean") return "";
        const s = String(value).trim();
        if (!s) return "";
        const lower = s.toLowerCase();
        if (lower === "true" || lower === "false" || lower === "yes" || lower === "no" || lower === "undefined") {
            return "";
        }
        return s;
    }

    function eventReminderOpen() {
        const el = document.getElementById("eventReminderBackdrop");
        if (!el) return false;
        if (el.classList.contains("rft-add-hidden")) return false;
        if (document.body.classList.contains("er-open")) return true;
        try {
            const st = window.getComputedStyle(el);
            return st.display !== "none" && st.visibility !== "hidden";
        } catch (e) {
            return !el.classList.contains("rft-add-hidden");
        }
    }

    /* Prefer Stage 10 helper; fall back to the same algorithm inline. */
    function collectThresholdStreaks() {
        let streaks = null;
        if (typeof computeLocalAbsenceStreaks === "function") {
            try {
                streaks = computeLocalAbsenceStreaks();
            } catch (e) {
                streaks = null;
            }
        }
        if (!streaks) {
            if (typeof RFTAbsence === "undefined" || !RFTAbsence || typeof RFTAbsence.computeAbsenceStreak !== "function") {
                return [];
            }
            if (!Array.isArray(students)) return [];
            const rowsByStudent = new Map();
            Object.keys(attendance || {}).forEach(date => {
                const day = attendance[date] || {};
                Object.keys(day).forEach(sid => {
                    if (!rowsByStudent.has(sid)) rowsByStudent.set(sid, []);
                    rowsByStudent.get(sid).push({ student_id: sid, date, status: day[sid] });
                });
            });
            streaks = {};
            students.forEach(st => {
                if (!st || !st.id) return;
                streaks[st.id] = RFTAbsence.computeAbsenceStreak(
                    rowsByStudent.get(st.id) || [],
                    st.id,
                    THRESHOLD
                );
            });
        }

        const acked = loadAcked();
        const list = [];
        const byId = new Map();
        (Array.isArray(students) ? students : []).forEach(st => {
            if (st && st.id) byId.set(String(st.id), st);
        });

        Object.keys(streaks || {}).forEach(sid => {
            const s = streaks[sid];
            if (!s || !s.thresholdReached) return;
            const count = Number(s.currentAbsenceCount) || 0;
            if (count < THRESHOLD) return;
            const key = streakKey(sid, s);
            if (acked.has(key)) return;
            const student = byId.get(String(sid)) || { id: sid, name: "Student", className: "" };
            list.push({ student, streak: s, key });
        });

        list.sort((a, b) => {
            const ca = Number(b.streak.currentAbsenceCount) - Number(a.streak.currentAbsenceCount);
            if (ca !== 0) return ca;
            return String(a.student.name || "").localeCompare(String(b.student.name || ""));
        });
        return list;
    }

    function ensureDom() {
        if (backdropEl && sheetEl) return;

        backdropEl = document.createElement("div");
        backdropEl.id = "absentReminderBackdrop";
        backdropEl.className = "ar-backdrop rft-add-hidden";
        backdropEl.setAttribute("aria-hidden", "true");

        sheetEl = document.createElement("div");
        sheetEl.id = "absentReminderSheet";
        sheetEl.className = "ar-sheet";
        sheetEl.setAttribute("role", "dialog");
        sheetEl.setAttribute("aria-modal", "true");
        sheetEl.setAttribute("aria-labelledby", "arTitle");
        sheetEl.innerHTML =
            '<span class="ar-handle" aria-hidden="true"></span>' +
            '<div class="ar-badge">' +
            '  <span class="ar-badge-icon" aria-hidden="true">⚠️</span>' +
            '  <span>Absence Alert (7+ Days)</span>' +
            "</div>" +
            '<h3 class="ar-title" id="arTitle"></h3>' +
            '<div class="ar-details">' +
            '  <p class="ar-details-label">Locally Calculated Summary</p>' +
            '  <div class="ar-list" id="arList"></div>' +
            '  <p class="ar-status-note" id="arNote">' +
            "Calculated offline from local attendance on this device. Open Absence Alerts for server-side confirmation and follow-up." +
            "</p>" +
            "</div>" +
            '<div class="ar-actions">' +
            '  <button type="button" class="ar-btn ar-btn-ack" id="arAckBtn">' +
            '    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg> Acknowledge' +
            "  </button>" +
            '  <button type="button" class="ar-btn ar-btn-view" id="arViewBtn">' +
            '    View Details <span class="ar-arrow" aria-hidden="true">→</span>' +
            "  </button>" +
            "</div>" +
            '<p class="ar-foot">This opens the Absence Alerts section. Acknowledged streaks won\'t appear again until the streak changes.</p>';

        backdropEl.appendChild(sheetEl);
        document.body.appendChild(backdropEl);

        backdropEl.addEventListener("click", e => {
            if (e.target === backdropEl) dismissOnly();
        });
        sheetEl.querySelector("#arAckBtn").addEventListener("click", () => acknowledgeAll());
        sheetEl.querySelector("#arViewBtn").addEventListener("click", () => viewDetails());
    }

    function fillSheet(items) {
        const n = items.length;
        const title =
            n === 1
                ? "1 Student Absent 7+ Days"
                : n + " Students Absent 7+ Days";
        sheetEl.querySelector("#arTitle").textContent = title;

        const listEl = sheetEl.querySelector("#arList");
        listEl.innerHTML = items
            .map(item => {
                const name = safeText(item.student.name) || "Student";
                const klass = safeText(item.student.className);
                const count = Number(item.streak.currentAbsenceCount) || 0;
                const meta = klass ? "Class " + klass : "";
                return (
                    '<div class="ar-row">' +
                    '<div class="ar-row-main">' +
                    "<b>" +
                    name.replace(/</g, "&lt;") +
                    "</b>" +
                    (meta
                        ? '<span class="ar-row-meta">' + meta.replace(/</g, "&lt;") + "</span>"
                        : "") +
                    "</div>" +
                    '<span class="ar-pill">' +
                    count +
                    (count === 1 ? " day absent" : " days absent") +
                    "</span>" +
                    "</div>"
                );
            })
            .join("");
    }

    function openSheet(items) {
        ensureDom();
        queueItems = items;
        fillSheet(items);
        backdropEl.classList.remove("rft-add-hidden");
        backdropEl.setAttribute("aria-hidden", "false");
        document.body.classList.add("ar-open");
        try {
            sheetEl.querySelector("#arAckBtn").focus();
        } catch (e) {
            /* ignore */
        }
    }

    function closeSheet() {
        if (!backdropEl) return;
        backdropEl.classList.add("rft-add-hidden");
        backdropEl.setAttribute("aria-hidden", "true");
        document.body.classList.remove("ar-open");
        queueItems = [];
    }

    function dismissOnly() {
        closeSheet();
    }

    function acknowledgeAll() {
        if (!queueItems.length) {
            closeSheet();
            return;
        }
        const acked = loadAcked();
        queueItems.forEach(item => acked.add(item.key));
        saveAcked(acked);
        closeSheet();
    }

    function viewDetails() {
        closeSheet();

        const navBtn = document.querySelector(
            'nav button[onclick^="showSection(\'attendance\'"]'
        );
        if (typeof showSection === "function" && navBtn) {
            showSection("attendance", navBtn);
        } else {
            const section = document.getElementById("attendance");
            if (section) {
                document.querySelectorAll(".section").forEach(s => s.classList.remove("active"));
                section.classList.add("active");
            }
        }

        if (typeof setAbsenceAlertsFilter === "function") {
            try {
                setAbsenceAlertsFilter("open");
            } catch (e) {
                /* ignore */
            }
        }
        if (typeof loadAbsenceAlerts === "function") {
            try {
                loadAbsenceAlerts();
            } catch (e) {
                /* ignore */
            }
        }

        setTimeout(() => {
            const panel = document.getElementById("absenceAlertsPanel");
            if (panel) {
                try {
                    panel.scrollIntoView({ behavior: "smooth", block: "start" });
                } catch (e) {
                    try {
                        panel.scrollIntoView(true);
                    } catch (e2) {
                        /* ignore */
                    }
                }
            }
        }, 120);
    }

    function tryShow() {
        if (eventReminderOpen()) return false;
        const items = collectThresholdStreaks();
        if (!items.length) return true; // nothing to show; done
        openSheet(items);
        return true;
    }

    function waitForEventThenShow() {
        if (tryShow()) return;
        if (eventWaitTimer) return;
        let attempts = 0;
        eventWaitTimer = setInterval(() => {
            attempts++;
            if (tryShow() || attempts > 120) {
                clearInterval(eventWaitTimer);
                eventWaitTimer = null;
            }
        }, 400);
    }

    function checkPendingAbsentReminders() {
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

        // Allow event reminder to open first; then show absence sheet.
        setTimeout(waitForEventThenShow, 50);
    }

    window.checkPendingAbsentReminders = checkPendingAbsentReminders;
})();
