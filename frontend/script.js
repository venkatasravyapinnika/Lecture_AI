
/* ==========================================
   LECTUREAI - FRONTEND JAVASCRIPT
   NO LOGIN / NO AUTHENTICATION
   ========================================== */

let recognition = null;
let listening = false;
let askRecognition = null;
let askListening = false;
let askHighlightTimer = null;
let transcript = "";
let lastNotes = null;
let segments = [];
let recordingStartTime = null;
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
    $("status").textContent = message;

    $("status").style.color = isError
        ? "var(--danger)"
        : "var(--muted)";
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

    syncTranscriptFromEditor();

    recognition = new SpeechRecognition();

    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = $("lang").value;

    recognition.onresult = event => {
        let interim = "";

        for (let i = event.resultIndex; i < event.results.length; i++) {
            const spokenText =
                event.results[i][0].transcript.trim();

            if (event.results[i].isFinal && spokenText) {
                const start_sec = recordingStartTime != null
                    ? Math.round((Date.now() - recordingStartTime) / 1000)
                    : null;
                segments.push({ start_sec, text: spokenText });
                transcript += (transcript ? " " : "") + spokenText;
            } else {
                interim += spokenText;
            }
        }

        updateTranscript();

        if (interim) {
            $("transcript").value =
                transcript + (transcript ? " " : "") + interim;
        }
    };

    recognition.onerror = event => {
        setStatus("Microphone issue: " + event.error, true);
    };

    recognition.onend = () => {
        if (listening && recognition) {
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
        $("micBtn").textContent = "■";

        $("recordState").textContent = "● LISTENING";
        $("recordState").style.color = "var(--danger)";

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
        recognition.onend = null;
        recognition.stop();
        recognition = null;
    }

    $("micBtn").classList.remove("recording");
    $("micBtn").textContent = "🎙";

    $("recordState").textContent = "● READY";
    $("recordState").style.color = "var(--green)";

    syncTranscriptFromEditor();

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
    lastNotes = null;
    segments = [];
    recordingStartTime = null;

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

function renderSegmentView() {
    const view = $("segmentView");
    if (!view) return;
    if (!segments || segments.length === 0) {
        view.textContent =
            "No timestamped segments yet. Use the microphone or upload an audio file.";
        return;
    }
    view.innerHTML = segments.map((seg, idx) =>
        `<div class="seg-line" data-index="${idx}" data-start-sec="${seg.start_sec ?? ""}"><span class="seg-time">[${escapeHTML(formatTime(seg.start_sec))}]</span>\u00a0${escapeHTML(seg.text)}</div>`
    ).join("");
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

function showSegmentView() {
    $("transcript").style.display = "none";
    const view = $("segmentView");
    if (view) view.style.display = "block";
    const btn = $("toggleViewBtn");
    if (btn) btn.textContent = "✏️ Edit as text";
    viewMode = "segments";
    renderSegmentView();
}

function showTextView() {
    $("transcript").style.display = "block";
    const view = $("segmentView");
    if (view) view.style.display = "none";
    const btn = $("toggleViewBtn");
    if (btn) btn.textContent = "📋 View timestamps";
    viewMode = "text";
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

    if (btn) { btn.disabled = true; btn.textContent = "Uploading..."; }
    setStatus("Uploading and transcribing audio — this may take a moment...");

    try {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("language", $("lang") ? $("lang").value : "en");

        let response;
        try {
            response = await fetch(API_URL + "/transcribe", {
                method: "POST",
                body: formData
            });
        } catch {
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
        }

        setStatus(
            "Audio transcribed: " + segments.length +
            (segments.length === 1 ? " segment." : " segments.")
        );

        fileInput.value = "";

    } catch (error) {
        setStatus("Upload failed: " + error.message, true);
    } finally {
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

    } catch {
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

function postJSON(path, body) {
    return requestJSON(path, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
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

    button.disabled = true;
    button.textContent = "Generating...";

    $("notesContent").className = "note-placeholder";

    $("notesContent").textContent =
        "Gemini is organizing your lecture into study materials...";

    setStatus("Sending transcript to Gemini...");

    try {
        const data = await postJSON("/api/notes", {
            transcript: transcript,
            segments: segments.length > 0 ? segments : null
        });

        lastNotes = data;

        renderNotes(data);
        renderRevision(data.questions || []);

        setStatus(
            "Your notes and practice questions are ready."
        );

    } catch (error) {
        $("notesContent").textContent =
            "Could not generate notes: " + error.message;

        setStatus(error.message, true);

    } finally {
        button.disabled = false;
        button.textContent = "✦ Generate study notes";
    }
}


/* ==========================================
   DISPLAY AI NOTES
   ========================================== */

function renderNotes(data) {
    let html = `
        <h3>${escapeHTML(data.title || "Lecture notes")}</h3>
        <p>${escapeHTML(data.summary || "")}</p>
        <h3>Key concepts</h3>
        <div>
    `;

    (data.key_concepts || []).forEach(item => {
        html += `
            <div class="concept">
                <b>${escapeHTML(item.term)}</b> —
                ${escapeHTML(item.meaning)}
            </div>
        `;
    });

    html += "</div>";

    (data.notes || []).forEach(section => {
        html += `
            <h3>${escapeHTML(section.heading)}</h3>
            <ul>
        `;

        (section.points || []).forEach(point => {
            html += `<li>${escapeHTML(point)}</li>`;
        });

        html += "</ul>";
    });

    $("notesContent").className = "notes-content";
    $("notesContent").innerHTML = html;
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
            <b>Q${index + 1}. ${escapeHTML(item.q)}</b>
            <br>
            <button type="button" onclick="toggleAnswer(this)">
                Show / hide answer
            </button>
            <div class="answer">
                ${escapeHTML(item.a)}
            </div>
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

    try {
        const data = await postJSON("/api/ask", {
            transcript: transcript,
            question: question,
            segments: segments
        });

        $("thinking")?.remove();

        const citationsHTML = renderAskCitations(data.citations);

        chat.insertAdjacentHTML(
            "beforeend",
            `<div class="message"><div>${escapeHTML(data.answer || "No answer returned.")}</div>${citationsHTML}</div>`
        );

    } catch (error) {
        $("thinking")?.remove();

        chat.insertAdjacentHTML(
            "beforeend",
            `<div class="message">Sorry, I couldn't get an answer: ${escapeHTML(error.message)}</div>`
        );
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

function updateActiveNavigation() {
    let currentSection = "home";

    navSections.forEach(sectionId => {
        const section = document.getElementById(sectionId);

        if (section) {
            const position = section.getBoundingClientRect().top;

            if (position <= 180) {
                currentSection = sectionId;
            }
        }
    });

    navButtons.forEach(button => {
        button.classList.remove("active");

        if (button.dataset.section === currentSection) {
            button.classList.add("active");
        }
    });
}

window.addEventListener("scroll", updateActiveNavigation);

navButtons.forEach(button => {
    button.addEventListener("click", () => {
        navButtons.forEach(btn => btn.classList.remove("active"));
        button.classList.add("active");
    });
});


/* ==========================================
   SERVICE WORKER
   ========================================== */

if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js")
            .then(() => {
                console.log("LectureAI service worker registered");
            })
            .catch(error => {
                console.error(
                    "Service worker registration failed:",
                    error
                );
            });
    });
}
