import type { CodeChunk } from "./chunker.js";

export interface SecretFilterResult {
    content: string;
    redactions: number;
}

export interface SanitizationResult {
    chunks: CodeChunk[];
    totalRedactions: number;
    chunksModified: number;
}

interface SecretRule {
    pattern: RegExp;
    replacement: (...args: any[]) => string;
}

const SECRET_RULES: SecretRule[] = [
    // Private keys
    {
        pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g,
        replacement: () => "[REDACTED]",
    },

    // AWS access keys
    {
        pattern: /\bAKIA[0-9A-Z]{16}\b/g,
        replacement: () => "[REDACTED]",
    },

    // GitHub tokens
    {
        pattern: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
        replacement: () => "[REDACTED]",
    },

    // Slack tokens
    {
        pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
        replacement: () => "[REDACTED]",
    },

    // JWT tokens
    {
        pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
        replacement: () => "[REDACTED]",
    },

    // Bearer tokens
    {
        pattern: /(\bBearer\s+)[A-Za-z0-9._~+/-]+=*/gi,
        replacement: (_match, prefix) => `${prefix}[REDACTED]`,
    },

    // MongoDB connection strings
    {
        pattern: /(mongodb(?:\+srv)?:\/\/[^:\s/@]+:)[^@\s]+(@)/gi,
        replacement: (_match, prefix, suffix) =>
            `${prefix}[REDACTED]${suffix}`,
    },

    // MySQL connection strings
    {
        pattern: /(mysql:\/\/[^:\s/@]+:)[^@\s]+(@)/gi,
        replacement: (_match, prefix, suffix) =>
            `${prefix}[REDACTED]${suffix}`,
    },

    // PostgreSQL connection strings
    {
        pattern: /(postgres(?:ql)?:\/\/[^:\s/@]+:)[^@\s]+(@)/gi,
        replacement: (_match, prefix, suffix) =>
            `${prefix}[REDACTED]${suffix}`,
    },

    // Sensitive values in quoted assignments
    {
        pattern: /(\b(?:password|passwd|pwd|secret|client_secret|api_key|apikey|access_token|refresh_token|auth_token|private_key|jwt_secret|database_password|db_password)\b\s*[:=]\s*)(["'`])([^"'`\r\n]+)(["'`])/gi,
        replacement: (_match, prefix, openingQuote, _value, closingQuote) =>
            `${prefix}${openingQuote}[REDACTED]${closingQuote}`,
    },

    // Environment variable assignments
    {
        pattern: /(\b[A-Z0-9_]*(?:PASSWORD|SECRET|API_KEY|ACCESS_TOKEN|PRIVATE_KEY|CLIENT_SECRET)\b\s*=\s*)(["'`]?)([^\s"'`#]+)(["'`]?)/g,
        replacement: (_match, prefix, openingQuote, _value, closingQuote) =>
            `${prefix}${openingQuote}[REDACTED]${closingQuote}`,
    },

    // Common API key prefixes
    {
        pattern: /\b(?:sk_live_|sk_test_|pk_live_|pk_test_)[A-Za-z0-9]{10,}\b/g,
        replacement: () => "[REDACTED]",
    },
];

export function redactSecrets(content: string): SecretFilterResult {
    let sanitizedContent = content;
    let redactions = 0;

    for (const rule of SECRET_RULES) {
        sanitizedContent = sanitizedContent.replace(
            rule.pattern,
            (...args: any[]) => {
                redactions++;
                return rule.replacement(...args);
            }
        );
    }

    return {
        content: sanitizedContent,
        redactions,
    };
}

export function sanitizeChunks(
    chunks: CodeChunk[]
): SanitizationResult {
    let totalRedactions = 0;
    let chunksModified = 0;

    const sanitizedChunks = chunks.map((chunk) => {
        const result = redactSecrets(chunk.content);

        totalRedactions += result.redactions;

        if (result.redactions > 0) {
            chunksModified++;
        }

        return {
            ...chunk,
            content: result.content,
        };
    });

    return {
        chunks: sanitizedChunks,
        totalRedactions,
        chunksModified,
    };
}