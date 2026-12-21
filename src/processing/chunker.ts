import crypto from "node:crypto";
import path from "node:path";
import * as ts from "typescript";

import type { ProjectDocument } from "../ingestion/document-loader.js";

export interface CodeChunk {
    id: string;

    documentId: string;
    projectName: string;

    fileName: string;
    filePath: string;

    extension: string;
    category: string;

    // method | function | class | module | documentation | general
    chunkType: string;
    chunkName: string;

    content: string;

    startLine: number;
    endLine: number;

    tokenEstimate: number;
}

const MAX_CHUNK_CHARS = 4000;

const SOURCE_EXTENSIONS = [
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mts",
    ".cts",
    ".mjs",
    ".cjs"
];

interface ContentPart {
    text: string;
    // Number of lines between the start of the original content and this part.
    lineOffset: number;
    lineCount: number;
}

/**
 * Generate deterministic chunk ID.
 */
function generateChunkId(
    documentId: string,
    chunkName: string,
    startLine: number
): string {

    return crypto
        .createHash("sha256")
        .update(`${documentId}:${chunkName}:${startLine}`)
        .digest("hex");
}

/**
 * Estimate token count.
 * This is an approximation, not an actual tokenizer.
 */
function estimateTokens(content: string): number {

    return Math.ceil(content.length / 4);
}

function countLines(text: string): number {
    return text.split("\n").length;
}

/**
 * Create a CodeChunk object.
 */
function createChunk(
    document: ProjectDocument,
    chunkName: string,
    chunkType: string,
    content: string,
    startLine: number,
    endLine: number
): CodeChunk {

    return {

        id: generateChunkId(
            document.id,
            chunkName,
            startLine
        ),

        documentId: document.id,
        projectName: document.projectName,

        fileName: document.fileName,
        filePath: document.filePath,

        extension: document.extension,
        category: document.category,

        chunkType,
        chunkName,

        content,

        startLine,
        endLine,

        tokenEstimate: estimateTokens(content)
    };
}

/**
 * Split oversized content into line-aligned parts, remembering where each
 * part starts so that line numbers stay accurate.
 */
function splitLargeContent(
    content: string,
    maxChars: number
): ContentPart[] {

    const lines = content.split("\n");

    const parts: ContentPart[] = [];

    let currentLines: string[] = [];
    let currentLength = 0;
    let partStart = 0;

    lines.forEach((line, index) => {

        if (
            currentLength + line.length + 1 > maxChars &&
            currentLines.length > 0
        ) {
            parts.push({
                text: currentLines.join("\n"),
                lineOffset: partStart,
                lineCount: currentLines.length
            });

            currentLines = [];
            currentLength = 0;
            partStart = index;
        }

        currentLines.push(line);
        currentLength += line.length + 1;
    });

    if (currentLines.join("\n").trim()) {
        parts.push({
            text: currentLines.join("\n"),
            lineOffset: partStart,
            lineCount: currentLines.length
        });
    }

    return parts;
}

/**
 * Emit one chunk, or several numbered parts when the text is too large.
 * `headerLines` is the number of synthetic context lines (e.g. "Class: X")
 * prepended to the text, which do not exist in the source file.
 */
function pushChunks(
    chunks: CodeChunk[],
    document: ProjectDocument,
    chunkName: string,
    chunkType: string,
    text: string,
    startLine: number,
    endLine: number,
    headerLines = 0
): void {

    if (!text.trim()) {
        return;
    }

    if (text.length <= MAX_CHUNK_CHARS) {
        chunks.push(createChunk(document, chunkName, chunkType, text, startLine, endLine));
        return;
    }

    const parts = splitLargeContent(text, MAX_CHUNK_CHARS);

    parts.forEach((part, index) => {

        const partStart = startLine + Math.max(0, part.lineOffset - headerLines);
        const partEnd = Math.min(endLine, partStart + part.lineCount - 1);

        chunks.push(
            createChunk(
                document,
                `${chunkName}_part_${index + 1}`,
                chunkType,
                part.text,
                partStart,
                partEnd
            )
        );
    });
}

function getScriptKind(extension: string): ts.ScriptKind {
    switch (extension) {
        case ".tsx":
            return ts.ScriptKind.TSX;
        case ".jsx":
            return ts.ScriptKind.JSX;
        case ".js":
        case ".mjs":
        case ".cjs":
            return ts.ScriptKind.JS;
        default:
            return ts.ScriptKind.TS;
    }
}

function isFunctionLikeInitializer(node: ts.Expression | undefined): boolean {
    return (
        !!node &&
        (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
    );
}

/**
 * Parse TypeScript and JavaScript source files.
 *
 * Produces:
 * - method chunks for every class method and constructor
 * - function chunks for function declarations and function-valued variables
 * - a class chunk per class: decorators, properties and method signatures
 *   with bodies elided (covers DTOs, entities and NestJS modules)
 * - one module chunk per file: imports plus every top-level statement not
 *   already covered (interfaces, types, enums, config objects, bootstrap calls)
 */
function chunkTypeScript(
    document: ProjectDocument
): CodeChunk[] {

    const sourceFile = ts.createSourceFile(
        document.fileName,
        document.content,
        ts.ScriptTarget.Latest,
        true,
        getScriptKind(document.extension)
    );

    const chunks: CodeChunk[] = [];

    function lineOf(position: number): number {
        return sourceFile.getLineAndCharacterOfPosition(position).line + 1;
    }

    function addNodeChunk(
        node: ts.Node,
        chunkName: string,
        chunkType: string,
        parentContext = ""
    ): void {

        const start = node.getStart(sourceFile);
        const end = node.end;
        const content = document.content.substring(start, end);

        const fullContent = parentContext
            ? `${parentContext}\n\n${content}`
            : content;

        pushChunks(
            chunks,
            document,
            chunkName,
            chunkType,
            fullContent,
            lineOf(start),
            lineOf(end),
            parentContext ? countLines(parentContext) + 1 : 0
        );
    }

    /**
     * Class text with every method, constructor and accessor body replaced
     * by `{ ... }`, so the chunk shows the class's shape compactly.
     */
    function addClassOutline(node: ts.ClassDeclaration, className: string): void {

        const classStart = node.getStart(sourceFile);

        const bodies = node.members
            .map((member) => {
                if (
                    (ts.isMethodDeclaration(member) ||
                        ts.isConstructorDeclaration(member) ||
                        ts.isGetAccessorDeclaration(member) ||
                        ts.isSetAccessorDeclaration(member)) &&
                    member.body
                ) {
                    return member.body;
                }
                return undefined;
            })
            .filter((body): body is ts.Block => body !== undefined);

        let outline = "";
        let cursor = classStart;

        for (const body of bodies) {
            outline += document.content.substring(cursor, body.getStart(sourceFile));
            outline += "{ ... }";
            cursor = body.end;
        }

        outline += document.content.substring(cursor, node.end);

        pushChunks(
            chunks,
            document,
            className,
            "class",
            outline,
            lineOf(classStart),
            lineOf(node.end)
        );
    }

    function visit(
        node: ts.Node,
        parentClass = ""
    ): void {

        if (ts.isClassDeclaration(node)) {

            const className = node.name?.text ?? "AnonymousClass";
            const classContext = `Class: ${className}`;

            addClassOutline(node, className);

            for (const member of node.members) {

                if (
                    (ts.isMethodDeclaration(member) ||
                        ts.isConstructorDeclaration(member)) &&
                    member.body
                ) {

                    const methodName = ts.isConstructorDeclaration(member)
                        ? "constructor"
                        : member.name.getText(sourceFile);

                    addNodeChunk(
                        member,
                        `${className}.${methodName}`,
                        "method",
                        classContext
                    );
                }
            }

            // Continue traversing for nested classes/functions.
            ts.forEachChild(node, child => visit(child, className));

            return;
        }

        if (ts.isFunctionDeclaration(node) && node.body) {

            const functionName = node.name?.text ?? "anonymous_function";

            addNodeChunk(
                node,
                functionName,
                "function",
                parentClass ? `Class: ${parentClass}` : ""
            );
        }

        if (ts.isVariableStatement(node)) {

            for (const declaration of node.declarationList.declarations) {

                if (isFunctionLikeInitializer(declaration.initializer)) {

                    addNodeChunk(
                        declaration,
                        declaration.name.getText(sourceFile),
                        "function",
                        parentClass ? `Class: ${parentClass}` : ""
                    );
                }
            }
        }

        ts.forEachChild(node, child => visit(child, parentClass));
    }

    visit(sourceFile);

    // Module-scope chunk: everything at the top level that is not a class or
    // a function already captured above.
    const imports: string[] = [];
    const moduleStatements: string[] = [];
    let importStart = Number.POSITIVE_INFINITY;
    let moduleStart = Number.POSITIVE_INFINITY;
    let moduleEnd = 0;

    for (const statement of sourceFile.statements) {

        const text = statement.getText(sourceFile);

        if (ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)) {
            imports.push(text);
            importStart = Math.min(importStart, statement.getStart(sourceFile));
            moduleEnd = Math.max(moduleEnd, statement.end);
            continue;
        }

        if (ts.isClassDeclaration(statement)) {
            continue;
        }

        if (ts.isFunctionDeclaration(statement) && statement.body) {
            continue;
        }

        if (
            ts.isVariableStatement(statement) &&
            statement.declarationList.declarations.every((declaration) =>
                isFunctionLikeInitializer(declaration.initializer)
            )
        ) {
            continue;
        }

        moduleStatements.push(text);
        moduleStart = Math.min(moduleStart, statement.getStart(sourceFile));
        moduleEnd = Math.max(moduleEnd, statement.end);
    }

    if (moduleStatements.length > 0 || (imports.length > 0 && chunks.length === 0)) {

        const sections = [];

        if (imports.length > 0) {
            sections.push(imports.join("\n"));
        }

        if (moduleStatements.length > 0) {
            sections.push(moduleStatements.join("\n\n"));
        }

        // The chunk starts with the imports, so its line range does too.
        const firstPosition = Math.min(importStart, moduleStart);
        const startLine = Number.isFinite(firstPosition) ? lineOf(firstPosition) : 1;
        const endLine = moduleEnd > 0 ? lineOf(moduleEnd) : countLines(document.content);

        pushChunks(
            chunks,
            document,
            `${document.fileName} (module)`,
            "module",
            sections.join("\n\n"),
            startLine,
            endLine
        );
    }

    return chunks;
}

/**
 * Chunk Markdown documents by headings.
 */
function chunkMarkdown(
    document: ProjectDocument
): CodeChunk[] {

    const lines = document.content.split("\n");

    const chunks: CodeChunk[] = [];

    let currentTitle = "Introduction";

    let currentContent: string[] = [];

    let startLine = 1;

    function saveChunk(endLine: number): void {

        const content = currentContent.join("\n");

        if (!content.trim()) return;

        pushChunks(
            chunks,
            document,
            currentTitle,
            "documentation",
            content,
            startLine,
            endLine
        );
    }

    lines.forEach((line, index) => {

        if (/^#{1,6}\s/.test(line)) {

            saveChunk(index);

            currentTitle = line.replace(/^#{1,6}\s*/, "").trim();

            currentContent = [line];

            startLine = index + 1;

        } else {

            currentContent.push(line);
        }
    });

    saveChunk(lines.length);

    return chunks;
}

/**
 * Fixed-size fallback chunking.
 */
function chunkFixedSize(
    document: ProjectDocument
): CodeChunk[] {

    const chunks: CodeChunk[] = [];
    const parts = splitLargeContent(document.content, MAX_CHUNK_CHARS);

    parts.forEach((part, index) => {

        const startLine = part.lineOffset + 1;

        chunks.push(
            createChunk(
                document,
                parts.length > 1 ? `${document.fileName}_part_${index + 1}` : document.fileName,
                "general",
                part.text,
                startLine,
                startLine + part.lineCount - 1
            )
        );
    });

    return chunks;
}

/**
 * Main chunking function.
 */
export function chunkDocument(
    document: ProjectDocument
): CodeChunk[] {

    const extension = path.extname(document.fileName).toLowerCase();

    if (SOURCE_EXTENSIONS.includes(extension)) {

        const chunks = chunkTypeScript(document);

        // Safety net: never drop a source file entirely.
        return chunks.length > 0 ? chunks : chunkFixedSize(document);
    }

    if (extension === ".md") {

        return chunkMarkdown(document);
    }

    return chunkFixedSize(document);
}

/**
 * Process multiple documents.
 */
export function chunkDocuments(
    documents: ProjectDocument[]
): CodeChunk[] {

    const allChunks: CodeChunk[] = [];

    for (const document of documents) {

        const chunks = chunkDocument(document);

        allChunks.push(...chunks);
    }

    return allChunks;
}
