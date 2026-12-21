import { useEffect, useState } from "react";

import type { AssistantMessage, ChatMessage, ReplyKind } from "../types";
import { Markdown } from "./Markdown";
import { Sources } from "./Sources";

const KIND_LABELS: Partial<Record<ReplyKind, string>> = {
    clarification: "Needs more detail",
    not_found: "Not in the knowledge base",
    refusal: "Outside this project"
};

function Elapsed({ since }: { since: number }) {
    const [now, setNow] = useState(Date.now());

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);

    return <span className="elapsed">{Math.max(0, Math.round((now - since) / 1000))}s</span>;
}

function AssistantBubble({ message, debug }: { message: AssistantMessage; debug: boolean }) {
    const [highlighted, setHighlighted] = useState<number | null>(null);

    const reply = message.reply;
    const kind = reply?.kind;
    const label = kind ? KIND_LABELS[kind] : undefined;
    const sources = reply?.sources ?? message.liveSources ?? [];

    const isCallout = kind === "clarification" || kind === "not_found" || kind === "refusal";
    const showWorking = message.pending && !message.text;

    return (
        <div className="message assistant">
            <div className="avatar" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16">
                    <path
                        d="M5 7.5A2.5 2.5 0 0 1 7.5 5h9A2.5 2.5 0 0 1 19 7.5v6a2.5 2.5 0 0 1-2.5 2.5H11l-4 3.5V16h-.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinejoin="round"
                    />
                </svg>
            </div>

            <div className="message-body">
                {showWorking && (
                    <div className="working" role="status">
                        <span className="dots" aria-hidden="true">
                            <i />
                            <i />
                            <i />
                        </span>
                        <span>{message.status ?? "Thinking"}…</span>
                        <Elapsed since={message.startedAt} />
                    </div>
                )}

                {message.text && (
                    <div className={isCallout ? `callout callout-${kind}` : undefined}>
                        {label && <div className="callout-label">{label}</div>}
                        <Markdown
                            text={message.text}
                            sourceCount={sources.length}
                            onCite={setHighlighted}
                        />
                    </div>
                )}

                {message.stopped && <div className="note">Stopped.</div>}

                {message.error && <div className="callout callout-error">{message.error}</div>}

                {kind === "answer" && (
                    <Sources sources={sources} cited={reply?.citedSources ?? []} highlighted={highlighted} />
                )}

                {kind === "clarification" && (
                    <div className="note">Reply below and I'll continue from your answer.</div>
                )}

                {debug && reply && (
                    <div className="debug">
                        intent <b>{reply.intent}</b> · kind <b>{reply.kind}</b>
                        {reply.topVectorScore !== undefined && (
                            <> · top score <b>{reply.topVectorScore.toFixed(3)}</b></>
                        )}
                        {message.finishedAt && (
                            <> · {((message.finishedAt - message.startedAt) / 1000).toFixed(1)}s</>
                        )}
                        <div>searched: “{reply.standaloneQuestion}”</div>
                    </div>
                )}
            </div>
        </div>
    );
}

export function Message({ message, debug }: { message: ChatMessage; debug: boolean }) {
    if (message.role === "user") {
        return (
            <div className="message user">
                <div className="user-bubble">{message.text}</div>
            </div>
        );
    }

    return <AssistantBubble message={message} debug={debug} />;
}
