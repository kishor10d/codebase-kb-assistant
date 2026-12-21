import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

interface ComposerProps {
    disabled: boolean;
    busy: boolean;
    placeholder: string;
    onSend: (text: string) => void;
    onStop: () => void;
}

export function Composer({ disabled, busy, placeholder, onSend, onStop }: ComposerProps) {
    const [text, setText] = useState("");
    const textareaRef = useRef<HTMLTextAreaElement>(null);

    // Grow with the content, up to a limit.
    useEffect(() => {
        const element = textareaRef.current;
        if (!element) return;
        element.style.height = "auto";
        element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
    }, [text]);

    useEffect(() => {
        if (!busy) textareaRef.current?.focus();
    }, [busy]);

    const submit = (event?: FormEvent) => {
        event?.preventDefault();
        const message = text.trim();
        if (!message || busy || disabled) return;
        onSend(message);
        setText("");
    };

    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            submit();
            event.preventDefault();
        }
    };

    return (
        <form className="composer" onSubmit={submit}>
            <textarea
                ref={textareaRef}
                rows={1}
                value={text}
                placeholder={placeholder}
                disabled={disabled}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={onKeyDown}
                aria-label="Message"
                maxLength={4000}
            />
            {busy ? (
                <button type="button" className="send-button stop" onClick={onStop} title="Stop">
                    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                        <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />
                    </svg>
                    <span className="sr-only">Stop</span>
                </button>
            ) : (
                <button
                    type="submit"
                    className="send-button"
                    disabled={disabled || !text.trim()}
                    title="Send (Enter)"
                >
                    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                        <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span className="sr-only">Send</span>
                </button>
            )}
        </form>
    );
}
