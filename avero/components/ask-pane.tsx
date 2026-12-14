'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Selection } from '@/lib/graph/highlight';
import type { ParsedFile } from '@/lib/parser/types';

export type AskSelection = { kind: 'file'; path: string } | { kind: 'group'; dir: string } | null;

type ToolStep = {
    id: string;
    name: string;
    label: string;
    status: 'running' | 'done' | 'error';
};

type ChatMessage = {
    id: string;
    role: 'user' | 'assistant';
    text: string;
    selectionLabel?: string;
    steps: ToolStep[];
    error?: string;
    streaming?: boolean;
};

type Props = {
    analysisId: string;
    repositoryName: string;
    selection: AskSelection;
    byPath: ReadonlyMap<string, ParsedFile>;
    onReveal: (path: string) => void;
    onHover: (hover: Selection) => void;
};

const COOLDOWN_MS = 1_500;

export function AskPane({
    analysisId,
    repositoryName,
    selection,
    byPath,
    onReveal,
    onHover,
}: Props) {
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [threadId, setThreadId] = useState<string | null>(null);
    const [input, setInput] = useState('');
    const [sending, setSending] = useState(false);
    const [coolingDown, setCoolingDown] = useState(false);
    const [attachedSelection, setAttachedSelection] = useState<AskSelection>(selection);
    const [selectionDismissed, setSelectionDismissed] = useState(false);

    const abortRef = useRef<AbortController | null>(null);
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const prevSelectionKey = useRef<string>('');
    const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const selectionKey = selection
        ? selection.kind === 'file'
            ? `file:${selection.path}`
            : `group:${selection.dir}`
        : '';

    useEffect(() => {
        if (selectionKey !== prevSelectionKey.current) {
            prevSelectionKey.current = selectionKey;
            setAttachedSelection(selection);
            setSelectionDismissed(false);
        }
    }, [selection, selectionKey]);

    useEffect(() => {
        return () => {
            abortRef.current?.abort();
            if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
        };
    }, []);

    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        el.scrollTop = el.scrollHeight;
    }, [messages]);

    const starterPrompts = useMemo(() => {
        if (attachedSelection?.kind === 'file') {
            return [
                'What depends on this file and what is its blast radius?',
                'What files does this import and what is its role?',
                'Is this file part of any import loop or route?',
            ];
        }
        if (attachedSelection?.kind === 'group') {
            return [
                'Which files in this folder have the highest fan-in?',
                'Are there any entry points or unimported files here?',
                'Give me an overview of the repository structure.',
            ];
        }
        return [
            'Give me an architectural overview of this repository.',
            'Which files have the largest blast radius if changed?',
            'List the HTTP and page routes in this repository.',
        ];
    }, [attachedSelection]);

    function handleNewThread() {
        abortRef.current?.abort();
        abortRef.current = null;
        setSending(false);
        setMessages([]);
        setThreadId(null);
    }

    function handleStop() {
        abortRef.current?.abort();
        abortRef.current = null;
        setSending(false);
        setMessages((prev) =>
            prev.map((m) =>
                m.streaming
                    ? {
                          ...m,
                          streaming: false,
                          steps: m.steps.map((s) =>
                              s.status === 'running' ? { ...s, status: 'done' } : s,
                          ),
                      }
                    : m,
            ),
        );
    }

    function startCooldown() {
        setCoolingDown(true);
        if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
        cooldownTimerRef.current = setTimeout(() => {
            setCoolingDown(false);
        }, COOLDOWN_MS);
    }

    async function submitQuestion(rawQuestion: string) {
        const question = rawQuestion.trim();
        if (!question || sending || coolingDown) return;

        const currentSelection = attachedSelection;
        const selectionLabel = currentSelection
            ? currentSelection.kind === 'file'
                ? currentSelection.path
                : currentSelection.dir === '.'
                  ? '(root)'
                  : `${currentSelection.dir}/`
            : undefined;

        const userMsgId = crypto.randomUUID();
        const assistantMsgId = crypto.randomUUID();

        setInput('');
        setSending(true);
        setMessages((prev) => [
            ...prev,
            {
                id: userMsgId,
                role: 'user',
                text: question,
                selectionLabel,
                steps: [],
            },
            {
                id: assistantMsgId,
                role: 'assistant',
                text: '',
                steps: [],
                streaming: true,
            },
        ]);

        const controller = new AbortController();
        abortRef.current = controller;

        try {
            const res = await fetch(`/api/analyses/${analysisId}/ask`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    message: question,
                    threadId,
                    selection: currentSelection,
                }),
                signal: controller.signal,
            });

            if (!res.ok || !res.body) {
                const errPayload = (await res.json().catch(() => null)) as {
                    error?: string;
                } | null;
                const errText = errPayload?.error ?? `Request failed (${res.status})`;
                setMessages((prev) =>
                    prev.map((m) =>
                        m.id === assistantMsgId ? { ...m, streaming: false, error: errText } : m,
                    ),
                );
                return;
            }

            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });

                let boundary = buffer.indexOf('\n\n');
                while (boundary !== -1) {
                    const frame = buffer.slice(0, boundary);
                    buffer = buffer.slice(boundary + 2);
                    boundary = buffer.indexOf('\n\n');

                    const parsed = parseClientSse(frame);
                    if (!parsed) continue;
                    applySseEvent(parsed.event, parsed.data, assistantMsgId);
                }
            }
        } catch (err) {
            if (!controller.signal.aborted) {
                const message = err instanceof Error ? err.message : 'Connection interrupted';
                setMessages((prev) =>
                    prev.map((m) =>
                        m.id === assistantMsgId ? { ...m, streaming: false, error: message } : m,
                    ),
                );
            }
        } finally {
            if (abortRef.current === controller) {
                abortRef.current = null;
            }
            setSending(false);
            startCooldown();
            setMessages((prev) =>
                prev.map((m) =>
                    m.id === assistantMsgId
                        ? {
                              ...m,
                              streaming: false,
                              steps: m.steps.map((s) =>
                                  s.status === 'running' ? { ...s, status: 'done' } : s,
                              ),
                          }
                        : m,
                ),
            );
        }
    }

    function applySseEvent(event: string, rawData: string, assistantMsgId: string) {
        let data: Record<string, unknown> = {};
        try {
            const parsed: unknown = JSON.parse(rawData);
            if (typeof parsed === 'object' && parsed !== null) {
                data = parsed as Record<string, unknown>;
            }
        } catch {
            return;
        }

        if (event === 'thread' && typeof data.threadId === 'string') {
            setThreadId(data.threadId);
            return;
        }

        if (event === 'tool_call') {
            const id = typeof data.id === 'string' ? data.id : '';
            const name = typeof data.name === 'string' ? data.name : '';
            const label =
                typeof data.label === 'string' ? data.label : 'Looking up repository graph';
            if (!id) return;
            setMessages((prev) =>
                prev.map((m) => {
                    if (m.id !== assistantMsgId) return m;
                    if (m.steps.some((s) => s.id === id)) return m;
                    return {
                        ...m,
                        steps: [...m.steps, { id, name, label, status: 'running' }],
                    };
                }),
            );
            return;
        }

        if (event === 'tool_result') {
            const id = typeof data.id === 'string' ? data.id : '';
            const ok = data.ok !== false;
            if (!id) return;
            setMessages((prev) =>
                prev.map((m) => {
                    if (m.id !== assistantMsgId) return m;
                    return {
                        ...m,
                        steps: m.steps.map((s) =>
                            s.id === id ? { ...s, status: ok ? 'done' : 'error' } : s,
                        ),
                    };
                }),
            );
            return;
        }

        if (event === 'token' && typeof data.text === 'string') {
            const chunk = data.text;
            setMessages((prev) =>
                prev.map((m) => (m.id === assistantMsgId ? { ...m, text: m.text + chunk } : m)),
            );
            return;
        }

        if (event === 'error' && typeof data.message === 'string') {
            const errMsg = data.message;
            setMessages((prev) =>
                prev.map((m) =>
                    m.id === assistantMsgId ? { ...m, streaming: false, error: errMsg } : m,
                ),
            );
        }
    }

    function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void submitQuestion(input);
        }
    }

    const inputDisabled = sending || coolingDown;

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="border-line flex h-7 shrink-0 items-center justify-between border-b px-3 text-[10px]">
                <span className="text-fg-muted truncate font-mono">
                    {threadId ? `thread ${threadId.slice(0, 8)}` : repositoryName}
                </span>
                {messages.length > 0 && (
                    <button
                        type="button"
                        onClick={handleNewThread}
                        className="text-fg-muted hover:text-fg hover:underline"
                    >
                        New thread
                    </button>
                )}
            </div>

            <div
                ref={scrollRef}
                className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3 text-[11px]"
            >
                {messages.length === 0 ? (
                    <div className="space-y-3">
                        <p className="text-fg-muted leading-relaxed">
                            Ask structural questions about{' '}
                            <span className="text-fg font-mono">{repositoryName}</span>—roles,
                            imports, blast radius, dependency chains, or routes.
                        </p>
                        <div className="space-y-1.5">
                            {starterPrompts.map((prompt) => (
                                <button
                                    key={prompt}
                                    type="button"
                                    disabled={inputDisabled}
                                    onClick={() => void submitQuestion(prompt)}
                                    className="border-line bg-raised hover:border-accent/60 hover:text-fg text-fg-muted block w-full rounded-[3px] border px-2.5 py-1.5 text-left text-[11px] leading-snug transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                    {prompt}
                                </button>
                            ))}
                        </div>
                    </div>
                ) : (
                    messages.map((msg) =>
                        msg.role === 'user' ? (
                            <div key={msg.id} className="space-y-1">
                                {msg.selectionLabel && (
                                    <p className="text-fg-muted font-mono text-[10px]">
                                        Context: {msg.selectionLabel}
                                    </p>
                                )}
                                <div className="border-line bg-raised rounded-[3px] border px-2.5 py-2 leading-relaxed break-words">
                                    {msg.text}
                                </div>
                            </div>
                        ) : (
                            <div key={msg.id} className="space-y-2">
                                {msg.steps.length > 0 && (
                                    <ul className="space-y-0.5 text-[10px]">
                                        {msg.steps.map((step) => (
                                            <li
                                                key={step.id}
                                                className="text-fg-muted flex items-center gap-1.5 font-mono"
                                            >
                                                <span
                                                    className={
                                                        step.status === 'running'
                                                            ? 'text-accent animate-pulse'
                                                            : step.status === 'error'
                                                              ? 'text-red-400'
                                                              : 'text-emerald-400'
                                                    }
                                                >
                                                    {step.status === 'running'
                                                        ? '●'
                                                        : step.status === 'error'
                                                          ? '✕'
                                                          : '✓'}
                                                </span>
                                                <span className="truncate">{step.label}</span>
                                            </li>
                                        ))}
                                    </ul>
                                )}

                                {msg.text && (
                                    <FormattedAnswer
                                        text={msg.text}
                                        byPath={byPath}
                                        onReveal={onReveal}
                                        onHover={onHover}
                                    />
                                )}

                                {msg.streaming && !msg.text && msg.steps.length === 0 && (
                                    <p className="text-fg-muted animate-pulse text-[10px]">
                                        Thinking…
                                    </p>
                                )}

                                {msg.error && (
                                    <p className="text-fg rounded-[3px] border border-red-500/40 bg-red-500/10 px-2.5 py-2 leading-relaxed">
                                        {msg.error}
                                    </p>
                                )}
                            </div>
                        ),
                    )
                )}
            </div>

            <div className="border-line shrink-0 space-y-1.5 border-t p-2.5">
                {attachedSelection ? (
                    <div className="border-line bg-raised flex items-center justify-between gap-2 rounded-[3px] border px-2 py-1 text-[10px]">
                        <span className="text-fg-muted truncate font-mono">
                            Context:{' '}
                            <span className="text-fg">
                                {attachedSelection.kind === 'file'
                                    ? attachedSelection.path
                                    : attachedSelection.dir === '.'
                                      ? '(root)'
                                      : `${attachedSelection.dir}/`}
                            </span>
                        </span>
                        <button
                            type="button"
                            aria-label="Detach selection context"
                            onClick={() => {
                                setAttachedSelection(null);
                                setSelectionDismissed(true);
                            }}
                            className="text-fg-muted hover:text-fg shrink-0 px-1"
                        >
                            ×
                        </button>
                    </div>
                ) : (
                    selection &&
                    selectionDismissed && (
                        <button
                            type="button"
                            onClick={() => {
                                setAttachedSelection(selection);
                                setSelectionDismissed(false);
                            }}
                            className="text-fg-muted hover:text-fg block truncate font-mono text-[10px] hover:underline"
                        >
                            + Attach selected{' '}
                            {selection.kind === 'file'
                                ? selection.path
                                : selection.dir === '.'
                                  ? '(root)'
                                  : `${selection.dir}/`}
                        </button>
                    )
                )}

                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        void submitQuestion(input);
                    }}
                    className="space-y-1.5"
                >
                    <textarea
                        rows={2}
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder="Ask about imports, roles, routes, blast radius…"
                        className="border-line bg-raised text-fg placeholder:text-fg-muted focus:border-accent w-full resize-none rounded-[3px] border px-2 py-1.5 text-[11px] leading-snug focus:outline-none"
                    />
                    <div className="flex items-center justify-between">
                        <span className="text-fg-muted text-[10px]">
                            {coolingDown
                                ? 'Ready in a moment…'
                                : 'Enter to send · Shift+Enter for newline'}
                        </span>
                        {sending ? (
                            <button
                                type="button"
                                onClick={handleStop}
                                className="border-line bg-raised text-fg rounded-[3px] border px-2.5 py-1 text-[11px] hover:border-red-500/60"
                            >
                                Stop
                            </button>
                        ) : (
                            <button
                                type="submit"
                                disabled={!input.trim() || coolingDown}
                                className="border-accent bg-accent/15 text-fg hover:bg-accent/25 rounded-[3px] border px-2.5 py-1 text-[11px] disabled:opacity-40"
                            >
                                Ask
                            </button>
                        )}
                    </div>
                </form>
            </div>
        </div>
    );
}

function FormattedAnswer({
    text,
    byPath,
    onReveal,
    onHover,
}: {
    text: string;
    byPath: ReadonlyMap<string, ParsedFile>;
    onReveal: (path: string) => void;
    onHover: (hover: Selection) => void;
}) {
    const blocks = text.split(/\n{2,}/);
    return (
        <div className="space-y-2 leading-relaxed">
            {blocks.map((block, idx) => {
                const lines = block.split('\n');
                const isBulletList = lines.every((l) => l.trimStart().startsWith('- '));
                if (isBulletList) {
                    return (
                        <ul key={idx} className="list-disc space-y-1 pl-4">
                            {lines.map((line, i) => (
                                <li key={i}>
                                    {renderInline(
                                        line.trimStart().slice(2),
                                        byPath,
                                        onReveal,
                                        onHover,
                                    )}
                                </li>
                            ))}
                        </ul>
                    );
                }
                return (
                    <p key={idx} className="break-words">
                        {lines.map((line, i) => (
                            <span key={i}>
                                {i > 0 && <br />}
                                {renderInline(line, byPath, onReveal, onHover)}
                            </span>
                        ))}
                    </p>
                );
            })}
        </div>
    );
}

function renderInline(
    input: string,
    byPath: ReadonlyMap<string, ParsedFile>,
    onReveal: (path: string) => void,
    onHover: (hover: Selection) => void,
): ReactNode[] {
    const parts = input.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
    return parts.filter(Boolean).map((part, i) => {
        if (part.startsWith('`') && part.endsWith('`')) {
            const inner = part.slice(1, -1);
            if (byPath.has(inner)) {
                return (
                    <button
                        key={i}
                        type="button"
                        onClick={() => onReveal(inner)}
                        onMouseEnter={() => onHover({ kind: 'file', path: inner })}
                        onMouseLeave={() => onHover(null)}
                        className="bg-raised text-accent hover:bg-accent/15 rounded-[2px] px-1 py-0.5 font-mono text-[10px] underline"
                    >
                        {inner}
                    </button>
                );
            }
            return (
                <code key={i} className="bg-raised rounded-[2px] px-1 py-0.5 font-mono text-[10px]">
                    {inner}
                </code>
            );
        }
        if (part.startsWith('**') && part.endsWith('**')) {
            return (
                <strong key={i} className="font-semibold">
                    {part.slice(2, -2)}
                </strong>
            );
        }
        return <span key={i}>{part}</span>;
    });
}

function parseClientSse(frame: string): { event: string; data: string } | null {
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
