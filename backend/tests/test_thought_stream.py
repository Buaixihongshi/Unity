import json
from types import SimpleNamespace

from backend.app.adapters.stream_events import StreamEvent, StreamEventType
from backend.app.adapters.stream_parsers import StreamLineParser
from backend.app.adapters.thought_stream import ThoughtStreamRecorder
from backend.app.api.mission_detail import _derive_thoughts
from datetime import datetime, timezone


def test_claude_blocks_are_distinct_across_messages_and_ignore_private_fields():
    parser = StreamLineParser('claude')
    def event(value):
        return parser.parse(json.dumps({'type': 'stream_event', 'event': value}))
    ids = []
    for _ in range(2):
        event({'type': 'message_start'})
        event({'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'thinking', 'thinking': ''}})
        thought = event({'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'thinking_delta', 'thinking': '公开文本'}})
        assert thought.type == StreamEventType.THOUGHT
        ids.append(thought.thought_id)
        assert event({'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'signature_delta', 'signature': 'private'}}) is None
    assert len(set(ids)) == 2


def test_recorder_coalesces_deltas_sanitizes_across_chunks_and_flushes_on_reply(monkeypatch):
    records = []
    clock = [10.0]
    monkeypatch.setattr('backend.app.adapters.thought_stream.time.monotonic', lambda: clock[0])
    recorder = ThoughtStreamRecorder(lambda k, p: records.append((k, p)), turn_id='t1', agent_id='baobao', provider_id='claude')
    recorder.handle(StreamEvent(StreamEventType.THOUGHT, text='start ', thought_id='s'))
    recorder.handle(StreamEvent(StreamEventType.THOUGHT, text='token=', thought_id='s'))
    recorder.handle(StreamEvent(StreamEventType.THOUGHT, text='sensitive', thought_id='s'))
    assert len(records) == 1
    recorder.handle(StreamEvent(StreamEventType.PARTIAL_TEXT, text='answer'))
    assert records[-1][1]['content'] == 'start token=***'
    assert len({p['segment_id'] for _, p in records}) == 1
    recorder.flush()
    assert len(records) == 2


def test_snapshots_replace_instead_of_append_and_history_matches_live():
    records = []
    recorder = ThoughtStreamRecorder(lambda k, p: records.append((k, p)), turn_id='t', agent_id='a', provider_id='antigravity')
    for text in ['one', 'one two', 'one two']:
        recorder.handle(StreamEvent(StreamEventType.THOUGHT, text=text, thought_id='s', thought_snapshot=True))
        recorder.flush()
    assert len(records) == 2
    events = [SimpleNamespace(id=i, mission_id='m', event_type=k, payload=p, created_at=datetime.now(timezone.utc)) for i, (k, p) in enumerate(records)]
    projection = _derive_thoughts(events)
    assert len(projection) == 1
    assert projection[0]['content'] == 'one two'
    assert projection[0]['id'] == 0


def test_recorder_is_bounded_and_retry_identity_is_distinct():
    records = []
    def make():
        return ThoughtStreamRecorder(lambda k, p: records.append((k, p)), turn_id='t', agent_id='a', provider_id='codex')
    recorder = make()
    for i in range(100):
        recorder.handle(StreamEvent(StreamEventType.THOUGHT, text='x'*20000, thought_id=str(i)))
    recorder.flush()
    assert len(recorder.segments) <= recorder.MAX_SEGMENTS
    assert sum(map(len, recorder.segments.values())) <= recorder.MAX_TURN_CHARS
    assert all(len(p['content']) <= recorder.MAX_SEGMENT_CHARS for _, p in records)
    other = make()
    other.handle(StreamEvent(StreamEventType.THOUGHT, text='another attempt', thought_id='0'))
    assert records[-1][1]['segment_id'] != records[0][1]['segment_id']


def test_antigravity_explicit_thinking_is_snapshot_not_response_delta():
    parser = StreamLineParser('antigravity')
    def event(thinking):
        return parser.parse(json.dumps({'event': 'step_update', 'step_update': {
            'step_type': 'agent_response', 'step_index': 1, 'thinking': thinking, 'text_delta': 'reply'}}))
    thought = event('one')
    assert thought.type == StreamEventType.THOUGHT
    assert thought.thought_snapshot
    assert event('one two').thought_id == thought.thought_id
    assert event(None) is None


def test_credentials_are_redacted_before_segment_and_turn_limits():
    for turn_limit in [64000, 16000, 32000]:
        records = []
        recorder = ThoughtStreamRecorder(lambda k, p: records.append(p), turn_id='t', agent_id='a', provider_id='codex')
        recorder.MAX_TURN_CHARS = turn_limit
        if turn_limit == 32000:
            recorder.handle(StreamEvent(StreamEventType.THOUGHT, text='y'*16000, thought_id='first'))
        # Keep a word boundary; redact the complete secret before trimming.
        recorder.handle(StreamEvent(StreamEventType.THOUGHT, text='x'*15990 + ' sk-' + '1234567890abcdef', thought_id='s'))
        recorder.handle(StreamEvent(StreamEventType.THOUGHT, text='remaining-secret-suffix', thought_id='s'))
        recorder.flush()
        assert records
        assert all('sk-' not in p['content'] and 'remaining-secret' not in p['content'] for p in records)
        assert sum(map(len, recorder.segments.values())) <= turn_limit


def test_credential_assignment_shapes_and_trimming():
    from backend.app.orchestration.events import sanitize_tool_output
    for key in ['context_token', 'access-token', 'refresh_token', 'authorization', 'token', 'api_key', 'password']:
        for source in [f'{key}=private-value', f'{key}="private-value"', f"{key}='private-value'",
                       f'{{"{key}": "private-value"}}', f"{{'{key}': 'private-value'}}"]:
            assert 'private-value' not in sanitize_tool_output(source)
            assert 'private' not in sanitize_tool_output(source, max_chars=12)
    assert 'private-value' not in sanitize_tool_output('authorization: Bearer private-value')


def test_detail_projects_only_latest_thought_without_raw_snapshots(repository, temp_settings):
    from backend.app.domain.models import Mission
    from backend.app.api.mission_detail import build_mission_detail
    repository.create_mission(Mission(id='m', title='test', goal='test'))
    for content in ['one', 'one two', 'one two three']:
        repository.add_event('m', 'provider.thought', {'turn_id': 't', 'segment_id': 's', 'content': content})
    detail = build_mission_detail(repository, temp_settings, 'm')
    assert [t['content'] for t in detail['thoughts']] == ['one two three']
    assert not any(e['event_type'] == 'provider.thought' for e in detail['events'])


def test_sanitizer_preserves_branch_names_and_hyphenated_words():
    from backend.app.orchestration.events import sanitize_tool_args, sanitize_tool_output
    text = ('codex/task-ci-fast-fail codex/task-' + 'thought-stream-motion '
            'work-directory is clean dark-mode-toggle disk-partition-table '
            'fork-repository mark-completed spark-executor')
    assert sanitize_tool_output(text) == text
    assert sanitize_tool_args({'command': text}) == {'command': text}
    records = []
    recorder = ThoughtStreamRecorder(lambda k, p: records.append(p), turn_id='t', agent_id='a', provider_id='codex')
    recorder.handle(StreamEvent(StreamEventType.THOUGHT, text=text, thought_id='s'))
    recorder.flush()
    assert records[-1]['content'] == text
    for prefix in ['sk', 'pk', 'rk']:
        secret = prefix + '-' + '1234567890abcdef'
        for boundary in ['', ' ', '=', '"']:
            assert sanitize_tool_output(boundary + secret) == boundary + '***'
