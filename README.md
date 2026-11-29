# Lecyra AI

Lecyra AI is a web-based lecture companion that turns spoken or uploaded lectures into structured study notes, revision questions, and cited Q&A grounded in the lecture transcript.

## Features

- **Capture & Transcription**: Record live via microphone or upload audio files to generate a timestamped transcript.
- **AI Study Notes**: Generate notes with a summary, key concepts, headed notes, revision questions, and revisit moments.
- **Detail Levels**: Choose between `brief`, `standard`, and `detailed` note generation.
- **Cited Q&A**: Ask questions about the lecture by text or voice and get answers with citations to the transcript.
- **Progress & Control**: Live progress states with cancel support for long-running requests.
- **Feedback & Onboarding**: Rate or give feedback on AI output, plus an interactive guided tour.
- **Appearance**: Light and dark mode toggle.
- **Saved Lectures**: Save, reopen, and manage past lectures in local storage.

## Known Limits

- Audio uploads are limited to **25 MB** or about **10 minutes**.
- Browser speech recognition can mishear words and produces approximate microphone timestamps.
- Q&A answers are grounded strictly in the provided lecture text.

## Tech Stack

- **Frontend**: HTML, CSS, JavaScript
- **Backend**: FastAPI (Python)
- **Database**: SQLite
- **AI**: Google Gemini API

## Run Locally

### 1. Backend

Create and activate a Python virtual environment, then install dependencies:

```bash
python -m venv venv
# Windows
venv\Scripts\activate
# macOS/Linux
source venv/bin/activate

pip install -r backend/requirements.txt
```

Create `backend/.env` with your Gemini API key:

```env
GEMINI_API_KEY=your_api_key_here
```

Start the FastAPI server from the `backend` folder:

```bash
cd backend
uvicorn main:app --reload
```

The backend runs at `http://127.0.0.1:8000` (API docs at `http://127.0.0.1:8000/docs`).

### 2. Frontend

In a separate terminal, serve the `frontend` folder:

```bash
cd frontend
python -m http.server 5500
```

Open `http://127.0.0.1:5500` in your browser.

## AI tools used

- **Gemini API** (in the app)
- **Claude Sonnet 4.6** (coding assistant in Antigravity)
- **Gemini 4 Hydrogen** (coding assistant in Antigravity)
