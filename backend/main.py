
import os
import json
import sqlite3
from pathlib import Path
from datetime import datetime, timezone

from fastapi import FastAPI, HTTPException, UploadFile, File, Form
from google.genai import types
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from dotenv import load_dotenv
from google import genai


# --------------------------------------------------
# CONFIGURATION
# --------------------------------------------------

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

API_KEY = os.getenv("GEMINI_API_KEY")
MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")

if not API_KEY:
    raise RuntimeError(
        "GEMINI_API_KEY is missing from backend/.env"
    )

client = genai.Client(api_key=API_KEY)

DB_PATH = BASE_DIR / "lectures.db"


# --------------------------------------------------
# DATABASE
# --------------------------------------------------

def get_connection():
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def create_database():

    with get_connection() as conn:

        conn.execute("""
            CREATE TABLE IF NOT EXISTS lectures (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                transcript TEXT NOT NULL,
                notes TEXT,
                created_at TEXT NOT NULL
            )
        """)

        # Preserve compatibility with an older database
        # that already has a user_id column.
        lecture_columns = [
            row["name"]
            for row in conn.execute(
                "PRAGMA table_info(lectures)"
            ).fetchall()
        ]

        if "user_id" not in lecture_columns:
            conn.execute("""
                ALTER TABLE lectures
                ADD COLUMN user_id INTEGER
            """)

        if "segments" not in lecture_columns:
            conn.execute("""
                ALTER TABLE lectures
                ADD COLUMN segments TEXT
            """)

        conn.commit()


create_database()


# --------------------------------------------------
# FASTAPI APP
# --------------------------------------------------

app = FastAPI(title="AI Lecture Companion API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# --------------------------------------------------
# REQUEST MODELS
# --------------------------------------------------

class NotesRequest(BaseModel):
    transcript: str
    segments: list | None = None   # [{start_sec, text}] from the frontend
    detail: str | None = "standard"


class AskRequest(BaseModel):
    transcript: str
    question: str
    segments: list | None = None   # [{start_sec, text}] from the frontend


class SaveLectureRequest(BaseModel):
    title: str
    transcript: str
    notes: dict | None = None
    segments: list | None = None


# --------------------------------------------------
# GEMINI HELPER
# --------------------------------------------------

def generate_json(prompt):

    try:

        response = client.models.generate_content(
            model=MODEL,
            contents=prompt,
            config={
                "response_mime_type": "application/json"
            }
        )

        return json.loads(response.text)

    except Exception as error:

        print("Gemini error:", error)

        raise HTTPException(
            status_code=502,
            detail="Unable to generate a response from Gemini. Please try again."
        )


# --------------------------------------------------
# BASIC ROUTES
# --------------------------------------------------

@app.get("/")
def home():

    return {
        "message": "AI Lecture Companion backend is running."
    }


@app.get("/health")
def health():

    return {
        "status": "healthy"
    }


def _format_transcript_block(transcript: str, segments: list | None) -> tuple[str, bool]:
    """Build a [mm:ss]-prefixed transcript block and report whether timestamps exist."""
    if not segments:
        return transcript, False

    lines = []
    has_timestamps = False
    for seg in segments:
        if not isinstance(seg, dict):
            continue
        sec = seg.get("start_sec")
        if isinstance(sec, (int, float)) and not isinstance(sec, bool) and sec >= 0:
            has_timestamps = True
            total_sec = int(sec)
            label = f"[{total_sec // 60:02d}:{total_sec % 60:02d}]"
        else:
            label = "[--:--]"
        text = str(seg.get("text", "")).strip()
        if text:
            lines.append(f"{label} {text}")

    if not lines:
        return transcript, False
    return "\n".join(lines), has_timestamps


# --------------------------------------------------
# GENERATE STUDY NOTES
# --------------------------------------------------

@app.post("/api/notes")
def generate_notes(request: NotesRequest):

    if len(request.transcript.strip()) < 20:

        raise HTTPException(
            status_code=400,
            detail="Transcript is too short."
        )

    # Build a timestamped transcript block so the model can reference
    # specific moments. Fall back to plain text when no segments exist.
    transcript_block, _ = _format_transcript_block(
        request.transcript, request.segments
    )

    detail = (request.detail or "standard").strip().lower()
    if detail not in {"brief", "standard", "detailed"}:
        detail = "standard"

    if detail == "brief":
        summary_desc = "Concise 2-sentence summary"
        detail_rules = """
    - summary: exactly 2 sentences
    - key_concepts: at most 4 entries
    - notes: at most 3 sections, with at most 3 points per section
    - questions: 5 revision questions
    - revisit_moments: at most 2 entries"""
        max_revisit = 2
    elif detail == "detailed":
        summary_desc = "Thorough summary (4 to 6 sentences)"
        detail_rules = """
    - summary: 4 to 6 sentences
    - key_concepts: up to 10 entries
    - notes: include more note sections with fuller, detailed points
    - questions: 10 revision questions
    - revisit_moments: up to 5 entries"""
        max_revisit = 5
    else:
        summary_desc = "Short summary (2-4 sentences)"
        detail_rules = """
    - revisit_moments: at most 5 entries, only genuinely important or confusing
      moments; omit this field entirely rather than padding with trivial entries"""
        max_revisit = 5

    prompt = f"""
    You are an AI lecture assistant.

    Create structured study notes from the lecture transcript below.

    The transcript may include [mm:ss] timestamps at the start of each line.
    Use those timestamps to fill in the start_sec fields (convert mm:ss to
    total integer seconds). If no timestamps are present set start_sec to null.

    Return valid JSON with EXACTLY these keys and no others:

    {{
        "title": "Lecture title",
        "summary": "{summary_desc}",
        "key_concepts": [
            {{
                "term": "Concept name",
                "meaning": "Clear explanation",
                "start_sec": 0
            }}
        ],
        "notes": [
            {{
                "heading": "Section heading",
                "points": ["Point 1", "Point 2"],
                "start_sec": 0
            }}
        ],
        "questions": [
            {{
                "q": "Revision question",
                "a": "Model answer",
                "start_sec": 0
            }}
        ],
        "revisit_moments": [
            {{
                "start_sec": 0,
                "reason": "Why this moment is important or potentially confusing"
            }}
        ]
    }}

    Rules:
    - keep all existing fields (term, meaning, heading, points, q, a) unchanged
    - start_sec on key_concepts, notes and questions: the second at which that
      concept/section/question is first introduced in the lecture{detail_rules}
    - all start_sec values must be integers or null, never strings

    Lecture transcript:
    {transcript_block}
    """

    # Validate required top-level keys.
    REQUIRED_KEYS = {
        "title", "summary", "key_concepts", "notes", "questions"
    }

    def _call():
        return client.models.generate_content(
            model=MODEL,
            contents=prompt,
            config={"response_mime_type": "application/json"}
        )

    def _parse(response):
        data = json.loads(response.text)
        missing = REQUIRED_KEYS - set(data.keys())
        if missing:
            raise ValueError(f"Missing keys in Gemini response: {missing}")
        # Ensure revisit_moments is always a list (may be absent).
        if "revisit_moments" not in data:
            data["revisit_moments"] = []
        # Enforce detail-level bounds.
        if detail == "brief":
            data["key_concepts"] = (data.get("key_concepts") or [])[:4]
            data["notes"] = [
                {**sec, "points": (sec.get("points") or [])[:3]}
                for sec in (data.get("notes") or [])[:3]
                if isinstance(sec, dict)
            ]
            data["questions"] = (data.get("questions") or [])[:5]
        elif detail == "detailed":
            data["key_concepts"] = (data.get("key_concepts") or [])[:10]
            data["questions"] = (data.get("questions") or [])[:10]
        data["revisit_moments"] = data["revisit_moments"][:max_revisit]
        return data

    try:
        result = _parse(_call())
        return result

    except (json.JSONDecodeError, ValueError, KeyError) as first_error:
        # Retry once on malformed output.
        print(f"Notes generation – first attempt malformed ({first_error}), retrying…")
        try:
            result = _parse(_call())
            return result
        except Exception as retry_error:
            print("Notes generation – retry also failed:", retry_error)
            raise HTTPException(
                status_code=502,
                detail="Unable to generate notes from Gemini. Please try again."
            )

    except Exception as error:
        print("Gemini error:", error)
        raise HTTPException(
            status_code=502,
            detail="Unable to generate a response from Gemini. Please try again."
        )


# --------------------------------------------------
# ASK YOUR LECTURE
# --------------------------------------------------

@app.post("/api/ask")
def ask_lecture(request: AskRequest):

    if not request.transcript.strip():

        raise HTTPException(
            status_code=400,
            detail="Lecture transcript is empty."
        )

    if not request.question.strip():

        raise HTTPException(
            status_code=400,
            detail="Please enter a question."
        )

    transcript_block, has_timestamps = _format_transcript_block(
        request.transcript, request.segments
    )

    prompt = f"""
    You are an AI lecture assistant.

    Answer the student's question using ONLY the lecture transcript below.
    Do NOT use outside knowledge or extrapolate beyond what the lecture states.
    If the lecture does not cover the question, you MUST say that it was not
    covered in this lecture and return an empty citations list [].

    The lecture may include [mm:ss] timestamps at the start of each line.
    When citing a moment, convert its [mm:ss] timestamp to total integer
    seconds for start_sec. If no timestamps are present, set start_sec to null.

    Return valid JSON with EXACTLY these keys:
    {{
        "answer": "Your grounded answer",
        "citations": [
            {{
                "start_sec": 0,
                "snippet": "short exact phrase from the lecture"
            }}
        ]
    }}

    Rules:
    - citations: at most 3 items; use [] if not covered in this lecture
    - snippet: a short exact phrase copied verbatim from the lecture
    - start_sec: integer seconds or null (never a string)

    Lecture:
    {transcript_block}

    Student question:
    {request.question}
    """

    def _call():
        return client.models.generate_content(
            model=MODEL,
            contents=prompt,
            config={"response_mime_type": "application/json"}
        )

    def _parse(response):
        data = json.loads(response.text)
        if not isinstance(data, dict):
            raise ValueError("Response is not a JSON object")

        answer = data.get("answer")
        if not isinstance(answer, str) or not answer.strip():
            raise ValueError("Missing or empty 'answer'")

        raw_citations = data.get("citations")
        if not isinstance(raw_citations, list):
            raise ValueError("'citations' must be a list")

        citations = []
        for item in raw_citations[:3]:
            if not isinstance(item, dict):
                raise ValueError("Each citation must be an object")

            snippet = item.get("snippet")
            if not isinstance(snippet, str) or not snippet.strip():
                raise ValueError("Each citation must have a non-empty 'snippet'")

            sec = item.get("start_sec")
            if not has_timestamps or sec is None:
                norm_sec = None
            elif isinstance(sec, (int, float)) and not isinstance(sec, bool) and sec >= 0:
                norm_sec = int(sec)
            else:
                raise ValueError("Invalid 'start_sec' in citation")

            citations.append({
                "start_sec": norm_sec,
                "snippet": snippet.strip()
            })

        return {
            "answer": answer.strip(),
            "citations": citations
        }

    try:
        return _parse(_call())

    except (json.JSONDecodeError, ValueError, KeyError, TypeError) as first_error:
        print(f"Ask lecture – first attempt malformed ({first_error}), retrying…")
        try:
            return _parse(_call())
        except Exception as retry_error:
            print("Ask lecture – retry also failed:", retry_error)
            raise HTTPException(
                status_code=502,
                detail="Unable to generate a grounded answer from Gemini. Please try again."
            )

    except Exception as error:
        print("Gemini error:", error)
        raise HTTPException(
            status_code=502,
            detail="Unable to generate a response from Gemini. Please try again."
        )


# --------------------------------------------------
# SAVE A LECTURE
# --------------------------------------------------

@app.post("/api/lectures")
def save_lecture(request: SaveLectureRequest):

    title = request.title.strip()
    transcript = request.transcript.strip()

    if not title:

        raise HTTPException(
            status_code=400,
            detail="Lecture title is required."
        )

    if not transcript:

        raise HTTPException(
            status_code=400,
            detail="Lecture transcript is required."
        )

    notes_json = (
        json.dumps(request.notes)
        if request.notes is not None
        else None
    )

    segments_json = (
        json.dumps(request.segments)
        if request.segments is not None
        else None
    )

    created_at = datetime.now(timezone.utc).isoformat()

    with get_connection() as conn:

        cursor = conn.execute(
            """
            INSERT INTO lectures
            (title, transcript, notes, created_at, user_id, segments)
            VALUES (?, ?, ?, ?, NULL, ?)
            """,
            (
                title,
                transcript,
                notes_json,
                created_at,
                segments_json
            )
        )

        lecture_id = cursor.lastrowid

        conn.commit()

    return {
        "message": "Lecture saved successfully.",
        "id": lecture_id,
        "title": title
    }


# --------------------------------------------------
# GET ALL SAVED LECTURES
# --------------------------------------------------

@app.get("/api/lectures")
def get_lectures():

    with get_connection() as conn:

        rows = conn.execute(
            """
            SELECT id, title, created_at
            FROM lectures
            ORDER BY id DESC
            """
        ).fetchall()

    return {
        "lectures": [dict(row) for row in rows]
    }


# --------------------------------------------------
# OPEN A PARTICULAR LECTURE
# --------------------------------------------------

@app.get("/api/lectures/{lecture_id}")
def get_lecture(lecture_id: int):

    with get_connection() as conn:

        row = conn.execute(
            """
            SELECT *
            FROM lectures
            WHERE id = ?
            """,
            (lecture_id,)
        ).fetchone()

    if row is None:

        raise HTTPException(
            status_code=404,
            detail="Lecture not found."
        )

    lecture = dict(row)

    if lecture["notes"]:

        lecture["notes"] = json.loads(
            lecture["notes"]
        )

    else:

        lecture["notes"] = None

    if lecture.get("segments"):

        lecture["segments"] = json.loads(
            lecture["segments"]
        )

    else:

        lecture["segments"] = None

    return lecture


# --------------------------------------------------
# DELETE A SAVED LECTURE
# --------------------------------------------------

@app.delete("/api/lectures/{lecture_id}")
def delete_lecture(lecture_id: int):

    with get_connection() as conn:

        cursor = conn.execute(
            """
            DELETE FROM lectures
            WHERE id = ?
            """,
            (lecture_id,)
        )

        conn.commit()

        if cursor.rowcount == 0:

            raise HTTPException(
                status_code=404,
                detail="Lecture not found."
            )

    return {
        "message": "Lecture deleted successfully."
    }


# --------------------------------------------------
# MICROPHONE TRANSCRIPTION
# --------------------------------------------------

@app.post("/transcribe")
async def transcribe_audio(
    file: UploadFile = File(...),
    language: str = Form("en")
):
    try:
        audio_data = await file.read()

        if not audio_data:
            raise HTTPException(
                status_code=400,
                detail="No audio received."
            )

        _MAX_BYTES = 25 * 1024 * 1024  # 25 MB
        if len(audio_data) > _MAX_BYTES:
            raise HTTPException(
                status_code=413,
                detail=(
                    f"Audio file is too large "
                    f"({len(audio_data) // (1024 * 1024)} MB). "
                    "Maximum allowed size is 25 MB. "
                    "Please try a clip of 10 minutes or less."
                )
            )

        # Determine MIME type from file extension first, then fall back
        # to the browser-supplied content-type, then to a safe default.
        _EXT_MIME = {
            ".mp3": "audio/mpeg",
            ".wav": "audio/wav",
            ".m4a": "audio/mp4",
            ".webm": "audio/webm",
        }
        _ext = Path(file.filename or "").suffix.lower()
        mime_type = _EXT_MIME.get(_ext) or file.content_type or "audio/webm"

        prompt = f"""
        Transcribe this audio accurately.
        The expected language is {language}.

        Split the transcription into segments of roughly 20 to 40 seconds each.
        Estimate the start time of each segment in integer seconds from the
        beginning of the audio.

        Return valid JSON with this exact structure:
        {{
            "segments": [
                {{"start_sec": 0, "text": "Spoken words for the first segment"}},
                {{"start_sec": 25, "text": "Spoken words for the next segment"}}
            ]
        }}

        Rules:
        - Each segment should contain roughly 20 to 40 seconds of spoken content.
        - start_sec must be an integer (seconds from the start of the audio).
        - text must contain only the spoken words, with no summaries or commentary.
        - Do not include any text outside the JSON structure.
        """

        response = client.models.generate_content(
            model=MODEL,
            contents=[
                prompt,
                types.Part.from_bytes(
                    data=audio_data,
                    mime_type=mime_type
                )
            ],
            config={
                "response_mime_type": "application/json"
            }
        )

        try:
            result = json.loads(response.text)
        except json.JSONDecodeError:
            raise HTTPException(
                status_code=502,
                detail=(
                    "Gemini's response could not be parsed as JSON. "
                    "The recording is probably too long for a single request — "
                    "please try a clip of 10 minutes or less."
                )
            )

        raw_segments = result.get("segments", [])

        # Validate and clean each segment.
        clean_segments = []
        for s in raw_segments:
            text = str(s.get("text", "")).strip()
            if text:
                clean_segments.append({
                    "start_sec": (
                        int(s["start_sec"])
                        if s.get("start_sec") is not None
                        else None
                    ),
                    "text": text
                })

        if not clean_segments:
            raise HTTPException(
                status_code=502,
                detail="No transcription was returned."
            )

        full_text = " ".join(s["text"] for s in clean_segments)

        return {"text": full_text, "segments": clean_segments}

    except HTTPException:
        raise

    except Exception as error:
        print("Transcription error:", error)
        error_type = type(error).__name__
        error_msg = str(error)[:200]
        raise HTTPException(
            status_code=502,
            detail=f"Transcription failed ({error_type}): {error_msg}"
        )

