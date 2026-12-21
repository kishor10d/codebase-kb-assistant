import { qdrantClient } from "../vector-store/qdrant-client.js";
import { debug } from "../utils/logger.js";

const PAGE_SIZE = 256;

// Common words that don't help identify relevant code.
const STOP_WORDS = new Set([
    "the", "is", "are", "was", "were", "a", "an",
    "to", "of", "in", "on", "at", "for", "and",
    "or", "but", "how", "what", "where", "when",
    "why", "does", "do", "can", "could", "would",
    "should", "this", "that", "it", "with", "from",
    "by", "be", "has", "have", "had", "will",
    "i", "me", "my", "we", "our", "you", "your",
    "which", "who", "there", "their", "they",
    "application", "app", "project", "code", "codebase",
    "explain", "tell", "show", "about", "work", "works"
]);

/**
 * Generic software vocabulary: words users say mapped to words code uses.
 * Must stay project-independent; anything project-specific belongs in the
 * knowledge base itself.
 */
const SYNONYMS: Record<string, string[]> = {
    register: ["create", "signup"],
    registration: ["create", "register", "signup"],
    signup: ["register", "create"],
    login: ["signin", "authenticate", "auth"],
    signin: ["login", "authenticate"],
    logout: ["signout", "revoke"],
    authentication: ["auth", "login", "token"],
    authorization: ["permission", "role", "guard"],
    permission: ["role", "guard"],
    delete: ["remove", "destroy"],
    remove: ["delete"],
    update: ["edit", "patch"],
    edit: ["update"],
    deactivate: ["disable", "inactive", "active"],
    disable: ["deactivate", "inactive"],
    database: ["db", "datasource", "connection", "typeorm", "prisma", "orm"],
    config: ["configuration", "option", "setting", "env"],
    configuration: ["config", "option", "setting"],
    duplicate: ["unique", "exist", "conflict", "already"],
    unique: ["duplicate", "exist", "conflict"],
    password: ["hash", "bcrypt", "credential"],
    email: ["mail"],
    test: ["spec"],
    route: ["controller", "endpoint", "path"],
    endpoint: ["route", "controller"]
};

interface KeywordDocument {
    chunkId: string;
    payload: Record<string, unknown>;
    terms: Map<string, number>;
    length: number;
}

export interface KeywordSearchResult {
    chunkId: string;
    score: number;
    bm25Score: number;
    structuralBoost: number;
    payload: Record<string, unknown>;
}

// One in-memory index per Qdrant collection (i.e. per project).
const cachedDocuments = new Map<string, KeywordDocument[]>();
const loadingPromises = new Map<string, Promise<KeywordDocument[]>>();

export function clearKeywordCache(collectionName?: string): void {
    if (collectionName) {
        cachedDocuments.delete(collectionName);
    } else {
        cachedDocuments.clear();
    }
}


// --------------------------------------------------
// STEP 1: Normalize individual terms
// --------------------------------------------------

function normalizeTerm(term: string): string {

    // Handle common plural forms.
    if (term.length > 4 && term.endsWith("ies")) {
        return term.slice(0, -3) + "y";
    }

    // Avoid damaging words such as status, process,
    // address, class and analysis.
    if (
        term.length > 4 &&
        term.endsWith("s") &&
        !term.endsWith("ss") &&
        !term.endsWith("us") &&
        !term.endsWith("is")
    ) {
        return term.slice(0, -1);
    }

    return term;
}


// --------------------------------------------------
// STEP 2: Tokenize text
// --------------------------------------------------

function tokenize(text: string): string[] {

    return text
        // Split camelCase.
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")

        // Split consecutive uppercase and lowercase combinations.
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")

        .toLowerCase()

        // Keep only alphanumeric characters.
        .replace(/[^a-z0-9]/g, " ")

        .split(/\s+/)

        .map(normalizeTerm)

        .filter(term =>
            term.length > 1 &&
            !STOP_WORDS.has(term)
        );
}


// --------------------------------------------------
// STEP 3: Expand natural-language queries
// --------------------------------------------------

function expandQueryTerms(question: string): string[] {

    const terms = new Set(tokenize(question));

    // "sign up" / "log in" written as two words.
    const compact = question.toLowerCase().replace(/\b(sign|log)\s+(up|in|out)\b/g, "$1$2");
    tokenize(compact).forEach(term => terms.add(term));

    for (const term of [...terms]) {
        for (const synonym of SYNONYMS[term] ?? []) {
            terms.add(normalizeTerm(synonym));
        }
    }

    return [...terms];
}


// --------------------------------------------------
// STEP 4: Safely read Qdrant payload values
// --------------------------------------------------

function getString(
    payload: Record<string, unknown>,
    key: string
): string {

    const value = payload[key];

    return typeof value === "string" ? value : "";
}


// --------------------------------------------------
// STEP 5: Build weighted term-frequency map
// --------------------------------------------------

function buildTermFrequency(
    metadata: string,
    content: string
): Map<string, number> {

    const frequencies = new Map<string, number>();

    // Metadata receives additional importance.
    for (const term of tokenize(metadata)) {

        frequencies.set(
            term,
            (frequencies.get(term) || 0) + 3
        );
    }

    // Actual source code and documentation.
    for (const term of tokenize(content)) {

        frequencies.set(
            term,
            (frequencies.get(term) || 0) + 1
        );
    }

    return frequencies;
}


// --------------------------------------------------
// STEP 6: Load indexed documents from Qdrant
// --------------------------------------------------

async function loadKeywordDocuments(collectionName: string): Promise<KeywordDocument[]> {

    const cached = cachedDocuments.get(collectionName);

    if (cached) {
        return cached;
    }

    const pending = loadingPromises.get(collectionName);

    if (pending) {
        return pending;
    }

    const loadingPromise = (async () => {

        debug(`Loading keyword index from Qdrant collection ${collectionName}...`);

        const documents: KeywordDocument[] = [];

        let offset:
            | string
            | number
            | Record<string, unknown>
            | undefined;

        while (true) {

            const response = await qdrantClient.scroll(
                collectionName,
                {
                    limit: PAGE_SIZE,
                    offset: offset as never,
                    with_payload: true,
                    with_vector: false
                }
            );

            for (const point of response.points) {

                const payload =
                    point.payload as Record<string, unknown>;

                const chunkId = getString(payload, "chunkId");

                const metadata = [
                    getString(payload, "fileName"),
                    getString(payload, "filePath"),
                    getString(payload, "chunkType"),
                    getString(payload, "chunkName")
                ].join(" ");

                const content = getString(payload, "content");

                const terms = buildTermFrequency(
                    metadata,
                    content
                );

                const length = Array.from(terms.values())
                    .reduce((total, count) => total + count, 0);

                documents.push({
                    chunkId,
                    payload,
                    terms,
                    length
                });
            }

            if (!response.next_page_offset) {
                break;
            }

            offset = response.next_page_offset as never;
        }

        cachedDocuments.set(collectionName, documents);

        debug(`Keyword index loaded: ${documents.length} chunks`);

        return documents;

    })();

    loadingPromises.set(collectionName, loadingPromise);

    try {
        return await loadingPromise;
    } finally {
        loadingPromises.delete(collectionName);
    }
}


// --------------------------------------------------
// STEP 7: BM25 ranking
// --------------------------------------------------

function calculateBM25(
    queryTerms: string[],
    document: KeywordDocument,
    documentFrequency: Map<string, number>,
    totalDocuments: number,
    averageDocumentLength: number
): number {

    const k1 = 1.5;
    const b = 0.75;

    let score = 0;

    for (const term of queryTerms) {

        const termFrequency = document.terms.get(term) || 0;

        if (termFrequency === 0) {
            continue;
        }

        const df = documentFrequency.get(term) || 0;

        const idf = Math.log(
            1 + (
                (totalDocuments - df + 0.5) /
                (df + 0.5)
            )
        );

        const numerator =
            termFrequency * (k1 + 1);

        const denominator =
            termFrequency +
            k1 * (
                1 - b +
                b * document.length / averageDocumentLength
            );

        score += idf * (numerator / denominator);
    }

    return score;
}

function extractTechnicalIdentifiers(text: string): string[] {
    const matches = text.match(
        /\b[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*\b/g
    ) ?? [];

    return [...new Set(
        matches.filter((item) => {
            // Keep camelCase / PascalCase with an inner capital (UsersService,
            // roleIds), dotted (UsersService.create) and underscored
            // (JWT_SECRET) identifiers. Plain words and acronyms such as JWT,
            // API or React are left to BM25: they are not code identifiers.
            return (
                (item.includes(".") && !/^\.|\.$/.test(item)) ||
                (item.includes("_") && item.replace(/_/g, "").length > 2) ||
                /[a-z][A-Z]/.test(item) ||
                /^[A-Z]{2,}[a-z]/.test(item)
            );
        })
    )];
}

function normalizeIdentifier(value: string): string {
    return value
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
}

function calculateIdentifierBoost(
    question: string,
    payload: Record<string, unknown>
): number {
    const identifiers = extractTechnicalIdentifiers(question);

    if (identifiers.length === 0) {
        return 0;
    }

    const chunkName = getString(payload, "chunkName");
    const filePath = getString(payload, "filePath");
    const content = getString(payload, "content");

    let boost = 0;

    const normalizedChunkName = normalizeIdentifier(chunkName);

    // Extract identifiers from source code and file path only once.
    const sourceIdentifiers = new Set(
        extractTechnicalIdentifiers(`${filePath}\n${content}`).map(normalizeIdentifier)
    );

    for (const identifier of identifiers) {
        const normalizedIdentifier = normalizeIdentifier(identifier);

        // Exact class/method/chunk name match.
        if (normalizedChunkName === normalizedIdentifier) {
            boost += 50;
            continue;
        }

        // Exact identifier occurrence in source code or file path.
        if (sourceIdentifiers.has(normalizedIdentifier)) {
            boost += 25;
        }
    }

    return boost;
}

// --------------------------------------------------
// STEP 7.5: Structural ranking
// --------------------------------------------------

/**
 * Project-independent structural signal: rewards chunks whose name or code
 * contains an identifier written in the question (e.g. "UsersService.create",
 * "roleIds", "ConflictException").
 */
export function calculateStructuralBoost(
    question: string,
    payload: Record<string, unknown>
): number {
    return calculateIdentifierBoost(question, payload);
}


// --------------------------------------------------
// STEP 8: Public keyword search function
// --------------------------------------------------

export async function searchChunksByKeyword(
    question: string,
    limit: number,
    collectionName: string
): Promise<KeywordSearchResult[]> {

    const documents = await loadKeywordDocuments(collectionName);

    // Expand the original question.
    const queryTerms = expandQueryTerms(question);

    debug("Keyword search terms:", queryTerms);

    if (!queryTerms.length || !documents.length) {
        return [];
    }

    // Calculate document frequency.
    const documentFrequency = new Map<string, number>();

    for (const document of documents) {

        for (const term of queryTerms) {

            if (document.terms.has(term)) {

                documentFrequency.set(
                    term,
                    (documentFrequency.get(term) || 0) + 1
                );
            }
        }
    }

    const totalDocuments = documents.length;

    const totalLength = documents.reduce(
        (total, document) => total + document.length,
        0
    );

    const averageDocumentLength =
        totalLength / totalDocuments || 1;

    // Calculate BM25 score for every document.
    const results = documents.map(document => {

        const bm25Score = calculateBM25(
            queryTerms,
            document,
            documentFrequency,
            totalDocuments,
            averageDocumentLength
        );

        const structuralBoost = calculateStructuralBoost(
            question,
            document.payload
        );

        return {
            chunkId: document.chunkId,
            score: bm25Score + structuralBoost,
            bm25Score,
            structuralBoost,
            payload: document.payload
        };
    });

    return results
        .filter(result => result.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
}
