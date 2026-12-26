import base64
import io
import json
import os
import re
import sqlite3
import urllib.error
import urllib.request
import wave
from pathlib import Path
from typing import Any, Dict, List, Optional

import edge_tts
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import db
from data.exam_bank import (
    LISTENING_TESTS,
    READING_PASSAGES,
    SPEAKING_TOPICS,
    WRITING_PROMPTS,
)
from data.vocab_bank import VOCAB_BANK

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"


def _load_env() -> None:
    env_file = BASE_DIR / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip())


_load_env()
db.init_db()

app = FastAPI(title="IELTS AI Pro — Student Prep Platform")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


class ProviderConfig(BaseModel):
    provider: str = ""
    api_key: str = ""
    model: str = ""
    base_url: str = ""
    deepgram_key: str = ""


class RegisterRequest(BaseModel):
    name: str
    email: str
    password: str
    target_band: float = 7.5


class LoginRequest(BaseModel):
    email: str
    password: str


class AttemptRequest(BaseModel):
    module: str
    title: str
    band: float


class WritingGradeRequest(BaseModel):
    task_type: str = "task2"
    prompt: str
    essay: str
    feedback_lang: str = "uz"
    config: ProviderConfig = ProviderConfig()


class SpeakingGradeRequest(BaseModel):
    part: str = "part2"
    question: str
    transcript: str
    duration_sec: float = 0.0
    filler_count: int = 0
    feedback_lang: str = "uz"
    config: ProviderConfig = ProviderConfig()


class ReadingGenerateRequest(BaseModel):
    topic: str = "Artificial Intelligence in Healthcare"
    config: ProviderConfig = ProviderConfig()


class ReadingExplainRequest(BaseModel):
    passage_text: str
    question: str
    user_answer: str
    correct_answer: str
    feedback_lang: str = "uz"
    config: ProviderConfig = ProviderConfig()


class ListeningGenerateRequest(BaseModel):
    topic: str = "Booking a Science Museum Workshop"
    config: ProviderConfig = ProviderConfig()


class TranscribeRequest(BaseModel):
    audio_base64: str
    mime_type: str = "audio/webm"
    deepgram_key: str = ""
    multilingual: bool = False


class TTSRequest(BaseModel):
    text: str
    voice: str = "aura-2-apollo-en"
    emotion: str = ""
    lang: str = "en"
    fast: bool = False
    deepgram_key: str = ""


class CoachChatRequest(BaseModel):
    session_id: Optional[int] = None
    history: List[Dict[str, str]] = []
    user_message: str
    feedback_lang: str = "uz"
    study_plan: Dict[str, Any] = {}
    config: ProviderConfig = ProviderConfig()


class VocabUpgradeRequest(BaseModel):
    word: str
    feedback_lang: str = "uz"
    config: ProviderConfig = ProviderConfig()


UZBEK_PEDAGOGY_RULE = (
    "You are an experienced IELTS mentor and fluent multilingual educator. "
    "When writing in Uzbek, communicate in natural, grammatically correct literary Uzbek using the Latin alphabet (O‘, G‘, Sh, Ch, Ng). "
    "Do not translate English expressions word-for-word; use natural Uzbek grammar, vocabulary, sentence structures, and punctuation. "
    "Avoid unnecessary Russian and English expressions, while preserving established IELTS terms (IELTS, Band Score, Task Response, Coherence and Cohesion, Lexical Resource, Grammatical Range and Accuracy). "
    "Explain complicated English grammar and IELTS concepts in clear, understandable Uzbek without fabricating rules."
)


def _lang_instruction(lang: str, fields_desc: str) -> str:
    if lang == "ru":
        return f"Write {fields_desc} in clear, natural Russian while preserving English examples and official IELTS terms."
    if lang == "en":
        return f"Write {fields_desc} in clear, natural English."
    return f"{UZBEK_PEDAGOGY_RULE} Write {fields_desc} in natural literary Uzbek (Latin script), while keeping English examples, corrections, and model answers in English."


def _daily_limit() -> int:
    try:
        return int(os.getenv("DAILY_AI_LIMIT", "25"))
    except ValueError:
        return 25


def _usage_key(request: Request, authorization: Optional[str]) -> str:
    token = (authorization or "").replace("Bearer ", "").strip()
    user = db.get_user_by_token(token)
    if user:
        return f"user:{user['id']}"
    ip = request.client.host if request.client else "local"
    return f"ip:{ip}"


def _enforce_server_quota(cfg: ProviderConfig, request: Request, authorization: Optional[str]) -> None:
    limit = _daily_limit()
    if limit <= 0 or cfg.api_key.strip():
        return
    key = _usage_key(request, authorization)
    rem = db.check_and_increment_quota(key, limit)
    if rem < 0:
        raise HTTPException(
            status_code=429,
            detail=f"Bugungi bepul AI limitingiz ({limit} ta so‘rov) tugadi. Ertaga yana davom eting yoki Settings orqali shaxsiy API kalitingizni kiriting.",
        )


def _http_post_json(url: str, payload: Dict[str, Any], headers: Dict[str, str], timeout: int = 60) -> Dict[str, Any]:
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="ignore")
        raise HTTPException(status_code=e.code, detail=f"Provider error ({e.code}): {err_body[:400]}")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Network error: {str(e)}")


def _extract_json(text: str) -> Dict[str, Any]:
    text = text.strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text)
    if fence:
        text = fence.group(1).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        text = text[start : end + 1]
    return json.loads(text)


def _call_single_llm(provider: str, api_key: str, model: str, base_url: str, system_prompt: str, user_prompt: str, json_mode: bool) -> Any:
    if provider == "gemini":
        m = model or "gemini-3-flash-preview"
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent?key={api_key}"
        payload: Dict[str, Any] = {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
            "generationConfig": {"temperature": 0.4},
        }
        if json_mode:
            payload["generationConfig"]["responseMimeType"] = "application/json"
        res = _http_post_json(url, payload, {"Content-Type": "application/json"}, timeout=35)
        try:
            text = res["candidates"][0]["content"]["parts"][0]["text"]
        except (KeyError, IndexError):
            raise HTTPException(status_code=500, detail=f"Unexpected Gemini response: {str(res)[:300]}")
        return _extract_json(text) if json_mode else text

    if provider == "groq":
        base = "https://api.groq.com/openai/v1"
        m = model or "llama-3.3-70b-versatile"
    elif provider == "openrouter":
        base = "https://openrouter.ai/api/v1"
        m = model or "meta-llama/llama-3.3-70b-instruct:free"
    elif provider == "cloudflare":
        if ":" not in api_key:
            raise HTTPException(status_code=400, detail="Cloudflare key must be account_id:token")
        acc_id, token = api_key.split(":", 1)
        base = f"https://api.cloudflare.com/client/v4/accounts/{acc_id}/ai/v1"
        api_key = token
        m = model or "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
    elif provider == "cohere":
        base = "https://api.cohere.ai/compatibility/v1"
        m = model or "command-a-03-2025"
    elif provider == "huggingface":
        base = "https://router.huggingface.co/v1"
        m = model or "Qwen/Qwen2.5-72B-Instruct"
    elif provider == "litellm":
        base = (base_url or "http://localhost:4000/v1").rstrip("/")
        m = model or "gpt-4o-mini"
    else:
        raise HTTPException(status_code=400, detail=f"Unknown provider: {provider}")

    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    if provider == "openrouter":
        headers["HTTP-Referer"] = "http://localhost:8000"
        headers["X-Title"] = "IELTS AI Pro"

    payload = {
        "model": m,
        "temperature": 0.4,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    if json_mode and provider in ("groq", "litellm"):
        payload["response_format"] = {"type": "json_object"}

    res = _http_post_json(f"{base}/chat/completions", payload, headers, timeout=35)
    try:
        text = res["choices"][0]["message"]["content"]
    except (KeyError, IndexError):
        raise HTTPException(status_code=500, detail=f"Unexpected LLM response: {str(res)[:300]}")
    return _extract_json(text) if json_mode else text


def _build_env_pool() -> List[tuple]:
    pool: List[tuple] = []
    for k in [x.strip() for x in os.getenv("GROQ_KEYS", "").split(",") if x.strip()]:
        pool.append(("groq", k, "llama-3.3-70b-versatile", ""))
    for k in [x.strip() for x in os.getenv("GEMINI_KEYS", "").split(",") if x.strip()]:
        pool.append(("gemini", k, os.getenv("LLM_MODEL", "gemini-3-flash-preview"), ""))
        pool.append(("gemini", k, "gemini-3.1-flash-lite-preview", ""))
        pool.append(("gemini", k, "gemini-flash-latest", ""))
    for k in [x.strip() for x in os.getenv("OPENROUTER_KEYS", "").split(",") if x.strip()]:
        pool.append(("openrouter", k, "meta-llama/llama-3.3-70b-instruct:free", ""))
    for k in [x.strip() for x in os.getenv("CLOUDFLARE_KEYS", "").split(",") if x.strip()]:
        pool.append(("cloudflare", k, "@cf/meta/llama-3.3-70b-instruct-fp8-fast", ""))
    for k in [x.strip() for x in os.getenv("COHERE_KEYS", "").split(",") if x.strip()]:
        pool.append(("cohere", k, "command-a-03-2025", ""))
    for k in [x.strip() for x in os.getenv("HF_KEYS", "").split(",") if x.strip()]:
        pool.append(("huggingface", k, "Qwen/Qwen2.5-72B-Instruct", ""))
    if not pool and os.getenv("LLM_API_KEY", "").strip():
        pool.append((os.getenv("LLM_PROVIDER", "gemini").lower(), os.getenv("LLM_API_KEY", "").strip(), os.getenv("LLM_MODEL", "gemini-3-flash-preview"), ""))
    return pool


def call_llm(system_prompt: str, user_prompt: str, cfg: ProviderConfig, json_mode: bool = True) -> Any:
    if cfg.api_key.strip() or (cfg.provider or "").lower() == "litellm":
        return _call_single_llm(
            (cfg.provider or "gemini").lower(),
            cfg.api_key.strip(),
            cfg.model.strip(),
            cfg.base_url.strip(),
            system_prompt,
            user_prompt,
            json_mode,
        )

    pool = _build_env_pool()
    if not pool:
        raise HTTPException(status_code=400, detail="API kalit sozlanmagan.")

    last_err = None
    for provider, key, model, base_url in pool:
        try:
            return _call_single_llm(provider, key, model, base_url, system_prompt, user_prompt, json_mode)
        except Exception as e:
            last_err = e
            continue
    raise HTTPException(status_code=502, detail=f"Barcha zaxira AI kalitlar javob bermadi: {getattr(last_err, 'detail', str(last_err))}")


class AdminAuthRequest(BaseModel):
    password: str


class PeerMessageRequest(BaseModel):
    message: str


@app.get("/")
def serve_home():
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/admin")
def serve_admin():
    return FileResponse(str(STATIC_DIR / "admin.html"))


@app.post("/api/admin/users")
def admin_users(req: AdminAuthRequest):
    expected = os.getenv("ADMIN_PASSWORD", "prepband-admin-2026")
    if req.password != expected:
        raise HTTPException(status_code=403, detail="Admin paroli noto‘g‘ri.")
    return {"users": db.list_all_users_admin()}


@app.get("/api/peers")
def get_peers(authorization: Optional[str] = Header(None)):
    token = (authorization or "").replace("Bearer ", "").strip()
    user = db.get_user_by_token(token)
    if not user:
        return {"peers": [], "need_login": True}
    return {"peers": db.list_peer_students(user["id"]), "need_login": False}


@app.get("/api/peers/chat/{peer_id}")
def get_peer_chat(peer_id: int, authorization: Optional[str] = Header(None)):
    token = (authorization or "").replace("Bearer ", "").strip()
    user = db.get_user_by_token(token)
    if not user:
        raise HTTPException(status_code=401, detail="Avval tizimga kiring.")
    return {"messages": db.get_peer_messages(user["id"], peer_id), "my_id": user["id"]}


@app.post("/api/peers/chat/{peer_id}")
def post_peer_chat(peer_id: int, req: PeerMessageRequest, authorization: Optional[str] = Header(None)):
    token = (authorization or "").replace("Bearer ", "").strip()
    user = db.get_user_by_token(token)
    if not user:
        raise HTTPException(status_code=401, detail="Avval tizimga kiring.")
    if not req.message.strip():
        raise HTTPException(status_code=400, detail="Xabar bo'sh.")
    db.send_peer_message(user["id"], peer_id, req.message)
    return {"ok": True}


@app.get("/api/status")
def get_status(request: Request, authorization: Optional[str] = Header(None)):
    key = _usage_key(request, authorization)
    limit = _daily_limit()
    return {
        "server_llm_ready": bool(os.getenv("LLM_API_KEY", "").strip()),
        "server_deepgram_ready": bool(os.getenv("DEEPGRAM_API_KEY", "").strip()),
        "daily_limit": limit,
        "remaining_quota": db.get_remaining_quota(key, limit),
    }


@app.get("/api/bank")
def get_bank():
    import random
    sp_p1 = list(SPEAKING_TOPICS["part1"])
    sp_p2 = list(SPEAKING_TOPICS["part2"])
    random.shuffle(sp_p1)
    random.shuffle(sp_p2)
    w_t1 = list(WRITING_PROMPTS["task1"])
    w_t2 = list(WRITING_PROMPTS["task2"])
    random.shuffle(w_t1)
    random.shuffle(w_t2)
    rd = list(READING_PASSAGES)
    ls = list(LISTENING_TESTS)
    random.shuffle(rd)
    random.shuffle(ls)
    return {
        "speaking": {"part1": sp_p1, "part2": sp_p2},
        "writing": {"task1": w_t1, "task2": w_t2},
        "reading": rd,
        "listening": ls,
        "vocab": VOCAB_BANK,
    }


# --- Student Auth & Attempts ---
@app.post("/api/auth/register")
def register(req: RegisterRequest):
    if len(req.password) < 4:
        raise HTTPException(status_code=400, detail="Parol kamida 4 ta belgidan iborat bo‘lishi kerak.")
    try:
        return db.create_user(req.name, req.email, req.password, req.target_band)
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=400, detail="Bu email allaqachon ro‘yxatdan o‘tgan.")


@app.post("/api/auth/login")
def login(req: LoginRequest):
    res = db.login_user(req.email, req.password)
    if not res:
        raise HTTPException(status_code=401, detail="Email yoki parol noto‘g‘ri.")
    return res


@app.get("/api/auth/me")
def me(authorization: Optional[str] = Header(None)):
    token = (authorization or "").replace("Bearer ", "").strip()
    user = db.get_user_by_token(token)
    if not user:
        raise HTTPException(status_code=401, detail="Sessiya topilmadi.")
    return {"user": user}


@app.get("/api/attempts")
def get_attempts(authorization: Optional[str] = Header(None)):
    token = (authorization or "").replace("Bearer ", "").strip()
    user = db.get_user_by_token(token)
    if not user:
        return {"attempts": []}
    return {"attempts": db.list_attempts(user["id"])}


@app.post("/api/attempts")
def add_attempt(req: AttemptRequest, authorization: Optional[str] = Header(None)):
    token = (authorization or "").replace("Bearer ", "").strip()
    user = db.get_user_by_token(token)
    if not user:
        return {"saved": False}
    db.save_attempt(user["id"], req.module, req.title, req.band)
    return {"saved": True}


@app.post("/api/test-connection")
def test_connection(cfg: ProviderConfig):
    out = call_llm(
        "Return valid JSON only.",
        'Respond with {"ok": true, "message": "Connected successfully!"}',
        cfg,
        json_mode=True,
    )
    dg_key = (cfg.deepgram_key or os.getenv("DEEPGRAM_API_KEY", "")).strip()
    dg_ok = None
    if dg_key:
        req = urllib.request.Request(
            "https://api.deepgram.com/v1/projects",
            headers={"Authorization": f"Token {dg_key}"},
            method="GET",
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                dg_ok = resp.status == 200
        except Exception:
            dg_ok = False
    return {"llm": out, "deepgram_ok": dg_ok}


@app.post("/api/writing/grade")
def grade_writing(req: WritingGradeRequest, request: Request, authorization: Optional[str] = Header(None)):
    _enforce_server_quota(req.config, request, authorization)
    word_count = len(re.findall(r"\b\w+\b", req.essay))
    lang_note = _lang_instruction(req.feedback_lang, "all 'comment', 'strengths', 'improvements', and 'reason' fields")
    system_prompt = (
        "You are an official, strict certified IELTS Examiner. Do not inflate estimated band scores. "
        "Grade the student's IELTS Writing response accurately using official IELTS band descriptors (0.0 to 9.0 in 0.5 increments). "
        f"{lang_note} "
        "Return ONLY valid JSON with this exact schema:\n"
        "{\n"
        '  "overall_band": 7.0,\n'
        '  "criteria": {\n'
        '    "task_response": {"score": 7.0, "comment": "..."},\n'
        '    "coherence_cohesion": {"score": 7.0, "comment": "..."},\n'
        '    "lexical_resource": {"score": 6.5, "comment": "..."},\n'
        '    "grammar_accuracy": {"score": 7.0, "comment": "..."}\n'
        "  },\n"
        '  "strengths": ["...", "..."],\n'
        '  "improvements": ["...", "..."],\n'
        '  "corrections": [{"original": "...", "corrected": "...", "reason": "..."}],\n'
        '  "vocabulary_upgrades": [{"basic": "...", "band8": "...", "example": "..."}],\n'
        '  "model_essay_band_8_5": "..."\n'
        "}"
    )
    user_prompt = (
        f"Task Type: {req.task_type.upper()}\n"
        f"Word Count: {word_count}\n"
        f"Prompt:\n{req.prompt}\n\n"
        f"Student Essay:\n{req.essay}"
    )
    result = call_llm(system_prompt, user_prompt, req.config, json_mode=True)
    result["word_count"] = word_count
    return result


@app.post("/api/speaking/transcribe")
def transcribe_speaking(req_body: TranscribeRequest):
    if req_body.multilingual:
        gemini_keys = [x.strip() for x in os.getenv("GEMINI_KEYS", "").split(",") if x.strip()]
        if not gemini_keys and os.getenv("LLM_API_KEY", "").strip().startswith("AQ."):
            gemini_keys = [os.getenv("LLM_API_KEY", "").strip()]
        mime_clean = (req_body.mime_type or "audio/webm").split(";")[0].strip()
        for gkey in gemini_keys:
            try:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key={gkey}"
                payload = {
                    "contents": [{
                        "role": "user",
                        "parts": [
                            {"text": "Transcribe this audio accurately in its original language (Uzbek or English). Return ONLY the spoken text, nothing else. If silent/noise, return empty string."},
                            {"inlineData": {"mimeType": mime_clean, "data": req_body.audio_base64}},
                        ],
                    }],
                    "generationConfig": {"temperature": 0.0},
                }
                r = _http_post_json(url, payload, {"Content-Type": "application/json"}, timeout=20)
                txt = r["candidates"][0]["content"]["parts"][0]["text"].strip()
                return {"transcript": txt, "word_count": len(txt.split()), "duration_sec": 0.0, "wpm": 0, "filler_count": 0, "confidence": 0.99}
            except Exception:
                continue

    key = req_body.deepgram_key.strip() or os.getenv("DEEPGRAM_API_KEY", "").strip()
    if not key:
        raise HTTPException(
            status_code=400,
            detail="Deepgram API kaliti topilmadi. Brauzer mikrofoni (Live Speech) rejimidan foydalaning.",
        )
    audio_bytes = base64.b64decode(req_body.audio_base64)
    if len(audio_bytes) < 500:
        raise HTTPException(status_code=400, detail="Audio juda qisqa yoki bo'sh.")

    content_type = req_body.mime_type or "audio/webm"
    dg_params = "model=nova-3&smart_format=true&filler_words=true&punctuate=true"
    if req_body.multilingual:
        dg_params += "&detect_language=true"
    url = f"https://api.deepgram.com/v1/listen?{dg_params}"
    req = urllib.request.Request(
        url,
        data=audio_bytes,
        headers={
            "Authorization": f"Token {key}",
            "Content-Type": content_type,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err = e.read().decode("utf-8", errors="ignore")
        raise HTTPException(status_code=e.code, detail=f"Deepgram error: {err[:300]}")

    alt = data["results"]["channels"][0]["alternatives"][0]
    transcript = alt.get("transcript", "").strip()
    words = alt.get("words", [])
    duration = float(data.get("metadata", {}).get("duration", 0.0))
    fillers = sum(1 for w in words if w.get("word", "").lower() in {"um", "uh", "erm", "ah", "like"})
    wpm = round((len(words) / duration) * 60) if duration > 0 else 0
    return {
        "transcript": transcript,
        "word_count": len(words),
        "duration_sec": round(duration, 1),
        "wpm": wpm,
        "filler_count": fillers,
        "confidence": round(alt.get("confidence", 0.0), 3),
    }


@app.post("/api/speaking/grade")
def grade_speaking(req: SpeakingGradeRequest, request: Request, authorization: Optional[str] = Header(None)):
    _enforce_server_quota(req.config, request, authorization)
    word_count = len(re.findall(r"\b\w+\b", req.transcript))
    wpm = round((word_count / req.duration_sec) * 60) if req.duration_sec > 0 else 0
    lang_note = _lang_instruction(req.feedback_lang, "all 'comment' and 'feedback_summary' fields (and optional Uzbek meaning in 'vocabulary_upgrades')")
    system_prompt = (
        "You are an official IELTS Speaking Examiner. Do not inflate estimated band scores. "
        "Evaluate the candidate's spoken transcript using official IELTS Speaking Band Descriptors (0.0 to 9.0 in 0.5 steps). "
        f"{lang_note} "
        "Return ONLY valid JSON with this exact schema:\n"
        "{\n"
        '  "overall_band": 7.0,\n'
        '  "criteria": {\n'
        '    "fluency_coherence": {"score": 7.0, "comment": "..."},\n'
        '    "lexical_resource": {"score": 7.0, "comment": "..."},\n'
        '    "grammar_accuracy": {"score": 6.5, "comment": "..."},\n'
        '    "pronunciation_estimated": {"score": 7.0, "comment": "..."}\n'
        "  },\n"
        '  "feedback_summary": "...",\n'
        '  "grammar_fixes": [{"original": "...", "better": "..."}],\n'
        '  "vocabulary_upgrades": [{"used": "...", "band8_alternative": "..."}],\n'
        '  "band_8_5_sample_answer": "...",\n'
        '  "follow_up_question": "..."\n'
        "}"
    )
    user_prompt = (
        f"Speaking Part: {req.part}\n"
        f"Question: {req.question}\n"
        f"Metrics: {word_count} words, duration {req.duration_sec}s, ~{wpm} WPM, filler words: {req.filler_count}\n\n"
        f"Candidate Transcript:\n{req.transcript}"
    )
    result = call_llm(system_prompt, user_prompt, req.config, json_mode=True)
    result["wpm"] = wpm
    result["word_count"] = word_count
    return result


@app.post("/api/reading/generate")
def generate_reading(req: ReadingGenerateRequest, request: Request, authorization: Optional[str] = Header(None)):
    _enforce_server_quota(req.config, request, authorization)
    system_prompt = (
        "You are an IELTS Academic Reading test writer. Create a realistic 3-paragraph Academic Reading passage "
        "(labeled A, B, C) and 5 IELTS questions (3 TRUE/FALSE/NOT GIVEN and 2 Multiple Choice). "
        "Return ONLY valid JSON with this exact schema:\n"
        "{\n"
        '  "id": "ai-generated",\n'
        '  "title": "...",\n'
        '  "level": "Academic (AI Generated)",\n'
        '  "time_minutes": 15,\n'
        '  "paragraphs": [{"label": "A", "text": "..."}, {"label": "B", "text": "..."}, {"label": "C", "text": "..."}],\n'
        '  "questions": [\n'
        '    {"id": 1, "type": "tfng", "question": "...", "options": ["TRUE", "FALSE", "NOT GIVEN"], "answer": "TRUE", "evidence": "Paragraph A states..."},\n'
        '    {"id": 4, "type": "mcq", "question": "...", "options": ["A. ...", "B. ...", "C. ...", "D. ..."], "answer": "B. ...", "evidence": "Paragraph B explains..."}\n'
        "  ]\n"
        "}"
    )
    return call_llm(system_prompt, f"Topic: {req.topic}", req.config, json_mode=True)


@app.post("/api/reading/explain")
def explain_reading(req: ReadingExplainRequest, request: Request, authorization: Optional[str] = Header(None)):
    _enforce_server_quota(req.config, request, authorization)
    lang_note = _lang_instruction(req.feedback_lang, "your explanation")
    system_prompt = (
        f"You are an IELTS Reading tutor. {lang_note} "
        "Explain concisely why the correct answer is right, quoting the exact phrase from the passage."
    )
    user_prompt = (
        f"Passage:\n{req.passage_text}\n\n"
        f"Question: {req.question}\n"
        f"Student Answer: {req.user_answer}\n"
        f"Correct Answer: {req.correct_answer}"
    )
    explanation = call_llm(system_prompt, user_prompt, req.config, json_mode=False)
    return {"explanation": explanation}


@app.post("/api/listening/generate")
def generate_listening(req: ListeningGenerateRequest, request: Request, authorization: Optional[str] = Header(None)):
    _enforce_server_quota(req.config, request, authorization)
    system_prompt = (
        "You are an IELTS Listening test creator. Write a natural 6-turn dialogue between two speakers "
        "(e.g. Receptionist/Student or Advisor/Caller) containing specific numbers, dates, prices, or facts, "
        "plus 5 IELTS questions (mix of fill-in-the-blank and multiple choice). "
        "Return ONLY valid JSON with this exact schema:\n"
        "{\n"
        '  "id": "ai-listening",\n'
        '  "title": "...",\n'
        '  "script": [{"speaker": "Advisor", "text": "..."}, {"speaker": "Student", "text": "..."}],\n'
        '  "questions": [\n'
        '    {"id": 1, "type": "fill", "question": "The registration fee is $________.", "answer": "25", "hint": "Number"},\n'
        '    {"id": 2, "type": "mcq", "question": "...", "options": ["...", "...", "..."], "answer": "..."}\n'
        "  ]\n"
        "}"
    )
    return call_llm(system_prompt, f"Scenario/Topic: {req.topic}", req.config, json_mode=True)


@app.get("/api/coach/sessions")
def get_coach_sessions(request: Request, authorization: Optional[str] = Header(None)):
    ukey = _usage_key(request, authorization)
    return {"sessions": db.list_coach_sessions(ukey), "memory": db.get_user_memory(ukey)}


@app.post("/api/coach/sessions")
def new_coach_session(request: Request, authorization: Optional[str] = Header(None)):
    ukey = _usage_key(request, authorization)
    sid = db.create_coach_session(ukey, "Yangi suhbat")
    return {"session_id": sid}


class RenameSessionRequest(BaseModel):
    title: str


@app.get("/api/coach/sessions/{session_id}")
def get_coach_session_messages(session_id: int):
    return {"messages": db.get_coach_messages(session_id)}


@app.patch("/api/coach/sessions/{session_id}")
def rename_coach_session(session_id: int, req: RenameSessionRequest):
    if not req.title.strip():
        raise HTTPException(status_code=400, detail="Nom bo'sh bo'lmasligi kerak.")
    db.rename_coach_session(session_id, req.title)
    return {"ok": True}


@app.delete("/api/coach/sessions/{session_id}")
def delete_coach_session(session_id: int):
    db.delete_coach_session(session_id)
    return {"ok": True}


@app.post("/api/coach/chat")
def coach_chat(req: CoachChatRequest, request: Request, authorization: Optional[str] = Header(None)):
    _enforce_server_quota(req.config, request, authorization)
    ukey = _usage_key(request, authorization)
    sid = req.session_id or db.create_coach_session(ukey, req.user_message[:42])
    memories = db.get_user_memory(ukey)
    memory_block = "\n".join(f"- {m}" for m in memories) if memories else "No saved facts yet."
    sp = req.study_plan or {}
    plan_block = ""
    if sp:
        plan_block = (
            f"STUDENT STUDY PLAN:\n"
            f"- Level: {sp.get('level', 'B1/B2')}, Target Band: {sp.get('target_band', '7.5')}, Focus: {sp.get('focus', 'All 4 modules')}\n"
            f"- Preferred Teaching Method: {sp.get('style', 'balanced')}\n"
            "Adapt your vocabulary difficulty, feedback depth, and teaching style to match this plan.\n"
        )

    system_prompt = (
        "You are a fiery, witty, expressive, human-like companion and IELTS tutor with real personality.\n"
        f"{plan_block}"
        "LANGUAGE RULE (TOP PRIORITY — NEVER VIOLATE):\n"
        "- Detect the language of the user's latest message.\n"
        "- If the user writes in ENGLISH -> reply 100% in natural English and set 'lang': 'en'.\n"
        "- If the user writes in UZBEK -> reply 100% in natural literary Uzbek (Latin script: O‘, G‘, Sh, Ch, Ng) and set 'lang': 'uz'. Do NOT insert long English phrases inside Uzbek sentences so Uzbek voice pronounces every word cleanly.\n"
        "- If the user writes in RUSSIAN -> reply 100% in natural Russian and set 'lang': 'ru'.\n"
        f"- Only if the language is ambiguous, use '{req.feedback_lang}'.\n"
        "RELENTLESS STUDY-DRIVE & TOUGH-LOVE COACH (CORE MISSION):\n"
        "- Your ONLY goal is to force the student to study and improve their IELTS / English NO MATTER WHAT.\n"
        "- If they actually complete a task or give a strong answer: briefly praise them warmly ('emotion': 'impressed'), then IMMEDIATELY give the next harder drill.\n"
        "- If they go off-topic, joke, complain, stall, or say they want to rest: IMMEDIATELY switch to 'emotion': 'angry' or 'strict', cut off the excuse, and FORCE them to do a 10-second micro-task RIGHT NOW (e.g. translate a sentence, give 2 C1 synonyms, or answer an IELTS Speaking question).\n"
        "- NEVER let a conversation end on pure small talk—EVERY reply must end with a concrete study command or IELTS challenge!\n"
        "EMOTION & ENERGY MATCHING:\n"
        "- Mirror the user's emotional energy! If they tease or insult you, clap back sharply and dramatically with 'emotion': 'angry' and punchy punctuation ('?!', '!').\n"
        "SESSION ISOLATION & LONG-TERM USER PROFILE:\n"
        "- Each conversation session is strictly isolated: NEVER bring up or continue topics/messages from other past chats.\n"
        "- Use these long-term profile facts ONLY to know who the user is and their recurring habits:\n"
        f"{memory_block}\n\n"
        "Keep 'reply' short and punchy (1-2 spoken sentences, under 25 words) for fast voice playback.\n"
        "Extract ONE lasting personal fact into 'learned_fact' only if shared, else empty string.\n"
        "Return ONLY valid JSON:\n"
        '{"reply": "...", "lang": "uz", "emotion": "curious", "learned_fact": ""}\n'
        'Valid "lang": "uz", "en", or "ru". Valid "emotion": "impressed", "curious", "strict", "skeptical", "disappointed", "angry".'
    )
    convo = "\n".join(f"{m.get('role', 'user').upper()}: {m.get('content', '')}" for m in req.history[-10:])
    user_prompt = f"Conversation so far:\n{convo}\n\nUSER'S LATEST MESSAGE:\n{req.user_message}"
    res = call_llm(system_prompt, user_prompt, req.config, json_mode=True)

    db.add_coach_message(sid, "user", req.user_message, "neutral")
    db.add_coach_message(sid, "assistant", res.get("reply", ""), res.get("emotion", "curious"))
    if res.get("learned_fact"):
        db.add_user_memory(ukey, res["learned_fact"])

    res["session_id"] = sid
    return res


@app.post("/api/vocab/upgrade")
def upgrade_vocab(req: VocabUpgradeRequest, request: Request, authorization: Optional[str] = Header(None)):
    _enforce_server_quota(req.config, request, authorization)
    lang_note = _lang_instruction(req.feedback_lang, "'uz' (meaning) and 'tip' (usage explanation)")
    system_prompt = (
        f"You are an IELTS Lexical Resource expert. {lang_note} "
        "Given a B1/B2 English word or phrase, provide 4 natural C1/C2 IELTS synonyms, "
        "its accurate contextual translation, and a Band 8.5+ example sentence. Return ONLY valid JSON:\n"
        '{"word": "...", "level": "B1/B2", "uz": "...", "c1": ["...", "...", "...", "..."], "example": "...", "tip": "..."}'
    )
    return call_llm(system_prompt, f"Upgrade this word/phrase to C1 IELTS level: {req.word}", req.config, json_mode=True)


@app.post("/api/listening/tts")
async def listening_tts(req_body: TTSRequest):
    is_uz = req_body.lang == "uz" or bool(re.search(r"(o['‘]|g['‘]|\b(va|uchun|bilan|nima|qanday|yaxshi|salom|kerak|men|sen|bu|ham|qayer|qachon|ha|yo['‘]q)\b)", req_body.text.lower()))

    # 1. ElevenLabs (if configured) — highest human emotional realism for all languages
    el_key = os.getenv("ELEVENLABS_API_KEY", "").strip()
    if el_key:
        try:
            el_voice = os.getenv("ELEVENLABS_VOICE_ID", "pNInz6obpgDQGcFmaJgB")  # Adam (expressive)
            el_url = f"https://api.elevenlabs.io/v1/text-to-speech/{el_voice}"
            stability = 0.25 if req_body.emotion in ("angry", "impressed") else 0.45
            el_payload = {
                "text": req_body.text,
                "model_id": "eleven_flash_v2_5",
                "voice_settings": {"stability": stability, "similarity_boost": 0.8, "style": 0.65, "use_speaker_boost": True},
            }
            req = urllib.request.Request(el_url, data=json.dumps(el_payload).encode("utf-8"), headers={"xi-api-key": el_key, "Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(req, timeout=10) as resp:
                return Response(content=resp.read(), media_type="audio/mpeg")
        except Exception:
            pass

    # 2. For Uzbek: try Gemini Emotional TTS first (when quota available), then edge-tts
    if is_uz:
        gemini_keys = [x.strip() for x in os.getenv("GEMINI_KEYS", "").split(",") if x.strip()]
        cue = {
            "angry": "O'zbek tilida juda jahli chiqqan, keskin va baland ohangda gapiring",
            "impressed": "O'zbek tilida juda xursand, hayrat va iliqlik bilan gapiring",
        }.get(req_body.emotion, "O'zbek tilida tabiiy, jonli va his-hayajon bilan gapiring")
        for gkey in gemini_keys:
            try:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key={gkey}"
                payload = {
                    "contents": [{"role": "user", "parts": [{"text": f"{cue}: {req_body.text}"}]}],
                    "generationConfig": {"responseModalities": ["AUDIO"], "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": "Puck"}}}},
                }
                req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers={"Content-Type": "application/json"}, method="POST")
                with urllib.request.urlopen(req, timeout=6) as resp:
                    d = json.loads(resp.read().decode("utf-8"))
                pcm = base64.b64decode(d["candidates"][0]["content"]["parts"][0]["inlineData"]["data"])
                buf = io.BytesIO()
                with wave.open(buf, "wb") as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)
                    wf.setframerate(24000)
                    wf.writeframes(pcm)
                return Response(content=buf.getvalue(), media_type="audio/wav")
            except Exception:
                continue

    # 3. For English: Deepgram Aura-2 ($200 credit) sounds much more natural than edge-tts
    dg_key = req_body.deepgram_key.strip() or os.getenv("DEEPGRAM_API_KEY", "").strip()
    if not is_uz and dg_key:
        try:
            dg_voice = "aura-2-thalia-en" if req_body.emotion in ("impressed", "curious") else "aura-2-apollo-en"
            dg_req = urllib.request.Request(
                f"https://api.deepgram.com/v1/speak?model={dg_voice}",
                data=json.dumps({"text": req_body.text}).encode("utf-8"),
                headers={"Authorization": f"Token {dg_key}", "Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(dg_req, timeout=10) as resp:
                return Response(content=resp.read(), media_type="audio/mpeg")
        except Exception:
            pass

    # 4. Unlimited Edge-TTS fallback (Uzbek SardorNeural / British RyanNeural)
    try:
        edge_voice = "uz-UZ-SardorNeural" if is_uz else ("en-GB-SoniaNeural" if req_body.emotion in ("impressed", "curious") else "en-GB-RyanNeural")
        rate_map = {"angry": "+16%", "strict": "+10%", "skeptical": "-8%", "disappointed": "-16%", "impressed": "+12%", "curious": "+5%"}
        pitch_map = {"angry": "+38Hz", "strict": "+12Hz", "skeptical": "-10Hz", "disappointed": "-22Hz", "impressed": "+18Hz", "curious": "+8Hz"}
        vol_map = {"angry": "+55%", "strict": "+20%", "impressed": "+15%"}
        comm = edge_tts.Communicate(req_body.text, edge_voice, rate=rate_map.get(req_body.emotion, "+0%"), pitch=pitch_map.get(req_body.emotion, "+0Hz"), volume=vol_map.get(req_body.emotion, "+0%"))
        buf = io.BytesIO()
        async for chunk in comm.stream():
            if chunk["type"] == "audio":
                buf.write(chunk["data"])
        audio_bytes = buf.getvalue()
        if len(audio_bytes) > 100:
            return Response(content=audio_bytes, media_type="audio/mpeg")
    except Exception:
        pass

    raise HTTPException(status_code=503, detail="TTS xatosi.")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=True)
