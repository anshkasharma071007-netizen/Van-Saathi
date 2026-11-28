"""Validate bounded, audio-only evidence before storing the original bytes."""
from dataclasses import dataclass
from hashlib import sha256
from io import BytesIO
from math import ceil, isfinite

import av
from fastapi import HTTPException, UploadFile

MAX_VOICE_BYTES = 2 * 1024 * 1024
MAX_VOICE_SECONDS = 61  # Allow one second for encoder padding at the 60-second client limit.
VOICE_FORMATS = {
    "audio/mp4": ("m4a", "mov", "aac"),
    "audio/m4a": ("m4a", "mov", "aac"),
    "audio/x-m4a": ("m4a", "mov", "aac"),
    "audio/webm": ("webm", "webm", "opus"),
}
INVALID_AUDIO = "Attach a readable AAC (M4A) or Opus (WebM) voice recording."
DEMUX_OPTIONS = {"enable_drefs": "0", "protocol_whitelist": "file", "err_detect": "explode"}


@dataclass(frozen=True)
class VoiceEvidence:
    content: bytes
    extension: str
    content_type: str
    duration_ms: int
    digest: str


def read_voice(upload: UploadFile) -> VoiceEvidence:
    content = upload.file.read(MAX_VOICE_BYTES + 1)
    if len(content) > MAX_VOICE_BYTES:
        raise HTTPException(413, "Voice recording exceeds the 2 MB limit.")
    kind = upload.content_type.split(";", 1)[0].lower() if upload.content_type else ""
    if kind in {"", "application/octet-stream"}:
        kind = "audio/mp4" if content[4:8] == b"ftyp" else "audio/webm"
    if kind not in VOICE_FORMATS:
        raise HTTPException(415, INVALID_AUDIO)
    extension, container_type, codec = VOICE_FORMATS[kind]
    if (extension == "m4a" and content[4:8] != b"ftyp"
            or extension == "webm" and not content.startswith(b"\x1a\x45\xdf\xa3")):
        raise HTTPException(400, INVALID_AUDIO)
    try:
        with av.open(BytesIO(content), format=container_type, options=DEMUX_OPTIONS) as audio:
            if len(audio.streams) != 1 or len(audio.streams.audio) != 1:
                raise ValueError()
            stream = audio.streams.audio[0]
            context = stream.codec_context
            if (context.name != codec or not 1 <= context.channels <= 2
                    or not 8000 <= context.sample_rate <= 48000):
                raise ValueError()
            declared = float(stream.duration * stream.time_base) if stream.duration and stream.time_base else 0
            if declared > MAX_VOICE_SECONDS:
                raise HTTPException(422, "Voice recordings must be 60 seconds or shorter.")
            samples = 0
            first_time = None
            timeline = 0.
            for frame in audio.decode(stream):
                if frame.sample_rate != context.sample_rate:
                    raise ValueError()
                samples += frame.samples
                if frame.time is not None:
                    if not isfinite(frame.time):
                        raise ValueError()
                    if first_time is None:
                        first_time = frame.time
                    timeline = max(timeline, frame.time - first_time + frame.samples / context.sample_rate)
                if max(samples / context.sample_rate, timeline) > MAX_VOICE_SECONDS:
                    raise HTTPException(422, "Voice recordings must be 60 seconds or shorter.")
            decoded = samples / context.sample_rate
            if decoded < 0.25 or declared - decoded > 0.2:
                raise ValueError()
            duration = ceil(max(decoded, timeline) * 1000)
        original_digest = sha256(content).hexdigest()
        if extension == "webm":
            content = seekable_webm(content)
            if len(content) > MAX_VOICE_BYTES:
                raise HTTPException(413, "Voice recording exceeds the 2 MB limit.")
    except (av.FFmpegError, ValueError, OverflowError):
        raise HTTPException(400, INVALID_AUDIO) from None
    return VoiceEvidence(content, extension, "audio/mp4" if extension == "m4a" else "audio/webm", duration, original_digest)


def seekable_webm(content: bytes) -> bytes:
    # Browser MediaRecorder may omit duration and cues. Remux the original Opus
    # packets so the authority player can seek through the private download.
    output = BytesIO()
    with av.open(BytesIO(content), format="webm", options=DEMUX_OPTIONS) as source, av.open(
        output, mode="w", format="webm", options={"fflags": "+bitexact"},
    ) as sink:
        track = source.streams.audio[0]
        target = sink.add_stream_from_template(track)
        for packet in source.demux(track):
            if packet.dts is not None:
                packet.stream = target
                sink.mux(packet)
    return output.getvalue()
