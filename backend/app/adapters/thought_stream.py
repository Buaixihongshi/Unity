"""Bounded projection of public CLI thought text, separate from reply output."""
import time
from uuid import uuid4

from backend.app.adapters.stream_events import StreamEventType
from backend.app.orchestration.events import sanitize_tool_output


class ThoughtStreamRecorder:
    MAX_SEGMENTS = 64
    MAX_SEGMENT_CHARS = 16000
    MAX_TURN_CHARS = 64000
    INTERVAL = 0.25

    def __init__(self, add_event, *, turn_id, agent_id, provider_id):
        self.add_event = add_event
        self.identity = dict(turn_id=turn_id, agent_id=agent_id, provider_id=provider_id)
        # Retry attempts and retained worker turns must not overwrite one another.
        self.attempt = uuid4().hex
        self.segments = {}
        self.sent = {}
        self.saturated = set()
        self.last_flush = 0.0

    def handle(self, event):
        if event.type != StreamEventType.THOUGHT:
            self.flush()
            return
        if not event.thought_id or not isinstance(event.text, str) or not event.text:
            return
        key = event.thought_id
        if key not in self.segments and len(self.segments) >= self.MAX_SEGMENTS:
            return
        if key in self.saturated and not event.thought_snapshot:
            return
        previous = self.segments.get(key, '')
        available = max(0, self.MAX_TURN_CHARS - sum(map(len, self.segments.values())) + len(previous))
        text = event.text if event.thought_snapshot else previous + event.text
        limit = min(self.MAX_SEGMENT_CHARS, available)
        if len(text) > limit:
            # Sanitize the complete input before cutting through a credential.
            # Freeze overflowing delta streams so discarded secret suffixes cannot
            # be appended later as apparently harmless text. Snapshots can replace.
            text = sanitize_tool_output(text, max_chars=limit) if limit else ''
            self.saturated.add(key)
        else:
            self.saturated.discard(key)
        self.segments[key] = text
        if time.monotonic() - self.last_flush >= self.INTERVAL:
            self.flush()

    def flush(self):
        for key, text in self.segments.items():
            # Re-sanitize the whole snapshot: secrets can straddle deltas.
            safe = sanitize_tool_output(text, max_chars=self.MAX_SEGMENT_CHARS)
            if not safe or self.sent.get(key) == safe:
                continue
            self.add_event('provider.thought', {
                **self.identity, 'segment_id': self.attempt + ':' + key,
                'kind': 'reasoning', 'content': safe,
            })
            self.sent[key] = safe
        self.last_flush = time.monotonic()
