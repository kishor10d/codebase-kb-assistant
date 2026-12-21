import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface MarkdownProps {
    text: string;
    sourceCount: number;
    onCite?: (index: number) => void;
}

/**
 * Turns [1], [2][3] and [1, 2] into links to the matching source, except
 * inside code, where brackets are usually array indexes.
 */
function linkCitations(text: string, sourceCount: number): string {
    if (sourceCount === 0) return text;

    const toLinks = (segment: string) =>
        segment.replace(/\[(\d{1,2}(?:\s*,\s*\d{1,2})*)\](?!\()/g, (match, numbers: string) => {
            const indexes = numbers.split(",").map((value) => Number(value.trim()));

            if (!indexes.every((index) => index >= 1 && index <= sourceCount)) {
                return match;
            }

            return indexes.map((index) => `[${index}](#cite-${index})`).join("");
        });

    // Split out fenced blocks and inline code spans; transform only prose.
    return text
        .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
        .map((segment, position) => (position % 2 === 1 ? segment : toLinks(segment)))
        .join("");
}

export function Markdown({ text, sourceCount, onCite }: MarkdownProps) {
    return (
        <div className="markdown">
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                    a({ href, children }) {
                        if (href?.startsWith("#cite-")) {
                            const index = Number(href.slice(6));
                            return (
                                <button
                                    type="button"
                                    className="cite"
                                    onClick={() => onCite?.(index)}
                                    title={`Show source ${index}`}
                                >
                                    {index}
                                </button>
                            );
                        }

                        return (
                            <a href={href} target="_blank" rel="noreferrer">
                                {children}
                            </a>
                        );
                    }
                }}
            >
                {linkCitations(text, sourceCount)}
            </ReactMarkdown>
        </div>
    );
}
