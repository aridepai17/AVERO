import { auth } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';
import {
    acquireAskStreamLock,
    askCacheKey,
    consumeAskQuota,
    friendlyUpstreamError,
    readAskCache,
    writeAskCache,
    type AskSelectionInput,
} from '@/lib/ask-guard';
import { mintAgentToken } from '@/lib/agent-token';
import { createServerSupabase } from '@/lib/supabase/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AGENT_URL = (process.env.AGENT_URL ?? 'http://localhost:2024').replace(/\/$/, '');
const MAX_MESSAGE_CHARS = 1_500;

type AskBody = {
    message: string;
    threadId?: string | null;
    selection?: AskSelectionInput;
};

export async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
    const { id } = await params;
    if (!UUID.test(id)) {
        return NextResponse.json({ error: 'Invalid analysis id' }, { status: 400 });
    }

    const { userId } = await auth();
    if (!userId) {
        return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const parsed = parseAskBody(await request.json().catch(() => null));
    if (!parsed) {
        return NextResponse.json({ error: 'Message is required' }, { status: 400 });
    }

    // Ownership check goes through the caller's Clerk session and Postgres RLS.
    const supabase = await createServerSupabase();
    const { data: analysis, error } = await supabase
        .from('analyses')
        .select('id, organization_id, status')
        .eq('id', id)
        .maybeSingle();

    if (error) {
        return NextResponse.json(
            { error: `Couldn't read analysis: ${error.message}` },
            { status: 500 },
        );
    }
    if (!analysis) {
        return NextResponse.json({ error: 'Analysis not found' }, { status: 404 });
    }
    if (analysis.status !== 'complete') {
        return NextResponse.json({ error: 'Analysis is not complete yet' }, { status: 409 });
    }

    const existingThreadId = parsed.threadId && UUID.test(parsed.threadId) ? parsed.threadId : null;
    const isCacheEligible = !existingThreadId;
    const cacheKey = isCacheEligible
        ? askCacheKey(analysis.id, parsed.selection ?? null, parsed.message)
        : null;

    // 1. Check immutable repository Q&A cache first (0 LLM tokens, 0 quota cost).
    if (cacheKey) {
        const cached = await readAskCache(supabase, cacheKey);
        if (cached) {
            return streamCachedAnswer(cached.answer, cached.steps);
        }
    }

    // 2. Enforce 1 active Ask stream per user + sliding-window quota before calling Groq.
    const releaseLock = acquireAskStreamLock(userId);
    if (!releaseLock) {
        return NextResponse.json(
            { error: 'Wait for your current answer to finish before sending another question.' },
            { status: 429 },
        );
    }

    const quota = await consumeAskQuota(userId, analysis.organization_id);
    if (!quota.allowed) {
        releaseLock();
        return NextResponse.json(
            { error: quota.message },
            {
                status: 429,
                headers: { 'retry-after': String(quota.retryAfterSeconds) },
            },
        );
    }

    const toolToken = mintAgentToken({
        orgId: analysis.organization_id,
        analysisId: analysis.id,
    });

    let threadId = existingThreadId;
    if (!threadId) {
        try {
            const threadRes = await fetch(`${AGENT_URL}/threads`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({}),
                signal: request.signal,
            });
            if (!threadRes.ok) {
                releaseLock();
                return NextResponse.json(
                    { error: 'The repository agent is unavailable right now.' },
                    { status: 503 },
                );
            }
            const threadData = (await threadRes.json()) as { thread_id?: unknown };
            if (typeof threadData.thread_id !== 'string' || !threadData.thread_id) {
                releaseLock();
                return NextResponse.json(
                    { error: 'The repository agent returned an invalid session.' },
                    { status: 502 },
                );
            }
            threadId = threadData.thread_id;
        } catch {
            releaseLock();
            return NextResponse.json(
                { error: 'The repository agent is offline.' },
                { status: 503 },
            );
        }
    }

    const userPrompt = formatPromptWithSelection(parsed.message, parsed.selection ?? null);

    let agentStream: Response;
    try {
        agentStream = await fetch(`${AGENT_URL}/threads/${threadId}/runs/stream`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                assistant_id: 'avero',
                input: {
                    messages: [{ role: 'user', content: userPrompt }],
                },
                config: {
                    configurable: {
                        tool_token: toolToken,
                    },
                },
                stream_mode: ['updates', 'messages'],
            }),
            signal: request.signal,
        });
    } catch {
        releaseLock();
        return NextResponse.json({ error: 'The repository agent is offline.' }, { status: 503 });
    }

    if (!agentStream.ok || !agentStream.body) {
        releaseLock();
        return NextResponse.json(
            { error: 'The repository agent could not start a response.' },
            { status: 502 },
        );
    }

    const upstream = agentStream.body;
    const activeThreadId = threadId;
    const orgId = analysis.organization_id;
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
            const send = (event: string, data: unknown) => {
                controller.enqueue(
                    encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
                );
            };

            send('thread', { threadId: activeThreadId });

            const seenToolCalls = new Set<string>();
            const seenToolResults = new Set<string>();
            const streamedTextByMsg = new Map<string, string>();
            const recordedSteps: Array<{ name: string; label: string }> = [];
            let fullAnswer = '';
            let hadError = false;

            const reader = upstream.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            try {
                while (true) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });

                    let boundary = buffer.indexOf('\n\n');
                    while (boundary !== -1) {
                        const rawEvent = buffer.slice(0, boundary);
                        buffer = buffer.slice(boundary + 2);
                        boundary = buffer.indexOf('\n\n');

                        const parsedFrame = parseSseFrame(rawEvent);
                        if (!parsedFrame) continue;
                        relayLangGraphFrame(
                            parsedFrame.event,
                            parsedFrame.data,
                            seenToolCalls,
                            seenToolResults,
                            streamedTextByMsg,
                            (event, data) => {
                                if (
                                    event === 'tool_call' &&
                                    isRecord(data) &&
                                    typeof data.name === 'string' &&
                                    typeof data.label === 'string'
                                ) {
                                    recordedSteps.push({ name: data.name, label: data.label });
                                } else if (
                                    event === 'token' &&
                                    isRecord(data) &&
                                    typeof data.text === 'string'
                                ) {
                                    fullAnswer += data.text;
                                } else if (event === 'error') {
                                    hadError = true;
                                }
                                send(event, data);
                            },
                        );
                    }
                }

                if (!hadError && !request.signal.aborted && cacheKey && fullAnswer.trim()) {
                    await writeAskCache({
                        organizationId: orgId,
                        key: cacheKey,
                        answer: fullAnswer,
                        steps: recordedSteps,
                    }).catch(() => {
                        // Cache write failure should never break a completed response.
                    });
                }

                send('done', {});
            } catch (err) {
                if (!request.signal.aborted) {
                    const raw = err instanceof Error ? err.message : 'Stream interrupted';
                    send('error', { message: friendlyUpstreamError(raw) });
                }
            } finally {
                releaseLock();
                reader.releaseLock();
                controller.close();
            }
        },
        cancel() {
            releaseLock();
            void upstream.cancel();
        },
    });

    return new Response(stream, {
        headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
        },
    });
}

function streamCachedAnswer(
    answer: string,
    steps: Array<{ name: string; label: string }>,
): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            const send = (event: string, data: unknown) => {
                controller.enqueue(
                    encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
                );
            };

            steps.forEach((step, idx) => {
                const id = `cached-${idx}`;
                send('tool_call', { id, name: step.name, label: step.label });
                send('tool_result', { id, name: step.name, ok: true });
            });
            send('token', { text: answer });
            send('done', {});
            controller.close();
        },
    });

    return new Response(stream, {
        headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
        },
    });
}

function relayLangGraphFrame(
    event: string,
    rawData: string,
    seenToolCalls: Set<string>,
    seenToolResults: Set<string>,
    streamedTextByMsg: Map<string, string>,
    send: (event: string, data: unknown) => void,
): void {
    let payload: unknown;
    try {
        payload = JSON.parse(rawData);
    } catch {
        return;
    }

    if (event === 'error') {
        const raw =
            isRecord(payload) && typeof payload.message === 'string'
                ? payload.message
                : 'Agent run failed';
        send('error', { message: friendlyUpstreamError(raw) });
        return;
    }

    if (event === 'messages' || event.startsWith('messages/')) {
        if (event === 'messages/metadata') return;
        if (!Array.isArray(payload) || payload.length < 1) return;
        const msg = payload[0];
        const meta = payload[1];
        if (!isRecord(msg)) return;
        if (isRecord(meta) && meta.langgraph_node === 'tools') return;
        const type = typeof msg.type === 'string' ? msg.type : '';
        if (type !== 'ai' && type !== 'AIMessageChunk') return;

        const text = extractMessageText(msg.content);
        if (!text) return;

        const msgId = typeof msg.id === 'string' && msg.id ? msg.id : 'default';
        const prev = streamedTextByMsg.get(msgId) ?? '';
        if (text === prev) return;

        if (text.startsWith(prev)) {
            const delta = text.slice(prev.length);
            streamedTextByMsg.set(msgId, text);
            if (delta) send('token', { text: delta });
        } else if (event === 'messages/complete') {
            return;
        } else {
            streamedTextByMsg.set(msgId, prev + text);
            send('token', { text });
        }
        return;
    }

    if (event === 'updates' && isRecord(payload)) {
        for (const nodeOutput of Object.values(payload)) {
            if (!isRecord(nodeOutput) || !Array.isArray(nodeOutput.messages)) continue;
            for (const msg of nodeOutput.messages) {
                if (!isRecord(msg)) continue;
                if (Array.isArray(msg.tool_calls)) {
                    for (const tc of msg.tool_calls) {
                        if (!isRecord(tc)) continue;
                        const id = typeof tc.id === 'string' ? tc.id : '';
                        const name = typeof tc.name === 'string' ? tc.name : '';
                        if (!id || !name || seenToolCalls.has(id)) continue;
                        seenToolCalls.add(id);
                        const args = isRecord(tc.args) ? tc.args : {};
                        send('tool_call', {
                            id,
                            name,
                            label: describeToolCall(name, args),
                        });
                    }
                }
                const type = typeof msg.type === 'string' ? msg.type : '';
                if (type === 'tool') {
                    const id = typeof msg.tool_call_id === 'string' ? msg.tool_call_id : '';
                    const name = typeof msg.name === 'string' ? msg.name : '';
                    if (!id || seenToolResults.has(id)) continue;
                    seenToolResults.add(id);
                    send('tool_result', {
                        id,
                        name,
                        ok: msg.status !== 'error',
                    });
                }
            }
        }
    }
}

function describeToolCall(name: string, args: Record<string, unknown>): string {
    switch (name) {
        case 'get_analysis_summary':
            return 'Reading repository summary';
        case 'search_files':
            return typeof args.query === 'string'
                ? `Searching files matching "${args.query}"`
                : 'Searching files';
        case 'list_files_by_role':
            return typeof args.role === 'string'
                ? `Listing ${args.role} files`
                : 'Listing files by role';
        case 'get_file_neighbours':
            return typeof args.path === 'string'
                ? `Checking imports & importers of ${args.path}`
                : 'Checking file neighbours';
        case 'walk_dependencies': {
            const dir = args.direction === 'dependents' ? 'blast radius' : 'dependency chain';
            return typeof args.path === 'string'
                ? `Walking ${dir} from ${args.path}`
                : `Walking ${dir}`;
        }
        case 'get_routes':
            return typeof args.pathPrefix === 'string'
                ? `Reading routes under ${args.pathPrefix}`
                : 'Reading route table';
        default:
            return 'Looking up repository graph';
    }
}

function extractMessageText(content: unknown): string {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    let out = '';
    for (const part of content) {
        if (typeof part === 'string') {
            out += part;
        } else if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
            out += part.text;
        }
    }
    return out;
}

function parseSseFrame(frame: string): { event: string; data: string } | null {
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) {
            event = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
        }
    }
    if (dataLines.length === 0) return null;
    return { event, data: dataLines.join('\n') };
}

function formatPromptWithSelection(message: string, selection: AskSelectionInput): string {
    if (!selection) return message;
    if (selection.kind === 'file') {
        return `[Selected in UI: file \`${selection.path}\`]\n${message}`;
    }
    return `[Selected in UI: folder \`${selection.dir === '.' ? '(root)' : `${selection.dir}/`}\`]\n${message}`;
}

function parseAskBody(raw: unknown): AskBody | null {
    if (!isRecord(raw)) return null;
    const message =
        typeof raw.message === 'string' ? raw.message.trim().slice(0, MAX_MESSAGE_CHARS) : '';
    if (!message) return null;
    const threadId = typeof raw.threadId === 'string' ? raw.threadId.trim() : null;
    let selection: AskSelectionInput = null;
    if (isRecord(raw.selection)) {
        if (raw.selection.kind === 'file' && typeof raw.selection.path === 'string') {
            selection = { kind: 'file', path: raw.selection.path };
        } else if (raw.selection.kind === 'group' && typeof raw.selection.dir === 'string') {
            selection = { kind: 'group', dir: raw.selection.dir };
        }
    }
    return { message, threadId, selection };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
