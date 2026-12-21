import { useEffect, useRef, useState } from "react";

import type { Source } from "../types";

interface SourcesProps {
    sources: Source[];
    cited: Source[];
    highlighted: number | null;
}

export function Sources({ sources, cited, highlighted }: SourcesProps) {
    const [showAll, setShowAll] = useState(false);
    const listRef = useRef<HTMLOListElement>(null);

    const citedIndexes = new Set(cited.map((source) => source.index));
    const highlightedIsHidden =
        highlighted !== null && cited.length > 0 && !citedIndexes.has(highlighted);

    const visible = showAll || cited.length === 0 || highlightedIsHidden ? sources : cited;

    useEffect(() => {
        if (highlighted === null) return;
        listRef.current
            ?.querySelector(`[data-index="${highlighted}"]`)
            ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, [highlighted]);

    if (sources.length === 0) return null;

    const hiddenCount = sources.length - cited.length;

    return (
        <section className="sources" aria-label="Sources">
            <div className="sources-header">
                <span>{cited.length > 0 ? "Sources" : "Related sources (none cited)"}</span>
                {cited.length > 0 && hiddenCount > 0 && (
                    <button type="button" className="link-button" onClick={() => setShowAll(!showAll)}>
                        {showAll ? "Show cited only" : `Show all ${sources.length} retrieved`}
                    </button>
                )}
            </div>

            <ol ref={listRef}>
                {visible.map((source) => (
                    <li
                        key={source.index}
                        data-index={source.index}
                        className={[
                            "source",
                            source.index === highlighted ? "is-highlighted" : "",
                            citedIndexes.has(source.index) ? "" : "is-uncited"
                        ].join(" ")}
                    >
                        <span className="source-index">{source.index}</span>
                        <span className="source-body">
                            <span className="source-path">
                                {source.filePath}
                                <span className="source-lines">
                                    :{source.startLine}–{source.endLine}
                                </span>
                            </span>
                            <span className="source-name">
                                {source.chunkName}
                                <span className="source-type">{source.chunkType}</span>
                            </span>
                        </span>
                    </li>
                ))}
            </ol>
        </section>
    );
}
