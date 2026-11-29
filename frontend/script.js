
/* ==========================================
   LECYRA AI - FRONTEND JAVASCRIPT
   NO LOGIN / NO AUTHENTICATION
   ========================================== */

let recognition = null;
let listening = false;
let askRecognition = null;
let askListening = false;
let askHighlightTimer = null;
let transcript = "";
let interimTranscript = "";
let lastNotes = null;
let segments = [];
let recordingStartTime = null;
let phraseStartTime = null;
let viewMode = "text";

const API_URL = ["localhost", "127.0.0.1"].includes(location.hostname)
    ? "http://127.0.0.1:8000"
    : "https://lecture-ai-0n8q.onrender.com";


function $(id) {
    return document.getElementById(id);
}


/* ==========================================
   COMMON HELPERS
   ========================================== */

function setStatus(message, isError = false) {
    const textEl = $("statusText");
    if (textEl) {
        textEl.textContent = message;
    } else {
        $("status").textContent = message;
    }

    $("status").style.color = isError
        ? "var(--danger)"
        : "var(--muted)";
}

const DETAIL_STORAGE_KEY = "lecyra-detail-level";
let noteDetailLevel = "standard";
try {
    const savedDetail = sessionStorage.getItem(DETAIL_STORAGE_KEY);
    if (savedDetail === "brief" || savedDetail === "standard" || savedDetail === "detailed") {
        noteDetailLevel = savedDetail;
    }
} catch (_) {
    // Ignore sessionStorage errors.
}

function setDetailLevel(level) {
    if (level !== "brief" && level !== "standard" && level !== "detailed") {
        level = "standard";
    }
    noteDetailLevel = level;
    try {
        sessionStorage.setItem(DETAIL_STORAGE_KEY, level);
    } catch (_) {
        // Ignore sessionStorage errors.
    }
    document.querySelectorAll(".detail-btn").forEach(btn => {
        const active = btn.dataset.detail === level;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", String(active));
    });
}

function updateRegenerateButton(visible) {
    const regenBtn = $("regenerateNotesBtn");
    if (regenBtn) {
        regenBtn.hidden = !visible;
    }
}

setDetailLevel(noteDetailLevel);

let activeRequestController = null;
let activeRequestTimer = null;
let activeRequestStage = "";
let activeRequestStartedAt = 0;
let activeRequestCleanup = null;

function renderActiveProgress() {
    const elapsed = Math.floor((Date.now() - activeRequestStartedAt) / 1000);
    let text = `${activeRequestStage} (${elapsed}s)`;
    if (elapsed > 8) {
        text += " The server may be waking up, please wait.";
    }
    setStatus(text);
}

function startRequestProgress(stageText, onCancelCleanup = null) {
    stopRequestProgress();
    const controller = new AbortController();
    activeRequestController = controller;
    activeRequestStage = stageText;
    activeRequestStartedAt = Date.now();
    activeRequestCleanup = onCancelCleanup;

    const cancelBtn = $("statusCancelBtn");
    if (cancelBtn) {
        cancelBtn.hidden = false;
    }

    renderActiveProgress();
    activeRequestTimer = setInterval(renderActiveProgress, 1000);
    return controller;
}

function updateRequestStage(stageText) {
    if (!activeRequestController) return;
    activeRequestStage = stageText;
    renderActiveProgress();
}

function stopRequestProgress() {
    if (activeRequestTimer) {
        clearInterval(activeRequestTimer);
        activeRequestTimer = null;
    }
    const cancelBtn = $("statusCancelBtn");
    if (cancelBtn) {
        cancelBtn.hidden = true;
    }
    activeRequestController = null;
    activeRequestCleanup = null;
}

function cancelActiveRequest() {
    if (!activeRequestController) return;
    const controller = activeRequestController;
    const cleanup = activeRequestCleanup;

    // Cancelling only stops the browser waiting; the server may still finish.
    stopRequestProgress();
    controller.abort();
    if (typeof cleanup === "function") {
        cleanup();
    }
    setStatus("");
}

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);
}

function syncTranscriptFromEditor() {
    if (listening && interimTranscript) {
        updateCounts();
        return;
    }
    transcript = $("transcript").value;
    updateCounts();
}

function updateCounts() {
    const count = transcript.trim()
        ? transcript.trim().split(/\s+/).length
        : 0;

    $("wordCount").textContent = count;

    $("transcriptCount").textContent =
        count + (count === 1 ? " word" : " words");
}

function updateTranscript() {
    $("transcript").value = transcript;
    updateCounts();
}

$("transcript").addEventListener("input", () => {
    const newText = $("transcript").value;
    const joined = segments.map(s => s.text).join(" ");

    if (newText.trim() === joined.trim()) {
        // Text matches the existing segments exactly — no rebuild needed.
        transcript = newText;
        updateCounts();
        return;
    }

    // If the user appended text after all existing segments, preserve their
    // real timestamps and add one new null-timed segment for the new content.
    const trimmedJoined = joined.trimEnd();
    if (
        segments.length > 0 &&
        trimmedJoined.length > 0 &&
        newText.trimEnd().startsWith(trimmedJoined)
    ) {
        const extra = newText.slice(trimmedJoined.length).trim();
        if (extra) {
            segments.push({ start_sec: null, text: extra });
        }
    } else {
        // User changed or deleted existing content — rebuild all as null-timed.
        resplitSegments();
    }

    syncTranscriptFromEditor();
    if (segments.length === 0 && viewMode === "segments") {
        showTextView();
    }
    updateToggleViewBtn();

    setStatus(
        "Transcript updated. You can generate notes from this text."
    );
});

function scrollToSection(id) {
    const section = $(id);

    if (section) {
        section.scrollIntoView({
            behavior: "smooth",
            block: "start"
        });
    }
}


/* ==========================================
   MICROPHONE TRANSCRIPTION
   ========================================== */

function toggleMic() {
    if (listening) {
        stopMic();
        return;
    }

    const SpeechRecognition =
        window.SpeechRecognition ||
        window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
        setStatus(
            "Speech recognition is not supported. Please use Google Chrome.",
            true
        );
        return;
    }

    interimTranscript = "";
    phraseStartTime = null;
    syncTranscriptFromEditor();

    recognition = new SpeechRecognition();

    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = $("lang").value;

    recognition.onresult = event => {
        interimTranscript = "";

        for (let i = event.resultIndex; i < event.results.length; i++) {
            const spokenText =
                event.results[i][0].transcript.trim();

            if (event.results[i].isFinal) {
                if (spokenText) {
                    const phraseTime = phraseStartTime ?? Date.now();
                    const start_sec = recordingStartTime != null
                        ? Math.round((phraseTime - recordingStartTime) / 1000)
                        : null;
                    segments.push({ start_sec, text: spokenText });
                    transcript += (transcript ? " " : "") + spokenText;
                }
                phraseStartTime = null;
                interimTranscript = "";
            } else if (spokenText) {
                if (phraseStartTime === null) {
                    phraseStartTime = Date.now();
                }
                interimTranscript += (interimTranscript ? " " : "") + spokenText;
            }
        }

        if (interimTranscript) {
            $("transcript").value =
                transcript + (transcript ? " " : "") + interimTranscript;
            updateCounts();
        } else {
            updateTranscript();
        }
    };

    recognition.onerror = event => {
        setStatus("Microphone issue: " + event.error, true);
    };

    recognition.onend = () => {
        if (listening && recognition) {
            interimTranscript = "";
            phraseStartTime = null;
            updateTranscript();
            try {
                recognition.start();
            } catch (error) {
                console.warn("Recognition restart:", error);
            }
        }
    };

    try {
        recognition.start();

        recordingStartTime = Date.now();
        listening = true;

        $("micBtn").classList.add("recording");
        $("micBtn").setAttribute("aria-label", "Stop microphone");
        $("micBtn").title = "Stop microphone";

        $("recordState").textContent = "● LISTENING";
        $("recordState").classList.add("recording");

        setStatus(
            "Listening... Speak clearly. Click Stop when finished."
        );

    } catch (error) {
        setStatus(
            "Could not start microphone: " + error.message,
            true
        );
    }
}

function stopMic() {
    listening = false;

    if (recognition) {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        recognition.stop();
        recognition = null;
    }

    interimTranscript = "";
    phraseStartTime = null;

    $("micBtn").classList.remove("recording");
    $("micBtn").setAttribute("aria-label", "Start microphone");
    $("micBtn").title = "Start microphone";

    $("recordState").textContent = "● READY";
    $("recordState").classList.remove("recording");

    updateTranscript();
    if (segments.length === 0 && viewMode === "segments") {
        showTextView();
    }
    updateToggleViewBtn();

    setStatus(
        "Recording stopped. You can edit the transcript or generate notes."
    );
}


/* ==========================================
   DEMO LECTURE
   ========================================== */

function loadSample() {
    if (listening) stopMic();

    segments = [];

    transcript =
        "Today we will learn about photosynthesis. " +
        "Photosynthesis is the process plants use to make food from sunlight. " +
        "It happens inside chloroplasts, which contain a green pigment called chlorophyll. " +
        "Chlorophyll absorbs light energy, mostly red and blue light. " +
        "The plant takes in carbon dioxide from the air through tiny holes called stomata, " +
        "and water from the soil through the roots. " +
        "Using light energy, the plant converts carbon dioxide and water into glucose and oxygen. " +
        "The oxygen is released into the air. " +
        "The glucose is used as food for growth or stored as starch. " +
        "The process has two stages. First, the light reactions, which happen in the thylakoid membranes and make ATP. " +
        "Second, the Calvin cycle, which happens in the stroma and uses ATP to build glucose. " +
        "Factors that affect photosynthesis are light intensity, carbon dioxide level, and temperature.";

    updateTranscript();
    showTextView();

    $("transcript").focus();

    setStatus(
        "Demo lecture inserted. You can edit or replace this text."
    );
}


/* ==========================================
   CLEAR SESSION
   ========================================== */

function clearAll() {
    if (listening) stopMic();

    transcript = "";
    interimTranscript = "";
    lastNotes = null;
    segments = [];
    recordingStartTime = null;
    phraseStartTime = null;

    showTextView();
    updateTranscript();

    $("notesContent").className = "note-placeholder";

    $("notesContent").innerHTML =
        "<div><span>✧</span>Your structured notes, key concepts and summary will appear here.</div>";

    $("revisionContent").className = "note-placeholder";

    $("revisionContent").innerHTML =
        "<div><span>◈</span>Generate notes to create practice questions with answers.</div>";

    $("chat").innerHTML =
        '<div class="message">Your chat has been cleared. Add a lecture transcript to ask questions.</div>';

    $("questionInput").value = "";
    $("lectureTitle").value = "";
    updateRegenerateButton(false);

    setStatus(
        "Session cleared. You can now add a new lecture."
    );
}


/* ==========================================
   SEGMENT HELPERS AND TIMESTAMP VIEW
   ========================================== */

function formatTime(sec) {
    if (sec == null) return "--:--";
    const m = Math.floor(sec / 60).toString().padStart(2, "0");
    const s = (sec % 60).toString().padStart(2, "0");
    return `${m}:${s}`;
}

function resplitSegments() {
    const text = $("transcript").value.trim();
    if (!text) {
        segments = [];
        return;
    }
    const parts = text.split(/\n+/).filter(p => p.trim());
    segments = parts.length > 1
        ? parts.map(part => ({ start_sec: null, text: part.trim() }))
        : [{ start_sec: null, text: text }];
}

function parseStartSec(value) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        return Math.round(value);
    }
    return null;
}

function renderTimeChip(startSec, snippet = "", stopProp = false) {
    const sec = parseStartSec(startSec);
    if (sec === null) return "";

    const stop = stopProp ? "event.stopPropagation(); " : "";
    const snippetArg = snippet
        ? `, decodeURIComponent('${encodeURIComponent(String(snippet)).replace(/'/g, "%27")}')`
        : "";
    const label = formatTime(sec);

    return `<button type="button" class="cite-chip" onclick="${stop}jumpToSegment(${sec}${snippetArg})" title="Jump to ${escapeHTML(label)}">[${escapeHTML(label)}]</button>`;
}

function buildWholeWordRegex(term) {
    const escaped = String(term)
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\s+/g, "\\s+");
    return new RegExp(`(?<!\\w)${escaped}(?!\\w)`, "gi");
}

function getConceptMatchers() {
    const concepts = Array.isArray(lastNotes?.key_concepts)
        ? lastNotes.key_concepts
        : [];
    const seen = new Set();
    const terms = [];

    concepts.forEach(item => {
        const raw = typeof item?.term === "string" ? item.term.trim() : "";
        if (!raw) return;
        const key = raw.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        terms.push({ raw, regex: buildWholeWordRegex(raw) });
    });

    terms.sort((a, b) => b.raw.length - a.raw.length);
    return terms;
}

function highlightFirstConcepts(text, remainingTerms) {
    if (!text || !remainingTerms || remainingTerms.length === 0) {
        return escapeHTML(text);
    }

    let result = "";
    let cursor = 0;

    while (cursor < text.length && remainingTerms.length > 0) {
        let bestMatch = null;
        let bestTermIdx = -1;

        for (let i = 0; i < remainingTerms.length; i++) {
            const entry = remainingTerms[i];
            entry.regex.lastIndex = cursor;
            const match = entry.regex.exec(text);
            if (match) {
                if (
                    !bestMatch ||
                    match.index < bestMatch.index ||
                    (match.index === bestMatch.index && match[0].length > bestMatch[0].length)
                ) {
                    bestMatch = match;
                    bestTermIdx = i;
                }
            }
        }

        if (!bestMatch) break;

        if (bestMatch.index > cursor) {
            result += escapeHTML(text.slice(cursor, bestMatch.index));
        }

        result += `<mark class="concept-highlight">${escapeHTML(bestMatch[0])}</mark>`;
        cursor = bestMatch.index + bestMatch[0].length;
        remainingTerms.splice(bestTermIdx, 1);
    }

    if (cursor < text.length) {
        result += escapeHTML(text.slice(cursor));
    }

    return result;
}

function getRevisitReasonsBySegment() {
    const map = new Map();
    const moments = Array.isArray(lastNotes?.revisit_moments)
        ? lastNotes.revisit_moments
        : [];

    if (!segments || segments.length === 0 || moments.length === 0) {
        return map;
    }

    moments.forEach(moment => {
        const targetSec = parseStartSec(moment?.start_sec);
        if (targetSec === null) return;

        let bestIdx = -1;
        let bestDiff = Infinity;

        segments.forEach((seg, idx) => {
            const segSec = parseStartSec(seg?.start_sec);
            if (segSec === null) return;
            const diff = Math.abs(segSec - targetSec);
            if (diff < bestDiff) {
                bestDiff = diff;
                bestIdx = idx;
            }
        });

        if (bestIdx !== -1) {
            const reason = String(moment?.reason || "Worth revisiting").trim() || "Worth revisiting";
            const existing = map.get(bestIdx) || [];
            existing.push(reason);
            map.set(bestIdx, existing);
        }
    });

    return map;
}

function renderSegmentView() {
    const view = $("segmentView");
    if (!view) return;
    if (!segments || segments.length === 0) {
        if ($("transcript")?.value.trim()) {
            showTextView();
            return;
        }
        view.textContent =
            "No timestamped segments yet. Use the microphone or upload an audio file.";
        return;
    }

    const remainingTerms = getConceptMatchers();
    const revisitByIdx = getRevisitReasonsBySegment();

    view.innerHTML = segments.map((seg, idx) => {
        const reasons = revisitByIdx.get(idx);
        const reasonText = reasons ? reasons.join(" • ") : "";
        const flagHTML = reasons
            ? `<span class="seg-flag" title="${escapeHTML(reasonText)}" aria-label="Worth revisiting: ${escapeHTML(reasonText)}" tabindex="0"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 3v18h2v-7h10l-2.5-4L17 6H7V3H5z"/></svg></span>`
            : "";
        const textHTML = highlightFirstConcepts(String(seg.text || ""), remainingTerms);

        return `<div class="seg-line${reasons ? " seg-revisit" : ""}" data-index="${idx}" data-start-sec="${escapeHTML(seg.start_sec ?? "")}"><span class="seg-time">[${escapeHTML(formatTime(seg.start_sec))}]</span>${flagHTML}\u00a0${textHTML}</div>`;
    }).join("");
}

function jumpToSegment(startSec, snippet = "") {
    showSegmentView();

    const view = $("segmentView");
    if (!view || !segments || segments.length === 0) return;

    const lines = Array.from(view.querySelectorAll(".seg-line"));
    if (lines.length === 0) return;

    const needle = String(snippet || "").trim().toLowerCase();
    let bestIdx = -1;
    let bestDiff = Infinity;

    segments.forEach((seg, idx) => {
        if (seg.start_sec == null) return;
        const diff = Math.abs(Number(seg.start_sec) - Number(startSec));
        const matchesSnippet = needle && String(seg.text || "").toLowerCase().includes(needle);
        if (
            diff < bestDiff ||
            (diff === bestDiff && matchesSnippet)
        ) {
            bestDiff = diff;
            bestIdx = idx;
        }
    });

    if (bestIdx === -1 && needle) {
        bestIdx = segments.findIndex(seg =>
            String(seg.text || "").toLowerCase().includes(needle)
        );
    }
    if (bestIdx === -1) bestIdx = 0;

    const target = lines[bestIdx];
    if (!target) return;

    lines.forEach(line => line.classList.remove("seg-highlight"));
    target.classList.add("seg-highlight");
    target.scrollIntoView({ behavior: "smooth", block: "center" });

    if (askHighlightTimer) {
        clearTimeout(askHighlightTimer);
    }
    askHighlightTimer = setTimeout(() => {
        target.classList.remove("seg-highlight");
        askHighlightTimer = null;
    }, 2500);
}

function updateToggleViewBtn() {
    const btn = $("toggleViewBtn");
    if (!btn) return;

    const hasSegments = Array.isArray(segments) && segments.length > 0;
    const noTimestampsMsg =
        "No timestamps for this lecture. Record with the mic or upload audio to get them.";

    if (!hasSegments) {
        btn.disabled = true;
        btn.classList.add("disabled");
        btn.title = noTimestampsMsg;
        btn.setAttribute("aria-label", noTimestampsMsg);
        btn.textContent = "📋 View timestamps";
    } else {
        btn.disabled = false;
        btn.classList.remove("disabled");
        btn.removeAttribute("title");
        btn.removeAttribute("aria-label");
        btn.textContent = viewMode === "segments"
            ? "✏️ Edit as text"
            : "📋 View timestamps";
    }
}

function showSegmentView() {
    if ((!segments || segments.length === 0) && $("transcript")?.value.trim()) {
        showTextView();
        return;
    }
    $("transcript").style.display = "none";
    const view = $("segmentView");
    if (view) view.style.display = "block";
    viewMode = "segments";
    updateToggleViewBtn();
    renderSegmentView();
}

function showTextView() {
    $("transcript").style.display = "block";
    const view = $("segmentView");
    if (view) view.style.display = "none";
    viewMode = "text";
    updateToggleViewBtn();
}

function toggleView() {
    if (viewMode === "text") {
        showSegmentView();
    } else {
        showTextView();
    }
}


/* ==========================================
   UPLOAD AUDIO FILE
   ========================================== */

async function uploadAudio() {
    const fileInput = $("audioFileInput");
    if (!fileInput || !fileInput.files || !fileInput.files[0]) {
        setStatus("Please select an audio file first.", true);
        return;
    }

    const file = fileInput.files[0];

    const _MAX_UPLOAD = 25 * 1024 * 1024; // 25 MB
    if (file.size > _MAX_UPLOAD) {
        setStatus(
            "File is too large (" +
            Math.round(file.size / (1024 * 1024)) +
            " MB). Maximum is 25 MB. Please try a clip of 10 minutes or less.",
            true
        );
        fileInput.value = "";
        return;
    }

    const btn = $("uploadBtn");
    if (activeRequestController || (btn && btn.disabled)) return;

    if (btn) { btn.disabled = true; btn.textContent = "Uploading..."; }

    let stageTimer = null;
    const controller = startRequestProgress("Uploading audio", () => {
        if (stageTimer) clearTimeout(stageTimer);
        if (btn) { btn.disabled = false; btn.textContent = "📎 Upload audio"; }
        fileInput.value = "";
    });
    stageTimer = setTimeout(() => {
        updateRequestStage("Transcribing. This can take up to a minute for longer clips.");
    }, 2000);

    try {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("language", $("lang") ? $("lang").value : "en");

        let response;
        try {
            response = await fetch(API_URL + "/transcribe", {
                method: "POST",
                body: formData,
                signal: controller.signal
            });
        } catch (err) {
            if (err && err.name === "AbortError") throw err;
            throw new Error(
                "Cannot connect to the backend. Please check whether the server is running."
            );
        }

        let data;
        const ct = response.headers.get("content-type") || "";
        if (ct.includes("application/json")) {
            data = await response.json();
        } else {
            data = await response.text();
        }

        if (!response.ok) {
            const detail = typeof data === "object"
                ? data.detail || data.error
                : data;
            throw new Error(detail || "The server returned an error.");
        }

        segments = data.segments || [];
        transcript = data.text || segments.map(s => s.text).join(" ");

        updateTranscript();

        if (segments.length > 0) {
            showSegmentView();
        } else {
            showTextView();
        }

        stopRequestProgress();
        setStatus(
            "Audio transcribed: " + segments.length +
            (segments.length === 1 ? " segment." : " segments.")
        );

        fileInput.value = "";

    } catch (error) {
        if (error && error.name === "AbortError") return;
        stopRequestProgress();
        setStatus("Upload failed: " + error.message, true);
    } finally {
        if (stageTimer) clearTimeout(stageTimer);
        stopRequestProgress();
        if (btn) { btn.disabled = false; btn.textContent = "📎 Upload audio"; }
    }
}


/* ==========================================
   API CONNECTION - NO AUTHENTICATION
   ========================================== */

async function requestJSON(path, options = {}) {
    let response;

    try {
        response = await fetch(API_URL + path, {
            ...options,
            headers: {
                ...(options.headers || {})
            }
        });

    } catch (error) {
        if (error && error.name === "AbortError") throw error;
        throw new Error(
            "Cannot connect to the backend. Please check whether the server is running."
        );
    }

    const contentType =
        response.headers.get("content-type") || "";

    let data;

    if (contentType.includes("application/json")) {
        data = await response.json();
    } else {
        data = await response.text();
    }

    if (!response.ok) {
        const detail = typeof data === "object"
            ? data.detail || data.error
            : data;

        throw new Error(
            detail || "The server returned an error."
        );
    }

    return data;
}

function postJSON(path, body, options = {}) {
    return requestJSON(path, {
        ...options,
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(options.headers || {})
        },
        body: JSON.stringify(body)
    });
}


/* ==========================================
   GENERATE AI STUDY NOTES
   ========================================== */

async function makeNotes() {
    syncTranscriptFromEditor();

    if (transcript.trim().length < 20) {
        setStatus(
            "Please enter a lecture of at least 20 characters.",
            true
        );
        return;
    }

    const button = $("notesBtn");
    const regenBtn = $("regenerateNotesBtn");
    if (activeRequestController || (button && button.disabled)) return;

    const resetButtons = () => {
        if (button) {
            button.disabled = false;
            button.textContent = "✦ Generate study notes";
        }
        if (regenBtn) {
            regenBtn.disabled = false;
            regenBtn.textContent = "Regenerate";
        }
    };

    if (button) {
        button.disabled = true;
        button.textContent = "Generating...";
    }
    if (regenBtn) {
        regenBtn.disabled = true;
        regenBtn.textContent = "Regenerating...";
    }

    const controller = startRequestProgress("Generating notes", resetButtons);

    try {
        const data = await postJSON("/api/notes", {
            transcript: transcript,
            segments: segments.length > 0 ? segments : null,
            detail: noteDetailLevel
        }, { signal: controller.signal });

        lastNotes = data;

        renderNotes(data);
        renderRevision(data.questions || []);
        if (viewMode === "segments") {
            renderSegmentView();
        }

        stopRequestProgress();
        setStatus(
            "Your notes and practice questions are ready."
        );

    } catch (error) {
        if (error && error.name === "AbortError") return;
        stopRequestProgress();
        if (!lastNotes) {
            $("notesContent").className = "note-placeholder";
            $("notesContent").textContent =
                "Could not generate notes: " + error.message;
        }
        setStatus(error.message, true);

    } finally {
        stopRequestProgress();
        resetButtons();
    }
}


/* ==========================================
   DISPLAY AI NOTES
   ========================================== */

function toggleNotesSection(header) {
    const section = header?.closest(".notes-collapsible");
    if (!section) return;
    const isOpen = section.classList.toggle("open");
    header.setAttribute("aria-expanded", String(isOpen));
}

function renderCollapsibleSection(title, bodyHTML, options = {}) {
    const {
        open = false,
        count = null,
        chipHTML = "",
        extraClass = ""
    } = options;

    const countHTML = count !== null
        ? `<span class="notes-count">${Number(count)}</span>`
        : "";

    return `
        <div class="notes-collapsible${open ? " open" : ""}${extraClass ? " " + extraClass : ""}">
            <div class="notes-collapse-header"
                role="button"
                tabindex="0"
                aria-expanded="${open ? "true" : "false"}"
                onclick="toggleNotesSection(this)"
                onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();toggleNotesSection(this);}">
                <span class="notes-collapse-title">
                    <span class="collapse-chevron" aria-hidden="true">▸</span>
                    <span>${escapeHTML(title)}</span>
                    ${countHTML}
                </span>
                ${chipHTML}
            </div>
            <div class="notes-collapse-body">
                ${bodyHTML}
            </div>
        </div>
    `;
}

function renderNotes(data) {
    const concepts = Array.isArray(data.key_concepts) ? data.key_concepts : [];
    const sections = Array.isArray(data.notes) ? data.notes : [];
    const revisitMoments = Array.isArray(data.revisit_moments)
        ? data.revisit_moments.filter(m =>
            m && (parseStartSec(m.start_sec) !== null || String(m.reason || "").trim())
        )
        : [];

    let html = `
        <div class="notes-overview">
            <h3 class="notes-main-title">${escapeHTML(data.title || "Lecture notes")}</h3>
            <p class="notes-summary">${escapeHTML(data.summary || "")}</p>
            ${renderFeedbackBar("summary", data.summary || data.title || "summary")}
        </div>
    `;

    const conceptsHTML = concepts.length > 0
        ? `<div class="concepts-list">${concepts.map(item => `
            <div class="concept">
                <b>${escapeHTML(item.term)}</b>${renderTimeChip(item.start_sec, item.term)} —
                ${escapeHTML(item.meaning)}
            </div>
        `).join("")}</div>`
        : `<div class="revisit-reason">No key concepts extracted.</div>`;

    html += renderCollapsibleSection("Key concepts", conceptsHTML, {
        open: true,
        count: concepts.length
    });

    sections.forEach(section => {
        const points = Array.isArray(section.points) ? section.points : [];
        const pointsHTML = `<ul>${points.map(point => `<li>${escapeHTML(point)}</li>`).join("")}</ul>`;
        html += renderCollapsibleSection(section.heading || "Section", pointsHTML, {
            open: false,
            chipHTML: renderTimeChip(section.start_sec, "", true)
        });
    });

    if (revisitMoments.length > 0) {
        const revisitHTML = `<div class="revisit-list">${revisitMoments.map(moment => `
            <div class="revisit-item">
                ${renderTimeChip(moment.start_sec)}
                <span class="revisit-reason">${escapeHTML(moment.reason || "")}</span>
            </div>
        `).join("")}</div>`;

        html += renderCollapsibleSection("Worth revisiting", revisitHTML, {
            open: false,
            count: revisitMoments.length,
            extraClass: "revisit-section"
        });
    }

    $("notesContent").className = "notes-content";
    $("notesContent").innerHTML = html;
    updateRegenerateButton(true);
}


/* ==========================================
   REVISION QUESTIONS
   ========================================== */

function renderRevision(questions) {
    if (!questions || questions.length === 0) {
        $("revisionContent").className = "note-placeholder";

        $("revisionContent").textContent =
            "No practice questions were returned. Try generating notes again.";

        return;
    }

    $("revisionContent").className = "notes-content";

    $("revisionContent").innerHTML = questions.map((item, index) => `
        <div class="question">
            <div class="question-head">
                <b>Q${index + 1}. ${escapeHTML(item.q)}</b>
                ${renderTimeChip(item.start_sec)}
            </div>
            <button type="button" class="answer-toggle-btn" onclick="toggleAnswer(this)">
                Show / hide answer
            </button>
            <div class="answer">
                ${escapeHTML(item.a)}
            </div>
            ${renderFeedbackBar("revision", `${index}:${item.q || ""}`)}
        </div>
    `).join("");
}

function toggleAnswer(button) {
    const answer = button.nextElementSibling;

    answer.style.display =
        answer.style.display === "block" ? "none" : "block";
}


/* ==========================================
   ASK YOUR LECTURE
   ========================================== */

function toggleAskMic() {
    if (askListening) {
        stopAskMic();
        return;
    }

    const SpeechRecognition =
        window.SpeechRecognition ||
        window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
        setStatus(
            "Speech recognition is not supported. Please use Google Chrome.",
            true
        );
        return;
    }

    const btn = $("askMicBtn");
    let askError = false;

    askRecognition = new SpeechRecognition();
    askRecognition.continuous = false;
    askRecognition.interimResults = true;
    askRecognition.lang = $("lang") ? $("lang").value : "en-US";

    askRecognition.onresult = event => {
        let finalQuestion = "";
        let interim = "";

        for (let i = 0; i < event.results.length; i++) {
            const spokenText = event.results[i][0].transcript.trim();
            if (!spokenText) continue;
            if (event.results[i].isFinal) {
                finalQuestion += (finalQuestion ? " " : "") + spokenText;
            } else {
                interim += (interim ? " " : "") + spokenText;
            }
        }

        $("questionInput").value = [finalQuestion, interim]
            .filter(Boolean)
            .join(" ");
    };

    askRecognition.onerror = event => {
        askError = true;
        askListening = false;
        if (btn) btn.classList.remove("listening");
        askRecognition = null;
        if (event.error !== "aborted" && event.error !== "no-speech") {
            setStatus("Voice question issue: " + event.error, true);
        }
    };

    askRecognition.onend = () => {
        askListening = false;
        if (btn) btn.classList.remove("listening");
        askRecognition = null;

        const spoken = $("questionInput").value.trim();
        if (!askError && spoken) {
            ask();
        }
    };

    try {
        askRecognition.start();
        askListening = true;
        if (btn) btn.classList.add("listening");
    } catch (error) {
        askListening = false;
        askRecognition = null;
        if (btn) btn.classList.remove("listening");
        setStatus("Could not start voice input: " + error.message, true);
    }
}

function stopAskMic() {
    askListening = false;
    const btn = $("askMicBtn");
    if (btn) btn.classList.remove("listening");

    if (askRecognition) {
        try {
            askRecognition.stop();
        } catch (_) {
            // Ignore stop errors if recognition already ended.
        }
        askRecognition = null;
    }
}

function renderAskCitations(citations) {
    if (!Array.isArray(citations) || citations.length === 0) {
        return "";
    }

    const items = citations
        .slice(0, 3)
        .map(cite => {
            if (!cite || typeof cite !== "object") return "";
            const snippet = String(cite.snippet || "").trim();
            const hasSec =
                cite.start_sec !== null &&
                cite.start_sec !== undefined &&
                !Number.isNaN(Number(cite.start_sec));

            if (!snippet && !hasSec) return "";

            if (hasSec) {
                const sec = Math.max(0, Math.round(Number(cite.start_sec)));
                const encodedSnippet = encodeURIComponent(snippet);
                return `<div class="cite-item"><button type="button" class="cite-chip" onclick="jumpToSegment(${sec}, decodeURIComponent('${encodedSnippet}'))">[${escapeHTML(formatTime(sec))}]</button><span class="cite-snippet">"${escapeHTML(snippet)}"</span></div>`;
            }

            return `<div class="cite-item"><span class="cite-snippet">"${escapeHTML(snippet)}"</span></div>`;
        })
        .filter(Boolean)
        .join("");

    return items ? `<div class="citations">${items}</div>` : "";
}

async function ask() {
    syncTranscriptFromEditor();

    const question = $("questionInput").value.trim();

    if (!question) return;

    if (!transcript.trim()) {
        setStatus(
            "Add a lecture transcript before asking questions.",
            true
        );
        return;
    }

    const askBtn = $("askBtn");
    const askMicBtn = $("askMicBtn");
    if (activeRequestController || (askBtn && askBtn.disabled)) return;

    const resetAskButtons = () => {
        if (askBtn) {
            askBtn.disabled = false;
            askBtn.textContent = "Ask";
        }
        if (askMicBtn) {
            askMicBtn.disabled = false;
        }
    };

    if (askBtn) {
        askBtn.disabled = true;
        askBtn.textContent = "Asking...";
    }
    if (askMicBtn) {
        askMicBtn.disabled = true;
    }

    const chat = $("chat");

    chat.insertAdjacentHTML(
        "beforeend",
        `<div class="message user">${escapeHTML(question)}</div>`
    );

    $("questionInput").value = "";

    chat.insertAdjacentHTML(
        "beforeend",
        '<div class="message" id="thinking">Thinking...</div>'
    );

    chat.scrollTop = chat.scrollHeight;

    const controller = startRequestProgress("Thinking", () => {
        $("thinking")?.remove();
        resetAskButtons();
    });

    try {
        const data = await postJSON("/api/ask", {
            transcript: transcript,
            question: question,
            segments: segments
        }, { signal: controller.signal });

        $("thinking")?.remove();
        stopRequestProgress();
        setStatus("");

        const citationsHTML = renderAskCitations(data.citations);
        const answerText = data.answer || "No answer returned.";
        const qaKey = `${question}:${Date.now()}`;

        chat.insertAdjacentHTML(
            "beforeend",
            `<div class="message"><div>${escapeHTML(answerText)}</div>${citationsHTML}${renderFeedbackBar("qa", qaKey)}</div>`
        );

    } catch (error) {
        $("thinking")?.remove();
        if (error && error.name === "AbortError") return;
        stopRequestProgress();
        setStatus(error.message, true);

        chat.insertAdjacentHTML(
            "beforeend",
            `<div class="message">Sorry, I couldn't get an answer: ${escapeHTML(error.message)}</div>`
        );
    } finally {
        stopRequestProgress();
        resetAskButtons();
    }

    chat.scrollTop = chat.scrollHeight;
}


/* ==========================================
   MY LECTURES - STATUS AND DATE
   ========================================== */

function setLibraryStatus(message, isError = false) {
    $("libraryStatus").textContent = message;

    $("libraryStatus").style.color = isError
        ? "var(--danger)"
        : "var(--muted)";
}

function formatLectureDate(value) {
    if (!value) return "Date unavailable";

    const date = new Date(value);

    return Number.isNaN(date.getTime())
        ? value
        : date.toLocaleString();
}


/* ==========================================
   SAVE LECTURE
   ========================================== */

async function saveLecture() {
    syncTranscriptFromEditor();

    if (transcript.trim().length < 20) {
        setStatus(
            "Add a lecture transcript of at least 20 characters before saving.",
            true
        );
        return;
    }

    const title = $("lectureTitle").value.trim();

    if (!title) {
        $("lectureTitle").focus();

        setStatus(
            "Please enter a title for this lecture before saving.",
            true
        );

        return;
    }

    const button = $("saveLectureBtn");

    button.disabled = true;
    button.textContent = "Saving...";

    try {
        const result = await postJSON("/api/lectures", {
            title: title,
            transcript: transcript,
            notes: lastNotes,
            segments: segments.length > 0 ? segments : null
        });

        setStatus(
            "Lecture saved successfully: " + result.title
        );

        setLibraryStatus("Your lecture was saved.");

        $("lectureTitle").value = "";

        await loadLectures();

    } catch (error) {
        setStatus(
            "Could not save lecture: " + error.message,
            true
        );

        setLibraryStatus(error.message, true);

    } finally {
        button.disabled = false;
        button.textContent = "▣ Save lecture";
    }
}


/* ==========================================
   LOAD ALL SAVED LECTURES
   ========================================== */

async function loadLectures() {
    const list = $("lectureList");

    list.innerHTML =
        '<div class="empty-library">Loading saved lectures...</div>';

    try {
        const data = await requestJSON("/api/lectures");

        const lectures = Array.isArray(data)
            ? data
            : (data.lectures || []);

        if (!Array.isArray(lectures) || lectures.length === 0) {
            list.innerHTML = `
                <div class="empty-library">
                    No saved lectures yet. Add a transcript and select Save lecture.
                </div>
            `;

            setLibraryStatus("0 saved lectures.");

            return;
        }

        list.innerHTML = lectures.map(lecture => `
            <div class="lecture-item">
                <div>
                    <strong>${escapeHTML(lecture.title)}</strong>

                    <small>
                        Saved: ${escapeHTML(formatLectureDate(lecture.created_at))}
                        · ID: ${Number(lecture.id)}
                    </small>
                </div>

                <div class="lecture-actions">
                    <button class="btn primary"
                        onclick="openLecture(${Number(lecture.id)})">
                        Open
                    </button>

                    <button class="btn danger"
                        onclick="deleteLecture(${Number(lecture.id)})">
                        Delete
                    </button>
                </div>
            </div>
        `).join("");

        setLibraryStatus(
            lectures.length +
            (lectures.length === 1
                ? " saved lecture."
                : " saved lectures.")
        );

    } catch (error) {
        list.innerHTML = `
            <div class="empty-library">
                Could not load saved lectures. Please try again.
            </div>
        `;

        setLibraryStatus(error.message, true);
    }
}


/* ==========================================
   OPEN A SAVED LECTURE
   ========================================== */

async function openLecture(id) {
    try {
        const lecture = await requestJSON(
            "/api/lectures/" + encodeURIComponent(id)
        );

        if (listening) stopMic();

        transcript = lecture.transcript || "";
        lastNotes = lecture.notes || null;
        segments = lecture.segments || [];

        updateTranscript();

        $("lectureTitle").value = lecture.title || "";

        if (segments.length > 0) {
            showSegmentView();
        } else {
            showTextView();
        }

        if (lastNotes) {
            renderNotes(lastNotes);
            renderRevision(lastNotes.questions || []);

        } else {
            updateRegenerateButton(false);
            $("notesContent").className = "note-placeholder";

            $("notesContent").innerHTML = `
                <div><span>✧</span>No saved AI notes for this lecture yet.</div>
            `;

            $("revisionContent").className = "note-placeholder";

            $("revisionContent").innerHTML = `
                <div><span>◈</span>No saved revision questions for this lecture.</div>
            `;
        }

        $("chat").innerHTML = `
            <div class="message">
                Saved lecture loaded. Ask a question about this lecture.
            </div>
        `;

        $("questionInput").value = "";

        setStatus("Opened saved lecture: " + lecture.title);

        scrollToSection("capture");

    } catch (error) {
        setLibraryStatus(
            "Could not open lecture: " + error.message,
            true
        );
    }
}


/* ==========================================
   DELETE A SAVED LECTURE
   ========================================== */

async function deleteLecture(id) {
    const confirmed = confirm(
        "Delete this saved lecture permanently?"
    );

    if (!confirmed) return;

    try {
        await requestJSON(
            "/api/lectures/" + encodeURIComponent(id),
            { method: "DELETE" }
        );

        setLibraryStatus("Lecture deleted successfully.");

        await loadLectures();

    } catch (error) {
        setLibraryStatus(
            "Could not delete lecture: " + error.message,
            true
        );
    }
}


/* ==========================================
   PAGE STARTUP - DIRECT DASHBOARD
   ========================================== */

document.addEventListener("DOMContentLoaded", () => {
    loadLectures();
    initGuidedTour();
});


/* ==========================================
   ACTIVE SIDEBAR NAVIGATION
   ========================================== */

const navButtons = document.querySelectorAll(".nav button");

const navSections = [
    "capture",
    "notes",
    "ask",
    "revise",
    "library"
];

let isScrollSpyPaused = false;
let scrollSpyResumeTimer = null;

function setActiveNavSection(sectionId) {
    navButtons.forEach(button => {
        button.classList.toggle("active", button.dataset.section === sectionId);
    });
}

function resumeScrollSpy() {
    isScrollSpyPaused = false;
    if (scrollSpyResumeTimer !== null) {
        clearTimeout(scrollSpyResumeTimer);
        scrollSpyResumeTimer = null;
    }
    window.removeEventListener("scrollend", resumeScrollSpy);
}

function pauseScrollSpy() {
    resumeScrollSpy();
    isScrollSpyPaused = true;
    window.addEventListener("scrollend", resumeScrollSpy, { once: true });
    scrollSpyResumeTimer = setTimeout(resumeScrollSpy, 700);
}

function updateActiveNavigation() {
    if (isScrollSpyPaused) return;

    const scrollTop = window.scrollY || document.documentElement.scrollTop;
    const isAtBottom =
        scrollTop > 0 &&
        scrollTop + window.innerHeight >=
            document.documentElement.scrollHeight - 8;

    let currentSection = "home";

    if (isAtBottom) {
        currentSection = "library";
    } else {
        navSections.forEach(sectionId => {
            const section = document.getElementById(sectionId);

            if (section) {
                const position = section.getBoundingClientRect().top;

                if (position <= 180) {
                    currentSection = sectionId;
                }
            }
        });
    }

    setActiveNavSection(currentSection);
}

window.addEventListener("scroll", updateActiveNavigation);

navButtons.forEach(button => {
    button.addEventListener("click", () => {
        const sectionId = button.dataset.section;
        if (!sectionId || sectionId === "settings") return;

        setActiveNavSection(sectionId);
        pauseScrollSpy();
    });
});


/* ==========================================
   THEME TOGGLE
   ========================================== */

const THEME_STORAGE_KEY = "lecyra-theme";

function getPreferredTheme() {
    try {
        const saved = localStorage.getItem(THEME_STORAGE_KEY);
        if (saved === "light" || saved === "dark") {
            return saved;
        }
    } catch (error) {
        // Ignore storage errors (e.g. private browsing)
    }

    if (
        window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: dark)").matches
    ) {
        return "dark";
    }

    return "light";
}

function applyTheme(theme) {
    const resolved = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", resolved);

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
        themeMeta.setAttribute(
            "content",
            resolved === "dark" ? "#08070D" : "#1B1748"
        );
    }

    const isDark = resolved === "dark";
    ["themeToggle", "settingsThemeToggle"].forEach(id => {
        const toggleBtn = $(id);
        if (!toggleBtn) return;
        toggleBtn.setAttribute("aria-pressed", String(isDark));
        toggleBtn.setAttribute(
            "aria-label",
            isDark ? "Switch to light mode" : "Switch to dark mode"
        );
        toggleBtn.setAttribute(
            "title",
            isDark ? "Switch to light mode" : "Switch to dark mode"
        );
    });
}

function toggleTheme() {
    const current =
        document.documentElement.getAttribute("data-theme") ||
        getPreferredTheme();
    const nextTheme = current === "dark" ? "light" : "dark";
    applyTheme(nextTheme);

    try {
        localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch (error) {
        // Ignore storage errors
    }
}

if (window.matchMedia) {
    const colorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleSystemThemeChange = (event) => {
        try {
            if (localStorage.getItem(THEME_STORAGE_KEY)) {
                return;
            }
        } catch (error) {
            // Ignore storage errors
        }
        applyTheme(event.matches ? "dark" : "light");
    };

    if (colorSchemeQuery.addEventListener) {
        colorSchemeQuery.addEventListener("change", handleSystemThemeChange);
    } else if (colorSchemeQuery.addListener) {
        colorSchemeQuery.addListener(handleSystemThemeChange);
    }
}


/* ==========================================
   INITIALIZATION
   ========================================== */

applyTheme(document.documentElement.getAttribute("data-theme") || getPreferredTheme());
updateToggleViewBtn();


/* ==========================================
   SETTINGS MODAL
   ========================================== */

let settingsLastFocused = null;

function getModalFocusable(container) {
    return Array.from(
        container.querySelectorAll(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
    ).filter(el => isElementVisible(el));
}

function handleSettingsKeydown(event) {
    if (event.key === "Escape") {
        event.preventDefault();
        closeSettings();
        return;
    }

    if (event.key === "Tab") {
        const modal = $("settingsModal");
        if (!modal) return;
        const focusable = getModalFocusable(modal);
        if (focusable.length === 0) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }
}

function openSettings() {
    const backdrop = $("settingsBackdrop");
    if (!backdrop) return;

    const fbStatus = $("settingsFeedbackStatus");
    if (fbStatus) {
        const count = loadFeedbackList().length;
        fbStatus.textContent = count > 0
            ? `${count} saved feedback ${count === 1 ? "item" : "items"} on this device.`
            : "No saved feedback yet.";
    }

    settingsLastFocused = document.activeElement;
    backdrop.classList.add("open");
    backdrop.setAttribute("aria-hidden", "false");
    document.addEventListener("keydown", handleSettingsKeydown);

    const closeBtn = $("settingsCloseBtn");
    if (closeBtn) {
        closeBtn.focus();
    }
}

function closeSettings() {
    const backdrop = $("settingsBackdrop");
    if (!backdrop || !backdrop.classList.contains("open")) return;

    backdrop.classList.remove("open");
    backdrop.setAttribute("aria-hidden", "true");
    document.removeEventListener("keydown", handleSettingsKeydown);

    if (settingsLastFocused && document.contains(settingsLastFocused)) {
        settingsLastFocused.focus();
    }
    settingsLastFocused = null;
}

function replayTourFromSettings() {
    closeSettings();
    startTour();
}

const settingsBackdropEl = $("settingsBackdrop");
if (settingsBackdropEl) {
    settingsBackdropEl.addEventListener("click", event => {
        if (event.target === settingsBackdropEl) {
            closeSettings();
        }
    });
}


/* ==========================================
   GUIDED TOUR
   ========================================== */

const TOUR_STORAGE_KEY = "lecyra-tour-done";

const TOUR_STEPS = [
    {
        title: "Welcome to Lecyra AI",
        body: "Turn any lecture into structured notes, timestamped answers, and practice questions. Take a quick tour of the workspace.",
        getTarget: () => null
    },
    {
        title: "Capture your lecture",
        body: "Record live with your microphone, upload an audio file, or insert the demo lecture to try everything right away.",
        getTarget: () => document.querySelector("#capture .record-card")
    },
    {
        title: "Transcript & timestamp view",
        body: "Edit, type, or paste your lecture text here. Switch to the timestamp view anytime to jump through spoken segments.",
        getTarget: () => document.querySelector(".workspace .section-card:first-child")
    },
    {
        title: "Generate study notes",
        body: "When your transcript is ready, click here to create a structured summary, key concepts, and revision questions.",
        getTarget: () => $("notesBtn")
    },
    {
        title: "Smart notes",
        body: "Browse your lecture summary, collapsible sections, and clickable [mm:ss] chips that jump straight to that moment.",
        getTarget: () => $("notes")
    },
    {
        title: "Ask your lecture",
        body: "Type a question or use the mic button to dictate. Answers stay grounded in your lecture and cite timestamps.",
        getTarget: () => $("ask")
    },
    {
        title: "Revision room",
        body: "Review AI-generated practice questions and reveal answers whenever you are ready to test your understanding.",
        getTarget: () => $("revise")
    },
    {
        title: "What this can get wrong",
        bullets: [
            "Transcripts can mishear words, especially names and technical terms.",
            "Timestamps are approximate.",
            "Answers come only from the lecture text, and if it is not covered the app says so.",
            "Check important points against the audio."
        ],
        getTarget: () => null
    }
];

let tourIndex = 0;
let tourActive = false;
let tourLastFocused = null;
let tourRepositionRaf = null;
let tourScrollTimer = null;

function prefersReducedMotion() {
    return (
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
}

function isElementVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") {
        return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
}

function markTourDone() {
    try {
        localStorage.setItem(TOUR_STORAGE_KEY, "1");
    } catch (error) {
        // Ignore storage errors (e.g. private browsing)
    }
}

function isTourDone() {
    try {
        return Boolean(localStorage.getItem(TOUR_STORAGE_KEY));
    } catch (error) {
        return false;
    }
}

function positionTourStep() {
    if (!tourActive) return;

    const overlay = $("tourOverlay");
    const spotlight = $("tourSpotlight");
    const tooltip = $("tourTooltip");
    if (!overlay || !spotlight || !tooltip) return;

    const step = TOUR_STEPS[tourIndex];
    const target = step ? step.getTarget() : null;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 16;

    if (!target || !isElementVisible(target)) {
        overlay.classList.add("is-centered");
        const tipRect = tooltip.getBoundingClientRect();
        const left = Math.max(margin, Math.round((vw - tipRect.width) / 2));
        const top = Math.max(margin, Math.round((vh - tipRect.height) / 2));
        tooltip.style.left = left + "px";
        tooltip.style.top = top + "px";
        return;
    }

    overlay.classList.remove("is-centered");

    const rect = target.getBoundingClientRect();
    const pad = 8;
    const spotTop = Math.max(4, Math.round(rect.top - pad));
    const spotBottom = Math.min(vh - 4, Math.round(rect.bottom + pad));
    const spotLeft = Math.max(4, Math.round(rect.left - pad));
    const spotWidth = Math.max(
        0,
        Math.min(vw - spotLeft - 4, Math.round(rect.width + pad * 2))
    );
    const spotHeight = Math.max(0, spotBottom - spotTop);

    spotlight.style.top = spotTop + "px";
    spotlight.style.left = spotLeft + "px";
    spotlight.style.width = spotWidth + "px";
    spotlight.style.height = spotHeight + "px";

    const tipRect = tooltip.getBoundingClientRect();
    const gap = 14;
    let tipLeft = Math.round(spotLeft + (spotWidth - tipRect.width) / 2);
    tipLeft = Math.max(margin, Math.min(vw - tipRect.width - margin, tipLeft));

    let tipTop;
    const spaceBelow = vh - (spotTop + spotHeight + gap + margin);
    const spaceAbove = spotTop - gap - margin;

    if (spaceBelow >= tipRect.height) {
        tipTop = spotTop + spotHeight + gap;
    } else if (spaceAbove >= tipRect.height) {
        tipTop = spotTop - gap - tipRect.height;
    } else {
        tipTop = Math.max(
            margin,
            Math.min(vh - tipRect.height - margin, spotTop + spotHeight + gap)
        );
    }

    tooltip.style.left = tipLeft + "px";
    tooltip.style.top = Math.round(tipTop) + "px";
}

function scheduleTourReposition() {
    if (!tourActive) return;
    if (tourRepositionRaf) {
        cancelAnimationFrame(tourRepositionRaf);
    }
    tourRepositionRaf = requestAnimationFrame(() => {
        tourRepositionRaf = null;
        positionTourStep();
    });
}

function showTourStep(index) {
    if (index < 0 || index >= TOUR_STEPS.length) return;
    tourIndex = index;

    const step = TOUR_STEPS[tourIndex];
    const stepCount = $("tourStepCount");
    const title = $("tourTitle");
    const body = $("tourBody");
    const backBtn = $("tourBackBtn");
    const nextBtn = $("tourNextBtn");

    if (stepCount) {
        stepCount.textContent = `Step ${tourIndex + 1} of ${TOUR_STEPS.length}`;
    }
    if (title) title.textContent = step.title;
    if (body) {
        if (Array.isArray(step.bullets)) {
            body.innerHTML = `<ul class="expectations-list">${step.bullets
                .map(item => `<li>${escapeHTML(item)}</li>`)
                .join("")}</ul>`;
        } else {
            body.textContent = step.body || "";
        }
    }

    if (backBtn) {
        backBtn.disabled = tourIndex === 0;
    }

    const isLast = tourIndex === TOUR_STEPS.length - 1;
    if (nextBtn) {
        nextBtn.textContent = isLast ? "Finish" : "Next";
        nextBtn.setAttribute(
            "aria-label",
            isLast ? "Finish guided tour" : "Next step"
        );
    }

    const target = step.getTarget();
    if (target && isElementVisible(target)) {
        target.scrollIntoView({
            behavior: prefersReducedMotion() ? "auto" : "smooth",
            block: "center",
            inline: "nearest"
        });
    }

    positionTourStep();
    scheduleTourReposition();

    if (tourScrollTimer) {
        clearTimeout(tourScrollTimer);
    }
    if (target && isElementVisible(target) && !prefersReducedMotion()) {
        window.addEventListener("scrollend", positionTourStep, { once: true });
        tourScrollTimer = setTimeout(positionTourStep, 450);
    }

    if (nextBtn) {
        nextBtn.focus({ preventScroll: true });
    }
}

function handleTourKeydown(event) {
    if (!tourActive) return;

    if (event.key === "Escape") {
        event.preventDefault();
        endTour();
        return;
    }

    if (event.key === "Tab") {
        const tooltip = $("tourTooltip");
        if (!tooltip) return;
        const focusable = getModalFocusable(tooltip);
        if (focusable.length === 0) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }
}

function startTour() {
    const overlay = $("tourOverlay");
    if (!overlay) return;

    closeSettings();
    tourLastFocused = document.activeElement;
    tourActive = true;

    overlay.classList.add("open");
    overlay.setAttribute("aria-hidden", "false");

    window.addEventListener("resize", scheduleTourReposition);
    window.addEventListener("scroll", scheduleTourReposition, true);
    document.addEventListener("keydown", handleTourKeydown);

    showTourStep(0);
}

function endTour() {
    const overlay = $("tourOverlay");
    if (!overlay || !tourActive) return;

    tourActive = false;
    markTourDone();

    overlay.classList.remove("open", "is-centered");
    overlay.setAttribute("aria-hidden", "true");

    window.removeEventListener("resize", scheduleTourReposition);
    window.removeEventListener("scroll", scheduleTourReposition, true);
    document.removeEventListener("keydown", handleTourKeydown);

    if (tourRepositionRaf) {
        cancelAnimationFrame(tourRepositionRaf);
        tourRepositionRaf = null;
    }
    if (tourScrollTimer) {
        clearTimeout(tourScrollTimer);
        tourScrollTimer = null;
    }

    if (tourLastFocused && document.contains(tourLastFocused)) {
        tourLastFocused.focus({ preventScroll: true });
    }
    tourLastFocused = null;
}

function initGuidedTour() {
    const skipBtn = $("tourSkipBtn");
    const backBtn = $("tourBackBtn");
    const nextBtn = $("tourNextBtn");

    if (skipBtn) {
        skipBtn.addEventListener("click", endTour);
    }
    if (backBtn) {
        backBtn.addEventListener("click", () => {
            if (tourIndex > 0) {
                showTourStep(tourIndex - 1);
            }
        });
    }
    if (nextBtn) {
        nextBtn.addEventListener("click", () => {
            if (tourIndex < TOUR_STEPS.length - 1) {
                showTourStep(tourIndex + 1);
            } else {
                endTour();
            }
        });
    }

    if (!isTourDone()) {
        requestAnimationFrame(() => {
            startTour();
        });
    }
}

/* ==========================================
   AI OUTPUT FEEDBACK (LOCAL ONLY)
   ========================================== */

const FEEDBACK_STORAGE_KEY = "lecyra-feedback";
const FEEDBACK_REASONS = [
    "Wrong fact",
    "Misheard word",
    "Not in lecture",
    "Unclear",
    "Other"
];

function hashFeedbackKey(value) {
    let hash = 5381;
    const str = String(value || "");
    for (let i = 0; i < str.length; i++) {
        hash = ((hash << 5) + hash + str.charCodeAt(i)) >>> 0;
    }
    return hash.toString(36);
}

function getCurrentLectureTitle() {
    const inputTitle = ($("lectureTitle")?.value || "").trim();
    if (inputTitle) return inputTitle;
    const notesTitle = (typeof lastNotes === "object" && lastNotes && lastNotes.title)
        ? String(lastNotes.title).trim()
        : "";
    return notesTitle || "Untitled lecture";
}

function loadFeedbackList() {
    try {
        const raw = localStorage.getItem(FEEDBACK_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
        return [];
    }
}

function saveFeedbackList(list) {
    try {
        localStorage.setItem(FEEDBACK_STORAGE_KEY, JSON.stringify(list));
        return true;
    } catch (error) {
        return false;
    }
}

function upsertFeedbackItem(item) {
    const list = loadFeedbackList();
    const idx = list.findIndex(entry => entry && entry.id === item.id);
    if (idx >= 0) {
        list[idx] = item;
    } else {
        list.push(item);
    }
    saveFeedbackList(list);
}

function renderFeedbackBar(type, key) {
    const lectureTitle = getCurrentLectureTitle();
    const id = `fb_${type}_${hashFeedbackKey(`${type}:${lectureTitle}:${key}`)}`;
    const existing = loadFeedbackList().find(entry => entry && entry.id === id);
    const upSelected = existing?.vote === "up";
    const downSelected = existing?.vote === "down";
    const existingReason = existing?.reason || "";
    const existingComment = existing?.comment || "";

    const reasonsHTML = FEEDBACK_REASONS.map(reason => {
        const isSelected = existingReason === reason;
        return `<button type="button" class="feedback-reason-btn${isSelected ? " selected" : ""}" data-reason="${escapeHTML(reason)}" aria-pressed="${isSelected}" onclick="selectFeedbackReason(this)">${escapeHTML(reason)}</button>`;
    }).join("");

    return `
        <div class="feedback-bar" data-feedback-id="${escapeHTML(id)}" data-feedback-type="${escapeHTML(type)}">
            <div class="feedback-controls">
                <button
                    type="button"
                    class="feedback-btn${upSelected ? " selected" : ""}"
                    data-vote="up"
                    aria-label="Thumbs up"
                    aria-pressed="${upSelected}"
                    onclick="handleFeedbackVote(this, 'up')">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M7 10v12"/>
                        <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>
                    </svg>
                </button>
                <button
                    type="button"
                    class="feedback-btn${downSelected ? " selected" : ""}"
                    data-vote="down"
                    aria-label="Thumbs down"
                    aria-pressed="${downSelected}"
                    onclick="handleFeedbackVote(this, 'down')">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M17 14V2"/>
                        <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/>
                    </svg>
                </button>
                <span class="feedback-thanks" aria-live="polite"></span>
            </div>
            <form class="feedback-form" hidden onsubmit="submitFeedbackForm(event, this)">
                <div class="feedback-reasons" role="group" aria-label="Reason for thumbs down">
                    ${reasonsHTML}
                </div>
                <div class="feedback-form-row">
                    <input
                        type="text"
                        class="feedback-input"
                        value="${escapeHTML(existingComment)}"
                        placeholder="Optional detail (one line)"
                        aria-label="Optional feedback comment">
                    <button type="submit" class="feedback-submit">Submit</button>
                </div>
            </form>
        </div>
    `;
}

function setFeedbackBarVoteState(bar, vote) {
    const upBtn = bar.querySelector('.feedback-btn[data-vote="up"]');
    const downBtn = bar.querySelector('.feedback-btn[data-vote="down"]');
    if (upBtn) {
        const active = vote === "up";
        upBtn.classList.toggle("selected", active);
        upBtn.setAttribute("aria-pressed", String(active));
    }
    if (downBtn) {
        const active = vote === "down";
        downBtn.classList.toggle("selected", active);
        downBtn.setAttribute("aria-pressed", String(active));
    }
}

function showFeedbackThanks(bar) {
    const thanksEl = bar.querySelector(".feedback-thanks");
    if (!thanksEl) return;
    thanksEl.textContent = "Thanks";
}

function handleFeedbackVote(button, vote) {
    const bar = button?.closest(".feedback-bar");
    if (!bar) return;

    const id = bar.dataset.feedbackId;
    const type = bar.dataset.feedbackType;
    const form = bar.querySelector(".feedback-form");

    if (vote === "up") {
        if (form) form.hidden = true;
        upsertFeedbackItem({
            id,
            type,
            vote: "up",
            reason: "",
            comment: "",
            lecture_title: getCurrentLectureTitle(),
            time: new Date().toISOString()
        });
        setFeedbackBarVoteState(bar, "up");
        showFeedbackThanks(bar);
        return;
    }

    if (form) {
        form.hidden = !form.hidden ? true : false;
        if (!form.hidden) {
            const input = form.querySelector(".feedback-input");
            if (input) input.focus();
        }
    }
}

function selectFeedbackReason(button) {
    const form = button?.closest(".feedback-form");
    if (!form) return;

    const wasSelected = button.classList.contains("selected");
    form.querySelectorAll(".feedback-reason-btn").forEach(btn => {
        btn.classList.remove("selected");
        btn.setAttribute("aria-pressed", "false");
    });

    if (!wasSelected) {
        button.classList.add("selected");
        button.setAttribute("aria-pressed", "true");
    }
}

function submitFeedbackForm(event, form) {
    event.preventDefault();
    const bar = form?.closest(".feedback-bar");
    if (!bar) return;

    const id = bar.dataset.feedbackId;
    const type = bar.dataset.feedbackType;
    const selectedReasonBtn = form.querySelector(".feedback-reason-btn.selected");
    const reason = selectedReasonBtn ? selectedReasonBtn.dataset.reason || "" : "";
    const input = form.querySelector(".feedback-input");
    const comment = input ? input.value.trim() : "";

    upsertFeedbackItem({
        id,
        type,
        vote: "down",
        reason,
        comment,
        lecture_title: getCurrentLectureTitle(),
        time: new Date().toISOString()
    });

    form.hidden = true;
    setFeedbackBarVoteState(bar, "down");
    showFeedbackThanks(bar);
}

function downloadFeedback() {
    const items = loadFeedbackList();
    const json = JSON.stringify(items, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "lecyra-feedback.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    const status = $("settingsFeedbackStatus");
    if (status) {
        status.textContent = `Downloaded ${items.length} feedback ${items.length === 1 ? "item" : "items"}.`;
    }
}

function clearFeedback() {
    try {
        localStorage.removeItem(FEEDBACK_STORAGE_KEY);
    } catch (error) {
        // Ignore storage errors (e.g. private browsing)
    }

    document.querySelectorAll(".feedback-bar").forEach(bar => {
        setFeedbackBarVoteState(bar, null);
        const thanksEl = bar.querySelector(".feedback-thanks");
        if (thanksEl) thanksEl.textContent = "";
        const form = bar.querySelector(".feedback-form");
        if (form) {
            form.hidden = true;
            form.querySelectorAll(".feedback-reason-btn").forEach(btn => {
                btn.classList.remove("selected");
                btn.setAttribute("aria-pressed", "false");
            });
            const input = form.querySelector(".feedback-input");
            if (input) input.value = "";
        }
    });

    const status = $("settingsFeedbackStatus");
    if (status) {
        status.textContent = "Feedback cleared from this device.";
    }
}

/* ==========================================
   SERVICE WORKER
   ========================================== */

if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js")
            .then(() => {
                console.log("Lecyra AI service worker registered");
            })
            .catch(error => {
                console.error(
                    "Service worker registration failed:",
                    error
                );
            });
    });
}
